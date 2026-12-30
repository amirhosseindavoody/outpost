//! The Git requests of the protocol, and which function answers each.

use super::{blame, branches, changes, nested};
use crate::workspace::Workspace;
use anyhow::{Result, bail, ensure};
use outpost_protocol::{GitReply, GitRequest, Request, Response};

/// Answers a Git request about the repository around `workspace`.
pub fn respond(workspace: &Workspace, request: Request) -> Result<Response> {
    respond_in(workspace, request, "")
}

/// Answers for `workspace` where it stands in for `folder` of the client's.
pub(super) fn respond_in(
    workspace: &Workspace,
    request: Request,
    folder: &str,
) -> Result<Response> {
    Ok(match request {
        Request::Git { request } => Response::Git {
            reply: serve(workspace, request, folder)?,
        },
        Request::GitIn { folder, request } => {
            ensure!(
                !matches!(*request, Request::GitIn { .. }),
                "a repository in a repository is a folder of its own"
            );
            nested::respond_at(workspace, &folder, *request)?
        }
        Request::GitStatus => {
            let status = super::status(workspace)?;
            Response::GitStatus {
                repo: status.repo,
                branch: status.branch,
                entries: status.entries,
            }
        }
        Request::GitDiff { path } => {
            let diff = super::diff(workspace, &path)?;
            Response::GitDiff {
                path: diff.path,
                old_text: diff.old_text,
                new_text: diff.new_text,
                old_exists: diff.old_exists,
                new_exists: diff.new_exists,
                binary: diff.binary,
                truncated: diff.truncated,
            }
        }
        Request::GitStage { path } => {
            super::stage(workspace, &path)?;
            Response::Ok
        }
        Request::GitUnstage { path } => {
            super::unstage(workspace, &path)?;
            Response::Ok
        }
        Request::GitRevert { path } => {
            super::revert(workspace, &path)?;
            Response::Ok
        }
        Request::GitRemoveUntracked { path } => {
            super::remove_untracked(workspace, &path)?;
            Response::Ok
        }
        Request::GitCommit { message } => {
            super::commit(workspace, &message)?;
            Response::Ok
        }
        Request::GitPull => Response::GitOp {
            summary: super::pull(workspace)?,
        },
        Request::GitPush => Response::GitOp {
            summary: super::push(workspace)?,
        },
        Request::GitWorktreeList => Response::GitWorktrees {
            worktrees: crate::worktree::list(workspace)?,
        },
        Request::GitWorktreeAdd {
            path,
            branch,
            create_branch,
            base,
        } => Response::GitWorktrees {
            worktrees: crate::worktree::add(
                workspace,
                &path,
                &branch,
                create_branch,
                base.as_deref(),
            )?,
        },
        Request::GitWorktreeRemove { path } => Response::GitWorktrees {
            worktrees: crate::worktree::remove(workspace, &path)?,
        },
        Request::GitLog { path, limit } => {
            let (entries, has_more) = super::log(workspace, path.as_deref(), limit)?;
            Response::GitLog { entries, has_more }
        }
        Request::GitGraph { limit, skip, rev } => {
            let limit = usize::from(limit.unwrap_or(200).clamp(1, 500));
            let skip = usize::try_from(skip.unwrap_or(0)).unwrap_or(usize::MAX);
            let (rows, has_more) = super::graph(workspace.path(), limit, skip, rev.as_deref())?;
            Response::GitGraph { rows, has_more }
        }
        Request::GitCommitShow { rev } => {
            let (commit, message, files) = super::commit_show(workspace, &rev)?;
            Response::GitCommitDetails {
                commit,
                message,
                files,
            }
        }
        Request::GitDiffBetween {
            path,
            base,
            target,
            context_path,
        } => {
            let diff =
                super::diff_between(workspace, &path, base, target, context_path.as_deref())?;
            Response::GitDiff {
                path: diff.path,
                old_text: diff.old_text,
                new_text: diff.new_text,
                old_exists: diff.old_exists,
                new_exists: diff.new_exists,
                binary: diff.binary,
                truncated: diff.truncated,
            }
        }
        Request::GitApplyHunk {
            path,
            patch,
            action,
        } => {
            super::apply_hunk(workspace, &path, &patch, action)?;
            Response::Ok
        }
        Request::GitConflictStages { path } => {
            let stages = super::conflict_stages(workspace, &path)?;
            Response::GitConflictContents {
                path: stages.path,
                conflicted: stages.conflicted,
                base: stages.base,
                current: stages.current,
                incoming: stages.incoming,
                binary: stages.binary,
                truncated: stages.truncated,
            }
        }
        _ => bail!("not a Git request"),
    })
}

/// The path and the revision of the buffer whose text `request` wants blamed,
/// and where that text goes.
pub fn blamed_buffer(request: &mut Request) -> Option<(&str, &mut Option<String>, u64)> {
    match request {
        Request::GitIn { request, .. } => blamed_buffer(request),
        Request::Git {
            request:
                GitRequest::Blame {
                    path,
                    text,
                    revision: Some(revision),
                },
        } => Some((path, text, *revision)),
        _ => None,
    }
}

/// Answers the requests that came with protocol 60.
fn serve(workspace: &Workspace, request: GitRequest, folder: &str) -> Result<GitReply> {
    match request {
        GitRequest::Blame { path, text, .. } => blame::blame(workspace, &path, text.as_deref()),
        GitRequest::Branches => branches::branches(workspace),
        GitRequest::Repositories => nested::repositories(workspace),
        GitRequest::Switch { name, create, from } => {
            branches::switch(workspace, &name, create, from.as_deref())
        }
        GitRequest::Patch {
            base,
            target,
            paths,
        } => changes::patch(workspace, base, target, &paths, folder),
        GitRequest::CommitPaths { message, paths } => {
            changes::commit_paths(workspace, &message, &paths)
        }
    }
}
