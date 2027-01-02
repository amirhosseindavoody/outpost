//! Connections to outpostd: the request connection of each workspace in the
//! window, its side connections for slow requests, and opening a workspace.

use crate::config::{client_state_path, read_last_target_at, save_last_target_at};
use nsh_core::prelude::*;
use outpost::pipeline::Pipeline;
use outpost::remote::{self, Preparation, RunningDaemon};
use outpost::{Client, OtherProtocol, Target, describe_request_error};
use outpost_protocol::{Entry, Request, Response, patch};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

pub(crate) const DISCONNECT_PREFIX: &str = "Disconnected from outpostd: ";

static TARGET: OnceLock<Target> = OnceLock::new();
static REMOTE_UPGRADE: Mutex<Option<(String, RunningDaemon)>> = Mutex::new(None);
/// Stands where the prompt to replace a daemon names the host. No host has a space in its name.
const THIS_COMPUTER: &str = "this computer";

/// A workspace of this window, which has its own connections to its daemon. On
/// another computer all of them go through the one that the machine has.
#[derive(Default)]
pub(crate) struct Workspace {
    /// The folder it was opened with, which a lost connection doesn't change.
    target: Mutex<Option<Target>>,
    client: Mutex<Option<Session>>,
    lost: Mutex<Option<String>>,
    /// The connections of the requests that may take a while, by their lane.
    lanes: [Mutex<Option<Client>>; 5],
    pub(crate) stream: crate::stream::Stream,
    pub(crate) repositories: Mutex<crate::repositories::Repositories>,
}

/// Requests of one lane wait for each other, and for no other lane.
#[derive(Clone, Copy)]
pub(crate) enum Lane {
    Language,
    Search,
    /// Cancels a search, which holds the search lane.
    Cancel,
    Git,
    Document,
}

struct Session {
    client: Arc<Pipeline>,
    /// The last text and revision the daemon confirmed for each buffer, so an
    /// edit can send only the changed span.
    buffer_texts: HashMap<String, (u64, String)>,
}

/// The window's workspaces by their number.
static WORKSPACES: Mutex<BTreeMap<u32, Arc<Workspace>>> = Mutex::new(BTreeMap::new());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The workspace `number`, which starts with its first use.
pub(crate) fn at(number: u32) -> Arc<Workspace> {
    lock(&WORKSPACES).entry(number).or_default().clone()
}

/// Ends the connections of the workspace `number` and forgets it. What it has
/// on its daemon goes on there.
pub(crate) fn close_workspace(number: u32) {
    let closed = lock(&WORKSPACES).remove(&number);
    if let Some(workspace) = closed {
        workspace.drop_connections(None);
    }
}

/// Used by the portable host, which receives launch arguments directly.
pub fn set_target(target: Target) {
    let _ = TARGET.set(target);
}

#[derive(Serialize)]
struct Opened {
    root: String,
    host: Option<String>,
    entries: Vec<Entry>,
}

impl Workspace {
    fn clear_lanes(&self) {
        for lane in &self.lanes {
            *lock(lane) = None;
        }
        self.stream.close();
    }

    fn drop_connections(&self, reason: Option<String>) {
        // Threads that wait for an answer have the connection too.
        if let Some(session) = lock(&self.client).take() {
            session.client.close();
        }
        self.clear_lanes();
        *lock(&self.lost) = reason;
    }

    /// Why there is no connection.
    fn missing(&self) -> String {
        match lock(&self.lost).as_ref() {
            Some(message) => format!("{DISCONNECT_PREFIX}{message}"),
            None => "Open a workspace first".into(),
        }
    }

    fn with_session<T>(&self, operation: impl FnOnce(&mut Session) -> Result<T, String>) -> Result<T, String> {
        match lock(&self.client).as_mut() {
            Some(session) => operation(session),
            None => Err(self.missing()),
        }
    }

    pub(crate) fn request<T>(&self, request: Request, handle: impl FnOnce(Response) -> Result<T, String>) -> Result<T, String> {
        let client = self.with_session(|session| Ok(session.client.clone()))?;
        match client.request(request) {
            Ok(response) => handle(response),
            Err(error) => {
                let (transport, message) = describe_request_error(error);
                if !transport {
                    return Err(message);
                }
                // Not the connections of a workspace that is open again meanwhile.
                let current = lock(&self.client).as_ref().is_some_and(|session| Arc::ptr_eq(&session.client, &client));
                if current {
                    self.drop_connections(Some(message.clone()));
                }
                Err(format!("{DISCONNECT_PREFIX}{message}"))
            }
        }
    }

    /// The target of a workspace that is connected.
    pub(crate) fn connected_target(&self) -> Result<Target, String> {
        self.with_session(|_| Ok(()))?;
        lock(&self.target).clone().ok_or_else(|| "Open a workspace first".into())
    }

    /// The target of this workspace, or the one that the window starts with.
    pub(crate) fn target(&self) -> Result<Target, String> {
        if let Some(target) = lock(&self.target).clone().or_else(|| TARGET.get().cloned()) {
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

    /// Whether it is connected, its host, and why it is not.
    pub(crate) fn state(&self) -> (bool, Option<String>, Option<String>) {
        let host = lock(&self.target).as_ref().and_then(Target::host_label);
        (lock(&self.client).is_some(), host, lock(&self.lost).clone())
    }
}

pub(crate) fn with_client_request<T>(
    workspace: u32,
    request: Request,
    handle: impl FnOnce(Response) -> Result<T, String>,
) -> Result<T, String> {
    at(workspace).request(request, handle)
}

/// Ends the connections of every workspace that is on the computer of `target`.
pub(crate) fn drop_connections_to(target: &Target, reason: &str) {
    let workspaces: Vec<_> = lock(&WORKSPACES).values().cloned().collect();
    for workspace in workspaces {
        if lock(&workspace.target).as_ref().is_some_and(|other| other.host_label() == target.host_label()) {
            workspace.drop_connections(Some(reason.to_owned()));
        }
    }
}

pub(crate) async fn buffer_request(workspace: u32, request: Request) -> Result<String, String> {
    blocking(move || buffer_exchange(workspace, request))
        .await
        .map_err(|error| error.to_string())?
}

const BUFFER_TEXTS: usize = 64;

fn buffer_exchange(workspace: u32, request: Request) -> Result<String, String> {
    let response = with_client_request(workspace, request, |response| match response {
        Response::Buffer { .. } | Response::BufferDrafts { .. } => Ok(response),
        _ => Err("Unexpected editor buffer response".into()),
    })?;
    remember_buffer(workspace, &response);
    serde_json::to_string(&response).map_err(|error| error.to_string())
}

fn remember_buffer(workspace: u32, response: &Response) {
    if let Response::Buffer {
        path,
        text,
        revision,
        ..
    } = response
    {
        let _ = at(workspace).with_session(|session| {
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
pub(crate) fn known_text(workspace: u32, path: &str, revision: u64) -> Result<Option<String>, String> {
    at(workspace).with_session(|session| {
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
    workspace: u32,
    path: String,
    revision: u64,
    text: String,
) -> Result<String, String> {
    blocking(move || {
        let known = known_text(workspace, &path, revision)?;
        let patches = known.map(|base| {
            let digest = patch::digest(&base);
            (vec![patch::diff(&base, &text)], digest)
        });
        let response = send_edit(workspace, path, revision, text, patches)?;
        serde_json::to_string(&response).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sends an edit as `patches` of the text with that digest, or as the whole
/// text.
pub(crate) fn send_edit(
    workspace: u32,
    path: String,
    revision: u64,
    text: String,
    patches: Option<(Vec<patch::TextPatch>, u64)>,
) -> Result<Response, String> {
    if let Some((patches, digest)) = patches {
        let request = Request::BufferPatch { path: path.clone(), revision, patches, digest };
        match with_client_request(workspace, request, Ok) {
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
                remember_buffer(workspace, &response);
                return Ok(response);
            }
            Err(error) if error.starts_with(DISCONNECT_PREFIX) => return Err(error),
            _ => {}
        }
    }
    let response = with_client_request(
        workspace,
        Request::BufferEdit { path, revision, text },
        |response| match response {
            Response::Buffer { .. } => Ok(response),
            _ => Err("Unexpected editor buffer response".into()),
        },
    )?;
    remember_buffer(workspace, &response);
    Ok(response)
}

pub(crate) async fn background_request(workspace: u32, lane: Lane, request: Request) -> Result<String, String> {
    blocking(move || {
        let workspace = at(workspace);
        workspace.request_on(&workspace.lanes[lane as usize], request)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Sends a request where a slow one of its kind holds nothing else up.
pub(crate) async fn ask(workspace: u32, request: Request) -> Result<String, String> {
    match request {
        Request::InstallPackage { .. }
        | Request::PackageCatalog
        | Request::PackageUpdates
        | Request::Document { op: outpost_protocol::DocumentOp::Typeset, .. } => lone_request(workspace, request).await,
        Request::Document { .. } => background_request(workspace, Lane::Document, request).await,
        _ => background_request(workspace, Lane::Language, request).await,
    }
}

/// A request on a connection of its own, for one that waits on the network:
/// nothing else waits for it, not even the window closing the workspace.
pub(crate) async fn lone_request(workspace: u32, request: Request) -> Result<String, String> {
    blocking(move || at(workspace).request_on(&Mutex::new(None), request))
        .await
        .map_err(|error| error.to_string())?
}

impl Workspace {
    fn request_on(&self, slot: &Mutex<Option<Client>>, request: Request) -> Result<String, String> {
        let target = self.connected_target()?;
        let mut connection = lock(slot);
        let told = match connection.as_mut() {
            Some(client) => client.request(request),
            None => match Client::connect_window(target) {
                Ok(client) => connection.insert(client).request(request),
                Err(error) => Err(outpost::RequestError::Transport(error).into()),
            },
        };
        match told {
            Ok(response) => background_answer(response),
            Err(error) => {
                let (transport, message) = describe_request_error(error);
                if !transport {
                    return Err(message);
                }
                drop(connection);
                self.drop_connections(Some(message.clone()));
                Err(format!("{DISCONNECT_PREFIX}{message}"))
            }
        }
    }
}

fn background_answer(response: Response) -> Result<String, String> {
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
    workspace: u32,
    approve_upgrade: bool,
    skip_remote_prepare: bool,
) -> Result<String, String> {
    open_workspace_target(workspace, at(workspace).target()?, approve_upgrade, skip_remote_prepare)
}

/// Sees to a daemon of this version on `host`. Answers with the question
/// whether to replace the one that runs there, if the user has to be asked.
pub(crate) fn prepare(host: &str, approve_upgrade: bool) -> Result<Option<String>, String> {
    let mut pending = REMOTE_UPGRADE.lock().map_err(|_| "Remote upgrade lock failed")?;
    let approved = pending.take().filter(|(previous_host, _)| approve_upgrade && previous_host == host);
    match remote::prepare(host, approved.as_ref().map(|(_, daemon)| daemon))
        .map_err(|error| format!("Prepare outpostd on {host}: {error:#}"))?
    {
        Preparation::Ready => Ok(None),
        Preparation::ConfirmationRequired(daemon) => {
            let prompt = serde_json::json!({"upgrade": {
                "host": host, "pid": daemon.pid, "version": daemon.version,
            }});
            *pending = Some((host.to_owned(), daemon));
            Ok(Some(prompt.to_string()))
        }
    }
}

pub(crate) fn open_workspace_target(
    workspace: u32,
    target: Target,
    approve_upgrade: bool,
    skip_remote_prepare: bool,
) -> Result<String, String> {
    let host = target.host_label();
    if !skip_remote_prepare
        && let Some(prompt) = target.ssh_host().map(|host| prepare(host, approve_upgrade)).transpose()?.flatten()
    {
        return Ok(prompt);
    }
    let here = at(workspace);
    let mut connection = lock(&here.client);
    let mut client = match Client::connect_window(target.clone()) {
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
            Client::connect_window(target.clone())
        }
        connected => connected,
    }
    .map_err(|error| format!("{error:#}"))?;
    let root = client.root().to_owned();
    let entries = client.list(".").map_err(|error| format!("{error:#}"))?;
    let opened = Opened { root: root.clone(), host, entries };
    let snapshot = serde_json::to_string(&opened).map_err(|error| error.to_string())?;
    let session = Session { client: Arc::new(client.pipeline()), buffer_texts: HashMap::new() };
    if let Some(before) = connection.replace(session) {
        before.client.close();
    }
    drop(connection);
    *lock(&here.target) = Some(target.clone());
    *lock(&here.lost) = None;
    here.clear_lanes();
    save_last_target_at(client_state_path().as_deref(), &target, &root);
    Ok(snapshot)
}

/// Makes a workspace that is open the one that the next window starts with.
pub(crate) fn remember_target(workspace: u32) -> Result<(), String> {
    let here = at(workspace);
    let root = here.with_session(|session| Ok(session.client.root().to_owned()))?;
    save_last_target_at(client_state_path().as_deref(), &here.connected_target()?, &root);
    Ok(())
}
