//! Large files. The file stays on disk and a piece table holds the edits: reads take a
//! range of the document, an edit replaces a byte range, and a save streams the file's
//! own bytes and the edits through a temporary file. Each edit is journaled first, so a
//! lost connection or daemon loses nothing. Counting lines and searching go a bounded
//! stretch per request, so one request never holds the connection for long.

use crate::workspace::{PageStamp, Workspace};
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{LargeInfo, LargeOp, LargeText};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, FileExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

/// The most one read returns.
const READ_LIMIT: u64 = 1024 * 1024;
/// How far one `Index` or `Search` step goes.
const STEP: u64 = 64 * 1024 * 1024;
/// Line counts are kept at every multiple of this many bytes.
const CHECKPOINT: u64 = 1024 * 1024;
/// The most text one edit carries.
const EDIT_LIMIT: usize = 4 * 1024 * 1024;
/// How many large files one connection may have open.
const OPEN_LIMIT: usize = 16;
/// How much of a file's start is checked for NUL bytes.
const BINARY_PROBE: u64 = 64 * 1024;

/// The directory large-file journals go in: `large` in the daemon's private state directory.
pub fn journal_dir() -> Result<PathBuf> {
    let dir = state_dir()?.join("large");
    match DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => Ok(dir),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(dir),
        Err(error) => Err(error).context("create large-file journal directory"),
    }
}

/// The daemon's private state directory: `outpost` in `$XDG_STATE_HOME` or `~/.local/state`.
pub(crate) fn state_dir() -> Result<PathBuf> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(".local/state"))
        })
        .context("XDG_STATE_HOME or HOME is required for large-file journals")?;
    fs::create_dir_all(&state).context("create state directory")?;
    let dir = state.join("outpost");
    match DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error).context("create private state directory"),
    }
    let metadata = fs::symlink_metadata(&dir)?;
    ensure!(
        metadata.is_dir()
            && metadata.uid() == rustix::process::geteuid().as_raw()
            && metadata.mode() & 0o077 == 0,
        "{} must be a private directory owned by the daemon user",
        dir.display()
    );
    Ok(dir)
}

/// The large files one connection has open.
#[derive(Default)]
pub struct LargeDocs {
    next: u64,
    docs: HashMap<u64, LargeDoc>,
}

impl LargeDocs {
    /// Runs `op` on document `doc` (on a new one for `Open`): the document and its state.
    pub fn handle(
        &mut self,
        workspace: &Workspace,
        journals: &Path,
        doc: u64,
        op: LargeOp,
    ) -> Result<(u64, LargeInfo)> {
        match op {
            LargeOp::Open { path } => {
                ensure!(
                    self.docs.len() < OPEN_LIMIT,
                    "too many large files are open"
                );
                let opened = LargeDoc::open(workspace, journals, &path)?;
                self.next += 1;
                let info = opened.info();
                self.docs.insert(self.next, opened);
                Ok((self.next, info))
            }
            LargeOp::Close => {
                self.docs.remove(&doc);
                Ok((doc, LargeInfo::default()))
            }
            op => {
                let document = self.docs.get_mut(&doc).context("large file is not open")?;
                let answer = document.run(workspace, op)?;
                let mut info = document.info();
                info.text = answer.text;
                info.line = answer.line;
                info.offset = answer.offset;
                info.next = answer.next;
                Ok((doc, info))
            }
        }
    }
}

#[derive(Default)]
struct Answer {
    text: Option<LargeText>,
    line: Option<u64>,
    offset: Option<u64>,
    next: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    Disk,
    Added,
}

/// `len` bytes from `start` of the file on disk or of the added text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Piece {
    source: Source,
    start: u64,
    len: u64,
}

struct LargeDoc {
    root: PathBuf,
    path: String,
    file: File,
    /// The file on disk the pieces read from: a save needs it unchanged.
    stamp: PageStamp,
    read_only: bool,
    pieces: Vec<Piece>,
    added: Vec<u8>,
    size: u64,
    dirty: bool,
    journal: Journal,
    /// Edits an earlier session journaled, until they are recovered or discarded.
    earlier: Earlier,
    index: LineIndex,
}

impl LargeDoc {
    fn open(workspace: &Workspace, journals: &Path, path: &str) -> Result<Self> {
        let path = workspace.buffer_path(path)?;
        let (file, stamp, read_only) = workspace.open_large(&path)?;
        let mut head = vec![0; stamp.size.min(BINARY_PROBE) as usize];
        file.read_exact_at(&mut head, 0)
            .with_context(|| format!("read {path}"))?;
        ensure!(!head.contains(&0), "binary files cannot be opened as text");
        let journal = Journal::new(journals, workspace.path(), &path);
        let mut document = Self {
            root: workspace.path().to_owned(),
            path,
            file,
            stamp,
            read_only,
            pieces: Vec::new(),
            added: Vec::new(),
            size: 0,
            dirty: false,
            journal,
            earlier: Earlier::None,
            index: LineIndex::new(),
        };
        document.reset_pieces();
        document.earlier = document.journal.load(&document.header())?;
        Ok(document)
    }

    fn reset_pieces(&mut self) {
        self.size = self.stamp.size;
        self.added.clear();
        self.pieces = if self.size == 0 {
            Vec::new()
        } else {
            vec![Piece {
                source: Source::Disk,
                start: 0,
                len: self.size,
            }]
        };
    }

    fn header(&self) -> JournalHeader {
        JournalHeader {
            root: self.root.to_string_lossy().into_owned(),
            path: self.path.clone(),
            size: self.stamp.size,
            mtime_secs: self.stamp.mtime_secs,
            mtime_nanos: self.stamp.mtime_nanos,
        }
    }

    fn info(&self) -> LargeInfo {
        LargeInfo {
            path: self.path.clone(),
            size: self.size,
            dirty: self.dirty,
            read_only: self.read_only,
            recoverable: match &self.earlier {
                Earlier::Recoverable(edits) => u32::try_from(edits.len()).unwrap_or(u32::MAX),
                _ => 0,
            },
            stale_journal: matches!(self.earlier, Earlier::Stale),
            indexed: self.index.scanned,
            lines: (self.index.scanned >= self.size).then_some(self.index.newlines + 1),
            ..LargeInfo::default()
        }
    }

    fn run(&mut self, workspace: &Workspace, op: LargeOp) -> Result<Answer> {
        let mut answer = Answer::default();
        match op {
            LargeOp::Read {
                offset,
                limit,
                backward,
            } => answer.text = Some(self.read(offset, limit, backward)?),
            LargeOp::Edit { offset, end, text } => self.edit(offset, end, &text)?,
            LargeOp::Save => self.save(workspace)?,
            LargeOp::Recover => self.recover()?,
            LargeOp::Discard => self.discard()?,
            LargeOp::Index => self.index_step(STEP)?,
            LargeOp::LineOf { offset } => answer.line = self.line_of(offset)?,
            LargeOp::LineStart { line } => answer.offset = self.line_start(line)?,
            LargeOp::Search {
                query,
                from,
                ignore_case,
                back,
            } => {
                let search = if back { Self::search_back } else { Self::search };
                (answer.offset, answer.next) = search(self, &query, from, ignore_case, STEP)?;
            }
            LargeOp::Open { .. } | LargeOp::Close => bail!("not a step on an open document"),
        }
        Ok(answer)
    }

    /// Bytes `[start, end)` of the document.
    fn range(&self, start: u64, end: u64) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(end.saturating_sub(start) as usize);
        let mut pos = 0;
        for piece in &self.pieces {
            let piece_end = pos + piece.len;
            if piece_end > start && pos < end {
                let from = start.max(pos) - pos + piece.start;
                let to = end.min(piece_end) - pos + piece.start;
                match piece.source {
                    Source::Disk => {
                        let mut bytes = vec![0; (to - from) as usize];
                        self.file
                            .read_exact_at(&mut bytes, from)
                            .context("file changed on disk")?;
                        out.extend_from_slice(&bytes);
                    }
                    Source::Added => out.extend_from_slice(&self.added[from as usize..to as usize]),
                }
            }
            if piece_end >= end {
                break;
            }
            pos = piece_end;
        }
        Ok(out)
    }

    fn read(&self, offset: u64, limit: u64, backward: bool) -> Result<LargeText> {
        ensure!(offset <= self.size, "offset is past the end");
        let limit = limit.clamp(1, READ_LIMIT);
        let (mut start, mut end) = if backward {
            (offset.saturating_sub(limit), offset)
        } else {
            (offset, offset.saturating_add(limit).min(self.size))
        };
        let mut bytes = self.range(start, end)?;
        if backward && start > 0 {
            // Start after a line end, unless that leaves nothing (a line longer than `limit`).
            let skip = match bytes.iter().position(|byte| *byte == b'\n') {
                Some(index) if index + 1 < bytes.len() => index + 1,
                _ => bytes
                    .iter()
                    .take_while(|byte| is_continuation(**byte))
                    .count(),
            };
            bytes.drain(..skip);
            start += skip as u64;
        } else if !backward && end < self.size {
            let keep = match bytes.iter().rposition(|byte| *byte == b'\n') {
                Some(index) => index + 1,
                None => char_boundary(&bytes),
            };
            bytes.truncate(keep);
            end = start + keep as u64;
        }
        let (text, lossy) = match String::from_utf8(bytes) {
            Ok(text) => (text, false),
            Err(error) => (String::from_utf8_lossy(error.as_bytes()).into_owned(), true),
        };
        Ok(LargeText {
            offset: start,
            end,
            text,
            lossy,
        })
    }

    fn edit(&mut self, offset: u64, end: u64, text: &str) -> Result<()> {
        ensure!(
            matches!(self.earlier, Earlier::None),
            "recover or discard the earlier edits first"
        );
        ensure!(
            offset <= end && end <= self.size,
            "edit range is outside the document"
        );
        ensure!(!text.contains('\0'), "text cannot contain NUL");
        ensure!(text.len() <= EDIT_LIMIT, "an edit can carry at most 4 MiB");
        if offset == end && text.is_empty() {
            return Ok(());
        }
        self.journal.append(
            &self.header(),
            &EditRecord {
                offset,
                end,
                text: text.to_owned(),
            },
        )?;
        self.apply(offset, end, text.as_bytes());
        self.dirty = true;
        Ok(())
    }

    /// Splits the piece `at` falls inside: the index of the first piece starting at `at`.
    fn split(&mut self, at: u64) -> usize {
        let mut pos = 0;
        for index in 0..self.pieces.len() {
            if pos == at {
                return index;
            }
            let piece = self.pieces[index];
            if at < pos + piece.len {
                let left = at - pos;
                self.pieces[index].len = left;
                self.pieces.insert(
                    index + 1,
                    Piece {
                        start: piece.start + left,
                        len: piece.len - left,
                        ..piece
                    },
                );
                return index + 1;
            }
            pos += piece.len;
        }
        self.pieces.len()
    }

    fn apply(&mut self, offset: u64, end: u64, text: &[u8]) {
        let first = self.split(offset);
        let last = self.split(end);
        let added = Piece {
            source: Source::Added,
            start: self.added.len() as u64,
            len: text.len() as u64,
        };
        self.added.extend_from_slice(text);
        self.pieces
            .splice(first..last, (!text.is_empty()).then_some(added));
        self.size = self.size - (end - offset) + text.len() as u64;
        self.index.invalidate(offset);
    }

    fn save(&mut self, workspace: &Workspace) -> Result<()> {
        ensure!(
            matches!(self.earlier, Earlier::None),
            "recover or discard the earlier edits first"
        );
        if !self.dirty {
            return Ok(());
        }
        ensure!(
            workspace.large_stamp(&self.path)? == self.stamp,
            "file changed on disk"
        );
        workspace.rewrite_file(&self.path, |out| {
            let mut pos = 0;
            while pos < self.size {
                let end = (pos + READ_LIMIT).min(self.size);
                out.write_all(&self.range(pos, end)?)?;
                pos = end;
            }
            Ok(())
        })?;
        let (file, stamp, read_only) = workspace.open_large(&self.path)?;
        self.file = file;
        self.stamp = stamp;
        self.read_only = read_only;
        self.reset_pieces();
        self.dirty = false;
        self.journal.remove()
    }

    fn recover(&mut self) -> Result<()> {
        let Earlier::Recoverable(edits) = &self.earlier else {
            bail!("there are no earlier edits to recover");
        };
        let mut size = self.size;
        for edit in edits {
            ensure!(
                edit.offset <= edit.end && edit.end <= size,
                "the journal does not fit the file"
            );
            size = size - (edit.end - edit.offset) + edit.text.len() as u64;
        }
        let edits = edits.clone();
        for edit in &edits {
            self.apply(edit.offset, edit.end, edit.text.as_bytes());
        }
        self.earlier = Earlier::None;
        self.dirty = !edits.is_empty();
        Ok(())
    }

    fn discard(&mut self) -> Result<()> {
        ensure!(
            !matches!(self.earlier, Earlier::None),
            "there are no earlier edits to discard"
        );
        self.journal.remove()?;
        self.earlier = Earlier::None;
        Ok(())
    }

    fn index_step(&mut self, budget: u64) -> Result<()> {
        let mut used = 0;
        while self.index.scanned < self.size && used < budget {
            let start = self.index.scanned;
            let end = ((start / CHECKPOINT + 1) * CHECKPOINT).min(self.size);
            let count = memchr::memchr_iter(b'\n', &self.range(start, end)?).count() as u64;
            self.index.newlines += count;
            self.index.scanned = end;
            used += end - start;
            if end.is_multiple_of(CHECKPOINT) {
                self.index.checkpoints.push(self.index.newlines);
            }
        }
        Ok(())
    }

    fn line_of(&self, offset: u64) -> Result<Option<u64>> {
        ensure!(offset <= self.size, "offset is past the end");
        if offset > self.index.scanned {
            return Ok(None);
        }
        let checkpoint = offset / CHECKPOINT;
        let before = self.index.checkpoints[checkpoint as usize];
        let bytes = self.range(checkpoint * CHECKPOINT, offset)?;
        Ok(Some(
            before + memchr::memchr_iter(b'\n', &bytes).count() as u64,
        ))
    }

    fn line_start(&self, line: u64) -> Result<Option<u64>> {
        if line == 0 {
            return Ok(Some(0));
        }
        // Line `line` starts after the `line`th line end.
        let checkpoint = self
            .index
            .checkpoints
            .partition_point(|newlines| *newlines < line)
            .saturating_sub(1);
        let mut seen = self.index.checkpoints[checkpoint];
        let mut pos = checkpoint as u64 * CHECKPOINT;
        while pos < self.index.scanned {
            let end = (pos + CHECKPOINT).min(self.index.scanned);
            let bytes = self.range(pos, end)?;
            for index in memchr::memchr_iter(b'\n', &bytes) {
                seen += 1;
                if seen == line {
                    return Ok(Some(pos + index as u64 + 1));
                }
            }
            pos = end;
        }
        Ok(None)
    }

    /// Looks for `query` from `from`: where it is, or else where to go on from.
    fn search(
        &self,
        query: &str,
        from: u64,
        ignore_case: bool,
        budget: u64,
    ) -> Result<(Option<u64>, Option<u64>)> {
        ensure!(!query.is_empty(), "nothing to search for");
        ensure!(from <= self.size, "offset is past the end");
        let needle = if ignore_case {
            query.as_bytes().to_ascii_lowercase()
        } else {
            query.as_bytes().to_vec()
        };
        let finder = memchr::memmem::Finder::new(&needle);
        let overlap = needle.len() as u64 - 1;
        let mut pos = from;
        let mut used = 0;
        while pos < self.size && used < budget {
            let end = (pos + CHECKPOINT).min(self.size);
            let mut bytes = self.range(pos, (end + overlap).min(self.size))?;
            if ignore_case {
                bytes.make_ascii_lowercase();
            }
            if let Some(index) = finder.find(&bytes) {
                return Ok((Some(pos + index as u64), None));
            }
            used += end - pos;
            pos = end;
        }
        Ok((None, (pos < self.size).then_some(pos)))
    }

    /// The last match that starts before `from`, or where to go on from.
    fn search_back(
        &self,
        query: &str,
        from: u64,
        ignore_case: bool,
        budget: u64,
    ) -> Result<(Option<u64>, Option<u64>)> {
        ensure!(!query.is_empty(), "nothing to search for");
        ensure!(from <= self.size, "offset is past the end");
        let mut needle = query.as_bytes().to_vec();
        if ignore_case {
            needle.make_ascii_lowercase();
        }
        let finder = memchr::memmem::FinderRev::new(&needle);
        let overlap = needle.len() as u64 - 1;
        let mut pos = from;
        while pos > 0 && from - pos < budget {
            let start = pos.saturating_sub(CHECKPOINT);
            let mut bytes = self.range(start, (pos + overlap).min(self.size))?;
            if ignore_case {
                bytes.make_ascii_lowercase();
            }
            if let Some(index) = finder.rfind(&bytes) {
                return Ok((Some(start + index as u64), None));
            }
            pos = start;
        }
        Ok((None, (pos > 0).then_some(pos)))
    }
}

fn is_continuation(byte: u8) -> bool {
    byte & 0xC0 == 0x80
}

/// How many of `bytes` end on a whole UTF-8 character.
fn char_boundary(bytes: &[u8]) -> usize {
    let len = bytes.len();
    for back in 1..=len.min(4) {
        let byte = bytes[len - back];
        if is_continuation(byte) {
            continue;
        }
        let width = match byte {
            0x00..=0x7F => 1,
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF7 => 4,
            _ => 1,
        };
        return if back < width && back < len {
            len - back
        } else {
            len
        };
    }
    len
}

/// Line ends counted from the document's start through `scanned`, with the count at
/// each multiple of `CHECKPOINT` bytes (`checkpoints[k]`: those before `k * CHECKPOINT`).
struct LineIndex {
    scanned: u64,
    newlines: u64,
    checkpoints: Vec<u64>,
}

impl LineIndex {
    fn new() -> Self {
        Self {
            scanned: 0,
            newlines: 0,
            checkpoints: vec![0],
        }
    }

    /// Forgets the counts after `offset`, which an edit changed.
    fn invalidate(&mut self, offset: u64) {
        let checkpoint = offset / CHECKPOINT;
        if checkpoint * CHECKPOINT < self.scanned {
            self.checkpoints.truncate(checkpoint as usize + 1);
            self.scanned = checkpoint * CHECKPOINT;
            self.newlines = self.checkpoints[checkpoint as usize];
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct JournalHeader {
    root: String,
    path: String,
    size: u64,
    mtime_secs: i64,
    mtime_nanos: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct EditRecord {
    offset: u64,
    end: u64,
    text: String,
}

enum Earlier {
    None,
    Recoverable(Vec<EditRecord>),
    /// Edits for a file that has changed since.
    Stale,
}

/// One file's edits since it was opened or saved: a header naming the file as it was on
/// disk, then one edit per line.
struct Journal {
    path: PathBuf,
}

impl Journal {
    fn new(dir: &Path, root: &Path, path: &str) -> Self {
        let mut hash = Sha256::new();
        hash.update(root.as_os_str().as_bytes());
        hash.update([0]);
        hash.update(path.as_bytes());
        let name: String = hash.finalize()[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Self {
            path: dir.join(format!("{name}.jsonl")),
        }
    }

    fn load(&self, header: &JournalHeader) -> Result<Earlier> {
        let text = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Earlier::None),
            Err(error) => return Err(error).context("read large-file journal"),
        };
        let mut lines = text.lines();
        let Some(found) = lines
            .next()
            .and_then(|line| serde_json::from_str::<JournalHeader>(line).ok())
        else {
            self.remove()?;
            return Ok(Earlier::None);
        };
        if found.root != header.root || found.path != header.path {
            return Ok(Earlier::None);
        }
        if found != *header {
            return Ok(Earlier::Stale);
        }
        // A line cut short by a crash ends the journal.
        let edits: Vec<EditRecord> = lines
            .map_while(|line| serde_json::from_str(line).ok())
            .collect();
        if edits.is_empty() {
            self.remove()?;
            return Ok(Earlier::None);
        }
        Ok(Earlier::Recoverable(edits))
    }

    fn append(&self, header: &JournalHeader, edit: &EditRecord) -> Result<()> {
        let mut bytes = Vec::new();
        let fresh = !self.path.exists();
        if fresh {
            bytes.extend(serde_json::to_vec(header)?);
            bytes.push(b'\n');
        }
        bytes.extend(serde_json::to_vec(edit)?);
        bytes.push(b'\n');
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&self.path)
            .context("append large-file journal")?;
        file.write_all(&bytes)?;
        file.sync_data()?;
        Ok(())
    }

    fn remove(&self) -> Result<()> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("delete large-file journal"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        dir: tempfile::TempDir,
        journals: tempfile::TempDir,
        workspace: Workspace,
        docs: LargeDocs,
    }

    fn fixture(name: &str, bytes: &[u8]) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(name), bytes).unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        Fixture {
            dir,
            journals: tempfile::tempdir().unwrap(),
            workspace,
            docs: LargeDocs::default(),
        }
    }

    impl Fixture {
        fn op(&mut self, doc: u64, op: LargeOp) -> Result<(u64, LargeInfo)> {
            self.docs
                .handle(&self.workspace, self.journals.path(), doc, op)
        }

        fn open(&mut self, path: &str) -> u64 {
            self.op(0, LargeOp::Open { path: path.into() }).unwrap().0
        }

        fn read(&mut self, doc: u64, offset: u64, limit: u64, backward: bool) -> LargeText {
            self.op(
                doc,
                LargeOp::Read {
                    offset,
                    limit,
                    backward,
                },
            )
            .unwrap()
            .1
            .text
            .unwrap()
        }

        fn edit(&mut self, doc: u64, offset: u64, end: u64, text: &str) -> LargeInfo {
            self.op(
                doc,
                LargeOp::Edit {
                    offset,
                    end,
                    text: text.into(),
                },
            )
            .unwrap()
            .1
        }

        fn all(&mut self, doc: u64) -> String {
            let mut out = String::new();
            let mut offset = 0;
            loop {
                let text = self.read(doc, offset, 7, false);
                out.push_str(&text.text);
                if text.end == offset {
                    break;
                }
                offset = text.end;
            }
            out
        }
    }

    #[test]
    fn reads_end_at_line_ends_and_whole_characters() {
        let mut f = fixture("a.txt", "one\ntwo\nthree\né€😀\n".as_bytes());
        let doc = f.open("a.txt");
        let first = f.read(doc, 0, 10, false);
        assert_eq!((first.text.as_str(), first.end), ("one\ntwo\n", 8));
        let back = f.read(doc, 14, 10, true);
        assert_eq!((back.text.as_str(), back.offset), ("three\n", 8));
        // No line end in reach: cut on a character boundary, never inside one.
        let cut = f.read(doc, 14, 4, false);
        assert_eq!(cut.text, "é");
        assert_eq!(cut.end, 16);
        let cut = f.read(doc, 16, 5, false);
        assert_eq!(cut.text, "€");
        assert_eq!(f.all(doc), "one\ntwo\nthree\né€😀\n");
    }

    #[test]
    fn edits_splice_the_pieces_and_save_streams_them_to_disk() {
        let mut f = fixture("a.txt", b"0123456789\nabcdefghij\n");
        let doc = f.open("a.txt");
        f.edit(doc, 2, 5, "XY");
        f.edit(doc, 0, 0, ">");
        let info = f.edit(doc, 11, 14, "");
        assert!(info.dirty);
        assert_eq!(info.size, 19);
        assert_eq!(f.all(doc), ">01XY56789\ndefghij\n");
        // Nothing reaches the file before a save.
        assert_eq!(
            fs::read(f.dir.path().join("a.txt")).unwrap(),
            b"0123456789\nabcdefghij\n"
        );
        let saved = f.op(doc, LargeOp::Save).unwrap().1;
        assert!(!saved.dirty);
        assert_eq!(
            fs::read(f.dir.path().join("a.txt")).unwrap(),
            b">01XY56789\ndefghij\n"
        );
        assert_eq!(fs::read_dir(f.journals.path()).unwrap().count(), 0);
        f.edit(doc, 0, 1, "");
        assert_eq!(f.all(doc), "01XY56789\ndefghij\n");
    }

    #[test]
    fn save_refuses_a_file_that_changed_on_disk() {
        let mut f = fixture("a.txt", b"hello\n");
        let doc = f.open("a.txt");
        f.edit(doc, 0, 1, "J");
        fs::write(f.dir.path().join("a.txt"), b"other text\n").unwrap();
        let error = f.op(doc, LargeOp::Save).unwrap_err().to_string();
        assert!(error.contains("changed"), "{error}");
        assert_eq!(
            fs::read(f.dir.path().join("a.txt")).unwrap(),
            b"other text\n"
        );
    }

    #[test]
    fn journaled_edits_come_back_in_the_next_session() {
        let mut f = fixture("a.txt", b"alpha\nbeta\n");
        let doc = f.open("a.txt");
        f.edit(doc, 0, 5, "ALPHA");
        f.edit(doc, 6, 6, "+");
        f.op(doc, LargeOp::Close).unwrap();

        let again = f.open("a.txt");
        let info = f.op(again, LargeOp::Index).unwrap().1;
        assert_eq!(info.recoverable, 2);
        let refused = f
            .op(
                again,
                LargeOp::Edit {
                    offset: 0,
                    end: 0,
                    text: "x".into(),
                },
            )
            .unwrap_err();
        assert!(refused.to_string().contains("earlier"), "{refused}");
        let recovered = f.op(again, LargeOp::Recover).unwrap().1;
        assert!(recovered.dirty);
        assert_eq!(recovered.recoverable, 0);
        assert_eq!(f.all(again), "ALPHA\n+beta\n");
        f.edit(again, 11, 12, "!\n");
        f.op(again, LargeOp::Close).unwrap();

        // The journal now holds all three edits in order.
        let third = f.open("a.txt");
        f.op(third, LargeOp::Recover).unwrap();
        assert_eq!(f.all(third), "ALPHA\n+beta!\n");
        f.op(third, LargeOp::Save).unwrap();
        assert_eq!(
            fs::read(f.dir.path().join("a.txt")).unwrap(),
            b"ALPHA\n+beta!\n"
        );
    }

    #[test]
    fn a_journal_for_a_changed_file_is_stale_until_discarded() {
        let mut f = fixture("a.txt", b"alpha\n");
        let doc = f.open("a.txt");
        f.edit(doc, 0, 1, "A");
        f.op(doc, LargeOp::Close).unwrap();
        fs::write(f.dir.path().join("a.txt"), b"changed elsewhere\n").unwrap();
        let again = f.open("a.txt");
        let info = f.op(again, LargeOp::Index).unwrap().1;
        assert!(info.stale_journal);
        assert_eq!(info.recoverable, 0);
        assert!(f.op(again, LargeOp::Recover).is_err());
        f.op(again, LargeOp::Discard).unwrap();
        assert_eq!(fs::read_dir(f.journals.path()).unwrap().count(), 0);
        f.edit(again, 0, 1, "C");
        assert_eq!(f.all(again), "Changed elsewhere\n");
    }

    #[test]
    fn counts_lines_in_steps_and_maps_lines_and_offsets_across_edits() {
        // 3,000,000 bytes of 10-byte lines: three checkpoints and part of a fourth.
        let text: String = (0..300_000).map(|n| format!("{n:09}\n")).collect();
        let mut f = fixture("big.txt", text.as_bytes());
        let doc = f.open("big.txt");
        let document = f.docs.docs.get_mut(&doc).unwrap();
        document.index_step(CHECKPOINT).unwrap();
        assert_eq!(document.info().lines, None);
        assert_eq!(document.line_of(5 * CHECKPOINT / 2).unwrap(), None);
        assert_eq!(document.line_of(100).unwrap(), Some(10));
        document.index_step(STEP).unwrap();
        assert_eq!(document.info().lines, Some(300_001));
        assert_eq!(document.line_of(2_500_005).unwrap(), Some(250_000));
        assert_eq!(document.line_start(250_000).unwrap(), Some(2_500_000));
        assert_eq!(document.line_start(300_000).unwrap(), Some(3_000_000));
        assert_eq!(document.line_start(300_001).unwrap(), None);

        // Two more lines near the end forget only the counts after them.
        f.edit(doc, 2_999_990, 2_999_990, "new\nlines\n");
        let document = f.docs.docs.get_mut(&doc).unwrap();
        assert_eq!(document.index.scanned, 2 * CHECKPOINT);
        assert_eq!(document.line_of(100).unwrap(), Some(10));
        document.index_step(STEP).unwrap();
        assert_eq!(document.info().lines, Some(300_003));
        assert_eq!(document.line_start(299_999).unwrap(), Some(2_999_990));
        assert_eq!(document.line_start(300_000).unwrap(), Some(2_999_994));
        assert_eq!(document.line_start(300_001).unwrap(), Some(3_000_000));
    }

    #[test]
    fn search_finds_matches_across_steps_and_edits() {
        let mut text = "x".repeat(3 * CHECKPOINT as usize);
        // Straddles the first stretch's end.
        text.replace_range(CHECKPOINT as usize - 2..CHECKPOINT as usize + 4, "Needle");
        text.push_str("tail needle\n");
        let mut f = fixture("big.txt", text.as_bytes());
        let doc = f.open("big.txt");
        let document = f.docs.docs.get(&doc).unwrap();
        assert_eq!(
            document.search("Needle", 0, false, STEP).unwrap(),
            (Some(CHECKPOINT - 2), None)
        );
        assert_eq!(
            document
                .search("needle", CHECKPOINT, false, CHECKPOINT)
                .unwrap(),
            (None, Some(2 * CHECKPOINT))
        );
        assert_eq!(
            document.search("NEEDLE", 0, true, STEP).unwrap(),
            (Some(CHECKPOINT - 2), None)
        );
        assert_eq!(
            document.search("needle", CHECKPOINT, false, STEP).unwrap(),
            (Some(3 * CHECKPOINT + 5), None)
        );
        // Backward: the last one before, and the stretch's end when there is none.
        let back = |query, from, budget| document.search_back(query, from, false, budget).unwrap();
        assert_eq!(back("needle", document.size, STEP), (Some(3 * CHECKPOINT + 5), None));
        assert_eq!(back("Needle", document.size, CHECKPOINT), (None, Some(document.size - CHECKPOINT)));
        assert_eq!(back("Needle", 2 * CHECKPOINT, STEP), (Some(CHECKPOINT - 2), None));
        assert_eq!(back("Needle", CHECKPOINT - 1, STEP), (Some(CHECKPOINT - 2), None));
        assert_eq!(back("Needle", CHECKPOINT - 2, STEP), (None, None));
        f.edit(doc, 5, 5, "needle");
        let document = f.docs.docs.get(&doc).unwrap();
        assert_eq!(
            document.search("needle", 0, false, STEP).unwrap(),
            (Some(5), None)
        );
        assert!(
            document
                .search("absent", 0, false, STEP)
                .unwrap()
                .0
                .is_none()
        );
    }

    #[test]
    fn refuses_binary_files_and_documents_it_does_not_have() {
        let mut f = fixture("bin.dat", b"abc\0def");
        let error = f
            .op(
                0,
                LargeOp::Open {
                    path: "bin.dat".into(),
                },
            )
            .unwrap_err();
        assert!(error.to_string().contains("binary"), "{error}");
        assert!(f.op(7, LargeOp::Index).is_err());
        assert!(
            f.op(
                0,
                LargeOp::Open {
                    path: "../escape".into()
                }
            )
            .is_err()
        );
    }
}
