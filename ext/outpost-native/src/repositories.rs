//! Which of the workspace's repositories a Git request is about: the one its
//! file is in, or else the one the window shows.

use crate::connection::{GIT_CLIENT, background_request};
use outpost_protocol::{GitDiffRef, GitRequest, Request};
use std::sync::{LazyLock, Mutex};

#[derive(Default)]
struct Repositories {
    /// Folders of the workspace; "" is the repository around it.
    folders: Vec<String>,
    shown: String,
}

static REPOSITORIES: LazyLock<Mutex<Repositories>> = LazyLock::new(Mutex::default);

pub(crate) fn choose(folders: Vec<String>, shown: String) {
    if let Ok(mut known) = REPOSITORIES.lock() {
        *known = Repositories { folders, shown };
    }
}

pub(crate) async fn git_request(request: Request) -> Result<String, String> {
    let request = match REPOSITORIES.lock() {
        Ok(known) => known.place(request),
        Err(_) => request,
    };
    background_request(&GIT_CLIENT, request).await
}

pub(crate) fn status_of(folder: String) -> Request {
    let request = Box::new(Request::GitStatus);
    Request::GitIn { folder, request }
}

impl Repositories {
    fn place(&self, request: Request) -> Request {
        let path = match &request {
            // About the workspace, not about one repository.
            Request::Git {
                request: GitRequest::Repositories,
            }
            | Request::GitIn { .. }
            | Request::GitWorktreeList
            | Request::GitWorktreeAdd { .. }
            | Request::GitWorktreeRemove { .. } => return request,
            Request::GitDiff { path }
            | Request::GitStage { path }
            | Request::GitUnstage { path }
            | Request::GitRevert { path }
            | Request::GitRemoveUntracked { path }
            | Request::GitConflictStages { path }
            | Request::GitDiffBetween { path, .. }
            | Request::GitApplyHunk { path, .. }
            | Request::Git {
                request: GitRequest::Blame { path, .. },
            } => Some(path),
            Request::GitLog { path, .. } => path.as_ref(),
            _ => None,
        };
        let folder = match path {
            Some(path) => self.around(path),
            None => &self.shown,
        };
        if folder.is_empty() {
            return request;
        }
        Request::GitIn {
            folder: folder.to_owned(),
            request: Box::new(request),
        }
    }

    /// The innermost repository that holds `path`.
    fn around(&self, path: &str) -> &str {
        self.folders
            .iter()
            .filter(|folder| {
                path.strip_prefix(folder.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
            })
            .max_by_key(|folder| folder.len())
            .map_or("", String::as_str)
    }
}

/// Sends a Git request whose answer says nothing more than that it worked.
pub(crate) async fn git_done(request: Request) -> Result<(), String> {
    git_request(request).await.map(|_| ())
}

pub(crate) fn git_ref(json: Option<String>) -> Result<Option<GitDiffRef>, String> {
    json.filter(|text| !text.trim().is_empty())
        .map(|text| serde_json::from_str(&text))
        .transpose()
        .map_err(|error| format!("Invalid Git ref: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(request: Request) -> Option<String> {
        match request {
            Request::GitIn { folder, .. } => Some(folder),
            _ => None,
        }
    }

    #[test]
    fn a_request_goes_to_the_repository_of_its_file() {
        let known = Repositories {
            folders: ["", "api", "api/vendor/x", "web"].map(str::to_owned).into(),
            shown: "web".into(),
        };
        let diff = |path: &str| folder(known.place(Request::GitDiff { path: path.into() }));
        assert_eq!(diff("api/a.rs").as_deref(), Some("api"));
        assert_eq!(diff("api/vendor/x/a.rs").as_deref(), Some("api/vendor/x"));
        assert_eq!(diff("apiary/a.rs"), None);
        assert_eq!(
            folder(known.place(Request::GitStatus)).as_deref(),
            Some("web")
        );
        assert_eq!(folder(known.place(Request::GitWorktreeList)), None);
        assert_eq!(
            folder(Repositories::default().place(Request::GitStatus)),
            None
        );
    }
}
