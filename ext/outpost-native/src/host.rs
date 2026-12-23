//! The `WorkspaceHost` module the UI calls. Methods stay thin and delegate to
//! the connection, configuration, stream and dev container modules.

use crate::config::*;
use crate::connection::*;
use crate::devcontainer::*;
use crate::terminal::terminal_text;
use nsh_core::prelude::*;
use outpost::remote;
use outpost::{
    Client, DaemonStatusInfo, Target, container_remote_user, describe_request_error,
    restart_container_daemon, restart_local_daemon, restart_ssh_daemon, stop_container_daemon,
    stop_local_daemon, stop_ssh_daemon,
};
use outpost_protocol::{
    AgentBackend, BufferRefreshAction, BufferRevision, GitDiffRef, GitHunkAction, LspFeature,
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

pub(crate) fn daemon_config_request(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::DaemonConfig { path, json } => {
            serde_json::to_string(&ConfigPayload { path, json }).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected daemon configuration response".into()),
    })
}

pub(crate) fn extension_entries(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::Extensions { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected extensions response".into()),
    })
}

pub(crate) fn extension_run(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::ExtensionRun { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected extension response".into()),
    })
}

pub(crate) fn workspace_config_request(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::WorkspaceConfig { path, json } => serde_json::to_string(&ConfigPayload {
            path: Some(path),
            json,
        })
        .map_err(|error| error.to_string()),
        _ => Err("Unexpected workspace configuration response".into()),
    })
}

/// Lists and reads files in the connected workspace.
#[module]
pub struct WorkspaceHost;

#[module]
impl WorkspaceHost {
    /// Open the workspace selected by the launcher and list its root.
    pub async fn open(approve_upgrade: bool) -> Result<String, String> {
        blocking(move || open_workspace(approve_upgrade, false))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Open an explicitly selected local path or SSH target (`host:path`).
    pub async fn open_target(target: String, approve_upgrade: bool) -> Result<String, String> {
        blocking(move || {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err("Workspace target cannot be empty".into());
            }
            let target = Target::parse(trimmed).map_err(|error| format!("{error:#}"))?;
            open_workspace_target(target, approve_upgrade, false)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Return current daemon connection state.
    pub async fn connection_status() -> Result<String, String> {
        blocking(move || {
            let connected = connection()?.is_some();
            let host = LAST_TARGET
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().and_then(Target::host_label));
            let reason = DISCONNECT_REASON.lock().ok().and_then(|r| r.clone());
            serde_json::to_string(&ConnectionSnapshot {
                connected,
                host,
                reason,
            })
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read persisted desktop client state (last workspace, open tabs, active file, explorer folder).
    pub async fn client_state() -> Result<String, String> {
        blocking(move || read_client_state_at(client_state_path().as_deref()))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update persisted desktop client state atomically.
    pub async fn client_state_update(json: String) -> Result<String, String> {
        blocking(move || write_client_state_at(client_state_path().as_deref(), json))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Query daemon status (PID, version, protocol, uptime, active sessions, config path).
    pub async fn daemon_status() -> Result<String, String> {
        blocking(move || {
            let target = active_target().ok();
            let host = target.as_ref().and_then(Target::host_label);
            {
                let mut conn = connection()?;
                if let Some(session) = conn.as_mut() {
                    match session.client.daemon_status() {
                        Ok(info) => {
                            return serde_json::to_string(&DaemonStatusPayload::from_info(
                                host, info,
                            ))
                            .map_err(|error| error.to_string());
                        }
                        Err(error) => {
                            let (transport, message) =
                                tag_request_error(describe_request_error(error));
                            if transport {
                                *conn = None;
                                drop(conn);
                                drop_all_connections(Some(
                                    message.trim_start_matches(DISCONNECT_PREFIX).to_owned(),
                                ));
                            } else {
                                return Err(message);
                            }
                        }
                    }
                }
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
    pub async fn daemon_stop() -> Result<(), String> {
        blocking(move || {
            let target = active_target().ok();
            drop_all_connections(Some("Daemon stopped".into()));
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
    pub async fn daemon_restart() -> Result<String, String> {
        blocking(move || {
            let target = active_target()?;
            drop_all_connections(Some("Restarting daemon".into()));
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
            open_workspace(false, true)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List entries in a workspace-relative directory.
    pub async fn list(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::List { path }, |response| match response {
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
    pub async fn list_many(paths: Vec<String>) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::ListMany { paths }, |response| match response {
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
    pub async fn explorer_rename(from: String, to: String, overwrite: bool) -> Result<(), String> {
        blocking(move || {
            with_client_request(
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
    pub async fn explorer_delete(path: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(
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
    pub async fn explorer_create(path: String, directory: bool) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::ExplorerCreate { path, directory }, |response| {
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
    pub async fn read(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::Read { path }, |response| match response {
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
    pub async fn block_request(request_json: String) -> Result<String, String> {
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
            with_client_request(request, |response| {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Connect to another host's workspace (a local path or `host:path`)
    /// beside this window's own, and list its root:
    /// `{target, root, host, entries}`.
    pub async fn peer_open(target: String) -> Result<String, String> {
        blocking(move || crate::peers::open(&target))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Close another host's connection.
    pub async fn peer_close(target: String) -> Result<(), String> {
        blocking(move || crate::peers::close(&target))
            .await
            .map_err(|error| error.to_string())?
    }

    /// The other hosts open in this window, as a JSON list of targets.
    pub async fn peer_targets() -> Result<String, String> {
        blocking(move || {
            serde_json::to_string(&crate::peers::targets()?).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List a folder on another host ("" is this window's own).
    pub async fn peer_list(target: String, path: String) -> Result<String, String> {
        blocking(move || crate::peers::list(&target, &path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Stat a file on another host ("" is this window's own).
    pub async fn peer_stat(target: String, path: String) -> Result<String, String> {
        blocking(move || crate::peers::stat(&target, &path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read a page of a file on another host, as `fs_read_range` does.
    pub async fn peer_read_range(
        target: String,
        path: String,
        offset: u64,
        len: u64,
    ) -> Result<String, String> {
        blocking(move || crate::peers::read_range(&target, &path, offset, len))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Copy a file or folder from one host to another ("" is this window's
    /// own); nothing on the destination is replaced. `{files, bytes}`.
    pub async fn peer_copy(
        from: String,
        from_path: String,
        to: String,
        to_path: String,
    ) -> Result<String, String> {
        blocking(move || crate::peers::copy(&from, &from_path, &to, &to_path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Copy a file from this computer (a file manager drop) to a host.
    pub async fn copy_local_file(
        local_path: String,
        to: String,
        to_path: String,
    ) -> Result<String, String> {
        blocking(move || crate::peers::copy_local(&local_path, &to, &to_path))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Ports that programs in this workspace's terminals listen on:
    /// `[{port, address, pid, command, pty}]`.
    pub async fn listening_ports() -> Result<String, String> {
        blocking(crate::forward::listening_ports)
            .await
            .map_err(|error| error.to_string())?
    }

    /// The permission requests the workspace's agent sessions wait on, as
    /// JSON `PendingPrompt`s. Any window may answer one with `agent_permission`.
    pub async fn prompt_list() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::PromptList, |response| match response {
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
    pub async fn agent_touches() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::AgentTouches, |response| match response {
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
    pub async fn window_blocks(report: String) -> Result<(), String> {
        #[derive(serde::Deserialize)]
        struct Report {
            kinds: Vec<outpost_protocol::BlockKindInfo>,
            blocks: Vec<outpost_protocol::BlockInstance>,
        }
        let report: Report = serde_json::from_str(&report).map_err(|error| error.to_string())?;
        blocking(move || {
            with_client_request(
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
    pub async fn selection_set(paths: Vec<String>) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::SelectionSet { paths }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected selection response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Make a workspace port reachable from this computer (an SSH tunnel for a
    /// remote workspace): `{port, local_port, url, tunnel}`.
    pub async fn forward_port(port: u32) -> Result<String, String> {
        blocking(move || crate::forward::forward(u16::try_from(port).map_err(|_| "bad port")?))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Stop the tunnel of a forwarded port.
    pub async fn stop_forward(port: u32) -> Result<(), String> {
        blocking(move || crate::forward::stop(u16::try_from(port).map_err(|_| "bad port")?))
            .await
            .map_err(|error| error.to_string())?
    }

    /// The ports with a running tunnel, as `[[port, local_port]]`.
    pub async fn port_tunnels() -> Result<String, String> {
        blocking(crate::forward::tunnels)
            .await
            .map_err(|error| error.to_string())?
    }

    /// List a zip or tar archive's members: `{entries: [{path, kind, size}], truncated}`.
    pub async fn fs_archive_list(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::ArchiveList { path }, |response| match response {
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
        path: String,
        member: String,
        offset: u64,
        len: u64,
    ) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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
        path: String,
        member: String,
        dest: String,
    ) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::ArchiveExtract { path, member, dest }, |response| {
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
    pub async fn fs_stat(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::FsStat { path }, |response| match response {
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
    pub async fn fs_read_range(path: String, offset: u64, len: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::FsReadRange { path, offset, len }, |response| {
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
    pub async fn fs_image(path: String, mime: String) -> Result<String, String> {
        blocking(move || {
            let mut bytes = Vec::new();
            loop {
                let offset = bytes.len() as u64;
                let request = Request::FsReadRange {
                    path: path.clone(),
                    offset,
                    len: outpost_protocol::FS_RANGE_LIMIT,
                };
                let done = with_client_request(request, |response| match response {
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

    /// A hex dump of `len` bytes (at most 64 KiB) from `offset`:
    /// `{offset, size, eof, lines: [{offset, hex, ascii}]}`.
    pub async fn fs_hex(path: String, offset: u64, len: u64) -> Result<String, String> {
        let len = len.min(64 * 1024);
        blocking(move || {
            with_client_request(Request::FsReadRange { path, offset, len }, |response| {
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
                with_client_request(request, |response| match response {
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

    /// Read the local desktop client configuration.
    pub async fn client_config() -> Result<String, String> {
        blocking(move || {
            let payload = read_client_config_at(client_config_path().as_deref())?;
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Draw a Mermaid diagram as `{uri, width, height}`: a PNG data URI and its
    /// size in points. `palette` is the window's colors as JSON.
    pub async fn render_mermaid(source: String, palette: String) -> Result<String, String> {
        blocking(move || {
            let palette = serde_json::from_str(&palette).unwrap_or_default();
            let diagram = crate::mermaid::render_guarded(&source, &palette)?;
            serde_json::to_string(&diagram).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Saved `theme` name from the client config. Missing values are empty.
    pub fn client_theme() -> String {
        read_client_theme_at(client_config_path().as_deref())
    }

    /// Saved `locale` from the client config. Missing values are `auto`.
    pub fn client_locale() -> String {
        read_client_locale_at(client_config_path().as_deref())
    }

    /// Process locale: `LC_ALL`, then `LC_MESSAGES`, then `LANG`. Windows returns `en`.
    pub fn process_locale() -> String {
        read_process_locale()
    }

    /// Read `themes/*.json` from the client config directory as `[{file, text}]`.
    pub fn theme_files() -> Result<String, String> {
        let files = read_theme_files_at(client_config_path().as_deref())?;
        serde_json::to_string(&files).map_err(|error| error.to_string())
    }

    /// Validate and write the local desktop client configuration.
    pub async fn client_config_update(json: String) -> Result<String, String> {
        blocking(move || {
            let payload = write_client_config_at(client_config_path().as_deref(), json)?;
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read the daemon configuration JSON and file path.
    pub async fn daemon_config() -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update and reload the daemon configuration JSON without restarting the daemon.
    pub async fn daemon_config_update(json: String) -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Reload the daemon configuration from disk without restarting the daemon.
    pub async fn daemon_reload() -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonReload))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Whether the coding agents on the daemon's host have outpost's skill and
    /// session hook; `action` "install" or "remove" changes that. JSON with
    /// `agents` (`name`, `present`, `skill_path`, `skill`, `hook_path`, `hook`)
    /// and `changed`.
    pub async fn agent_setup(action: String) -> Result<String, String> {
        blocking(move || {
            let action = match action.as_str() {
                "status" => outpost_protocol::AgentSetupAction::Status,
                "install" => outpost_protocol::AgentSetupAction::Install,
                "remove" => outpost_protocol::AgentSetupAction::Remove,
                other => return Err(format!("unknown agent setup action {other}")),
            };
            with_client_request(Request::AgentSetup { action }, |response| match response {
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
    pub async fn workspace_config() -> Result<String, String> {
        blocking(move || workspace_config_request(Request::WorkspaceConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update the open workspace's .outpost/settings.json file.
    pub async fn workspace_config_update(json: String) -> Result<String, String> {
        blocking(move || workspace_config_request(Request::WorkspaceConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the trust choice and detected environment for the open workspace.
    pub async fn workspace_trust() -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::WorkspaceTrust, |response| match response {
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
    pub async fn workspace_trust_set(choice: String) -> Result<String, String> {
        let choice = match choice.as_str() {
            "trusted" => outpost_protocol::TrustChoice::Trusted,
            "blocked" => outpost_protocol::TrustChoice::Blocked,
            "restricted" => outpost_protocol::TrustChoice::Restricted,
            _ => return Err("trust choice must be trusted, restricted, or blocked".into()),
        };
        blocking(move || {
            with_client_request(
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

    /// List user and workspace extensions for the open workspace.
    pub async fn list_extensions() -> Result<String, String> {
        blocking(move || extension_entries(Request::ListExtensions))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Enable or disable one extension in the open workspace.
    pub async fn set_extension_enabled(id: String, enabled: bool) -> Result<String, String> {
        blocking(move || extension_entries(Request::SetExtensionEnabled { id, enabled }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Clone an extension from a Git URL into the daemon's user extensions.
    pub async fn install_extension(
        url: String,
        git_ref: String,
        update: bool,
    ) -> Result<String, String> {
        blocking(move || {
            extension_entries(Request::InstallExtension {
                url,
                git_ref: (!git_ref.is_empty()).then_some(git_ref),
                update,
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Remove an extension that was installed from a URL.
    pub async fn uninstall_extension(id: String) -> Result<String, String> {
        blocking(move || extension_entries(Request::UninstallExtension { id }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// An extension's settings: `{id, values, secrets_set}`.
    pub async fn extension_settings(id: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::ExtensionSettings { id },
                |response| match response {
                    Response::ExtensionSettings { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected extension settings response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Change an extension's settings from a JSON object of key to value
    /// (null clears one).
    pub async fn set_extension_settings(id: String, values: String) -> Result<String, String> {
        blocking(move || {
            let values: std::collections::BTreeMap<String, serde_json::Value> =
                serde_json::from_str(&values).map_err(|error| error.to_string())?;
            with_client_request(Request::SetExtensionSettings { id, values }, |response| {
                match response {
                    Response::ExtensionSettings { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected extension settings response".into()),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read extension manifests again.
    pub async fn reload_extensions() -> Result<String, String> {
        blocking(move || extension_entries(Request::ReloadExtensions))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Run one contributed command in the workspace root.
    pub async fn run_extension_command(
        extension: String,
        command: String,
    ) -> Result<String, String> {
        blocking(move || extension_run(Request::RunExtensionCommand { extension, command }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Run one sidebar contribution and return its stdout unchanged.
    pub async fn run_extension_sidebar(
        extension: String,
        sidebar: String,
    ) -> Result<String, String> {
        blocking(move || extension_run(Request::RunExtensionSidebar { extension, sidebar }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// One step on a large file: `op` is a `LargeOp` as JSON. Returns the `large` response.
    pub async fn large(doc: u64, op: String) -> Result<String, String> {
        let op: outpost_protocol::LargeOp =
            serde_json::from_str(&op).map_err(|error| error.to_string())?;
        blocking(move || {
            with_client_request(Request::Large { doc, op }, |response| match response {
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
    pub async fn buffer_open(path: String) -> Result<String, String> {
        buffer_request(Request::BufferOpen { path }).await
    }

    /// List the workspace's recoverable draft paths.
    pub async fn buffer_drafts() -> Result<String, String> {
        buffer_request(Request::BufferDrafts).await
    }

    /// Replace the acknowledged revision with the editor's text.
    pub async fn buffer_edit(path: String, revision: u64, text: String) -> Result<String, String> {
        buffer_edit_request(path, revision, text).await
    }

    /// Write the accepted revision to disk.
    pub async fn buffer_save(path: String, revision: u64) -> Result<String, String> {
        buffer_request(Request::BufferSave { path, revision }).await
    }

    /// Read the file again with `encoding` and replace the buffer text.
    pub async fn buffer_reload_as(
        path: String,
        revision: u64,
        encoding: String,
    ) -> Result<String, String> {
        buffer_request(Request::BufferReloadAs {
            path,
            revision,
            encoding,
        })
        .await
    }

    /// Change the encoding, BOM, or line ending used the next time the buffer is saved.
    pub async fn buffer_set_format(
        path: String,
        revision: u64,
        encoding: Option<String>,
        bom: Option<bool>,
        eol: Option<String>,
    ) -> Result<String, String> {
        buffer_request(Request::BufferSetFormat {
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
        buffer_request(Request::BufferRefresh {
            path,
            action,
            revision,
        })
        .await
    }

    /// Request a feature from the daemon's language servers for a buffer revision.
    pub async fn lsp_request(
        path: String,
        language: String,
        revision: u64,
        feature: String,
        line: Option<u32>,
        character: Option<u32>,
    ) -> Result<String, String> {
        let feature = match feature.as_str() {
            "diagnostics" => LspFeature::Diagnostics,
            "hover" => LspFeature::Hover,
            "completion" => LspFeature::Completion,
            "signature_help" => LspFeature::SignatureHelp,
            "definition" => LspFeature::Definition,
            "references" => LspFeature::References,
            "implementation" => LspFeature::Implementation,
            "document_symbols" => LspFeature::DocumentSymbols,
            "formatting" => LspFeature::Formatting,
            _ => return Err("Unknown language server feature".into()),
        };
        let position = line
            .zip(character)
            .map(|(line, character)| LspPosition { line, character });
        background_request(
            &LANGUAGE_CLIENT,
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
    pub async fn lsp_workspace_diagnostics() -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspWorkspaceDiagnostics).await
    }

    /// Resolve a language-server file URI to a file in the open workspace.
    pub async fn lsp_resolve(uri: String) -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspResolve { uri }).await
    }

    /// Resolve a JSON array of language-server file URIs against the open workspace.
    pub async fn lsp_resolve_many(uris_json: String) -> Result<String, String> {
        let uris: Vec<String> =
            serde_json::from_str(&uris_json).map_err(|error| error.to_string())?;
        background_request(&LANGUAGE_CLIENT, Request::LspResolveMany { uris }).await
    }

    /// Query matching workspace symbol providers across the open workspace.
    pub async fn lsp_workspace_symbols(
        query: String,
        language: Option<String>,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceSymbols { query, language },
        )
        .await
    }

    /// Ask matching language servers whether rename is allowed and get its range/placeholder.
    pub async fn lsp_prepare_rename(
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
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
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
        new_name: String,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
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
            &LANGUAGE_CLIENT,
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
        server: String,
        action_json: String,
    ) -> Result<String, String> {
        let action: serde_json::Value =
            serde_json::from_str(&action_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspCodeActionResolve { server, action },
        )
        .await
    }

    /// Execute a language server command on `server`, applying any server-sent workspace edits transactionally.
    pub async fn lsp_execute_command(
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
            &LANGUAGE_CLIENT,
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
        title: Option<String>,
        edit_json: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let edit: serde_json::Value =
            serde_json::from_str(&edit_json).map_err(|error| error.to_string())?;
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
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
        proposal_id: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceEditApply {
                proposal_id,
                known_revisions,
            },
        )
        .await
    }

    /// Discard a pending workspace edit proposal.
    pub async fn lsp_workspace_edit_cancel(proposal_id: String) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceEditCancel { proposal_id },
        )
        .await
    }

    /// Inspect status of configured language servers for the open workspace.
    pub async fn lsp_server_status() -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspServerStatus).await
    }

    /// Fetch bounded logs captured from a configured language server.
    pub async fn lsp_server_logs(server: String, tail: Option<u32>) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspServerLogs {
                server,
                tail: tail.map(|value| value as usize),
            },
        )
        .await
    }

    /// Start, stop, or restart an individual configured language server.
    pub async fn lsp_server_control(server: String, action: String) -> Result<String, String> {
        let action = match action.as_str() {
            "start" => LspServerAction::Start,
            "stop" => LspServerAction::Stop,
            "restart" => LspServerAction::Restart,
            _ => return Err("Unknown language server control action".into()),
        };
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspServerControl { server, action },
        )
        .await
    }

    /// Find workspace paths by name or fuzzy path match.
    pub async fn quick_open(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::QuickOpen { query, limit }).await
    }

    /// Search bounded workspace file contents on the daemon host.
    pub async fn workspace_search(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::WorkspaceSearch { query, limit }).await
    }

    /// Search workspace file contents and open buffers with options, globs, and cancellation ID.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_search_query(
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
            &SEARCH_CLIENT,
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
    pub async fn workspace_search_cancel(search_id: String) -> Result<(), String> {
        background_request(
            &SEARCH_CANCEL_CLIENT,
            Request::WorkspaceSearchCancel { search_id },
        )
        .await
        .map(|_| ())
    }

    /// Compute a revision-checked preview for replacing across workspace files and open buffers.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_replace_preview(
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
            &SEARCH_CLIENT,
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
            &SEARCH_CLIENT,
            Request::WorkspaceReplaceApply {
                proposal_id,
                known_revisions,
                files,
            },
        )
        .await
    }

    /// Discard a pending workspace replace preview proposal.
    pub async fn workspace_replace_cancel(proposal_id: String) -> Result<(), String> {
        background_request(
            &SEARCH_CLIENT,
            Request::WorkspaceReplaceCancel { proposal_id },
        )
        .await
        .map(|_| ())
    }

    /// Inspect Git repository status in the open workspace.
    pub async fn git_status() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitStatus).await
    }

    /// Compare a workspace file against HEAD on the daemon host.
    pub async fn git_diff(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitDiff { path }).await
    }

    /// Stage unstaged or untracked changes for a workspace file.
    pub async fn git_stage(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitStage { path })
            .await
            .map(|_| ())
    }

    /// Unstage staged changes for a workspace file.
    pub async fn git_unstage(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitUnstage { path })
            .await
            .map(|_| ())
    }

    /// Restore a tracked file (including staged changes) to HEAD.
    pub async fn git_revert(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitRevert { path })
            .await
            .map(|_| ())
    }

    /// Delete an untracked file from the workspace.
    pub async fn git_remove_untracked(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitRemoveUntracked { path })
            .await
            .map(|_| ())
    }

    /// Commit staged changes in the repository root.
    pub async fn git_commit(message: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitCommit { message })
            .await
            .map(|_| ())
    }

    /// Fetch and integrate changes from the configured remote tracking branch.
    pub async fn git_pull() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitPull).await
    }

    /// Update remote refs with committed local objects.
    pub async fn git_push() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitPush).await
    }

    /// List commit history for the repository or a single file.
    pub async fn git_log(path: Option<String>, limit: Option<u32>) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        background_request(&GIT_CLIENT, Request::GitLog { path, limit }).await
    }

    /// List the commit graph across all refs, newest first.
    pub async fn git_graph(limit: Option<u32>, skip: Option<u32>) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        background_request(&GIT_CLIENT, Request::GitGraph { limit, skip }).await
    }

    /// List Git worktrees for the open repository, including dirty and upstream counts.
    pub async fn git_worktree_list() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitWorktreeList).await
    }

    /// Add a Git worktree. `path` is absolute, or relative to the parent of the repository.
    /// `create_branch` creates `branch` from optional `base`; otherwise `branch` must already exist.
    pub async fn git_worktree_add(
        path: String,
        branch: String,
        create_branch: bool,
        base: Option<String>,
    ) -> Result<String, String> {
        background_request(
            &GIT_CLIENT,
            Request::GitWorktreeAdd {
                path,
                branch,
                create_branch,
                base,
            },
        )
        .await
    }

    /// Remove a clean linked worktree and return the updated list. The branch is kept.
    pub async fn git_worktree_remove(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitWorktreeRemove { path }).await
    }

    /// Fetch commit metadata and changed files for a single revision.
    pub async fn git_commit_show(rev: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitCommitShow { rev }).await
    }

    /// Compare two Git refs (`Worktree`, `Index`, or `Commit`) for one file.
    pub async fn git_diff_between(
        path: String,
        base_json: Option<String>,
        target_json: Option<String>,
        context_path: Option<String>,
    ) -> Result<String, String> {
        let base: Option<GitDiffRef> = base_json
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| format!("Invalid Git base ref: {error}"))?;
        let target: Option<GitDiffRef> = target_json
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| format!("Invalid Git target ref: {error}"))?;
        background_request(
            &GIT_CLIENT,
            Request::GitDiffBetween {
                path,
                base,
                target,
                context_path,
            },
        )
        .await
    }

    /// Stage, unstage, or revert a single unified diff hunk for a workspace file.
    pub async fn git_apply_hunk(path: String, patch: String, action: String) -> Result<(), String> {
        let action = match action.as_str() {
            "stage" => GitHunkAction::Stage,
            "unstage" => GitHunkAction::Unstage,
            "revert" => GitHunkAction::Revert,
            _ => return Err(format!("Unsupported hunk action: {action}")),
        };
        background_request(
            &GIT_CLIENT,
            Request::GitApplyHunk {
                path,
                patch,
                action,
            },
        )
        .await
        .map(|_| ())
    }

    /// Load index merge-conflict stages (base, current, incoming) for a workspace file.
    pub async fn git_conflict_stages(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitConflictStages { path }).await
    }

    /// List daemon-owned PTYs in the current workspace.
    pub async fn pty_list() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::PtyList, |response| match response {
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
    pub async fn pty_spawn(agent: Option<String>, rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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
        id: String,
        offset: u64,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<String, String> {
        blocking(move || with_client_request(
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
        id: String,
        offset: u64,
        timeout_ms: u32,
    ) -> Result<String, String> {
        blocking(move || {
            let chunk = crate::stream::pty_next(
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
        id: String,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<(), String> {
        blocking(move || {
            crate::stream::pty_send(
                id,
                input,
                (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stop pushing a workspace PTY's output to this window.
    pub async fn pty_stream_close(id: String) -> Result<(), String> {
        blocking(move || crate::stream::pty_detach(id))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Wait up to `timeout_ms` for language server activity, a change to the
    /// workspace PTY list, structured agent events, or client commands after
    /// `commands_after`. Returns `{lsp, lsp_installs, ptys, commands, agents,
    /// agent_events}`. Pass `lsp` and `ptys` back as seen. Agent events are
    /// drained on each call; `agents` is the latest roster generation.
    pub async fn workspace_events_next(
        lsp_seen: u64,
        ptys_seen: u64,
        commands_after: u64,
        timeout_ms: u32,
    ) -> Result<String, String> {
        blocking(move || {
            let events = crate::stream::workspace_next(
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
    pub async fn pty_resolve(id: String, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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
    pub async fn agent_list() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::AgentList, |response| match response {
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
    pub async fn agent_list_all() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::AgentListAll, |response| match response {
                Response::AgentListAll { workspaces } => {
                    serde_json::to_string(&workspaces).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected agent list response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Start a structured agent session and send its first prompt.
    /// `model`, `cwd`, and `backend` are omitted when blank.
    pub async fn agent_start(
        agent: String,
        model: Option<String>,
        cwd: Option<String>,
        prompt: String,
        backend: Option<String>,
    ) -> Result<String, String> {
        let backend = parse_agent_backend(backend)?;
        blocking(move || {
            with_client_request(
                Request::AgentStart {
                    agent,
                    model: blank_to_none(model),
                    cwd: blank_to_none(cwd),
                    prompt,
                    backend,
                },
                |response| match response {
                    Response::AgentStarted { session } => {
                        serde_json::to_string(&session).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected agent start response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Replay transcript events with `seq` greater than `after`. `after` of 0
    /// is the full transcript.
    pub async fn agent_attach(id: String, after: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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

    /// Send a follow-up prompt. The session must not be mid-turn.
    pub async fn agent_prompt(id: String, text: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::AgentPrompt { id, text },
                |response| match response {
                    Response::AgentUpdated { session } => {
                        serde_json::to_string(&session).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected agent prompt response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Answer a pending permission request. A blank `option_id` cancels it.
    pub async fn agent_permission(
        id: String,
        request_id: String,
        option_id: Option<String>,
    ) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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
    pub async fn agent_cancel(id: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::AgentCancel { id }, |response| match response {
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
    pub async fn agent_close(id: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::AgentClose { id }, |response| match response {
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
    pub async fn agent_fork(id: String, before_seq: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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

    /// Ask a side question about a session. The answer runs in a side session
    /// and is never added to the session itself.
    pub async fn agent_side_question(id: String, text: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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

    /// Which of `commands_json` (a JSON array of command names) can be started
    /// here, and whether the mock agent entry should be offered.
    ///
    /// A local workspace checks `PATH` (absolute paths must be executable).
    /// An SSH or container workspace checks the daemon host's PATH.
    /// `mock` is true for a debug build or when
    /// `OUTPOST_AGENT_MOCK` is `1`, `true`, `yes`, or `on`.
    pub async fn agent_host_info(commands_json: String) -> Result<String, String> {
        blocking(move || {
            let commands: Vec<String> = serde_json::from_str(&commands_json).unwrap_or_default();
            let local = match active_target() {
                Ok(Target::Local(_)) | Err(_) => true,
                Ok(_) => false,
            };
            let found: Vec<String> = if local {
                let path = std::env::var_os("PATH");
                commands
                    .into_iter()
                    .filter(|command| command_visible(command, path.as_deref()))
                    .collect()
            } else {
                with_client_request(
                    Request::AgentCommands { commands },
                    |response| match response {
                        Response::AgentCommands { found } => Ok(found),
                        _ => Err("Unexpected agent command response".into()),
                    },
                )?
            };
            serde_json::to_string(&serde_json::json!({
                "found": found,
                "mock": agent_mock_enabled(),
                "local": local,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// End a daemon-owned PTY and release its transcript.
    pub async fn pty_close(id: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::PtyClose { id }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected PTY close response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Create a PTY in the open workspace.
    pub async fn terminal_spawn(rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::TerminalSpawn { rows, cols },
                |response| match response {
                    Response::TerminalSpawned { id, shell } => {
                        Ok(serde_json::json!({"id": id, "shell": shell}).to_string())
                    }
                    _ => Err("Unexpected terminal spawn response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Exchange keystrokes, dimensions, and pending terminal output in one request.
    pub async fn terminal_exchange(
        id: u32,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<String, String> {
        blocking(move || {
            let mut dropped_reason: Option<String> = None;
            let result = {
                let mut conn = connection()?;
                let Some(session) = conn.as_mut() else {
                    if let Ok(reason) = DISCONNECT_REASON.lock()
                        && let Some(message) = reason.as_ref()
                    {
                        return Err(format!("{DISCONNECT_PREFIX}{message}"));
                    }
                    return Err("Open a workspace first".into());
                };
                match session.client.request(Request::TerminalExchange {
                    id,
                    data: input.into_bytes(),
                    size: (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
                }) {
                    Ok(Response::TerminalUpdate {
                        data,
                        dropped,
                        eof,
                        cwd,
                    }) => {
                        let pending = session.terminal_utf8.entry(id).or_default();
                        if dropped > 0 {
                            pending.clear();
                        }
                        let text = terminal_text(pending, data, eof);
                        Ok(
                            serde_json::json!({"text": text, "dropped": dropped, "eof": eof, "cwd": cwd})
                                .to_string(),
                        )
                    }
                    Ok(_) => Err("Unexpected terminal output response".into()),
                    Err(error) => {
                        let (transport, message) =
                            tag_request_error(describe_request_error(error));
                        if transport {
                            *conn = None;
                            dropped_reason = Some(
                                message.trim_start_matches(DISCONNECT_PREFIX).to_owned(),
                            );
                        }
                        Err(message)
                    }
                }
            };
            if let Some(reason) = dropped_reason {
                clear_background_clients();
                if let Ok(mut slot) = DISCONNECT_REASON.lock() {
                    *slot = Some(reason);
                }
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Close the PTY belonging to a removed tab.
    pub async fn terminal_close(id: u32) -> Result<(), String> {
        blocking(move || {
            let mut dropped_reason: Option<String> = None;
            let result = {
                let mut conn = connection()?;
                let Some(session) = conn.as_mut() else {
                    return Ok(());
                };
                session.terminal_utf8.remove(&id);
                match session.client.request(Request::TerminalClose { id }) {
                    Ok(Response::Ok) => Ok(()),
                    Ok(_) => Err("Unexpected terminal close response".into()),
                    Err(error) => {
                        let (transport, message) = tag_request_error(describe_request_error(error));
                        if transport {
                            *conn = None;
                            dropped_reason =
                                Some(message.trim_start_matches(DISCONNECT_PREFIX).to_owned());
                        }
                        Err(message)
                    }
                }
            };
            if let Some(reason) = dropped_reason {
                clear_background_clients();
                if let Ok(mut slot) = DISCONNECT_REASON.lock() {
                    *slot = Some(reason);
                }
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Poll client commands queued for this workspace after `after`.
    pub async fn client_command_poll(after: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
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
    pub async fn client_command_done(id: u64, result: Option<String>) -> Result<(), String> {
        blocking(move || {
            with_client_request(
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

    /// Find a devcontainer.json for a local workspace root.
    pub async fn devcontainer_detect(root: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let detection =
                outpost::devcontainer::detect(&path).map_err(|error| format!("{error:#}"))?;
            let config_path = detection
                .config_path
                .to_str()
                .map(str::to_owned)
                .ok_or_else(|| format!("{} must be UTF-8", detection.config_path.display()))?;
            serde_json::to_string(&serde_json::json!({
                "found": detection.found,
                "name": detection.name,
                "configPath": config_path,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Report the dev container state, id, image, and ports for a local workspace root.
    pub async fn devcontainer_status(root: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let status = outpost::devcontainer::status(&path, |_| {})
                .map_err(|error| format!("{error:#}"))?;
            serde_json::to_string(&serde_json::json!({
                "state": status.state,
                "id": status.id,
                "image": status.image,
                "ports": status.ports,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Start an up, rebuild, or down job. Logs are read with `devcontainer_poll`.
    pub async fn devcontainer_start(root: String, action: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let action = parse_devcontainer_action(&action)?;
            let job_id = spawn_devcontainer_job(path, action);
            serde_json::to_string(&serde_json::json!({ "jobId": job_id }))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read dev container log lines appended since `offset`.
    pub async fn devcontainer_poll(job_id: String, offset: u64) -> Result<String, String> {
        blocking(move || poll_devcontainer_job(&job_id, offset))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Resolve a terminal path on the daemon, relative to the shell when applicable.
    pub async fn terminal_resolve(id: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::TerminalResolve { id, path },
                |response| match response {
                    Response::TerminalResolved { path } => Ok(path),
                    _ => Err("Unexpected terminal path response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

fn blank_to_none(value: Option<String>) -> Option<String> {
    value.and_then(|text| {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

fn parse_agent_backend(value: Option<String>) -> Result<Option<AgentBackend>, String> {
    let Some(value) = blank_to_none(value) else {
        return Ok(None);
    };
    match value.as_str() {
        "acp" => Ok(Some(AgentBackend::Acp)),
        "cursor" => Ok(Some(AgentBackend::Cursor)),
        "codex" => Ok(Some(AgentBackend::Codex)),
        "claude" => Ok(Some(AgentBackend::Claude)),
        other => Err(format!("Unsupported agent backend: {other}")),
    }
}

fn agent_mock_enabled() -> bool {
    mock_requested(std::env::var("OUTPOST_AGENT_MOCK").ok().as_deref()) || cfg!(debug_assertions)
}

fn mock_requested(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim),
        Some("1") | Some("true") | Some("yes") | Some("on")
    )
}

fn command_visible(command: &str, path_env: Option<&std::ffi::OsStr>) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return false;
    }
    let path = std::path::Path::new(trimmed);
    if path.is_absolute() || trimmed.contains('/') || trimmed.contains('\\') {
        return is_executable(path);
    }
    let Some(path_env) = path_env else {
        return false;
    };
    std::env::split_paths(path_env).any(|dir| is_executable(&dir.join(trimmed)))
}

fn is_executable(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{command_visible, mock_requested};

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn mock_request_accepts_the_on_switches_only() {
        assert!(mock_requested(Some("1")));
        assert!(mock_requested(Some(" true ")));
        assert!(mock_requested(Some("yes")));
        assert!(mock_requested(Some("on")));
        assert!(!mock_requested(Some("0")));
        assert!(!mock_requested(Some("")));
        assert!(!mock_requested(None));
    }

    #[cfg(unix)]
    #[test]
    fn command_visible_finds_an_executable_on_path_and_absolute_files() {
        use std::fs;
        let temp = std::env::temp_dir().join(format!("outpost-agent-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp);
        fs::create_dir_all(&temp).unwrap();
        let bin = temp.join("mock-agent");
        fs::write(&bin, b"#!/bin/sh\n").unwrap();
        let mut permissions = fs::metadata(&bin).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&bin, permissions).unwrap();
        let missed = temp.join("not-executable");
        fs::write(&missed, b"nope").unwrap();

        assert!(command_visible("mock-agent", Some(temp.as_os_str())));
        assert!(!command_visible("missing", Some(temp.as_os_str())));
        assert!(command_visible(bin.to_str().unwrap(), None));
        assert!(!command_visible(missed.to_str().unwrap(), None));
        assert!(!command_visible("  ", Some(temp.as_os_str())));
        let _ = fs::remove_dir_all(&temp);
    }
}
