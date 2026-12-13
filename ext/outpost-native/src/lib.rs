//! Native Shell bridge for the daemon-backed explorer and viewer.

use nsh_core::prelude::*;
use outpost::remote::{self, Preparation, RunningDaemon};
use outpost::{Client, Target};
use outpost_protocol::{
    BufferRefreshAction, Entry, LspFeature, LspPosition, Request, Response, TerminalSize,
};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};

static TARGET: OnceLock<Target> = OnceLock::new();
static CLIENT: Mutex<Option<Session>> = Mutex::new(None);
static LANGUAGE_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static SEARCH_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static GIT_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static REMOTE_UPGRADE: Mutex<Option<(String, RunningDaemon)>> = Mutex::new(None);

struct Session {
    client: Client,
    target: Target,
    terminal_utf8: HashMap<u32, Vec<u8>>,
}

/// Used by the portable host, which receives launch arguments directly.
pub fn set_target(target: Target) {
    let _ = TARGET.set(target);
}

#[native_module("outpost-native")]
fn native(registry: &mut Registry) {
    registry.module::<WorkspaceHost>();
}

#[derive(Serialize)]
struct Workspace {
    root: String,
    host: Option<String>,
    entries: Vec<Entry>,
}

fn connection() -> Result<MutexGuard<'static, Option<Session>>, String> {
    CLIENT
        .lock()
        .map_err(|_| "Workspace connection lock failed".into())
}

fn with_client<T>(operation: impl FnOnce(&mut Client) -> Result<T, String>) -> Result<T, String> {
    with_session(|session| operation(&mut session.client))
}

fn with_session<T>(operation: impl FnOnce(&mut Session) -> Result<T, String>) -> Result<T, String> {
    let mut connection = connection()?;
    operation(connection.as_mut().ok_or("Open a workspace first")?)
}

fn terminal_text(pending: &mut Vec<u8>, data: Vec<u8>, flush: bool) -> String {
    pending.extend(data);
    let mut text = String::new();
    let mut read = 0;
    while read < pending.len() {
        match std::str::from_utf8(&pending[read..]) {
            Ok(tail) => {
                text.push_str(tail);
                read = pending.len();
            }
            Err(error) => {
                let end = read + error.valid_up_to();
                text.push_str(std::str::from_utf8(&pending[read..end]).unwrap());
                read = end;
                if let Some(length) = error.error_len() {
                    text.push('\u{fffd}');
                    read += length;
                } else {
                    if flush {
                        text.push('\u{fffd}');
                        read = pending.len();
                    }
                    break;
                }
            }
        }
    }
    pending.drain(..read);
    text
}

async fn buffer_request(request: Request) -> Result<String, String> {
    blocking(move || {
        with_client(|client| {
            let response = client
                .request(request)
                .map_err(|error| format!("{error:#}"))?;
            match response {
                Response::Buffer { .. } | Response::BufferDrafts { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected editor buffer response".into()),
            }
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn background_request(
    slot: &'static Mutex<Option<Client>>,
    request: Request,
) -> Result<String, String> {
    blocking(move || {
        let target = with_session(|session| Ok(session.target.clone()))?;
        let mut connection = slot
            .lock()
            .map_err(|_| "Background connection lock failed")?;
        if connection.is_none() {
            *connection = Some(Client::connect(target).map_err(|error| format!("{error:#}"))?);
        }
        let response = connection
            .as_mut()
            .expect("background connection is open")
            .request(request)
            .map_err(|error| format!("{error:#}"))?;
        match response {
            Response::LspResult { .. }
            | Response::QuickOpenResults { .. }
            | Response::WorkspaceSearchResults { .. }
            | Response::GitStatus { .. }
            | Response::GitDiff { .. } => {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            }
            Response::LspResolved { path } => Ok(path),
            Response::Ok => Ok(String::new()),
            _ => Err("Unexpected background response".into()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lists and reads files in the connected workspace.
#[module]
pub struct WorkspaceHost;

#[module]
impl WorkspaceHost {
    /// Open the workspace selected by the launcher and list its root.
    pub async fn open(approve_upgrade: bool) -> Result<String, String> {
        blocking(move || {
            let target = TARGET
                .get()
                .cloned()
                .map(Ok)
                .unwrap_or_else(Target::from_env)
                .map_err(|error| format!("{error:#}"))?;
            let host = match &target {
                Target::Local(_) => None,
                Target::Ssh { host, .. } => Some(host.clone()),
            };
            if let Some(host) = &host {
                let mut pending = REMOTE_UPGRADE
                    .lock()
                    .map_err(|_| "Remote upgrade lock failed")?;
                let approved = pending
                    .take()
                    .filter(|(previous_host, _)| approve_upgrade && previous_host == host);
                match remote::prepare(host, approved.as_ref().map(|(_, daemon)| daemon))
                    .map_err(|error| format!("Prepare outpostd on {host}: {error:#}"))?
                {
                    Preparation::Ready => {}
                    Preparation::ConfirmationRequired(daemon) => {
                        let prompt = serde_json::json!({"upgrade": {
                            "host": host, "pid": daemon.pid, "version": daemon.version,
                        }});
                        *pending = Some((host.clone(), daemon));
                        return Ok(prompt.to_string());
                    }
                }
            }
            let mut connection = connection()?;
            let mut client =
                Client::connect(target.clone()).map_err(|error| format!("{error:#}"))?;
            let workspace = Workspace {
                root: client.root().to_owned(),
                host,
                entries: client.list(".").map_err(|error| format!("{error:#}"))?,
            };
            let snapshot = serde_json::to_string(&workspace).map_err(|error| error.to_string())?;
            *connection = Some(Session {
                client,
                target,
                terminal_utf8: HashMap::new(),
            });
            *LANGUAGE_CLIENT
                .lock()
                .map_err(|_| "Language connection lock failed")? = None;
            *SEARCH_CLIENT
                .lock()
                .map_err(|_| "Search connection lock failed")? = None;
            *GIT_CLIENT
                .lock()
                .map_err(|_| "Git connection lock failed")? = None;
            Ok(snapshot)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List entries in a workspace-relative directory.
    pub async fn list(path: String) -> Result<String, String> {
        blocking(move || {
            with_client(|client| {
                let entries = client.list(&path).map_err(|error| format!("{error:#}"))?;
                serde_json::to_string(&entries).map_err(|error| error.to_string())
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a workspace-relative UTF-8 file.
    pub async fn read(path: String) -> Result<String, String> {
        blocking(move || {
            with_client(|client| client.read(&path).map_err(|error| format!("{error:#}")))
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
        buffer_request(Request::BufferEdit {
            path,
            revision,
            text,
        })
        .await
    }

    /// Write the accepted revision to disk.
    pub async fn buffer_save(path: String, revision: u64) -> Result<String, String> {
        buffer_request(Request::BufferSave { path, revision }).await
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
            "definition" => LspFeature::Definition,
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

    /// Resolve a language-server file URI to a file in the open workspace.
    pub async fn lsp_resolve(uri: String) -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspResolve { uri }).await
    }

    /// Find workspace paths by name or fuzzy path match.
    pub async fn quick_open(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::QuickOpen { query, limit }).await
    }

    /// Search bounded workspace file contents on the daemon host.
    pub async fn workspace_search(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::WorkspaceSearch { query, limit }).await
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

    /// Create a PTY in the open workspace.
    pub async fn terminal_spawn(rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client(
                |client| match client.request(Request::TerminalSpawn { rows, cols }) {
                    Ok(Response::TerminalSpawned { id, shell }) => {
                        Ok(serde_json::json!({"id": id, "shell": shell}).to_string())
                    }
                    Ok(_) => Err("Unexpected terminal spawn response".into()),
                    Err(error) => Err(format!("{error:#}")),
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
            with_session(|session| {
                let response = session
                    .client
                    .request(Request::TerminalExchange {
                        id,
                        data: input.into_bytes(),
                        size: (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
                    })
                    .map_err(|error| format!("{error:#}"))?;
                let Response::TerminalUpdate {
                    data,
                    dropped,
                    eof,
                    cwd,
                } = response
                else {
                    return Err("Unexpected terminal output response".into());
                };
                let pending = session.terminal_utf8.entry(id).or_default();
                if dropped > 0 {
                    pending.clear();
                }
                let text = terminal_text(pending, data, eof);
                Ok(
                    serde_json::json!({"text": text, "dropped": dropped, "eof": eof, "cwd": cwd})
                        .to_string(),
                )
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Close the PTY belonging to a removed tab.
    pub async fn terminal_close(id: u32) -> Result<(), String> {
        blocking(move || {
            with_session(|session| {
                session.terminal_utf8.remove(&id);
                match session.client.request(Request::TerminalClose { id }) {
                    Ok(Response::Ok) => Ok(()),
                    Ok(_) => Err("Unexpected terminal close response".into()),
                    Err(error) => Err(format!("{error:#}")),
                }
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Resolve a terminal path on the daemon, relative to the shell when applicable.
    pub async fn terminal_resolve(id: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client(
                |client| match client.request(Request::TerminalResolve { id, path }) {
                    Ok(Response::TerminalResolved { path }) => Ok(path),
                    Ok(_) => Err("Unexpected terminal path response".into()),
                    Err(error) => Err(format!("{error:#}")),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::terminal_text;

    #[test]
    fn preserves_utf8_and_controls_across_output_frames() {
        let mut pending = Vec::new();
        assert_eq!(
            terminal_text(&mut pending, vec![b'\x1b', b'[', 0xe2, 0x82], false),
            "\x1b["
        );
        assert_eq!(
            terminal_text(&mut pending, vec![0xac, 0xff, 0xc3], false),
            "€�"
        );
        assert_eq!(terminal_text(&mut pending, vec![], true), "�");
        assert!(pending.is_empty());
    }
}
