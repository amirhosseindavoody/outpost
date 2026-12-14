//! Dev container jobs for local workspaces, run in the background and polled
//! by the UI for their log lines.

use outpost::Target;
use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::thread;

pub(crate) static NEXT_DEVCONTAINER_JOB: AtomicU64 = AtomicU64::new(1);
pub(crate) static DEVCONTAINER_JOBS: LazyLock<Mutex<HashMap<String, DevcontainerJob>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Default)]
pub(crate) struct DevcontainerJob {
    pub(crate) lines: Vec<String>,
    pub(crate) done: bool,
    pub(crate) error: Option<String>,
    pub(crate) container_id: String,
    pub(crate) workspace_folder: String,
}

pub(crate) enum DevcontainerAction {
    Up,
    Rebuild,
    Down,
}

pub(crate) fn require_local_workspace_root(root: &str) -> Result<PathBuf, String> {
    let trimmed = root.trim();
    if trimmed.is_empty() {
        return Err("Dev container path cannot be empty".into());
    }
    match Target::parse(trimmed).map_err(|error| format!("{error:#}"))? {
        Target::Local(path) => Ok(path),
        Target::Ssh { .. } => Err(
            "Dev containers can only be managed for a local workspace, not an SSH workspace".into(),
        ),
        Target::Container { .. } => Err(
            "Dev containers can only be managed for a local workspace, not a container workspace"
                .into(),
        ),
    }
}

pub(crate) fn parse_devcontainer_action(action: &str) -> Result<DevcontainerAction, String> {
    match action {
        "up" => Ok(DevcontainerAction::Up),
        "rebuild" => Ok(DevcontainerAction::Rebuild),
        "down" => Ok(DevcontainerAction::Down),
        _ => Err("Dev container action must be up, rebuild, or down".into()),
    }
}

pub(crate) fn devcontainer_jobs() -> MutexGuard<'static, HashMap<String, DevcontainerJob>> {
    DEVCONTAINER_JOBS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

pub(crate) fn push_devcontainer_line(job_id: &str, line: &str) {
    let mut jobs = devcontainer_jobs();
    let Some(job) = jobs.get_mut(job_id) else {
        return;
    };
    if job.done {
        return;
    }
    job.lines.push(line.to_owned());
}

pub(crate) fn complete_devcontainer_job(
    job_id: &str,
    error: Option<String>,
    container_id: String,
    workspace_folder: String,
) {
    let mut jobs = devcontainer_jobs();
    let Some(job) = jobs.get_mut(job_id) else {
        return;
    };
    if job.done {
        return;
    }
    job.done = true;
    job.error = error;
    if !container_id.is_empty() {
        job.container_id = container_id;
    }
    if !workspace_folder.is_empty() {
        job.workspace_folder = workspace_folder;
    }
}

pub(crate) fn poll_devcontainer_job(job_id: &str, offset: u64) -> Result<String, String> {
    let jobs = devcontainer_jobs();
    let job = jobs.get(job_id).ok_or("Unknown dev container job")?;
    let start = usize::try_from(offset)
        .unwrap_or(usize::MAX)
        .min(job.lines.len());
    serde_json::to_string(&serde_json::json!({
        "lines": &job.lines[start..],
        "done": job.done,
        "error": job.error,
        "containerId": job.container_id,
        "workspaceFolder": job.workspace_folder,
    }))
    .map_err(|error| error.to_string())
}

pub(crate) fn spawn_devcontainer_job(root: PathBuf, action: DevcontainerAction) -> String {
    let id = NEXT_DEVCONTAINER_JOB
        .fetch_add(1, Ordering::Relaxed)
        .to_string();
    devcontainer_jobs().insert(id.clone(), DevcontainerJob::default());
    let job_id = id.clone();
    thread::spawn(move || {
        let panicked = catch_unwind(AssertUnwindSafe(|| {
            run_devcontainer_job(&job_id, &root, action);
        }));
        if panicked.is_err() {
            complete_devcontainer_job(
                &job_id,
                Some("Dev container task stopped unexpectedly".into()),
                String::new(),
                String::new(),
            );
        }
    });
    id
}

pub(crate) fn run_devcontainer_job(job_id: &str, root: &Path, action: DevcontainerAction) {
    let mut log = |line: &str| push_devcontainer_line(job_id, line);
    let outcome = match action {
        DevcontainerAction::Up => outpost::devcontainer::up(root, &mut log),
        DevcontainerAction::Rebuild => outpost::devcontainer::rebuild(root, &mut log),
        DevcontainerAction::Down => outpost::devcontainer::down(root, &mut log),
    };
    let folder = outpost::devcontainer::container_workspace(root)
        .ok()
        .map(|(folder, _)| folder)
        .unwrap_or_default();
    match outcome {
        Ok(status) => complete_devcontainer_job(job_id, None, status.id, folder),
        Err(error) => {
            complete_devcontainer_job(job_id, Some(format!("{error:#}")), String::new(), folder)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        DevcontainerJob, devcontainer_jobs, parse_devcontainer_action, poll_devcontainer_job,
        require_local_workspace_root,
    };
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_ssh_and_container_devcontainer_roots() {
        assert!(require_local_workspace_root("").is_err());
        assert!(require_local_workspace_root("   ").is_err());
        let ssh = require_local_workspace_root("dev@lab:/src").unwrap_err();
        assert!(ssh.contains("SSH"));
        let container =
            require_local_workspace_root("container:devbox:/workspaces/app").unwrap_err();
        assert!(container.contains("container workspace"));
        assert_eq!(
            require_local_workspace_root("  /work/app  ").unwrap(),
            PathBuf::from("/work/app")
        );
        assert!(parse_devcontainer_action("up").is_ok());
        assert!(parse_devcontainer_action("rebuild").is_ok());
        assert!(parse_devcontainer_action("down").is_ok());
        assert!(parse_devcontainer_action("open").is_err());
    }

    #[test]
    fn polls_devcontainer_log_lines_since_offset() {
        let id = format!(
            "test-job-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        devcontainer_jobs().insert(
            id.clone(),
            DevcontainerJob {
                lines: vec!["one".into(), "two".into()],
                done: true,
                error: None,
                container_id: "abc".into(),
                workspace_folder: "/workspaces/app".into(),
            },
        );
        let raw = poll_devcontainer_job(&id, 1).unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["lines"], serde_json::json!(["two"]));
        assert_eq!(value["done"], true);
        assert!(value["error"].is_null());
        assert_eq!(value["containerId"], "abc");
        assert_eq!(value["workspaceFolder"], "/workspaces/app");
        assert_eq!(
            poll_devcontainer_job(&id, 9).unwrap(),
            serde_json::to_string(&serde_json::json!({
                "lines": [],
                "done": true,
                "error": null,
                "containerId": "abc",
                "workspaceFolder": "/workspaces/app",
            }))
            .unwrap()
        );
        assert!(poll_devcontainer_job("missing-devcontainer-job", 0).is_err());
        devcontainer_jobs().remove(&id);
    }
}
