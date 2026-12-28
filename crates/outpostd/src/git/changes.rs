//! Many changed files at once: as one patch, and as one commit.

use super::{
    decode_diff_side, git, git_command, git_output, has_head, repository_prefix, require_repo_root,
    status, validate, validate_rev,
};
use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{GitDiffRef, GitReply};
use std::io::Read;
use std::process::Stdio;

/// How long a patch gets before the rest of its files are only named.
const PATCH_LIMIT: usize = 3 * 1024 * 1024;
/// An untracked file longer than this is only named.
const UNTRACKED_LIMIT: usize = 256 * 1024;
const FILE_START: &str = "diff --git ";

/// The changes from `base` (HEAD) to `target` (the working tree), one patch
/// of every file, or of `paths` when it names any. The patch names its files
/// as they are in `folder`.
pub fn patch(
    workspace: &Workspace,
    base: Option<GitDiffRef>,
    target: Option<GitDiffRef>,
    paths: &[String],
    folder: &str,
) -> Result<GitReply> {
    if repository_prefix(workspace)?.is_none() {
        bail!("open a Git repository first");
    }
    for path in paths {
        validate(path)?;
    }
    let base = base.unwrap_or_else(|| GitDiffRef::Commit { rev: "HEAD".into() });
    let target = target.unwrap_or(GitDiffRef::Worktree);
    let folder = match folder {
        "" => String::new(),
        folder => format!("{folder}/"),
    };
    let mut args: Vec<String> = [
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "--relative",
    ]
    .map(str::to_owned)
    .into();
    args.push(format!("--src-prefix=a/{folder}"));
    args.push(format!("--dst-prefix=b/{folder}"));
    match (&base, &target) {
        (GitDiffRef::Index, GitDiffRef::Worktree) => {}
        (GitDiffRef::Commit { rev }, GitDiffRef::Worktree) => args.push(tree(workspace, rev)?),
        (GitDiffRef::Commit { rev }, GitDiffRef::Index) => {
            args.push("--cached".into());
            args.push(tree(workspace, rev)?);
        }
        (GitDiffRef::Commit { rev: from }, GitDiffRef::Commit { rev: to }) => {
            args.push(tree(workspace, from)?);
            args.push(tree(workspace, to)?);
        }
        _ => bail!("these two states can't be compared"),
    }
    args.push("--".into());
    if paths.is_empty() {
        args.push(".".into());
    } else {
        args.extend(paths.iter().cloned());
    }

    let mut child = git_command(workspace.path(), &args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("launch Git")?;
    let mut stdout = child.stdout.take().context("capture Git stdout")?;
    let mut bytes = Vec::new();
    stdout
        .by_ref()
        .take(PATCH_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    let cut = bytes.len() > PATCH_LIMIT;
    drop(stdout);
    if cut {
        let _ = child.kill();
        let _ = child.wait();
    } else {
        let output = child.wait_with_output().context("wait for Git")?;
        ensure!(
            output.status.success(),
            "Git: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    let mut patch = String::from_utf8_lossy(&bytes).into_owned();
    let mut omitted = Vec::new();
    if cut {
        // The last file is not whole.
        let end = patch
            .rfind(&format!("\n{FILE_START}"))
            .map_or(0, |at| at + 1);
        patch.truncate(end);
        let shown = patch.matches(&format!("\n{FILE_START}")).count()
            + usize::from(patch.starts_with(FILE_START));
        args.insert(3, "--name-only".into());
        args.insert(4, "-z".into());
        let names = git(workspace, &args)?;
        omitted.extend(
            names
                .split(|byte| *byte == 0)
                .filter(|name| !name.is_empty())
                .skip(shown)
                .map(|name| String::from_utf8_lossy(name).into_owned()),
        );
    }
    if target == GitDiffRef::Worktree {
        add_untracked(workspace, paths, &folder, &mut patch, &mut omitted)?;
    }
    Ok(GitReply::Patch { patch, omitted })
}

/// What `rev` names. Before the first commit, and before a root commit,
/// there is nothing: Git's empty tree.
fn tree(workspace: &Workspace, rev: &str) -> Result<String> {
    validate_rev(rev)?;
    let found = |rev: &str| -> Result<Option<String>> {
        let spec = format!("{rev}^{{commit}}");
        let output = git_output(workspace.path(), ["rev-parse", "--verify", "-q", &spec])?;
        let sha = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        Ok((output.status.success() && !sha.is_empty()).then_some(sha))
    };
    if let Some(sha) = found(rev)? {
        return Ok(sha);
    }
    let root = match rev.strip_suffix('^') {
        Some(child) => found(child)?.is_some(),
        None => rev == "HEAD" && !has_head(workspace)?,
    };
    ensure!(root, "unknown Git revision: {rev}");
    let empty = git(workspace, ["hash-object", "-t", "tree", "--stdin"])?;
    Ok(String::from_utf8_lossy(&empty).trim().to_owned())
}

/// `git diff` leaves untracked files out; here they are files added whole.
fn add_untracked(
    workspace: &Workspace,
    paths: &[String],
    folder: &str,
    patch: &mut String,
    omitted: &mut Vec<String>,
) -> Result<()> {
    for entry in status(workspace)?.entries {
        if entry.staged != '?' || !(paths.is_empty() || paths.contains(&entry.path)) {
            continue;
        }
        // Unreadable, or gone since the status.
        let Ok(Some((bytes, long))) = workspace.read_diff_bytes(&entry.path, UNTRACKED_LIMIT)
        else {
            continue;
        };
        if long || patch.len() + bytes.len() > PATCH_LIMIT {
            omitted.push(entry.path);
            continue;
        }
        let (text, binary, _) = decode_diff_side(bytes, false);
        added(patch, &format!("{folder}{}", entry.path), &text, binary);
    }
    Ok(())
}

fn added(patch: &mut String, path: &str, text: &str, binary: bool) {
    use std::fmt::Write as _;
    let _ = writeln!(patch, "{FILE_START}a/{path} b/{path}\nnew file mode 100644");
    if binary {
        let _ = writeln!(patch, "Binary files /dev/null and b/{path} differ");
        return;
    }
    let count = text.lines().count();
    if count == 0 {
        return;
    }
    let _ = writeln!(patch, "--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{count} @@");
    for line in text.split_inclusive('\n') {
        patch.push('+');
        patch.push_str(line);
    }
    if !text.ends_with('\n') {
        patch.push_str("\n\\ No newline at end of file\n");
    }
}

/// Commits `paths` as they are on disk, whatever is staged of them, and
/// leaves what is staged of other files staged.
pub fn commit_paths(workspace: &Workspace, message: &str, paths: &[String]) -> Result<GitReply> {
    ensure!(!message.trim().is_empty(), "commit message cannot be empty");
    ensure!(!paths.is_empty(), "choose at least one file to commit");
    require_repo_root(workspace, "commit")?;
    let entries = status(workspace)?.entries;
    let mut chosen: Vec<&str> = Vec::new();
    let mut fresh: Vec<&str> = Vec::new();
    for path in paths {
        validate(path)?;
        let entry = entries
            .iter()
            .find(|entry| entry.path == *path)
            .with_context(|| format!("{path} has no Git changes"))?;
        chosen.push(path);
        // The other half of a rename goes along, or the old file stays.
        if let Some(original) = &entry.original_path {
            chosen.push(original);
        }
        if entry.staged == '?' {
            fresh.push(path);
        }
    }
    // `commit --only` knows only paths that Git has heard of.
    if !fresh.is_empty() {
        let mut args = vec!["add", "--intent-to-add", "--"];
        args.extend(&fresh);
        git(workspace, args)?;
    }
    let mut args = vec!["commit", "--quiet", "--only", "-m", message, "--"];
    args.extend(&chosen);
    if let Err(failure) = git(workspace, args) {
        if !fresh.is_empty() {
            let mut undo = vec!["reset", "-q", "--"];
            undo.extend(&fresh);
            let _ = git(workspace, undo);
        }
        return Err(failure);
    }
    let sha = git(workspace, ["rev-parse", "HEAD"])?;
    Ok(GitReply::CommitPaths {
        sha: String::from_utf8_lossy(&sha).trim().to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::super::tests::{git, write};
    use super::*;

    fn text(reply: GitReply) -> (String, Vec<String>) {
        let GitReply::Patch { patch, omitted } = reply else {
            unreachable!()
        };
        (patch, omitted)
    }

    fn patch(
        workspace: &Workspace,
        base: Option<GitDiffRef>,
        target: Option<GitDiffRef>,
        paths: &[String],
    ) -> Result<GitReply> {
        super::patch(workspace, base, target, paths, "")
    }

    fn commit(rev: &str) -> Option<GitDiffRef> {
        Some(GitDiffRef::Commit { rev: rev.into() })
    }

    #[test]
    fn one_patch_holds_every_change() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        write(root, "src/a.rs", "one\ntwo\n");
        write(root, "gone.txt", "bye\n");
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        // Before the first commit, everything is new.
        let (patch_text, _) = text(patch(&workspace, None, None, &[]).unwrap());
        assert_eq!(patch_text.matches("new file mode").count(), 2);

        git(root, &["add", "."]);
        git(root, &["commit", "-m", "First"]);
        write(root, "src/a.rs", "one\n2\n");
        git(root, &["add", "."]);
        write(root, "src/a.rs", "one\n2\nthree\n");
        std::fs::remove_file(root.join("gone.txt")).unwrap();
        write(root, "ünïcode name.txt", "no newline");
        std::fs::write(root.join("raw.bin"), [0, 1, 2]).unwrap();
        write(root, "long.txt", &"x\n".repeat(UNTRACKED_LIMIT));

        let (all, omitted) = text(patch(&workspace, None, None, &[]).unwrap());
        assert!(all.contains("diff --git a/src/a.rs b/src/a.rs\n"));
        assert!(all.contains("-two\n+2\n+three\n"));
        assert!(all.contains("deleted file mode"));
        assert!(
            all.contains("+++ b/ünïcode name.txt\n@@ -0,0 +1,1 @@\n+no newline\n\\ No newline")
        );
        assert!(all.contains("Binary files /dev/null and b/raw.bin differ\n"));
        assert_eq!(omitted, ["long.txt"]);

        let head = || commit("HEAD");
        let (staged, _) = text(patch(&workspace, head(), Some(GitDiffRef::Index), &[]).unwrap());
        assert!(staged.contains("+2\n") && !staged.contains("three"));
        let unstaged = patch(&workspace, Some(GitDiffRef::Index), None, &[]).unwrap();
        assert!(text(unstaged).0.contains("+three\n"));
        let only = patch(&workspace, None, None, &["gone.txt".into()]).unwrap();
        assert_eq!(text(only).0.matches(FILE_START).count(), 1);
        // A root commit has no parent to compare with.
        let (first, _) = text(patch(&workspace, commit("HEAD^"), head(), &[]).unwrap());
        assert_eq!(first.matches("new file mode").count(), 2);
        assert!(patch(&workspace, commit("nope"), None, &[]).is_err());
        assert!(patch(&workspace, commit("--output=x"), None, &[]).is_err());

        // Paths are the workspace's when it is a folder of the repository.
        let nested = Workspace::open(root.join("src").to_str().unwrap()).unwrap();
        let (inside, _) = text(patch(&nested, None, None, &[]).unwrap());
        assert!(inside.starts_with("diff --git a/a.rs b/a.rs\n"), "{inside}");
        assert_eq!(inside.matches(FILE_START).count(), 1);
    }

    #[test]
    fn a_long_patch_ends_after_a_whole_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        for name in ["a", "b", "c"] {
            write(root, name, "x\n");
        }
        git(root, &["add", "."]);
        git(root, &["commit", "-m", "First"]);
        let line = format!("{}\n", "y".repeat(99));
        for name in ["a", "b", "c"] {
            write(root, name, &line.repeat(PATCH_LIMIT / 150));
        }
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        let (shown, omitted) = text(patch(&workspace, None, None, &[]).unwrap());
        assert!(shown.len() <= PATCH_LIMIT && shown.ends_with('\n'));
        assert_eq!(shown.matches(FILE_START).count(), 1);
        assert_eq!(omitted, ["b", "c"]);
    }

    #[test]
    fn commits_only_the_chosen_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        git(root, &["config", "user.name", "Dev"]);
        git(root, &["config", "user.email", "dev@example.com"]);
        for name in ["a", "b", "old"] {
            write(root, name, &format!("{name}\n").repeat(9));
        }
        git(root, &["add", "."]);
        git(root, &["commit", "-m", "First"]);
        write(root, "a", "changed\n");
        write(root, "b", "staged\n");
        git(root, &["add", "b"]);
        git(root, &["mv", "old", "new"]);
        write(root, "fresh", "new\n");
        write(root, "left", "out\n");

        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        let chosen = ["a", "fresh", "new"].map(str::to_owned);
        commit_paths(&workspace, "Chosen", &chosen).unwrap();
        let left: Vec<_> = status(&workspace)
            .unwrap()
            .entries
            .into_iter()
            .map(|entry| (entry.path, entry.staged))
            .collect();
        assert_eq!(left, [("b".into(), 'M'), ("left".into(), '?')]);

        assert!(commit_paths(&workspace, " ", &chosen).is_err());
        assert!(commit_paths(&workspace, "x", &[]).is_err());
        assert!(commit_paths(&workspace, "x", &["a".into()]).is_err());
    }
}
