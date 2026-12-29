//! The steps on files too large to hold in memory.

use super::{is_false, is_zero};
use serde::{Deserialize, Serialize};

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
    /// Looks for `query` from `from` through the next stretch of the document, or
    /// with `back` for the last one that starts before `from`.
    Search {
        query: String,
        from: u64,
        #[serde(default, skip_serializing_if = "is_false")]
        ignore_case: bool,
        #[serde(default, skip_serializing_if = "is_false")]
        back: bool,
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
