//! Connections to outpostd: the window's request connection, background
//! connections for slow requests, and opening a workspace.

use crate::config::{client_state_path, read_last_target_at, save_last_target_at};
use nsh_core::prelude::*;
use outpost::remote::{self, Preparation, RunningDaemon};
use outpost::{Client, Target, describe_request_error};
use outpost_protocol::{Entry, Request, Response};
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
pub(crate) static REMOTE_UPGRADE: Mutex<Option<(String, RunningDaemon)>> = Mutex::new(None);

pub(crate) struct Session {
    pub(crate) client: Client,
    pub(crate) target: Target,
    pub(crate) terminal_utf8: HashMap<u32, Vec<u8>>,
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
    blocking(move || {
        with_client_request(request, |response| match response {
            Response::Buffer { .. } | Response::BufferDrafts { .. } => {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            }
            _ => Err("Unexpected editor buffer response".into()),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn background_request(
    slot: &'static Mutex<Option<Client>>,
    request: Request,
) -> Result<String, String> {
    blocking(move || {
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
    })
    .await
    .map_err(|error| error.to_string())?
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
    let mut client = Client::connect(target.clone()).map_err(|error| format!("{error:#}"))?;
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
