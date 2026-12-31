mod blame;
mod branches;
mod changes;
mod nested;
mod requests;

pub(crate) use nested::find as nested_repositories;
pub use requests::{blamed_buffer, respond};

use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    GitCommitFile, GitDiffRef, GitEntry, GitGraphLane, GitGraphRow, GitHunkAction, GitLogEntry,
};
use std::ffi::OsStr;
use std::io::{Read, Write};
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

pub(crate) fn git_command<I, S>(cwd: &Path, args: I) -> Command
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = outpost_protocol::local::background("git");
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
        // A status that rewrites the index would wake the folder watch again.
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .arg("--literal-pathspecs")
        .args(args);
    command
}

pub(crate) fn git_output<I, S>(cwd: &Path, args: I) -> Result<Output>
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

pub(crate) fn git_toplevel(workspace: &Workspace) -> Result<Option<PathBuf>> {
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
    let root = crate::host::canonicalize(root).context("resolve Git repository root")?;
    Ok(Some(root))
}

fn repository_prefix(workspace: &Workspace) -> Result<Option<PathBuf>> {
    let Some(root) = git_toplevel(workspace)? else {
        return Ok(None);
    };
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

fn read_git_blob(workspace: &Workspace, object_spec: &str) -> Result<Option<(Vec<u8>, bool)>> {
    let mut child = git_command(workspace.path(), ["cat-file", "blob", object_spec])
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

fn read_head_blob(workspace: &Workspace, repo_rel: &str) -> Result<Option<(Vec<u8>, bool)>> {
    read_git_blob(workspace, &format!("HEAD:{repo_rel}"))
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
        let mut args = vec![
            "restore",
            "--source=HEAD",
            "--staged",
            "--worktree",
            "--",
            path,
        ];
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

pub(crate) fn require_repo_root(workspace: &Workspace, action: &str) -> Result<()> {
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

pub struct ConflictContents {
    pub path: String,
    pub conflicted: bool,
    pub base: Option<String>,
    pub current: Option<String>,
    pub incoming: Option<String>,
    pub binary: bool,
    pub truncated: bool,
}

fn repo_rel_string(prefix: &Path, rel: &str) -> String {
    prefix.join(rel).to_string_lossy().replace('\\', "/")
}

fn validate_rev(rev: &str) -> Result<()> {
    ensure!(!rev.is_empty() && rev.len() <= 256, "invalid Git revision");
    ensure!(
        !rev.starts_with('-')
            && !rev.contains(['\0', '\n', '\r', ' ', '\t', ':'])
            && !rev.contains(".."),
        "invalid Git revision"
    );
    Ok(())
}

fn parse_ref_labels(refs_raw: &str) -> Vec<String> {
    let refs_raw = refs_raw.trim();
    if refs_raw.is_empty() {
        Vec::new()
    } else {
        refs_raw
            .split(", ")
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .map(str::to_owned)
            .collect()
    }
}

fn parse_log_fields(record: &str) -> Option<(GitLogEntry, String)> {
    let mut parts = record.splitn(7, '\x1f');
    let sha = parts
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_owned();
    let short_sha = parts.next().unwrap_or_default().trim().to_owned();
    let summary = parts.next().unwrap_or_default().to_owned();
    let author = parts.next().unwrap_or_default().to_owned();
    let date_unix = parts
        .next()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .unwrap_or(0);
    let refs = parse_ref_labels(parts.next().unwrap_or_default());
    let message = parts
        .next()
        .unwrap_or_default()
        .trim_end_matches('\n')
        .to_owned();
    Some((
        GitLogEntry {
            sha,
            short_sha,
            summary,
            author,
            date_unix,
            refs,
        },
        message,
    ))
}

struct GraphCommit {
    sha: String,
    short_sha: String,
    parents: Vec<String>,
    author: String,
    date_unix: i64,
    refs: Vec<String>,
    summary: String,
}

fn parse_graph_record(record: &str) -> Option<GraphCommit> {
    let record = record.trim_start_matches(['\n', '\r']);
    if record.is_empty() {
        return None;
    }
    let mut parts = record.splitn(7, '\x1f');
    let sha = parts
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_owned();
    let short_sha = parts.next().unwrap_or_default().trim().to_owned();
    let parents = parts
        .next()
        .unwrap_or_default()
        .split_whitespace()
        .filter(|sha| !sha.is_empty())
        .map(str::to_owned)
        .collect();
    let author = parts.next().unwrap_or_default().to_owned();
    let date_unix = parts
        .next()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .unwrap_or(0);
    let refs = parse_ref_labels(parts.next().unwrap_or_default());
    let summary = parts
        .next()
        .unwrap_or_default()
        .trim_end_matches(['\n', '\r'])
        .to_owned();
    Some(GraphCommit {
        sha,
        short_sha,
        parents,
        author,
        date_unix,
        refs,
        summary,
    })
}

fn graph_lane_kind(kind: crate::graph::LaneKind) -> &'static str {
    match kind {
        crate::graph::LaneKind::Pass => "pass",
        crate::graph::LaneKind::Start => "start",
        crate::graph::LaneKind::End => "end",
        crate::graph::LaneKind::MergeIn => "merge_in",
        crate::graph::LaneKind::ForkOut => "fork_out",
    }
}

fn require_work_tree(root: &Path) -> Result<()> {
    let output = git_output(root, ["rev-parse", "--is-inside-work-tree"])?;
    if output.status.success() && output.stdout.starts_with(b"true") {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.contains("not a git repository") || stderr.contains("must be run in a work tree") {
        bail!("open a Git repository first");
    }
    bail!("Git: {}", stderr.trim());
}

/// History graph for every ref, or for what `rev` holds, newest first.
///
/// Lanes are computed from the newest commit through `skip + limit`. `skip`
/// rows are dropped after that layout. One extra commit sets `has_more`.
pub fn graph(
    root: &Path,
    limit: usize,
    skip: usize,
    rev: Option<&str>,
) -> Result<(Vec<GitGraphRow>, bool)> {
    require_work_tree(root)?;
    if let Some(rev) = rev {
        validate_rev(rev)?;
    }
    let window = skip.saturating_add(limit);
    let fetch = window.saturating_add(1);
    let count = format!("-n{fetch}");
    let output = git_output(
        root,
        [
            "log",
            rev.unwrap_or("--all"),
            "--topo-order",
            count.as_str(),
            "--format=%H%x1f%h%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1e",
        ],
    )?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("does not have any commits") {
            return Ok((Vec::new(), false));
        }
        bail!("Git: {}", stderr.trim());
    }
    ensure!(
        output.stdout.len() <= STATUS_LIMIT,
        "Git output exceeds 4 MiB"
    );
    let raw = String::from_utf8_lossy(&output.stdout);
    let commits: Vec<GraphCommit> = raw.split('\x1e').filter_map(parse_graph_record).collect();
    let specs: Vec<(String, Vec<String>)> = commits
        .iter()
        .map(|commit| (commit.sha.clone(), commit.parents.clone()))
        .collect();
    let laid_out = crate::graph::layout(&specs);
    let has_more = commits.len() > window;
    let rows = commits
        .into_iter()
        .zip(laid_out)
        .skip(skip)
        .take(limit)
        .map(|(commit, row)| GitGraphRow {
            sha: commit.sha,
            short_sha: commit.short_sha,
            summary: commit.summary,
            author: commit.author,
            date_unix: commit.date_unix,
            refs: commit.refs,
            parents: commit.parents,
            lane: row.lane,
            lanes: row
                .lanes
                .into_iter()
                .map(|lane| GitGraphLane {
                    column: lane.column,
                    color: lane.color,
                    kind: graph_lane_kind(lane.kind).to_owned(),
                })
                .collect(),
        })
        .collect();
    Ok((rows, has_more))
}

pub fn log(
    workspace: &Workspace,
    path: Option<&str>,
    limit: Option<u16>,
) -> Result<(Vec<GitLogEntry>, bool)> {
    let Some(_) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    if let Some(rel) = path {
        validate(rel)?;
    }
    let limit = usize::from(limit.unwrap_or(50).clamp(1, 200));
    if !has_head(workspace)? {
        return Ok((vec![], false));
    }
    let count_arg = format!("-n{}", limit + 1);
    let mut args = vec![
        "log".to_owned(),
        count_arg,
        "--date=unix".to_owned(),
        "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%D%x1e".to_owned(),
    ];
    if let Some(rel) = path {
        args.push("--follow".to_owned());
        args.push("--".to_owned());
        args.push(rel.to_owned());
    }
    let out = git(workspace, args.iter().map(String::as_str))?;
    let raw = String::from_utf8_lossy(&out);
    let mut entries = Vec::new();
    for record in raw.split('\x1e') {
        let record = record.trim_start_matches(['\n', '\r']);
        if let Some((entry, _)) = parse_log_fields(record) {
            entries.push(entry);
        }
    }
    let has_more = entries.len() > limit;
    if has_more {
        entries.truncate(limit);
    }
    Ok((entries, has_more))
}

pub fn commit_show(
    workspace: &Workspace,
    rev: &str,
) -> Result<(GitLogEntry, String, Vec<GitCommitFile>)> {
    let Some(prefix) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    validate_rev(rev)?;
    let verified = git(
        workspace,
        ["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
    )?;
    let canonical = String::from_utf8(verified)
        .context("commit sha is not valid UTF-8")?
        .trim()
        .to_owned();
    let meta = git(
        workspace,
        [
            "show",
            "--no-patch",
            "--date=unix",
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%at%x1f%D%x1f%B",
            &canonical,
        ],
    )?;
    let meta_text = String::from_utf8_lossy(&meta);
    let (commit, message) = parse_log_fields(&meta_text).context("parse commit metadata")?;

    let tree = git(
        workspace,
        [
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "--root",
            "--first-parent",
            "-M",
            "-z",
            &commit.sha,
        ],
    )?;
    let mut tokens = tree.split(|&byte| byte == 0);
    let mut files = Vec::new();
    while let Some(status_raw) = tokens.next() {
        if status_raw.is_empty() {
            continue;
        }
        let status_str = String::from_utf8_lossy(status_raw);
        let code = status_str.chars().next().unwrap_or('M');
        if code == 'R' || code == 'C' {
            let (Some(old_raw), Some(new_raw)) = (tokens.next(), tokens.next()) else {
                break;
            };
            let Some(path) = relative_path(new_raw, &prefix) else {
                continue;
            };
            files.push(GitCommitFile {
                path,
                status: code.to_string(),
                original_path: relative_path(old_raw, &prefix),
            });
        } else {
            let Some(file_raw) = tokens.next() else {
                break;
            };
            let Some(path) = relative_path(file_raw, &prefix) else {
                continue;
            };
            files.push(GitCommitFile {
                path,
                status: code.to_string(),
                original_path: None,
            });
        }
    }

    Ok((commit, message, files))
}

fn read_diff_ref_side(
    workspace: &Workspace,
    prefix: &Path,
    ws_rel: &str,
    target_ref: &GitDiffRef,
) -> Result<Option<(Vec<u8>, bool)>> {
    match target_ref {
        GitDiffRef::Worktree => workspace.read_diff_bytes(ws_rel, DIFF_LIMIT),
        GitDiffRef::Index => {
            let repo_rel = repo_rel_string(prefix, ws_rel);
            read_git_blob(workspace, &format!(":{repo_rel}"))
        }
        GitDiffRef::Commit { rev } => {
            if rev == "EMPTY" {
                return Ok(None);
            }
            if rev == "HEAD" && !has_head(workspace)? {
                return Ok(None);
            }
            validate_rev(rev)?;
            if rev.ends_with('^') || rev.ends_with("~1") {
                let output = git_output(
                    workspace.path(),
                    ["rev-parse", "--verify", "-q", &format!("{rev}^{{commit}}")],
                )?;
                if !output.status.success() {
                    let base = rev
                        .strip_suffix('^')
                        .or_else(|| rev.strip_suffix("~1"))
                        .unwrap_or(rev);
                    let child = git_output(
                        workspace.path(),
                        ["rev-parse", "--verify", "-q", &format!("{base}^{{commit}}")],
                    )?;
                    if child.status.success() {
                        return Ok(None);
                    }
                    bail!("unknown Git revision: {rev}");
                }
            } else {
                let _ = git(
                    workspace,
                    ["rev-parse", "--verify", &format!("{rev}^{{commit}}")],
                )?;
            }
            let repo_rel = repo_rel_string(prefix, ws_rel);
            read_git_blob(workspace, &format!("{rev}:{repo_rel}"))
        }
    }
}

pub fn diff_between(
    workspace: &Workspace,
    path: &str,
    base: Option<GitDiffRef>,
    target: Option<GitDiffRef>,
    context_path: Option<&str>,
) -> Result<Diff> {
    let base_ref = base.unwrap_or_else(|| GitDiffRef::Commit { rev: "HEAD".into() });
    let target_ref = target.unwrap_or(GitDiffRef::Worktree);
    if matches!(
        (&base_ref, &target_ref),
        (GitDiffRef::Commit { rev }, GitDiffRef::Worktree) if rev == "HEAD"
    ) && context_path.is_none()
    {
        return diff(workspace, path);
    }
    let Some(prefix) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    validate(path)?;
    if let Some(old_path) = context_path {
        validate(old_path)?;
    }

    let old_ws_rel = context_path.unwrap_or(path);
    let old_side = read_diff_ref_side(workspace, &prefix, old_ws_rel, &base_ref)?;
    let new_side = read_diff_ref_side(workspace, &prefix, path, &target_ref)?;
    if old_side.is_none() && new_side.is_none() {
        bail!("no changes found for {path}");
    }

    let (old_text, old_exists, old_binary, old_truncated) = match old_side {
        Some((bytes, truncated)) => {
            let (text, binary, trunc) = decode_diff_side(bytes, truncated);
            (text, true, binary, trunc)
        }
        None => (String::new(), false, false, false),
    };
    let (new_text, new_exists, new_binary, new_truncated) = match new_side {
        Some((bytes, truncated)) => {
            let (text, binary, trunc) = decode_diff_side(bytes, truncated);
            (text, true, binary, trunc)
        }
        None => (String::new(), false, false, false),
    };
    let binary = old_binary || new_binary;
    let truncated = !binary && (old_truncated || new_truncated);

    Ok(Diff {
        path: path.to_owned(),
        old_text: if binary { String::new() } else { old_text },
        new_text: if binary { String::new() } else { new_text },
        old_exists,
        new_exists,
        binary,
        truncated,
    })
}

fn parse_patch_path(header: &str, prefix_char: char) -> Option<&str> {
    let path = header.split('\t').next()?.trim();
    if path == "/dev/null" {
        return Some("/dev/null");
    }
    path.strip_prefix(&format!("{prefix_char}/"))
}

fn normalize_single_file_patch(patch: &str, ws_rel: &str, repo_rel: &str) -> Result<String> {
    ensure!(
        !patch.is_empty() && patch.len() <= 512 * 1024,
        "invalid patch size"
    );
    ensure!(!patch.contains('\0'), "patch cannot contain NUL bytes");
    let mut old_headers = 0usize;
    let mut new_headers = 0usize;
    let mut hunks = 0usize;
    let mut in_header = true;
    let mut normalized = Vec::new();
    for line in patch.lines() {
        if line.starts_with("@@ ") {
            in_header = false;
            hunks += 1;
            normalized.push(line.to_owned());
            continue;
        }
        if in_header {
            if let Some(rest) = line.strip_prefix("--- ") {
                let target = parse_patch_path(rest, 'a').context("invalid old patch header")?;
                ensure!(
                    target == repo_rel || target == ws_rel || target == "/dev/null",
                    "patch path does not match target file"
                );
                old_headers += 1;
                normalized.push(if target == "/dev/null" {
                    "--- /dev/null".to_owned()
                } else {
                    format!("--- a/{repo_rel}")
                });
            } else if let Some(rest) = line.strip_prefix("+++ ") {
                let target = parse_patch_path(rest, 'b').context("invalid new patch header")?;
                ensure!(
                    target == repo_rel || target == ws_rel || target == "/dev/null",
                    "patch path does not match target file"
                );
                new_headers += 1;
                normalized.push(if target == "/dev/null" {
                    "+++ /dev/null".to_owned()
                } else {
                    format!("+++ b/{repo_rel}")
                });
            } else if line.starts_with("diff --git ")
                || line.starts_with("index ")
                || line.starts_with("new file mode ")
                || line.starts_with("deleted file mode ")
            {
                continue;
            } else {
                bail!("unsupported header line in hunk patch");
            }
        } else {
            ensure!(
                line.starts_with([' ', '+', '-', '\\']),
                "unexpected content inside patch hunk"
            );
            normalized.push(line.to_owned());
        }
    }
    ensure!(
        old_headers == 1 && new_headers == 1 && hunks >= 1,
        "patch must contain one file and at least one hunk"
    );
    let mut out = normalized.join("\n");
    out.push('\n');
    Ok(out)
}

pub fn apply_hunk(
    workspace: &Workspace,
    path: &str,
    patch: &str,
    action: GitHunkAction,
) -> Result<()> {
    let Some(prefix) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    validate(path)?;
    let repo_rel = repo_rel_string(&prefix, path);
    let normalized = normalize_single_file_patch(patch, path, &repo_rel)?;

    let args: Vec<&str> = match action {
        GitHunkAction::Stage => vec!["apply", "--cached", "--unidiff-zero", "-"],
        GitHunkAction::Unstage => vec!["apply", "--cached", "-R", "--unidiff-zero", "-"],
        GitHunkAction::Revert => vec!["apply", "-R", "--unidiff-zero", "-"],
    };
    let mut cmd = git_command(workspace.path(), &args);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().context("launch git apply")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(normalized.as_bytes())
            .context("write patch to git apply")?;
    }
    let output = child.wait_with_output().context("wait for git apply")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        bail!(
            "{}",
            if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                "git apply failed".into()
            }
        );
    }
    Ok(())
}

pub fn conflict_stages(workspace: &Workspace, path: &str) -> Result<ConflictContents> {
    let Some(_) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    validate(path)?;
    let raw = git(workspace, ["ls-files", "-u", "-z", "--", path])?;
    if raw.is_empty() {
        return Ok(ConflictContents {
            path: path.to_owned(),
            conflicted: false,
            base: None,
            current: None,
            incoming: None,
            binary: false,
            truncated: false,
        });
    }
    let mut base_oid = None;
    let mut current_oid = None;
    let mut incoming_oid = None;
    for entry in raw.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        let Some((meta, _file)) = text.split_once('\t') else {
            continue;
        };
        let mut parts = meta.split_whitespace();
        let _mode = parts.next();
        let Some(oid) = parts.next() else {
            continue;
        };
        let Some(stage) = parts.next() else {
            continue;
        };
        match stage {
            "1" => base_oid = Some(oid.to_owned()),
            "2" => current_oid = Some(oid.to_owned()),
            "3" => incoming_oid = Some(oid.to_owned()),
            _ => {}
        }
    }

    let mut binary = false;
    let mut truncated = false;
    let mut decode_stage = |oid: Option<String>| -> Result<Option<String>> {
        let Some(oid) = oid else {
            return Ok(None);
        };
        let Some((bytes, trunc)) = read_git_blob(workspace, &oid)? else {
            return Ok(None);
        };
        let (text, is_bin, is_trunc) = decode_diff_side(bytes, trunc);
        binary |= is_bin;
        truncated |= is_trunc;
        if is_bin { Ok(None) } else { Ok(Some(text)) }
    };
    let base = decode_stage(base_oid)?;
    let current = decode_stage(current_oid)?;
    let incoming = decode_stage(incoming_oid)?;

    Ok(ConflictContents {
        path: path.to_owned(),
        conflicted: true,
        base: if binary { None } else { base },
        current: if binary { None } else { current },
        incoming: if binary { None } else { incoming },
        binary,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_graph_record_into_commit_fields() {
        let record = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\x1f\
aaaaaaa\x1f\
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb cccccccccccccccccccccccccccccccccccccccc\x1f\
Ada Lovelace\x1f\
1700000000\x1f\
HEAD -> main, tag: v1.0, origin/main\x1f\
Add graph\n";
        let parsed = parse_graph_record(record).expect("record");
        assert_eq!(parsed.sha, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
        assert_eq!(parsed.short_sha, "aaaaaaa");
        assert_eq!(
            parsed.parents,
            vec![
                "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_owned(),
                "cccccccccccccccccccccccccccccccccccccccc".to_owned(),
            ]
        );
        assert_eq!(parsed.author, "Ada Lovelace");
        assert_eq!(parsed.date_unix, 1_700_000_000);
        assert_eq!(
            parsed.refs,
            vec![
                "HEAD -> main".to_owned(),
                "tag: v1.0".to_owned(),
                "origin/main".to_owned(),
            ]
        );
        assert_eq!(parsed.summary, "Add graph");

        let root = parse_graph_record(
            "dddddddddddddddddddddddddddddddddddddddd\x1fddddddd\x1f\x1fDev\x1f0\x1f\x1froot",
        )
        .expect("root record");
        assert!(root.parents.is_empty());
        assert!(root.refs.is_empty());
        assert_eq!(root.summary, "root");
        assert!(parse_graph_record("\n").is_none());
    }

    pub(super) fn write(root: &Path, name: &str, text: &str) {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    pub(super) fn git(root: &Path, args: &[&str]) {
        let output = std::process::Command::new("git")
            .args(["-c", "user.name=Dev", "-c", "user.email=dev@example.com"])
            .args(args)
            .current_dir(root)
            .output()
            .expect("launch git");
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn graph_skips_after_layout_and_reports_more() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        assert_eq!(graph(root, 10, 0, None).unwrap(), (vec![], false));

        std::fs::write(root.join("f"), "a\n").unwrap();
        git(root, &["add", "f"]);
        git(root, &["commit", "-m", "first"]);
        std::fs::write(root.join("f"), "b\n").unwrap();
        git(root, &["commit", "-am", "second"]);
        std::fs::write(root.join("f"), "c\n").unwrap();
        git(root, &["commit", "-am", "third"]);

        let (rows, has_more) = graph(root, 2, 0, None).unwrap();
        assert!(has_more);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].summary, "third");
        assert_eq!(rows[0].lane, 0);
        assert_eq!(rows[0].lanes.len(), 1);
        assert_eq!(rows[0].lanes[0].kind, "start");
        assert_eq!(rows[0].parents.len(), 1);
        assert!(!rows[0].refs.is_empty());

        git(root, &["branch", "old", "HEAD~1"]);
        let (old, _) = graph(root, 10, 0, Some("old")).unwrap();
        assert_eq!(old[0].summary, "second");
        assert!(graph(root, 10, 0, Some("--output=x")).is_err());

        let (skipped, skipped_more) = graph(root, 1, 1, None).unwrap();
        assert!(skipped_more);
        assert_eq!(skipped.len(), 1);
        assert_eq!(skipped[0].summary, "second");
        assert_eq!(skipped[0].sha, rows[1].sha);
        assert_eq!(skipped[0].lane, rows[1].lane);
        assert_eq!(skipped[0].lanes, rows[1].lanes);

        let (tail, tail_more) = graph(root, 10, 2, None).unwrap();
        assert!(!tail_more);
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].summary, "first");
        assert_eq!(tail[0].lanes[0].kind, "end");
    }
}
