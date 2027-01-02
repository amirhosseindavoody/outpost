//! The `WorkspaceHost` module the UI calls. Methods stay thin and delegate to
//! the connection, configuration, stream and dev container modules.

use crate::arguments::blank_to_none;
use crate::config::ConfigPayload;
use crate::connection::*;
use crate::terminal::terminal_text;
use crate::repositories::{git_done, git_ref, git_request};
use nsh_core::prelude::*;
use outpost::remote;
use outpost::{
    Client, DaemonStatusInfo, Target, container_remote_user,
    restart_container_daemon, restart_local_daemon, restart_ssh_daemon, stop_container_daemon,
    stop_local_daemon, stop_ssh_daemon,
};
use outpost_protocol::{
    BufferRefreshAction, BufferRevision, GitHunkAction, LspFeature,
    LspPosition, LspServerAction, Request, Response, TerminalSize,
};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionSnapshot {
    pub(crate) connected: bool,
    pub(crate) host: Option<String>,
    pub(crate) reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DaemonStatusPayload {
    pub(crate) running: bool,
    pub(crate) host: Option<String>,
    pub(crate) pid: Option<u32>,
    pub(crate) version: Option<String>,
    pub(crate) protocol_version: Option<u32>,
    pub(crate) uptime_secs: Option<u64>,
    pub(crate) active_sessions: Option<u32>,
    pub(crate) config_path: Option<String>,
}

impl DaemonStatusPayload {
    pub(crate) fn from_info(host: Option<String>, info: DaemonStatusInfo) -> Self {
        Self {
            running: true,
            host,
            pid: Some(info.pid),
            version: Some(info.version),
            protocol_version: Some(info.protocol_version),
            uptime_secs: Some(info.uptime_secs),
            active_sessions: Some(info.active_sessions),
            config_path: info.config_path,
        }
    }

    pub(crate) fn stopped(host: Option<String>) -> Self {
        Self {
            running: false,
            host,
            pid: None,
            version: None,
            protocol_version: None,
            uptime_secs: None,
            active_sessions: None,
            config_path: None,
        }
    }
}

pub(crate) fn daemon_config_request(workspace: u32, request: Request) -> Result<String, String> {
    with_client_request(workspace, request, |response| match response {
        Response::DaemonConfig { path, json } => {
            serde_json::to_string(&ConfigPayload { path, json }).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected daemon configuration response".into()),
    })
}

pub(crate) fn package_reply(workspace: u32, request: Request) -> Result<String, String> {
    with_client_request(workspace, request, |response| match response {
        Response::Packages { .. } | Response::PackageSettings { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected packages response".into()),
    })
}

pub(crate) fn workspace_config_request(workspace: u32, request: Request) -> Result<String, String> {
    with_client_request(workspace, request, |response| match response {
        Response::WorkspaceConfig { path, json } => serde_json::to_string(&ConfigPayload {
            path: Some(path),
            json,
        })
        .map_err(|error| error.to_string()),
        _ => Err("Unexpected workspace configuration response".into()),
    })
}

/// What a window does in its workspaces. It numbers them: each method takes the
/// number first, and `open` or `open_target` connects it to a folder.
#[module]
pub struct WorkspaceHost;

#[module]
impl WorkspaceHost {
    /// Open the workspace selected by the launcher and list its root.
    pub async fn open(workspace: u32, approve_upgrade: bool) -> Result<String, String> {
        blocking(move || open_workspace(workspace, approve_upgrade, false))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Open an explicitly selected local path or SSH target (`host:path`).
    pub async fn open_target(workspace: u32, target: String, approve_upgrade: bool) -> Result<String, String> {
        blocking(move || {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err("Workspace target cannot be empty".into());
            }
            let target = Target::parse(trimmed).map_err(|error| format!("{error:#}"))?;
            open_workspace_target(workspace, target, approve_upgrade, false)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// End the connections of a workspace that the window no longer shows. Its
    /// terminals and agents go on.
    pub async fn close(workspace: u32) -> Result<(), String> {
        blocking(move || {
            crate::peers::close_all(workspace);
            close_workspace(workspace);
        })
        .await
        .map_err(|error| error.to_string())
    }

    /// Make an open workspace the one that the next window starts with.
    pub async fn remember(workspace: u32) -> Result<(), String> {
        blocking(move || remember_target(workspace)).await.map_err(|error| error.to_string())?
    }

    /// Return current daemon connection state.
    pub async fn connection_status(workspace: u32) -> Result<String, String> {
        blocking(move || {
            let (connected, host, reason) = at(workspace).state();
            serde_json::to_string(&ConnectionSnapshot { connected, host, reason }).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Query daemon status (PID, version, protocol, uptime, active sessions, config path).
    pub async fn daemon_status(workspace: u32) -> Result<String, String> {
        blocking(move || {
            let target = at(workspace).target().ok();
            let host = target.as_ref().and_then(Target::host_label);
            let told = with_client_request(workspace, Request::DaemonStatus, |response| match response {
                Response::DaemonStatus { pid, version, protocol_version, uptime_secs, active_sessions, config_path } => {
                    Ok(DaemonStatusInfo { pid, version, protocol_version, uptime_secs, active_sessions, config_path })
                }
                _ => Err("Unexpected daemon status response".into()),
            });
            match told {
                Ok(info) => {
                    return serde_json::to_string(&DaemonStatusPayload::from_info(host, info)).map_err(|error| error.to_string());
                }
                // Without a connection the daemon may still run.
                Err(error) if error.starts_with(DISCONNECT_PREFIX) || error.starts_with("Open a workspace") => {}
                Err(error) => return Err(error),
            }
            let payload = match target {
                Some(Target::Ssh { host: ssh_host, .. }) => {
                    if remote::running(&ssh_host)
                        .map_err(|error| format!("Inspect outpostd on {ssh_host}: {error:#}"))?
                        .is_none()
                    {
                        DaemonStatusPayload::stopped(Some(ssh_host.clone()))
                    } else {
                        let mut client = Client::connect_daemon_ssh(&ssh_host)
                            .map_err(|error| format!("{error:#}"))?;
                        let info = client
                            .daemon_status()
                            .map_err(|error| format!("{error:#}"))?;
                        DaemonStatusPayload::from_info(Some(ssh_host), info)
                    }
                }
                Some(Target::Container { container, .. }) => {
                    let user = container_remote_user();
                    let mut client = Client::connect_daemon_container(&container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                    let info = client
                        .daemon_status()
                        .map_err(|error| format!("{error:#}"))?;
                    DaemonStatusPayload::from_info(Some(format!("container {container}")), info)
                }
                _ => match Client::try_connect_existing_local()
                    .map_err(|error| format!("{error:#}"))?
                {
                    Some(mut client) => {
                        let info = client
                            .daemon_status()
                            .map_err(|error| format!("{error:#}"))?;
                        DaemonStatusPayload::from_info(None, info)
                    }
                    None => DaemonStatusPayload::stopped(None),
                },
            };
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stop the running daemon on the active host cleanly.
    pub async fn daemon_stop(workspace: u32) -> Result<(), String> {
        blocking(move || {
            let target = at(workspace).target().ok();
            if let Some(target) = &target {
                drop_connections_to(target, "Daemon stopped");
            }
            match target {
                Some(Target::Ssh { host, .. }) => {
                    let _ = stop_ssh_daemon(&host).map_err(|error| format!("{error:#}"))?;
                }
                Some(Target::Container { container, .. }) => {
                    let user = container_remote_user();
                    let _ = stop_container_daemon(&container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                }
                _ => {
                    let _ = stop_local_daemon().map_err(|error| format!("{error:#}"))?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Restart the daemon on the active host and reopen the workspace.
    pub async fn daemon_restart(workspace: u32) -> Result<String, String> {
        blocking(move || {
            let target = at(workspace).target()?;
            drop_connections_to(&target, "Restarting daemon");
            match &target {
                Target::Ssh { host, .. } => {
                    let _ = restart_ssh_daemon(host).map_err(|error| format!("{error:#}"))?;
                }
                Target::Local(_) => {
                    let _ = restart_local_daemon().map_err(|error| format!("{error:#}"))?;
                }
                Target::Container { container, .. } => {
                    let user = container_remote_user();
                    let _ = restart_container_daemon(container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                }
            }
            open_workspace(workspace, false, true)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List entries in a workspace-relative directory.
    pub async fn list(workspace: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::List { path }, |response| match response {
                Response::Listed { entries } => {
                    serde_json::to_string(&entries).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected directory response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List several folders in one request, as `[{path, entries?, error?}]`.
    pub async fn list_many(workspace: u32, paths: Vec<String>) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::ListMany { paths }, |response| match response {
                Response::ListedMany { listings } => {
                    serde_json::to_string(&listings).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected directory response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Rename a workspace entry. `overwrite` replaces an existing file.
    pub async fn explorer_rename(workspace: u32, from: String, to: String, overwrite: bool) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::ExplorerRename {
                    from,
                    to,
                    overwrite,
                },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected rename response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Delete a workspace entry.
    pub async fn explorer_delete(workspace: u32, path: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::ExplorerDelete { path },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected delete response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Create an empty file, or a folder when `directory` is set.
    pub async fn explorer_create(workspace: u32, path: String, directory: bool) -> Result<(), String> {
        blocking(move || {
            with_client_request(workspace, Request::ExplorerCreate { path, directory }, |response| {
                match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected create response".into()),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a workspace-relative UTF-8 file.
    pub async fn read(workspace: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::Read { path }, |response| match response {
                Response::File { text } => Ok(text),
                _ => Err("Unexpected file response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// A block request (`block_kinds`, `block_list`, `block_describe`,
    /// `block_new`, `block_call`, `layout_get`, `layout_set`) as JSON, and the
    /// daemon's answer as JSON. Other requests are refused.
    pub async fn block_request(workspace: u32, request_json: String) -> Result<String, String> {
        blocking(move || {
            let request: Request =
                serde_json::from_str(&request_json).map_err(|error| error.to_string())?;
            if !matches!(
                request,
                Request::BlockKinds
                    | Request::BlockList
                    | Request::BlockDescribe { .. }
                    | Request::BlockNew { .. }
                    | Request::BlockCall { .. }
                    | Request::LayoutGet
                    | Request::LayoutSet { .. }
            ) {
                return Err("only block requests go through block_request".into());
            }
            with_client_request(workspace, request, |response| {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Connect to another host's workspace (a local path or `host:path`)
    /// beside this window's own, and list its root:
    /// `{target, root, host, entries}`.
    pub async fn peer_open(workspace: u32, target: String) -> Result<String, String> {
        blocking(move || crate::peers::open(workspace, &target))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Close another host's connection.
    pub async fn peer_close(workspace: u32, target: String) -> Result<(), String> {
        blocking(move || crate::peers::close(workspace, &target))
            .await
            .map_err(|error| error.to_string())?
    }

    /// List a folder on another host ("" is this window's own).
    pub async fn peer_list(workspace: u32, target: String, path: String) -> Result<String, String> {
        blocking(move || crate::peers::list(workspace, &target, &path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Stat a file on another host ("" is this window's own).
    pub async fn peer_stat(workspace: u32, target: String, path: String) -> Result<String, String> {
        blocking(move || crate::peers::stat(workspace, &target, &path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read a page of a file on another host, as `fs_read_range` does.
    pub async fn peer_read_range(
        workspace: u32,
        target: String,
        path: String,
        offset: u64,
        len: u64,
    ) -> Result<String, String> {
        blocking(move || crate::peers::read_range(workspace, &target, &path, offset, len))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Copy a file or folder from one host to another ("" is this window's
    /// own); nothing on the destination is replaced. `{files, bytes}`.
    pub async fn peer_copy(
        workspace: u32,
        from: String,
        from_path: String,
        to: String,
        to_path: String,
    ) -> Result<String, String> {
        blocking(move || crate::peers::copy(workspace, &from, &from_path, &to, &to_path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Copy a file from this computer (a file manager drop) to a host.
    pub async fn copy_local_file(
        workspace: u32,
        local_path: String,
        to: String,
        to_path: String,
    ) -> Result<String, String> {
        blocking(move || crate::peers::copy_local(workspace, &local_path, &to, &to_path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Ports that programs in this workspace's terminals listen on:
    /// `[{port, address, pid, command, pty}]`.
    pub async fn listening_ports(workspace: u32) -> Result<String, String> {
        blocking(move || crate::forward::listening_ports(workspace))
            .await
            .map_err(|error| error.to_string())?
    }

    /// The permission requests the workspace's agent sessions wait on, as
    /// JSON `PendingPrompt`s. Any window may answer one with `agent_permission`.
    pub async fn prompt_list(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::PromptList, |response| match response {
                Response::Prompts { prompts } => {
                    serde_json::to_string(&prompts).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected prompts response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// The files the workspace's agent sessions read or edited in the last
    /// 15 minutes: `{now_ms, touches}`.
    pub async fn agent_touches(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::AgentTouches, |response| match response {
                Response::AgentTouches { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent touches response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Tell the daemon which block kinds this window serves and which it shows
    /// now (`{kinds, blocks}` as JSON), so agents and the CLI can list and
    /// call them.
    pub async fn window_blocks(workspace: u32, report: String) -> Result<(), String> {
        #[derive(serde::Deserialize)]
        struct Report {
            kinds: Vec<outpost_protocol::BlockKindInfo>,
            blocks: Vec<outpost_protocol::BlockInstance>,
        }
        let report: Report = serde_json::from_str(&report).map_err(|error| error.to_string())?;
        blocking(move || {
            with_client_request(
                workspace,
                Request::WindowBlocks {
                    kinds: report.kinds,
                    blocks: report.blocks,
                },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected window blocks response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Tell the daemon what the explorer has selected, for agents that ask.
    pub async fn selection_set(workspace: u32, paths: Vec<String>) -> Result<(), String> {
        blocking(move || {
            with_client_request(workspace, Request::SelectionSet { paths }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected selection response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Make a workspace port reachable from this computer (an SSH tunnel for a
    /// remote workspace): `{port, local_port, url, tunnel}`.
    pub async fn forward_port(workspace: u32, port: u32) -> Result<String, String> {
        blocking(move || crate::forward::forward(workspace, u16::try_from(port).map_err(|_| "bad port")?))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Stop the tunnel of a forwarded port.
    pub async fn stop_forward(workspace: u32, port: u32) -> Result<(), String> {
        blocking(move || crate::forward::stop(workspace, u16::try_from(port).map_err(|_| "bad port")?))
            .await
            .map_err(|error| error.to_string())?
    }

    /// The ports with a running tunnel, as `[[port, local_port]]`.
    pub async fn port_tunnels(workspace: u32) -> Result<String, String> {
        blocking(move || crate::forward::tunnels(workspace))
            .await
            .map_err(|error| error.to_string())?
    }

    /// List a zip or tar archive's members: `{entries: [{path, kind, size}], truncated}`.
    pub async fn fs_archive_list(workspace: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::ArchiveList { path }, |response| match response {
                Response::ArchiveEntries { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected archive response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a page of an archive member, as `fs_read_range` does for a file.
    pub async fn fs_archive_read(
        workspace: u32,
        path: String,
        member: String,
        offset: u64,
        len: u64,
    ) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::ArchiveRead {
                    path,
                    member,
                    offset,
                    len,
                },
                |response| match response {
                    Response::FsRange { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected read response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Copy an archive member to a new workspace file.
    pub async fn fs_archive_extract(
        workspace: u32,
        path: String,
        member: String,
        dest: String,
    ) -> Result<(), String> {
        blocking(move || {
            with_client_request(workspace, Request::ArchiveExtract { path, member, dest }, |response| {
                match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected extract response".into()),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stat a workspace file and sniff what it holds (`FsStat` as JSON).
    pub async fn fs_stat(workspace: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::FsStat { path }, |response| match response {
                Response::FsStat(stat) => {
                    serde_json::to_string(&stat).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected stat response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read `len` bytes of a workspace file from `offset`, binary-safe:
    /// `{offset, data, size, eof}` with `data` in base64.
    pub async fn fs_read_range(workspace: u32, path: String, offset: u64, len: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::FsReadRange { path, offset, len }, |response| {
                match response {
                    Response::FsRange { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected read response".into()),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a whole workspace image (at most 32 MiB) as `{uri, width, height,
    /// mime}` for an `Image` element; SVG comes back drawn as a PNG.
    pub async fn fs_image(workspace: u32, path: String, mime: String) -> Result<String, String> {
        blocking(move || {
            let mut bytes = Vec::new();
            loop {
                let offset = bytes.len() as u64;
                let request = Request::FsReadRange {
                    path: path.clone(),
                    offset,
                    len: outpost_protocol::FS_RANGE_LIMIT,
                };
                let done = with_client_request(workspace, request, |response| match response {
                    Response::FsRange {
                        data, size, eof, ..
                    } => {
                        if size > crate::viewer::IMAGE_LIMIT {
                            return Err("The image is larger than 32 MiB".to_string());
                        }
                        bytes.extend_from_slice(&data);
                        Ok(eof || data.is_empty())
                    }
                    _ => Err("Unexpected read response".into()),
                })?;
                if done {
                    break;
                }
            }
            let view = crate::viewer::image(&bytes, &mime)?;
            serde_json::to_string(&view).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Save an image pasted into a file of `folder` as a new workspace file,
    /// `image.<extension>` or `image-<n>.<extension>`, on the daemon's host.
    /// Returns its workspace path.
    pub async fn fs_save_image(
        workspace: u32,
        folder: String,
        extension: String,
        data: Vec<u8>,
    ) -> Result<String, String> {
        blocking(move || crate::paste::save_image(workspace, &folder, &extension, &data))
            .await
            .map_err(|error| error.to_string())?
    }

    /// A hex dump of `len` bytes (at most 64 KiB) from `offset`:
    /// `{offset, size, eof, lines: [{offset, hex, ascii}]}`.
    pub async fn fs_hex(workspace: u32, path: String, offset: u64, len: u64) -> Result<String, String> {
        let len = len.min(64 * 1024);
        blocking(move || {
            with_client_request(workspace, Request::FsReadRange { path, offset, len }, |response| {
                match response {
                    Response::FsRange {
                        offset,
                        data,
                        size,
                        eof,
                    } => serde_json::to_string(&serde_json::json!({
                        "offset": offset,
                        "size": size,
                        "eof": eof,
                        "lines": crate::viewer::hex_lines(offset, &data),
                    }))
                    .map_err(|error| error.to_string()),
                    _ => Err("Unexpected read response".into()),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// A page of at most `rows` rows of a delimited file from `offset`, which
    /// must be a row start: `{offset, next, size, eof, rows}`.
    pub async fn fs_table(
        workspace: u32,
        path: String,
        offset: u64,
        rows: u32,
        delimiter: String,
    ) -> Result<String, String> {
        let delimiter = match delimiter.as_str() {
            "tab" | "\t" => b'\t',
            ";" => b';',
            "|" => b'|',
            _ => b',',
        };
        let max_rows = (rows as usize).clamp(1, 5000);
        blocking(move || {
            const CHUNK: u64 = 256 * 1024;
            const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
            let mut text: Vec<u8> = Vec::new();
            let mut size = 0;
            let mut eof = false;
            loop {
                let request = Request::FsReadRange {
                    path: path.clone(),
                    offset: offset + text.len() as u64,
                    len: CHUNK,
                };
                with_client_request(workspace, request, |response| match response {
                    Response::FsRange {
                        data,
                        size: s,
                        eof: e,
                        ..
                    } => {
                        size = s;
                        eof = e || data.is_empty();
                        text.extend_from_slice(&data);
                        Ok(())
                    }
                    _ => Err("Unexpected read response".to_string()),
                })?;
                let (parsed, used) = crate::viewer::parse_rows(&text, delimiter, max_rows, eof);
                if parsed.len() >= max_rows || eof || text.len() >= MAX_PAGE_BYTES {
                    let page = crate::viewer::TablePage {
                        offset,
                        next: offset + used as u64,
                        size,
                        eof: eof && used == text.len(),
                        rows: parsed,
                    };
                    return serde_json::to_string(&page).map_err(|error| error.to_string());
                }
            }
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read the daemon configuration JSON and file path.
    pub async fn daemon_config(workspace: u32) -> Result<String, String> {
        blocking(move || daemon_config_request(workspace, Request::DaemonConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update and reload the daemon configuration JSON without restarting the daemon.
    pub async fn daemon_config_update(workspace: u32, json: String) -> Result<String, String> {
        blocking(move || daemon_config_request(workspace, Request::DaemonConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Reload the daemon configuration from disk without restarting the daemon.
    pub async fn daemon_reload(workspace: u32) -> Result<String, String> {
        blocking(move || daemon_config_request(workspace, Request::DaemonReload))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Whether the coding agents on the daemon's host have outpost's skill and
    /// session hook; `action` "install" or "remove" changes that. JSON with
    /// `agents` (`name`, `present`, `skill_path`, `skill`, `hook_path`, `hook`)
    /// and `changed`.
    pub async fn agent_setup(workspace: u32, action: String) -> Result<String, String> {
        blocking(move || {
            let action = match action.as_str() {
                "status" => outpost_protocol::AgentSetupAction::Status,
                "install" => outpost_protocol::AgentSetupAction::Install,
                "remove" => outpost_protocol::AgentSetupAction::Remove,
                other => return Err(format!("unknown agent setup action {other}")),
            };
            with_client_request(workspace, Request::AgentSetup { action }, |response| match response {
                Response::AgentSetup { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent setup response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read the open workspace's .outpost/settings.json file.
    pub async fn workspace_config(workspace: u32) -> Result<String, String> {
        blocking(move || workspace_config_request(workspace, Request::WorkspaceConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update the open workspace's .outpost/settings.json file.
    pub async fn workspace_config_update(workspace: u32, json: String) -> Result<String, String> {
        blocking(move || workspace_config_request(workspace, Request::WorkspaceConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the trust choice and detected environment for the open workspace.
    pub async fn workspace_trust(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::WorkspaceTrust, |response| match response {
                Response::WorkspaceTrust { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected workspace trust response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Remember a trust choice for the open workspace root.
    pub async fn workspace_trust_set(workspace: u32, choice: String) -> Result<String, String> {
        let choice = match choice.as_str() {
            "trusted" => outpost_protocol::TrustChoice::Trusted,
            "blocked" => outpost_protocol::TrustChoice::Blocked,
            "restricted" => outpost_protocol::TrustChoice::Restricted,
            _ => return Err("trust choice must be trusted, restricted, or blocked".into()),
        };
        blocking(move || {
            with_client_request(
                workspace,
                Request::WorkspaceTrustSet { choice },
                |response| match response {
                    Response::WorkspaceTrust { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected workspace trust response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// The packages of this host and the open workspace, with their kinds.
    pub async fn list_packages(workspace: u32) -> Result<String, String> {
        blocking(move || package_reply(workspace, Request::PackageList))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Turn one package on or off in the open workspace.
    pub async fn set_package_enabled(workspace: u32, id: String, enabled: bool) -> Result<String, String> {
        blocking(move || package_reply(workspace, Request::SetPackageEnabled { id, enabled }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Remove a package that was installed.
    pub async fn uninstall_package(workspace: u32, id: String) -> Result<String, String> {
        blocking(move || package_reply(workspace, Request::UninstallPackage { id }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// A package's settings: `{id, values, secrets_set}`.
    pub async fn package_settings(workspace: u32, id: String) -> Result<String, String> {
        blocking(move || package_reply(workspace, Request::PackageSettings { id }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Change a package's settings from a JSON object of key to value (null
    /// clears one).
    pub async fn set_package_settings(workspace: u32, id: String, values: String) -> Result<String, String> {
        blocking(move || {
            let values: std::collections::BTreeMap<String, serde_json::Value> =
                serde_json::from_str(&values).map_err(|error| error.to_string())?;
            package_reply(workspace, Request::SetPackageSettings { id, values })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// One step on a large file: `op` is a `LargeOp` as JSON. Returns the `large` response.
    pub async fn large(workspace: u32, doc: u64, op: String) -> Result<String, String> {
        let op: outpost_protocol::LargeOp =
            serde_json::from_str(&op).map_err(|error| error.to_string())?;
        blocking(move || {
            with_client_request(workspace, Request::Large { doc, op }, |response| match response {
                Response::Large { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected large file response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Open or recover a revisioned workspace buffer.
    pub async fn buffer_open(workspace: u32, path: String) -> Result<String, String> {
        buffer_request(workspace, Request::BufferOpen { path }).await
    }

    /// List the workspace's recoverable draft paths.
    pub async fn buffer_drafts(workspace: u32) -> Result<String, String> {
        buffer_request(workspace, Request::BufferDrafts).await
    }

    /// Replace the acknowledged revision with the editor's text.
    pub async fn buffer_edit(workspace: u32, path: String, revision: u64, text: String) -> Result<String, String> {
        buffer_edit_request(workspace, path, revision, text).await
    }

    /// Write the accepted revision to disk.
    pub async fn buffer_save(workspace: u32, path: String, revision: u64) -> Result<String, String> {
        buffer_request(workspace, Request::BufferSave { path, revision }).await
    }

    /// Read the file again with `encoding` and replace the buffer text.
    pub async fn buffer_reload_as(
        workspace: u32,
        path: String,
        revision: u64,
        encoding: String,
    ) -> Result<String, String> {
        buffer_request(workspace, Request::BufferReloadAs {
            path,
            revision,
            encoding,
        })
        .await
    }

    /// Change the encoding, BOM, or line ending used the next time the buffer is saved.
    pub async fn buffer_set_format(
        workspace: u32,
        path: String,
        revision: u64,
        encoding: Option<String>,
        bom: Option<bool>,
        eol: Option<String>,
    ) -> Result<String, String> {
        buffer_request(workspace, Request::BufferSetFormat {
            path,
            revision,
            encoding,
            bom,
            eol,
        })
        .await
    }

    /// Inspect the disk or resolve a conflict at a known revision.
    pub async fn buffer_refresh(
        workspace: u32,
        path: String,
        action: String,
        revision: Option<u64>,
    ) -> Result<String, String> {
        let action = match action.as_str() {
            "check" => BufferRefreshAction::Check,
            "reload" => BufferRefreshAction::Reload,
            "keep" => BufferRefreshAction::Keep,
            _ => return Err("Unknown buffer refresh action".into()),
        };
        buffer_request(workspace, Request::BufferRefresh {
            path,
            action,
            revision,
        })
        .await
    }

    /// Request a feature from the daemon's language servers for a buffer revision.
    pub async fn lsp_request(
        workspace: u32,
        path: String,
        language: String,
        revision: u64,
        feature: String,
        line: Option<u32>,
        character: Option<u32>,
    ) -> Result<String, String> {
        let feature: LspFeature = serde_json::from_value(feature.into())
            .map_err(|_| "Unknown language server feature")?;
        let position = line
            .zip(character)
            .map(|(line, character)| LspPosition { line, character });
        background_request(
            workspace, Lane::Language,
            Request::LspRequest {
                path,
                language,
                revision,
                feature,
                position,
            },
        )
        .await
    }

    /// Read diagnostics reported across workspace files.
    pub async fn lsp_workspace_diagnostics(workspace: u32) -> Result<String, String> {
        background_request(workspace, Lane::Language, Request::LspWorkspaceDiagnostics).await
    }

    /// Resolve a language-server file URI to a file in the open workspace.
    pub async fn lsp_resolve(workspace: u32, uri: String) -> Result<String, String> {
        background_request(workspace, Lane::Language, Request::LspResolve { uri }).await
    }

    /// Resolve a JSON array of language-server file URIs against the open workspace.
    pub async fn lsp_resolve_many(workspace: u32, uris_json: String) -> Result<String, String> {
        let uris: Vec<String> =
            serde_json::from_str(&uris_json).map_err(|error| error.to_string())?;
        background_request(workspace, Lane::Language, Request::LspResolveMany { uris }).await
    }

    /// Query matching workspace symbol providers across the open workspace.
    pub async fn lsp_workspace_symbols(
        workspace: u32,
        query: String,
        language: Option<String>,
    ) -> Result<String, String> {
        background_request(
            workspace, Lane::Language,
            Request::LspWorkspaceSymbols { query, language },
        )
        .await
    }

    /// Ask matching language servers whether rename is allowed and get its range/placeholder.
    pub async fn lsp_prepare_rename(
        workspace: u32,
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
    ) -> Result<String, String> {
        background_request(
            workspace, Lane::Language,
            Request::LspPrepareRename {
                path,
                language,
                revision,
                position: LspPosition { line, character },
            },
        )
        .await
    }

    /// Ask matching language servers to compute a workspace edit renaming the symbol at `(line, character)`.
    pub async fn lsp_rename(
        workspace: u32,
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
        new_name: String,
    ) -> Result<String, String> {
        background_request(
            workspace, Lane::Language,
            Request::LspRename {
                path,
                language,
                revision,
                position: LspPosition { line, character },
                new_name,
            },
        )
        .await
    }

    /// Ask matching language servers for code actions with diagnostics and an optional kind filter.
    #[allow(clippy::too_many_arguments)]
    pub async fn lsp_code_actions(
        workspace: u32,
        path: String,
        language: String,
        revision: u64,
        start_line: u32,
        start_character: u32,
        end_line: u32,
        end_character: u32,
        diagnostics_json: String,
        only: Option<Vec<String>>,
    ) -> Result<String, String> {
        let diagnostics: Vec<serde_json::Value> =
            serde_json::from_str(&diagnostics_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Language,
            Request::LspCodeActions {
                path,
                language,
                revision,
                start: LspPosition {
                    line: start_line,
                    character: start_character,
                },
                end: LspPosition {
                    line: end_line,
                    character: end_character,
                },
                diagnostics,
                only: only.unwrap_or_default(),
            },
        )
        .await
    }

    /// Resolve a deferred code action on `server`.
    pub async fn lsp_code_action_resolve(
        workspace: u32,
        server: String,
        action_json: String,
    ) -> Result<String, String> {
        let action: serde_json::Value =
            serde_json::from_str(&action_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Language,
            Request::LspCodeActionResolve { server, action },
        )
        .await
    }

    /// Execute a language server command on `server`, applying any server-sent workspace edits transactionally.
    pub async fn lsp_execute_command(
        workspace: u32,
        server: String,
        command: String,
        arguments_json: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let arguments: Vec<serde_json::Value> =
            serde_json::from_str(&arguments_json).map_err(|error| error.to_string())?;
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Language,
            Request::LspExecuteCommand {
                server,
                command,
                arguments,
                known_revisions,
            },
        )
        .await
    }

    /// Validate a WorkspaceEdit JSON against open buffer revisions and disk state and generate per-file diff previews.
    pub async fn lsp_workspace_edit_preview(
        workspace: u32,
        title: Option<String>,
        edit_json: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let edit: serde_json::Value =
            serde_json::from_str(&edit_json).map_err(|error| error.to_string())?;
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Language,
            Request::LspWorkspaceEditPreview {
                title,
                edit,
                known_revisions,
            },
        )
        .await
    }

    /// Apply a previously previewed workspace edit transactionally after re-checking open buffer revisions and disk state.
    pub async fn lsp_workspace_edit_apply(
        workspace: u32,
        proposal_id: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Language,
            Request::LspWorkspaceEditApply {
                proposal_id,
                known_revisions,
            },
        )
        .await
    }

    /// Discard a pending workspace edit proposal.
    pub async fn lsp_workspace_edit_cancel(workspace: u32, proposal_id: String) -> Result<String, String> {
        background_request(
            workspace, Lane::Language,
            Request::LspWorkspaceEditCancel { proposal_id },
        )
        .await
    }

    /// Inspect status of configured language servers for the open workspace.
    pub async fn lsp_server_status(workspace: u32) -> Result<String, String> {
        background_request(workspace, Lane::Language, Request::LspServerStatus).await
    }

    /// Fetch bounded logs captured from a configured language server.
    pub async fn lsp_server_logs(workspace: u32, server: String, tail: Option<u32>) -> Result<String, String> {
        background_request(
            workspace, Lane::Language,
            Request::LspServerLogs {
                server,
                tail: tail.map(|value| value as usize),
            },
        )
        .await
    }

    /// Start, stop, or restart an individual configured language server.
    pub async fn lsp_server_control(workspace: u32, server: String, action: String) -> Result<String, String> {
        let action = match action.as_str() {
            "start" => LspServerAction::Start,
            "stop" => LspServerAction::Stop,
            "restart" => LspServerAction::Restart,
            _ => return Err("Unknown language server control action".into()),
        };
        background_request(
            workspace, Lane::Language,
            Request::LspServerControl { server, action },
        )
        .await
    }

    /// Find workspace paths by name or fuzzy path match.
    pub async fn quick_open(workspace: u32, query: String, limit: u16) -> Result<String, String> {
        background_request(workspace, Lane::Search, Request::QuickOpen { query, limit }).await
    }

    /// Search bounded workspace file contents on the daemon host.
    pub async fn workspace_search(workspace: u32, query: String, limit: u16) -> Result<String, String> {
        background_request(workspace, Lane::Search, Request::WorkspaceSearch { query, limit }).await
    }

    /// Search workspace file contents and open buffers with options, globs, and cancellation ID.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_search_query(
        workspace: u32,
        search_id: Option<String>,
        query: String,
        limit: u16,
        case_sensitive: bool,
        whole_word: bool,
        regex: bool,
        include_json: String,
        exclude_json: String,
        respect_ignore: bool,
    ) -> Result<String, String> {
        let include: Vec<String> =
            serde_json::from_str(&include_json).map_err(|error| error.to_string())?;
        let exclude: Vec<String> =
            serde_json::from_str(&exclude_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Search,
            Request::WorkspaceSearchQuery {
                search_id,
                query,
                limit,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
            },
        )
        .await
    }

    /// Cancel an active daemon-side workspace search.
    pub async fn workspace_search_cancel(workspace: u32, search_id: String) -> Result<(), String> {
        background_request(
            workspace, Lane::Cancel,
            Request::WorkspaceSearchCancel { search_id },
        )
        .await
        .map(|_| ())
    }

    /// Compute a revision-checked preview for replacing across workspace files and open buffers.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_replace_preview(
        workspace: u32,
        query: String,
        replacement: String,
        case_sensitive: bool,
        whole_word: bool,
        regex: bool,
        include_json: String,
        exclude_json: String,
        respect_ignore: bool,
        files_json: Option<String>,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let include: Vec<String> =
            serde_json::from_str(&include_json).map_err(|error| error.to_string())?;
        let exclude: Vec<String> =
            serde_json::from_str(&exclude_json).map_err(|error| error.to_string())?;
        let files: Option<Vec<String>> = match files_json {
            Some(raw) => Some(serde_json::from_str(&raw).map_err(|error| error.to_string())?),
            None => None,
        };
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            workspace, Lane::Search,
            Request::WorkspaceReplacePreview {
                query,
                replacement,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
                files,
                known_revisions,
            },
        )
        .await
    }

    /// Apply a previously previewed workspace replace transactionally across files and open buffers.
    pub async fn workspace_replace_apply(
        workspace: u32,
        proposal_id: String,
        known_revisions_json: String,
        files_json: Option<String>,
    ) -> Result<String, String> {
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        let files: Option<Vec<String>> = match files_json {
            Some(raw) => Some(serde_json::from_str(&raw).map_err(|error| error.to_string())?),
            None => None,
        };
        background_request(
            workspace, Lane::Search,
            Request::WorkspaceReplaceApply {
                proposal_id,
                known_revisions,
                files,
            },
        )
        .await
    }

    /// Discard a pending workspace replace preview proposal.
    pub async fn workspace_replace_cancel(workspace: u32, proposal_id: String) -> Result<(), String> {
        background_request(
            workspace, Lane::Search,
            Request::WorkspaceReplaceCancel { proposal_id },
        )
        .await
        .map(|_| ())
    }

    /// The status of the repository shown, or of the one in `folder` of the workspace.
    pub async fn git_status(workspace: u32, folder: Option<String>) -> Result<String, String> {
        git_request(workspace, match folder {
            Some(folder) => crate::repositories::status_of(folder),
            None => Request::GitStatus,
        })
        .await
    }

    /// Compare a workspace file against HEAD on the daemon host.
    pub async fn git_diff(workspace: u32, path: String) -> Result<String, String> {
        git_request(workspace, Request::GitDiff { path }).await
    }

    /// Stage unstaged or untracked changes for a workspace file.
    pub async fn git_stage(workspace: u32, path: String) -> Result<(), String> {
        git_done(workspace, Request::GitStage { path }).await
    }

    /// Unstage staged changes for a workspace file.
    pub async fn git_unstage(workspace: u32, path: String) -> Result<(), String> {
        git_done(workspace, Request::GitUnstage { path }).await
    }

    /// Restore a tracked file (including staged changes) to HEAD.
    pub async fn git_revert(workspace: u32, path: String) -> Result<(), String> {
        git_done(workspace, Request::GitRevert { path }).await
    }

    /// Delete an untracked file from the workspace.
    pub async fn git_remove_untracked(workspace: u32, path: String) -> Result<(), String> {
        git_done(workspace, Request::GitRemoveUntracked { path }).await
    }

    /// Commit staged changes in the repository root.
    pub async fn git_commit(workspace: u32, message: String) -> Result<(), String> {
        git_done(workspace, Request::GitCommit { message }).await
    }

    /// Fetch and integrate changes from the configured remote tracking branch.
    pub async fn git_pull(workspace: u32) -> Result<String, String> {
        git_request(workspace, Request::GitPull).await
    }

    /// Update remote refs with committed local objects.
    pub async fn git_push(workspace: u32) -> Result<String, String> {
        git_request(workspace, Request::GitPush).await
    }

    /// List commit history for the repository or a single file.
    pub async fn git_log(workspace: u32, path: Option<String>, limit: Option<u32>) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        git_request(workspace, Request::GitLog { path, limit }).await
    }

    /// List the commit graph of every branch, or of `rev`, newest first.
    pub async fn git_graph(
        workspace: u32,
        limit: Option<u32>,
        skip: Option<u32>,
        rev: Option<String>,
    ) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        git_request(workspace, Request::GitGraph { limit, skip, rev }).await
    }

    /// The workspace's repositories, as folders, and the one the window shows.
    pub fn git_repositories(workspace: u32, folders: Vec<String>, shown: String) {
        crate::repositories::choose(workspace, folders, shown);
    }

    /// Sends one of the daemon's Git requests (`GitRequest` as JSON, such as
    /// `{"op":"branches"}`) and returns its reply as JSON.
    pub async fn git(workspace: u32, request: String) -> Result<String, String> {
        let request = serde_json::from_str(&request).map_err(|error| error.to_string())?;
        git_request(workspace, Request::Git { request }).await
    }

    /// Send a request to the daemon beside the window's own, so that a slow
    /// one holds nothing up: `src/daemon.ts` has the types.
    pub async fn ask(workspace: u32, request: String) -> Result<String, String> {
        let request = serde_json::from_str(&request).map_err(|error| error.to_string())?;
        ask(workspace, request).await
    }

    /// List Git worktrees for the open repository, including dirty and upstream counts.
    pub async fn git_worktree_list(workspace: u32) -> Result<String, String> {
        git_request(workspace, Request::GitWorktreeList).await
    }

    /// Add a Git worktree. `path` is absolute, or relative to the parent of the repository.
    /// `create_branch` creates `branch` from optional `base`; otherwise `branch` must already exist.
    pub async fn git_worktree_add(
        workspace: u32,
        path: String,
        branch: String,
        create_branch: bool,
        base: Option<String>,
    ) -> Result<String, String> {
        git_request(workspace, Request::GitWorktreeAdd {
            path,
            branch,
            create_branch,
            base,
        })
        .await
    }

    /// Remove a clean linked worktree and return the updated list. The branch is kept.
    pub async fn git_worktree_remove(workspace: u32, path: String) -> Result<String, String> {
        git_request(workspace, Request::GitWorktreeRemove { path }).await
    }

    /// Fetch commit metadata and changed files for a single revision.
    pub async fn git_commit_show(workspace: u32, rev: String) -> Result<String, String> {
        git_request(workspace, Request::GitCommitShow { rev }).await
    }

    /// Compare two Git refs (`Worktree`, `Index`, or `Commit`) for one file.
    pub async fn git_diff_between(
        workspace: u32,
        path: String,
        base_json: Option<String>,
        target_json: Option<String>,
        context_path: Option<String>,
    ) -> Result<String, String> {
        let base = git_ref(base_json)?;
        let target = git_ref(target_json)?;
        git_request(workspace, Request::GitDiffBetween {
            path,
            base,
            target,
            context_path,
        })
        .await
    }

    /// Stage, unstage, or revert a single unified diff hunk for a workspace file.
    pub async fn git_apply_hunk(workspace: u32, path: String, patch: String, action: String) -> Result<(), String> {
        let action: GitHunkAction = serde_json::from_value(action.into())
            .map_err(|error| format!("Unsupported hunk action: {error}"))?;
        git_request(workspace, Request::GitApplyHunk {
            path,
            patch,
            action,
        })
        .await
        .map(|_| ())
    }

    /// Load index merge-conflict stages (base, current, incoming) for a workspace file.
    pub async fn git_conflict_stages(workspace: u32, path: String) -> Result<String, String> {
        git_request(workspace, Request::GitConflictStages { path }).await
    }

    /// List daemon-owned PTYs in the current workspace.
    pub async fn pty_list(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::PtyList, |response| match response {
                Response::PtyList { sessions } => {
                    serde_json::to_string(&sessions).map_err(|e| e.to_string())
                }
                _ => Err("Unexpected PTY list response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Launch a shell or configured coding agent on the daemon host.
    pub async fn pty_spawn(workspace: u32, agent: Option<String>, rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::PtySpawn {
                    agent,
                    size: TerminalSize { rows, cols },
                },
                |response| match response {
                    Response::PtySpawned { session } => {
                        serde_json::to_string(&session).map_err(|e| e.to_string())
                    }
                    _ => Err("Unexpected PTY spawn response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Exchange input and replay output from the client's cursor.
    pub async fn pty_exchange(
        workspace: u32,
        id: String,
        offset: u64,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<String, String> {
        blocking(move || with_client_request(
                workspace,
            Request::PtyExchange {
                id, offset, data: input.into_bytes(),
                size: (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
            },
            |response| match response {
                Response::PtyUpdate { data, offset, dropped, eof, cwd } => {
                    // An incomplete UTF-8 sequence stays in daemon history for the next read.
                    let mut tail = Vec::new();
                    let text = terminal_text(&mut tail, data, eof);
                    let offset = offset - tail.len() as u64;
                    Ok(serde_json::json!({ "text": text, "offset": offset, "dropped": dropped, "eof": eof, "cwd": cwd }).to_string())
                }
                _ => Err("Unexpected PTY exchange response".into()),
            }
        )).await.map_err(|error| error.to_string())?
    }

    /// Wait up to `timeout_ms` for pushed output of a workspace PTY after
    /// `offset`. Returns the same shape as `pty_exchange` without a round trip
    /// per read: the daemon pushes output over the window's event stream.
    pub async fn pty_stream_next(
        workspace: u32,
        id: String,
        offset: u64,
        timeout_ms: u32,
    ) -> Result<String, String> {
        blocking(move || {
            let chunk = crate::stream::pty_next(
                workspace,
                id,
                offset,
                std::time::Duration::from_millis(timeout_ms.into()),
            )?;
            serde_json::to_string(&chunk).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Send input and an optional new size to a workspace PTY over the event
    /// stream, without waiting for a reply.
    pub async fn pty_stream_send(
        workspace: u32,
        id: String,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<(), String> {
        blocking(move || {
            crate::stream::pty_send(
                workspace,
                id,
                input,
                (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stop pushing a workspace PTY's output to this window.
    pub async fn pty_stream_close(workspace: u32, id: String) -> Result<(), String> {
        blocking(move || crate::stream::pty_detach(workspace, id))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Wait up to `timeout_ms` for language server activity, a change to the
    /// workspace PTY list, structured agent events, files that changed on disk,
    /// or client commands after `commands_after`. Returns `{lsp, lsp_installs,
    /// ptys, commands, agents, agent_events, files, files_watched}`. Pass `lsp` and `ptys` back as seen. Agent events are
    /// drained on each call; `agents` is the latest roster generation.
    pub async fn workspace_events_next(
        workspace: u32,
        lsp_seen: u64,
        ptys_seen: u64,
        commands_after: u64,
        timeout_ms: u32,
    ) -> Result<String, String> {
        blocking(move || {
            let events = crate::stream::workspace_next(
                workspace,
                lsp_seen,
                ptys_seen,
                commands_after,
                std::time::Duration::from_millis(timeout_ms.into()),
            )?;
            serde_json::to_string(&events).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Resolve a path relative to a daemon-owned PTY.
    pub async fn pty_resolve(workspace: u32, id: String, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::PtyResolve { id, path },
                |response| match response {
                    Response::TerminalResolved { path } => Ok(path),
                    _ => Err("Unexpected PTY path response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List structured agent sessions for the open workspace.
    pub async fn agent_list(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::AgentList, |response| match response {
                Response::AgentList { sessions } => {
                    serde_json::to_string(&sessions).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent list response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List the structured agent sessions of every workspace on the
    /// connected daemon, as `[{root, sessions}]` sorted by root.
    pub async fn agent_list_all(workspace: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::AgentListAll, |response| match response {
                Response::AgentListAll { workspaces } => {
                    serde_json::to_string(&workspaces).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent list response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Replay transcript events with `seq` greater than `after`. `after` of 0
    /// is the full transcript.
    pub async fn agent_attach(workspace: u32, id: String, after: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::AgentAttach { id, after },
                |response| match response {
                    Response::AgentAttached { session, events } => serde_json::to_string(
                        &serde_json::json!({ "session": session, "events": events }),
                    )
                    .map_err(|error| error.to_string()),
                    _ => Err("Unexpected agent attach response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Answer a pending permission request. A blank `option_id` cancels it.
    pub async fn agent_permission(
        workspace: u32,
        id: String,
        request_id: String,
        option_id: Option<String>,
    ) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::AgentPermission {
                    id,
                    request_id,
                    option_id: blank_to_none(option_id),
                },
                |response| match response {
                    Response::AgentUpdated { session } => {
                        serde_json::to_string(&session).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected agent permission response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Cancel the current turn. The session stays in the daemon.
    pub async fn agent_cancel(workspace: u32, id: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(workspace, Request::AgentCancel { id }, |response| match response {
                Response::AgentUpdated { session } => {
                    serde_json::to_string(&session).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent cancel response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stop the agent process and drop the session.
    pub async fn agent_close(workspace: u32, id: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(workspace, Request::AgentClose { id }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected agent close response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Start an idle copy of a session's conversation. A `before_seq` above 0
    /// keeps only the events before it, so the copy starts from an earlier
    /// message. 0 copies the whole conversation.
    pub async fn agent_fork(workspace: u32, id: String, before_seq: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::AgentFork {
                    id,
                    before_seq: (before_seq > 0).then_some(before_seq),
                },
                |response| match response {
                    Response::AgentStarted { session } => {
                        serde_json::to_string(&session).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected agent fork response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Any other request about agents: `request` is an `AgentRequest` of the
    /// protocol as JSON, and the answer is its `AgentReply`.
    pub async fn agent_request(workspace: u32, request: String) -> Result<String, String> {
        let request = serde_json::from_str(&request)
            .map_err(|error| format!("bad agent request: {error}"))?;
        blocking(move || {
            with_client_request(workspace, Request::Agent { request }, |response| match response {
                Response::Agent { reply } => {
                    serde_json::to_string(&reply).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Ask a side question about a session. The answer runs in a side session
    /// and is never added to the session itself.
    pub async fn agent_side_question(workspace: u32, id: String, text: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::AgentSideQuestion { id, text },
                |response| match response {
                    Response::AgentStarted { session } => {
                        serde_json::to_string(&session).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected agent side question response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// End a daemon-owned PTY and release its transcript.
    pub async fn pty_close(workspace: u32, id: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(workspace, Request::PtyClose { id }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected PTY close response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Poll client commands queued for this workspace after `after`.
    pub async fn client_command_poll(workspace: u32, after: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::ClientCommandPoll { after },
                |response| match response {
                    Response::ClientCommands { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected client command response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Mark a client command done and store its optional result.
    pub async fn client_command_done(workspace: u32, id: u64, result: Option<String>) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                workspace,
                Request::ClientCommandDone { id, result },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected client command response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }
}
