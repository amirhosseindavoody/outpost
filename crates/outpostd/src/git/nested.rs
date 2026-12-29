//! Repositories in folders of the workspace, and requests about one of them.
//!
//! Such a request is answered as if the folder were the workspace. Its paths
//! are the workspace's on the way in and on the way out, so a client asks
//! about `api/src/main.rs` whichever repository that file is in.

use super::{git_command, requests::respond_in, validate};
use crate::workspace::Workspace;
use anyhow::{Context, Result, ensure};
use outpost_protocol::{GitReply, GitRepository, GitRequest, Request, Response};
use std::path::{Path, PathBuf};
use std::process::Stdio;

/// How far below the workspace's folder repositories are looked for.
const DEPTH: usize = 4;
/// How many folders are looked into.
const VISITS: usize = 5000;
const REPOSITORIES: usize = 100;
/// Folders of other people's code or of build output.
const SKIPPED: [&str; 4] = ["node_modules", "target", "dist", "build"];

/// The folders below `root` that hold a repository, a submodule or a
/// worktree of their own, relative to it and in order.
pub(crate) fn find(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut waiting: std::collections::VecDeque<(PathBuf, usize)> = [(root.to_owned(), 0)].into();
    let mut visits = 0;
    while let Some((folder, depth)) = waiting.pop_front() {
        visits += 1;
        if visits > VISITS || found.len() == REPOSITORIES {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if name == ".git" && depth > 0 {
                let path = folder.strip_prefix(root).ok();
                if let Some(path) = path.and_then(|path| crate::host::text(path).ok()) {
                    found.push(path);
                }
            } else if depth < DEPTH
                && !name.starts_with('.')
                && !SKIPPED.contains(&name)
                && entry.file_type().is_ok_and(|kind| kind.is_dir())
            {
                waiting.push_back((entry.path(), depth + 1));
            }
        }
    }
    found.sort();
    found
}

/// The repository around the workspace, as folder "", and those in it.
pub fn repositories(workspace: &Workspace) -> Result<GitReply> {
    let mut folders = find(workspace.path());
    if super::git_toplevel(workspace)?.is_some() {
        folders.insert(0, String::new());
    }
    let root = workspace.path();
    let describe = |folder: &String| -> Option<GitRepository> {
        let output = git_command(
            &root.join(folder),
            ["status", "--porcelain=v1", "-b", "--untracked-files=normal"],
        )
        .stderr(Stdio::null())
        .output()
        .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let mut lines = text.lines();
        Some(GitRepository {
            branch: super::parse_branch(lines.next().unwrap_or_default()),
            changed: u32::try_from(lines.count()).unwrap_or(u32::MAX),
            folder: folder.clone(),
        })
    };
    let repositories = std::thread::scope(|scope| {
        let mut all = Vec::new();
        for group in folders.chunks(crate::files::threads().max(1)) {
            let running: Vec<_> = group
                .iter()
                .map(|folder| scope.spawn(|| describe(folder)))
                .collect();
            all.extend(running.into_iter().filter_map(|one| one.join().ok()?));
        }
        all
    });
    Ok(GitReply::Repositories { repositories })
}

/// Answers `request` about the repository in `folder` of the workspace.
pub fn respond_at(workspace: &Workspace, folder: &str, request: Request) -> Result<Response> {
    if folder.is_empty() {
        return super::respond(workspace, request);
    }
    validate(folder)?;
    let path = crate::host::canonicalize(workspace.path().join(folder))
        .with_context(|| format!("open the repository in {folder}"))?;
    ensure!(
        path.starts_with(workspace.path()),
        "{folder} is outside the workspace"
    );
    let path = path.to_str().context("the path is not UTF-8")?;
    let inner = Workspace::open(path)?;
    let request = inward(request, folder)?;
    Ok(outward(respond_in(&inner, request, folder)?, folder))
}

/// Makes the request's paths the repository's.
fn inward(mut request: Request, folder: &str) -> Result<Request> {
    let strip = |path: &mut String| -> Result<()> {
        *path = Path::new(path.as_str())
            .strip_prefix(folder)
            .ok()
            .and_then(|path| crate::host::text(path).ok())
            .with_context(|| format!("{path} is not in {folder}"))?;
        Ok(())
    };
    match &mut request {
        Request::GitDiff { path }
        | Request::GitStage { path }
        | Request::GitUnstage { path }
        | Request::GitRevert { path }
        | Request::GitRemoveUntracked { path }
        | Request::GitConflictStages { path } => strip(path)?,
        Request::GitLog {
            path: Some(path), ..
        } => strip(path)?,
        Request::GitDiffBetween {
            path, context_path, ..
        } => {
            strip(path)?;
            context_path.iter_mut().try_for_each(strip)?;
        }
        Request::GitApplyHunk { path, patch, .. } => {
            strip(path)?;
            // Only the two lines before the hunk name the file.
            let (header, hunk) = patch.split_at(patch.find("\n@@ ").unwrap_or(patch.len()));
            *patch = header
                .replace(&format!("--- a/{folder}/"), "--- a/")
                .replace(&format!("+++ b/{folder}/"), "+++ b/")
                + hunk;
        }
        Request::Git { request } => match request {
            GitRequest::Blame { path, .. } => strip(path)?,
            GitRequest::Patch { paths, .. } | GitRequest::CommitPaths { paths, .. } => {
                paths.iter_mut().try_for_each(strip)?;
            }
            GitRequest::Branches | GitRequest::Switch { .. } | GitRequest::Repositories => {}
        },
        _ => {}
    }
    Ok(request)
}

/// Makes the answer's paths the workspace's.
fn outward(mut response: Response, folder: &str) -> Response {
    let join = |path: &mut String| *path = format!("{folder}/{path}");
    match &mut response {
        Response::GitStatus { entries, .. } => {
            for entry in entries {
                join(&mut entry.path);
                entry.original_path.iter_mut().for_each(join);
            }
        }
        Response::GitDiff { path, .. } | Response::GitConflictContents { path, .. } => join(path),
        Response::GitCommitDetails { files, .. } => {
            for file in files {
                join(&mut file.path);
                file.original_path.iter_mut().for_each(join);
            }
        }
        Response::Git { reply } => match reply {
            GitReply::Blame { commits, .. } => {
                for commit in commits {
                    commit.original_path.iter_mut().for_each(join);
                }
            }
            GitReply::Patch { omitted, .. } => omitted.iter_mut().for_each(join),
            _ => {}
        },
        _ => {}
    }
    response
}

#[cfg(test)]
mod tests {
    use super::super::tests::{git, write};
    use super::*;
    use outpost_protocol::GitHunkAction;

    #[test]
    fn answers_for_a_repository_in_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::host::canonicalize(dir.path()).unwrap();
        for name in ["api", "libs/ui", "node_modules/x", ".cache/y"] {
            write(&root, &format!("{name}/src/a.rs"), "one\ntwo\n");
            let at = root.join(name);
            git(&at, &["init", "-b", "main"]);
            git(&at, &["config", "user.name", "Dev"]);
            git(&at, &["config", "user.email", "dev@example.com"]);
            git(&at, &["add", "."]);
            git(&at, &["commit", "-m", "First"]);
        }
        write(&root, "api/src/a.rs", "one\n2\n");
        write(&root, "api/new.txt", "x\n");
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        assert_eq!(find(&root), ["api", "libs/ui"]);
        let GitReply::Repositories { repositories } = repositories(&workspace).unwrap() else {
            unreachable!()
        };
        let seen: Vec<_> = repositories
            .iter()
            .map(|r| (r.folder.as_str(), r.branch.as_str(), r.changed))
            .collect();
        assert_eq!(seen, [("api", "main", 2), ("libs/ui", "main", 0)]);

        let ask = |request| respond_at(&workspace, "api", request).unwrap();
        let Response::GitStatus { repo, entries, .. } = ask(Request::GitStatus) else {
            unreachable!()
        };
        assert!(repo);
        let paths: Vec<_> = entries.iter().map(|entry| entry.path.as_str()).collect();
        assert_eq!(paths, ["api/src/a.rs", "api/new.txt"]);
        let path = || "api/src/a.rs".to_owned();
        let Response::GitDiff {
            path: shown,
            old_text,
            ..
        } = ask(Request::GitDiff { path: path() })
        else {
            unreachable!()
        };
        assert_eq!(
            (shown.as_str(), old_text.as_str()),
            ("api/src/a.rs", "one\ntwo\n")
        );
        let Response::Git {
            reply: GitReply::Patch { patch, .. },
        } = ask(Request::Git {
            request: GitRequest::Patch {
                base: None,
                target: None,
                paths: vec![],
            },
        })
        else {
            unreachable!()
        };
        assert!(patch.contains("diff --git a/api/src/a.rs b/api/src/a.rs\n"));
        assert!(patch.contains("+++ b/api/new.txt\n"));
        // A hunk made from the workspace's paths.
        ask(Request::GitApplyHunk {
            path: path(),
            patch: "--- a/api/src/a.rs\n+++ b/api/src/a.rs\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n"
                .into(),
            action: GitHunkAction::Stage,
        });
        ask(Request::Git {
            request: GitRequest::CommitPaths {
                message: "Both".into(),
                paths: vec![path(), "api/new.txt".into()],
            },
        });
        let Response::GitCommitDetails { files, .. } =
            ask(Request::GitCommitShow { rev: "HEAD".into() })
        else {
            unreachable!()
        };
        assert_eq!(files.len(), 2);
        assert!(files.iter().all(|file| file.path.starts_with("api/")));

        let refused = |folder: &str, path: &str| {
            respond_at(&workspace, folder, Request::GitDiff { path: path.into() }).is_err()
        };
        assert!(refused("api", "libs/ui/src/a.rs"));
        assert!(refused("../elsewhere", "a"));
        assert!(refused("missing", "missing/a"));
    }
}
