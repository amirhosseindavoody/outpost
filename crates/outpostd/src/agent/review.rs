//! What a session's agent changed, so that its user can keep or undo each
//! change and put files back as they were before a message.
//!
//! A file is read when a tool call says it will change it and again when the
//! call is done. So this covers the changes an agent makes with its editing
//! tools, and not what a command that it runs does to files.

#![allow(clippy::disallowed_methods, reason = "keeps the log in the state folder")]

use super::tools::Piece;
use crate::workspace::Workspace;
use anyhow::{Context, Result, ensure};
use outpost_protocol::{AgentChange, AgentHunk, AgentReviewFile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use similar::{DiffOp, DiffTag, TextDiff};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

const MAX_FILE: u64 = 1024 * 1024;
/// Text kept for going back. Past this the oldest messages are forgotten.
const MAX_KEPT: usize = 32 * 1024 * 1024;
const MAX_FILES: usize = 1_000;
const CONTEXT: usize = 3;

/// A file's text, or `None` when there is no file.
type Text = Option<String>;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Review {
    /// Each changed file as it was before the first change that nobody kept.
    base: BTreeMap<String, Text>,
    turns: Vec<Turn>,
    /// Files of calls still at work: call and path to the text before it.
    #[serde(skip)]
    open: BTreeMap<(String, String), Text>,
}

#[derive(Serialize, Deserialize)]
struct Turn {
    /// The event of the message that started it.
    seq: u64,
    files: BTreeMap<String, Change>,
}

#[derive(Serialize, Deserialize)]
struct Change {
    before: Text,
    after: Text,
}

/// What reading a file for the review found.
pub(super) enum Read {
    Text(Text),
    /// Too large, not text, or not a plain file: left out of the review.
    Skip,
}

pub(super) fn read(root: &Path, path: &str) -> Read {
    let full = root.join(path);
    let metadata = match std::fs::symlink_metadata(&full) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Read::Text(None),
        Err(_) => return Read::Skip,
    };
    if !metadata.is_file() || metadata.len() > MAX_FILE {
        return Read::Skip;
    }
    match std::fs::read(&full).map(String::from_utf8) {
        Ok(Ok(text)) if !text.contains('\0') => Read::Text(Some(text)),
        _ => Read::Skip,
    }
}

impl Review {
    pub(super) fn load(dir: &Path) -> Self {
        std::fs::read(dir.join("review.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub(super) fn save(&self, dir: &Path) {
        let path = dir.join("review.json");
        if self.base.is_empty() && self.turns.is_empty() {
            let _ = std::fs::remove_file(path);
            return;
        }
        let temporary = dir.join("review.json.tmp");
        if let Ok(text) = serde_json::to_vec(self)
            && std::fs::write(&temporary, text).is_ok()
        {
            let _ = std::fs::rename(&temporary, path);
        }
    }

    /// Whether the call's file was read before its change.
    pub(super) fn knows(&self, call: &str, path: &str) -> bool {
        self.open.contains_key(&(call.to_owned(), path.to_owned()))
    }

    /// Remembers a file that `call` is about to change. An agent that needn't
    /// ask may have changed it already; the piece it replaces shows that, and
    /// is put back to get the text before.
    pub(super) fn begin(&mut self, call: &str, path: &str, now: Text, piece: Option<&Piece>) {
        if self.open.len() >= MAX_FILES {
            self.open.clear();
        }
        let before = match (now, piece) {
            (Some(now), Some(piece)) => before_piece(now, piece),
            (now, _) => now,
        };
        self.open
            .insert((call.to_owned(), path.to_owned()), before);
    }

    /// Notes what the call did to the file and returns it as a patch. An agent
    /// may tell of a call only once the file is written; then `piece` has what
    /// was there before.
    pub(super) fn finish(
        &mut self,
        call: &str,
        seq: u64,
        path: &str,
        after: Text,
        piece: Option<&Piece>,
    ) -> Option<String> {
        let mut before = self.open.remove(&(call.to_owned(), path.to_owned()))?;
        if before == after
            && let (Some(text), Some(piece)) = (&after, piece)
        {
            before = undone(text, piece).unwrap_or(before);
        }
        if before == after {
            return None;
        }
        let patch = patch(path, before.as_deref(), after.as_deref());
        if !self.base.contains_key(path) {
            if self.base.len() >= MAX_FILES {
                return Some(patch);
            }
            self.base.insert(path.to_owned(), before.clone());
        }
        if self.turns.last().is_none_or(|turn| turn.seq != seq) {
            self.turns.push(Turn {
                seq,
                files: BTreeMap::new(),
            });
        }
        if let Some(turn) = self.turns.last_mut() {
            turn.files
                .entry(path.to_owned())
                .and_modify(|change| change.after = after.clone())
                .or_insert(Change { before, after });
        }
        self.trim();
        Some(patch)
    }

    /// The call was let through only now: what its files hold counts from here.
    pub(super) fn reread(&mut self, root: &Path, call: &str) {
        for ((open, path), before) in &mut self.open {
            if open == call
                && let Read::Text(now) = read(root, path)
            {
                *before = now;
            }
        }
    }

    pub(super) fn drop_call(&mut self, call: &str) {
        self.open.retain(|(open, _), _| open != call);
    }

    fn trim(&mut self) {
        let size = |text: &Text| text.as_ref().map_or(0, String::len);
        let mut total: usize = self
            .turns
            .iter()
            .flat_map(|turn| turn.files.values())
            .map(|change| size(&change.before) + size(&change.after))
            .sum();
        while total > MAX_KEPT && self.turns.len() > 1 {
            total -= self.turns[0]
                .files
                .values()
                .map(|change| size(&change.before) + size(&change.after))
                .sum::<usize>();
            self.turns.remove(0);
        }
    }

    #[cfg(test)]
    fn is_empty(&self) -> bool {
        self.base.is_empty()
    }

    /// The changes nobody kept or undid yet, as the files are now.
    pub(super) fn files(&mut self, root: &Path) -> Vec<AgentReviewFile> {
        let mut files = Vec::new();
        self.base.retain(|path, base| {
            let Read::Text(now) = read(root, path) else {
                return true;
            };
            if *base == now {
                return false;
            }
            files.push(file(path, base.as_deref(), now.as_deref()));
            true
        });
        files
    }

    /// Keeps or undoes one change, a file's or all of them, and returns the
    /// files it wrote. `free` refuses a file that has unsaved edits.
    pub(super) fn settle(
        &mut self,
        workspace: &Workspace,
        keep: bool,
        path: Option<&str>,
        hunk: Option<&str>,
        free: impl Fn(&str) -> Result<()>,
    ) -> Result<Vec<String>> {
        let paths: Vec<String> = match path {
            Some(path) => {
                ensure!(
                    self.base.contains_key(path),
                    "{path} has no changes to review"
                );
                vec![path.to_owned()]
            }
            None => self.base.keys().cloned().collect(),
        };
        let mut written = Vec::new();
        for path in paths {
            let base = self.base[&path].clone();
            let Read::Text(now) = read(workspace.path(), &path) else {
                anyhow::bail!("{path} can't be read");
            };
            if let (Some(hunk), Some(old), Some(new)) = (hunk, &base, &now) {
                let merged = take_hunk(old, new, &path, hunk, keep)
                    .context("the file changed meanwhile; look at the change again")?;
                if keep {
                    self.base.insert(path.clone(), Some(merged));
                } else {
                    free(&path)?;
                    put(workspace, &path, Some(&merged))?;
                    written.push(path.clone());
                }
            } else if keep {
                self.base.remove(&path);
            } else {
                free(&path)?;
                put(workspace, &path, base.as_deref())?;
                written.push(path.clone());
                self.base.remove(&path);
            }
            if let Some(base) = self.base.get(&path)
                && matches!(read(workspace.path(), &path), Read::Text(now) if now == *base)
            {
                self.base.remove(&path);
            }
        }
        Ok(written)
    }

    /// Puts files back as they were before the message at `seq`, newest
    /// message first. A file that changed after the agent's work stays.
    pub(super) fn restore(
        &mut self,
        workspace: &Workspace,
        seq: u64,
        check: bool,
        free: impl Fn(&str) -> Result<()>,
    ) -> Result<(Vec<String>, Vec<String>)> {
        // Before the first of those messages, and after the last.
        let mut ends: BTreeMap<String, (Text, Text)> = BTreeMap::new();
        for turn in self.turns.iter().filter(|turn| turn.seq >= seq) {
            for (path, change) in &turn.files {
                ends.entry(path.clone())
                    .and_modify(|(_, after)| *after = change.after.clone())
                    .or_insert((change.before.clone(), change.after.clone()));
            }
        }
        let (mut files, mut skipped) = (Vec::new(), Vec::new());
        for (path, (before, after)) in ends {
            let now = read(workspace.path(), &path);
            if matches!(&now, Read::Text(now) if *now == before) {
                continue;
            }
            if !matches!(&now, Read::Text(now) if *now == after) || free(&path).is_err() {
                skipped.push(path);
                continue;
            }
            if !check {
                put(workspace, &path, before.as_deref())?;
                if self.base.get(&path) == Some(&before) {
                    self.base.remove(&path);
                }
            }
            files.push(path);
        }
        if !check {
            self.turns.retain(|turn| turn.seq < seq);
        }
        Ok((files, skipped))
    }
}

fn before_piece(now: String, piece: &Piece) -> Text {
    let Some(old) = piece.old.as_deref() else {
        // A file the call makes, or one that is there already.
        return (piece.new != now).then_some(now);
    };
    if !old.is_empty() && now == piece.new {
        return Some(old.to_owned());
    }
    if old.is_empty() || piece.new.is_empty() || old == piece.new || now.contains(old) {
        return Some(now);
    }
    if now.matches(piece.new.as_str()).count() == 1 {
        return Some(now.replacen(&piece.new, old, 1));
    }
    Some(now)
}

/// The text before `piece`, which is in `after`. `None` when that can't be told.
fn undone(after: &str, piece: &Piece) -> Option<Text> {
    match piece.old.as_deref() {
        old if after == piece.new && old != Some("") => Some(old.map(str::to_owned)),
        Some(old) if !old.is_empty() && after.matches(piece.new.as_str()).count() == 1 => {
            Some(Some(after.replacen(&piece.new, old, 1)))
        }
        _ => None,
    }
}

fn put(workspace: &Workspace, path: &str, text: Option<&str>) -> Result<()> {
    match text {
        Some(text) => {
            workspace.ensure_parent_dirs(path)?;
            workspace.write_file_bytes(path, text.as_bytes(), false, None)
        }
        None => workspace.remove_file(path),
    }
}

fn file(path: &str, base: Option<&str>, now: Option<&str>) -> AgentReviewFile {
    let (old, new) = (base.unwrap_or(""), now.unwrap_or(""));
    let diff = TextDiff::from_lines(old, new);
    let hunks: Vec<_> = diff
        .grouped_ops(CONTEXT)
        .iter()
        .map(|ops| hunk(&diff, path, ops))
        .collect();
    let (mut additions, mut deletions) = (0, 0);
    for op in diff.ops() {
        if op.tag() != DiffTag::Equal {
            additions += op.new_range().len() as u32;
            deletions += op.old_range().len() as u32;
        }
    }
    AgentReviewFile {
        path: path.to_owned(),
        change: match (base, now) {
            (None, _) => AgentChange::Added,
            (_, None) => AgentChange::Deleted,
            _ => AgentChange::Modified,
        },
        additions,
        deletions,
        hunks,
    }
}

fn hunk(diff: &TextDiff<'_, '_, '_, str>, path: &str, ops: &[DiffOp]) -> AgentHunk {
    let patch = hunk_text(diff, ops);
    let mut hasher = Sha256::new();
    hasher.update(path);
    hasher.update([0]);
    hasher.update(&patch);
    let mut id = String::with_capacity(16);
    for byte in &hasher.finalize()[..8] {
        let _ = write!(id, "{byte:02x}");
    }
    let line = ops
        .iter()
        .find(|op| op.tag() != DiffTag::Equal)
        .map_or(1, |op| op.new_range().start as u32 + 1);
    AgentHunk { id, line, patch }
}

fn hunk_text(diff: &TextDiff<'_, '_, '_, str>, ops: &[DiffOp]) -> String {
    let (Some(first), Some(last)) = (ops.first(), ops.last()) else {
        return String::new();
    };
    let range = |start: usize, end: usize| {
        // An empty side names the line before it, as `diff -u` does.
        let from = if end > start { start + 1 } else { start };
        format!("{from},{}", end - start)
    };
    let mut text = format!(
        "@@ -{} +{} @@\n",
        range(first.old_range().start, last.old_range().end),
        range(first.new_range().start, last.new_range().end)
    );
    for change in ops.iter().flat_map(|op| diff.iter_changes(op)) {
        text.push_str(&change.tag().to_string());
        text.push_str(change.value());
        if change.missing_newline() {
            text.push_str("\n\\ No newline at end of file\n");
        }
    }
    text
}

pub(super) fn patch(path: &str, before: Option<&str>, after: Option<&str>) -> String {
    let diff = TextDiff::from_lines(before.unwrap_or(""), after.unwrap_or(""));
    let side = |prefix: &str, text: Option<&str>| match text {
        Some(_) => format!("{prefix}/{path}"),
        None => "/dev/null".to_owned(),
    };
    let mut text = format!("--- {}\n+++ {}\n", side("a", before), side("b", after));
    for ops in diff.grouped_ops(CONTEXT) {
        text.push_str(&hunk_text(&diff, &ops));
    }
    text
}

/// The old text with one change put in (`keep`), or the new text with it
/// taken out. `None` when no change has that id any more.
fn take_hunk(old: &str, new: &str, path: &str, id: &str, keep: bool) -> Option<String> {
    let diff = TextDiff::from_lines(old, new);
    let groups = diff.grouped_ops(CONTEXT);
    let ops = groups.iter().find(|ops| hunk(&diff, path, ops).id == id)?;
    let (olds, news) = (diff.old_slices(), diff.new_slices());
    let (into, from) = if keep { (olds, news) } else { (news, olds) };
    let mut text = String::with_capacity(old.len().max(new.len()));
    let mut at = 0;
    for op in ops.iter().filter(|op| op.tag() != DiffTag::Equal) {
        let (replace, with) = if keep {
            (op.old_range(), op.new_range())
        } else {
            (op.new_range(), op.old_range())
        };
        text.extend(into[at..replace.start].iter().copied());
        text.extend(from[with].iter().copied());
        at = replace.end;
    }
    text.extend(into[at..].iter().copied());
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> (std::path::PathBuf, Workspace) {
        let root = std::env::temp_dir().join(format!("outpost-review-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = crate::host::canonicalize(&root).unwrap();
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        (root, workspace)
    }

    fn now(root: &Path, path: &str) -> Text {
        match read(root, path) {
            Read::Text(text) => text,
            Read::Skip => panic!("skipped {path}"),
        }
    }

    /// One call of the agent: reads the file, writes it, reads it again.
    fn edit(review: &mut Review, root: &Path, seq: u64, path: &str, text: Option<&str>) {
        let call = format!("{seq}-{path}");
        review.begin(&call, path, now(root, path), None);
        match text {
            Some(text) => std::fs::write(root.join(path), text).unwrap(),
            None => std::fs::remove_file(root.join(path)).unwrap(),
        }
        review.finish(&call, seq, path, now(root, path), None);
    }

    #[test]
    fn a_call_that_comes_after_its_change_says_what_was_there() {
        let (root, _) = fixture("late");
        let piece = |old: Option<&str>, new: &str| Piece {
            path: "a.txt".into(),
            old: old.map(str::to_owned),
            new: new.into(),
        };
        let told = |text: &str, piece: &Piece| {
            std::fs::write(root.join("a.txt"), text).unwrap();
            let mut review = Review::default();
            review.begin("c", "a.txt", now(&root, "a.txt"), None);
            review.finish("c", 1, "a.txt", now(&root, "a.txt"), Some(piece));
            review.base.get("a.txt").cloned()
        };
        assert_eq!(told("made\n", &piece(None, "made\n")), Some(None));
        // The whole text, which has the old one in it, and a part of it.
        assert_eq!(told("1\n2\n", &piece(Some("1\n"), "1\n2\n")), Some(Some("1\n".into())));
        assert_eq!(told("1\ntwo\n", &piece(Some("2"), "two")), Some(Some("1\n2\n".into())));
        assert_eq!(told("two two\n", &piece(Some("2"), "two")), None);
        let _ = std::fs::remove_dir_all(root);
    }

    const LINES: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n";

    #[test]
    fn each_change_is_kept_or_undone_by_itself() {
        let (root, workspace) = fixture("hunks");
        std::fs::write(root.join("a.txt"), LINES).unwrap();
        let mut review = Review::default();
        let changed = LINES.replace("2\n3", "two\n3").replace("11\n", "11\n11b\n");
        edit(&mut review, &root, 1, "a.txt", Some(&changed));
        let files = review.files(&root);
        assert_eq!(files.len(), 1);
        assert_eq!((files[0].additions, files[0].deletions), (2, 1));
        assert_eq!(files[0].hunks.len(), 2);
        assert_eq!(files[0].hunks[0].line, 2);
        assert!(files[0].hunks[0].patch.starts_with("@@ -1,5 +1,5 @@\n 1\n-2\n+two\n"));

        let free = |_: &str| Ok(());
        let second = files[0].hunks[1].id.clone();
        review
            .settle(&workspace, false, Some("a.txt"), Some(&second), free)
            .unwrap();
        assert_eq!(now(&root, "a.txt"), Some(LINES.replace("2\n3", "two\n3")));
        assert!(
            review
                .settle(&workspace, false, Some("a.txt"), Some(&second), free)
                .is_err()
        );
        let first = review.files(&root)[0].hunks[0].id.clone();
        review
            .settle(&workspace, true, Some("a.txt"), Some(&first), free)
            .unwrap();
        assert!(review.files(&root).is_empty() && review.is_empty());
        assert_eq!(now(&root, "a.txt"), Some(LINES.replace("2\n3", "two\n3")));
        // Windows deletes no folder that is still open.
        drop(workspace);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn undoing_everything_removes_new_files_and_brings_deleted_ones_back() {
        let (root, workspace) = fixture("all");
        std::fs::write(root.join("old.txt"), "old\n").unwrap();
        let mut review = Review::default();
        edit(&mut review, &root, 1, "new.txt", Some("new\n"));
        edit(&mut review, &root, 1, "old.txt", None);
        let changes: Vec<_> = review.files(&root).iter().map(|file| file.change).collect();
        assert_eq!(changes, [AgentChange::Added, AgentChange::Deleted]);
        let refuse = |_: &str| anyhow::bail!("unsaved");
        assert!(review.settle(&workspace, false, None, None, refuse).is_err());
        review
            .settle(&workspace, false, None, None, |_| Ok(()))
            .unwrap();
        assert_eq!(now(&root, "new.txt"), None);
        assert_eq!(now(&root, "old.txt").as_deref(), Some("old\n"));
        assert!(review.is_empty());
        // Windows deletes no folder that is still open.
        drop(workspace);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn going_back_leaves_files_that_changed_since() {
        let (root, workspace) = fixture("restore");
        std::fs::write(root.join("a.txt"), "a0\n").unwrap();
        std::fs::write(root.join("b.txt"), "b0\n").unwrap();
        let mut review = Review::default();
        edit(&mut review, &root, 1, "a.txt", Some("a1\n"));
        edit(&mut review, &root, 5, "a.txt", Some("a2\n"));
        edit(&mut review, &root, 5, "b.txt", Some("b1\n"));
        edit(&mut review, &root, 5, "c.txt", Some("c1\n"));
        std::fs::write(root.join("b.txt"), "mine\n").unwrap();
        let free = |_: &str| Ok(());
        let (files, skipped) = review.restore(&workspace, 5, true, free).unwrap();
        assert_eq!((files, skipped), (vec!["a.txt".into(), "c.txt".into()], vec!["b.txt".into()]));
        assert_eq!(now(&root, "a.txt").as_deref(), Some("a2\n"));
        review.restore(&workspace, 5, false, free).unwrap();
        assert_eq!(now(&root, "a.txt").as_deref(), Some("a1\n"));
        assert_eq!(now(&root, "b.txt").as_deref(), Some("mine\n"));
        assert_eq!(now(&root, "c.txt"), None);
        review.restore(&workspace, 1, false, free).unwrap();
        assert_eq!(now(&root, "a.txt").as_deref(), Some("a0\n"));
        // Windows deletes no folder that is still open.
        drop(workspace);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_change_that_was_faster_than_the_report_is_still_found() {
        let before = |now: &str, old: Option<&str>, new: &str| {
            let piece = Piece {
                path: "a".into(),
                old: old.map(str::to_owned),
                new: new.into(),
            };
            before_piece(now.into(), &piece)
        };
        let world = Some("world");
        assert_eq!(before("x there", world, "there").as_deref(), Some("x world"));
        assert_eq!(before("x world", world, "there").as_deref(), Some("x world"));
        assert_eq!(before("new file", None, "new file"), None);
        assert_eq!(before("was here", None, "new file").as_deref(), Some("was here"));
        // Only a call that says so made the file: undoing it deletes the file.
        assert_eq!(before("all new", Some(""), "all new").as_deref(), Some("all new"));
    }

    #[test]
    fn a_patch_names_both_sides_and_a_missing_newline() {
        assert_eq!(
            patch("a", None, Some("x\n")),
            "--- /dev/null\n+++ b/a\n@@ -0,0 +1,1 @@\n+x\n"
        );
        assert_eq!(
            patch("a", Some("x"), Some("y\n")),
            "--- a/a\n+++ b/a\n@@ -1,1 +1,1 @@\n-x\n\\ No newline at end of file\n+y\n"
        );
    }
}
