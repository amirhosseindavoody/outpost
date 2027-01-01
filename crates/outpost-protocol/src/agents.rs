//! Agent sessions on the wire: what the daemon says about a session, and the
//! requests about them.
//!
//! The first agent requests are variants of [`Request`](crate::Request). The
//! ones added since protocol 62 are [`AgentRequest`], answered with an
//! [`AgentReply`], so that a new one changes this file and the daemon's agent
//! module only.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How a structured agent session talks to its CLI.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentBackend {
    /// Agent Client Protocol, JSON-RPC 2.0 over stdio.
    Acp,
    /// Cursor `agent -p --output-format stream-json`.
    Cursor,
    /// Codex `exec --json`.
    Codex,
    /// Claude Code `--output-format stream-json`.
    Claude,
}

/// Lifecycle of a structured agent session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentStatus {
    Starting,
    Resuming,
    Running,
    WaitingApproval,
    /// The last turn finished and the session can take a follow-up.
    Idle,
    /// The process is gone. The next prompt restarts it.
    Done,
    Error,
    Canceled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentPlanEntry {
    pub content: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentPermissionOption {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSessionInfo {
    pub id: String,
    pub agent: String,
    pub command: String,
    pub backend: AgentBackend,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_models: Vec<String>,
    pub cwd: String,
    pub title: String,
    pub status: AgentStatus,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The permission request the session is waiting on, when status is `waiting_approval`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_request: Option<String>,
    /// The session this one was forked from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<String>,
    /// The session this side question is about. Clients show side sessions
    /// with their parent instead of in the session list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_of: Option<String>,
    /// The last event copied from another session by a fork or side question.
    /// Later events are this session's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copied_seq: Option<u64>,
    /// What the agent offers and reports besides the conversation.
    #[serde(default, skip_serializing_if = "AgentLive::is_empty")]
    pub live: AgentLive,
}

/// What a connected agent told the daemon about its session. It is kept with
/// the session, so a stopped one still shows its last mode, model and usage.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentLive {
    /// Mode, model, effort and whatever else the agent lets its user set.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<AgentOption>,
    /// The agent's own commands, to type after a `/`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<AgentCommand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AgentUsage>,
    /// Messages waiting for the running turn to end, the next one first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queue: Vec<AgentMessage>,
    /// Set while the agent refuses to work until its user signs in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sign_in: Option<AgentSignIn>,
    /// The agent takes pictures in a message.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub images: bool,
    /// The agent can sign its user out.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub sign_out: bool,
    /// Connected before its first message and in no list: a new session that
    /// is still being written.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub draft: bool,
}

impl AgentLive {
    fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// One thing the agent lets its user choose, such as its mode.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentOption {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub role: AgentOptionRole,
    pub value: String,
    /// The values to choose from. A switch has `true` and `false`.
    pub choices: Vec<AgentChoice>,
}

/// What an option is for, so that a client can give it its place.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentOptionRole {
    Mode,
    Model,
    Effort,
    Permissions,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentChoice {
    pub value: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The heading the agent lists it under.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentCommand {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// What may follow the command's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

/// How full the model's context window is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentUsage {
    pub used: u64,
    pub size: u64,
    /// What the session cost so far, as `amount unit`, when the agent says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSignIn {
    pub methods: Vec<AgentSignInMethod>,
    /// The terminal a sign-in runs in now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    /// Why the last sign-in did not work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSignInMethod {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The command to run in a terminal. Without one the agent signs in by
    /// itself, for example in a browser.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub command: Vec<String>,
}

/// A message for the agent and what goes along with it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentMessage {
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AgentAttachment>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentAttachment {
    pub kind: AgentAttachmentKind,
    /// How it reads in the message: a file's name, "Changes" and so on.
    pub name: String,
    /// A file or folder of the workspace, relative to its root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// Text that goes along word for word: a selection, a diff. The
    /// transcript keeps the attachment without it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAttachmentKind {
    File,
    Folder,
    Image,
    /// Lines of a file, in `text`.
    Selection,
    /// The workspace's uncommitted changes, which the daemon reads.
    Changes,
    /// Any other text.
    Text,
}

/// The agent sessions of one workspace on the daemon's host.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentWorkspaceSessions {
    /// The canonical workspace root, as `Opened` reports it.
    pub root: String,
    pub sessions: Vec<AgentSessionInfo>,
}

/// One normalized transcript event. Assistant text and thoughts are deltas to append.
/// A tool call is a full snapshot; the same `id` replaces the previous snapshot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEventBody {
    UserMessage {
        text: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AgentAttachment>,
    },
    AssistantText {
        text: String,
    },
    Thought {
        text: String,
    },
    ToolCall {
        id: String,
        title: String,
        kind: AgentToolKind,
        status: AgentToolStatus,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diff: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        locations: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        output: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        raw_input: Option<String>,
        /// When the call was first reported, in milliseconds since 1970.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        started_ms: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ended_ms: Option<u64>,
    },
    Plan {
        entries: Vec<AgentPlanEntry>,
    },
    PermissionRequest {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_call_id: Option<String>,
        title: String,
        options: Vec<AgentPermissionOption>,
    },
    PermissionResolved {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        option_id: Option<String>,
    },
    /// The agent asks its user something, as a small form or a page to open.
    Question {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_call_id: Option<String>,
        message: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        fields: Vec<AgentField>,
        /// A page to open in the browser in place of a form.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        url: Option<String>,
    },
    QuestionAnswered {
        request_id: String,
        action: AgentAnswer,
        /// What was answered, in the form's order.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        answers: Vec<AgentFieldAnswer>,
    },
    /// Something the agent wants its user to know, outside the conversation.
    Notice {
        text: String,
        #[serde(default, skip_serializing_if = "crate::is_false")]
        warning: bool,
    },
    Status {
        status: AgentStatus,
    },
    Error {
        message: String,
    },
    Done {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stop_reason: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentEvent {
    pub seq: u64,
    pub session_id: String,
    pub body: AgentEventBody,
}

/// One question of a form.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentField {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub kind: AgentFieldKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<AgentChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub required: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentFieldKind {
    Text,
    Number,
    /// A whole number.
    Integer,
    Toggle,
    /// One of `choices`.
    Choice,
    /// Any of `choices`.
    Choices,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentFieldAnswer {
    pub title: String,
    pub answer: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAnswer {
    Accept,
    Decline,
    Cancel,
}

/// An agent from the configuration and whether it can run on this host.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentEntry {
    pub name: String,
    pub command: String,
    pub backend: AgentBackend,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
    pub state: AgentState,
    /// The program that runs, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    /// The copy is outpost's own, which `Remove` takes away again.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub managed: bool,
    /// The version that `Install` gets, when outpost installs this agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install: Option<String>,
    /// The command that installs it, for an agent that outpost does not.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub install_command: Vec<String>,
    /// It runs only in a trusted workspace.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub needs_trust: bool,
    /// Why the last install failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentState {
    Ready,
    Missing,
    Installing,
}

/// A file that the session's agent changed, with the changes that nobody kept
/// or undid yet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentReviewFile {
    /// Relative to the workspace's root.
    pub path: String,
    pub change: AgentChange,
    pub additions: u32,
    pub deletions: u32,
    pub hunks: Vec<AgentHunk>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentChange {
    Added,
    Modified,
    Deleted,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentHunk {
    /// Changes with the hunk, so that a stale one is refused.
    pub id: String,
    /// The first changed line in the file as it is now, from 1.
    pub line: u32,
    /// The hunk as a unified diff, its `@@` line first.
    pub patch: String,
}

/// What an agent request asks for (`{"type": "agent", "request": {"op": ...}}`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum AgentRequest {
    /// The configured agents and the state of each on this host.
    Catalog,
    /// Downloads the agent's program into outpost's own folder.
    Install { agent: String },
    /// Takes outpost's own copy away.
    Remove { agent: String },
    /// Runs the agent's own install command in a terminal.
    InstallInTerminal { agent: String },
    /// Connects an agent before its first message, so that its modes, models
    /// and commands are there to choose. The workspace must be trusted.
    Prepare {
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
    },
    /// Starts a session with its first message. `prepared` names the one that
    /// `Prepare` connected.
    Start {
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prepared: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        message: AgentMessage,
    },
    /// Sends a message, or queues it while a turn runs. `now` stops that turn
    /// and puts the message first.
    Send {
        id: String,
        message: AgentMessage,
        #[serde(default, skip_serializing_if = "crate::is_false")]
        now: bool,
    },
    /// Takes a message out of the queue and returns it.
    Unqueue { id: String, index: u32 },
    /// Sends the last message again after a turn that failed.
    Retry { id: String },
    /// Chooses a value of one of the session's options.
    Choose {
        id: String,
        option: String,
        value: String,
    },
    /// Signs in with one of the methods the agent offers. A method with a
    /// command runs in a terminal; the session goes on when it is done.
    SignIn { id: String, method: String },
    SignOut { id: String },
    /// Answers a question. `content` has a value for each field's id.
    Answer {
        id: String,
        request_id: String,
        action: AgentAnswer,
        #[serde(default, skip_serializing_if = "Value::is_null")]
        content: Value,
    },
    /// A copy of the conversation, as `AgentFork` makes, for another agent.
    HandOver { id: String, agent: String },
    Rename { id: String, title: String },
    /// The session's changes that are still to be kept or undone.
    Review { id: String },
    /// Keeps or undoes changes: one hunk, a file's, or all of them.
    Settle {
        id: String,
        keep: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hunk: Option<String>,
    },
    /// Puts the files back as they were before the message at `seq`. With
    /// `check` it only says which ones it would.
    Restore {
        id: String,
        seq: u64,
        #[serde(default, skip_serializing_if = "crate::is_false")]
        check: bool,
    },
}

/// The answer to an [`AgentRequest`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum AgentReply {
    Done,
    Catalog {
        agents: Vec<AgentEntry>,
    },
    Session {
        session: Box<AgentSessionInfo>,
    },
    /// The terminal to show.
    Terminal {
        id: String,
    },
    Message {
        message: AgentMessage,
    },
    Review {
        files: Vec<AgentReviewFile>,
    },
    Restored {
        /// The files put back.
        files: Vec<String>,
        /// Files left alone because they changed after the agent's turn.
        skipped: Vec<String>,
    },
}
