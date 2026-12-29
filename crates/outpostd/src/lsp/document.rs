//! What every language request starts from: the shared buffer's text and the
//! servers to ask.

use super::Config;
use crate::buffer::Buffers;
use crate::shell::ConfigState;
use crate::workspace::Workspace;
use anyhow::{Result, anyhow, ensure};
use outpost_protocol::Response;
use std::sync::Mutex;

/// The language servers in the daemon's configuration.
pub fn read_config(config: &Mutex<ConfigState>) -> Result<Config> {
    Ok(config
        .lock()
        .map_err(|_| anyhow!("daemon configuration unavailable"))?
        .config()
        .lsp
        .clone())
}

/// The path and text of a file a language request is about, and the servers
/// for its workspace; an error when the text has moved on.
pub fn checked_document(
    workspace: &Workspace,
    buffers: &Mutex<Buffers>,
    config: &Mutex<ConfigState>,
    path: &str,
    revision: u64,
) -> Result<(String, String, Config)> {
    ensure!(
        !crate::buffer::is_untitled(path),
        "language features require a saved workspace path"
    );
    let snapshot = buffers
        .lock()
        .map_err(|_| anyhow!("buffer state unavailable"))?
        .open(workspace, path)?;
    let Response::Buffer {
        path,
        text,
        revision: current,
        ..
    } = snapshot
    else {
        unreachable!("buffer open always returns a snapshot")
    };
    ensure!(current == revision, "stale language request revision");
    let lsp_config = read_config(config)?.for_workspace(workspace.path());
    Ok((path, text, lsp_config))
}
