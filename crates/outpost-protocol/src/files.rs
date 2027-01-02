//! What the daemon tells about files and folders before one is opened.

use crate::is_false;
use serde::{Deserialize, Serialize};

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

/// The answer to `browse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folders {
    /// The folder itself: absolute, with links followed.
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<String>,
    pub folders: Vec<Folder>,
    /// The names of the files, where they were asked for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// There are more.
    #[serde(default, skip_serializing_if = "is_false")]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    pub name: String,
    /// It is a Git repository.
    #[serde(default, skip_serializing_if = "is_false")]
    pub repository: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    pub kind: EntryKind,
    /// True when a gitignore rule matches this entry.
    #[serde(default, skip_serializing_if = "is_false")]
    pub ignored: bool,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    Directory,
    File,
    Other,
}
