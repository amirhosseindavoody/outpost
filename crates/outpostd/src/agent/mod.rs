//! Structured agent sessions.
//!
//! The daemon owns each agent process. Adapters translate ACP or a CLI's JSON
//! stream into [`AgentEvent`]s. The transcript is kept in memory and under the
//! outpost state directory, and a later attach replays it. Closing the view
//! does not stop the process; [`Agents::close`] does.

mod acp;
mod jsonl;
mod mock;
mod process;

use crate::shell::{AgentConfig, Config};
use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    AgentBackend, AgentEvent, AgentEventBody, AgentPermissionOption, AgentSessionInfo, AgentStatus,
    AgentToolKind, AgentToolStatus, AgentWorkspaceSessions,
};
use process::lock;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, DirBuilder, File};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const MAX_TEXT: usize = 64 * 1024;
const MAX_SESSIONS: usize = 32;
const MAX_PER_WORKSPACE: usize = 8;
/// Side questions kept per session. A new one past this closes the oldest
/// side question that is not answering.
const MAX_SIDE_QUESTIONS: usize = 8;
const MAX_PROMPT: usize = 256 * 1024;
const MAX_REPLAY: usize = 8 * 1024;
const MAX_EVENTS: usize = 4_000;
/// At most this many events are copied into a fork or side question, so the
/// copy keeps room for its own turns under [`MAX_EVENTS`].
const MAX_COPIED_EVENTS: usize = 3_000;
const SIDE_NOTE: &str = "You are answering a side question about the conversation below. \
It is separate from the main conversation, which keeps going without your answer. \
Answer briefly from what you already know. Do not edit files or run commands that change anything.";
const STREAM_BATCH: usize = 32;
const OLD_RESTART_ERROR: &str = "The daemon restarted and this agent process is gone.";

pub(crate) use mock::run as mock_main;

pub(crate) struct StartRequest {
    pub agent: String,
    pub model: Option<String>,
    pub cwd: Option<String>,
    pub prompt: String,
    pub backend: Option<AgentBackend>,
}

#[derive(Clone)]
pub(crate) struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub model: Option<String>,
    pub backend: AgentBackend,
    /// The outpost workspace is trusted, so ACP adapters may pass the CLI's
    /// own workspace-trust flag. Restricted and blocked workspaces stay
    /// untrusted and the agent reports that itself.
    pub trust_workspace: bool,
}

pub(crate) struct ToolPatch {
    pub id: String,
    pub title: Option<String>,
    pub kind: Option<AgentToolKind>,
    pub status: Option<AgentToolStatus>,
    pub command: Option<String>,
    pub diff: Option<String>,
    pub locations: Option<Vec<String>>,
    pub output: Option<String>,
    pub raw_input: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PermissionReply {
    Acp,
    CursorPlan,
    CursorQuestion,
    Claude,
}

pub(crate) struct PendingPermission {
    pub request_id: String,
    pub title: String,
    pub options: Vec<AgentPermissionOption>,
    pub tool_call_id: Option<String>,
    pub acp_id: Option<Value>,
    pub reply: PermissionReply,
    /// Question id for `cursor/ask_question`, when `reply` is `CursorQuestion`.
    pub question_id: Option<String>,
    pub claude_input: Option<Value>,
}

struct ToolSnap {
    id: String,
    title: String,
    kind: AgentToolKind,
    status: AgentToolStatus,
    command: Option<String>,
    diff: Option<String>,
    locations: Vec<String>,
    output: Option<String>,
    raw_input: Option<String>,
    acp_title: acp::ToolTitle,
}

impl ToolSnap {
    fn new(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            title: id.to_owned(),
            kind: AgentToolKind::Other,
            status: AgentToolStatus::Pending,
            command: None,
            diff: None,
            locations: Vec::new(),
            output: None,
            raw_input: None,
            acp_title: acp::ToolTitle::default(),
        }
    }

    fn merge(&mut self, patch: ToolPatch) {
        if let Some(title) = patch.title {
            self.title = clip(&title, 500);
        }
        if let Some(kind) = patch.kind {
            self.kind = kind;
        }
        if let Some(status) = patch.status {
            self.status = status;
        }
        if let Some(command) = patch.command {
            self.command = Some(clip(&command, MAX_TEXT));
        }
        if let Some(diff) = patch.diff {
            self.diff = Some(clip(&diff, MAX_TEXT));
        }
        if let Some(locations) = patch.locations {
            self.locations = locations
                .into_iter()
                .take(32)
                .map(|path| clip(&path, 1000))
                .collect();
        }
        if let Some(output) = patch.output {
            self.output = Some(clip(&output, MAX_TEXT));
        }
        if let Some(raw_input) = patch.raw_input {
            self.raw_input = Some(clip(&raw_input, 8_000));
        }
    }

    fn event(&self) -> AgentEventBody {
        AgentEventBody::ToolCall {
            id: self.id.clone(),
            title: self.title.clone(),
            kind: self.kind,
            status: self.status,
            command: self.command.clone(),
            diff: self.diff.clone(),
            locations: self.locations.clone(),
            output: self.output.clone(),
            raw_input: self.raw_input.clone(),
        }
    }
}

struct SessionState {
    info: AgentSessionInfo,
    events: Vec<AgentEvent>,
    pending: Vec<PendingPermission>,
    tools: BTreeMap<String, ToolSnap>,
    remote_id: Option<String>,
    resume_id: Option<String>,
    limited: bool,
    /// Files this session's tool calls read or edited since the daemon
    /// started: path as the agent named it (absolute, or relative to the
    /// session's folder) to whether it edited it and when it last touched it.
    touches: BTreeMap<String, Touch>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Touch {
    edited: bool,
    at_ms: u64,
}

/// How long the explorer marks a file an agent read or edited.
pub(crate) const TOUCH_WINDOW_MS: u64 = 15 * 60 * 1000;
const MAX_TOUCHES: usize = 512;

/// The paths a tool call read or edited: its locations, and for an edit the
/// files its diff names. Searches, commands and failed calls touch nothing.
fn touched_paths(body: &AgentEventBody) -> Option<(bool, Vec<String>)> {
    let AgentEventBody::ToolCall {
        kind,
        status,
        locations,
        diff,
        ..
    } = body
    else {
        return None;
    };
    let edited = match kind {
        AgentToolKind::Read => false,
        AgentToolKind::Edit | AgentToolKind::Delete | AgentToolKind::Move => true,
        _ => return None,
    };
    if *status == AgentToolStatus::Failed {
        return None;
    }
    let mut paths: Vec<String> = locations
        .iter()
        .map(|path| path.trim().to_owned())
        .filter(|path| !path.is_empty())
        .collect();
    if edited && let Some(diff) = diff {
        for line in diff.lines() {
            let Some(rest) = line
                .strip_prefix("+++ ")
                .or_else(|| line.strip_prefix("--- "))
            else {
                continue;
            };
            let path = rest.trim();
            let path = path
                .strip_prefix("b/")
                .or_else(|| path.strip_prefix("a/"))
                .unwrap_or(path);
            if !path.is_empty() && path != "/dev/null" && !paths.iter().any(|known| known == path) {
                paths.push(path.to_owned());
            }
        }
    }
    (!paths.is_empty()).then_some((edited, paths))
}

fn record_touches(
    touches: &mut BTreeMap<String, Touch>,
    edited: bool,
    paths: Vec<String>,
    at_ms: u64,
) {
    for path in paths {
        let touch = touches.entry(path).or_insert(Touch { edited, at_ms });
        touch.edited |= edited;
        touch.at_ms = at_ms;
    }
    while touches.len() > MAX_TOUCHES {
        let oldest = touches
            .iter()
            .min_by_key(|(_, touch)| touch.at_ms)
            .map(|(path, _)| path.clone());
        match oldest {
            Some(path) => touches.remove(&path),
            None => break,
        };
    }
}

/// `path` relative to `root`, resolving a relative path against `cwd`; None
/// outside the root.
fn relative_to_root(path: &str, cwd: &Path, root: &Path) -> Option<String> {
    let joined = if Path::new(path).is_absolute() {
        PathBuf::from(path)
    } else {
        cwd.join(path)
    };
    let mut clean = PathBuf::new();
    for part in joined.components() {
        match part {
            std::path::Component::ParentDir => {
                clean.pop();
            }
            std::path::Component::CurDir => {}
            other => clean.push(other),
        }
    }
    let relative = clean.strip_prefix(root).ok()?;
    let text = relative.to_str()?.to_owned();
    (!text.is_empty()).then_some(text)
}

struct Session {
    id: String,
    root: PathBuf,
    /// The session a side question is about. Side sessions do not count
    /// toward the per-workspace limit and close with their parent.
    side_of: Option<String>,
    dir: PathBuf,
    launch: Launch,
    actions: Mutex<()>,
    state: Mutex<SessionState>,
    live: Mutex<Option<Arc<process::Process>>>,
    acp: Mutex<Option<Arc<acp::AcpState>>>,
    busy: AtomicBool,
    cancel: AtomicBool,
    cancel_done: AtomicBool,
    failed: AtomicBool,
    generation: Arc<AtomicU64>,
    events_file: Mutex<File>,
}

#[derive(Serialize)]
struct Meta<'a> {
    root: &'a str,
    info: &'a AgentSessionInfo,
    program: &'a str,
    args: &'a [String],
    cwd: &'a str,
    remote_id: Option<&'a str>,
    resume_id: Option<&'a str>,
}

#[derive(serde::Deserialize)]
struct StoredMeta {
    root: String,
    info: AgentSessionInfo,
    program: String,
    #[serde(default)]
    args: Vec<String>,
    cwd: String,
    #[serde(default)]
    remote_id: Option<String>,
    #[serde(default)]
    resume_id: Option<String>,
}

pub(crate) struct Agents {
    inner: Mutex<Inner>,
    generation: Arc<AtomicU64>,
    epoch: u128,
    next: AtomicU64,
}

struct Inner {
    dir: PathBuf,
    sessions: BTreeMap<String, Arc<Session>>,
}

impl Agents {
    pub(crate) fn open() -> Result<Self> {
        // Created on the first session. An empty daemon must not add a sibling
        // next to draft checkpoints under the state directory.
        let dir = crate::large::state_dir()?.join("agents");
        let generation = Arc::new(AtomicU64::new(1));
        let agents = Self {
            inner: Mutex::new(Inner {
                dir: dir.clone(),
                sessions: BTreeMap::new(),
            }),
            generation: Arc::clone(&generation),
            epoch: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            next: AtomicU64::new(1),
        };
        let loaded = Session::load_dir(&dir, &generation)?;
        {
            let mut inner = lock(&agents.inner);
            for session in loaded {
                session.recover_after_restart();
                inner.sessions.insert(session.id.clone(), session);
            }
        }
        Ok(agents)
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    pub(crate) fn list(&self, workspace: &Workspace) -> Result<Vec<AgentSessionInfo>> {
        let inner = lock(&self.inner);
        let mut sessions: Vec<_> = inner
            .sessions
            .values()
            .filter(|session| session.root == workspace.path())
            .map(|session| session.info())
            .collect();
        sessions.sort_by(|left, right| {
            left.created_ms
                .cmp(&right.created_ms)
                .then(left.id.cmp(&right.id))
        });
        Ok(sessions)
    }

    /// The permission requests the workspace's sessions wait on, oldest
    /// session first.
    pub(crate) fn prompts(&self, workspace: &Workspace) -> Vec<outpost_protocol::PendingPrompt> {
        let inner = lock(&self.inner);
        let mut sessions: Vec<_> = inner
            .sessions
            .values()
            .filter(|session| session.root == workspace.path())
            .cloned()
            .collect();
        drop(inner);
        sessions.sort_by(|left, right| {
            let (left_info, right_info) = (left.info(), right.info());
            left_info
                .created_ms
                .cmp(&right_info.created_ms)
                .then(left.id.cmp(&right.id))
        });
        let mut prompts = Vec::new();
        for session in sessions {
            let state = lock(&session.state);
            for pending in &state.pending {
                prompts.push(outpost_protocol::PendingPrompt {
                    session: session.id.clone(),
                    agent: state.info.agent.clone(),
                    session_title: state.info.title.clone(),
                    request_id: pending.request_id.clone(),
                    title: pending.title.clone(),
                    options: pending.options.clone(),
                });
            }
        }
        prompts
    }

    /// The files the workspace's sessions read or edited in the last
    /// `TOUCH_WINDOW_MS`, newest first, relative to the workspace root.
    pub(crate) fn touches(
        &self,
        workspace: &Workspace,
        now: u64,
    ) -> (
        Vec<outpost_protocol::AgentTouch>,
        Vec<outpost_protocol::AgentTouchSession>,
    ) {
        let sessions: Vec<_> = lock(&self.inner)
            .sessions
            .values()
            .filter(|session| session.root == workspace.path())
            .cloned()
            .collect();
        let mut touches = Vec::new();
        let mut named = Vec::new();
        for session in sessions {
            let state = lock(&session.state);
            let cwd = PathBuf::from(&state.info.cwd);
            let before = touches.len();
            for (path, touch) in &state.touches {
                if now.saturating_sub(touch.at_ms) > TOUCH_WINDOW_MS {
                    continue;
                }
                let Some(path) = relative_to_root(path, &cwd, &session.root) else {
                    continue;
                };
                touches.push(outpost_protocol::AgentTouch {
                    path,
                    session: session.id.clone(),
                    kind: if touch.edited {
                        outpost_protocol::AgentTouchKind::Edited
                    } else {
                        outpost_protocol::AgentTouchKind::Read
                    },
                    at_ms: touch.at_ms,
                });
            }
            if touches.len() > before {
                named.push(outpost_protocol::AgentTouchSession {
                    id: session.id.clone(),
                    title: state.info.title.clone(),
                    status: state.info.status,
                });
            }
        }
        touches.sort_by(|left, right| {
            right
                .at_ms
                .cmp(&left.at_ms)
                .then(left.path.cmp(&right.path))
        });
        (touches, named)
    }

    /// Every session on this daemon, grouped by workspace root. Roots are
    /// sorted, and sessions in each root are oldest first like `list`.
    pub(crate) fn list_all(&self) -> Vec<AgentWorkspaceSessions> {
        let inner = lock(&self.inner);
        let mut groups: BTreeMap<String, Vec<AgentSessionInfo>> = BTreeMap::new();
        for session in inner.sessions.values() {
            // The client names workspaces by UTF-8 roots; `Open` rejects others.
            let Some(root) = session.root.to_str() else {
                continue;
            };
            groups
                .entry(root.to_owned())
                .or_default()
                .push(session.info());
        }
        groups
            .into_iter()
            .map(|(root, mut sessions)| {
                sessions.sort_by(|left, right| {
                    left.created_ms
                        .cmp(&right.created_ms)
                        .then(left.id.cmp(&right.id))
                });
                AgentWorkspaceSessions { root, sessions }
            })
            .collect()
    }

    pub(crate) fn attach(
        &self,
        workspace: &Workspace,
        id: &str,
        after: u64,
    ) -> Result<(AgentSessionInfo, Vec<AgentEvent>)> {
        let session = self.get(workspace, id)?;
        Ok(session.snapshot(after))
    }

    pub(crate) fn start(
        &self,
        workspace: &Workspace,
        config: &Config,
        request: StartRequest,
        env: &[(String, String)],
    ) -> Result<AgentSessionInfo> {
        let prompt = checked_prompt(&request.prompt)?;
        let agent = config
            .agents
            .iter()
            .find(|entry| entry.name == request.agent)
            .with_context(|| format!("unknown configured agent {}", request.agent))?;
        let backend = resolve_backend(agent, request.backend);
        let cwd = resolve_cwd(workspace, request.cwd.as_deref())?;
        let model = request.model.filter(|model| !model.trim().is_empty());
        if let Some(model) = &model {
            ensure!(!model.contains('\0'), "model name must not contain NUL");
            ensure!(model.len() <= 256, "model name is too long");
        }
        let launch = Launch {
            program: agent.command.clone(),
            args: agent.args.clone(),
            cwd,
            model,
            backend,
            trust_workspace: crate::trust::is_trusted(workspace.path()),
        };
        let session =
            self.make_session(workspace, &agent.name, agent.models.clone(), launch, None)?;
        let env = env.to_vec();
        let action = lock(&session.actions);
        let started = match session.launch.backend {
            AgentBackend::Acp => acp::start(Arc::clone(&session), prompt, env, false),
            AgentBackend::Cursor | AgentBackend::Codex | AgentBackend::Claude => {
                jsonl::start(Arc::clone(&session), prompt, env, false)
            }
        };
        drop(action);
        if let Err(error) = started {
            self.drop_session(&session.id);
            return Err(error);
        }
        Ok(session.info())
    }

    pub(crate) fn prompt(
        &self,
        workspace: &Workspace,
        id: &str,
        text: String,
        env: &[(String, String)],
    ) -> Result<AgentSessionInfo> {
        let text = checked_prompt(&text)?;
        let session = self.get(workspace, id)?;
        let _action = lock(&session.actions);
        ensure!(
            !session.busy.load(Ordering::SeqCst),
            "agent is still working on the current prompt"
        );
        ensure!(session.dir.is_dir(), "agent session was closed");
        ensure!(
            session.status() != AgentStatus::Starting,
            "agent is still starting"
        );
        resolve_cwd(workspace, session.launch.cwd.to_str())?;
        match session.launch.backend {
            AgentBackend::Acp => {
                if !acp::follow_up(&session, &text) {
                    acp::start(Arc::clone(&session), text, env.to_vec(), true)?;
                }
            }
            AgentBackend::Cursor | AgentBackend::Codex | AgentBackend::Claude => {
                jsonl::start(Arc::clone(&session), text, env.to_vec(), true)?;
            }
        }
        Ok(session.info())
    }

    pub(crate) fn permission(
        &self,
        workspace: &Workspace,
        id: &str,
        request_id: &str,
        option_id: Option<String>,
    ) -> Result<AgentSessionInfo> {
        let session = self.get(workspace, id)?;
        let _action = lock(&session.actions);
        let pending = session.take_permission(request_id, option_id.as_deref())?;
        session.answer_permission(&pending, option_id.clone())?;
        session.append(AgentEventBody::PermissionResolved {
            request_id: request_id.to_owned(),
            option_id,
        });
        if !session.cancel.load(Ordering::SeqCst) {
            session.set_status(if session.info().permission_request.is_some() {
                AgentStatus::WaitingApproval
            } else {
                AgentStatus::Running
            });
        }
        Ok(session.info())
    }

    pub(crate) fn cancel(&self, workspace: &Workspace, id: &str) -> Result<AgentSessionInfo> {
        let session = self.get(workspace, id)?;
        let _action = lock(&session.actions);
        if !session.busy.load(Ordering::SeqCst) {
            return Ok(session.info());
        }
        session.cancel.store(true, Ordering::SeqCst);
        while let Some(pending) = session.take_any_permission() {
            let _ = session.answer_permission(&pending, None);
            session.append(AgentEventBody::PermissionResolved {
                request_id: pending.request_id,
                option_id: None,
            });
        }
        if session.launch.backend == AgentBackend::Acp
            && !matches!(
                session.status(),
                AgentStatus::Starting | AgentStatus::Resuming
            )
        {
            let _ = acp::notify_cancel(&session);
        } else {
            session.stop_process();
        }
        session.finish_cancel();
        Ok(session.info())
    }

    pub(crate) fn close(&self, workspace: &Workspace, id: &str) -> Result<()> {
        let session = self.get(workspace, id)?;
        self.drop_session(&session.id);
        Ok(())
    }

    /// Starts an idle copy of a conversation. The copy runs the same agent
    /// command in the same folder. Its first prompt starts a new process and
    /// sends the copied conversation as context, the same way a session
    /// continues after the daemon restarts.
    ///
    /// A fork of a session that is mid-turn leaves out the running turn, so
    /// the copy never holds a half-finished tool call.
    pub(crate) fn fork(
        &self,
        workspace: &Workspace,
        id: &str,
        before_seq: Option<u64>,
    ) -> Result<AgentSessionInfo> {
        let source = self.get(workspace, id)?;
        ensure!(
            source.side_of.is_none(),
            "a side question cannot be forked; fork the main conversation instead"
        );
        let cut = before_seq.or_else(|| {
            source
                .busy
                .load(Ordering::SeqCst)
                .then(|| source.last_user_seq())
                .flatten()
        });
        let (history, title) = source.history(cut);
        let info = source.info();
        let session = self.make_session(
            workspace,
            &info.agent,
            info.available_models.clone(),
            source.copied_launch(),
            None,
        )?;
        session.copy_history(history, title, Some(source.id.clone()));
        session.set_status(AgentStatus::Done);
        self.bump();
        Ok(session.info())
    }

    /// Asks `text` in a side session that has a copy of the conversation so
    /// far, including a turn that is still running. Nothing is added to the
    /// main session. Earlier side questions stay, up to
    /// [`MAX_SIDE_QUESTIONS`]; each takes follow-ups with [`Agents::prompt`].
    pub(crate) fn side_question(
        &self,
        workspace: &Workspace,
        id: &str,
        text: String,
        env: &[(String, String)],
    ) -> Result<AgentSessionInfo> {
        let text = checked_prompt(&text)?;
        let source = self.get(workspace, id)?;
        ensure!(
            source.side_of.is_none(),
            "ask a follow-up in the open side question instead"
        );
        let mut earlier: Vec<(u64, String, bool)> = {
            let inner = lock(&self.inner);
            inner
                .sessions
                .values()
                .filter(|session| session.side_of.as_deref() == Some(id))
                .map(|session| {
                    (
                        session.info().created_ms,
                        session.id.clone(),
                        session.busy.load(Ordering::SeqCst),
                    )
                })
                .collect()
        };
        earlier.sort();
        let mut extra = (earlier.len() + 1).saturating_sub(MAX_SIDE_QUESTIONS);
        for (_, side, busy) in earlier {
            if extra == 0 {
                break;
            }
            if !busy {
                self.drop_session(&side);
                extra -= 1;
            }
        }
        let (history, _) = source.history(None);
        let info = source.info();
        let session = self.make_session(
            workspace,
            &info.agent,
            info.available_models.clone(),
            source.copied_launch(),
            Some(source.id.clone()),
        )?;
        session.copy_history(history, title_from(&text), None);
        let action = lock(&session.actions);
        // A side session has no agent-side id yet, so a follow-up start replays
        // the copied conversation with the side-question note.
        let started = match session.launch.backend {
            AgentBackend::Acp => acp::start(Arc::clone(&session), text, env.to_vec(), true),
            AgentBackend::Cursor | AgentBackend::Codex | AgentBackend::Claude => {
                jsonl::start(Arc::clone(&session), text, env.to_vec(), true)
            }
        };
        drop(action);
        if let Err(error) = started {
            self.drop_session(&session.id);
            return Err(error);
        }
        Ok(session.info())
    }

    /// Events the stream has not pushed yet. The first look at a session
    /// replays its transcript so a subscriber cannot miss the turn that
    /// started it.
    pub(crate) fn poll_stream(
        &self,
        root: &Path,
        cursors: &mut BTreeMap<String, u64>,
    ) -> (Vec<AgentEvent>, bool) {
        let sessions: Vec<_> = {
            let inner = lock(&self.inner);
            inner
                .sessions
                .values()
                .filter(|session| session.root == root)
                .cloned()
                .collect()
        };
        let mut batch = Vec::new();
        let mut more = false;
        for session in sessions {
            if batch.len() >= STREAM_BATCH {
                more = true;
                break;
            }
            let state = lock(&session.state);
            let after = cursors.get(&session.id).copied().unwrap_or(0);
            for event in state.events.iter().filter(|event| event.seq > after) {
                if batch.len() >= STREAM_BATCH {
                    more = true;
                    break;
                }
                batch.push(event.clone());
                cursors.insert(session.id.clone(), event.seq);
            }
            if !cursors.contains_key(&session.id) {
                cursors.insert(session.id.clone(), state.info.seq);
            }
        }
        (batch, more)
    }

    fn make_session(
        &self,
        workspace: &Workspace,
        name: &str,
        models: Vec<String>,
        launch: Launch,
        side_of: Option<String>,
    ) -> Result<Arc<Session>> {
        let id = format!(
            "{:x}-{}",
            self.epoch,
            self.next.fetch_add(1, Ordering::Relaxed)
        );
        let dir = lock(&self.inner).dir.join(&id);
        let side = side_of.is_some();
        let session = Session::create(
            id,
            workspace.path().to_owned(),
            dir,
            name,
            models,
            launch,
            side_of,
            Arc::clone(&self.generation),
        )?;
        {
            let mut inner = lock(&self.inner);
            let in_workspace = inner
                .sessions
                .values()
                .filter(|existing| existing.root == workspace.path() && existing.side_of.is_none())
                .count();
            if inner.sessions.len() >= MAX_SESSIONS || (!side && in_workspace >= MAX_PER_WORKSPACE)
            {
                drop(inner);
                session.delete_files();
                bail!("agent session limit reached; close an existing session");
            }
            inner
                .sessions
                .insert(session.id.clone(), Arc::clone(&session));
        }
        self.bump();
        Ok(session)
    }

    /// Drops a session and every side question about it.
    fn drop_session(&self, id: &str) {
        let removed: Vec<_> = {
            let mut inner = lock(&self.inner);
            let sides: Vec<String> = inner
                .sessions
                .values()
                .filter(|session| session.side_of.as_deref() == Some(id))
                .map(|session| session.id.clone())
                .collect();
            std::iter::once(id.to_owned())
                .chain(sides)
                .filter_map(|id| inner.sessions.remove(&id))
                .collect()
        };
        if removed.is_empty() {
            return;
        }
        for session in removed {
            let _action = lock(&session.actions);
            session.stop_process();
            session.delete_files();
        }
        self.bump();
    }

    fn get(&self, workspace: &Workspace, id: &str) -> Result<Arc<Session>> {
        let inner = lock(&self.inner);
        let session = inner
            .sessions
            .get(id)
            .with_context(|| format!("unknown agent session {id}"))?;
        ensure!(
            session.root == workspace.path(),
            "unknown agent session {id}"
        );
        Ok(Arc::clone(session))
    }

    fn bump(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
        crate::events::pulse();
    }
}

impl Session {
    #[allow(clippy::too_many_arguments)]
    fn create(
        id: String,
        root: PathBuf,
        dir: PathBuf,
        name: &str,
        models: Vec<String>,
        launch: Launch,
        side_of: Option<String>,
        generation: Arc<AtomicU64>,
    ) -> Result<Arc<Self>> {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)
            .with_context(|| format!("create {}", dir.display()))?;
        let events_file = process::create_private_file(&dir.join("events.jsonl"))?;
        let now = now_ms();
        let cwd = launch
            .cwd
            .to_str()
            .context("working folder must be UTF-8")?
            .to_owned();
        let info = AgentSessionInfo {
            id: id.clone(),
            agent: name.to_owned(),
            command: launch.program.clone(),
            backend: launch.backend,
            model: launch.model.clone(),
            available_models: models,
            cwd,
            title: title_from(""),
            status: AgentStatus::Starting,
            created_ms: now,
            updated_ms: now,
            seq: 0,
            error: None,
            permission_request: None,
            forked_from: None,
            side_of: side_of.clone(),
            copied_seq: None,
        };
        let session = Arc::new(Self {
            id,
            root,
            side_of,
            dir,
            launch,
            actions: Mutex::new(()),
            state: Mutex::new(SessionState {
                info,
                events: Vec::new(),
                pending: Vec::new(),
                tools: BTreeMap::new(),
                remote_id: None,
                resume_id: None,
                limited: false,
                touches: BTreeMap::new(),
            }),
            live: Mutex::new(None),
            acp: Mutex::new(None),
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            cancel_done: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            generation,
            events_file: Mutex::new(events_file),
        });
        session.persist_meta();
        Ok(session)
    }

    fn load_dir(dir: &Path, generation: &Arc<AtomicU64>) -> Result<Vec<Arc<Self>>> {
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error).context("read agent session directory"),
        };
        let mut sessions = Vec::new();
        for entry in entries {
            let entry = entry.context("read agent session directory")?;
            let name = entry.file_name();
            let Some(id) = name.to_str() else {
                continue;
            };
            if !valid_id(id) || !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
                continue;
            }
            if let Some(session) = Session::load(&entry.path(), id, Arc::clone(generation)) {
                sessions.push(session);
            }
        }
        Ok(sessions)
    }

    fn load(dir: &Path, id: &str, generation: Arc<AtomicU64>) -> Option<Arc<Self>> {
        let meta: StoredMeta =
            serde_json::from_slice(&fs::read(dir.join("meta.json")).ok()?).ok()?;
        if meta.info.id != id {
            return None;
        }
        let root = PathBuf::from(&meta.root);
        let cwd = PathBuf::from(&meta.cwd);
        let mut events = Vec::new();
        if let Ok(file) = File::open(dir.join("events.jsonl")) {
            for line in BufReader::new(file).lines() {
                let Ok(line) = line else { continue };
                if let Ok(event) = serde_json::from_str::<AgentEvent>(&line) {
                    events.push(event);
                }
            }
        }
        let mut info = meta.info;
        if let Some(last) = events.last() {
            info.seq = info.seq.max(last.seq);
        }
        let events_file = process::create_private_file(&dir.join("events.jsonl")).ok()?;
        Some(Arc::new(Self {
            id: id.to_owned(),
            root,
            side_of: info.side_of.clone(),
            dir: dir.to_owned(),
            launch: Launch {
                program: meta.program,
                args: meta.args,
                cwd,
                model: info.model.clone(),
                backend: info.backend,
                trust_workspace: false,
            },
            actions: Mutex::new(()),
            state: Mutex::new(SessionState {
                info,
                events,
                pending: Vec::new(),
                tools: BTreeMap::new(),
                remote_id: meta.remote_id,
                resume_id: meta.resume_id,
                limited: false,
                touches: BTreeMap::new(),
            }),
            live: Mutex::new(None),
            acp: Mutex::new(None),
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            cancel_done: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            generation,
            events_file: Mutex::new(events_file),
        }))
    }

    fn recover_after_restart(&self) {
        let info = self.info();
        if let Some(request_id) = info.permission_request {
            self.append(AgentEventBody::PermissionResolved {
                request_id,
                option_id: None,
            });
        }
        if info.status != AgentStatus::Error || info.error.as_deref() == Some(OLD_RESTART_ERROR) {
            self.set_status(AgentStatus::Done);
        }
    }

    fn info(&self) -> AgentSessionInfo {
        lock(&self.state).info.clone()
    }

    fn status(&self) -> AgentStatus {
        lock(&self.state).info.status
    }

    fn snapshot(&self, after: u64) -> (AgentSessionInfo, Vec<AgentEvent>) {
        let state = lock(&self.state);
        let events = state
            .events
            .iter()
            .filter(|event| event.seq > after)
            .cloned()
            .collect();
        (state.info.clone(), events)
    }

    fn last_user_seq(&self) -> Option<u64> {
        lock(&self.state)
            .events
            .iter()
            .rev()
            .find(|event| matches!(event.body, AgentEventBody::UserMessage { .. }))
            .map(|event| event.seq)
    }

    /// The conversation a fork or side question copies: messages, thoughts,
    /// tool calls, plans and turn ends before `before`. Status, permission and
    /// error events belong to this session's process and are left out.
    /// Returns the bodies and the title the copy should use.
    fn history(&self, before: Option<u64>) -> (Vec<AgentEventBody>, String) {
        let state = lock(&self.state);
        let mut bodies: Vec<AgentEventBody> = state
            .events
            .iter()
            .filter(|event| before.is_none_or(|before| event.seq < before))
            .filter(|event| {
                matches!(
                    event.body,
                    AgentEventBody::UserMessage { .. }
                        | AgentEventBody::AssistantText { .. }
                        | AgentEventBody::Thought { .. }
                        | AgentEventBody::ToolCall { .. }
                        | AgentEventBody::Plan { .. }
                        | AgentEventBody::Done { .. }
                )
            })
            .map(|event| event.body.clone())
            .collect();
        if bodies.len() > MAX_COPIED_EVENTS {
            bodies.drain(..bodies.len() - MAX_COPIED_EVENTS);
        }
        let title = if bodies
            .iter()
            .any(|body| matches!(body, AgentEventBody::UserMessage { .. }))
        {
            state.info.title.clone()
        } else {
            title_from("")
        };
        (bodies, title)
    }

    /// The launch for a fork or side question of this session. The workspace
    /// trust is checked again when the copy starts its process.
    fn copied_launch(&self) -> Launch {
        Launch {
            trust_workspace: crate::trust::is_trusted(&self.root),
            ..self.launch.clone()
        }
    }

    /// Writes copied events into a new session and records where they came from.
    fn copy_history(
        &self,
        history: Vec<AgentEventBody>,
        title: String,
        forked_from: Option<String>,
    ) {
        let mut written = Vec::with_capacity(history.len());
        {
            let mut state = lock(&self.state);
            for body in history {
                state.info.seq += 1;
                let event = AgentEvent {
                    seq: state.info.seq,
                    session_id: state.info.id.clone(),
                    body,
                };
                state.events.push(event.clone());
                written.push(event);
            }
            state.info.title = title;
            state.info.forked_from = forked_from;
            state.info.copied_seq = (state.info.seq > 0).then_some(state.info.seq);
            state.info.updated_ms = now_ms();
        }
        for event in &written {
            self.write_event(event);
        }
        self.persist_meta();
    }

    fn resume_id(&self) -> Option<String> {
        let state = lock(&self.state);
        state.resume_id.clone().or_else(|| state.remote_id.clone())
    }

    fn prompt_with_replay(&self, prompt: &str) -> String {
        let state = lock(&self.state);
        let mut sections: Vec<(&str, Vec<std::borrow::Cow<'_, str>>)> = Vec::new();
        let mut remaining = MAX_REPLAY;
        let mut tools_seen = HashSet::new();
        for event in state.events.iter().rev() {
            let (role, text): (&str, std::borrow::Cow<'_, str>) = match &event.body {
                AgentEventBody::UserMessage { text } => ("User", text.as_str().into()),
                AgentEventBody::AssistantText { text } => ("Assistant", text.as_str().into()),
                // Each tool call is a full snapshot. The newest one names the outcome.
                AgentEventBody::ToolCall {
                    id, title, status, ..
                } if tools_seen.insert(id.as_str()) => (
                    "Tool",
                    format!("{} ({})", clip(title, 200), tool_status_word(*status)).into(),
                ),
                _ => continue,
            };
            let start = text.ceil_char_boundary(text.len().saturating_sub(remaining));
            let text: std::borrow::Cow<'_, str> = match text {
                std::borrow::Cow::Borrowed(text) => text[start..].into(),
                std::borrow::Cow::Owned(text) => text[start..].to_owned().into(),
            };
            let used = role.len() + text.len() + 4;
            if let Some((last_role, chunks)) = sections.last_mut()
                && *last_role == role
                && role == "Assistant"
            {
                chunks.push(text);
            } else {
                sections.push((role, vec![text]));
            }
            remaining = remaining.saturating_sub(used);
            if remaining == 0 {
                break;
            }
        }
        let side = self.side_of.is_some();
        if sections.is_empty() {
            return if side {
                format!("{SIDE_NOTE}\n\nSide question:\n{prompt}")
            } else {
                prompt.to_owned()
            };
        }
        let mut replay = String::new();
        if side {
            replay.push_str(SIDE_NOTE);
            replay.push_str("\n\n");
        }
        replay.push_str("Earlier conversation (context only):\n");
        for (role, chunks) in sections.into_iter().rev() {
            replay.push_str(role);
            replay.push_str(": ");
            for chunk in chunks.into_iter().rev() {
                replay.push_str(&chunk);
            }
            replay.push('\n');
        }
        replay.push_str("\nCurrent user message:\n");
        replay.push_str(prompt);
        replay
    }

    fn remote_id(&self) -> Option<String> {
        lock(&self.state).remote_id.clone()
    }

    fn set_remote_id(&self, id: &str) {
        {
            let mut state = lock(&self.state);
            state.remote_id = Some(id.to_owned());
            state.resume_id = Some(id.to_owned());
        }
        self.persist_meta();
    }

    fn set_resume_id(&self, id: &str) {
        {
            let mut state = lock(&self.state);
            if state.resume_id.as_deref() == Some(id) {
                return;
            }
            state.resume_id = Some(id.to_owned());
        }
        self.persist_meta();
    }

    fn set_model_if_empty(&self, model: &str) {
        let mut state = lock(&self.state);
        if state.info.model.is_none() {
            state.info.model = Some(clip(model, 256));
            state.info.updated_ms = now_ms();
        }
    }

    fn set_available_models(&self, models: Vec<String>) {
        let mut state = lock(&self.state);
        if !models.is_empty() {
            state.info.available_models = models;
        }
    }

    fn process(&self) -> Option<Arc<process::Process>> {
        lock(&self.live).clone()
    }

    fn set_process(&self, process: Arc<process::Process>) {
        let previous = lock(&self.live).replace(process);
        if let Some(previous) = previous {
            previous.stop();
        }
    }

    fn acp_state(&self) -> Option<Arc<acp::AcpState>> {
        lock(&self.acp).clone()
    }

    fn set_acp(&self, acp: Arc<acp::AcpState>) {
        *lock(&self.acp) = Some(acp);
    }

    fn clear_io(&self) {
        lock(&self.live).take();
        lock(&self.acp).take();
    }

    fn stop_process(&self) {
        if let Some(process) = self.process() {
            process.stop();
        }
        self.clear_io();
    }

    fn prepare_turn(&self, status: AgentStatus) {
        self.cancel.store(false, Ordering::SeqCst);
        self.cancel_done.store(false, Ordering::SeqCst);
        self.failed.store(false, Ordering::SeqCst);
        self.busy.store(true, Ordering::SeqCst);
        lock(&self.state).tools.clear();
        self.set_status(status);
    }

    fn finish_turn(&self, stop_reason: Option<String>) {
        self.clear_pending_permissions();
        self.busy.store(false, Ordering::SeqCst);
        if self.cancel.load(Ordering::SeqCst) || stop_reason.as_deref() == Some("cancelled") {
            self.finish_cancel();
            return;
        }
        self.append(AgentEventBody::Done { stop_reason });
        self.set_status(AgentStatus::Idle);
    }

    fn finish_cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        self.busy.store(false, Ordering::SeqCst);
        // The reader can claim this during `stop` and still be appending the
        // done event. Every caller still publishes Canceled so AgentCancel
        // does not return the old Running status.
        if !self.cancel_done.swap(true, Ordering::SeqCst) {
            self.append(AgentEventBody::Done {
                stop_reason: Some("cancelled".into()),
            });
        }
        self.set_status(AgentStatus::Canceled);
    }

    fn fail(&self, message: impl Into<String>) {
        if self.failed.swap(true, Ordering::SeqCst) {
            return;
        }
        self.busy.store(false, Ordering::SeqCst);
        self.clear_pending_permissions();
        let message = clip(&message.into(), MAX_TEXT);
        self.append(AgentEventBody::Error { message });
        self.set_status(AgentStatus::Error);
        self.stop_process();
    }

    /// `process` is the child this reader was following. A follow-up may already
    /// have replaced it; that newer process must be left running.
    fn note_exit(&self, process: &Arc<process::Process>, stderr: &str) {
        if !self.holds(process) {
            return;
        }
        if self.cancel.load(Ordering::SeqCst) {
            self.finish_cancel();
            self.clear_io_if(process);
            return;
        }
        if self.failed.load(Ordering::SeqCst) {
            self.clear_io_if(process);
            return;
        }
        let status = self.status();
        if self.busy.load(Ordering::SeqCst)
            || matches!(
                status,
                AgentStatus::Starting
                    | AgentStatus::Resuming
                    | AgentStatus::Running
                    | AgentStatus::WaitingApproval
            )
        {
            if !self.holds(process) {
                return;
            }
            let message = if stderr.is_empty() {
                "agent process exited".to_owned()
            } else {
                format!("agent process exited: {stderr}")
            };
            self.fail(message);
            return;
        }
        if self.holds(process)
            && self.launch.backend == AgentBackend::Acp
            && status == AgentStatus::Idle
        {
            self.set_status(AgentStatus::Done);
        }
        self.clear_io_if(process);
    }

    fn holds(&self, process: &Arc<process::Process>) -> bool {
        lock(&self.live)
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, process))
    }

    fn clear_io_if(&self, process: &Arc<process::Process>) {
        let mut live = lock(&self.live);
        if live
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, process))
        {
            live.take();
            lock(&self.acp).take();
        }
    }

    fn append(&self, body: AgentEventBody) {
        let roster = matches!(
            body,
            AgentEventBody::Status { .. }
                | AgentEventBody::Error { .. }
                | AgentEventBody::Done { .. }
                | AgentEventBody::PermissionRequest { .. }
                | AgentEventBody::PermissionResolved { .. }
                | AgentEventBody::UserMessage { .. }
        );
        let event = {
            let mut state = lock(&self.state);
            if let AgentEventBody::Error { message } = &body
                && repeated_error(&state.events, message)
            {
                return;
            }
            if state.limited && !roster {
                return;
            }
            if state.events.len() >= MAX_EVENTS && !roster {
                state.limited = true;
                state.info.seq += 1;
                state.info.updated_ms = now_ms();
                let event = AgentEvent {
                    seq: state.info.seq,
                    session_id: state.info.id.clone(),
                    body: AgentEventBody::Error {
                        message: "agent transcript limit reached".into(),
                    },
                };
                state.events.push(event.clone());
                drop(state);
                self.write_event(&event);
                self.persist_meta();
                self.generation.fetch_add(1, Ordering::Relaxed);
                crate::events::pulse();
                return;
            }
            state.info.seq += 1;
            state.info.updated_ms = now_ms();
            if let Some((edited, paths)) = touched_paths(&body) {
                let at_ms = state.info.updated_ms;
                record_touches(&mut state.touches, edited, paths, at_ms);
            }
            match &body {
                AgentEventBody::UserMessage { text }
                    if state.info.title.is_empty()
                        || state.info.title == "New session"
                        || first_own_message_of_fork(&state) =>
                {
                    state.info.title = title_from(text);
                }
                AgentEventBody::PermissionRequest { request_id, .. } => {
                    if state.info.permission_request.is_none() {
                        state.info.permission_request = Some(request_id.clone());
                    }
                }
                AgentEventBody::PermissionResolved { request_id, .. } => {
                    if state.info.permission_request.as_ref() == Some(request_id) {
                        state.info.permission_request = state
                            .pending
                            .first()
                            .map(|pending| pending.request_id.clone());
                    }
                }
                AgentEventBody::Error { message } => {
                    state.info.error = Some(message.clone());
                }
                AgentEventBody::Status { status } => {
                    state.info.status = *status;
                    if *status != AgentStatus::Error {
                        state.info.error = None;
                    }
                    if !matches!(status, AgentStatus::WaitingApproval) {
                        state.info.permission_request = None;
                    }
                }
                _ => {}
            }
            let event = AgentEvent {
                seq: state.info.seq,
                session_id: state.info.id.clone(),
                body,
            };
            state.events.push(event.clone());
            event
        };
        self.write_event(&event);
        self.persist_meta();
        if roster {
            self.generation.fetch_add(1, Ordering::Relaxed);
        }
        crate::events::pulse();
        if let Some((edited, paths)) = touched_paths(&event.body) {
            crate::bus::publish(
                &self.root,
                "agent.touched",
                serde_json::json!({
                    "block": format!("agent:{}", event.session_id),
                    "session": event.session_id,
                    "edited": edited,
                    "paths": paths,
                }),
            );
        }
        if let AgentEventBody::Status { status } = &event.body {
            let info = self.info();
            crate::bus::publish(
                &self.root,
                "agent.status",
                serde_json::json!({
                    "block": format!("agent:{}", info.id),
                    "session": info.id,
                    "agent": info.agent,
                    "title": info.title,
                    "status": status,
                }),
            );
            crate::extensions::emit(
                &self.root,
                "agent_status",
                serde_json::json!({
                    "block": format!("agent:{}", info.id),
                    "session": info.id,
                    "agent": info.agent,
                    "title": info.title,
                    "status": status,
                }),
            );
        }
        if matches!(
            event.body,
            AgentEventBody::Status {
                status: AgentStatus::Idle
                    | AgentStatus::Done
                    | AgentStatus::Error
                    | AgentStatus::Canceled
            }
        ) {
            let _ = lock(&self.events_file).sync_all();
        }
    }

    fn set_status(&self, status: AgentStatus) {
        if self.status() == status {
            return;
        }
        self.append(AgentEventBody::Status { status });
    }

    fn emit_tool(&self, mut patch: ToolPatch, acp_update: Option<&Value>) {
        let body = {
            let mut state = lock(&self.state);
            let tool = state
                .tools
                .entry(patch.id.clone())
                .or_insert_with(|| ToolSnap::new(&patch.id));
            if let Some(update) = acp_update {
                tool.acp_title
                    .apply(&mut patch, update, tool.kind, &self.root, &self.launch.cwd);
            }
            tool.merge(patch);
            tool.event()
        };
        self.append(body);
    }

    fn begin_permission(&self, pending: PendingPermission) {
        // A request can already be in the agent's output when Stop is pressed.
        if self.cancel.load(Ordering::SeqCst) {
            let _ = self.answer_permission(&pending, None);
            return;
        }
        let body = AgentEventBody::PermissionRequest {
            request_id: pending.request_id.clone(),
            tool_call_id: pending.tool_call_id.clone(),
            title: pending.title.clone(),
            options: pending.options.clone(),
        };
        {
            let mut state = lock(&self.state);
            state.pending.push(pending);
        }
        self.append(body);
        self.set_status(AgentStatus::WaitingApproval);
    }

    fn answer_permission(
        &self,
        pending: &PendingPermission,
        option_id: Option<String>,
    ) -> Result<()> {
        match pending.reply {
            PermissionReply::Claude => jsonl::answer_claude(self, pending, option_id),
            _ => acp::answer(self, pending, option_id),
        }
    }

    fn clear_pending_permissions(&self) {
        while let Some(pending) = self.take_any_permission() {
            self.append(AgentEventBody::PermissionResolved {
                request_id: pending.request_id,
                option_id: None,
            });
        }
    }

    fn take_permission(
        &self,
        request_id: &str,
        option_id: Option<&str>,
    ) -> Result<PendingPermission> {
        let mut state = lock(&self.state);
        let index = state
            .pending
            .iter()
            .position(|pending| pending.request_id == request_id)
            .with_context(|| format!("no pending permission request {request_id}"))?;
        if let Some(option) = option_id {
            ensure!(
                state.pending[index]
                    .options
                    .iter()
                    .any(|candidate| candidate.id == option),
                "unknown permission option {option}"
            );
        }
        let pending = state.pending.remove(index);
        if state.info.permission_request.as_deref() == Some(request_id) {
            state.info.permission_request =
                state.pending.first().map(|item| item.request_id.clone());
        }
        Ok(pending)
    }

    fn take_any_permission(&self) -> Option<PendingPermission> {
        let mut state = lock(&self.state);
        if state.pending.is_empty() {
            None
        } else {
            Some(state.pending.remove(0))
        }
    }

    fn record_user(&self, text: &str) {
        self.append(AgentEventBody::UserMessage {
            text: clip(text, MAX_TEXT),
        });
    }

    fn write_event(&self, event: &AgentEvent) {
        if let Ok(line) = serde_json::to_string(event) {
            let mut file = lock(&self.events_file);
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    }

    fn persist_meta(&self) {
        let state = lock(&self.state);
        let root = self.root.to_str().unwrap_or("").to_owned();
        let cwd = state.info.cwd.clone();
        let meta = Meta {
            root: &root,
            info: &state.info,
            program: &self.launch.program,
            args: &self.launch.args,
            cwd: &cwd,
            remote_id: state.remote_id.as_deref(),
            resume_id: state.resume_id.as_deref(),
        };
        if let Ok(text) = serde_json::to_string(&meta) {
            let path = self.dir.join("meta.json");
            let temporary = self.dir.join("meta.json.tmp");
            if fs::write(&temporary, text).is_ok() {
                let _ = fs::rename(&temporary, path);
            }
        }
    }

    fn delete_files(&self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub(crate) fn resolve_backend(
    agent: &AgentConfig,
    override_backend: Option<AgentBackend>,
) -> AgentBackend {
    if let Some(backend) = override_backend.or(agent.backend) {
        return backend;
    }
    if agent.args.iter().any(|arg| arg == "--agent-mock") {
        if agent.args.iter().any(|arg| arg == "cursor") {
            return AgentBackend::Cursor;
        }
        if agent.args.iter().any(|arg| arg == "codex") {
            return AgentBackend::Codex;
        }
        if agent.args.iter().any(|arg| arg == "claude") {
            return AgentBackend::Claude;
        }
        return AgentBackend::Acp;
    }
    match file_name(&agent.command).as_str() {
        "codex" => AgentBackend::Codex,
        "claude" => AgentBackend::Claude,
        _ => AgentBackend::Acp,
    }
}

pub(crate) fn resolve_cwd(workspace: &Workspace, cwd: Option<&str>) -> Result<PathBuf> {
    let root = workspace.path();
    let candidate = match cwd.map(str::trim).filter(|path| !path.is_empty()) {
        None => root.to_owned(),
        Some(path) => {
            let path = Path::new(path);
            if path.is_absolute() {
                path.to_owned()
            } else {
                root.join(path)
            }
        }
    };
    let resolved = fs::canonicalize(&candidate)
        .with_context(|| format!("open working folder {}", candidate.display()))?;
    ensure!(
        resolved == root || resolved.starts_with(root),
        "working folder must stay inside the workspace"
    );
    ensure!(resolved.is_dir(), "working folder must be a directory");
    Ok(resolved)
}

pub(crate) fn clip(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_owned();
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut clipped = text[..end].to_owned();
    clipped.push('…');
    clipped
}

pub(crate) fn file_name(program: &str) -> String {
    Path::new(program)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(program)
        .to_owned()
}

fn checked_prompt(prompt: &str) -> Result<String> {
    let prompt = prompt.trim();
    ensure!(!prompt.is_empty(), "prompt is empty");
    ensure!(!prompt.contains('\0'), "prompt must not contain NUL");
    ensure!(prompt.len() <= MAX_PROMPT, "prompt exceeds 256 KiB");
    Ok(prompt.to_owned())
}

/// The latest error is already this message, ignoring status events that
/// sit between copies of it.
fn repeated_error(events: &[AgentEvent], message: &str) -> bool {
    for event in events.iter().rev() {
        match &event.body {
            AgentEventBody::Error { message: previous } => return previous == message,
            AgentEventBody::Status { .. } => continue,
            _ => return false,
        }
    }
    false
}

/// A fork keeps its parent's title until its own first message, which then
/// names it, so forks of one session can be told apart.
fn first_own_message_of_fork(state: &SessionState) -> bool {
    let (Some(_), Some(copied)) = (&state.info.forked_from, state.info.copied_seq) else {
        return false;
    };
    !state
        .events
        .iter()
        .any(|event| event.seq > copied && matches!(event.body, AgentEventBody::UserMessage { .. }))
}

fn tool_status_word(status: AgentToolStatus) -> &'static str {
    match status {
        AgentToolStatus::Pending => "pending",
        AgentToolStatus::InProgress => "running",
        AgentToolStatus::Completed => "done",
        AgentToolStatus::Failed => "failed",
    }
}

fn title_from(prompt: &str) -> String {
    let line = prompt.lines().next().unwrap_or("").trim();
    if line.is_empty() {
        "New session".to_owned()
    } else {
        clip(line, 80)
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn valid_id(id: &str) -> bool {
    let Some((epoch, serial)) = id.rsplit_once('-') else {
        return false;
    };
    !epoch.is_empty()
        && epoch.chars().all(|ch| ch.is_ascii_hexdigit())
        && !serial.is_empty()
        && serial.chars().all(|ch| ch.is_ascii_digit())
}

pub(crate) fn kind_from_name(name: &str) -> AgentToolKind {
    let name = name.to_ascii_lowercase();
    if name.contains("shell")
        || name.contains("bash")
        || name.contains("exec")
        || name.contains("terminal")
        || name.contains("command")
    {
        AgentToolKind::Execute
    } else if name.contains("delete") || name.contains("remove") {
        AgentToolKind::Delete
    } else if name.contains("edit")
        || name.contains("write")
        || name.contains("patch")
        || name.contains("replace")
    {
        AgentToolKind::Edit
    } else if name.contains("read") || name.contains("view") || name.contains("cat") {
        AgentToolKind::Read
    } else if name.contains("grep")
        || name.contains("glob")
        || name.contains("search")
        || name.contains("find")
        || name.contains("list")
        || name == "ls"
    {
        AgentToolKind::Search
    } else if name.contains("todo") || name.contains("plan") || name.contains("think") {
        AgentToolKind::Think
    } else if name.contains("fetch") || name.contains("web") || name.contains("http") {
        AgentToolKind::Fetch
    } else if name.contains("move") || name.contains("rename") {
        AgentToolKind::Move
    } else {
        AgentToolKind::Other
    }
}

pub(crate) fn parse_tool_kind(kind: &str) -> AgentToolKind {
    match kind {
        "read" => AgentToolKind::Read,
        "edit" => AgentToolKind::Edit,
        "delete" => AgentToolKind::Delete,
        "move" => AgentToolKind::Move,
        "search" => AgentToolKind::Search,
        "execute" => AgentToolKind::Execute,
        "think" => AgentToolKind::Think,
        "fetch" => AgentToolKind::Fetch,
        _ => AgentToolKind::Other,
    }
}

pub(crate) fn option_allows(option_id: Option<&str>, options: &[AgentPermissionOption]) -> bool {
    let Some(id) = option_id else {
        return false;
    };
    options
        .iter()
        .find(|option| option.id == id)
        .is_some_and(|option| option.kind.starts_with("allow"))
}

pub(crate) fn parse_tool_status(status: &str) -> AgentToolStatus {
    match status {
        "pending" => AgentToolStatus::Pending,
        "in_progress" => AgentToolStatus::InProgress,
        "completed" => AgentToolStatus::Completed,
        "failed" => AgentToolStatus::Failed,
        _ => AgentToolStatus::InProgress,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_side_question_replays_tool_calls_and_its_note() {
        let temp = tempfile::tempdir().unwrap();
        let agent = AgentConfig {
            name: "Mock ACP".into(),
            command: "outpostd".into(),
            args: Vec::new(),
            backend: Some(AgentBackend::Acp),
            models: Vec::new(),
        };
        let session = Session::create(
            "side".into(),
            temp.path().to_owned(),
            temp.path().join("side"),
            &agent.name,
            Vec::new(),
            launch_of(&agent, None),
            Some("main".into()),
            Arc::new(AtomicU64::new(0)),
        )
        .unwrap();
        assert_eq!(
            session.prompt_with_replay("What changed?"),
            format!("{SIDE_NOTE}\n\nSide question:\nWhat changed?")
        );
        let tool = |status| AgentEventBody::ToolCall {
            id: "edit-1".into(),
            title: "Edit README.md".into(),
            kind: AgentToolKind::Edit,
            status,
            command: None,
            diff: None,
            locations: vec!["README.md".into()],
            output: None,
            raw_input: None,
        };
        session.copy_history(
            vec![
                AgentEventBody::UserMessage {
                    text: "Tidy the docs".into(),
                },
                tool(AgentToolStatus::InProgress),
                tool(AgentToolStatus::Completed),
                AgentEventBody::AssistantText {
                    text: "Done.".into(),
                },
            ],
            "Tidy the docs".into(),
            None,
        );
        let info = session.info();
        assert_eq!(info.side_of.as_deref(), Some("main"));
        assert_eq!(info.copied_seq, Some(4));
        assert_eq!(
            session.prompt_with_replay("What changed?"),
            format!(
                "{SIDE_NOTE}\n\nEarlier conversation (context only):\nUser: Tidy the docs\n\
                 Tool: Edit README.md (done)\nAssistant: Done.\n\nCurrent user message:\nWhat changed?"
            )
        );
    }

    #[test]
    fn prompts_list_the_workspace_permission_requests_until_one_answer_wins() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        let agent = AgentConfig {
            name: "Mock ACP".into(),
            command: "outpostd".into(),
            args: Vec::new(),
            backend: Some(AgentBackend::Acp),
            models: Vec::new(),
        };
        let session = Session::create(
            "session".into(),
            workspace.path().to_owned(),
            temp.path().join("session"),
            &agent.name,
            Vec::new(),
            launch_of(&agent, None),
            None,
            Arc::new(AtomicU64::new(0)),
        )
        .unwrap();
        session.prepare_turn(AgentStatus::Running);
        session.begin_permission(PendingPermission {
            request_id: "7".into(),
            title: "Run cargo test".into(),
            options: vec![AgentPermissionOption {
                id: "allow-once".into(),
                name: "Allow once".into(),
                kind: "allow_once".into(),
            }],
            tool_call_id: None,
            acp_id: None,
            reply: PermissionReply::Acp,
            question_id: None,
            claude_input: None,
        });
        let agents = Agents {
            inner: Mutex::new(Inner {
                dir: temp.path().to_owned(),
                sessions: BTreeMap::from([(session.id.clone(), Arc::clone(&session))]),
            }),
            generation: Arc::new(AtomicU64::new(1)),
            epoch: 0,
            next: AtomicU64::new(1),
        };
        let prompts = agents.prompts(&workspace);
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].session, "session");
        assert_eq!(prompts[0].request_id, "7");
        assert_eq!(prompts[0].title, "Run cargo test");
        assert_eq!(prompts[0].options[0].id, "allow-once");

        // The first answer takes the request; a second window's answer fails.
        assert!(session.take_permission("7", Some("allow-once")).is_ok());
        assert!(session.take_permission("7", Some("allow-once")).is_err());
        assert!(agents.prompts(&workspace).is_empty());

        let other = temp.path().join("other");
        std::fs::create_dir(&other).unwrap();
        assert!(
            agents
                .prompts(&Workspace::open(other.to_str().unwrap()).unwrap())
                .is_empty()
        );
    }

    #[test]
    fn a_turn_ended_by_the_agent_retires_pending_approval() {
        let temp = tempfile::tempdir().unwrap();
        let agent = AgentConfig {
            name: "Mock ACP".into(),
            command: "outpostd".into(),
            args: Vec::new(),
            backend: Some(AgentBackend::Acp),
            models: Vec::new(),
        };
        let session = Session::create(
            "session".into(),
            temp.path().to_owned(),
            temp.path().join("session"),
            &agent.name,
            Vec::new(),
            launch_of(&agent, None),
            None,
            Arc::new(AtomicU64::new(0)),
        )
        .unwrap();
        session.prepare_turn(AgentStatus::Running);
        session.begin_permission(PendingPermission {
            request_id: "50000".into(),
            title: "Run echo".into(),
            options: vec![AgentPermissionOption {
                id: "allow-once".into(),
                name: "Allow once".into(),
                kind: "allow_once".into(),
            }],
            tool_call_id: None,
            acp_id: Some(serde_json::json!(50000)),
            reply: PermissionReply::Acp,
            question_id: None,
            claude_input: None,
        });
        assert_eq!(session.status(), AgentStatus::WaitingApproval);

        session.finish_turn(Some("cancelled".into()));

        assert!(
            session
                .take_permission("50000", Some("allow-once"))
                .is_err()
        );
        let (info, events) = session.snapshot(0);
        assert_eq!(info.status, AgentStatus::Canceled);
        assert!(info.permission_request.is_none());
        assert!(events.iter().any(|event| matches!(
            &event.body,
            AgentEventBody::PermissionResolved { request_id, option_id: None }
                if request_id == "50000"
        )));
    }

    fn launch_of(agent: &crate::shell::AgentConfig, model: Option<&str>) -> Launch {
        Launch {
            program: agent.command.clone(),
            args: agent.args.clone(),
            cwd: "/work".into(),
            model: model.map(str::to_owned),
            backend: resolve_backend(agent, None),
            trust_workspace: false,
        }
    }

    #[test]
    fn builtin_agents_use_their_cli_protocol_and_user_config_wins() {
        let config = crate::shell::ConfigState::parse("{}").unwrap();
        let agent = |command: &str| {
            config
                .agents
                .iter()
                .find(|agent| agent.command == command)
                .unwrap_or_else(|| panic!("missing builtin {command}"))
        };

        let codex = agent("codex");
        assert_eq!(resolve_backend(codex, None), AgentBackend::Codex);
        let codex_args = jsonl::command_args(
            AgentBackend::Codex,
            &codex.args,
            "/work",
            Some("gpt-5.1"),
            None,
            "hi",
        );
        assert_eq!(codex_args.first().map(String::as_str), Some("exec"));
        assert!(codex_args.iter().any(|arg| arg == "--json"));
        assert!(
            codex_args
                .windows(2)
                .any(|pair| pair[0] == "-m" && pair[1] == "gpt-5.1")
        );

        let claude = agent("claude");
        assert_eq!(resolve_backend(claude, None), AgentBackend::Claude);
        let claude_args = jsonl::command_args(
            AgentBackend::Claude,
            &claude.args,
            "/work",
            Some("opus"),
            None,
            "hi",
        );
        assert!(
            claude_args
                .windows(2)
                .any(|pair| { pair[0] == "--output-format" && pair[1] == "stream-json" })
        );
        assert!(
            claude_args
                .windows(2)
                .any(|pair| pair[0] == "--model" && pair[1] == "opus")
        );

        for command in ["agent", "cursor-agent"] {
            let cursor = agent(command);
            assert_eq!(resolve_backend(cursor, None), AgentBackend::Acp);
            assert_eq!(
                acp::command_args(&launch_of(cursor, Some("composer"))),
                vec!["--model".to_owned(), "composer".into(), "acp".into()]
            );
            let mut trusted = launch_of(cursor, Some("composer"));
            trusted.trust_workspace = true;
            assert_eq!(
                acp::command_args(&trusted),
                vec![
                    "--model".to_owned(),
                    "composer".into(),
                    "--trust".into(),
                    "acp".into()
                ]
            );
        }

        let gemini = agent("gemini");
        assert_eq!(resolve_backend(gemini, None), AgentBackend::Acp);
        let gemini_args = acp::command_args(&launch_of(gemini, Some("gemini-2.5")));
        assert!(
            gemini_args
                .iter()
                .any(|arg| arg == "--acp" || arg == "--experimental-acp"),
            "{gemini_args:?}"
        );
        assert!(
            gemini_args
                .windows(2)
                .any(|pair| pair[0] == "-m" && pair[1] == "gemini-2.5")
        );
        assert!(
            !gemini_args
                .iter()
                .any(|arg| arg == "--skip-trust" || arg == "--yolo")
        );

        let bridge = agent("claude-code-acp");
        assert_eq!(resolve_backend(bridge, None), AgentBackend::Acp);
        assert!(acp::command_args(&launch_of(bridge, None)).is_empty());

        let custom = crate::shell::ConfigState::parse(
            r#"{"agents":[{"name":"Mine","command":"codex","backend":"acp","args":["--custom"]}]}"#,
        )
        .unwrap();
        assert_eq!(custom.agents.len(), 1);
        assert_eq!(custom.agents[0].name, "Mine");
        assert_eq!(resolve_backend(&custom.agents[0], None), AgentBackend::Acp);
        assert_eq!(custom.agents[0].args, ["--custom".to_owned()]);
    }

    fn tool(
        kind: AgentToolKind,
        status: AgentToolStatus,
        locations: &[&str],
        diff: Option<&str>,
    ) -> AgentEventBody {
        AgentEventBody::ToolCall {
            id: "t".into(),
            title: "tool".into(),
            kind,
            status,
            command: None,
            diff: diff.map(str::to_owned),
            locations: locations.iter().map(|path| (*path).to_owned()).collect(),
            output: None,
            raw_input: None,
        }
    }

    #[test]
    fn tool_calls_that_read_or_edit_files_record_touches() {
        assert_eq!(
            touched_paths(&tool(
                AgentToolKind::Read,
                AgentToolStatus::Completed,
                &["/w/a.rs"],
                None
            )),
            Some((false, vec!["/w/a.rs".to_owned()]))
        );
        assert_eq!(
            touched_paths(&tool(
                AgentToolKind::Edit,
                AgentToolStatus::InProgress,
                &[],
                Some("--- a/src/b.rs\n+++ b/src/b.rs\n@@ -1 +1 @@\n-x\n+y\n")
            )),
            Some((true, vec!["src/b.rs".to_owned()]))
        );
        assert_eq!(
            touched_paths(&tool(
                AgentToolKind::Execute,
                AgentToolStatus::Completed,
                &["/w"],
                None
            )),
            None
        );
        assert_eq!(
            touched_paths(&tool(
                AgentToolKind::Read,
                AgentToolStatus::Failed,
                &["/w/a.rs"],
                None
            )),
            None
        );

        let mut touches = BTreeMap::new();
        record_touches(&mut touches, true, vec!["a".into()], 10);
        record_touches(&mut touches, false, vec!["a".into(), "b".into()], 20);
        assert_eq!(
            touches["a"],
            Touch {
                edited: true,
                at_ms: 20
            }
        );
        assert_eq!(
            touches["b"],
            Touch {
                edited: false,
                at_ms: 20
            }
        );
    }

    #[test]
    fn touches_are_workspace_relative() {
        let root = Path::new("/w");
        assert_eq!(
            relative_to_root("/w/src/a.rs", Path::new("/w/sub"), root).as_deref(),
            Some("src/a.rs")
        );
        assert_eq!(
            relative_to_root("a.rs", Path::new("/w/sub"), root).as_deref(),
            Some("sub/a.rs")
        );
        assert_eq!(
            relative_to_root("../x/a.rs", Path::new("/w/sub"), root).as_deref(),
            Some("x/a.rs")
        );
        assert_eq!(relative_to_root("/etc/passwd", Path::new("/w"), root), None);
        assert_eq!(
            relative_to_root("../../etc", Path::new("/w/sub"), root),
            None
        );
        assert_eq!(relative_to_root("/w", Path::new("/w"), root), None);
    }
}
