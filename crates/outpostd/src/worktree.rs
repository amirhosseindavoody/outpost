use crate::git::{git_output, git_toplevel, require_repo_root};
use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::GitWorktree;
use std::fs;
use std::path::{Component, Path, PathBuf};

const GIT_TEXT_LIMIT: usize = 4 * 1024 * 1024;

struct ListedWorktree {
    path: String,
    head: String,
    branch: Option<String>,
    locked: bool,
    prunable: bool,
}

pub fn list(workspace: &Workspace) -> Result<Vec<GitWorktree>> {
    if git_toplevel(workspace)?.is_none() {
        bail!("open a Git repository first");
    }
    let text = git_text(workspace.path(), &["worktree", "list", "--porcelain"])?;
    let listed = parse_worktree_porcelain(&text);
    let mut worktrees = Vec::with_capacity(listed.len());
    for (index, item) in listed.into_iter().enumerate() {
        let path = PathBuf::from(&item.path);
        let (dirty, ahead, behind) = if path.is_dir() {
            status_counts(&path)?
        } else {
            (0, 0, 0)
        };
        worktrees.push(GitWorktree {
            path: item.path,
            head: item.head,
            branch: item.branch,
            is_main: index == 0,
            is_current: paths_equal(&path, workspace.path()),
            locked: item.locked,
            prunable: item.prunable,
            dirty,
            ahead,
            behind,
        });
    }
    Ok(worktrees)
}

pub fn add(
    workspace: &Workspace,
    path: &str,
    branch: &str,
    create_branch: bool,
    base: Option<&str>,
) -> Result<Vec<GitWorktree>> {
    require_repo_root(workspace, "add a worktree")?;
    let repo = git_toplevel(workspace)?.context("workspace is not a Git repository")?;
    let branch = canonical_branch(workspace.path(), branch)?;
    if create_branch {
        if let Some(base) = base {
            validate_base(base)?;
        }
    } else if base.is_some() {
        bail!("base is only used when creating a branch");
    }
    let destination = absolute_worktree_path(&repo, path)?;
    ensure_destination_available(&destination)?;
    let dest = destination
        .to_str()
        .context("worktree path is not UTF-8")?
        .to_owned();
    let mut args = vec!["worktree".to_owned(), "add".to_owned()];
    if create_branch {
        args.push("-b".to_owned());
        args.push(branch);
        args.push(dest);
        if let Some(base) = base {
            args.push(base.to_owned());
        }
    } else {
        args.push(dest);
        args.push(branch);
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_git(workspace.path(), &arg_refs)?;
    list(workspace)
}

pub fn remove(workspace: &Workspace, path: &str) -> Result<Vec<GitWorktree>> {
    require_repo_root(workspace, "remove a worktree")?;
    let repo = git_toplevel(workspace)?.context("workspace is not a Git repository")?;
    let requested = absolute_worktree_path(&repo, path)?;
    let current = list(workspace)?;
    let Some(target) = current
        .iter()
        .find(|item| paths_equal(Path::new(&item.path), &requested))
    else {
        bail!("no worktree at {}", requested.display());
    };
    if target.is_main {
        bail!("cannot remove the main worktree at {}", target.path);
    }
    if target.locked {
        bail!("cannot remove locked worktree at {}", target.path);
    }
    if target.dirty > 0 {
        bail!(
            "cannot remove worktree at {} while it has {} changed or untracked paths",
            target.path,
            target.dirty
        );
    }
    let remove_path = target.path.clone();
    run_git(workspace.path(), &["worktree", "remove", &remove_path])?;
    run_git(workspace.path(), &["worktree", "prune"])?;
    list(workspace)
}

fn git_text(cwd: &Path, args: &[&str]) -> Result<String> {
    let output = git_output(cwd, args.iter().copied())?;
    if !output.status.success() {
        bail!("Git: {}", git_failure(&output));
    }
    ensure!(
        output.stdout.len() <= GIT_TEXT_LIMIT,
        "Git output exceeds 4 MiB"
    );
    String::from_utf8(output.stdout).context("Git output is not UTF-8")
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<()> {
    let output = git_output(cwd, args.iter().copied())?;
    if output.status.success() {
        return Ok(());
    }
    bail!("Git: {}", git_failure(&output));
}

fn git_failure(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if stdout.is_empty() {
        "git command failed".to_owned()
    } else {
        stdout
    }
}

fn canonical_branch(cwd: &Path, branch: &str) -> Result<String> {
    ensure!(!branch.is_empty(), "branch name cannot be empty");
    ensure!(
        !branch.contains(['\0', '\n', '\r']),
        "invalid branch name '{branch}'"
    );
    let output = git_output(cwd, ["check-ref-format", "--branch", branch])?;
    if !output.status.success() {
        let detail = git_failure(&output);
        bail!("invalid branch name '{branch}': {detail}");
    }
    let name = String::from_utf8(output.stdout).context("branch name is not UTF-8")?;
    let name = name.trim();
    ensure!(!name.is_empty(), "invalid branch name '{branch}'");
    Ok(name.to_owned())
}

fn validate_base(base: &str) -> Result<()> {
    ensure!(!base.is_empty(), "base revision cannot be empty");
    ensure!(
        !base.starts_with('-') && !base.contains(['\0', '\n', '\r', ' ', '\t']),
        "invalid base revision '{base}'"
    );
    Ok(())
}

fn absolute_worktree_path(repo_root: &Path, path: &str) -> Result<PathBuf> {
    ensure!(!path.is_empty(), "worktree path cannot be empty");
    ensure!(
        !path.contains(['\0', '\n', '\r']),
        "worktree path contains unsupported characters"
    );
    let raw = Path::new(path);
    let joined = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        let parent = repo_root
            .parent()
            .context("repository has no parent directory")?;
        parent.join(raw)
    };
    let normalized = normalize_lexical(&joined);
    ensure!(
        normalized.is_absolute(),
        "worktree path must be absolute or relative to the repository parent"
    );
    Ok(normalized)
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if out
                    .components()
                    .next_back()
                    .is_some_and(|part| matches!(part, Component::Normal(_)))
                {
                    out.pop();
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn ensure_destination_available(path: &Path) -> Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error).context("inspect worktree path"),
    };
    if meta.file_type().is_dir() && dir_is_empty(path)? {
        return Ok(());
    }
    bail!(
        "worktree path already exists and is not an empty directory: {}",
        path.display()
    );
}

fn dir_is_empty(path: &Path) -> Result<bool> {
    let mut entries = fs::read_dir(path).with_context(|| format!("read {}", path.display()))?;
    Ok(entries.next().is_none())
}

fn paths_equal(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    match (fs::canonicalize(left), fs::canonicalize(right)) {
        (Ok(left), Ok(right)) => left == right,
        _ => normalize_lexical(left) == normalize_lexical(right),
    }
}

fn parse_worktree_porcelain(text: &str) -> Vec<ListedWorktree> {
    let mut out = Vec::new();
    let mut current: Option<ListedWorktree> = None;
    for line in text.lines() {
        if line.is_empty() {
            push_worktree(&mut out, current.take());
            continue;
        }
        if let Some(path) = line.strip_prefix("worktree ") {
            push_worktree(&mut out, current.take());
            current = Some(ListedWorktree {
                path: path.to_owned(),
                head: String::new(),
                branch: None,
                locked: false,
                prunable: false,
            });
            continue;
        }
        let Some(item) = current.as_mut() else {
            continue;
        };
        if let Some(head) = line.strip_prefix("HEAD ") {
            item.head = head.trim().to_owned();
        } else if let Some(branch) = line.strip_prefix("branch ") {
            let branch = branch.trim();
            item.branch = Some(
                branch
                    .strip_prefix("refs/heads/")
                    .unwrap_or(branch)
                    .to_owned(),
            );
        } else if line == "detached" || line == "bare" {
            item.branch = None;
        } else if line == "locked" || line.starts_with("locked ") {
            item.locked = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            item.prunable = true;
        }
    }
    push_worktree(&mut out, current);
    out
}

fn push_worktree(out: &mut Vec<ListedWorktree>, item: Option<ListedWorktree>) {
    if let Some(item) = item
        && !item.path.is_empty()
    {
        out.push(item);
    }
}

fn status_counts(path: &Path) -> Result<(u32, u32, u32)> {
    let text = git_text(path, &["status", "--porcelain=v1", "-b"])?;
    let (ahead, behind, dirty) = parse_status(&text);
    Ok((dirty, ahead, behind))
}

fn parse_status(text: &str) -> (u32, u32, u32) {
    let mut ahead = 0;
    let mut behind = 0;
    let mut dirty = 0u32;
    for line in text.lines() {
        if line.starts_with("##") {
            let (next_ahead, next_behind) = parse_ahead_behind(line);
            ahead = next_ahead;
            behind = next_behind;
        } else if !line.is_empty() {
            dirty = dirty.saturating_add(1);
        }
    }
    (ahead, behind, dirty)
}

fn parse_ahead_behind(header: &str) -> (u32, u32) {
    let Some(open) = header.rfind('[') else {
        return (0, 0);
    };
    let Some(close) = header[open + 1..].find(']') else {
        return (0, 0);
    };
    let inside = &header[open + 1..open + 1 + close];
    let mut ahead = 0u32;
    let mut behind = 0u32;
    for part in inside.split(',') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix("ahead ") {
            ahead = value.trim().parse().unwrap_or(0);
        } else if let Some(value) = part.strip_prefix("behind ") {
            behind = value.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(cwd: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(["-c", "user.name=Dev", "-c", "user.email=dev@example.com"])
            .args(args)
            .current_dir(cwd)
            .output()
            .expect("launch git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(root: &Path) {
        fs::create_dir_all(root).unwrap();
        git(root, &["init", "-b", "main"]);
        fs::write(root.join("readme.txt"), "hello\n").unwrap();
        git(root, &["add", "readme.txt"]);
        git(root, &["commit", "-m", "initial"]);
    }

    fn open(root: &Path) -> Workspace {
        Workspace::open(root.to_str().unwrap()).unwrap()
    }

    fn branch_exists(root: &Path, branch: &str) -> bool {
        Command::new("git")
            .args([
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ])
            .current_dir(root)
            .status()
            .expect("launch git")
            .success()
    }

    #[test]
    fn parses_ahead_behind_from_status_header() {
        assert_eq!(parse_ahead_behind("## main"), (0, 0));
        assert_eq!(parse_ahead_behind("## main...origin/main"), (0, 0));
        assert_eq!(
            parse_ahead_behind("## main...origin/main [ahead 2]"),
            (2, 0)
        );
        assert_eq!(
            parse_ahead_behind("## main...origin/main [behind 3]"),
            (0, 3)
        );
        assert_eq!(
            parse_ahead_behind("## feature...origin/feature [ahead 4, behind 5]"),
            (4, 5)
        );
        assert_eq!(parse_ahead_behind("## main...origin/main [gone]"), (0, 0));
        assert_eq!(parse_ahead_behind("## HEAD (no branch)"), (0, 0));
        let (ahead, behind, dirty) = parse_status(
            "## feature...origin/feature [ahead 1, behind 2]\n M src/main.rs\n?? new.txt\n",
        );
        assert_eq!((ahead, behind, dirty), (1, 2, 2));
    }

    #[test]
    fn parses_worktree_porcelain_flags() {
        let parsed = parse_worktree_porcelain(
            "\
worktree /repo
HEAD abcdef
branch refs/heads/main

worktree /repo-detached
HEAD 1234
detached

worktree /missing
HEAD abcdef
branch refs/heads/old
locked reason
prunable gitdir file points to non-existent location
",
        );
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].branch.as_deref(), Some("main"));
        assert_eq!(parsed[0].head, "abcdef");
        assert!(parsed[1].branch.is_none());
        assert!(parsed[2].locked);
        assert!(parsed[2].prunable);
        assert_eq!(parsed[2].branch.as_deref(), Some("old"));
    }

    #[test]
    fn lists_main_and_added_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root);
        let workspace = open(&root);
        let added = add(&workspace, "feature-wt", "feature", true, Some("main")).unwrap();
        assert_eq!(added.len(), 2);
        let main = added.iter().find(|item| item.is_main).unwrap();
        let linked = added.iter().find(|item| !item.is_main).unwrap();
        assert!(main.is_current);
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert!(!main.head.is_empty());
        assert_eq!(linked.branch.as_deref(), Some("feature"));
        assert_eq!(linked.head, main.head);
        assert!(!linked.is_current);
        assert!(!linked.locked);
        assert_eq!(linked.dirty, 0);
        assert_eq!(linked.ahead, 0);
        assert_eq!(linked.behind, 0);
        assert_eq!(
            fs::canonicalize(&linked.path).unwrap(),
            fs::canonicalize(dir.path().join("feature-wt")).unwrap()
        );

        let listed = list(&workspace).unwrap();
        assert_eq!(listed, added);
    }

    #[test]
    fn add_rejects_invalid_branch_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root);
        let workspace = open(&root);
        let error = add(&workspace, "bad-wt", "bad..name", true, None).unwrap_err();
        let message = format!("{error:#}");
        assert!(message.contains("invalid branch name"), "{message}");
        assert!(!dir.path().join("bad-wt").exists());
        assert_eq!(list(&workspace).unwrap().len(), 1);
    }

    #[test]
    fn remove_refuses_dirty_and_main_and_keeps_clean_branch() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root);
        let workspace = open(&root);
        add(&workspace, "feature-wt", "feature", true, None).unwrap();
        let linked = dir.path().join("feature-wt");
        fs::write(linked.join("dirty.txt"), "changed\n").unwrap();

        let dirty = remove(&workspace, "feature-wt").unwrap_err();
        let dirty_message = format!("{dirty:#}");
        assert!(
            dirty_message.contains("changed or untracked"),
            "{dirty_message}"
        );
        assert!(linked.join("dirty.txt").exists());
        assert!(branch_exists(&root, "feature"));

        let main_error = remove(&workspace, root.to_str().unwrap()).unwrap_err();
        let main_message = format!("{main_error:#}");
        assert!(main_message.contains("main worktree"), "{main_message}");
        assert!(root.join(".git").is_dir());

        fs::remove_file(linked.join("dirty.txt")).unwrap();
        let remaining = remove(&workspace, "feature-wt").unwrap();
        assert_eq!(remaining.len(), 1);
        assert!(remaining[0].is_main);
        assert!(!linked.exists());
        assert!(branch_exists(&root, "feature"));
    }

    #[test]
    fn remove_refuses_locked_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        init_repo(&root);
        let workspace = open(&root);
        let added = add(&workspace, "locked-wt", "locked-branch", true, None).unwrap();
        let linked = added.iter().find(|item| !item.is_main).unwrap();
        git(&root, &["worktree", "lock", &linked.path]);
        let error = remove(&workspace, "locked-wt").unwrap_err();
        let message = format!("{error:#}");
        assert!(message.contains("locked"), "{message}");
        assert!(Path::new(&linked.path).exists());
        assert!(branch_exists(&root, "locked-branch"));
    }

    #[test]
    fn list_reports_ahead_against_upstream() {
        let dir = tempfile::tempdir().unwrap();
        let bare = dir.path().join("bare");
        let root = dir.path().join("repo");
        git(
            dir.path(),
            &["init", "--bare", "-b", "main", bare.to_str().unwrap()],
        );
        init_repo(&root);
        git(&root, &["remote", "add", "origin", bare.to_str().unwrap()]);
        git(&root, &["push", "-u", "origin", "main"]);
        fs::write(root.join("readme.txt"), "hello\nagain\n").unwrap();
        git(&root, &["commit", "-am", "second"]);
        let workspace = open(&root);
        let listed = list(&workspace).unwrap();
        let main = listed.iter().find(|item| item.is_main).unwrap();
        assert_eq!(main.ahead, 1);
        assert_eq!(main.behind, 0);
        assert_eq!(main.dirty, 0);
    }
}
