//! Git on the wire: what the daemon says about a repository.
//!
//! The first Git requests are variants of [`Request`](crate::Request). The
//! ones added since then are [`GitRequest`], answered with a [`GitReply`], so
//! that a new one changes this file and the daemon's Git module only.

use serde::{Deserialize, Serialize};

/// What a Git request asks for (`{"type": "git", "request": {"op": ...}}`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GitRequest {
    /// Which commit last changed each line of a file.
    Blame {
        path: String,
        /// The text to blame in place of the file's own, for unsaved edits.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        /// In place of `text`: the revision of the file's buffer to blame. The
        /// daemon has its text, which needn't be sent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        revision: Option<u64>,
    },
    /// Local branches, remote branches and tags, the newest commit first.
    Branches,
    /// The repository around the workspace and those in its folders.
    Repositories,
    /// Checks out a branch.
    Switch {
        name: String,
        /// Makes the branch first, at `from` or else at HEAD.
        #[serde(default)]
        create: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    /// Every changed file between two states, as one patch.
    Patch {
        /// The HEAD commit unless given.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<GitDiffRef>,
        /// The working tree unless given; untracked files count as added.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<GitDiffRef>,
        /// Only these files; all of them when empty.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        paths: Vec<String>,
    },
    /// Commits these files as they are on disk, and leaves the rest of the
    /// index as it was.
    CommitPaths { message: String, paths: Vec<String> },
}

/// The answer to a [`GitRequest`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GitReply {
    Blame {
        commits: Vec<GitBlameCommit>,
        /// Runs of lines, in the file's order and without gaps.
        lines: Vec<GitBlameLines>,
    },
    Branches {
        /// None when HEAD is detached.
        current: Option<String>,
        branches: Vec<GitBranch>,
        /// More exist than were listed.
        truncated: bool,
    },
    Repositories {
        repositories: Vec<GitRepository>,
    },
    Switch {
        branch: String,
    },
    Patch {
        patch: String,
        /// Files left out because the patch grew too long, or because the
        /// text of an untracked file is over the limit.
        omitted: Vec<String>,
    },
    CommitPaths {
        sha: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitRepository {
    /// Where it is in the workspace; "" for the one around the workspace.
    pub folder: String,
    pub branch: String,
    /// How many files differ from HEAD, a new folder counting as one.
    pub changed: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitBlameCommit {
    /// All zeros for lines that are not committed.
    pub sha: String,
    pub author: String,
    pub date_unix: i64,
    pub summary: String,
    /// The path the lines had in that commit, when it differs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
}

/// `count` lines from `start` (counted from 0) that `commits[commit]` wrote.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitBlameLines {
    pub start: u32,
    pub count: u32,
    pub commit: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GitBranchKind {
    Local,
    Remote,
    Tag,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitBranch {
    /// The short name, such as `main`, `origin/main` or `v1.0`.
    pub name: String,
    pub kind: GitBranchKind,
    pub sha: String,
    pub summary: String,
    pub date_unix: i64,
    pub is_current: bool,
    /// Checked out in another worktree, so this one can't switch to it.
    #[serde(default)]
    pub elsewhere: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    #[serde(default)]
    pub ahead: u32,
    #[serde(default)]
    pub behind: u32,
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
