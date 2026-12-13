//! Native Shell bridge for the daemon-backed explorer and viewer.

use nsh_core::prelude::*;
use outpost::{Client, Target};
use outpost_protocol::Entry;
use serde::Serialize;
use std::sync::{Mutex, MutexGuard, OnceLock};

static TARGET: OnceLock<Target> = OnceLock::new();
static CLIENT: Mutex<Option<Client>> = Mutex::new(None);

/// Used by the portable host, which receives launch arguments directly.
pub fn set_target(target: Target) {
    let _ = TARGET.set(target);
}

#[native_module("outpost-native")]
fn native(registry: &mut Registry) {
    registry.module::<WorkspaceHost>();
}

#[derive(Serialize)]
struct Workspace {
    root: String,
    host: Option<String>,
    entries: Vec<Entry>,
}

fn connection() -> Result<MutexGuard<'static, Option<Client>>, String> {
    CLIENT
        .lock()
        .map_err(|_| "Workspace connection lock failed".into())
}

fn with_client<T>(operation: impl FnOnce(&mut Client) -> Result<T, String>) -> Result<T, String> {
    let mut connection = connection()?;
    let client = connection.as_mut().ok_or("Open a workspace first")?;
    operation(client)
}

/// Lists and reads files in the connected workspace.
#[module]
pub struct WorkspaceHost;

#[module]
impl WorkspaceHost {
    /// Open the workspace selected by the launcher and list its root.
    pub async fn open() -> Result<String, String> {
        blocking(|| {
            let target = TARGET
                .get()
                .cloned()
                .map(Ok)
                .unwrap_or_else(Target::from_env)
                .map_err(|error| format!("{error:#}"))?;
            let host = match &target {
                Target::Local(_) => None,
                Target::Ssh { host, .. } => Some(host.clone()),
            };
            let mut connection = connection()?;
            let mut client = Client::connect(target).map_err(|error| format!("{error:#}"))?;
            let workspace = Workspace {
                root: client.root().to_owned(),
                host,
                entries: client.list(".").map_err(|error| format!("{error:#}"))?,
            };
            let snapshot = serde_json::to_string(&workspace).map_err(|error| error.to_string())?;
            *connection = Some(client);
            Ok(snapshot)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List entries in a workspace-relative directory.
    pub async fn list(path: String) -> Result<String, String> {
        blocking(move || {
            with_client(|client| {
                let entries = client.list(&path).map_err(|error| format!("{error:#}"))?;
                serde_json::to_string(&entries).map_err(|error| error.to_string())
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a workspace-relative UTF-8 file.
    pub async fn read(path: String) -> Result<String, String> {
        blocking(move || {
            with_client(|client| client.read(&path).map_err(|error| format!("{error:#}")))
        })
        .await
        .map_err(|error| error.to_string())?
    }
}
