//! The `WindowHost` module the UI calls for what has nothing to do with a
//! workspace: this computer's settings and state files, and dev containers.

use crate::config::*;
use crate::devcontainer::*;
use nsh_core::prelude::*;

/// The settings, the saved state and the programs of this computer.
#[module]
pub struct WindowHost;

#[module]
impl WindowHost {
    /// Read persisted desktop client state (last workspace, open tabs, active file, explorer folder).
    pub async fn client_state() -> Result<String, String> {
        blocking(move || read_client_state_at(client_state_path().as_deref()))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update persisted desktop client state atomically.
    pub async fn client_state_update(json: String) -> Result<String, String> {
        blocking(move || write_client_state_at(client_state_path().as_deref(), json))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the local desktop client configuration.
    pub async fn client_config() -> Result<String, String> {
        blocking(move || {
            let payload = read_client_config_at(client_config_path().as_deref())?;
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Draw a Mermaid diagram as `{uri, width, height}`: a PNG data URI and its
    /// size in points. `palette` is the window's colors as JSON.
    pub async fn render_mermaid(source: String, palette: String) -> Result<String, String> {
        blocking(move || {
            let palette = serde_json::from_str(&palette).unwrap_or_default();
            let diagram = crate::mermaid::render_guarded(&source, &palette)?;
            serde_json::to_string(&diagram).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// The WSL distributions of this computer, for opening a folder in one.
    pub async fn wsl_distributions() -> Result<Vec<String>, String> {
        blocking(outpost::hosts::distributions).await.map_err(|error| error.to_string())
    }

    /// The folders in `path` on a machine, and with `files` its files, as JSON, or its question whether to
    /// replace the daemon there. "" is this computer, and no folder has to be
    /// open on the machine.
    pub async fn browse(machine: String, path: String, files: bool, approve_upgrade: bool) -> Result<String, String> {
        blocking(move || crate::machines::browse(&machine, &path, files, approve_upgrade))
            .await
            .map_err(|error| error.to_string())?
    }

    /// The agent sessions of every workspace on a machine as
    /// `[{root, sessions}]`, or null while nothing is connected to it.
    pub async fn agents(machine: String) -> Result<Option<String>, String> {
        blocking(move || crate::machines::agents(&machine)).await.map_err(|error| error.to_string())?
    }

    /// The hosts that the SSH settings of this computer's user name.
    pub async fn known_hosts() -> Result<Vec<String>, String> {
        blocking(crate::machines::known_hosts).await.map_err(|error| error.to_string())
    }

    /// Whether outpost has never run here: neither its settings nor its state
    /// are on disk yet.
    pub fn first_launch() -> bool {
        let there = |path: Option<std::path::PathBuf>| path.is_none_or(|path| path.exists());
        !there(client_config_path()) && !there(crate::config::client_state_path())
    }

    /// Saved `theme` name from the client config. Missing values are empty.
    pub fn client_theme() -> String {
        read_client_theme_at(client_config_path().as_deref())
    }

    /// Saved `appearance.uiZoom` in percent, for a window that opens at its
    /// size instead of growing once its settings are read.
    pub fn client_ui_zoom() -> f64 {
        read_client_ui_zoom_at(client_config_path().as_deref())
    }

    /// Whether the plus key of the number pad is down without Shift. Windows
    /// reports that key to shortcuts as Shift and the other plus key.
    pub fn number_pad_plus() -> bool {
        crate::keys::number_pad_plus()
    }

    /// Saved `locale` from the client config. Missing values are `auto`.
    pub fn client_locale() -> String {
        read_client_locale_at(client_config_path().as_deref())
    }

    /// Process locale: `LC_ALL`, then `LC_MESSAGES`, then `LANG`. Windows returns `en`.
    pub fn process_locale() -> String {
        read_process_locale()
    }

    /// Read `themes/*.json` from the client config directory as `[{file, text}]`.
    pub fn theme_files() -> Result<String, String> {
        let files = read_theme_files_at(client_config_path().as_deref())?;
        serde_json::to_string(&files).map_err(|error| error.to_string())
    }

    /// Keeps a package's theme beside the user's own, so that this window
    /// starts with it whatever host it opens.
    pub fn save_theme_file(file: String, text: String) -> Result<(), String> {
        write_theme_file_at(client_config_path().as_deref(), &file, &text)
    }

    /// Validate and write the local desktop client configuration.
    pub async fn client_config_update(json: String) -> Result<String, String> {
        blocking(move || {
            let payload = write_client_config_at(client_config_path().as_deref(), json)?;
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Find a devcontainer.json for a local workspace root.
    pub async fn devcontainer_detect(root: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let detection =
                outpost::devcontainer::detect(&path).map_err(|error| format!("{error:#}"))?;
            let config_path = detection
                .config_path
                .to_str()
                .map(str::to_owned)
                .ok_or_else(|| format!("{} must be UTF-8", detection.config_path.display()))?;
            serde_json::to_string(&serde_json::json!({
                "found": detection.found,
                "name": detection.name,
                "configPath": config_path,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Report the dev container state, id, image, and ports for a local workspace root.
    pub async fn devcontainer_status(root: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let status = outpost::devcontainer::status(&path, |_| {})
                .map_err(|error| format!("{error:#}"))?;
            serde_json::to_string(&serde_json::json!({
                "state": status.state,
                "id": status.id,
                "image": status.image,
                "ports": status.ports,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Start an up, rebuild, or down job. Logs are read with `devcontainer_poll`.
    pub async fn devcontainer_start(root: String, action: String) -> Result<String, String> {
        blocking(move || {
            let path = require_local_workspace_root(&root)?;
            let action = parse_devcontainer_action(&action)?;
            let job_id = spawn_devcontainer_job(path, action);
            serde_json::to_string(&serde_json::json!({ "jobId": job_id }))
                .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read dev container log lines appended since `offset`.
    pub async fn devcontainer_poll(job_id: String, offset: u64) -> Result<String, String> {
        blocking(move || poll_devcontainer_job(&job_id, offset))
            .await
            .map_err(|error| error.to_string())?
    }
}
