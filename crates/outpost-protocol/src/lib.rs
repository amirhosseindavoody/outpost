//! Wire types and bounded framing for the outpost client and daemon.

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::io::{self, Read, Write};

pub mod agentguide;
pub mod base64;
pub mod blockcli;
#[cfg(unix)]
pub mod local;
pub mod patch;
pub mod window;

pub const VERSION: u32 = 55;
/// Maximum `show_buffer` text, in bytes.
pub const MAX_CLIENT_SHOW_TEXT: usize = 1024 * 1024;
pub const MAX_FRAME: usize = 8 * 1024 * 1024;

fn default_true() -> bool {
    true
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    Hello {
        version: u32,
    },
    Open {
        path: String,
    },
    List {
        path: String,
    },
    /// Lists several folders in one round trip. A folder that cannot be
    /// listed carries its error instead of failing the whole request.
    ListMany {
        paths: Vec<String>,
    },
    /// One step on a large file: `doc` names a document `LargeOp::Open` returned (0 to open one).
    Large {
        #[serde(default)]
        doc: u64,
        op: LargeOp,
    },
    Read {
        path: String,
    },
    /// Stats a workspace file without opening it as text, and sniffs its first
    /// bytes: what a viewer needs to pick itself. A symlink is reported with its
    /// target, and a broken one does not fail.
    FsStat {
        path: String,
    },
    /// Reads `len` bytes of a file from `offset`, binary-safe, at most
    /// `FS_RANGE_LIMIT` at a time: the page a viewer shows.
    FsReadRange {
        path: String,
        offset: u64,
        len: u64,
    },
    /// The TCP ports that programs started in this workspace's terminals listen on.
    ListeningPorts,
    /// The questions the workspace's agent sessions are waiting on, such as
    /// permission requests. Every window and the CLI can answer one with
    /// `AgentPermission`; the first answer wins.
    PromptList,
    /// The files the workspace's agent sessions read or edited in the last
    /// 15 minutes, for the explorer's marks.
    AgentTouches,
    /// The paths selected in a window's explorer, workspace-relative. The files
    /// block's `selection` method returns the latest one.
    SelectionSet {
        paths: Vec<String>,
    },
    /// The block kinds a window serves itself (the editor, viewers, diffs,
    /// settings) and the instances it shows now. The daemon lists them beside
    /// its own blocks and sends calls on them to the window as `block_call`
    /// client commands. Each report replaces this connection's last one; they
    /// go away when the connection closes.
    WindowBlocks {
        kinds: Vec<BlockKindInfo>,
        blocks: Vec<BlockInstance>,
    },
    /// The members of a zip or tar archive in the workspace, folders included.
    ArchiveList {
        path: String,
    },
    /// Reads `len` bytes of archive member `member` from `offset`, at most
    /// `FS_RANGE_LIMIT` at a time; the reply is `fs_range` with the member's size.
    ArchiveRead {
        path: String,
        member: String,
        offset: u64,
        len: u64,
    },
    /// Copies archive member `member` to the new workspace file `dest`.
    ArchiveExtract {
        path: String,
        member: String,
        dest: String,
    },
    /// Writes bytes into a workspace file at `offset`, at most
    /// `FS_RANGE_LIMIT` at a time: how a file copied from another host
    /// arrives. `create` makes a new file (and the folders above it) and
    /// fails when one is there; otherwise the file must exist.
    FsWrite {
        path: String,
        offset: u64,
        #[serde(with = "base64")]
        data: Vec<u8>,
        #[serde(default, skip_serializing_if = "is_false")]
        create: bool,
    },
    /// The block kinds the daemon serves, each with its methods.
    BlockKinds,
    /// The packages of this host and the open workspace: what each one is,
    /// its block kinds, and why it can't run when it can't.
    PackageList,
    /// The block instances of the open workspace: its terminals, agent
    /// sessions and the workspace's own blocks.
    BlockList,
    /// One instance and the methods it takes, with their input and output
    /// JSON schemas.
    BlockDescribe {
        id: String,
    },
    /// Creates an instance of `kind` (a terminal, an agent session) from
    /// `args`, which follow the kind's `new` method's input schema.
    BlockNew {
        kind: String,
        #[serde(default)]
        args: serde_json::Value,
    },
    /// Calls `method` on instance `id` with `args` (an object that follows
    /// the method's input schema); the result follows its output schema.
    BlockCall {
        id: String,
        method: String,
        #[serde(default)]
        args: serde_json::Value,
    },
    /// Several `block_call`s in one round trip, run in order. Each gets its
    /// own result; one that fails doesn't stop the rest.
    BlockBatch {
        calls: Vec<BlockBatchCall>,
    },
    /// The workspace's events on `topics` (or `*`) after sequence `after`,
    /// waiting up to `wait_ms` (at most 60 000) for the first one.
    EventsPoll {
        #[serde(default)]
        after: u64,
        topics: Vec<String>,
        #[serde(default)]
        wait_ms: u32,
    },
    /// The open workspace's dock layout, as the last client saved it.
    LayoutGet,
    /// Saves the open workspace's dock layout, for every client to read.
    LayoutSet {
        layout: serde_json::Value,
    },
    ExplorerRename {
        from: String,
        to: String,
        #[serde(default, skip_serializing_if = "is_false")]
        overwrite: bool,
    },
    ExplorerDelete {
        path: String,
    },
    /// Creates an empty file, or a folder when `directory` is set.
    ExplorerCreate {
        path: String,
        #[serde(default, skip_serializing_if = "is_false")]
        directory: bool,
    },
    DaemonStatus,
    DaemonConfig,
    DaemonConfigUpdate {
        json: String,
    },
    DaemonReload,
    DaemonStop,
    /// Whether the coding agents on the daemon's host know how to use
    /// `outpost`, and, with `install` or `remove`, adds or takes out the skill
    /// and session hook that teach them (see `agentguide`).
    AgentSetup {
        action: AgentSetupAction,
    },
    WorkspaceConfig,
    WorkspaceConfigUpdate {
        json: String,
    },
    WorkspaceTrust,
    WorkspaceTrustSet {
        choice: TrustChoice,
    },
    GitStatus,
    GitDiff {
        path: String,
    },
    GitStage {
        path: String,
    },
    GitUnstage {
        path: String,
    },
    GitRevert {
        path: String,
    },
    GitRemoveUntracked {
        path: String,
    },
    GitCommit {
        message: String,
    },
    GitPull,
    GitPush,
    GitLog {
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        limit: Option<u16>,
    },
    GitGraph {
        #[serde(default)]
        limit: Option<u16>,
        #[serde(default)]
        skip: Option<u32>,
    },
    GitCommitShow {
        rev: String,
    },
    GitDiffBetween {
        path: String,
        #[serde(default)]
        base: Option<GitDiffRef>,
        #[serde(default)]
        target: Option<GitDiffRef>,
        #[serde(default)]
        context_path: Option<String>,
    },
    GitApplyHunk {
        path: String,
        patch: String,
        action: GitHunkAction,
    },
    GitConflictStages {
        path: String,
    },
    GitWorktreeList,
    GitWorktreeAdd {
        path: String,
        branch: String,
        create_branch: bool,
        #[serde(default)]
        base: Option<String>,
    },
    GitWorktreeRemove {
        path: String,
    },
    QuickOpen {
        query: String,
        limit: u16,
    },
    WorkspaceSearch {
        query: String,
        limit: u16,
    },
    WorkspaceSearchQuery {
        #[serde(default)]
        search_id: Option<String>,
        query: String,
        limit: u16,
        #[serde(default = "default_true")]
        case_sensitive: bool,
        #[serde(default)]
        whole_word: bool,
        #[serde(default)]
        regex: bool,
        #[serde(default)]
        include: Vec<String>,
        #[serde(default)]
        exclude: Vec<String>,
        #[serde(default = "default_true")]
        respect_ignore: bool,
    },
    WorkspaceSearchCancel {
        search_id: String,
    },
    WorkspaceReplacePreview {
        query: String,
        replacement: String,
        #[serde(default = "default_true")]
        case_sensitive: bool,
        #[serde(default)]
        whole_word: bool,
        #[serde(default)]
        regex: bool,
        #[serde(default)]
        include: Vec<String>,
        #[serde(default)]
        exclude: Vec<String>,
        #[serde(default = "default_true")]
        respect_ignore: bool,
        #[serde(default)]
        files: Option<Vec<String>>,
        #[serde(default)]
        known_revisions: Vec<BufferRevision>,
    },
    WorkspaceReplaceApply {
        proposal_id: String,
        #[serde(default)]
        known_revisions: Vec<BufferRevision>,
        #[serde(default)]
        files: Option<Vec<String>>,
    },
    WorkspaceReplaceCancel {
        proposal_id: String,
    },
    BufferOpen {
        path: String,
    },
    BufferDrafts,
    BufferEdit {
        path: String,
        revision: u64,
        text: String,
    },
    /// Replaces bytes `start..end` of the buffer's text at `revision` with
    /// `text`. `digest` is `patch::digest` of the text the client edited; the
    /// daemon refuses the patch when its text differs, and the client sends
    /// the whole text with `buffer_edit` instead.
    BufferPatch {
        path: String,
        revision: u64,
        start: u64,
        end: u64,
        text: String,
        digest: u64,
    },
    BufferSave {
        path: String,
        revision: u64,
    },
    BufferReloadAs {
        path: String,
        revision: u64,
        encoding: String,
    },
    BufferSetFormat {
        path: String,
        revision: u64,
        #[serde(default)]
        encoding: Option<String>,
        #[serde(default)]
        bom: Option<bool>,
        #[serde(default)]
        eol: Option<String>,
    },
    BufferRefresh {
        path: String,
        action: BufferRefreshAction,
        revision: Option<u64>,
    },
    LspRequest {
        path: String,
        language: String,
        revision: u64,
        feature: LspFeature,
        position: Option<LspPosition>,
    },
    LspResolve {
        uri: String,
    },
    LspResolveMany {
        uris: Vec<String>,
    },
    LspWorkspaceSymbols {
        query: String,
        #[serde(default)]
        language: Option<String>,
    },
    LspWorkspaceDiagnostics,
    LspPrepareRename {
        path: String,
        language: String,
        revision: u64,
        position: LspPosition,
    },
    LspRename {
        path: String,
        language: String,
        revision: u64,
        position: LspPosition,
        new_name: String,
    },
    LspCodeActions {
        path: String,
        language: String,
        revision: u64,
        start: LspPosition,
        end: LspPosition,
        #[serde(default)]
        diagnostics: Vec<serde_json::Value>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        only: Vec<String>,
    },
    LspCodeActionResolve {
        server: String,
        action: serde_json::Value,
    },
    LspExecuteCommand {
        server: String,
        command: String,
        #[serde(default)]
        arguments: Vec<serde_json::Value>,
        #[serde(default)]
        known_revisions: Vec<BufferRevision>,
    },
    LspWorkspaceEditPreview {
        #[serde(default)]
        title: Option<String>,
        edit: serde_json::Value,
        #[serde(default)]
        known_revisions: Vec<BufferRevision>,
    },
    LspWorkspaceEditApply {
        proposal_id: String,
        #[serde(default)]
        known_revisions: Vec<BufferRevision>,
    },
    LspWorkspaceEditCancel {
        proposal_id: String,
    },
    LspServerStatus,
    LspServerLogs {
        server: String,
        #[serde(default)]
        tail: Option<usize>,
    },
    LspServerControl {
        server: String,
        action: LspServerAction,
    },
    TerminalSpawn {
        rows: u16,
        cols: u16,
    },
    TerminalWrite {
        id: u32,
        #[serde(with = "base64")]
        data: Vec<u8>,
    },
    TerminalRead {
        id: u32,
    },
    TerminalExchange {
        id: u32,
        #[serde(with = "base64")]
        data: Vec<u8>,
        size: Option<TerminalSize>,
    },
    TerminalCwd {
        id: u32,
    },
    TerminalResolve {
        id: u32,
        path: String,
    },
    TerminalResize {
        id: u32,
        rows: u16,
        cols: u16,
    },
    TerminalClose {
        id: u32,
    },
    PtyList,
    PtySpawn {
        agent: Option<String>,
        size: TerminalSize,
    },
    PtyExchange {
        id: String,
        offset: u64,
        #[serde(with = "base64")]
        data: Vec<u8>,
        size: Option<TerminalSize>,
    },
    PtyResolve {
        id: String,
        path: String,
    },
    PtyClose {
        id: String,
    },
    /// Lists structured agent sessions for the open workspace.
    AgentList,
    /// Lists the structured agent sessions of every workspace on this
    /// daemon, grouped by workspace root. Sessions can still only be attached
    /// or changed from a connection that has their workspace open.
    AgentListAll,
    /// Checks commands against the daemon host's PATH.
    AgentCommands {
        commands: Vec<String>,
    },
    /// Starts a structured agent session and sends the first prompt.
    /// The agent keeps running in the daemon after this returns.
    AgentStart {
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
        /// Working folder inside the workspace. Omitted uses the workspace root.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        prompt: String,
        /// Overrides the backend chosen from the agent configuration.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        backend: Option<AgentBackend>,
    },
    /// Replays transcript events with `seq` greater than `after`.
    AgentAttach {
        id: String,
        #[serde(default)]
        after: u64,
    },
    /// Sends a follow-up prompt. The session must not be mid-turn.
    AgentPrompt {
        id: String,
        text: String,
    },
    /// Answers a pending permission request. `option_id` absent cancels it.
    AgentPermission {
        id: String,
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        option_id: Option<String>,
    },
    /// Cancels the current turn. The session stays in the daemon.
    AgentCancel {
        id: String,
    },
    /// Stops the agent process and drops the session.
    AgentClose {
        id: String,
    },
    /// Starts a new idle session that has a copy of this session's
    /// conversation. `before_seq` keeps only events before that sequence
    /// number, so a fork can start from an earlier user message. The next
    /// prompt runs a new agent process with the copied conversation as context.
    AgentFork {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        before_seq: Option<u64>,
    },
    /// Asks a question about this session in a separate side session. The side
    /// session sees a copy of the conversation, and its answer is never added
    /// to this session. A session keeps up to 8 side questions; a new one past
    /// that closes the oldest one that is not answering. Follow-ups go to the
    /// side session with `AgentPrompt`.
    AgentSideQuestion {
        id: String,
        text: String,
    },
    ClientCommandPost {
        #[serde(default)]
        root: Option<String>,
        command: ClientCommand,
    },
    ClientCommandPoll {
        after: u64,
    },
    ClientCommandDone {
        id: u64,
        #[serde(default)]
        result: Option<String>,
    },
    ClientCommandStatus {
        id: u64,
    },
    ListExtensions,
    SetExtensionEnabled {
        id: String,
        enabled: bool,
    },
    ReloadExtensions,
    RunExtensionCommand {
        extension: String,
        command: String,
    },
    RunExtensionSidebar {
        extension: String,
        sidebar: String,
    },
    /// Clone an extension from a Git URL into the user extensions folder.
    InstallExtension {
        url: String,
        /// A branch or tag; the default branch when absent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        git_ref: Option<String>,
        /// Replace an extension with the same id that was installed from a URL.
        #[serde(default)]
        update: bool,
    },
    /// Remove a user extension that was installed from a URL.
    UninstallExtension {
        id: String,
    },
    /// An extension's settings: values, and which secrets are set.
    ExtensionSettings {
        id: String,
    },
    /// Change settings: a value per key; a secret takes a string, or null to clear it.
    SetExtensionSettings {
        id: String,
        values: std::collections::BTreeMap<String, serde_json::Value>,
    },
    /// Switch this connection to a full-duplex event stream for the open
    /// workspace. After `stream_subscribed`, the client sends only the
    /// `stream_*` frames below, which get no reply, and the daemon pushes
    /// `stream_event` frames.
    StreamSubscribe,
    /// Push output of a workspace PTY from byte `offset`.
    StreamPtyAttach {
        id: String,
        offset: u64,
    },
    /// Stop pushing output of a workspace PTY.
    StreamPtyDetach {
        id: String,
    },
    /// Write input to a workspace PTY and apply an optional resize.
    StreamPtyInput {
        id: String,
        #[serde(with = "base64")]
        data: Vec<u8>,
        #[serde(default)]
        size: Option<TerminalSize>,
    },
    /// Claim and push client commands with an ID greater than `after`.
    StreamWatchCommands {
        after: u64,
    },
}

/// One event the daemon pushes on a subscribed stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StreamEvent {
    /// New output of an attached PTY. `offset` is the byte offset after
    /// `data`. `dropped` counts bytes that fell out of history before `data`.
    PtyOutput {
        id: String,
        #[serde(with = "base64")]
        data: Vec<u8>,
        offset: u64,
        dropped: u64,
        eof: bool,
        cwd: String,
    },
    /// An attach or an input for this PTY failed. The PTY is detached.
    PtyError { id: String, message: String },
    /// The set of workspace PTYs or their running state changed.
    PtysChanged { generation: u64 },
    /// One structured agent transcript event.
    AgentEvent { event: AgentEvent },
    /// A structured agent session was added, removed, or changed status.
    AgentsChanged { generation: u64 },
    /// A language server of this workspace sent a message, started, or
    /// stopped. The client refreshes diagnostics and server status.
    LspActivity { generation: u64 },
    /// The latest stage of a managed language server installation.
    LspInstall { status: LspInstallStatus },
    /// A package block started, stopped, or pushed a new view, title or
    /// activity. The client asks for the views it shows again (`view`).
    BlocksChanged { generation: u64 },
    /// Client commands claimed by this stream.
    ClientCommands { commands: Vec<QueuedClientCommand> },
    /// A stream frame the daemon could not use.
    Error { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspInstallStage {
    Downloading,
    Verifying,
    Extracting,
    Ready,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspInstallStatus {
    pub server: String,
    pub version: String,
    pub stage: LspInstallStage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// A command from the CLI for an open outpost window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientCommand {
    Open {
        path: String,
        #[serde(default)]
        line: Option<u32>,
        #[serde(default)]
        column: Option<u32>,
        #[serde(default)]
        wait: bool,
    },
    RunAction {
        action: String,
    },
    ShowBuffer {
        title: String,
        text: String,
    },
    /// A web link for the window to offer to open in the computer's browser:
    /// `outpost open https://…`, or a program that runs `$BROWSER`.
    OpenUrl {
        url: String,
    },
    /// A block for the window to show in its dock: `outpost block new …
    /// --show` or `--beside`. With `beside`, the window opens it in a group to
    /// the right of that block, when the window shows that block.
    ShowBlock {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        beside: Option<String>,
    },
    /// A call on a block the window serves (see `window_blocks`). The window
    /// finishes it with `client_command_done` and a JSON result:
    /// `{"ok":true,"value":…}` or `{"ok":false,"error":"…"}`.
    BlockCall {
        id: String,
        method: String,
        #[serde(default)]
        args: serde_json::Value,
    },
}

/// One queued command returned by `client_command_poll`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedClientCommand {
    pub id: u64,
    pub command: ClientCommand,
}

fn default_pty_status() -> PtyStatus {
    PtyStatus::Running
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrustChoice {
    Restricted,
    Trusted,
    Blocked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PtyStatus {
    Running,
    Exited,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PtySession {
    pub id: String,
    pub command: String,
    pub agent: Option<String>,
    #[serde(default = "default_pty_status")]
    pub status: PtyStatus,
    #[serde(default)]
    pub exit_code: Option<i32>,
    /// The last state its program reported with OSC 7501 (`idle`, `working`,
    /// `blocked`, `error` or `done`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity_message: Option<String>,
}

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BufferRefreshAction {
    Check,
    Reload,
    Keep,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalSize {
    pub rows: u16,
    pub cols: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspFeature {
    Diagnostics,
    Hover,
    Completion,
    SignatureHelp,
    Definition,
    References,
    Implementation,
    DocumentSymbols,
    WorkspaceSymbols,
    Rename,
    CodeActions,
    Formatting,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BufferRevision {
    pub path: String,
    pub revision: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceEditKind {
    Edit,
    Create,
    Rename,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceEditFilePreview {
    pub kind: WorkspaceEditKind,
    pub path: String,
    #[serde(default)]
    pub new_path: Option<String>,
    pub old_text: String,
    pub new_text: String,
    pub old_exists: bool,
    pub new_exists: bool,
    pub open_buffer: bool,
    pub dirty_before: bool,
    pub edit_count: u32,
}

fn default_encoding() -> String {
    "utf-8".into()
}

fn default_eol() -> String {
    "lf".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceEditBufferUpdate {
    pub path: String,
    #[serde(default)]
    pub old_path: Option<String>,
    pub text: String,
    pub revision: u64,
    pub dirty: bool,
    pub conflict: bool,
    pub exists: bool,
    pub deleted: bool,
    #[serde(default = "default_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub bom: bool,
    #[serde(default = "default_eol")]
    pub eol: String,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub lossy: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspPosition {
    pub line: u32,
    pub character: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspDiagnosticReport {
    pub path: String,
    pub server: String,
    pub revision: Option<u64>,
    pub items: serde_json::Value,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspServerResult {
    pub name: String,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspServerState {
    Stopped,
    Running,
    Restarting,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspServerAction {
    Start,
    Stop,
    Restart,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspServerInfo {
    pub name: String,
    pub command: String,
    pub languages: Vec<String>,
    pub features: Vec<LspFeature>,
    pub state: LspServerState,
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub progress: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install: Option<LspInstallStatus>,
    pub log_count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspLogEntry {
    pub timestamp_secs: u64,
    pub source: String,
    pub level: String,
    pub message: String,
}

/// The most `FsReadRange` returns in one reply.
pub const FS_RANGE_LIMIT: u64 = 1024 * 1024;

/// How far `FsStat` reads into a file to tell what it holds.
pub const FS_SNIFF_BYTES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FsKind {
    File,
    Directory,
    /// A symlink whose target is missing.
    BrokenLink,
    Other,
}

/// What a file's first bytes hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentKind {
    Empty,
    Text,
    Image,
    Archive,
    Binary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FsStat {
    pub path: String,
    pub kind: FsKind,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_ms: Option<u64>,
    /// Where the path points, when it is a symlink.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symlink_target: Option<String>,
    pub content: ContentKind,
    /// The MIME type the magic bytes name (`image/png`, `application/zip`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    /// For text: `utf-8`, `utf-16le` or `utf-16be`, from a BOM or the bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    /// For text: whether it holds terminal escape codes (ESC bytes).
    #[serde(default, skip_serializing_if = "is_false")]
    pub escapes: bool,
}

/// A kind of block the daemon serves, as `block_kinds` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockKindInfo {
    pub kind: String,
    pub title: String,
    pub description: String,
    /// Whether `block_new` makes instances of it.
    pub creatable: bool,
    pub methods: Vec<BlockMethod>,
    /// Served by an open window rather than the daemon: its calls go to the
    /// window that shows the workspace.
    #[serde(default, skip_serializing_if = "is_false")]
    pub window: bool,
}

/// A method of a block kind: what it does and the JSON schemas of its
/// arguments and its result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockMethod {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    pub output_schema: serde_json::Value,
}

/// One call of a `block_batch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockBatchCall {
    pub id: String,
    pub method: String,
    #[serde(default)]
    pub args: serde_json::Value,
}

/// What one call of a `block_batch` returned, or why it failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockBatchResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// One event of the workspace's bus (see `events_poll`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BusEvent {
    pub seq: u64,
    pub topic: String,
    pub data: serde_json::Value,
    pub at_ms: u64,
}

/// A package found on the host (see `package_list`). `error` says why its
/// manifest can't be used; `missing` lists the requirements the host can't
/// meet. Its blocks run only when both are empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    /// `workspace` or `user`.
    pub source: String,
    pub path: String,
    pub kinds: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
}

/// One block instance: `<kind>:<key>`, a title, and what it is doing
/// (idle, working, blocked, error or done) when it knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockInstance {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<String>,
}

/// What `bytes`, the start of a file, holds, and the MIME type and encoding
/// the bytes name. Magic bytes win over the file name, so a `.txt` that is a
/// JPEG is an image.
pub fn sniff(bytes: &[u8]) -> (ContentKind, Option<&'static str>, Option<&'static str>) {
    if bytes.is_empty() {
        return (ContentKind::Empty, None, None);
    }
    const MAGIC: &[(&[u8], ContentKind, &str)] = &[
        (b"\x89PNG\r\n\x1a\n", ContentKind::Image, "image/png"),
        (b"\xff\xd8\xff", ContentKind::Image, "image/jpeg"),
        (b"GIF87a", ContentKind::Image, "image/gif"),
        (b"GIF89a", ContentKind::Image, "image/gif"),
        (b"BM", ContentKind::Image, "image/bmp"),
        (b"\x00\x00\x01\x00", ContentKind::Image, "image/x-icon"),
        (b"PK\x03\x04", ContentKind::Archive, "application/zip"),
        (b"PK\x05\x06", ContentKind::Archive, "application/zip"),
        (b"\x1f\x8b", ContentKind::Archive, "application/gzip"),
        (b"BZh", ContentKind::Archive, "application/x-bzip2"),
        (b"\xfd7zXZ\x00", ContentKind::Archive, "application/x-xz"),
        (
            b"7z\xbc\xaf\x27\x1c",
            ContentKind::Archive,
            "application/x-7z-compressed",
        ),
        (b"%PDF-", ContentKind::Binary, "application/pdf"),
        (b"\x7fELF", ContentKind::Binary, "application/x-elf"),
        (b"\x00asm", ContentKind::Binary, "application/wasm"),
    ];
    for (magic, kind, mime) in MAGIC {
        if bytes.starts_with(magic) {
            return (*kind, Some(mime), None);
        }
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return (ContentKind::Image, Some("image/webp"), None);
    }
    if bytes.len() > 262 && &bytes[257..262] == b"ustar" {
        return (ContentKind::Archive, Some("application/x-tar"), None);
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        return (ContentKind::Text, Some("text/plain"), Some("utf-16le"));
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        return (ContentKind::Text, Some("text/plain"), Some("utf-16be"));
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
    let trimmed = head.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && head.contains("<svg")) {
        return (ContentKind::Image, Some("image/svg+xml"), Some("utf-8"));
    }
    if bytes.contains(&0) {
        return (ContentKind::Binary, None, None);
    }
    // Text is valid UTF-8 apart from a character cut at the end of the sample;
    // a few stray control bytes (not tab, newline, carriage return, form feed
    // or escape) make it binary.
    let valid = match std::str::from_utf8(bytes) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none() && error.valid_up_to() + 4 > bytes.len(),
    };
    let controls = bytes
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b))
        .count();
    if valid && controls * 100 <= bytes.len() {
        (ContentKind::Text, Some("text/plain"), Some("utf-8"))
    } else {
        (ContentKind::Binary, None, None)
    }
}

/// A question an agent session waits on: its permission request and the
/// answers it offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingPrompt {
    /// The agent session.
    pub session: String,
    pub agent: String,
    pub session_title: String,
    pub request_id: String,
    pub title: String,
    pub options: Vec<AgentPermissionOption>,
}

/// A port a terminal's program listens on: a dev server to open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListeningPort {
    pub port: u16,
    /// The address it listens on: `127.0.0.1`, `0.0.0.0`, `::`…
    pub address: String,
    pub pid: u32,
    /// The program's name.
    pub command: String,
    /// The workspace PTY whose shell started it.
    pub pty: String,
}

/// One member of an archive: its cleaned path, a file or a folder, and its
/// uncompressed size.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchiveEntry {
    pub path: String,
    pub kind: EntryKind,
    pub size: u64,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    pub kind: EntryKind,
    /// True when a gitignore rule matches this entry.
    #[serde(default, skip_serializing_if = "is_false")]
    pub ignored: bool,
}

/// A step on a large file. Offsets are bytes of the document as edited so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LargeOp {
    /// Opens a file of any size, reading nothing yet.
    Open {
        path: String,
    },
    /// Reads at most `limit` bytes from `offset`, ending at a line end unless the file
    /// ends first; with `backward`, the bytes before `offset`, starting at a line start.
    Read {
        offset: u64,
        limit: u64,
        #[serde(default, skip_serializing_if = "is_false")]
        backward: bool,
    },
    /// Replaces bytes `[offset, end)` with `text`, and journals the edit.
    Edit {
        offset: u64,
        end: u64,
        text: String,
    },
    /// Writes the document through a temporary file when the file on disk is unchanged.
    Save,
    /// Applies the journaled edits of an earlier session.
    Recover,
    /// Drops the journaled edits.
    Discard,
    /// Counts lines through the next stretch of the document.
    Index,
    /// The line (from 0) that `offset` is on, once the count has passed it.
    LineOf {
        offset: u64,
    },
    /// Where line `line` (from 0) starts, once the count has passed it.
    LineStart {
        line: u64,
    },
    /// Looks for `query` from `from` through the next stretch of the document.
    Search {
        query: String,
        from: u64,
        #[serde(default, skip_serializing_if = "is_false")]
        ignore_case: bool,
    },
    Close,
}

/// Bytes a `LargeOp::Read` returned: `[offset, end)` of the document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LargeText {
    pub offset: u64,
    pub end: u64,
    pub text: String,
    /// The bytes were not UTF-8, so `text` is not them: do not edit.
    #[serde(default, skip_serializing_if = "is_false")]
    pub lossy: bool,
}

/// The state of a large document, and the answer to the step that asked.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LargeInfo {
    pub path: String,
    pub size: u64,
    /// Edits not saved yet.
    #[serde(default, skip_serializing_if = "is_false")]
    pub dirty: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub read_only: bool,
    /// Edits of an earlier session that `Recover` can apply.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub recoverable: u32,
    /// The journal is for a file that has changed since: `Discard` drops it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub stale_journal: bool,
    /// How far lines are counted, in bytes.
    pub indexed: u64,
    /// The number of lines, once they are all counted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<LargeText>,
    /// `LineOf`'s answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
    /// `LineStart`'s answer, or where `Search` found the query.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    /// Where an unfinished `Search` goes on from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<u64>,
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

/// One folder of a `list_many` reply: its entries, or why it could not be listed.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<Entry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchMatch {
    pub path: String,
    pub line: u64,
    pub column: u64,
    pub snippet: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceSearchMatch {
    pub path: String,
    pub line: u64,
    pub column: u64,
    pub match_len: u64,
    pub snippet: String,
    #[serde(default)]
    pub open_buffer: bool,
    #[serde(default)]
    pub dirty: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Directory,
    File,
    Other,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitEntry {
    pub path: String,
    pub staged: char,
    pub unstaged: char,
    pub original_path: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitDiffRef {
    Worktree,
    Index,
    Commit { rev: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GitHunkAction {
    Stage,
    Unstage,
    Revert,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitLogEntry {
    pub sha: String,
    pub short_sha: String,
    pub summary: String,
    pub author: String,
    pub date_unix: i64,
    #[serde(default)]
    pub refs: Vec<String>,
}

/// One history row: the commit's column and the strokes drawn on that row.
///
/// `lane` is the column of this commit's dot. `lanes` are ordered by column,
/// then by `kind`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitGraphRow {
    pub sha: String,
    pub short_sha: String,
    pub summary: String,
    pub author: String,
    pub date_unix: i64,
    #[serde(default)]
    pub refs: Vec<String>,
    #[serde(default)]
    pub parents: Vec<String>,
    pub lane: u16,
    pub lanes: Vec<GitGraphLane>,
}

/// One stroke on a history row.
///
/// `kind` matches the lane layout:
/// `pass` (vertical line continues through this row),
/// `start` (line begins at this row and goes down),
/// `end` (line coming from above ends at the dot),
/// `merge_in` (another lane from above converges into the dot),
/// `fork_out` (connector from the dot to an extra parent's column).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitGraphLane {
    pub column: u16,
    pub color: u16,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitWorktree {
    pub path: String,
    pub head: String,
    pub branch: Option<String>,
    pub is_main: bool,
    pub is_current: bool,
    pub locked: bool,
    pub prunable: bool,
    pub dirty: u32,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitCommitFile {
    pub path: String,
    pub status: String,
    #[serde(default)]
    pub original_path: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionSource {
    Workspace,
    User,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionOutputMode {
    Buffer,
    Terminal,
    None,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionCommand {
    pub id: String,
    pub title: String,
    pub run: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub output: ExtensionOutputMode,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionHighlighter {
    pub id: String,
    pub pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub color: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionSidebar {
    pub id: String,
    pub title: String,
    pub run: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionLanguage {
    pub id: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub filenames: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "mapsTo")]
    pub maps_to: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionContributes {
    #[serde(default)]
    pub commands: Vec<ExtensionCommand>,
    #[serde(default)]
    pub highlighters: Vec<ExtensionHighlighter>,
    #[serde(default)]
    pub sidebar: Vec<ExtensionSidebar>,
    #[serde(default)]
    pub languages: Vec<ExtensionLanguage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<ExtensionBlock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub openers: Vec<ExtensionOpener>,
    /// Settings the user fills in; the extension's programs get them as
    /// `OUTPOST_SETTING_<KEY>` environment variables.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<ExtensionSetting>,
    /// Keys that run one of the extension's commands in the window.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keybindings: Vec<ExtensionKeybinding>,
    /// Programs the daemon runs when something happens in the workspace.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub events: Vec<ExtensionEventHandler>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionKeybinding {
    /// Such as `mod+shift+n` or `f6`.
    pub key: String,
    /// The id of one of the extension's commands.
    pub command: String,
}

/// Runs `run` in the workspace root with the event as JSON on stdin
/// (`{"event", ...}`), for each event named in `on`: `agent_status`,
/// `terminal_activity`, `terminal_exit` or `file_saved`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionEventHandler {
    pub id: String,
    pub on: Vec<String>,
    pub run: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionSetting {
    pub key: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// `text`, `switch` or `secret`.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
}

/// A block kind an extension adds: a program the daemon runs for each call,
/// with the call as JSON on stdin (`{"method", "args"}`) and the result as
/// JSON on stdout. `render` draws it: a `form` tree of widgets, or `tui`
/// text with escape sequences for a terminal surface. Only in trusted
/// workspaces.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionBlock {
    pub id: String,
    pub title: String,
    pub run: Vec<String>,
    /// `form` or `tui`.
    pub view: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub methods: Vec<ExtensionBlockMethod>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionBlockMethod {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<serde_json::Value>,
}

/// Opens files in one of the extension's blocks: by extension or glob, with
/// a priority against the built-in openers (the text editor is 0).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionOpener {
    pub id: String,
    pub title: String,
    /// The id of a block in the same extension.
    pub block: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub globs: Vec<String>,
    #[serde(default)]
    pub priority: i32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub source: ExtensionSource,
    pub enabled: bool,
    pub trusted_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub contributes: ExtensionContributes,
    /// The Git URL a user extension was installed from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_from: Option<String>,
    /// What the extension needs: `protocol:<n>`, `program:<name>` and
    /// `os:<name>`, which the daemon checks, and `client:<feature>`, which
    /// the window checks.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<String>,
    /// The requirements the daemon can't meet. The extension doesn't run
    /// while any is missing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Response {
    Hello {
        version: u32,
    },
    Opened {
        root: String,
    },
    WorkspaceTrust {
        choice: TrustChoice,
        environment: String,
        environment_path: Option<String>,
        applied: bool,
    },
    Listed {
        entries: Vec<Entry>,
    },
    ListedMany {
        listings: Vec<Listing>,
    },
    Large {
        doc: u64,
        info: LargeInfo,
    },
    File {
        text: String,
    },
    FsStat(FsStat),
    BlockKinds {
        kinds: Vec<BlockKindInfo>,
    },
    Packages {
        packages: Vec<PackageInfo>,
    },
    BlockResults {
        results: Vec<BlockBatchResult>,
    },
    BusEvents {
        events: Vec<BusEvent>,
        /// The last sequence number now; poll again after it.
        last: u64,
    },
    Blocks {
        blocks: Vec<BlockInstance>,
    },
    BlockDescription {
        block: BlockInstance,
        methods: Vec<BlockMethod>,
    },
    BlockResult {
        value: serde_json::Value,
    },
    Layout {
        layout: Option<serde_json::Value>,
    },
    Ports {
        ports: Vec<ListeningPort>,
    },
    Prompts {
        prompts: Vec<PendingPrompt>,
    },
    AgentTouches {
        /// The daemon's clock, so a client can tell how old each touch is.
        now_ms: u64,
        touches: Vec<AgentTouch>,
        /// The sessions the touches name, with their status, so a window
        /// can badge folders without loading the session list.
        #[serde(default)]
        sessions: Vec<AgentTouchSession>,
    },
    ArchiveEntries {
        entries: Vec<ArchiveEntry>,
        /// The listing stopped at its limit of members.
        truncated: bool,
    },
    FsRange {
        offset: u64,
        #[serde(with = "base64")]
        data: Vec<u8>,
        /// The file's size when it was read.
        size: u64,
        eof: bool,
    },
    DaemonStatus {
        pid: u32,
        version: String,
        protocol_version: u32,
        uptime_secs: u64,
        active_sessions: u32,
        config_path: Option<String>,
    },
    DaemonConfig {
        path: Option<String>,
        json: String,
    },
    /// The agents' setup on the daemon's host, and what the request changed.
    AgentSetup {
        agents: Vec<AgentSetupEntry>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        changed: Vec<String>,
    },
    WorkspaceConfig {
        path: String,
        json: String,
    },
    GitStatus {
        repo: bool,
        branch: String,
        entries: Vec<GitEntry>,
    },
    GitDiff {
        path: String,
        old_text: String,
        new_text: String,
        old_exists: bool,
        new_exists: bool,
        binary: bool,
        truncated: bool,
    },
    GitOp {
        summary: String,
    },
    GitLog {
        entries: Vec<GitLogEntry>,
        has_more: bool,
    },
    GitGraph {
        rows: Vec<GitGraphRow>,
        has_more: bool,
    },
    GitCommitDetails {
        commit: GitLogEntry,
        message: String,
        files: Vec<GitCommitFile>,
    },
    GitConflictContents {
        path: String,
        conflicted: bool,
        base: Option<String>,
        current: Option<String>,
        incoming: Option<String>,
        binary: bool,
        truncated: bool,
    },
    GitWorktrees {
        worktrees: Vec<GitWorktree>,
    },
    QuickOpenResults {
        paths: Vec<String>,
        truncated: bool,
    },
    WorkspaceSearchResults {
        matches: Vec<SearchMatch>,
        truncated: bool,
    },
    WorkspaceSearchQueryResults {
        search_id: Option<String>,
        matches: Vec<WorkspaceSearchMatch>,
        truncated: bool,
        canceled: bool,
    },
    WorkspaceReplacePreviewed {
        proposal_id: String,
        files: Vec<WorkspaceEditFilePreview>,
        total_matches: u32,
        truncated: bool,
    },
    WorkspaceReplaceApplied {
        proposal_id: String,
        applied_files: Vec<String>,
        buffers: Vec<WorkspaceEditBufferUpdate>,
    },
    Buffer {
        path: String,
        text: String,
        revision: u64,
        dirty: bool,
        conflict: bool,
        exists: bool,
        #[serde(default = "default_encoding")]
        encoding: String,
        #[serde(default)]
        bom: bool,
        #[serde(default = "default_eol")]
        eol: String,
        #[serde(default)]
        read_only: bool,
        #[serde(default)]
        lossy: bool,
    },
    /// The answer to `buffer_patch`: `buffer` without the text, which the
    /// client already has.
    BufferPatched {
        path: String,
        revision: u64,
        dirty: bool,
        conflict: bool,
        exists: bool,
        encoding: String,
        bom: bool,
        eol: String,
        read_only: bool,
        lossy: bool,
    },
    BufferDrafts {
        paths: Vec<String>,
    },
    LspResolved {
        path: String,
    },
    LspResolvedMany {
        paths: Vec<Option<String>>,
    },
    LspWorkspaceDiagnostics {
        reports: Vec<LspDiagnosticReport>,
    },
    LspWorkspaceSymbolResults {
        servers: Vec<LspServerResult>,
    },
    LspResult {
        revision: u64,
        servers: Vec<LspServerResult>,
    },
    LspServerStatuses {
        servers: Vec<LspServerInfo>,
    },
    LspServerLogEntries {
        server: String,
        entries: Vec<LspLogEntry>,
    },
    LspPrepareRenameResult {
        can_rename: bool,
        range: Option<serde_json::Value>,
        placeholder: Option<String>,
        fallback: bool,
        error: Option<String>,
    },
    LspCodeActionResolved {
        server: String,
        action: serde_json::Value,
    },
    LspCommandExecuted {
        result: serde_json::Value,
        applied_files: Vec<String>,
        buffers: Vec<WorkspaceEditBufferUpdate>,
    },
    LspWorkspaceEditPreviewed {
        proposal_id: String,
        title: String,
        files: Vec<WorkspaceEditFilePreview>,
    },
    LspWorkspaceEditApplied {
        proposal_id: String,
        applied_files: Vec<String>,
        buffers: Vec<WorkspaceEditBufferUpdate>,
    },
    TerminalSpawned {
        id: u32,
        shell: String,
    },
    TerminalOutput {
        #[serde(with = "base64")]
        data: Vec<u8>,
        dropped: u64,
        eof: bool,
    },
    TerminalUpdate {
        #[serde(with = "base64")]
        data: Vec<u8>,
        dropped: u64,
        eof: bool,
        cwd: String,
    },
    TerminalCwd {
        path: String,
    },
    TerminalResolved {
        path: String,
    },
    PtyList {
        sessions: Vec<PtySession>,
    },
    PtySpawned {
        session: PtySession,
    },
    PtyUpdate {
        #[serde(with = "base64")]
        data: Vec<u8>,
        offset: u64,
        dropped: u64,
        eof: bool,
        cwd: String,
    },
    AgentList {
        sessions: Vec<AgentSessionInfo>,
    },
    AgentListAll {
        workspaces: Vec<AgentWorkspaceSessions>,
    },
    AgentCommands {
        found: Vec<String>,
    },
    AgentStarted {
        session: AgentSessionInfo,
    },
    AgentAttached {
        session: AgentSessionInfo,
        events: Vec<AgentEvent>,
    },
    AgentUpdated {
        session: AgentSessionInfo,
    },
    ClientCommandQueued {
        id: u64,
    },
    ClientCommands {
        commands: Vec<QueuedClientCommand>,
    },
    ClientCommandState {
        done: bool,
        claimed: bool,
        #[serde(default)]
        result: Option<String>,
    },
    Extensions {
        entries: Vec<ExtensionEntry>,
    },
    ExtensionSettings {
        id: String,
        /// Values of the settings that aren't secrets, defaults included.
        values: std::collections::BTreeMap<String, serde_json::Value>,
        /// The keys of secrets that have a value.
        #[serde(default)]
        secrets_set: Vec<String>,
    },
    ExtensionRun {
        exit_code: i32,
        stdout: String,
        stderr: String,
    },
    Ok,
    Error {
        message: String,
    },
    StreamSubscribed,
    StreamEvent {
        event: StreamEvent,
    },
}

/// Returns None only for EOF at a frame boundary.
pub fn read_frame<T: DeserializeOwned>(mut reader: impl Read) -> io::Result<Option<T>> {
    let mut header = [0; 4];
    if reader.read(&mut header[..1])? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut header[1..])?;
    let len = u32::from_be_bytes(header) as usize;
    if len == 0 || len > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid frame length",
        ));
    }
    let mut data = vec![0; len];
    reader.read_exact(&mut data)?;
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(io::Error::other)
}

pub fn write_frame<T: Serialize>(mut writer: impl Write, message: &T) -> io::Result<()> {
    let data = serde_json::to_vec(message).map_err(io::Error::other)?;
    if data.len() > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame is too large",
        ));
    }
    writer.write_all(&(data.len() as u32).to_be_bytes())?;
    writer.write_all(&data)?;
    writer.flush()
}

/// What an `AgentSetup` request does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSetupAction {
    Status,
    Install,
    Remove,
}

/// A file an agent session read or edited.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentTouch {
    /// Relative to the workspace root.
    pub path: String,
    pub session: String,
    pub kind: AgentTouchKind,
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentTouchSession {
    pub id: String,
    pub title: String,
    pub status: AgentStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTouchKind {
    Read,
    Edited,
}

/// One place where agents look for outpost's skill and session hook.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSetupEntry {
    /// The agents this place serves, such as "Claude Code".
    pub name: String,
    /// Whether the agent's own folder (`~/.claude`, `~/.codex`) exists.
    pub present: bool,
    pub skill_path: String,
    pub skill: bool,
    /// The settings file the session hook goes in, when the agent has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hook: Option<bool>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniff_reads_magic_bytes_and_text() {
        assert_eq!(sniff(b"").0, ContentKind::Empty);
        assert_eq!(
            sniff(b"\x89PNG\r\n\x1a\nrest"),
            (ContentKind::Image, Some("image/png"), None)
        );
        assert_eq!(sniff(b"PK\x03\x04zip").0, ContentKind::Archive);
        assert_eq!(
            sniff(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>").0,
            ContentKind::Image
        );
        assert_eq!(
            sniff("plain text, caf\u{e9}\n".as_bytes()).0,
            ContentKind::Text
        );
        assert_eq!(sniff(b"\xff\xfeh\x00i\x00").2, Some("utf-16le"));
        assert_eq!(sniff(b"abc\x00def").0, ContentKind::Binary);
        // A multi-byte character cut at the end of the sample is still text.
        assert_eq!(sniff(&"\u{e9}".as_bytes()[..1]).0, ContentKind::Text);
        let mut tar = vec![b'a'; 300];
        tar[257..262].copy_from_slice(b"ustar");
        assert_eq!(sniff(&tar).0, ContentKind::Archive);
    }

    #[test]
    fn requests_and_responses_round_trip_in_order() {
        let requests = [
            Request::Hello { version: VERSION },
            Request::Open {
                path: "café project".into(),
            },
            Request::LspRequest {
                path: "src/main.py".into(),
                language: "python".into(),
                revision: 3,
                feature: LspFeature::SignatureHelp,
                position: Some(LspPosition {
                    line: 2,
                    character: 8,
                }),
            },
            Request::LspResolveMany {
                uris: vec!["file:///home/dev/project/src/main.py".into()],
            },
            Request::LspWorkspaceSymbols {
                query: "greet".into(),
                language: Some("python".into()),
            },
            Request::LspWorkspaceDiagnostics,
            Request::LspPrepareRename {
                path: "src/main.py".into(),
                language: "python".into(),
                revision: 2,
                position: LspPosition {
                    line: 1,
                    character: 4,
                },
            },
            Request::LspRename {
                path: "src/main.py".into(),
                language: "python".into(),
                revision: 2,
                position: LspPosition {
                    line: 1,
                    character: 4,
                },
                new_name: "hello".into(),
            },
            Request::LspCodeActions {
                path: "src/main.py".into(),
                language: "python".into(),
                revision: 2,
                start: LspPosition {
                    line: 1,
                    character: 0,
                },
                end: LspPosition {
                    line: 1,
                    character: 8,
                },
                diagnostics: vec![serde_json::json!({"message": "unused"})],
                only: vec!["source.organizeImports".into()],
            },
            Request::LspCodeActionResolve {
                server: "ty".into(),
                action: serde_json::json!({"title": "Fix import"}),
            },
            Request::LspExecuteCommand {
                server: "ty".into(),
                command: "ty.organizeImports".into(),
                arguments: vec![serde_json::json!("file:///home/dev/project/src/main.py")],
                known_revisions: vec![BufferRevision {
                    path: "src/main.py".into(),
                    revision: 2,
                }],
            },
            Request::LspWorkspaceEditPreview {
                title: Some("Rename symbol".into()),
                edit: serde_json::json!({"changes": {}}),
                known_revisions: vec![BufferRevision {
                    path: "src/main.py".into(),
                    revision: 2,
                }],
            },
            Request::LspWorkspaceEditApply {
                proposal_id: "edit-1".into(),
                known_revisions: vec![BufferRevision {
                    path: "src/main.py".into(),
                    revision: 2,
                }],
            },
            Request::LspWorkspaceEditCancel {
                proposal_id: "edit-1".into(),
            },
            Request::LspServerStatus,
            Request::LspServerLogs {
                server: "ty".into(),
                tail: Some(50),
            },
            Request::LspServerControl {
                server: "ty".into(),
                action: LspServerAction::Restart,
            },
            Request::TerminalWrite {
                id: 42,
                data: vec![0, 27, 255],
            },
            Request::GitStatus,
            Request::GitDiff {
                path: "src/main.rs".into(),
            },
            Request::GitRevert {
                path: "src/main.rs".into(),
            },
            Request::GitPull,
            Request::GitPush,
            Request::GitLog {
                path: Some("src/main.rs".into()),
                limit: Some(50),
            },
            Request::GitGraph {
                limit: Some(200),
                skip: Some(0),
            },
            Request::GitCommitShow { rev: "HEAD".into() },
            Request::GitDiffBetween {
                path: "src/main.rs".into(),
                base: Some(GitDiffRef::Commit {
                    rev: "HEAD~1".into(),
                }),
                target: Some(GitDiffRef::Worktree),
                context_path: Some("src/old.rs".into()),
            },
            Request::GitApplyHunk {
                path: "src/main.rs".into(),
                patch: "--- a/src/main.rs\n+++ b/src/main.rs\n@@ -1 +1 @@\n-a\n+b\n".into(),
                action: GitHunkAction::Stage,
            },
            Request::GitConflictStages {
                path: "src/main.rs".into(),
            },
            Request::GitWorktreeList,
            Request::GitWorktreeAdd {
                path: "../feature".into(),
                branch: "feature".into(),
                create_branch: true,
                base: Some("main".into()),
            },
            Request::GitWorktreeRemove {
                path: "../feature".into(),
            },
            Request::DaemonConfig,
            Request::DaemonConfigUpdate {
                json: "{\"terminal\":{}}".into(),
            },
            Request::DaemonReload,
            Request::AgentSetup {
                action: AgentSetupAction::Install,
            },
            Request::AgentTouches,
            Request::SelectionSet {
                paths: vec!["src/main.rs".into()],
            },
            Request::WindowBlocks {
                kinds: vec![BlockKindInfo {
                    kind: "editor".into(),
                    title: "Editor".into(),
                    description: "A text buffer.".into(),
                    creatable: false,
                    methods: Vec::new(),
                    window: true,
                }],
                blocks: vec![BlockInstance {
                    id: "editor:src/main.rs".into(),
                    kind: "editor".into(),
                    title: "main.rs".into(),
                    activity: None,
                }],
            },
            Request::DaemonStatus,
            Request::DaemonStop,
            Request::WorkspaceConfig,
            Request::WorkspaceConfigUpdate {
                json: "{\"editor\":{\"wordWrap\":true}}".into(),
            },
            Request::WorkspaceSearchQuery {
                search_id: Some("ws-1".into()),
                query: "needle".into(),
                limit: 50,
                case_sensitive: false,
                whole_word: true,
                regex: false,
                include: vec!["src/**".into()],
                exclude: vec!["*.lock".into()],
                respect_ignore: true,
            },
            Request::WorkspaceSearchCancel {
                search_id: "ws-1".into(),
            },
            Request::WorkspaceReplacePreview {
                query: "foo_(\\d+)".into(),
                replacement: "bar_$1".into(),
                case_sensitive: true,
                whole_word: false,
                regex: true,
                include: vec!["*.rs".into()],
                exclude: vec![],
                respect_ignore: true,
                files: Some(vec!["src/main.rs".into()]),
                known_revisions: vec![BufferRevision {
                    path: "src/main.rs".into(),
                    revision: 1,
                }],
            },
            Request::WorkspaceReplaceApply {
                proposal_id: "edit-2".into(),
                known_revisions: vec![BufferRevision {
                    path: "src/main.rs".into(),
                    revision: 1,
                }],
                files: Some(vec!["src/main.rs".into()]),
            },
            Request::WorkspaceReplaceCancel {
                proposal_id: "edit-2".into(),
            },
            Request::WorkspaceTrust,
            Request::WorkspaceTrustSet {
                choice: TrustChoice::Trusted,
            },
            Request::ClientCommandPost {
                root: None,
                command: ClientCommand::Open {
                    path: "/home/dev/project/src/main.rs".into(),
                    line: Some(12),
                    column: Some(4),
                    wait: true,
                },
            },
            Request::ClientCommandPost {
                root: Some("/home/dev/project".into()),
                command: ClientCommand::RunAction {
                    action: "workbench.action.files.save".into(),
                },
            },
            Request::ClientCommandPost {
                root: None,
                command: ClientCommand::ShowBuffer {
                    title: "Note".into(),
                    text: "hello".into(),
                },
            },
            Request::ClientCommandPost {
                root: None,
                command: ClientCommand::OpenUrl {
                    url: "https://example.com/oauth".into(),
                },
            },
            Request::ClientCommandPoll { after: 3 },
            Request::ClientCommandDone {
                id: 7,
                result: Some("closed".into()),
            },
            Request::ClientCommandStatus { id: 7 },
            Request::ListExtensions,
            Request::SetExtensionEnabled {
                id: "user.tools".into(),
                enabled: false,
            },
            Request::ReloadExtensions,
            Request::RunExtensionCommand {
                extension: "user.tools".into(),
                command: "echo".into(),
            },
            Request::InstallExtension {
                url: "https://example.com/notes.git".into(),
                git_ref: Some("v1".into()),
                update: false,
            },
            Request::UninstallExtension { id: "notes".into() },
            Request::ExtensionSettings { id: "notes".into() },
            Request::SetExtensionSettings {
                id: "notes".into(),
                values: [("token".to_owned(), serde_json::Value::Null)].into(),
            },
            Request::RunExtensionSidebar {
                extension: "user.tools".into(),
                sidebar: "items".into(),
            },
            Request::AgentList,
            Request::AgentListAll,
            Request::AgentStart {
                agent: "Cursor Agent".into(),
                model: Some("composer".into()),
                cwd: Some("src".into()),
                prompt: "Explain main".into(),
                backend: Some(AgentBackend::Acp),
            },
            Request::AgentAttach {
                id: "abc-1".into(),
                after: 4,
            },
            Request::AgentPrompt {
                id: "abc-1".into(),
                text: "Also the tests".into(),
            },
            Request::AgentPermission {
                id: "abc-1".into(),
                request_id: "7".into(),
                option_id: Some("allow-once".into()),
            },
            Request::AgentCancel { id: "abc-1".into() },
            Request::AgentClose { id: "abc-1".into() },
            Request::AgentFork {
                id: "abc-1".into(),
                before_seq: Some(7),
            },
            Request::AgentSideQuestion {
                id: "abc-1".into(),
                text: "Which files changed?".into(),
            },
        ];
        let mut bytes = Vec::new();
        for request in &requests {
            write_frame(&mut bytes, request).unwrap();
        }
        let mut reader = bytes.as_slice();
        for request in requests {
            assert_eq!(read_frame(&mut reader).unwrap(), Some(request));
        }
        assert_eq!(read_frame::<Request>(&mut reader).unwrap(), None);

        for response in [
            Response::TerminalOutput {
                data: vec![195, 169],
                dropped: 17,
                eof: true,
            },
            Response::GitStatus {
                repo: true,
                branch: "main".into(),
                entries: vec![GitEntry {
                    path: "src/new.rs".into(),
                    staged: 'R',
                    unstaged: 'M',
                    original_path: Some("src/old.rs".into()),
                }],
            },
            Response::GitDiff {
                path: "src/main.rs".into(),
                old_text: "old".into(),
                new_text: "new".into(),
                old_exists: true,
                new_exists: true,
                binary: false,
                truncated: false,
            },
            Response::GitOp {
                summary: "Already up to date.".into(),
            },
            Response::DaemonStatus {
                pid: 4242,
                version: "0.5.0".into(),
                protocol_version: VERSION,
                uptime_secs: 12,
                active_sessions: 2,
                config_path: Some("/home/dev/.config/outpost/config.json".into()),
            },
            Response::DaemonConfig {
                path: Some("/home/dev/.config/outpost/config.json".into()),
                json: "{}".into(),
            },
            Response::AgentTouches {
                now_ms: 1_700_000_000_000,
                touches: vec![AgentTouch {
                    path: "src/main.rs".into(),
                    session: "1a-2".into(),
                    kind: AgentTouchKind::Edited,
                    at_ms: 1_699_999_990_000,
                }],
                sessions: vec![AgentTouchSession {
                    id: "1a-2".into(),
                    title: "Tidy".into(),
                    status: AgentStatus::WaitingApproval,
                }],
            },
            Response::AgentSetup {
                agents: vec![AgentSetupEntry {
                    name: "Claude Code".into(),
                    present: true,
                    skill_path: "/home/dev/.claude/skills/outpost/SKILL.md".into(),
                    skill: true,
                    hook_path: Some("/home/dev/.claude/settings.json".into()),
                    hook: Some(false),
                }],
                changed: vec!["installed the skill".into()],
            },
            Response::WorkspaceConfig {
                path: "/home/dev/project/.outpost/settings.json".into(),
                json: "{}".into(),
            },
            Response::LspWorkspaceDiagnostics {
                reports: vec![LspDiagnosticReport {
                    path: "src/main.rs".into(),
                    server: "fake".into(),
                    revision: Some(2),
                    items: serde_json::json!([{"message": "unused"}]),
                }],
            },
            Response::LspResolvedMany {
                paths: vec![Some("src/main.py".into()), None],
            },
            Response::LspWorkspaceSymbolResults {
                servers: vec![LspServerResult {
                    name: "ty".into(),
                    result: Some(serde_json::json!([{"name": "greet"}])),
                    error: None,
                }],
            },
            Response::LspPrepareRenameResult {
                can_rename: true,
                range: Some(serde_json::json!({
                    "start": {"line": 1, "character": 4},
                    "end": {"line": 1, "character": 9}
                })),
                placeholder: Some("greet".into()),
                fallback: false,
                error: None,
            },
            Response::LspCodeActionResolved {
                server: "ty".into(),
                action: serde_json::json!({"title": "Fix import", "edit": {"changes": {}}}),
            },
            Response::LspCommandExecuted {
                result: serde_json::json!({"applied": true}),
                applied_files: vec!["src/main.py".into()],
                buffers: vec![WorkspaceEditBufferUpdate {
                    path: "src/main.py".into(),
                    old_path: None,
                    text: "def hello():\n    pass\n".into(),
                    revision: 3,
                    dirty: true,
                    conflict: false,
                    exists: true,
                    deleted: false,
                    encoding: "utf-8".into(),
                    bom: false,
                    eol: "lf".into(),
                    read_only: false,
                    lossy: false,
                }],
            },
            Response::LspWorkspaceEditPreviewed {
                proposal_id: "edit-1".into(),
                title: "Rename symbol".into(),
                files: vec![WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Edit,
                    path: "src/main.py".into(),
                    new_path: None,
                    old_text: "def greet():\n".into(),
                    new_text: "def hello():\n".into(),
                    old_exists: true,
                    new_exists: true,
                    open_buffer: true,
                    dirty_before: false,
                    edit_count: 1,
                }],
            },
            Response::LspWorkspaceEditApplied {
                proposal_id: "edit-1".into(),
                applied_files: vec!["src/main.py".into()],
                buffers: vec![WorkspaceEditBufferUpdate {
                    path: "src/main.py".into(),
                    old_path: Some("src/old.py".into()),
                    text: String::new(),
                    revision: 0,
                    dirty: false,
                    conflict: false,
                    exists: false,
                    deleted: true,
                    encoding: "utf-8".into(),
                    bom: false,
                    eol: "lf".into(),
                    read_only: false,
                    lossy: false,
                }],
            },
            Response::LspServerStatuses {
                servers: vec![LspServerInfo {
                    name: "ty".into(),
                    command: "ty".into(),
                    languages: vec!["python".into()],
                    features: vec![LspFeature::Diagnostics, LspFeature::Hover],
                    state: LspServerState::Running,
                    pid: Some(4321),
                    last_error: None,
                    progress: Some("Indexing workspace".into()),
                    install: Some(LspInstallStatus {
                        server: "ty".into(),
                        version: "1.4.0".into(),
                        stage: LspInstallStage::Ready,
                        error: None,
                    }),
                    log_count: 2,
                }],
            },
            Response::LspServerLogEntries {
                server: "ty".into(),
                entries: vec![LspLogEntry {
                    timestamp_secs: 1_700_000_000,
                    source: "stderr".into(),
                    level: "info".into(),
                    message: "ready".into(),
                }],
            },
            Response::WorkspaceSearchQueryResults {
                search_id: Some("ws-1".into()),
                matches: vec![WorkspaceSearchMatch {
                    path: "src/main.rs".into(),
                    line: 3,
                    column: 5,
                    match_len: 6,
                    snippet: "let needle = 1;".into(),
                    open_buffer: true,
                    dirty: true,
                }],
                truncated: false,
                canceled: false,
            },
            Response::WorkspaceReplacePreviewed {
                proposal_id: "edit-2".into(),
                files: vec![WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Edit,
                    path: "src/main.rs".into(),
                    new_path: None,
                    old_text: "foo_1".into(),
                    new_text: "bar_1".into(),
                    old_exists: true,
                    new_exists: true,
                    open_buffer: true,
                    dirty_before: false,
                    edit_count: 1,
                }],
                total_matches: 1,
                truncated: false,
            },
            Response::WorkspaceReplaceApplied {
                proposal_id: "edit-2".into(),
                applied_files: vec!["src/main.rs".into()],
                buffers: vec![WorkspaceEditBufferUpdate {
                    path: "src/main.rs".into(),
                    old_path: None,
                    text: "bar_1".into(),
                    revision: 2,
                    dirty: true,
                    conflict: false,
                    exists: true,
                    deleted: false,
                    encoding: "utf-8".into(),
                    bom: false,
                    eol: "lf".into(),
                    read_only: false,
                    lossy: false,
                }],
            },
            Response::GitLog {
                entries: vec![GitLogEntry {
                    sha: "0123456789abcdef0123456789abcdef01234567".into(),
                    short_sha: "0123456".into(),
                    summary: "Initial commit".into(),
                    author: "Dev".into(),
                    date_unix: 1_700_000_000,
                    refs: vec!["HEAD -> main".into()],
                }],
                has_more: true,
            },
            Response::GitGraph {
                rows: vec![GitGraphRow {
                    sha: "0123456789abcdef0123456789abcdef01234567".into(),
                    short_sha: "0123456".into(),
                    summary: "Merge branch".into(),
                    author: "Dev".into(),
                    date_unix: 1_700_000_000,
                    refs: vec!["HEAD -> main".into(), "tag: v1".into()],
                    parents: vec![
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into(),
                        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
                    ],
                    lane: 0,
                    lanes: vec![
                        GitGraphLane {
                            column: 0,
                            color: 0,
                            kind: "start".into(),
                        },
                        GitGraphLane {
                            column: 1,
                            color: 1,
                            kind: "start".into(),
                        },
                        GitGraphLane {
                            column: 1,
                            color: 1,
                            kind: "fork_out".into(),
                        },
                    ],
                }],
                has_more: false,
            },
            Response::GitCommitDetails {
                commit: GitLogEntry {
                    sha: "0123456789abcdef0123456789abcdef01234567".into(),
                    short_sha: "0123456".into(),
                    summary: "Initial commit".into(),
                    author: "Dev".into(),
                    date_unix: 1_700_000_000,
                    refs: vec![],
                },
                message: "Initial commit\n\nBody".into(),
                files: vec![GitCommitFile {
                    path: "src/main.rs".into(),
                    status: "A".into(),
                    original_path: None,
                }],
            },
            Response::ClientCommandQueued { id: 7 },
            Response::ClientCommands {
                commands: vec![QueuedClientCommand {
                    id: 7,
                    command: ClientCommand::Open {
                        path: "/home/dev/project/src/main.rs".into(),
                        line: Some(12),
                        column: None,
                        wait: false,
                    },
                }],
            },
            Response::ClientCommandState {
                done: true,
                claimed: true,
                result: Some("closed".into()),
            },
            Response::ExtensionSettings {
                id: "notes".into(),
                values: [("verbose".to_owned(), serde_json::json!(true))].into(),
                secrets_set: vec!["token".into()],
            },
            Response::Extensions {
                entries: vec![ExtensionEntry {
                    id: "user.tools".into(),
                    name: "User Tools".into(),
                    version: "1.0.0".into(),
                    description: "tools".into(),
                    source: ExtensionSource::User,
                    enabled: true,
                    trusted_required: false,
                    error: None,
                    contributes: ExtensionContributes {
                        commands: vec![ExtensionCommand {
                            id: "echo".into(),
                            title: "Echo".into(),
                            run: vec!["/bin/echo".into(), "hi".into()],
                            cwd: Some("workspace".into()),
                            output: ExtensionOutputMode::Buffer,
                        }],
                        highlighters: vec![ExtensionHighlighter {
                            id: "todo".into(),
                            pattern: "TODO".into(),
                            scope: Some("*.rs".into()),
                            color: "keyword".into(),
                        }],
                        sidebar: vec![ExtensionSidebar {
                            id: "items".into(),
                            title: "Items".into(),
                            run: vec!["/bin/echo".into()],
                            refresh: Some(true),
                        }],
                        languages: vec![],
                        blocks: vec![ExtensionBlock {
                            id: "notes".into(),
                            title: "Notes".into(),
                            run: vec!["./notes".into()],
                            view: "form".into(),
                            icon: None,
                            methods: vec![ExtensionBlockMethod {
                                name: "add".into(),
                                description: "Adds a note".into(),
                                input_schema: None,
                                output_schema: None,
                            }],
                        }],
                        openers: vec![ExtensionOpener {
                            id: "notes".into(),
                            title: "Notes".into(),
                            block: "notes".into(),
                            extensions: vec!["note".into()],
                            globs: vec![],
                            priority: 50,
                        }],
                        settings: vec![ExtensionSetting {
                            key: "token".into(),
                            title: "API token".into(),
                            description: String::new(),
                            kind: "secret".into(),
                            default: None,
                        }],
                        keybindings: vec![ExtensionKeybinding {
                            key: "mod+shift+e".into(),
                            command: "echo".into(),
                        }],
                        events: vec![ExtensionEventHandler {
                            id: "log".into(),
                            on: vec!["agent_status".into()],
                            run: vec!["./log".into()],
                        }],
                    },
                    installed_from: Some("https://example.com/notes.git".into()),
                    requires: vec!["program:git".into(), "client:form".into()],
                    missing: vec!["program:git".into()],
                }],
            },
            Response::ExtensionRun {
                exit_code: 0,
                stdout: "hi\n".into(),
                stderr: String::new(),
            },
            Response::WorkspaceTrust {
                choice: TrustChoice::Restricted,
                environment: "venv".into(),
                environment_path: Some("/home/dev/project/.venv/bin".into()),
                applied: false,
            },
            Response::GitConflictContents {
                path: "src/main.rs".into(),
                conflicted: true,
                base: Some("base\n".into()),
                current: Some("ours\n".into()),
                incoming: Some("theirs\n".into()),
                binary: false,
                truncated: false,
            },
            Response::AgentAttached {
                session: AgentSessionInfo {
                    id: "abc-1".into(),
                    agent: "Cursor Agent".into(),
                    command: "agent".into(),
                    backend: AgentBackend::Acp,
                    model: Some("composer".into()),
                    available_models: vec!["composer".into()],
                    cwd: "/home/dev/project".into(),
                    title: "Explain main".into(),
                    status: AgentStatus::WaitingApproval,
                    created_ms: 1,
                    updated_ms: 2,
                    seq: 3,
                    error: None,
                    permission_request: Some("7".into()),
                    forked_from: Some("abc-0".into()),
                    side_of: None,
                    copied_seq: Some(3),
                },
                events: vec![AgentEvent {
                    seq: 3,
                    session_id: "abc-1".into(),
                    body: AgentEventBody::AssistantText {
                        text: "Looking.".into(),
                    },
                }],
            },
            Response::AgentListAll {
                workspaces: vec![AgentWorkspaceSessions {
                    root: "/home/dev/other".into(),
                    sessions: vec![AgentSessionInfo {
                        id: "abc-2".into(),
                        agent: "Claude Code".into(),
                        command: "claude".into(),
                        backend: AgentBackend::Codex,
                        model: None,
                        available_models: Vec::new(),
                        cwd: "/home/dev/other".into(),
                        title: "Fix the build".into(),
                        status: AgentStatus::Running,
                        created_ms: 4,
                        updated_ms: 5,
                        seq: 6,
                        error: None,
                        permission_request: None,
                        forked_from: None,
                        side_of: None,
                        copied_seq: None,
                    }],
                }],
            },
            Response::GitWorktrees {
                worktrees: vec![GitWorktree {
                    path: "/home/dev/project".into(),
                    head: "0123456789abcdef0123456789abcdef01234567".into(),
                    branch: Some("main".into()),
                    is_main: true,
                    is_current: true,
                    locked: false,
                    prunable: false,
                    dirty: 1,
                    ahead: 2,
                    behind: 0,
                }],
            },
        ] {
            bytes.clear();
            write_frame(&mut bytes, &response).unwrap();
            assert_eq!(read_frame(bytes.as_slice()).unwrap(), Some(response));
        }
    }

    #[test]
    fn terminal_bytes_travel_as_base64() {
        let request = serde_json::to_value(Request::PtyExchange {
            id: "p".into(),
            offset: 0,
            data: b"ls\n".to_vec(),
            size: None,
        })
        .unwrap();
        assert_eq!(request["data"], "bHMK");
        let response: Response = serde_json::from_value(serde_json::json!({
            "type": "terminal_output", "data": "aGk=", "dropped": 0, "eof": false
        }))
        .unwrap();
        assert!(matches!(response, Response::TerminalOutput { data, .. } if data == b"hi"));
    }

    #[test]
    fn extension_commands_default_omitted_fields() {
        let command: ExtensionCommand = serde_json::from_str(
            r#"{"id":"echo","title":"Echo","run":["echo","hi"],"output":"none"}"#,
        )
        .unwrap();
        assert_eq!(command.cwd, None);
        assert_eq!(command.output, ExtensionOutputMode::None);
        let sidebar: ExtensionSidebar =
            serde_json::from_str(r#"{"id":"items","title":"Items","run":["echo"]}"#).unwrap();
        assert_eq!(sidebar.refresh, None);
        let entry: ExtensionEntry = serde_json::from_str(
            r#"{"id":"user.tools","name":"User","version":"1","description":"","source":"workspace","enabled":false,"trusted_required":true}"#,
        )
        .unwrap();
        assert!(entry.error.is_none());
        assert!(entry.contributes.commands.is_empty());
    }

    #[test]
    fn git_graph_round_trips_and_defaults_omitted_fields() {
        let request = Request::GitGraph {
            limit: None,
            skip: None,
        };
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &request).unwrap();
        assert_eq!(read_frame(bytes.as_slice()).unwrap(), Some(request));

        let omitted: Request = serde_json::from_str(r#"{"type":"git_graph"}"#).unwrap();
        assert_eq!(
            omitted,
            Request::GitGraph {
                limit: None,
                skip: None,
            }
        );
        let row: GitGraphRow = serde_json::from_str(
            r#"{"sha":"abc","short_sha":"abc","summary":"s","author":"a","date_unix":1,"lane":0,"lanes":[{"column":0,"color":0,"kind":"pass"}]}"#,
        )
        .unwrap();
        assert!(row.refs.is_empty());
        assert!(row.parents.is_empty());
        assert_eq!(row.lanes[0].kind, "pass");
    }

    #[test]
    fn git_worktree_round_trips_and_defaults_omitted_base() {
        let requests = [
            Request::GitWorktreeList,
            Request::GitWorktreeAdd {
                path: "/home/dev/feature".into(),
                branch: "feature".into(),
                create_branch: true,
                base: Some("main".into()),
            },
            Request::GitWorktreeAdd {
                path: "feature".into(),
                branch: "feature".into(),
                create_branch: false,
                base: None,
            },
            Request::GitWorktreeRemove {
                path: "feature".into(),
            },
        ];
        for request in requests {
            let mut bytes = Vec::new();
            write_frame(&mut bytes, &request).unwrap();
            assert_eq!(read_frame(bytes.as_slice()).unwrap(), Some(request));
        }

        let omitted: Request = serde_json::from_str(
            r#"{"type":"git_worktree_add","path":"feature","branch":"topic","create_branch":true}"#,
        )
        .unwrap();
        assert_eq!(
            omitted,
            Request::GitWorktreeAdd {
                path: "feature".into(),
                branch: "topic".into(),
                create_branch: true,
                base: None,
            }
        );

        let response = Response::GitWorktrees {
            worktrees: vec![GitWorktree {
                path: "/repo-wt".into(),
                head: "abc".into(),
                branch: None,
                is_main: false,
                is_current: false,
                locked: true,
                prunable: true,
                dirty: 0,
                ahead: 0,
                behind: 4,
            }],
        };
        let mut bytes = Vec::new();
        write_frame(&mut bytes, &response).unwrap();
        assert_eq!(read_frame(bytes.as_slice()).unwrap(), Some(response));
    }

    #[test]
    fn distinguishes_bad_lengths_and_truncated_frames_from_eof() {
        for bytes in [[0; 4], ((MAX_FRAME + 1) as u32).to_be_bytes()] {
            assert_eq!(
                read_frame::<Request>(&bytes[..]).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
        for bytes in [&[0, 0][..], &[0, 0, 0, 2, b'{']] {
            assert_eq!(
                read_frame::<Request>(bytes).unwrap_err().kind(),
                io::ErrorKind::UnexpectedEof
            );
        }
    }

    #[test]
    fn packages_and_block_changes_have_stable_wire_names() {
        assert_eq!(
            serde_json::to_value(Request::PackageList).unwrap(),
            serde_json::json!({ "type": "package_list" })
        );
        assert_eq!(
            serde_json::to_value(StreamEvent::BlocksChanged { generation: 3 }).unwrap()["kind"],
            "blocks_changed"
        );
        let info = PackageInfo {
            id: "dev.outpost.counter".into(),
            name: "Counter".into(),
            version: "1.0.0".into(),
            description: String::new(),
            source: "user".into(),
            path: "/p".into(),
            kinds: vec!["dev.outpost.counter/counter".into()],
            error: None,
            missing: Vec::new(),
        };
        let json = serde_json::to_value(Response::Packages {
            packages: vec![info.clone()],
        })
        .unwrap();
        assert!(json["packages"][0].get("error").is_none());
        let back: Response = serde_json::from_value(json).unwrap();
        assert_eq!(
            back,
            Response::Packages {
                packages: vec![info]
            }
        );
    }
}
