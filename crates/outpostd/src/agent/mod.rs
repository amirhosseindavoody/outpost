//! Structured agent sessions.
//!
//! The daemon owns each agent process. Adapters translate ACP or a CLI's JSON
//! stream into [`AgentEvent`]s. The transcript is kept in memory and under the
//! outpost state directory, and a later attach replays it. Closing the view
//! does not stop the process; [`Agents::close`] does.

mod acp;
mod catalog;
mod jsonl;
mod message;
mod mock;
mod options;
mod process;
mod questions;
mod requests;
mod review;
mod session;
mod tools;

use crate::shell::{AgentConfig, Config};
use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    AgentAnswer, AgentBackend, AgentEvent, AgentMessage, AgentPermissionOption, AgentSessionInfo,
    AgentStatus, AgentWorkspaceSessions,
};
use process::lock;
pub(crate) use requests::Handled;
use serde_json::Value;
use session::{Answer, MAX_QUEUE, Session, title_from};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
pub(crate) use tools::TOUCH_WINDOW_MS;
use tools::{ToolPatch, relative_to_root};

pub(crate) const MAX_TEXT: usize = 64 * 1024;
const MAX_SESSIONS: usize = 32;
const MAX_PER_WORKSPACE: usize = 8;
/// Side questions kept per session. A new one past this closes the oldest
/// side question that is not answering.
const MAX_SIDE_QUESTIONS: usize = 8;
const STREAM_BATCH: usize = 32;
/// Connected sessions without a message that a workspace may have at once.
const MAX_DRAFTS: usize = 3;
const DRAFT_IDLE_MS: u64 = 15 * 60 * 1000;
/// An agent that remembers its conversation is stopped after this long with
/// nothing to do. The next message starts it again.
const AGENT_IDLE_MS: u64 = 45 * 60 * 1000;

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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum PermissionReply {
    #[default]
    Acp,
    CursorPlan,
    CursorQuestion,
    Claude,
}

#[derive(Default)]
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
    /// Set when the agent asks for answers and not for a permission.
    pub question: Option<questions::Question>,
    /// The agent's own id for a question that opens a page.
    pub elicitation: Option<Value>,
}

pub(crate) struct Agents {
    inner: Arc<Mutex<Inner>>,
    /// The thread that stops idle agents runs.
    sweeping: AtomicBool,
    generation: Arc<AtomicU64>,
    epoch: u128,
    next: AtomicU64,
}

struct Inner {
    dir: PathBuf,
    sessions: BTreeMap<String, Arc<Session>>,
}

impl Inner {
    /// The workspace's sessions that have a message.
    fn of(&self, root: &Path) -> Vec<Arc<Session>> {
        self.sessions
            .values()
            .filter(|session| session.root == root && !session.is_draft())
            .cloned()
            .collect()
    }
}

impl Agents {
    pub(crate) fn open() -> Result<Self> {
        // Created on the first session. An empty daemon must not add a sibling
        // next to draft checkpoints under the state directory.
        let dir = crate::host::state_dir()?.join("agents");
        let generation = Arc::new(AtomicU64::new(1));
        let agents = Self {
            inner: Arc::new(Mutex::new(Inner {
                dir: dir.clone(),
                sessions: BTreeMap::new(),
            })),
            sweeping: AtomicBool::new(false),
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
                if session.is_draft() {
                    session.delete_files();
                    continue;
                }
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
        let mut sessions: Vec<_> = lock(&self.inner)
            .of(workspace.path())
            .iter()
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
        let mut sessions = lock(&self.inner).of(workspace.path());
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
        let sessions = lock(&self.inner).of(workspace.path());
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
        for session in inner.sessions.values().filter(|session| !session.is_draft()) {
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
        let message = message::checked(workspace, &self.pictures(), message::plain(&request.prompt))?;
        let session = self.new_session(
            workspace,
            config,
            &request.agent,
            request.backend,
            request.model,
            request.cwd.as_deref(),
        )?;
        self.begin(&session, env, message)
    }

    /// A session for a configured agent, which has not started yet.
    fn new_session(
        &self,
        workspace: &Workspace,
        config: &Config,
        name: &str,
        backend: Option<AgentBackend>,
        model: Option<String>,
        cwd: Option<&str>,
    ) -> Result<Arc<Session>> {
        let agent = config
            .agents
            .iter()
            .find(|entry| entry.name == name)
            .with_context(|| format!("unknown configured agent {name}"))?;
        let model = model.filter(|model| !model.trim().is_empty());
        if let Some(model) = &model {
            ensure!(!model.contains('\0'), "model name must not contain NUL");
            ensure!(model.len() <= 256, "model name is too long");
        }
        let launch = Launch {
            program: agent.command.clone(),
            args: agent.args.clone(),
            cwd: resolve_cwd(workspace, cwd)?,
            model,
            backend: resolve_backend(agent, backend),
            trust_workspace: crate::trust::is_trusted(workspace.path()),
        };
        self.make_session(workspace, &agent.name, agent.models.clone(), launch, None)
    }

    /// Sends a new session its first message. One that can't start is dropped.
    fn begin(
        &self,
        session: &Arc<Session>,
        env: &[(String, String)],
        message: AgentMessage,
    ) -> Result<AgentSessionInfo> {
        session.set_env(env);
        let action = lock(&session.actions);
        let started = session.deliver(message, false);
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
        let message = message::checked(workspace, &self.pictures(), message::plain(&text))?;
        let session = self.get(workspace, id)?;
        let _action = lock(&session.actions);
        ensure!(
            !session.busy.load(Ordering::SeqCst),
            "agent is still working on the current prompt"
        );
        ensure!(
            session.status() != AgentStatus::Starting,
            "agent is still starting"
        );
        resolve_cwd(workspace, session.launch.cwd.to_str())?;
        session.set_env(env);
        session.deliver(message, false)?;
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
        let Some(question) = &pending.question else {
            let answer = option_id.map(Answer::Option);
            session.answer_permission(&pending, answer.as_ref(), None)?;
            session.resolve(&pending, answer);
            return Ok(session.info());
        };
        // One pick in a small form, or a question set aside.
        let picked = option_id.and_then(|option| Some((question.fields.first()?.id.clone(), option)));
        let (action, given) = match picked {
            Some((field, option)) => (AgentAnswer::Accept, serde_json::json!({ field: option })),
            None => (AgentAnswer::Cancel, Value::Null),
        };
        let (content, answers) = match action {
            AgentAnswer::Accept => questions::content(&question.fields, &given)?,
            _ => (Value::Null, Vec::new()),
        };
        let answer = Answer::Question(action, answers);
        session.answer_permission(&pending, Some(&answer), Some(content))?;
        session.resolve(&pending, Some(answer));
        Ok(session.info())
    }

    pub(crate) fn cancel(&self, workspace: &Workspace, id: &str) -> Result<AgentSessionInfo> {
        let session = self.get(workspace, id)?;
        let _action = lock(&session.actions);
        stop_turn(&session);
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
        let message = message::checked(workspace, &self.pictures(), message::plain(&text))?;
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
        session.copy_history(history, title_from(&message.text), None);
        // A side session has no agent-side id yet, so its first turn replays
        // the copied conversation with the side-question note.
        self.begin(&session, env, message)
    }

    /// Events the stream has not pushed yet. The first look at a session
    /// replays its transcript so a subscriber cannot miss the turn that
    /// started it.
    pub(crate) fn poll_stream(
        &self,
        root: &Path,
        cursors: &mut BTreeMap<String, u64>,
    ) -> (Vec<AgentEvent>, bool) {
        let sessions = lock(&self.inner).of(root);
        let mut batch = Vec::new();
        let mut more = false;
        for session in sessions {
            if batch.len() >= STREAM_BATCH {
                more = true;
                break;
            }
            let state = lock(&session.state);
            let after = cursors.get(&session.id).copied().unwrap_or(0);
            let (events, rest) = state.since(after, STREAM_BATCH - batch.len());
            more |= rest;
            let seen = events.last().map_or(after, |event| event.seq);
            if !cursors.contains_key(&session.id) || seen > after {
                cursors.insert(session.id.clone(), seen.max(after));
            }
            batch.extend(events);
        }
        (batch, more)
    }

    /// Where pasted pictures are kept, beside the sessions.
    fn pictures(&self) -> PathBuf {
        lock(&self.inner).dir.join("pictures")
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
                .filter(|existing| {
                    existing.root == workspace.path()
                        && existing.side_of.is_none()
                        && !existing.is_draft()
                })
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
        self.sweep();
        self.bump();
        Ok(session)
    }

    /// Stops agents with nothing to do, from a thread of its own.
    fn sweep(&self) {
        if self.sweeping.swap(true, Ordering::SeqCst) {
            return;
        }
        let inner = Arc::downgrade(&self.inner);
        let started = std::thread::Builder::new()
            .name("outpost-agent-idle".into())
            .spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(60));
                    let Some(inner) = Weak::upgrade(&inner) else {
                        return;
                    };
                    stop_idle(&inner, now_ms());
                }
            });
        if started.is_err() {
            self.sweeping.store(false, Ordering::SeqCst);
        }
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

/// Ends the session's turn. The caller holds `actions`.
fn stop_turn(session: &Session) {
    if !session.busy.load(Ordering::SeqCst) {
        return;
    }
    session.cancel.store(true, Ordering::SeqCst);
    lock(&session.state).waiting = None;
    while let Some(pending) = session.take_any_permission() {
        let _ = session.answer_permission(&pending, None, None);
        session.resolve(&pending, None);
    }
    if session.launch.backend == AgentBackend::Acp
        && !matches!(
            session.status(),
            AgentStatus::Starting | AgentStatus::Resuming
        )
    {
        let _ = acp::notify_cancel(session);
    } else {
        session.stop_process();
    }
    session.finish_cancel();
}

fn stop_idle(inner: &Mutex<Inner>, now: u64) {
    let sessions: Vec<_> = lock(inner).sessions.values().cloned().collect();
    for session in sessions {
        let _action = lock(&session.actions);
        let idle = now.saturating_sub(session.used_ms.load(Ordering::Relaxed));
        if session.busy.load(Ordering::SeqCst) {
            continue;
        }
        if session.is_draft() {
            if idle > DRAFT_IDLE_MS {
                lock(inner).sessions.remove(&session.id);
                session.stop_process();
                session.delete_files();
            }
        } else if idle > AGENT_IDLE_MS
            && session.acp_state().is_some_and(|acp| acp.restores())
        {
            session.stop_process();
            if session.status() == AgentStatus::Idle {
                session.set_status(AgentStatus::Done);
            }
        }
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
    let resolved = crate::host::canonicalize(&candidate)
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

/// A program's name without its folder, nor the ending it has on Windows.
pub(crate) fn file_name(program: &str) -> String {
    let name = Path::new(program)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(program);
    [".exe", ".cmd", ".bat"]
        .iter()
        .find_map(|ending| name.strip_suffix(ending))
        .unwrap_or(name)
        .to_owned()
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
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

#[cfg(test)]
mod tests {
    use super::session::SIDE_NOTE;
    use super::tools::{Touch, record_touches, touched_paths};
    use super::*;
    use outpost_protocol::{AgentEventBody, AgentToolKind, AgentToolStatus};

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
            session.prompt_with_replay("What changed?", None),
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
            started_ms: None,
            ended_ms: None,
        };
        session.copy_history(
            vec![
                AgentEventBody::UserMessage {
                    text: "Tidy the docs".into(),
                    attachments: Vec::new(),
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
            session.prompt_with_replay("What changed?", None),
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
            ..Default::default()
        });
        let agents = Agents {
            inner: Arc::new(Mutex::new(Inner {
                dir: temp.path().to_owned(),
                sessions: BTreeMap::from([(session.id.clone(), Arc::clone(&session))]),
            })),
            sweeping: AtomicBool::new(true),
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
            acp_id: Some(serde_json::json!(50000)),
            ..Default::default()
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

        let bridge = agent("claude-agent-acp");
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
            started_ms: None,
            ended_ms: None,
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
