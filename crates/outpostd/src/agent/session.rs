//! One agent session: its conversation, its process and what it waits on.

#![allow(clippy::disallowed_methods, reason = "writes sessions, in the state folder")]

use super::{catalog, message};
use super::process::{self, lock};
use super::review::{self, Review};
use super::tools::{
    Piece, Touch, ToolPatch, ToolSnap, only_output_differs, record_touches, relative_to_root,
    touched_paths,
};
use super::{
    Launch, MAX_TEXT, PendingPermission, PermissionReply, acp, clip, jsonl, now_ms,
};
use anyhow::{Context, Result, ensure};
use outpost_protocol::{
    AgentAnswer, AgentAttachmentKind, AgentBackend, AgentCommand, AgentEvent, AgentEventBody,
    AgentFieldAnswer, AgentMessage, AgentOption, AgentOptionRole, AgentSessionInfo, AgentSignIn, AgentSignInMethod, AgentStatus,
    AgentToolStatus,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, DirBuilder, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;

const MAX_REPLAY: usize = 8 * 1024;
/// Rows of the transcript: a run of text counts once, however many pieces the
/// agent sent it in.
pub(super) const MAX_EVENTS: usize = 4_000;
const MAX_PIECES: usize = 60_000;
/// A running call's output is shown this often at most.
const OUTPUT_EVERY_MS: u64 = 250;
pub(super) const MAX_QUEUE: usize = 20;
/// At most this many events are copied into a fork or side question, so the
/// copy keeps room for its own turns under [`MAX_EVENTS`].
pub(super) const MAX_COPIED_EVENTS: usize = 3_000;
pub(super) const SIDE_NOTE: &str = "You are answering a side question about the conversation below. \
It is separate from the main conversation, which keeps going without your answer. \
Answer briefly from what you already know. Do not edit files or run commands that change anything.";
pub(super) const OLD_RESTART_ERROR: &str = "The daemon restarted and this agent process is gone.";

pub(super) struct SessionState {
    pub info: AgentSessionInfo,
    pub events: Vec<AgentEvent>,
    pub pending: Vec<PendingPermission>,
    pub tools: BTreeMap<String, ToolSnap>,
    pub remote_id: Option<String>,
    pub resume_id: Option<String>,
    pub limited: bool,
    /// Files this session's tool calls read or edited since the daemon
    /// started: path as the agent named it (absolute, or relative to the
    /// session's folder) to whether it edited it and when it last touched it.
    pub touches: BTreeMap<String, Touch>,
    /// Rows in `events`, see [`MAX_EVENTS`].
    pub rows: usize,
    pub review: Review,
    /// The message that the running turn answers.
    pub turn: u64,
    /// A message to send as soon as the agent is ready for it.
    pub waiting: Option<Turn>,
    /// The way to sign in that the next connection uses.
    pub authenticate: Option<String>,
    /// The last message as it was sent, to send it again.
    pub last: Option<AgentMessage>,
    /// Option id to the value its user chose, for when the agent starts again.
    pub chosen: BTreeMap<String, String>,
    /// The agent's options are modes and models of the older kind.
    pub older_options: bool,
    /// Its user named the session, so the agent's title stays out.
    pub renamed: bool,
    /// The agent's message that the last text belongs to.
    pub message_id: Option<String>,
    /// A thread is about to show output that was held back.
    flushing: bool,
    saved_ms: u64,
}

/// What a request was answered with.
pub(super) enum Answer {
    Option(String),
    Question(AgentAnswer, Vec<AgentFieldAnswer>),
}

/// A message on its way to the agent.
pub(super) struct Turn {
    pub message: AgentMessage,
    /// Its text with the conversation before it, for an agent that does not
    /// remember the conversation.
    pub replay: Option<String>,
}

pub(super) struct Session {
    pub id: String,
    pub root: PathBuf,
    /// The session a side question is about. Side sessions do not count
    /// toward the per-workspace limit and close with their parent.
    pub side_of: Option<String>,
    pub dir: PathBuf,
    pub launch: Launch,
    pub actions: Mutex<()>,
    pub state: Mutex<SessionState>,
    pub live: Mutex<Option<Arc<process::Process>>>,
    pub acp: Mutex<Option<Arc<acp::AcpState>>>,
    pub busy: AtomicBool,
    pub cancel: AtomicBool,
    pub cancel_done: AtomicBool,
    pub failed: AtomicBool,
    pub generation: Arc<AtomicU64>,
    pub events_file: Mutex<File>,
    /// The environment of the last request, for messages the daemon sends.
    pub env: Mutex<Vec<(String, String)>>,
    /// When its user or its agent last did something.
    pub used_ms: AtomicU64,
    me: Weak<Session>,
}

#[derive(Serialize)]
pub(super) struct Meta<'a> {
    root: &'a str,
    info: &'a AgentSessionInfo,
    program: &'a str,
    args: &'a [String],
    cwd: &'a str,
    remote_id: Option<&'a str>,
    resume_id: Option<&'a str>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    chosen: &'a BTreeMap<String, String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    renamed: bool,
}

#[derive(serde::Deserialize)]
pub(super) struct StoredMeta {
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
    #[serde(default)]
    chosen: BTreeMap<String, String>,
    #[serde(default)]
    renamed: bool,
}

impl SessionState {
    fn new(info: AgentSessionInfo) -> Self {
        Self {
            info,
            events: Vec::new(),
            pending: Vec::new(),
            tools: BTreeMap::new(),
            remote_id: None,
            resume_id: None,
            limited: false,
            touches: BTreeMap::new(),
            rows: 0,
            review: Review::default(),
            turn: 0,
            waiting: None,
            authenticate: None,
            last: None,
            chosen: BTreeMap::new(),
            older_options: false,
            renamed: false,
            message_id: None,
            flushing: false,
            saved_ms: 0,
        }
    }

    fn keep(&mut self, event: AgentEvent) {
        if !continues(self.events.last(), &event.body) {
            self.rows += 1;
        }
        self.events.push(event);
    }

    /// A call has a newer snapshot than the one at `last`. Its first place in
    /// the transcript stays, without what the newer one has in full.
    fn supersede(&mut self, first: u64, last: u64) {
        let at = self.events.partition_point(|event| event.seq < last);
        if self.events.get(at).is_none_or(|event| event.seq != last) {
            return;
        }
        if last != first {
            self.events.remove(at);
            self.rows = self.rows.saturating_sub(1);
        } else if let AgentEventBody::ToolCall {
            diff,
            output,
            raw_input,
            ..
        } = &mut self.events[at].body
        {
            (*diff, *output, *raw_input) = (None, None, None);
        }
    }

    /// The events after `after`, pieces of one text put together. At most
    /// `limit` come, and the second value says whether there are more.
    pub(super) fn since(&self, after: u64, limit: usize) -> (Vec<AgentEvent>, bool) {
        let from = self.events.partition_point(|event| event.seq <= after);
        let mut events: Vec<AgentEvent> = Vec::new();
        for event in &self.events[from..] {
            if let Some(last) = events.last_mut()
                && join(last, event)
            {
                continue;
            }
            if events.len() >= limit {
                return (events, true);
            }
            events.push(event.clone());
        }
        (events, false)
    }
}

/// Whether `body` is more of the text that `last` has.
fn continues(last: Option<&AgentEvent>, body: &AgentEventBody) -> bool {
    matches!(
        (last.map(|event| &event.body), body),
        (
            Some(AgentEventBody::AssistantText { .. }),
            AgentEventBody::AssistantText { .. }
        ) | (
            Some(AgentEventBody::Thought { .. }),
            AgentEventBody::Thought { .. }
        )
    )
}

fn join(last: &mut AgentEvent, event: &AgentEvent) -> bool {
    match (&mut last.body, &event.body) {
        (AgentEventBody::AssistantText { text }, AgentEventBody::AssistantText { text: more })
        | (AgentEventBody::Thought { text }, AgentEventBody::Thought { text: more })
            if text.len() + more.len() <= MAX_TEXT =>
        {
            text.push_str(more);
            last.seq = event.seq;
            true
        }
        _ => false,
    }
}

impl Session {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn create(
        id: String,
        root: PathBuf,
        dir: PathBuf,
        name: &str,
        models: Vec<String>,
        launch: Launch,
        side_of: Option<String>,
        generation: Arc<AtomicU64>,
    ) -> Result<Arc<Self>> {
        use crate::host::Private;
        DirBuilder::new()
            .recursive(true)
            .private()
            .create(&dir)
            .with_context(|| format!("create {}", dir.display()))?;
        let events_file = process::create_private_file(&dir.join("events.jsonl"))?;
        let now = now_ms();
        let cwd = crate::host::text(&launch.cwd)?;
        let mut info = AgentSessionInfo {
            id,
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
            side_of,
            copied_seq: None,
            live: Default::default(),
        };
        info.live.options = jsonl::own_options(
            launch.backend,
            &info.available_models,
            launch.model.as_deref(),
        );
        let session = Self::new(root, dir, launch, SessionState::new(info), generation, events_file);
        session.persist_meta();
        Ok(session)
    }

    fn new(
        root: PathBuf,
        dir: PathBuf,
        launch: Launch,
        state: SessionState,
        generation: Arc<AtomicU64>,
        events_file: File,
    ) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            id: state.info.id.clone(),
            root,
            side_of: state.info.side_of.clone(),
            dir,
            launch,
            actions: Mutex::new(()),
            state: Mutex::new(state),
            live: Mutex::new(None),
            acp: Mutex::new(None),
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            cancel_done: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            generation,
            events_file: Mutex::new(events_file),
            env: Mutex::new(Vec::new()),
            used_ms: AtomicU64::new(now_ms()),
            me: me.clone(),
        })
    }

    pub(super) fn load_dir(dir: &Path, generation: &Arc<AtomicU64>) -> Result<Vec<Arc<Self>>> {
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

    pub(super) fn load(dir: &Path, id: &str, generation: Arc<AtomicU64>) -> Option<Arc<Self>> {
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
        info.live.queue.retain(|message| !message.text.is_empty());
        info.live.sign_in = None;
        let events_file = process::create_private_file(&dir.join("events.jsonl")).ok()?;
        let launch = Launch {
            program: meta.program,
            args: meta.args,
            cwd,
            model: info.model.clone(),
            backend: info.backend,
            trust_workspace: false,
        };
        let mut state = SessionState::new(info);
        let mut calls: BTreeMap<String, (u64, u64)> = BTreeMap::new();
        for event in events {
            match &event.body {
                AgentEventBody::UserMessage { .. } => calls.clear(),
                AgentEventBody::ToolCall { id, .. } => {
                    let seqs = calls.entry(id.clone()).or_insert((event.seq, event.seq));
                    let (first, last) = *seqs;
                    seqs.1 = event.seq;
                    if last != event.seq {
                        state.supersede(first, last);
                    }
                }
                _ => {}
            }
            state.keep(event);
        }
        state.remote_id = meta.remote_id;
        state.resume_id = meta.resume_id;
        state.chosen = meta.chosen;
        state.renamed = meta.renamed;
        state.review = Review::load(dir);
        Some(Self::new(root, dir.to_owned(), launch, state, generation, events_file))
    }

    pub(super) fn recover_after_restart(&self) {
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

    /// Connected, with no message yet. Nothing lists it.
    pub(super) fn is_draft(&self) -> bool {
        lock(&self.state).info.live.draft
    }

    pub(super) fn set_env(&self, env: &[(String, String)]) {
        *lock(&self.env) = env.to_vec();
    }

    pub(super) fn info(&self) -> AgentSessionInfo {
        lock(&self.state).info.clone()
    }

    pub(super) fn status(&self) -> AgentStatus {
        lock(&self.state).info.status
    }

    pub(super) fn snapshot(&self, after: u64) -> (AgentSessionInfo, Vec<AgentEvent>) {
        let state = lock(&self.state);
        (state.info.clone(), state.since(after, usize::MAX).0)
    }

    pub(super) fn last_user_seq(&self) -> Option<u64> {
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
    pub(super) fn history(&self, before: Option<u64>) -> (Vec<AgentEventBody>, String) {
        let state = lock(&self.state);
        let mut bodies: Vec<AgentEventBody> = state
            .since(0, usize::MAX)
            .0
            .into_iter()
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
            .map(|event| event.body)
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
    pub(super) fn copied_launch(&self) -> Launch {
        Launch {
            trust_workspace: crate::trust::is_trusted(&self.root),
            ..self.launch.clone()
        }
    }

    /// Writes copied events into a new session and records where they came from.
    pub(super) fn copy_history(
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
                state.keep(event.clone());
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

    pub(super) fn resume_id(&self) -> Option<String> {
        let state = lock(&self.state);
        state.resume_id.clone().or_else(|| state.remote_id.clone())
    }

    /// `prompt` with the conversation before it, or the part of it before the
    /// message at `before`.
    pub(super) fn prompt_with_replay(&self, prompt: &str, before: Option<u64>) -> String {
        let state = lock(&self.state);
        let mut sections: Vec<(&str, Vec<std::borrow::Cow<'_, str>>)> = Vec::new();
        let mut remaining = MAX_REPLAY;
        let mut tools_seen = HashSet::new();
        let earlier = state
            .events
            .iter()
            .rev()
            .filter(|event| before.is_none_or(|before| event.seq < before));
        for event in earlier {
            let (role, text): (&str, std::borrow::Cow<'_, str>) = match &event.body {
                AgentEventBody::UserMessage { text, .. } => ("User", text.as_str().into()),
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

    pub(super) fn remote_id(&self) -> Option<String> {
        lock(&self.state).remote_id.clone()
    }

    pub(super) fn set_remote_id(&self, id: &str) {
        {
            let mut state = lock(&self.state);
            state.remote_id = Some(id.to_owned());
            state.resume_id = Some(id.to_owned());
        }
        self.persist_meta();
    }

    pub(super) fn set_resume_id(&self, id: &str) {
        {
            let mut state = lock(&self.state);
            if state.resume_id.as_deref() == Some(id) {
                return;
            }
            state.resume_id = Some(id.to_owned());
        }
        self.persist_meta();
    }

    pub(super) fn set_model_if_empty(&self, model: &str) {
        let mut state = lock(&self.state);
        if state.info.model.is_none() {
            state.info.model = Some(clip(model, 256));
            state.info.updated_ms = now_ms();
        }
    }

    /// The model to start the agent with.
    pub(super) fn model(&self) -> Option<String> {
        self.chosen(AgentOptionRole::Model)
            .or_else(|| self.launch.model.clone())
            .filter(|model| !model.is_empty())
    }

    pub(super) fn chosen(&self, role: AgentOptionRole) -> Option<String> {
        let state = lock(&self.state);
        let option = state.info.live.options.iter().find(|option| option.role == role)?;
        state.chosen.get(&option.id).cloned()
    }

    /// Saves what changed beside the conversation and tells every window.
    pub(super) fn changed(&self) {
        self.persist_meta();
        self.generation.fetch_add(1, Ordering::Relaxed);
        crate::events::pulse();
    }

    pub(super) fn set_options(&self, options: Vec<AgentOption>, older: bool) {
        {
            let mut state = lock(&self.state);
            state.older_options = older;
            if state.info.live.options == options {
                return;
            }
            if let Some(model) = options.iter().find(|option| option.role == AgentOptionRole::Model)
                && !model.value.is_empty()
            {
                state.info.model = Some(clip(&model.value, 256));
                state.info.available_models = model
                    .choices
                    .iter()
                    .map(|choice| choice.value.clone())
                    .filter(|value| !value.is_empty())
                    .collect();
            }
            state.info.live.options = options;
        }
        self.changed();
    }

    /// Shows one option at another value.
    pub(super) fn set_option(&self, id: &str, value: &str) {
        let (mut options, older) = {
            let state = lock(&self.state);
            (state.info.live.options.clone(), state.older_options)
        };
        if let Some(option) = options.iter_mut().find(|option| option.id == id) {
            option.value = value.to_owned();
        }
        self.set_options(options, older);
    }

    pub(super) fn set_commands(&self, commands: Vec<AgentCommand>) {
        {
            let mut state = lock(&self.state);
            if state.info.live.commands == commands {
                return;
            }
            state.info.live.commands = commands;
        }
        self.changed();
    }

    pub(super) fn set_usage(&self, usage: outpost_protocol::AgentUsage) {
        {
            let mut state = lock(&self.state);
            if state.info.live.usage.as_ref() == Some(&usage) {
                return;
            }
            state.info.live.usage = Some(usage);
        }
        self.changed();
    }

    /// The agent's own title, unless its user gave one.
    pub(super) fn set_agent_title(&self, title: &str) {
        // Copilot puts what was attached on the lines below.
        let title = clip(title.trim().lines().next().unwrap_or("").trim(), 80);
        {
            let mut state = lock(&self.state);
            if title.is_empty() || state.renamed || state.info.title == title {
                return;
            }
            state.info.title = title;
        }
        self.changed();
    }

    /// Asks its user to sign in and waits. Once that is done, the message that
    /// met the closed door goes out again.
    pub(super) fn ask_to_sign_in(&self, methods: Vec<AgentSignInMethod>, error: Option<String>) {
        let agent = {
            let mut state = lock(&self.state);
            state.info.live.sign_in = Some(AgentSignIn {
                methods,
                terminal: None,
                error,
            });
            state.info.agent.clone()
        };
        self.fail(format!("Sign in to {agent} to go on."));
    }

    pub(super) fn signed_in(&self) {
        if lock(&self.state).info.live.sign_in.take().is_some() {
            self.changed();
        }
    }

    pub(super) fn process(&self) -> Option<Arc<process::Process>> {
        lock(&self.live).clone()
    }

    pub(super) fn set_process(&self, process: Arc<process::Process>) {
        let previous = lock(&self.live).replace(process);
        if let Some(previous) = previous {
            previous.stop();
        }
    }

    pub(super) fn acp_state(&self) -> Option<Arc<acp::AcpState>> {
        lock(&self.acp).clone()
    }

    pub(super) fn set_acp(&self, acp: Arc<acp::AcpState>) {
        *lock(&self.acp) = Some(acp);
    }

    pub(super) fn clear_io(&self) {
        lock(&self.live).take();
        lock(&self.acp).take();
    }

    pub(super) fn stop_process(&self) {
        if let Some(process) = self.process() {
            process.stop();
        }
        self.clear_io();
    }

    /// Sends a message to the agent, which starts or wakes up when it has to.
    /// With `again` the message is in the conversation already. The caller
    /// holds `actions`.
    pub(super) fn deliver(&self, message: AgentMessage, again: bool) -> Result<()> {
        let session = self.me.upgrade().context("agent session was closed")?;
        ensure!(self.dir.is_dir(), "agent session was closed");
        self.used_ms.store(now_ms(), Ordering::Relaxed);
        let before = again.then(|| self.last_user_seq()).flatten();
        let spoken = self.side_of.is_some() || {
            let state = lock(&self.state);
            state
                .events
                .iter()
                .take_while(|event| before.is_none_or(|before| event.seq < before))
                .any(|event| matches!(event.body, AgentEventBody::UserMessage { .. }))
        };
        let turn = Turn {
            replay: spoken.then(|| self.prompt_with_replay(&message.text, before)),
            message,
        };
        match self.launch.backend {
            AgentBackend::Acp => acp::deliver(&session, turn, again),
            AgentBackend::Cursor | AgentBackend::Codex | AgentBackend::Claude => {
                jsonl::start(session, turn, again)
            }
        }
    }

    /// Sends the next waiting message after a turn that ended well.
    fn next_from_queue(&self) {
        let next = {
            let mut state = lock(&self.state);
            if state.info.live.queue.is_empty() {
                return;
            }
            state.info.live.queue.remove(0)
        };
        self.changed();
        if let Err(error) = self.deliver(next, false) {
            self.fail(format!("{error:#}"));
        }
    }

    pub(super) fn prepare_turn(&self, status: AgentStatus) {
        self.cancel.store(false, Ordering::SeqCst);
        self.cancel_done.store(false, Ordering::SeqCst);
        self.failed.store(false, Ordering::SeqCst);
        self.busy.store(true, Ordering::SeqCst);
        {
            let mut state = lock(&self.state);
            state.tools.clear();
            state.message_id = None;
        }
        self.set_status(status);
    }

    pub(super) fn finish_turn(&self, stop_reason: Option<String>) {
        self.busy.store(false, Ordering::SeqCst);
        self.clear_pending_permissions();
        if self.cancel.load(Ordering::SeqCst) || stop_reason.as_deref() == Some("cancelled") {
            self.finish_cancel();
            return;
        }
        self.end_tools();
        self.append(AgentEventBody::Done { stop_reason });
        self.set_status(AgentStatus::Idle);
        self.save_review();
        self.next_from_queue();
    }

    /// Calls that the agent never ended are over with its turn.
    fn end_tools(&self) {
        let now = now_ms();
        let held: Vec<_> = {
            let mut state = lock(&self.state);
            state
                .tools
                .values_mut()
                .filter(|tool| tool.ended_ms.is_none())
                .map(|tool| {
                    tool.status = AgentToolStatus::Completed;
                    tool.ended_ms = Some(now);
                    tool.id.clone()
                })
                .collect()
        };
        for id in held {
            self.show_tool(&id);
        }
    }

    pub(super) fn save_review(&self) {
        lock(&self.state).review.save(&self.dir);
    }

    pub(super) fn finish_cancel(&self) {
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
        self.save_review();
    }

    /// The agent is no use any more: it stops, and the next message starts it
    /// again.
    pub(super) fn fail(&self, message: impl Into<String>) {
        self.fail_turn(message);
        self.stop_process();
    }

    /// The turn failed. The agent is still there and remembers.
    pub(super) fn fail_turn(&self, message: impl Into<String>) {
        if self.failed.swap(true, Ordering::SeqCst) {
            return;
        }
        self.busy.store(false, Ordering::SeqCst);
        self.clear_pending_permissions();
        let message = clip(&message.into(), MAX_TEXT);
        {
            let mut state = lock(&self.state);
            state.waiting = None;
            if state.info.live.sign_in.is_none() && self.launch.backend != AgentBackend::Acp {
                let program = catalog::program(
                    &self.launch.program,
                    &lock(&self.env),
                    &self.launch.cwd,
                );
                state.info.live.sign_in = message::sign_in_for(&program, &message);
            }
        }
        self.append(AgentEventBody::Error { message });
        self.set_status(AgentStatus::Error);
        self.save_review();
    }

    /// `process` is the child this reader was following. A follow-up may already
    /// have replaced it; that newer process must be left running.
    pub(super) fn note_exit(&self, process: &Arc<process::Process>, stderr: &str) {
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

    pub(super) fn holds(&self, process: &Arc<process::Process>) -> bool {
        lock(&self.live)
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, process))
    }

    pub(super) fn clear_io_if(&self, process: &Arc<process::Process>) {
        let mut live = lock(&self.live);
        if live
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, process))
        {
            live.take();
            lock(&self.acp).take();
        }
    }

    pub(super) fn append(&self, body: AgentEventBody) {
        self.append_event(body, true);
    }

    /// Adds an event and returns its number. Without `save` it is not written
    /// to the disk, as a later one will hold all that it does.
    fn append_event(&self, body: AgentEventBody, save: bool) -> Option<u64> {
        let roster = matches!(
            body,
            AgentEventBody::Status { .. }
                | AgentEventBody::Error { .. }
                | AgentEventBody::Done { .. }
                | AgentEventBody::PermissionRequest { .. }
                | AgentEventBody::PermissionResolved { .. }
                | AgentEventBody::Question { .. }
                | AgentEventBody::QuestionAnswered { .. }
                | AgentEventBody::UserMessage { .. }
        );
        let now = now_ms();
        self.used_ms.store(now, Ordering::Relaxed);
        let (event, persist) = {
            let mut state = lock(&self.state);
            if let AgentEventBody::Error { message } = &body
                && repeated_error(&state.events, message)
            {
                state.info.error = Some(message.clone());
                return None;
            }
            if state.limited && !roster {
                return None;
            }
            let full = state.events.len() >= MAX_PIECES
                || state.rows >= MAX_EVENTS && !continues(state.events.last(), &body);
            let (body, roster) = if full && !roster {
                state.limited = true;
                let message = "agent transcript limit reached".into();
                (AgentEventBody::Error { message }, true)
            } else {
                (body, roster)
            };
            state.info.seq += 1;
            state.info.updated_ms = now;
            if let Some((edited, paths)) = touched_paths(&body) {
                record_touches(&mut state.touches, edited, paths, now);
            }
            if matches!(body, AgentEventBody::UserMessage { .. }) {
                state.turn = state.info.seq;
            }
            match &body {
                AgentEventBody::UserMessage { text, .. }
                    if state.info.title.is_empty()
                        || state.info.title == "New session"
                        || first_own_message_of_fork(&state) =>
                {
                    state.info.title = title_from(text);
                }
                AgentEventBody::PermissionRequest { request_id, .. }
                | AgentEventBody::Question { request_id, .. } => {
                    if state.info.permission_request.is_none() {
                        state.info.permission_request = Some(request_id.clone());
                    }
                }
                AgentEventBody::PermissionResolved { request_id, .. }
                | AgentEventBody::QuestionAnswered { request_id, .. } => {
                    if state.info.permission_request.as_ref() == Some(request_id) {
                        state.info.permission_request = state
                            .pending
                            .first()
                            .map(|pending| pending.request_id.clone());
                    }
                }
                AgentEventBody::Error { message } if !state.limited => {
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
            state.keep(event.clone());
            // The list of sessions changes with each event. Only what a later
            // session needs is worth a write at once.
            let persist = roster || now.saturating_sub(state.saved_ms) > 2_000;
            if roster {
                self.generation.fetch_add(1, Ordering::Relaxed);
            }
            (event, persist)
        };
        if save {
            self.write_event(&event);
        }
        if persist {
            self.persist_meta();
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
        Some(event.seq)
    }

    pub(super) fn set_status(&self, status: AgentStatus) {
        if self.status() == status {
            return;
        }
        self.append(AgentEventBody::Status { status });
    }

    pub(super) fn emit_tool(&self, mut patch: ToolPatch, acp_update: Option<&Value>) {
        let id = patch.id.clone();
        {
            let mut state = lock(&self.state);
            let SessionState {
                tools,
                review,
                turn,
                ..
            } = &mut *state;
            let now = now_ms();
            let tool = tools
                .entry(id.clone())
                .or_insert_with(|| ToolSnap::new(&id, now));
            if let Some(update) = acp_update {
                tool.acp_title
                    .apply(&mut patch, update, tool.kind, &self.root, &self.launch.cwd);
            }
            let pieces = std::mem::take(&mut patch.pieces);
            if let (Some(title), Some(root)) = (&mut patch.title, self.root.to_str())
                && title.contains(root)
            {
                let inside = format!("{root}{}", std::path::MAIN_SEPARATOR);
                *title = title.replace(&inside, "");
            }
            tool.merge(patch, now);
            if let Some(diff) = self.follow_changes(review, tool, &pieces, *turn) {
                tool.diff = Some(clip(&diff, MAX_TEXT));
            }
        }
        self.show_tool(&id);
    }

    /// Reads the files that a call changes, before and after, and returns what
    /// it did to them.
    fn follow_changes(
        &self,
        review: &mut Review,
        tool: &mut ToolSnap,
        pieces: &[Piece],
        turn: u64,
    ) -> Option<String> {
        if tool.settled || tool.status == AgentToolStatus::Failed {
            review.drop_call(&tool.id);
            return None;
        }
        let (_, paths) = touched_paths(&tool.event()).filter(|(edited, _)| *edited)?;
        let inside = |path: &str| relative_to_root(path, &self.launch.cwd, &self.root);
        let mut paths: Vec<String> = paths.iter().filter_map(|path| inside(path)).collect();
        paths.sort();
        paths.dedup();
        for path in &paths {
            if !review.knows(&tool.id, path)
                && let review::Read::Text(now) = review::read(&self.root, path)
            {
                let mut of_file = pieces
                    .iter()
                    .filter(|piece| inside(&piece.path).as_deref() == Some(path));
                // With several pieces there is no telling which are in yet.
                let piece = of_file.next().filter(|_| of_file.next().is_none());
                review.begin(&tool.id, path, now, piece);
            }
        }
        if tool.status != AgentToolStatus::Completed {
            return None;
        }
        tool.settled = true;
        let mut patches = String::new();
        for path in &paths {
            if let review::Read::Text(after) = review::read(&self.root, path)
                && let Some(patch) = review.finish(&tool.id, turn, path, after)
            {
                patches.push_str(&patch);
            }
        }
        review.drop_call(&tool.id);
        (!patches.is_empty()).then_some(patches)
    }

    /// Puts a call's newest snapshot in the transcript. What a running command
    /// prints goes there a few times a second, however often it comes.
    fn show_tool(&self, id: &str) {
        let (body, save) = {
            let mut state = lock(&self.state);
            let state = &mut *state;
            let Some(tool) = state.tools.get_mut(id) else {
                return;
            };
            let body = tool.event();
            let now = now_ms();
            let mut save = true;
            if let Some(last) = tool.shown_last {
                let at = state.events.partition_point(|event| event.seq < last);
                let shown = state.events.get(at).filter(|event| event.seq == last);
                if let Some(shown) = shown {
                    if shown.body == body {
                        return;
                    }
                    if tool.ended_ms.is_none() && only_output_differs(&shown.body, &body) {
                        if now.saturating_sub(tool.shown_ms) < OUTPUT_EVERY_MS {
                            tool.held = true;
                            if !std::mem::replace(&mut state.flushing, true) {
                                self.show_held_soon();
                            }
                            return;
                        }
                        save = false;
                    }
                }
            }
            tool.shown_ms = now;
            tool.held = false;
            (body, save)
        };
        let Some(seq) = self.append_event(body, save) else {
            return;
        };
        let mut state = lock(&self.state);
        let Some(tool) = state.tools.get_mut(id) else {
            return;
        };
        let last = tool.shown_last.replace(seq);
        let first = *tool.shown_first.get_or_insert(seq);
        if let Some(last) = last {
            state.supersede(first, last);
        }
    }

    fn show_held_soon(&self) {
        let session = self.me.clone();
        let started = thread::Builder::new()
            .name("outpost-agent-output".into())
            .spawn(move || {
                thread::sleep(Duration::from_millis(OUTPUT_EVERY_MS));
                let Some(session) = session.upgrade() else {
                    return;
                };
                let held: Vec<_> = {
                    let mut state = lock(&session.state);
                    state.flushing = false;
                    state
                        .tools
                        .values_mut()
                        .filter(|tool| tool.held)
                        .map(|tool| {
                            tool.held = false;
                            tool.shown_ms = 0;
                            tool.id.clone()
                        })
                        .collect()
                };
                let _action = lock(&session.actions);
                for id in held {
                    session.show_tool(&id);
                }
            });
        // Without the thread the call's end still shows all of it.
        let _ = started;
    }

    pub(super) fn begin_permission(&self, pending: PendingPermission) {
        // A request can already be in the agent's output when Stop is pressed.
        if self.cancel.load(Ordering::SeqCst) {
            let _ = self.answer_permission(&pending, None, None);
            return;
        }
        let body = match &pending.question {
            Some(question) => AgentEventBody::Question {
                request_id: pending.request_id.clone(),
                tool_call_id: pending.tool_call_id.clone(),
                message: question.message.clone(),
                fields: question.fields.clone(),
                url: question.url.clone(),
            },
            None => AgentEventBody::PermissionRequest {
                request_id: pending.request_id.clone(),
                tool_call_id: pending.tool_call_id.clone(),
                title: pending.title.clone(),
                options: pending.options.clone(),
            },
        };
        lock(&self.state).pending.push(pending);
        self.append(body);
        self.set_status(AgentStatus::WaitingApproval);
    }

    /// Notes that a request was answered, or that nobody will answer it.
    pub(super) fn resolve(&self, pending: &PendingPermission, answer: Option<Answer>) {
        let request_id = pending.request_id.clone();
        self.append(if pending.question.is_some() {
            let (action, answers) = match answer {
                Some(Answer::Question(action, answers)) => (action, answers),
                _ => (AgentAnswer::Cancel, Vec::new()),
            };
            AgentEventBody::QuestionAnswered {
                request_id,
                action,
                answers,
            }
        } else {
            let option_id = match answer {
                Some(Answer::Option(id)) => Some(id),
                _ => None,
            };
            AgentEventBody::PermissionResolved {
                request_id,
                option_id,
            }
        });
        if !self.cancel.load(Ordering::SeqCst) && self.busy.load(Ordering::SeqCst) {
            self.set_status(if self.info().permission_request.is_some() {
                AgentStatus::WaitingApproval
            } else {
                AgentStatus::Running
            });
        }
    }

    /// Tells the agent. `content` is what an accepted form sends.
    pub(super) fn answer_permission(
        &self,
        pending: &PendingPermission,
        answer: Option<&Answer>,
        content: Option<Value>,
    ) -> Result<()> {
        if let (Some(Answer::Option(id)), Some(call)) = (answer, &pending.tool_call_id)
            && super::option_allows(Some(id), &pending.options)
        {
            lock(&self.state).review.reread(&self.root, call);
        }
        match pending.reply {
            PermissionReply::Claude => jsonl::answer_claude(self, pending, answer),
            _ => acp::answer(self, pending, answer, content),
        }
    }

    pub(super) fn clear_pending_permissions(&self) {
        while let Some(pending) = self.take_any_permission() {
            self.resolve(&pending, None);
        }
    }

    pub(super) fn take_permission(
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

    /// Takes the requests that `which` names out of the waiting ones.
    pub(super) fn withdraw(
        &self,
        which: impl Fn(&PendingPermission) -> bool,
    ) -> Vec<PendingPermission> {
        let mut state = lock(&self.state);
        let (taken, left) = std::mem::take(&mut state.pending)
            .into_iter()
            .partition(|pending| which(pending));
        state.pending = left;
        taken
    }

    pub(super) fn take_any_permission(&self) -> Option<PendingPermission> {
        let mut state = lock(&self.state);
        if state.pending.is_empty() {
            None
        } else {
            Some(state.pending.remove(0))
        }
    }

    pub(super) fn record_user(&self, message: &AgentMessage) {
        lock(&self.state).last = Some(message.clone());
        self.append(AgentEventBody::UserMessage {
            text: clip(&message.text, MAX_TEXT),
            attachments: message::kept(message),
        });
    }

    /// The last message, from the transcript when the daemon started since.
    pub(super) fn last_message(&self) -> Option<AgentMessage> {
        let state = lock(&self.state);
        state.last.clone().or_else(|| {
            state.events.iter().rev().find_map(|event| match &event.body {
                AgentEventBody::UserMessage { text, attachments } => Some(AgentMessage {
                    text: text.clone(),
                    // The text of the others is gone.
                    attachments: attachments
                        .iter()
                        .filter(|attachment| {
                            matches!(
                                attachment.kind,
                                AgentAttachmentKind::File
                                    | AgentAttachmentKind::Folder
                                    | AgentAttachmentKind::Image
                            )
                        })
                        .cloned()
                        .collect(),
                }),
                _ => None,
            })
        })
    }

    pub(super) fn write_event(&self, event: &AgentEvent) {
        if let Ok(line) = serde_json::to_string(event) {
            let mut file = lock(&self.events_file);
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    }

    pub(super) fn persist_meta(&self) {
        let mut state = lock(&self.state);
        state.saved_ms = now_ms();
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
            chosen: &state.chosen,
            renamed: state.renamed,
        };
        if let Ok(text) = serde_json::to_string(&meta) {
            let path = self.dir.join("meta.json");
            let temporary = self.dir.join("meta.json.tmp");
            if fs::write(&temporary, text).is_ok() {
                let _ = fs::rename(&temporary, path);
            }
        }
    }

    pub(super) fn delete_files(&self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

/// The latest error is already this message, ignoring status events that
/// sit between copies of it.
pub(super) fn repeated_error(events: &[AgentEvent], message: &str) -> bool {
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
pub(super) fn first_own_message_of_fork(state: &SessionState) -> bool {
    let (Some(_), Some(copied)) = (&state.info.forked_from, state.info.copied_seq) else {
        return false;
    };
    !state
        .events
        .iter()
        .any(|event| event.seq > copied && matches!(event.body, AgentEventBody::UserMessage { .. }))
}

pub(super) fn title_from(prompt: &str) -> String {
    let line = prompt.lines().next().unwrap_or("").trim();
    if line.is_empty() {
        "New session".to_owned()
    } else {
        clip(line, 80)
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    let Some((epoch, serial)) = id.rsplit_once('-') else {
        return false;
    };
    !epoch.is_empty()
        && epoch.chars().all(|ch| ch.is_ascii_hexdigit())
        && !serial.is_empty()
        && serial.chars().all(|ch| ch.is_ascii_digit())
}

pub(super) fn tool_status_word(status: AgentToolStatus) -> &'static str {
    match status {
        AgentToolStatus::Pending => "pending",
        AgentToolStatus::InProgress => "running",
        AgentToolStatus::Completed => "done",
        AgentToolStatus::Failed => "failed",
    }
}
