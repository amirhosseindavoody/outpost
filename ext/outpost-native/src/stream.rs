//! The window's event stream: pushed terminal output and workspace events.
//!
//! One connection per window subscribes to the daemon's event stream. A reader
//! thread files each pushed event into an inbox, and the host methods below
//! wait on that inbox, so the UI no longer polls the daemon. Over SSH this keeps
//! terminal output and language server activity from queueing behind requests.

use crate::connection::{DISCONNECT_PREFIX, with_session};
use crate::terminal::terminal_text;
use outpost::{Client, EventSender, describe_request_error};
use outpost_protocol::{
    AgentEvent, LspInstallStatus, QueuedClientCommand, Request, StreamEvent, TerminalSize,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, LazyLock, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// Output kept for a terminal the UI has not read yet.
const PENDING_LIMIT: usize = 1024 * 1024;
const WAIT_LIMIT: Duration = Duration::from_secs(30);
/// Structured agent events waiting for the UI. The daemon replays a session
/// the first time a stream sees it, so this only has to hold one burst.
const AGENT_EVENT_LIMIT: usize = 4000;
/// Changed paths waiting for the UI before they become "look at everything".
const CHANGED_PATHS_LIMIT: usize = 1000;

/// Agents generation last returned to the UI. The wait blocks until it changes
/// or new transcript events arrive, without a new argument on `workspace_next`.
static AGENTS_SEEN: AtomicU64 = AtomicU64::new(0);
/// Package blocks generation last returned to the UI, the same way.
static BLOCKS_SEEN: AtomicU64 = AtomicU64::new(0);

static SENDER: Mutex<Option<Connection>> = Mutex::new(None);
static INBOX: LazyLock<(Mutex<Inbox>, Condvar)> =
    LazyLock::new(|| (Mutex::new(Inbox::default()), Condvar::new()));

struct Connection {
    sender: EventSender,
    epoch: u64,
    commands_after: Option<u64>,
}

#[derive(Default)]
struct Inbox {
    /// Bumped whenever the stream is replaced, so stale readers and waiters stop.
    epoch: u64,
    /// Why the current stream ended, if it did.
    failure: Option<String>,
    ptys: HashMap<String, Pty>,
    lsp: u64,
    lsp_installs: BTreeMap<String, LspInstallStatus>,
    roster: u64,
    commands: Vec<QueuedClientCommand>,
    agents: u64,
    agent_events: VecDeque<AgentEvent>,
    blocks: u64,
    files: Option<FileChanges>,
    /// Whether the daemon watches every folder, when it said so anew.
    files_watched: Option<bool>,
}

/// What changed on disk since the UI last asked, merged over every event.
#[derive(Default, Serialize)]
pub(crate) struct FileChanges {
    files: BTreeSet<String>,
    folders: BTreeSet<String>,
    git: bool,
    rescan: bool,
}

impl FileChanges {
    fn add(&mut self, files: Vec<String>, folders: Vec<String>, git: bool, rescan: bool) {
        self.files.extend(files);
        self.folders.extend(folders);
        self.git |= git;
        self.rescan |= rescan || self.files.len() + self.folders.len() > CHANGED_PATHS_LIMIT;
        if self.rescan {
            self.files.clear();
            self.folders.clear();
        }
    }
}

#[derive(Default)]
struct Pty {
    /// Daemon offset of the first byte in `pending`.
    offset: u64,
    pending: Vec<u8>,
    dropped: u64,
    eof: bool,
    cwd: String,
    error: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PtyChunk {
    pub text: String,
    pub offset: u64,
    pub dropped: u64,
    pub eof: bool,
    pub cwd: String,
}

#[derive(Serialize)]
pub(crate) struct WorkspaceEvents {
    pub lsp: u64,
    pub lsp_installs: Vec<LspInstallStatus>,
    pub ptys: u64,
    pub commands: Vec<QueuedClientCommand>,
    pub agents: u64,
    pub agent_events: Vec<AgentEvent>,
    pub blocks: u64,
    pub files: Option<FileChanges>,
    pub files_watched: Option<bool>,
}

fn inbox() -> MutexGuard<'static, Inbox> {
    INBOX
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn sender() -> Result<MutexGuard<'static, Option<Connection>>, String> {
    SENDER
        .lock()
        .map_err(|_| "Event stream lock failed".to_owned())
}

/// Closes the stream; waiters return and the next call opens a new one.
pub(crate) fn close() {
    if let Ok(mut connection) = SENDER.lock() {
        {
            let mut inbox = inbox();
            *inbox = Inbox {
                epoch: inbox.epoch + 1,
                ..Inbox::default()
            };
            AGENTS_SEEN.store(0, Ordering::Relaxed);
            BLOCKS_SEEN.store(0, Ordering::Relaxed);
            INBOX.1.notify_all();
        }
        *connection = None;
    }
}

/// Runs `operation` on the open stream, opening it first if needed.
fn with_stream<T>(
    operation: impl FnOnce(&mut Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut connection = sender()?;
    if connection.is_none() {
        let target = with_session(|session| Ok(session.target.clone()))?;
        let (sender, receiver) = Client::connect(target)
            .and_then(Client::subscribe)
            .map_err(|error| format!("{error:#}"))?;
        let epoch = {
            let mut inbox = inbox();
            *inbox = Inbox {
                epoch: inbox.epoch + 1,
                ..Inbox::default()
            };
            inbox.epoch
        };
        thread::Builder::new()
            .name("outpost-events".into())
            .spawn(move || read(receiver, epoch))
            .map_err(|error| format!("start event reader: {error}"))?;
        *connection = Some(Connection {
            sender,
            epoch,
            commands_after: None,
        });
    }
    if let Some(message) = inbox().failure.as_ref() {
        return Err(format!("{DISCONNECT_PREFIX}{message}"));
    }
    let stream = connection.as_mut().expect("event stream is open");
    operation(stream).map_err(|message| fail(&mut inbox(), message))
}

fn send(stream: &mut Connection, request: Request) -> Result<(), String> {
    stream
        .sender
        .send(request)
        .map_err(|error| describe_request_error(error).1)
}

/// Report the failure on this stream until the workspace is reopened. A stream
/// ending must not tear down a request connection, which may already be new.
fn fail(inbox: &mut Inbox, message: String) -> String {
    let message = inbox.failure.get_or_insert(message);
    INBOX.1.notify_all();
    format!("{DISCONNECT_PREFIX}{message}")
}

fn read(mut receiver: outpost::EventReceiver, epoch: u64) {
    loop {
        let event = receiver.recv();
        let mut inbox = inbox();
        if inbox.epoch != epoch {
            return;
        }
        match event {
            Ok(Some(event)) => file(&mut inbox, event),
            Ok(None) | Err(_) => {
                let message = match event {
                    Err(error) => describe_request_error(error).1,
                    _ => "outpostd closed the event stream".into(),
                };
                fail(&mut inbox, message);
                return;
            }
        }
        INBOX.1.notify_all();
    }
}

fn file(inbox: &mut Inbox, event: StreamEvent) {
    match event {
        StreamEvent::PtyOutput {
            id,
            data,
            offset,
            dropped,
            eof,
            cwd,
        } => {
            let Some(pty) = inbox.ptys.get_mut(&id) else {
                return;
            };
            pty.dropped += dropped;
            if dropped > 0 {
                // The daemon skipped trimmed history; restart from its offset.
                pty.pending.clear();
                pty.offset = offset - data.len() as u64;
            }
            pty.pending.extend(data);
            if pty.pending.len() > PENDING_LIMIT {
                let excess = pty.pending.len() - PENDING_LIMIT;
                pty.pending.drain(..excess);
                pty.offset += excess as u64;
                pty.dropped += excess as u64;
            }
            pty.eof |= eof;
            pty.cwd = cwd;
        }
        StreamEvent::PtyError { id, message } => {
            if let Some(pty) = inbox.ptys.get_mut(&id) {
                pty.error = Some(message);
            }
        }
        StreamEvent::PtysChanged { generation } => inbox.roster = generation,
        StreamEvent::LspActivity { generation } => inbox.lsp = generation,
        StreamEvent::LspInstall { status } => {
            inbox.lsp_installs.insert(status.server.clone(), status);
        }
        StreamEvent::ClientCommands { commands } => inbox.commands.extend(commands),
        StreamEvent::AgentEvent { event } => {
            if inbox.agent_events.len() >= AGENT_EVENT_LIMIT {
                inbox.agent_events.pop_front();
            }
            inbox.agent_events.push_back(event);
        }
        StreamEvent::AgentsChanged { generation } => inbox.agents = generation,
        StreamEvent::BlocksChanged { generation } => inbox.blocks = generation,
        StreamEvent::FilesChanged {
            files,
            folders,
            git,
            rescan,
        } => inbox
            .files
            .get_or_insert_default()
            .add(files, folders, git, rescan),
        StreamEvent::FilesWatched { complete } => inbox.files_watched = Some(complete),
        // A frame this window sent was rejected; the stream itself is fine.
        StreamEvent::Error { message } => eprintln!("outpost event stream: {message}"),
    }
}

/// Waits on the inbox until `ready` holds, the timeout passes or the stream ends.
fn wait(
    epoch: u64,
    timeout: Duration,
    mut ready: impl FnMut(&mut Inbox) -> bool,
) -> Result<MutexGuard<'static, Inbox>, String> {
    let deadline = Instant::now() + timeout.min(WAIT_LIMIT);
    let mut inbox = inbox();
    loop {
        if inbox.epoch != epoch {
            // The stream was replaced; the caller starts again on the new one.
            return Ok(inbox);
        }
        if let Some(message) = inbox.failure.clone() {
            return Err(format!("{DISCONNECT_PREFIX}{message}"));
        }
        if ready(&mut inbox) {
            return Ok(inbox);
        }
        let now = Instant::now();
        if now >= deadline {
            return Ok(inbox);
        }
        inbox = INBOX
            .1
            .wait_timeout(inbox, deadline - now)
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .0;
    }
}

/// Waits for output of a workspace PTY after `offset` and returns it as text.
///
/// The first call for a PTY, or a call at another offset than the last one
/// returned, attaches the stream at that offset so the daemon replays from it.
pub(crate) fn pty_next(id: String, offset: u64, timeout: Duration) -> Result<PtyChunk, String> {
    let epoch = with_stream(|stream| {
        let attached = inbox()
            .ptys
            .get(&id)
            .is_some_and(|pty| pty.offset == offset && pty.error.is_none());
        if !attached {
            inbox().ptys.insert(
                id.clone(),
                Pty {
                    offset,
                    ..Pty::default()
                },
            );
            send(
                stream,
                Request::StreamPtyAttach {
                    id: id.clone(),
                    offset,
                },
            )?;
        }
        Ok(stream.epoch)
    })?;
    let mut inbox = wait(epoch, timeout, |inbox| {
        inbox.ptys.get(&id).is_none_or(|pty| {
            !pty.pending.is_empty() || pty.eof || pty.dropped > 0 || pty.error.is_some()
        })
    })?;
    let Some(pty) = inbox.ptys.get_mut(&id) else {
        // Closed meanwhile, or the stream was replaced.
        return Ok(PtyChunk {
            text: String::new(),
            offset,
            dropped: 0,
            eof: false,
            cwd: String::new(),
        });
    };
    if let Some(message) = pty.error.take() {
        inbox.ptys.remove(&id);
        return Err(message);
    }
    let read = pty.pending.len();
    let mut pending = std::mem::take(&mut pty.pending);
    // An incomplete UTF-8 sequence waits for the rest of its bytes.
    let text = terminal_text(&mut pending, Vec::new(), pty.eof);
    pty.offset += (read - pending.len()) as u64;
    pty.pending = pending;
    let chunk = PtyChunk {
        text,
        offset: pty.offset,
        dropped: std::mem::take(&mut pty.dropped),
        eof: pty.eof,
        cwd: pty.cwd.clone(),
    };
    Ok(chunk)
}

/// Sends input and an optional new size to a workspace PTY without waiting.
pub(crate) fn pty_send(
    id: String,
    input: String,
    size: Option<TerminalSize>,
) -> Result<(), String> {
    if input.is_empty() && size.is_none() {
        return Ok(());
    }
    with_stream(|stream| {
        send(
            stream,
            Request::StreamPtyInput {
                id,
                data: input.into_bytes(),
                size,
            },
        )
    })
}

/// Stops pushing a PTY's output to this window.
pub(crate) fn pty_detach(id: String) -> Result<(), String> {
    inbox().ptys.remove(&id);
    INBOX.1.notify_all();
    let mut connection = sender()?;
    if let Some(stream) = connection.as_mut()
        && let Err(message) = send(stream, Request::StreamPtyDetach { id })
    {
        fail(&mut inbox(), message);
    }
    Ok(())
}

/// Waits until language server activity, a PTY list change, a structured
/// agent change, or a client command arrives after what the caller has seen.
pub(crate) fn workspace_next(
    lsp_seen: u64,
    ptys_seen: u64,
    commands_after: u64,
    timeout: Duration,
) -> Result<WorkspaceEvents, String> {
    let epoch = with_stream(|stream| {
        if stream.commands_after.is_none() {
            stream.commands_after = Some(commands_after);
            send(
                stream,
                Request::StreamWatchCommands {
                    after: commands_after,
                },
            )?;
        }
        Ok(stream.epoch)
    })?;
    let agents_seen = AGENTS_SEEN.load(Ordering::Relaxed);
    let blocks_seen = BLOCKS_SEEN.load(Ordering::Relaxed);
    let mut inbox = wait(epoch, timeout, |inbox| {
        inbox.commands.retain(|command| command.id > commands_after);
        inbox.lsp != lsp_seen
            || !inbox.lsp_installs.is_empty()
            || inbox.roster != ptys_seen
            || inbox.agents != agents_seen
            || inbox.blocks != blocks_seen
            || !inbox.agent_events.is_empty()
            || inbox.files.is_some()
            || inbox.files_watched.is_some()
            || !inbox.commands.is_empty()
    })?;
    if inbox.epoch != epoch {
        return Ok(WorkspaceEvents {
            lsp: lsp_seen,
            lsp_installs: Vec::new(),
            ptys: ptys_seen,
            commands: Vec::new(),
            agents: agents_seen,
            agent_events: Vec::new(),
            blocks: blocks_seen,
            files: None,
            files_watched: None,
        });
    }
    let agents = inbox.agents;
    AGENTS_SEEN.store(agents, Ordering::Relaxed);
    let blocks = inbox.blocks;
    BLOCKS_SEEN.store(blocks, Ordering::Relaxed);
    Ok(WorkspaceEvents {
        lsp: inbox.lsp,
        lsp_installs: std::mem::take(&mut inbox.lsp_installs)
            .into_values()
            .collect(),
        ptys: inbox.roster,
        commands: std::mem::take(&mut inbox.commands),
        agents,
        agent_events: std::mem::take(&mut inbox.agent_events)
            .into_iter()
            .collect(),
        blocks,
        files: inbox.files.take(),
        files_watched: inbox.files_watched.take(),
    })
}

#[cfg(test)]
mod tests {
    use super::{Inbox, Pty, file, pty_detach, pty_next, pty_send, workspace_next};
    use crate::connection::{open_workspace_target, with_client_request};
    use outpost::Target;
    use outpost_protocol::{ClientCommand, Request, Response, StreamEvent, TerminalSize};
    use std::path::PathBuf;
    use std::time::{Duration, Instant};
    use std::{env, fs};

    fn output(data: &[u8], offset: u64, dropped: u64) -> StreamEvent {
        StreamEvent::PtyOutput {
            id: "pty-1".into(),
            data: data.to_vec(),
            offset,
            dropped,
            eof: false,
            cwd: "/w".into(),
        }
    }

    #[test]
    fn merges_file_changes_until_there_are_too_many() {
        let mut inbox = Inbox::default();
        let changed = |files: Vec<String>, git| StreamEvent::FilesChanged {
            files,
            folders: vec!["src".into()],
            git,
            rescan: false,
        };
        file(&mut inbox, changed(vec!["src/a".into(), "src/b".into()], false));
        file(&mut inbox, changed(vec!["src/b".into()], true));
        let change = inbox.files.take().unwrap();
        assert_eq!((change.files.len(), change.folders.len()), (2, 1));
        assert!(change.git && !change.rescan);
        let many = (0..=super::CHANGED_PATHS_LIMIT).map(|at| format!("f{at}"));
        file(&mut inbox, changed(many.collect(), false));
        let change = inbox.files.take().unwrap();
        assert!(change.rescan && change.files.is_empty() && change.folders.is_empty());
    }

    #[test]
    fn files_output_only_for_attached_ptys_and_restarts_after_drops() {
        let mut inbox = Inbox::default();
        file(&mut inbox, output(b"ignored", 7, 0));
        assert!(inbox.ptys.is_empty());

        inbox.ptys.insert("pty-1".into(), Pty::default());
        file(&mut inbox, output(b"ab", 2, 0));
        file(&mut inbox, output(b"cd", 4, 0));
        let pty = &inbox.ptys["pty-1"];
        assert_eq!((pty.offset, pty.pending.as_slice()), (0, &b"abcd"[..]));
        assert_eq!(pty.cwd, "/w");

        file(&mut inbox, output(b"xy", 20, 14));
        let pty = &inbox.ptys["pty-1"];
        assert_eq!((pty.offset, pty.pending.as_slice()), (18, &b"xy"[..]));
        assert_eq!(pty.dropped, 14);
    }

    #[test]
    fn files_roster_language_and_command_events() {
        let mut inbox = Inbox::default();
        file(&mut inbox, StreamEvent::PtysChanged { generation: 2 });
        file(&mut inbox, StreamEvent::LspActivity { generation: 5 });
        file(
            &mut inbox,
            StreamEvent::Error {
                message: "rejected frame".into(),
            },
        );
        file(
            &mut inbox,
            StreamEvent::AgentEvent {
                event: outpost_protocol::AgentEvent {
                    seq: 1,
                    session_id: "s".into(),
                    body: outpost_protocol::AgentEventBody::AssistantText { text: "Hi".into() },
                },
            },
        );
        file(&mut inbox, StreamEvent::AgentsChanged { generation: 4 });
        assert_eq!((inbox.roster, inbox.lsp, inbox.agents), (2, 5, 4));
        assert_eq!(inbox.agent_events.len(), 1);
        assert!(inbox.failure.is_none(), "a rejected frame keeps the stream");
    }

    /// Runs the window's stream against a real local daemon. Needs the
    /// workspace's `outpostd` built first (`cargo build` at the repository root).
    #[cfg(unix)]
    #[test]
    fn streams_terminal_output_and_workspace_events_from_a_local_daemon() {
        let daemon = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/outpostd");
        if !daemon.is_file() {
            eprintln!("skipping: build outpostd at the repository root first");
            return;
        }
        let temp = env::temp_dir().join(format!("outpost-native-stream-{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp);
        let workspace = temp.join("work");
        fs::create_dir_all(&workspace).unwrap();
        fs::write(temp.join("config.json"), "{}").unwrap();
        // SAFETY: this is the only test in the crate that touches these variables.
        unsafe {
            env::set_var("OUTPOST_DAEMON", &daemon);
            env::set_var("OUTPOST_RUNTIME_DIR", temp.join("run"));
            env::set_var("OUTPOST_CONFIG", temp.join("config.json"));
            env::set_var("OUTPOST_STATE_FILE", temp.join("state.json"));
            env::set_var("XDG_STATE_HOME", temp.join("state"));
            env::set_var("SHELL", "/bin/sh");
        }
        let workspace = fs::canonicalize(&workspace).unwrap();
        open_workspace_target(Target::Local(workspace.clone()), false, true).unwrap();

        let id = with_client_request(
            Request::PtySpawn {
                agent: None,
                size: TerminalSize { rows: 24, cols: 80 },
            },
            |response| match response {
                Response::PtySpawned { session } => Ok(session.id),
                _ => Err("expected a PTY".to_owned()),
            },
        )
        .unwrap();

        pty_send(
            id.clone(),
            "stty -echo; printf 'size:'; stty size; printf 'caf\\303\\251\\n'\n".into(),
            Some(TerminalSize { rows: 30, cols: 90 }),
        )
        .unwrap();
        let mut text = String::new();
        let mut offset = 0;
        let deadline = Instant::now() + Duration::from_secs(10);
        while !text.contains("café") {
            assert!(Instant::now() < deadline, "no pushed output: {text:?}");
            let chunk = pty_next(id.clone(), offset, Duration::from_secs(2)).unwrap();
            assert!(chunk.offset >= offset);
            offset = chunk.offset;
            text.push_str(&chunk.text);
        }
        assert!(text.contains("size:30 90"), "{text:?}");
        assert_eq!(
            text.matches('\u{fffd}').count(),
            0,
            "UTF-8 split across pushes"
        );

        // A command posted by another client wakes the workspace waiter.
        let mut poster = outpost::Client::connect(Target::Local(workspace.clone())).unwrap();
        let posted = poster
            .post_client_command(
                None,
                ClientCommand::RunAction {
                    action: "palette".into(),
                },
            )
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let events = loop {
            let events = workspace_next(u64::MAX, u64::MAX, 0, Duration::from_secs(2)).unwrap();
            if !events.commands.is_empty() || Instant::now() > deadline {
                break events;
            }
        };
        assert_eq!(
            events
                .commands
                .iter()
                .map(|command| command.id)
                .collect::<Vec<_>>(),
            vec![posted]
        );

        // Closing the PTY reports an error to a waiting reader.
        with_client_request(Request::PtyClose { id: id.clone() }, |_| Ok(())).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match pty_next(id.clone(), offset, Duration::from_secs(2)) {
                Err(message) => {
                    assert!(message.contains("unknown workspace PTY"), "{message}");
                    break;
                }
                Ok(chunk) => offset = chunk.offset,
            }
            assert!(Instant::now() < deadline, "closed PTY kept streaming");
        }
        pty_detach(id).unwrap();

        // A stream can close while the request connection is still usable.
        let epoch = super::sender().unwrap().as_ref().unwrap().epoch;
        let (sender, receiver) = outpost::Client::connect(Target::Local(workspace.clone()))
            .unwrap()
            .subscribe()
            .unwrap();
        drop(sender);
        super::read(receiver, epoch);
        assert!(
            workspace_next(0, 0, 0, Duration::ZERO)
                .err()
                .is_some_and(|message| message.starts_with(crate::connection::DISCONNECT_PREFIX))
        );
        with_client_request(Request::List { path: ".".into() }, |_| Ok(())).unwrap();

        open_workspace_target(Target::Local(workspace), false, true).unwrap();
        workspace_next(0, 0, 0, Duration::ZERO).unwrap();
        crate::connection::drop_all_connections(None);
        drop(poster);
        let _ = outpost::stop_local_daemon();
        let _ = fs::remove_dir_all(&temp);
    }
}
