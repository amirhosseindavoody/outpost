//! Full-duplex event streams.
//!
//! A client opens a workspace on a fresh connection and sends
//! `stream_subscribe`. From then on the connection carries pushed events one
//! way and fire-and-forget input the other way. A pusher thread waits for
//! [`crate::events::pulse`] and sends what changed; the connection thread
//! reads input frames. Terminal output and keystrokes therefore never wait
//! behind buffer saves or explorer reads on the request connection, and an
//! idle window sends no traffic at all.

use crate::pty::Sessions;
use crate::watch::{Coverage, Watched};
use crate::workspace::Workspace;
use anyhow::{Context, Result, anyhow, ensure};
use outpost_protocol::{Request, Response, StreamEvent, read_frame, write_frame};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

/// Input frames carry at most this many bytes, as `pty_exchange` does.
const INPUT_LIMIT: usize = 64 * 1024;
/// A pusher wakes at least this often to notice a closed connection.
const IDLE_WAKE: Duration = Duration::from_secs(1);

/// What a stream pushes and where it stands.
#[derive(Default)]
struct Subscriptions {
    /// Attached PTYs and the next byte offset to push.
    ptys: BTreeMap<String, Attachment>,
    /// Claim and push client commands after this ID once set.
    commands_after: Option<u64>,
    /// Events from the connection thread waiting to be pushed in order.
    queued: Vec<StreamEvent>,
}

struct Attachment {
    offset: u64,
    eof_sent: bool,
}

pub struct Shared<'a> {
    pub workspace: &'a Workspace,
    pub ptys: &'a Mutex<Sessions>,
    pub commands: &'a Mutex<crate::commands::CommandQueue>,
    pub agents: &'a crate::agent::Agents,
    pub connection_id: u64,
    pub installs: crate::lsp::WorkspaceInstalls,
    pub watched: Arc<Watched>,
}

impl Shared<'_> {
    fn ptys(&self) -> Result<MutexGuard<'_, Sessions>> {
        self.ptys
            .lock()
            .map_err(|_| anyhow!("workspace PTY state unavailable"))
    }
}

/// Runs a subscribed stream until the client closes it or a write fails.
pub fn run(input: impl Read, output: impl Write + Send, shared: Shared<'_>) -> Result<()> {
    let output = Mutex::new(output);
    let subscriptions = Mutex::new(Subscriptions::default());
    let closed = AtomicBool::new(false);
    send(&output, &Response::StreamSubscribed)?;
    thread::scope(|scope| {
        let pusher = scope.spawn(|| {
            let result = push(&output, &subscriptions, &closed, &shared);
            closed.store(true, Ordering::SeqCst);
            result
        });
        let result = receive(input, &subscriptions, &closed, &shared);
        closed.store(true, Ordering::SeqCst);
        crate::events::pulse();
        let pushed = pusher
            .join()
            .unwrap_or_else(|_| Err(anyhow!("stream pusher panicked")));
        result.and(pushed)
    })
}

fn send(output: &Mutex<impl Write>, response: &Response) -> Result<()> {
    let mut output = output
        .lock()
        .map_err(|_| anyhow!("stream output unavailable"))?;
    write_frame(&mut *output, response).context("write stream event")
}

fn event(event: StreamEvent) -> Response {
    Response::StreamEvent { event }
}

fn subscriptions(state: &Mutex<Subscriptions>) -> Result<MutexGuard<'_, Subscriptions>> {
    state
        .lock()
        .map_err(|_| anyhow!("stream subscriptions unavailable"))
}

/// Reads input frames until EOF. Failures become events, not disconnects.
fn receive(
    mut input: impl Read,
    state: &Mutex<Subscriptions>,
    closed: &AtomicBool,
    shared: &Shared<'_>,
) -> Result<()> {
    while !closed.load(Ordering::SeqCst) {
        let Some(request) = read_frame::<Request>(&mut input)? else {
            return Ok(());
        };
        let failure = match handle(request, state, shared) {
            Ok(()) => None,
            Err((Some(id), error)) => Some(StreamEvent::PtyError {
                id,
                message: format!("{error:#}"),
            }),
            Err((None, error)) => Some(StreamEvent::Error {
                message: format!("{error:#}"),
            }),
        };
        if let Some(failure) = failure {
            let mut state = subscriptions(state)?;
            if let StreamEvent::PtyError { id, .. } = &failure {
                state.ptys.remove(id);
            }
            state.queued.push(failure);
        }
        crate::events::pulse();
    }
    Ok(())
}

type Failure = (Option<String>, anyhow::Error);

fn handle(
    request: Request,
    state: &Mutex<Subscriptions>,
    shared: &Shared<'_>,
) -> Result<(), Failure> {
    let lock = |state| subscriptions(state).map_err(|error| (None, error));
    match request {
        Request::StreamPtyAttach { id, offset } => {
            let shell = shared
                .ptys()
                .and_then(|ptys| ptys.get(shared.workspace, &id))
                .map_err(|error| (Some(id.clone()), error))?;
            let end = shell
                .lock()
                .map_err(|_| (Some(id.clone()), anyhow!("workspace PTY unavailable")))?
                .output_end();
            if offset > end {
                return Err((
                    Some(id),
                    anyhow!("terminal output offset exceeds transcript"),
                ));
            }
            lock(state)?.ptys.insert(
                id,
                Attachment {
                    offset,
                    eof_sent: false,
                },
            );
        }
        Request::StreamPtyDetach { id } => {
            lock(state)?.ptys.remove(&id);
        }
        Request::StreamPtyInput { id, data, size } => {
            let write = || -> Result<()> {
                ensure!(
                    data.len() <= INPUT_LIMIT,
                    "terminal input must fit in 64 KiB"
                );
                let shell = shared.ptys()?.get(shared.workspace, &id)?;
                let mut shell = shell
                    .lock()
                    .map_err(|_| anyhow!("workspace PTY unavailable"))?;
                if let Some(size) = size {
                    shell.resize(size.rows, size.cols)?;
                }
                if !data.is_empty() {
                    shell.write(&data)?;
                }
                Ok(())
            };
            write().map_err(|error| (Some(id), error))?;
        }
        Request::StreamWatchCommands { after } => {
            lock(state)?.commands_after = Some(after);
        }
        other => {
            return Err((
                None,
                anyhow!("{} is not a stream request", request_name(&other)),
            ));
        }
    }
    Ok(())
}

fn request_name(request: &Request) -> String {
    serde_json::to_value(request)
        .ok()
        .and_then(|value| value.get("type")?.as_str().map(str::to_owned))
        .unwrap_or_else(|| "request".into())
}

/// Pushes changes until the stream closes.
fn push(
    output: &Mutex<impl Write>,
    state: &Mutex<Subscriptions>,
    closed: &AtomicBool,
    shared: &Shared<'_>,
) -> Result<()> {
    let root = shared.workspace.path();
    let root_text = root.to_str().context("workspace path must be UTF-8")?;
    let mut lsp_seen = crate::events::lsp_generation(root);
    let mut installs_seen = BTreeMap::new();
    let mut roster_seen = roster(shared, root)?;
    let mut roster_generation = 0u64;
    let mut agent_cursors = BTreeMap::new();
    let mut agent_generation = shared.agents.generation();
    let mut blocks_generation = crate::runtime::generation();
    let mut files_generation = shared.watched.generation();
    let mut coverage = Coverage::Starting;
    loop {
        let seen = crate::events::current();
        if closed.load(Ordering::SeqCst) {
            return Ok(());
        }
        let queued = std::mem::take(&mut subscriptions(state)?.queued);
        for queued in queued {
            send(output, &event(queued))?;
        }

        let mut more = false;
        for (id, update) in pty_updates(state, shared)? {
            match update {
                Ok((chunk, cwd)) => {
                    more |= chunk.more;
                    send(
                        output,
                        &event(StreamEvent::PtyOutput {
                            id,
                            data: chunk.data,
                            offset: chunk.offset,
                            dropped: chunk.dropped,
                            eof: chunk.eof,
                            cwd,
                        }),
                    )?;
                }
                Err(error) => send(
                    output,
                    &event(StreamEvent::PtyError {
                        id,
                        message: format!("{error:#}"),
                    }),
                )?,
            }
        }

        let lsp = crate::events::lsp_generation(root);
        if lsp != lsp_seen {
            lsp_seen = lsp;
            send(output, &event(StreamEvent::LspActivity { generation: lsp }))?;
        }

        let installs = shared.installs.snapshot();
        for (name, status) in &installs {
            if installs_seen.get(name) != Some(status) {
                send(
                    output,
                    &event(StreamEvent::LspInstall {
                        status: status.clone(),
                    }),
                )?;
            }
        }
        installs_seen = installs;

        let current = roster(shared, root)?;
        if current != roster_seen {
            roster_seen = current;
            roster_generation += 1;
            send(
                output,
                &event(StreamEvent::PtysChanged {
                    generation: roster_generation,
                }),
            )?;
        }

        let (agent_events, agent_more) = shared.agents.poll_stream(root, &mut agent_cursors);
        more |= agent_more;
        for agent_event in agent_events {
            send(
                output,
                &event(StreamEvent::AgentEvent { event: agent_event }),
            )?;
        }
        let generation = shared.agents.generation();
        if generation != agent_generation {
            agent_generation = generation;
            send(output, &event(StreamEvent::AgentsChanged { generation }))?;
        }
        let generation = crate::runtime::generation();
        if generation != blocks_generation {
            blocks_generation = generation;
            send(output, &event(StreamEvent::BlocksChanged { generation }))?;
        }

        let covered = shared.watched.coverage();
        if covered != coverage {
            coverage = covered;
            let complete = covered == Coverage::Complete;
            send(output, &event(StreamEvent::FilesWatched { complete }))?;
        }
        let (change, generation) = shared.watched.since(files_generation);
        files_generation = generation;
        if !change.is_empty() {
            send(
                output,
                &event(StreamEvent::FilesChanged {
                    files: change.files.into_iter().collect(),
                    folders: change.folders.into_iter().collect(),
                    git: change.git,
                    rescan: change.rescan,
                }),
            )?;
        }

        let after = subscriptions(state)?.commands_after;
        if let Some(after) = after {
            let commands = shared
                .commands
                .lock()
                .map_err(|_| anyhow!("client command queue unavailable"))?
                .poll(after, shared.connection_id, root_text);
            if let Some(last) = commands.iter().map(|command| command.id).max() {
                let mut state = subscriptions(state)?;
                if state.commands_after == Some(after) {
                    state.commands_after = Some(last);
                }
                drop(state);
                send(output, &event(StreamEvent::ClientCommands { commands }))?;
            }
        }

        if !more {
            crate::events::wait(seen, IDLE_WAKE);
        }
    }
}

type PtyUpdate = Result<(crate::shell::OutputChunk, String)>;

/// Collects new output for each attached PTY and advances its offset.
fn pty_updates(
    state: &Mutex<Subscriptions>,
    shared: &Shared<'_>,
) -> Result<Vec<(String, PtyUpdate)>> {
    let attached: Vec<(String, u64, bool)> = subscriptions(state)?
        .ptys
        .iter()
        .map(|(id, attachment)| (id.clone(), attachment.offset, attachment.eof_sent))
        .collect();
    let mut updates = Vec::new();
    for (id, offset, eof_sent) in attached {
        let update = (|| -> Result<Option<(crate::shell::OutputChunk, String)>> {
            let shell = shared.ptys()?.get(shared.workspace, &id)?;
            let mut shell = shell
                .lock()
                .map_err(|_| anyhow!("workspace PTY unavailable"))?;
            let Some(chunk) = shell.output_since(offset, eof_sent) else {
                return Ok(None);
            };
            let cwd = shell
                .cwd()?
                .to_str()
                .context("terminal cwd must be UTF-8")?
                .to_owned();
            Ok(Some((chunk, cwd)))
        })();
        let mut state = subscriptions(state)?;
        match update {
            Ok(None) => {}
            Ok(Some((chunk, cwd))) => {
                // A detach or a new attach while reading wins over this chunk.
                let Some(attachment) = state.ptys.get_mut(&id) else {
                    continue;
                };
                if attachment.offset != offset {
                    continue;
                }
                attachment.offset = chunk.offset;
                attachment.eof_sent |= chunk.eof;
                updates.push((id, Ok((chunk, cwd))));
            }
            Err(error) => {
                if state.ptys.remove(&id).is_some() {
                    updates.push((id, Err(error)));
                }
            }
        }
    }
    Ok(updates)
}

fn roster(shared: &Shared<'_>, root: &Path) -> Result<(u64, Vec<bool>)> {
    Ok(shared.ptys()?.roster(root))
}
