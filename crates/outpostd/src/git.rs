use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::GitEntry;
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};

const STATUS_LIMIT: usize = 4 * 1024 * 1024;
const DIFF_LIMIT: usize = 1024 * 1024;

pub struct Status {
    pub repo: bool,
    pub branch: String,
    pub entries: Vec<GitEntry>,
}

pub struct Diff {
    pub path: String,
    pub old_text: String,
    pub new_text: String,
    pub old_exists: bool,
    pub new_exists: bool,
    pub binary: bool,
    pub truncated: bool,
}

fn git_command<I, S>(cwd: &Path, args: I) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = Command::new("git");
    command
        .current_dir(cwd)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .env_remove("GIT_ALTERNATE_OBJECT_DIRECTORIES")
        .env_remove("GIT_CONFIG_COUNT")
        .env_remove("GIT_CONFIG_PARAMETERS")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .arg("--literal-pathspecs")
        .args(args);
    command
}

fn git_output<I, S>(cwd: &Path, args: I) -> Result<Output>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_command(cwd, args).output().context("launch Git")
}

fn git<I, S>(workspace: &Workspace, args: I) -> Result<Vec<u8>>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let output = git_output(workspace.path(), args)?;
    ensure!(
        output.status.success(),
        "Git: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    ensure!(
        output.stdout.len() <= STATUS_LIMIT,
        "Git output exceeds 4 MiB"
    );
    Ok(output.stdout)
}

fn repository_prefix(workspace: &Workspace) -> Result<Option<PathBuf>> {
    let output = git_output(workspace.path(), ["rev-parse", "--show-toplevel"])?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("not a git repository") || stderr.contains("must be run in a work tree")
        {
            return Ok(None);
        }
        bail!("Git: {}", stderr.trim());
    }
    let root = String::from_utf8(output.stdout).context("Git repository path is not UTF-8")?;
    let root = root
        .strip_suffix('\n')
        .or_else(|| root.strip_suffix("\r\n"))
        .context("invalid Git repository root")?;
    let root = std::fs::canonicalize(root).context("resolve Git repository root")?;
    Ok(Some(
        workspace
            .path()
            .strip_prefix(root)
            .context("workspace is outside Git repository")?
            .to_owned(),
    ))
}

fn parse_branch(header: &str) -> String {
    let rest = header.strip_prefix("## ").unwrap_or(header).trim();
    let rest = rest
        .strip_prefix("No commits yet on ")
        .or_else(|| rest.strip_prefix("Initial commit on "))
        .unwrap_or(rest);
    if rest == "HEAD (no branch)" {
        return "HEAD (detached)".into();
    }
    if let Some((local, _)) = rest.split_once("...") {
        return local.trim().to_owned();
    }
    rest.to_owned()
}

fn relative_path(raw: &[u8], prefix: &Path) -> Option<String> {
    let path = std::str::from_utf8(raw).ok()?;
    let path = Path::new(path).strip_prefix(prefix).ok()?;
    let path = path.to_str()?;
    if path.is_empty() || path.ends_with('/') {
        return None;
    }
    Some(path.to_owned())
}

pub fn status(workspace: &Workspace) -> Result<Status> {
    let Some(prefix) = repository_prefix(workspace)? else {
        return Ok(Status {
            repo: false,
            branch: String::new(),
            entries: Vec::new(),
        });
    };
    let bytes = git(
        workspace,
        [
            "status",
            "--porcelain=v1",
            "-z",
            "-b",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )?;
    let mut fields = bytes.split(|byte| *byte == 0);
    let mut branch = String::new();
    let mut entries = Vec::new();
    while let Some(record) = fields.next() {
        if record.is_empty() {
            break;
        }
        if record.starts_with(b"## ") {
            branch = parse_branch(&String::from_utf8_lossy(record));
            continue;
        }
        ensure!(
            record.len() >= 4 && record[2] == b' ',
            "invalid Git status record"
        );
        let staged = char::from(record[0]);
        let unstaged = char::from(record[1]);
        let path = relative_path(&record[3..], &prefix);
        let original_path = if matches!(staged, 'R' | 'C') || matches!(unstaged, 'R' | 'C') {
            let original = fields.next().context("missing Git rename source")?;
            relative_path(original, &prefix)
        } else {
            None
        };
        if let Some(path) = path {
            entries.push(GitEntry {
                path,
                staged,
                unstaged,
                original_path,
            });
        }
    }
    Ok(Status {
        repo: true,
        branch,
        entries,
    })
}

fn validate(path: &str) -> Result<()> {
    ensure!(
        !path.is_empty() && !path.ends_with(['/', '\\']) && !path.contains('\0'),
        "expected a workspace-relative file path"
    );
    let path = Path::new(path);
    ensure!(
        path.components()
            .all(|part| matches!(part, Component::Normal(_))),
        "expected a workspace-relative file path"
    );
    Ok(())
}

fn entry(workspace: &Workspace, path: &str) -> Result<GitEntry> {
    validate(path)?;
    let status = status(workspace)?;
    ensure!(status.repo, "workspace is not a Git repository");
    status
        .entries
        .into_iter()
        .find(|entry| entry.path == path)
        .with_context(|| format!("{path} has no Git changes"))
}

fn has_head(workspace: &Workspace) -> Result<bool> {
    let output = git_output(workspace.path(), ["rev-parse", "--verify", "-q", "HEAD"])?;
    Ok(output.status.success())
}

fn read_head_blob(workspace: &Workspace, repo_rel: &str) -> Result<Option<(Vec<u8>, bool)>> {
    let mut child = git_command(
        workspace.path(),
        ["cat-file", "blob", &format!("HEAD:{repo_rel}")],
    )
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .context("launch Git")?;
    let mut stdout = child.stdout.take().context("capture Git stdout")?;
    let mut bytes = Vec::new();
    stdout
        .by_ref()
        .take(DIFF_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    drop(stdout);
    let truncated = bytes.len() > DIFF_LIMIT;
    if truncated {
        bytes.truncate(DIFF_LIMIT);
        let _ = child.kill();
        let _ = child.wait();
        return Ok(Some((bytes, true)));
    }
    let status = child.wait()?;
    if !status.success() {
        return Ok(None);
    }
    Ok(Some((bytes, false)))
}

fn decode_diff_side(bytes: Vec<u8>, truncated: bool) -> (String, bool, bool) {
    if bytes.contains(&0) {
        return (String::new(), true, false);
    }
    if truncated {
        match std::str::from_utf8(&bytes) {
            Ok(text) => (text.to_owned(), false, true),
            Err(error) if error.error_len().is_none() && error.valid_up_to() > 0 => {
                let text = std::str::from_utf8(&bytes[..error.valid_up_to()]).unwrap();
                (text.to_owned(), false, true)
            }
            Err(_) => (String::new(), true, false),
        }
    } else {
        match String::from_utf8(bytes) {
            Ok(text) => (text, false, false),
            Err(_) => (String::new(), true, false),
        }
    }
}

pub fn diff(workspace: &Workspace, path: &str) -> Result<Diff> {
    validate(path)?;
    let prefix = repository_prefix(workspace)?.context("workspace is not a Git repository")?;
    let current = status(workspace)?;
    let head_rel = current
        .entries
        .iter()
        .find(|entry| entry.path == path)
        .and_then(|entry| {
            matches!(entry.staged, 'R' | 'C')
                .then_some(entry.original_path.as_deref())
                .flatten()
        })
        .unwrap_or(path);
    let repo_head_rel = if prefix.as_os_str().is_empty() {
        head_rel.to_owned()
    } else {
        let prefix = prefix.to_str().context("Git prefix must be UTF-8")?;
        format!("{prefix}/{head_rel}")
    };

    let old_side = if has_head(workspace)? {
        read_head_blob(workspace, &repo_head_rel)?
    } else {
        None
    };
    let new_side = workspace.read_diff_bytes(path, DIFF_LIMIT)?;

    let old_exists = old_side.is_some();
    let new_exists = new_side.is_some();
    let (old_text, old_binary, old_truncated) = match old_side {
        Some((bytes, truncated)) => decode_diff_side(bytes, truncated),
        None => (String::new(), false, false),
    };
    let (new_text, new_binary, new_truncated) = match new_side {
        Some((bytes, truncated)) => decode_diff_side(bytes, truncated),
        None => (String::new(), false, false),
    };
    let binary = old_binary || new_binary;
    Ok(Diff {
        path: path.to_owned(),
        old_text: if binary { String::new() } else { old_text },
        new_text: if binary { String::new() } else { new_text },
        old_exists,
        new_exists,
        binary,
        truncated: !binary && (old_truncated || new_truncated),
    })
}

pub fn stage(workspace: &Workspace, path: &str) -> Result<()> {
    let entry = entry(workspace, path)?;
    ensure!(entry.unstaged != ' ', "file has no unstaged changes");
    let mut paths = vec!["add", "--", path];
    if matches!(entry.unstaged, 'R' | 'C')
        && let Some(original) = entry.original_path.as_deref()
    {
        paths.push(original);
    }
    git(workspace, paths)?;
    Ok(())
}

pub fn unstage(workspace: &Workspace, path: &str) -> Result<()> {
    let entry = entry(workspace, path)?;
    ensure!(
        entry.staged != ' ' && entry.staged != '?',
        "file has no staged changes"
    );
    let mut paths = vec!["reset", "-q", "--", path];
    if matches!(entry.staged, 'R' | 'C')
        && let Some(original) = entry.original_path.as_deref()
    {
        paths.push(original);
    }
    git(workspace, paths)?;
    Ok(())
}

pub fn revert(workspace: &Workspace, path: &str) -> Result<()> {
    let entry = entry(workspace, path)?;
    ensure!(
        entry.staged != '?' && entry.unstaged != '?',
        "untracked files must be removed, not reverted"
    );
    ensure!(
        entry.staged != 'U'
            && entry.unstaged != 'U'
            && !(entry.staged == 'A' && entry.unstaged == 'A')
            && !(entry.staged == 'D' && entry.unstaged == 'D'),
        "resolve merge conflicts before reverting"
    );
    if has_head(workspace)? {
        let mut args = vec!["restore", "--source=HEAD", "--staged", "--worktree", "--", path];
        if entry.staged == 'R'
            && let Some(original) = entry.original_path.as_deref()
        {
            args.push(original);
        }
        git(workspace, args)?;
    } else {
        git(workspace, ["rm", "-f", "--", path])?;
    }
    Ok(())
}

pub fn remove_untracked(workspace: &Workspace, path: &str) -> Result<()> {
    let entry = entry(workspace, path)?;
    ensure!(
        entry.staged == '?' && entry.unstaged == '?',
        "file is not untracked"
    );
    workspace.remove_file(path)
}

fn require_repo_root(workspace: &Workspace, action: &str) -> Result<()> {
    let prefix = repository_prefix(workspace)?.context("workspace is not a Git repository")?;
    if !prefix.as_os_str().is_empty() {
        bail!("open the repository root to {action}");
    }
    Ok(())
}

fn git_sync(workspace: &Workspace, args: &[&str], action: &str, fallback: &str) -> Result<String> {
    require_repo_root(workspace, action)?;
    let output = git_output(workspace.path(), args)?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if !output.status.success() {
        let message = if stderr.is_empty() { stdout } else { stderr };
        bail!("Git: {message}");
    }
    let summary = [stdout, stderr]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let capped: String = summary.chars().take(16 * 1024).collect();
    Ok(if capped.is_empty() {
        fallback.to_owned()
    } else {
        capped
    })
}

pub fn commit(workspace: &Workspace, message: &str) -> Result<()> {
    ensure!(!message.trim().is_empty(), "commit message cannot be empty");
    require_repo_root(workspace, "commit its index")?;
    git(workspace, ["commit", "-m", message])?;
    Ok(())
}

pub fn pull(workspace: &Workspace) -> Result<String> {
    git_sync(
        workspace,
        &["pull", "--no-edit"],
        "pull",
        "Already up to date.",
    )
}

pub fn push(workspace: &Workspace) -> Result<String> {
    git_sync(workspace, &["push"], "push", "Everything up-to-date")
}
