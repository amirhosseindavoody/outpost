//! Connections to outpostd: the window's request connection, background
//! connections for slow requests, and opening a workspace.

use crate::config::{client_state_path, read_last_target_at, save_last_target_at};
use nsh_core::prelude::*;
use outpost::remote::{self, Preparation, RunningDaemon};
use outpost::{Client, OtherProtocol, Target, describe_request_error};
use outpost_protocol::{Entry, Request, Response, patch};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};

pub(crate) const DISCONNECT_PREFIX: &str = "Disconnected from outpostd: ";

pub(crate) static TARGET: OnceLock<Target> = OnceLock::new();
pub(crate) static LAST_TARGET: Mutex<Option<Target>> = Mutex::new(None);
pub(crate) static DISCONNECT_REASON: Mutex<Option<String>> = Mutex::new(None);
pub(crate) static CLIENT: Mutex<Option<Session>> = Mutex::new(None);
pub(crate) static LANGUAGE_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
pub(crate) static SEARCH_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
pub(crate) static SEARCH_CANCEL_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
pub(crate) static GIT_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
pub(crate) static DOCUMENT_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
pub(crate) static REMOTE_UPGRADE: Mutex<Option<(String, RunningDaemon)>> = Mutex::new(None);
/// Stands where the prompt to replace a daemon names the host. No host has a space in its name.
const THIS_COMPUTER: &str = "this computer";

pub(crate) struct Session {
    pub(crate) client: Client,
    pub(crate) target: Target,
    pub(crate) terminal_utf8: HashMap<u32, Vec<u8>>,
    /// The last text and revision the daemon confirmed for each buffer, so an
    /// edit can send only the changed span.
    pub(crate) buffer_texts: HashMap<String, (u64, String)>,
}

/// Used by the portable host, which receives launch arguments directly.
pub fn set_target(target: Target) {
    let _ = TARGET.set(target);
}

#[derive(Serialize)]
pub(crate) struct Workspace {
    pub(crate) root: String,
    pub(crate) host: Option<String>,
    pub(crate) entries: Vec<Entry>,
}

pub(crate) fn clear_background_clients() {
    if let Ok(mut client) = LANGUAGE_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = SEARCH_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = SEARCH_CANCEL_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = GIT_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = DOCUMENT_CLIENT.lock() {
        *client = None;
    }
    crate::stream::close();
}

pub(crate) fn drop_all_connections(reason: Option<String>) {
    if let Ok(mut client) = CLIENT.lock() {
        *client = None;
    }
    clear_background_clients();
    if let Ok(mut slot) = DISCONNECT_REASON.lock() {
        *slot = reason;
    }
}

pub(crate) fn tag_request_error((transport, message): (bool, String)) -> (bool, String) {
    if transport {
        (true, format!("{DISCONNECT_PREFIX}{message}"))
    } else {
        (false, message)
    }
}

pub(crate) fn connection() -> Result<MutexGuard<'static, Option<Session>>, String> {
    CLIENT
        .lock()
        .map_err(|_| "Workspace connection lock failed".into())
}

pub(crate) fn with_session<T>(
    operation: impl FnOnce(&mut Session) -> Result<T, String>,
) -> Result<T, String> {
    let mut connection = connection()?;
    if let Some(session) = connection.as_mut() {
        operation(session)
    } else if let Ok(reason) = DISCONNECT_REASON.lock()
        && let Some(message) = reason.as_ref()
    {
        Err(format!("{DISCONNECT_PREFIX}{message}"))
    } else {
        Err("Open a workspace first".into())
    }
}

pub(crate) fn with_client_request<T>(
    request: Request,
    handle: impl FnOnce(Response) -> Result<T, String>,
) -> Result<T, String> {
    let mut dropped: Option<String> = None;
    let result = {
        let mut connection = connection()?;
        if let Some(session) = connection.as_mut() {
            match session.client.request(request) {
                Ok(response) => handle(response),
                Err(error) => {
                    let (transport, message) = tag_request_error(describe_request_error(error));
                    if transport {
                        *connection = None;
                        dropped = Some(message.trim_start_matches(DISCONNECT_PREFIX).to_owned());
                    }
                    Err(message)
                }
            }
        } else if let Ok(reason) = DISCONNECT_REASON.lock()
            && let Some(message) = reason.as_ref()
        {
            Err(format!("{DISCONNECT_PREFIX}{message}"))
        } else {
            Err("Open a workspace first".into())
        }
    };
    if let Some(reason) = dropped {
        clear_background_clients();
        if let Ok(mut slot) = DISCONNECT_REASON.lock() {
            *slot = Some(reason);
        }
    }
    result
}

pub(crate) fn active_target() -> Result<Target, String> {
    if let Ok(last) = LAST_TARGET.lock()
        && let Some(target) = last.clone()
    {
        return Ok(target);
    }
    if let Some(target) = TARGET.get().cloned() {
        return Ok(target);
    }
    if let Some(target) = Target::from_env_explicit().map_err(|error| format!("{error:#}"))? {
        return Ok(target);
    }
    if let Some(target) = read_last_target_at(client_state_path().as_deref()) {
        return Ok(target);
    }
    Target::from_env().map_err(|error| format!("{error:#}"))
}

pub(crate) async fn buffer_request(request: Request) -> Result<String, String> {
    blocking(move || buffer_exchange(request))
        .await
        .map_err(|error| error.to_string())?
}

const BUFFER_TEXTS: usize = 64;

fn buffer_exchange(request: Request) -> Result<String, String> {
    let response = with_client_request(request, |response| match response {
        Response::Buffer { .. } | Response::BufferDrafts { .. } => Ok(response),
        _ => Err("Unexpected editor buffer response".into()),
    })?;
    remember_buffer(&response);
    serde_json::to_string(&response).map_err(|error| error.to_string())
}

fn remember_buffer(response: &Response) {
    if let Response::Buffer {
        path,
        text,
        revision,
        ..
    } = response
    {
        let _ = with_session(|session| {
            if session.buffer_texts.len() >= BUFFER_TEXTS
                && !session.buffer_texts.contains_key(path)
            {
                session.buffer_texts.clear();
            }
            session
                .buffer_texts
                .insert(path.clone(), (*revision, text.clone()));
            Ok(())
        });
    }
}

/// The daemon's text of `path` at `revision`, where this window knows it.
pub(crate) fn known_text(path: &str, revision: u64) -> Result<Option<String>, String> {
    with_session(|session| {
        Ok(session
            .buffer_texts
            .get(path)
            .filter(|(known, _)| *known == revision)
            .map(|(_, text)| text.clone()))
    })
}

/// Sends an edit as a delta when the daemon's text for this revision is
/// known, and as the whole text otherwise or when the daemon refuses the
/// delta.
pub(crate) async fn buffer_edit_request(
    path: String,
    revision: u64,
    text: String,
) -> Result<String, String> {
    blocking(move || {
        let known = known_text(&path, revision)?;
        let patches = known.map(|base| {
            let digest = patch::digest(&base);
            (vec![patch::diff(&base, &text)], digest)
        });
        let response = send_edit(path, revision, text, patches)?;
        serde_json::to_string(&response).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sends an edit as `patches` of the text with that digest, or as the whole
/// text.
pub(crate) fn send_edit(
    path: String,
    revision: u64,
    text: String,
    patches: Option<(Vec<patch::TextPatch>, u64)>,
) -> Result<Response, String> {
    if let Some((patches, digest)) = patches {
        let request = Request::BufferPatch { path: path.clone(), revision, patches, digest };
        match with_client_request(request, Ok) {
            Ok(Response::BufferPatched {
                path,
                revision,
                dirty,
                conflict,
                exists,
                encoding,
                bom,
                eol,
                read_only,
                lossy,
            }) => {
                let response = Response::Buffer {
                    path,
                    text,
                    revision,
                    dirty,
                    conflict,
                    exists,
                    encoding,
                    bom,
                    eol,
                    read_only,
                    lossy,
                };
                remember_buffer(&response);
                return Ok(response);
            }
            Err(error) if error.starts_with(DISCONNECT_PREFIX) => return Err(error),
            _ => {}
        }
    }
    let response = with_client_request(
        Request::BufferEdit { path, revision, text },
        |response| match response {
            Response::Buffer { .. } => Ok(response),
            _ => Err("Unexpected editor buffer response".into()),
        },
    )?;
    remember_buffer(&response);
    Ok(response)
}

pub(crate) async fn background_request(
    slot: &'static Mutex<Option<Client>>,
    request: Request,
) -> Result<String, String> {
    blocking(move || request_on(slot, request))
        .await
        .map_err(|error| error.to_string())?
}

/// Sends a request where a slow one of its kind holds nothing else up.
pub(crate) async fn ask(request: Request) -> Result<String, String> {
    match request {
        Request::InstallPackage { .. }
        | Request::PackageCatalog
        | Request::PackageUpdates
        | Request::Document { op: outpost_protocol::DocumentOp::Typeset, .. } => lone_request(request).await,
        Request::Document { .. } => background_request(&DOCUMENT_CLIENT, request).await,
        _ => background_request(&LANGUAGE_CLIENT, request).await,
    }
}

/// A request on a connection of its own, for one that waits on the network:
/// nothing else waits for it, not even the window closing the workspace.
pub(crate) async fn lone_request(request: Request) -> Result<String, String> {
    blocking(move || request_on(&Mutex::new(None), request))
        .await
        .map_err(|error| error.to_string())?
}

fn request_on(slot: &Mutex<Option<Client>>, request: Request) -> Result<String, String> {
    let target = with_session(|session| Ok(session.target.clone()))?;
    let mut connection = slot
        .lock()
        .map_err(|_| "Background connection lock failed")?;
    if connection.is_none() {
        match Client::connect(target) {
            Ok(client) => *connection = Some(client),
            Err(error) => {
                drop(connection);
                let message = format!("{error:#}");
                drop_all_connections(Some(message.clone()));
                return Err(format!("{DISCONNECT_PREFIX}{message}"));
            }
        }
    }
    let response = match connection
        .as_mut()
        .expect("background connection is open")
        .request(request)
    {
        Ok(response) => response,
        Err(error) => {
            let (transport, message) = describe_request_error(error);
            if transport {
                *connection = None;
                drop(connection);
                drop_all_connections(Some(message.clone()));
                return Err(format!("{DISCONNECT_PREFIX}{message}"));
            }
            return Err(message);
        }
    };
    match response {
        Response::LspResult { .. }
        | Response::LspPrepareRenameResult { .. }
        | Response::LspCodeActionResolved { .. }
        | Response::LspCommandExecuted { .. }
        | Response::LspWorkspaceEditPreviewed { .. }
        | Response::LspWorkspaceEditApplied { .. }
        | Response::LspServerStatuses { .. }
        | Response::LspServerLogEntries { .. }
        | Response::LspWorkspaceDiagnostics { .. }
        | Response::LspWorkspaceSymbolResults { .. }
        | Response::LspResolvedMany { .. }
        | Response::QuickOpenResults { .. }
        | Response::WorkspaceSearchResults { .. }
        | Response::WorkspaceSearchQueryResults { .. }
        | Response::WorkspaceReplacePreviewed { .. }
        | Response::WorkspaceReplaceApplied { .. }
        | Response::Git { .. }
        | Response::Formatted { .. }
        | Response::LspSelection { .. }
        | Response::Document { .. }
        | Response::Packages { .. }
        | Response::PackageOffers { .. }
        | Response::PackageUpdates { .. }
        | Response::GitStatus { .. }
        | Response::GitDiff { .. }
        | Response::GitLog { .. }
        | Response::GitGraph { .. }
        | Response::GitWorktrees { .. }
        | Response::GitCommitDetails { .. }
        | Response::GitConflictContents { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        Response::LspResolved { path } => Ok(path),
        Response::GitOp { summary } => Ok(summary),
        Response::Ok => Ok(String::new()),
        _ => Err("Unexpected background response".into()),
    }
}

pub(crate) fn open_workspace(
    approve_upgrade: bool,
    skip_remote_prepare: bool,
) -> Result<String, String> {
    open_workspace_target(active_target()?, approve_upgrade, skip_remote_prepare)
}

pub(crate) fn open_workspace_target(
    target: Target,
    approve_upgrade: bool,
    skip_remote_prepare: bool,
) -> Result<String, String> {
    let host = target.host_label();
    if !skip_remote_prepare && let Some(ssh_host) = target.ssh_host() {
        let mut pending = REMOTE_UPGRADE
            .lock()
            .map_err(|_| "Remote upgrade lock failed")?;
        let approved = pending
            .take()
            .filter(|(previous_host, _)| approve_upgrade && previous_host == ssh_host);
        match remote::prepare(ssh_host, approved.as_ref().map(|(_, daemon)| daemon))
            .map_err(|error| format!("Prepare outpostd on {ssh_host}: {error:#}"))?
        {
            Preparation::Ready => {}
            Preparation::ConfirmationRequired(daemon) => {
                let prompt = serde_json::json!({"upgrade": {
                    "host": ssh_host, "pid": daemon.pid, "version": daemon.version,
                }});
                *pending = Some((ssh_host.to_owned(), daemon));
                return Ok(prompt.to_string());
            }
        }
    }
    let mut connection = connection()?;
    let mut client = match Client::connect(target.clone()) {
        // An update leaves the old daemon running, since its terminals end with it.
        Err(error) if matches!(target, Target::Local(_)) && error.is::<OtherProtocol>() => {
            let running = remote::running_here()
                .map_err(|error| format!("{error:#}"))?
                .ok_or_else(|| format!("{error:#}"))?;
            let mut pending = REMOTE_UPGRADE.lock().map_err(|_| "Remote upgrade lock failed")?;
            let here = (THIS_COMPUTER.to_owned(), running);
            if !approve_upgrade || pending.take().as_ref() != Some(&here) {
                let prompt = serde_json::json!({"upgrade": {
                    "host": here.0, "pid": here.1.pid, "version": here.1.version,
                }});
                *pending = Some(here);
                return Ok(prompt.to_string());
            }
            remote::stop_here(&here.1).map_err(|error| format!("{error:#}"))?;
            Client::connect(target.clone())
        }
        connected => connected,
    }
    .map_err(|error| format!("{error:#}"))?;
    let root = client.root().to_owned();
    let entries = client.list(".").map_err(|error| format!("{error:#}"))?;
    let workspace = Workspace {
        root: root.clone(),
        host,
        entries,
    };
    let snapshot = serde_json::to_string(&workspace).map_err(|error| error.to_string())?;
    *connection = Some(Session {
        client,
        target: target.clone(),
        terminal_utf8: HashMap::new(),
        buffer_texts: HashMap::new(),
    });
    drop(connection);
    if let Ok(mut last) = LAST_TARGET.lock() {
        *last = Some(target.clone());
    }
    if let Ok(mut reason) = DISCONNECT_REASON.lock() {
        *reason = None;
    }
    clear_background_clients();
    save_last_target_at(client_state_path().as_deref(), &target, &root);
    Ok(snapshot)
}
