//! Other hosts in the same window ("peers"): a connection to another
//! target's outpostd beside the window's own, to browse its files and copy
//! files between the two (protocol 42, `FsWrite`). The window's own target
//! is named by the empty string.

use crate::connection::with_client_request;
use outpost::remote::{self, Preparation};
use outpost::{Client, Target};
use outpost_protocol::{EntryKind, FS_RANGE_LIMIT, Request, Response};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;

/// By the workspace that shows it, and its target.
type Peers = HashMap<(u32, String), Client>;

static PEERS: Mutex<Option<Peers>> = Mutex::new(None);

/// The most a copy moves in one go, files and bytes.
const COPY_FILE_LIMIT: usize = 2000;
const COPY_BYTE_LIMIT: u64 = 1024 * 1024 * 1024;

#[derive(Serialize)]
struct PeerWorkspace {
    target: String,
    root: String,
    host: Option<String>,
    entries: Vec<outpost_protocol::Entry>,
}

#[derive(Serialize, Default)]
pub(crate) struct CopyResult {
    pub(crate) files: usize,
    pub(crate) bytes: u64,
}

fn with_peer<T>(
    workspace: u32,
    target: &str,
    run: impl FnOnce(&mut Client) -> Result<T, (bool, String)>,
) -> Result<T, String> {
    let mut peers = PEERS.lock().map_err(|_| "Host connections lock failed")?;
    let client = peers
        .get_or_insert_with(HashMap::new)
        .get_mut(&(workspace, target.to_owned()))
        .ok_or_else(|| format!("{target} is not open in this window"))?;
    match run(client) {
        Ok(value) => Ok(value),
        Err((transport, message)) => {
            if transport {
                // The connection broke: forget it, so opening the host again reconnects.
                peers.as_mut().map(|map| map.remove(&(workspace, target.to_owned())));
            }
            Err(message)
        }
    }
}

/// Connects to `target` (a local path or `host:path`) beside the window's
/// own workspace and lists its root.
pub(crate) fn open(workspace: u32, target: &str) -> Result<String, String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Host target cannot be empty".into());
    }
    let parsed = Target::parse(trimmed).map_err(|error| format!("{error:#}"))?;
    if let Some(ssh_host) = parsed.ssh_host() {
        match remote::prepare(ssh_host, None)
            .map_err(|error| format!("Prepare outpostd on {ssh_host}: {error:#}"))?
        {
            Preparation::Ready => {}
            Preparation::ConfirmationRequired(_) => {
                return Err(format!(
                    "outpostd on {ssh_host} needs an update: open {trimmed} in its own window first"
                ));
            }
        }
    }
    let host = parsed.host_label();
    let mut client = Client::connect(parsed).map_err(|error| format!("{error:#}"))?;
    let root = client.root().to_owned();
    let entries = client.list(".").map_err(|error| format!("{error:#}"))?;
    PEERS
        .lock()
        .map_err(|_| "Host connections lock failed")?
        .get_or_insert_with(HashMap::new)
        .insert((workspace, trimmed.to_owned()), client);
    serde_json::to_string(&PeerWorkspace {
        target: trimmed.to_owned(),
        root,
        host,
        entries,
    })
    .map_err(|error| error.to_string())
}

pub(crate) fn close(workspace: u32, target: &str) -> Result<(), String> {
    if let Some(map) = PEERS
        .lock()
        .map_err(|_| "Host connections lock failed")?
        .as_mut()
    {
        map.remove(&(workspace, target.trim().to_owned()));
    }
    Ok(())
}

/// Closes the connections to other hosts that `workspace` has.
pub(crate) fn close_all(workspace: u32) {
    if let Ok(mut peers) = PEERS.lock()
        && let Some(map) = peers.as_mut()
    {
        map.retain(|(of, _), _| *of != workspace);
    }
}

/// Sends one request to `target`, or to the window's own daemon for "".
fn request(workspace: u32, target: &str, request: Request) -> Result<Response, String> {
    if target.is_empty() {
        return with_client_request(workspace, request, Ok);
    }
    with_peer(workspace, target, |client| {
        client
            .request(request)
            .map_err(outpost::describe_request_error)
    })
}

fn reject_error(response: Response) -> Result<Response, String> {
    match response {
        Response::Error { message } => Err(message),
        other => Ok(other),
    }
}

pub(crate) fn list(workspace: u32, target: &str, path: &str) -> Result<String, String> {
    match reject_error(request(workspace, target, Request::List { path: path.into() })?)? {
        Response::Listed { entries } => {
            serde_json::to_string(&entries).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected directory response".into()),
    }
}

pub(crate) fn stat(workspace: u32, target: &str, path: &str) -> Result<String, String> {
    match reject_error(request(workspace, target, Request::FsStat { path: path.into() })?)? {
        Response::FsStat(stat) => serde_json::to_string(&stat).map_err(|error| error.to_string()),
        _ => Err("Unexpected stat response".into()),
    }
}

pub(crate) fn read_range(
    workspace: u32,
    target: &str,
    path: &str,
    offset: u64,
    len: u64,
) -> Result<String, String> {
    let response = reject_error(request(
        workspace,
        target,
        Request::FsReadRange {
            path: path.into(),
            offset,
            len,
        },
    )?)?;
    match response {
        Response::FsRange { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected read response".into()),
    }
}

fn read_page(workspace: u32, target: &str, path: &str, offset: u64) -> Result<(Vec<u8>, u64, bool), String> {
    match reject_error(request(
        workspace,
        target,
        Request::FsReadRange {
            path: path.into(),
            offset,
            len: FS_RANGE_LIMIT,
        },
    )?)? {
        Response::FsRange {
            data, size, eof, ..
        } => Ok((data, size, eof)),
        _ => Err("Unexpected read response".into()),
    }
}

fn write_page(
    workspace: u32,
    target: &str,
    path: &str,
    offset: u64,
    data: Vec<u8>,
    create: bool,
) -> Result<(), String> {
    match reject_error(request(
        workspace,
        target,
        Request::FsWrite {
            path: path.into(),
            offset,
            data,
            create,
        },
    )?)? {
        Response::Ok => Ok(()),
        _ => Err("Unexpected write response".into()),
    }
}

/// Copies one file, a page at a time. The copy is a new file: it fails
/// when `to_path` exists on the destination.
fn copy_file(
    workspace: u32,
    from: &str,
    from_path: &str,
    to: &str,
    to_path: &str,
    result: &mut CopyResult,
) -> Result<(), String> {
    let mut offset = 0;
    loop {
        let (data, size, eof) = read_page(workspace, from, from_path, offset)?;
        if result.bytes + size.saturating_sub(offset) > COPY_BYTE_LIMIT {
            return Err("The copy is larger than 1 GiB".into());
        }
        let len = data.len() as u64;
        if offset == 0 || len > 0 {
            write_page(workspace, to, to_path, offset, data, offset == 0)?;
        }
        offset += len;
        result.bytes += len;
        if eof || len == 0 {
            break;
        }
    }
    result.files += 1;
    Ok(())
}

fn copy_tree(
    workspace: u32,
    from: &str,
    from_path: &str,
    to: &str,
    to_path: &str,
    result: &mut CopyResult,
) -> Result<(), String> {
    let entries = match reject_error(request(
        workspace,
        from,
        Request::List {
            path: from_path.into(),
        },
    )?)? {
        Response::Listed { entries } => entries,
        _ => return Err("Unexpected directory response".into()),
    };
    if entries.is_empty() {
        match reject_error(request(
            workspace,
            to,
            Request::ExplorerCreate {
                path: to_path.into(),
                directory: true,
            },
        )?)? {
            Response::Ok => {}
            _ => return Err("Unexpected create response".into()),
        }
    }
    for entry in entries {
        let source = format!("{from_path}/{}", entry.name);
        let dest = format!("{to_path}/{}", entry.name);
        match entry.kind {
            EntryKind::Directory => copy_tree(workspace, from, &source, to, &dest, result)?,
            EntryKind::File => {
                if result.files >= COPY_FILE_LIMIT {
                    return Err(format!("The copy has more than {COPY_FILE_LIMIT} files"));
                }
                copy_file(workspace, from, &source, to, &dest, result)?;
            }
            EntryKind::Other => {}
        }
    }
    Ok(())
}

/// Copies `from_path` on `from` to `to_path` on `to` ("" is the window's own
/// host), a file or a whole folder. Nothing on the destination is replaced.
pub(crate) fn copy(workspace: u32, from: &str, from_path: &str, to: &str, to_path: &str) -> Result<String, String> {
    if from == to {
        return Err("Copy between two different hosts".into());
    }
    let mut result = CopyResult::default();
    let kind = match reject_error(request(
        workspace,
        from,
        Request::FsStat {
            path: from_path.into(),
        },
    )?)? {
        Response::FsStat(stat) => stat.kind,
        _ => return Err("Unexpected stat response".into()),
    };
    match kind {
        outpost_protocol::FsKind::Directory => {
            copy_tree(workspace, from, from_path, to, to_path, &mut result)?
        }
        outpost_protocol::FsKind::File => copy_file(workspace, from, from_path, to, to_path, &mut result)?,
        _ => return Err(format!("{from_path} is not a file or folder")),
    }
    serde_json::to_string(&result).map_err(|error| error.to_string())
}

/// Copies a file on this computer (dropped from the file manager) to
/// `to_path` on `to`.
pub(crate) fn copy_local(workspace: u32, local_path: &str, to: &str, to_path: &str) -> Result<String, String> {
    use std::io::Read;
    let path = local_path.strip_prefix("file://").unwrap_or(local_path);
    let mut file = std::fs::File::open(path).map_err(|error| format!("open {path}: {error}"))?;
    let size = file.metadata().map_err(|error| error.to_string())?.len();
    if size > COPY_BYTE_LIMIT {
        return Err("The file is larger than 1 GiB".into());
    }
    let mut result = CopyResult::default();
    let mut offset = 0u64;
    loop {
        let mut page = Vec::with_capacity(FS_RANGE_LIMIT as usize);
        let read = (&mut file)
            .take(FS_RANGE_LIMIT)
            .read_to_end(&mut page)
            .map_err(|error| error.to_string())? as u64;
        if offset == 0 || read > 0 {
            write_page(workspace, to, to_path, offset, page, offset == 0)?;
        }
        offset += read;
        result.bytes += read;
        if read < FS_RANGE_LIMIT {
            break;
        }
    }
    result.files = 1;
    serde_json::to_string(&result).map_err(|error| error.to_string())
}
