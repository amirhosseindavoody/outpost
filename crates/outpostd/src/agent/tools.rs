//! Tool calls as an agent reports them, and the files they touch.

use super::{MAX_TEXT, acp, clip};
use outpost_protocol::{AgentEventBody, AgentToolKind, AgentToolStatus};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// How long the explorer marks a file an agent read or edited.
pub(crate) const TOUCH_WINDOW_MS: u64 = 15 * 60 * 1000;
const MAX_TOUCHES: usize = 512;

/// A piece of a file that a tool call says it replaces.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Piece {
    pub path: String,
    /// `None` when the call says that it makes the file.
    pub old: Option<String>,
    pub new: String,
}

#[derive(Default)]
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
    pub pieces: Vec<Piece>,
}

pub(super) struct ToolSnap {
    pub id: String,
    pub title: String,
    pub kind: AgentToolKind,
    pub status: AgentToolStatus,
    pub command: Option<String>,
    pub diff: Option<String>,
    pub locations: Vec<String>,
    pub output: Option<String>,
    pub raw_input: Option<String>,
    pub started_ms: u64,
    pub ended_ms: Option<u64>,
    pub acp_title: acp::ToolTitle,
    /// The events with its first and its newest snapshot, and when that was.
    pub shown_first: Option<u64>,
    pub shown_last: Option<u64>,
    pub shown_ms: u64,
    /// Output that came since.
    pub held: bool,
    /// Its changes are in the review.
    pub settled: bool,
}

impl ToolSnap {
    pub(super) fn new(id: &str, now: u64) -> Self {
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
            started_ms: now,
            ended_ms: None,
            acp_title: acp::ToolTitle::default(),
            shown_first: None,
            shown_last: None,
            shown_ms: 0,
            held: false,
            settled: false,
        }
    }

    pub(super) fn merge(&mut self, patch: ToolPatch, now: u64) {
        if let Some(title) = patch.title {
            self.title = clip(&title, 500);
        }
        if let Some(kind) = patch.kind {
            self.kind = kind;
        }
        if let Some(status) = patch.status {
            self.status = status;
            let over = matches!(
                status,
                AgentToolStatus::Completed | AgentToolStatus::Failed
            );
            self.ended_ms = over.then(|| self.ended_ms.unwrap_or(now));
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

    pub(super) fn event(&self) -> AgentEventBody {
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
            started_ms: Some(self.started_ms),
            ended_ms: self.ended_ms,
        }
    }
}

/// Whether two snapshots of a call differ in what it printed and nothing else.
pub(super) fn only_output_differs(old: &AgentEventBody, new: &AgentEventBody) -> bool {
    let (
        AgentEventBody::ToolCall {
            title,
            kind,
            status,
            command,
            diff,
            locations,
            raw_input,
            ..
        },
        AgentEventBody::ToolCall {
            title: new_title,
            kind: new_kind,
            status: new_status,
            command: new_command,
            diff: new_diff,
            locations: new_locations,
            raw_input: new_raw_input,
            ..
        },
    ) = (old, new)
    else {
        return false;
    };
    (title, kind, status, command, diff, locations, raw_input)
        == (
            new_title,
            new_kind,
            new_status,
            new_command,
            new_diff,
            new_locations,
            new_raw_input,
        )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Touch {
    pub edited: bool,
    pub at_ms: u64,
}

/// The paths a tool call read or edited: its locations, and for an edit the
/// files its diff names. Searches, commands and failed calls touch nothing.
pub(super) fn touched_paths(body: &AgentEventBody) -> Option<(bool, Vec<String>)> {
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

pub(super) fn record_touches(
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
pub(super) fn relative_to_root(path: &str, cwd: &Path, root: &Path) -> Option<String> {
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
    let text = crate::host::text(relative).ok()?;
    (!text.is_empty()).then_some(text)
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

pub(crate) fn parse_tool_status(status: &str) -> AgentToolStatus {
    match status {
        "pending" => AgentToolStatus::Pending,
        "in_progress" => AgentToolStatus::InProgress,
        "completed" => AgentToolStatus::Completed,
        "failed" => AgentToolStatus::Failed,
        _ => AgentToolStatus::InProgress,
    }
}
