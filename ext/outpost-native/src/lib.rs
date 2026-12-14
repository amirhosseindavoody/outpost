//! Native Shell bridge for the daemon-backed explorer and viewer.

use nsh_core::prelude::*;
use outpost::remote::{self, Preparation, RunningDaemon};
use outpost::{
    Client, DaemonStatusInfo, Target, container_remote_user, describe_request_error,
    restart_container_daemon, restart_local_daemon, restart_ssh_daemon, stop_container_daemon,
    stop_local_daemon, stop_ssh_daemon,
};
use outpost_protocol::{
    BufferRefreshAction, BufferRevision, Entry, GitDiffRef, GitHunkAction, LspFeature, LspPosition,
    LspServerAction, Request, Response, TerminalSize,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::{env, fs};

const CONFIG_LIMIT: usize = 1024 * 1024;
const DISCONNECT_PREFIX: &str = "Disconnected from outpostd: ";
static NEXT_CLIENT_TEMP: AtomicU64 = AtomicU64::new(0);
static NEXT_DEVCONTAINER_JOB: AtomicU64 = AtomicU64::new(1);
static DEVCONTAINER_JOBS: LazyLock<Mutex<HashMap<String, DevcontainerJob>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static TARGET: OnceLock<Target> = OnceLock::new();
static LAST_TARGET: Mutex<Option<Target>> = Mutex::new(None);
static DISCONNECT_REASON: Mutex<Option<String>> = Mutex::new(None);
static CLIENT: Mutex<Option<Session>> = Mutex::new(None);
static LANGUAGE_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static SEARCH_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static SEARCH_CANCEL_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static GIT_CLIENT: Mutex<Option<Client>> = Mutex::new(None);
static REMOTE_UPGRADE: Mutex<Option<(String, RunningDaemon)>> = Mutex::new(None);

struct Session {
    client: Client,
    target: Target,
    terminal_utf8: HashMap<u32, Vec<u8>>,
}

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

#[derive(Serialize)]
struct ConfigPayload {
    path: Option<String>,
    json: String,
}

/// Client configuration fields this host reads. Other keys are ignored.
#[derive(Debug, Deserialize)]
struct ClientConfig {
    #[serde(default)]
    theme: Option<String>,
    /// Missing, null, or blank means `auto` (the process locale).
    #[serde(default)]
    locale: Option<String>,
}

#[derive(Serialize)]
struct ThemeFileText {
    file: String,
    text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PersistedTarget {
    Local { path: String },
    Ssh { host: String, path: String },
    Container { container: String, path: String },
}

impl PersistedTarget {
    fn from_target(target: &Target, canonical_root: &str) -> Self {
        match target {
            Target::Local(_) => Self::Local {
                path: canonical_root.to_owned(),
            },
            Target::Ssh { host, path } => Self::Ssh {
                host: host.clone(),
                path: path.clone(),
            },
            Target::Container { container, .. } => Self::Container {
                container: container.clone(),
                path: canonical_root.to_owned(),
            },
        }
    }

    fn into_target(self) -> Result<Target, String> {
        match self {
            Self::Local { path } => Ok(Target::Local(PathBuf::from(path))),
            Self::Ssh { host, path } => {
                Target::parse(&format!("{host}:{path}")).map_err(|error| format!("{error:#}"))
            }
            Self::Container { container, path } => {
                Target::parse(&format!("container:{container}:{path}"))
                    .map_err(|error| format!("{error:#}"))
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionSnapshot {
    connected: bool,
    host: Option<String>,
    reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DaemonStatusPayload {
    running: bool,
    host: Option<String>,
    pid: Option<u32>,
    version: Option<String>,
    protocol_version: Option<u32>,
    uptime_secs: Option<u64>,
    active_sessions: Option<u32>,
    config_path: Option<String>,
}

impl DaemonStatusPayload {
    fn from_info(host: Option<String>, info: DaemonStatusInfo) -> Self {
        Self {
            running: true,
            host,
            pid: Some(info.pid),
            version: Some(info.version),
            protocol_version: Some(info.protocol_version),
            uptime_secs: Some(info.uptime_secs),
            active_sessions: Some(info.active_sessions),
            config_path: info.config_path,
        }
    }

    fn stopped(host: Option<String>) -> Self {
        Self {
            running: false,
            host,
            pid: None,
            version: None,
            protocol_version: None,
            uptime_secs: None,
            active_sessions: None,
            config_path: None,
        }
    }
}

fn client_state_path() -> Option<PathBuf> {
    if let Some(path) = env::var_os("OUTPOST_STATE_FILE").filter(|path| !path.is_empty()) {
        return Some(PathBuf::from(path));
    }
    let directory = env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            cfg!(windows)
                .then(|| env::var_os("LOCALAPPDATA"))
                .flatten()
                .map(PathBuf::from)
        })
        .or_else(|| {
            env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|home| home.join(".local/state"))
        })?;
    Some(directory.join("outpost/state.json"))
}

fn read_json_file_at(path: Option<&Path>, label: &str) -> Result<String, String> {
    let Some(path) = path else {
        return Ok("{}".into());
    };
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(format!("{label} {} must be a regular file", path.display()));
            }
            if meta.len() > CONFIG_LIMIT as u64 {
                return Err(format!("{label} {} exceeds 1 MiB", path.display()));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok("{}".into());
        }
        Err(error) => return Err(format!("Inspect {}: {error}", path.display())),
    }
    let file = fs::File::open(path).map_err(|error| format!("Read {}: {error}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(CONFIG_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Read {}: {error}", path.display()))?;
    if bytes.len() > CONFIG_LIMIT {
        return Err(format!("{label} {} exceeds 1 MiB", path.display()));
    }
    String::from_utf8(bytes).map_err(|_| format!("{label} {} is not UTF-8", path.display()))
}

fn write_json_file_at(path: Option<&Path>, json: &str, label: &str) -> Result<(), String> {
    if json.len() > CONFIG_LIMIT {
        return Err(format!("{label} exceeds 1 MiB"));
    }
    if json.contains('\0') {
        return Err(format!("{label} must not contain NUL bytes"));
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|error| format!("Invalid {label} JSON: {error}"))?;
    if !value.is_object() {
        return Err(format!("{label} must be a JSON object"));
    }
    let path = path.ok_or_else(|| format!("{label} path is unavailable"))?;
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(format!("{label} {} must be a regular file", path.display()));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Inspect {}: {error}", path.display())),
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| format!("{label} path must have a parent directory"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)
            .map_err(|error| format!("Create {}: {error}", parent.display()))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Create {}: {error}", parent.display()))?;
    }
    let temp = parent.join(format!(
        ".outpost-tmp-{}-{}.tmp",
        std::process::id(),
        NEXT_CLIENT_TEMP.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temp)
        .map_err(|error| format!("Create {}: {error}", temp.display()))?;
    let write_res = (|| -> std::io::Result<()> {
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if let Err(error) = write_res {
        let _ = fs::remove_file(&temp);
        return Err(format!("Write {}: {error}", path.display()));
    }
    Ok(())
}

fn read_client_state_at(path: Option<&Path>) -> Result<String, String> {
    let text = read_json_file_at(path, "Client state")?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("Invalid client state JSON: {error}"))?;
    if !value.is_object() {
        return Err("Client state must be a JSON object".into());
    }
    Ok(text)
}

fn write_client_state_at(path: Option<&Path>, json: String) -> Result<String, String> {
    let incoming: serde_json::Value = serde_json::from_str(&json)
        .map_err(|error| format!("Invalid client state JSON: {error}"))?;
    let mut incoming_obj = incoming
        .as_object()
        .ok_or("Client state must be a JSON object")?
        .clone();
    if !incoming_obj.contains_key("lastTarget")
        && let Ok(existing_text) = read_json_file_at(path, "Client state")
        && let Ok(existing_val) = serde_json::from_str::<serde_json::Value>(&existing_text)
        && let Some(last) = existing_val.get("lastTarget").cloned()
    {
        incoming_obj.insert("lastTarget".into(), last);
    }
    let serialized = serde_json::to_string(&incoming_obj).map_err(|error| error.to_string())?;
    write_json_file_at(path, &serialized, "Client state")?;
    Ok(serialized)
}

fn read_last_target_at(path: Option<&Path>) -> Option<Target> {
    let text = read_client_state_at(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let last = value.get("lastTarget")?.clone();
    let parsed: PersistedTarget = serde_json::from_value(last).ok()?;
    parsed.into_target().ok()
}

fn save_last_target_at(path: Option<&Path>, target: &Target, canonical_root: &str) {
    let Some(path) = path else {
        return;
    };
    let mut map = read_json_file_at(Some(path), "Client state")
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    if let Ok(encoded) = serde_json::to_value(PersistedTarget::from_target(target, canonical_root))
    {
        map.insert("lastTarget".into(), encoded);
    }
    if let Ok(serialized) = serde_json::to_string(&map) {
        let _ = write_json_file_at(Some(path), &serialized, "Client state");
    }
}

fn client_config_path() -> Option<PathBuf> {
    if let Some(path) = env::var_os("OUTPOST_CLIENT_CONFIG").filter(|path| !path.is_empty()) {
        return Some(PathBuf::from(path));
    }
    let directory = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            cfg!(windows)
                .then(|| env::var_os("APPDATA"))
                .flatten()
                .map(PathBuf::from)
        })
        .or_else(|| {
            env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|home| home.join(".config"))
        })?;
    Some(directory.join("outpost/client.json"))
}

fn validate_client_config(json: &str) -> Result<(), String> {
    if json.len() > CONFIG_LIMIT {
        return Err("Client configuration exceeds 1 MiB".into());
    }
    if json.contains('\0') {
        return Err("Client configuration must not contain NUL bytes".into());
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|error| format!("Invalid client JSON: {error}"))?;
    let obj = value
        .as_object()
        .ok_or("Client configuration must be a JSON object")?;
    if let Some(editor) = obj.get("editor") {
        let editor = editor
            .as_object()
            .ok_or("editor settings must be a JSON object")?;
        if let Some(size) = editor.get("fontSize")
            && !size.is_null()
        {
            let size = size.as_f64().ok_or("editor.fontSize must be a number")?;
            if !size.is_finite() || !(8.0..=72.0).contains(&size) {
                return Err("editor.fontSize must be between 8 and 72".into());
            }
        }
        if let Some(wrap) = editor.get("wordWrap")
            && !wrap.is_null()
            && !wrap.is_boolean()
        {
            return Err("editor.wordWrap must be a boolean".into());
        }
        if let Some(format) = editor.get("formatOnSave")
            && !format.is_null()
            && !format.is_boolean()
        {
            return Err("editor.formatOnSave must be a boolean".into());
        }
        for key in [
            "autoSave",
            "trimTrailingWhitespace",
            "insertFinalNewline",
            "showWhitespaces",
            "indentGuides",
        ] {
            if let Some(value) = editor.get(key)
                && !value.is_null()
                && !value.is_boolean()
            {
                return Err(format!("editor.{key} must be a boolean"));
            }
        }
        if let Some(rulers) = editor.get("rulers")
            && !rulers.is_null()
        {
            let rulers = rulers.as_array().ok_or("editor.rulers must be an array")?;
            if rulers.len() > 16 {
                return Err("editor.rulers may contain at most 16 columns".into());
            }
            for ruler in rulers {
                let ruler = ruler
                    .as_u64()
                    .ok_or("editor.rulers must be column numbers")?;
                if !(1..=1000).contains(&ruler) {
                    return Err("editor.rulers must be between 1 and 1000".into());
                }
            }
        }
    }
    if let Some(terminal) = obj.get("terminal") {
        let terminal = terminal
            .as_object()
            .ok_or("terminal settings must be a JSON object")?;
        if let Some(size) = terminal.get("fontSize")
            && !size.is_null()
        {
            let size = size.as_f64().ok_or("terminal.fontSize must be a number")?;
            if !size.is_finite() || !(8.0..=72.0).contains(&size) {
                return Err("terminal.fontSize must be between 8 and 72".into());
            }
        }
    }
    if let Some(explorer) = obj.get("explorer") {
        let explorer = explorer
            .as_object()
            .ok_or("explorer settings must be a JSON object")?;
        if let Some(patterns) = explorer.get("hiddenPatterns")
            && !patterns.is_null()
        {
            let patterns = patterns
                .as_array()
                .ok_or("explorer.hiddenPatterns must be an array")?;
            if patterns.len() > 256 {
                return Err("explorer.hiddenPatterns may contain at most 256 entries".into());
            }
            for pattern in patterns {
                let pattern = pattern
                    .as_str()
                    .ok_or("explorer.hiddenPatterns entries must be strings")?;
                if pattern.contains('\0') {
                    return Err("explorer.hiddenPatterns entries must not contain NUL".into());
                }
            }
        }
    }
    if let Some(appearance) = obj.get("appearance") {
        let appearance = appearance
            .as_object()
            .ok_or("appearance settings must be a JSON object")?;
        for key in ["uiZoom", "contentZoom"] {
            if let Some(zoom) = appearance.get(key)
                && !zoom.is_null()
            {
                let zoom = zoom
                    .as_f64()
                    .ok_or(format!("appearance.{key} must be a number"))?;
                if !zoom.is_finite() || !(80.0..=200.0).contains(&zoom) {
                    return Err(format!("appearance.{key} must be between 80 and 200"));
                }
            }
        }
    }
    if let Some(keybindings) = obj.get("keybindings")
        && !keybindings.is_null()
    {
        let bindings = keybindings
            .as_array()
            .ok_or("keybindings must be an array")?;
        if bindings.len() > 256 {
            return Err("keybindings may contain at most 256 entries".into());
        }
        for entry in bindings {
            let entry = entry
                .as_object()
                .ok_or("Each keybinding entry must be an object")?;
            let key = entry
                .get("key")
                .and_then(serde_json::Value::as_str)
                .ok_or("Each keybinding requires a key string")?;
            if key.trim().is_empty() || key.contains('\0') {
                return Err("Keybinding key cannot be empty".into());
            }
            match entry.get("action") {
                Some(serde_json::Value::String(action)) if !action.trim().is_empty() => {}
                Some(serde_json::Value::Null) => {}
                _ => return Err("Keybinding action must be a string or null".into()),
            }
            if let Some(context) = entry.get("context")
                && !context.is_null()
            {
                let context = context
                    .as_str()
                    .ok_or("Keybinding context must be a string")?;
                if !matches!(context, "global" | "editor" | "terminal") {
                    return Err("Keybinding context must be global, editor, or terminal".into());
                }
            }
        }
    }
    if let Some(theme) = obj.get("theme")
        && !theme.is_null()
    {
        let theme = theme.as_str().ok_or("theme must be a string")?;
        if theme.contains('\0') || theme.len() > 128 {
            return Err("theme must be at most 128 characters".into());
        }
    }
    if let Some(locale) = obj.get("locale")
        && !locale.is_null()
    {
        let locale = locale.as_str().ok_or("locale must be a string")?;
        if locale.contains('\0') || locale.len() > 128 {
            return Err("locale must be at most 128 characters".into());
        }
    }
    Ok(())
}

fn read_client_config_at(path: Option<&Path>) -> Result<ConfigPayload, String> {
    let Some(path) = path else {
        return Ok(ConfigPayload {
            path: None,
            json: "{}".into(),
        });
    };
    let path_str = path.to_string_lossy().into_owned();
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(format!(
                    "Client config {} must be a regular file",
                    path.display()
                ));
            }
            if meta.len() > CONFIG_LIMIT as u64 {
                return Err(format!("Client config {} exceeds 1 MiB", path.display()));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ConfigPayload {
                path: Some(path_str),
                json: "{}".into(),
            });
        }
        Err(error) => return Err(format!("Inspect {}: {error}", path.display())),
    }
    let file = fs::File::open(path).map_err(|error| format!("Read {}: {error}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(CONFIG_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Read {}: {error}", path.display()))?;
    if bytes.len() > CONFIG_LIMIT {
        return Err(format!("Client config {} exceeds 1 MiB", path.display()));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| format!("Client config {} is not UTF-8", path.display()))?;
    validate_client_config(&text)?;
    Ok(ConfigPayload {
        path: Some(path_str),
        json: text,
    })
}

fn write_client_config_at(path: Option<&Path>, json: String) -> Result<ConfigPayload, String> {
    validate_client_config(&json)?;
    let path = path.ok_or("Client configuration path is unavailable")?;
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(format!(
                    "Client config {} must be a regular file",
                    path.display()
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Inspect {}: {error}", path.display())),
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or("Client configuration path must have a parent directory")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)
            .map_err(|error| format!("Create {}: {error}", parent.display()))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Create {}: {error}", parent.display()))?;
    }
    let temp = parent.join(format!(
        ".outpost-client-{}-{}.tmp",
        std::process::id(),
        NEXT_CLIENT_TEMP.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temp)
        .map_err(|error| format!("Create {}: {error}", temp.display()))?;
    let write_res = (|| -> std::io::Result<()> {
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if let Err(error) = write_res {
        let _ = fs::remove_file(&temp);
        return Err(format!("Write {}: {error}", path.display()));
    }
    Ok(ConfigPayload {
        path: Some(path.to_string_lossy().into_owned()),
        json,
    })
}

/// First non-empty of `LC_ALL`, `LC_MESSAGES`, `LANG`. Anything else is `en`.
fn locale_from_vars(lc_all: Option<&str>, lc_messages: Option<&str>, lang: Option<&str>) -> String {
    for value in [lc_all, lc_messages, lang].into_iter().flatten() {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    "en".to_owned()
}

fn read_process_locale() -> String {
    // Windows has no short equivalent of the Unix locale env vars here.
    #[cfg(unix)]
    let vars = {
        let lc_all = env::var("LC_ALL").ok();
        let lc_messages = env::var("LC_MESSAGES").ok();
        let lang = env::var("LANG").ok();
        (lc_all, lc_messages, lang)
    };
    #[cfg(not(unix))]
    let vars: (Option<String>, Option<String>, Option<String>) = (None, None, None);
    locale_from_vars(vars.0.as_deref(), vars.1.as_deref(), vars.2.as_deref())
}

fn read_client_locale_at(path: Option<&Path>) -> String {
    let Ok(payload) = read_client_config_at(path) else {
        return "auto".into();
    };
    serde_json::from_str::<ClientConfig>(&payload.json)
        .ok()
        .and_then(|config| config.locale)
        .map(|locale| locale.trim().to_owned())
        .filter(|locale| !locale.is_empty())
        .unwrap_or_else(|| "auto".into())
}

fn read_client_theme_at(path: Option<&Path>) -> String {
    let Ok(payload) = read_client_config_at(path) else {
        return String::new();
    };
    serde_json::from_str::<ClientConfig>(&payload.json)
        .ok()
        .and_then(|config| config.theme)
        .unwrap_or_default()
}

fn read_theme_file(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > CONFIG_LIMIT as u64 {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(CONFIG_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > CONFIG_LIMIT {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn read_theme_files_at(config_path: Option<&Path>) -> Result<Vec<ThemeFileText>, String> {
    let Some(config_path) = config_path else {
        return Ok(Vec::new());
    };
    let Some(parent) = config_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    else {
        return Ok(Vec::new());
    };
    let dir = parent.join("themes");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {}
        Ok(_) => return Ok(Vec::new()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Inspect {}: {error}", dir.display())),
    }
    let mut names = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|error| format!("Read {}: {error}", dir.display()))? {
        let entry = entry.map_err(|error| format!("Read {}: {error}", dir.display()))?;
        let Some(name) = entry.file_name().into_string().ok() else {
            continue;
        };
        if name.ends_with(".json") {
            names.push(name);
        }
    }
    names.sort();
    names.truncate(256);
    let mut files = Vec::new();
    for name in names {
        let Some(text) = read_theme_file(&dir.join(&name)) else {
            continue;
        };
        files.push(ThemeFileText { file: name, text });
    }
    Ok(files)
}

fn clear_background_clients() {
    if let Ok(mut client) = LANGUAGE_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = SEARCH_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = SEARCH_CANCEL_CLIENT.lock() {
        *client = None;
    }
    if let Ok(mut client) = GIT_CLIENT.lock() {
        *client = None;
    }
}

fn drop_all_connections(reason: Option<String>) {
    if let Ok(mut client) = CLIENT.lock() {
        *client = None;
    }
    clear_background_clients();
    if let Ok(mut slot) = DISCONNECT_REASON.lock() {
        *slot = reason;
    }
}

fn tag_request_error((transport, message): (bool, String)) -> (bool, String) {
    if transport {
        (true, format!("{DISCONNECT_PREFIX}{message}"))
    } else {
        (false, message)
    }
}

fn daemon_config_request(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::DaemonConfig { path, json } => {
            serde_json::to_string(&ConfigPayload { path, json }).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected daemon configuration response".into()),
    })
}

fn extension_entries(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::Extensions { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected extensions response".into()),
    })
}

fn extension_run(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::ExtensionRun { .. } => {
            serde_json::to_string(&response).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected extension response".into()),
    })
}

fn workspace_config_request(request: Request) -> Result<String, String> {
    with_client_request(request, |response| match response {
        Response::WorkspaceConfig { path, json } => serde_json::to_string(&ConfigPayload {
            path: Some(path),
            json,
        })
        .map_err(|error| error.to_string()),
        _ => Err("Unexpected workspace configuration response".into()),
    })
}

fn connection() -> Result<MutexGuard<'static, Option<Session>>, String> {
    CLIENT
        .lock()
        .map_err(|_| "Workspace connection lock failed".into())
}

fn with_session<T>(operation: impl FnOnce(&mut Session) -> Result<T, String>) -> Result<T, String> {
    let mut connection = connection()?;
    if let Some(session) = connection.as_mut() {
        operation(session)
    } else if let Ok(reason) = DISCONNECT_REASON.lock()
        && let Some(message) = reason.as_ref()
    {
        Err(format!("{DISCONNECT_PREFIX}{message}"))
    } else {
        Err("Open a workspace first".into())
    }
}

fn with_client_request<T>(
    request: Request,
    handle: impl FnOnce(Response) -> Result<T, String>,
) -> Result<T, String> {
    let mut dropped: Option<String> = None;
    let result = {
        let mut connection = connection()?;
        if let Some(session) = connection.as_mut() {
            match session.client.request(request) {
                Ok(response) => handle(response),
                Err(error) => {
                    let (transport, message) = tag_request_error(describe_request_error(error));
                    if transport {
                        *connection = None;
                        dropped = Some(message.trim_start_matches(DISCONNECT_PREFIX).to_owned());
                    }
                    Err(message)
                }
            }
        } else if let Ok(reason) = DISCONNECT_REASON.lock()
            && let Some(message) = reason.as_ref()
        {
            Err(format!("{DISCONNECT_PREFIX}{message}"))
        } else {
            Err("Open a workspace first".into())
        }
    };
    if let Some(reason) = dropped {
        clear_background_clients();
        if let Ok(mut slot) = DISCONNECT_REASON.lock() {
            *slot = Some(reason);
        }
    }
    result
}

fn active_target() -> Result<Target, String> {
    if let Ok(last) = LAST_TARGET.lock()
        && let Some(target) = last.clone()
    {
        return Ok(target);
    }
    if let Some(target) = TARGET.get().cloned() {
        return Ok(target);
    }
    if let Some(target) = Target::from_env_explicit().map_err(|error| format!("{error:#}"))? {
        return Ok(target);
    }
    if let Some(target) = read_last_target_at(client_state_path().as_deref()) {
        return Ok(target);
    }
    Target::from_env().map_err(|error| format!("{error:#}"))
}

fn terminal_text(pending: &mut Vec<u8>, data: Vec<u8>, flush: bool) -> String {
    pending.extend(data);
    let mut text = String::new();
    let mut read = 0;
    while read < pending.len() {
        match std::str::from_utf8(&pending[read..]) {
            Ok(tail) => {
                text.push_str(tail);
                read = pending.len();
            }
            Err(error) => {
                let end = read + error.valid_up_to();
                text.push_str(std::str::from_utf8(&pending[read..end]).unwrap());
                read = end;
                if let Some(length) = error.error_len() {
                    text.push('\u{fffd}');
                    read += length;
                } else {
                    if flush {
                        text.push('\u{fffd}');
                        read = pending.len();
                    }
                    break;
                }
            }
        }
    }
    pending.drain(..read);
    text
}

async fn buffer_request(request: Request) -> Result<String, String> {
    blocking(move || {
        with_client_request(request, |response| match response {
            Response::Buffer { .. } | Response::BufferDrafts { .. } => {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            }
            _ => Err("Unexpected editor buffer response".into()),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn background_request(
    slot: &'static Mutex<Option<Client>>,
    request: Request,
) -> Result<String, String> {
    blocking(move || {
        let target = with_session(|session| Ok(session.target.clone()))?;
        let mut connection = slot
            .lock()
            .map_err(|_| "Background connection lock failed")?;
        if connection.is_none() {
            match Client::connect(target) {
                Ok(client) => *connection = Some(client),
                Err(error) => {
                    drop(connection);
                    let message = format!("{error:#}");
                    drop_all_connections(Some(message.clone()));
                    return Err(format!("{DISCONNECT_PREFIX}{message}"));
                }
            }
        }
        let response = match connection
            .as_mut()
            .expect("background connection is open")
            .request(request)
        {
            Ok(response) => response,
            Err(error) => {
                let (transport, message) = describe_request_error(error);
                if transport {
                    *connection = None;
                    drop(connection);
                    drop_all_connections(Some(message.clone()));
                    return Err(format!("{DISCONNECT_PREFIX}{message}"));
                }
                return Err(message);
            }
        };
        match response {
            Response::LspResult { .. }
            | Response::LspPrepareRenameResult { .. }
            | Response::LspCodeActionResolved { .. }
            | Response::LspCommandExecuted { .. }
            | Response::LspWorkspaceEditPreviewed { .. }
            | Response::LspWorkspaceEditApplied { .. }
            | Response::LspServerStatuses { .. }
            | Response::LspServerLogEntries { .. }
            | Response::LspWorkspaceDiagnostics { .. }
            | Response::LspWorkspaceSymbolResults { .. }
            | Response::LspResolvedMany { .. }
            | Response::QuickOpenResults { .. }
            | Response::WorkspaceSearchResults { .. }
            | Response::WorkspaceSearchQueryResults { .. }
            | Response::WorkspaceReplacePreviewed { .. }
            | Response::WorkspaceReplaceApplied { .. }
            | Response::GitStatus { .. }
            | Response::GitDiff { .. }
            | Response::GitLog { .. }
            | Response::GitGraph { .. }
            | Response::GitWorktrees { .. }
            | Response::GitCommitDetails { .. }
            | Response::GitConflictContents { .. } => {
                serde_json::to_string(&response).map_err(|error| error.to_string())
            }
            Response::LspResolved { path } => Ok(path),
            Response::GitOp { summary } => Ok(summary),
            Response::Ok => Ok(String::new()),
            _ => Err("Unexpected background response".into()),
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lists and reads files in the connected workspace.
#[module]
pub struct WorkspaceHost;

#[module]
impl WorkspaceHost {
    /// Open the workspace selected by the launcher and list its root.
    pub async fn open(approve_upgrade: bool) -> Result<String, String> {
        blocking(move || open_workspace(approve_upgrade, false))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Open an explicitly selected local path or SSH target (`host:path`).
    pub async fn open_target(target: String, approve_upgrade: bool) -> Result<String, String> {
        blocking(move || {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err("Workspace target cannot be empty".into());
            }
            let target = Target::parse(trimmed).map_err(|error| format!("{error:#}"))?;
            open_workspace_target(target, approve_upgrade, false)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Return current daemon connection state.
    pub async fn connection_status() -> Result<String, String> {
        blocking(move || {
            let connected = connection()?.is_some();
            let host = LAST_TARGET
                .lock()
                .ok()
                .and_then(|slot| slot.as_ref().and_then(Target::host_label));
            let reason = DISCONNECT_REASON.lock().ok().and_then(|r| r.clone());
            serde_json::to_string(&ConnectionSnapshot {
                connected,
                host,
                reason,
            })
            .map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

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

    /// Query daemon status (PID, version, protocol, uptime, active sessions, config path).
    pub async fn daemon_status() -> Result<String, String> {
        blocking(move || {
            let target = active_target().ok();
            let host = target.as_ref().and_then(Target::host_label);
            {
                let mut conn = connection()?;
                if let Some(session) = conn.as_mut() {
                    match session.client.daemon_status() {
                        Ok(info) => {
                            return serde_json::to_string(&DaemonStatusPayload::from_info(
                                host, info,
                            ))
                            .map_err(|error| error.to_string());
                        }
                        Err(error) => {
                            let (transport, message) =
                                tag_request_error(describe_request_error(error));
                            if transport {
                                *conn = None;
                                drop(conn);
                                drop_all_connections(Some(
                                    message.trim_start_matches(DISCONNECT_PREFIX).to_owned(),
                                ));
                            } else {
                                return Err(message);
                            }
                        }
                    }
                }
            }
            let payload = match target {
                Some(Target::Ssh { host: ssh_host, .. }) => {
                    if remote::running(&ssh_host)
                        .map_err(|error| format!("Inspect outpostd on {ssh_host}: {error:#}"))?
                        .is_none()
                    {
                        DaemonStatusPayload::stopped(Some(ssh_host.clone()))
                    } else {
                        let mut client = Client::connect_daemon_ssh(&ssh_host)
                            .map_err(|error| format!("{error:#}"))?;
                        let info = client
                            .daemon_status()
                            .map_err(|error| format!("{error:#}"))?;
                        DaemonStatusPayload::from_info(Some(ssh_host), info)
                    }
                }
                Some(Target::Container { container, .. }) => {
                    let user = container_remote_user();
                    let mut client = Client::connect_daemon_container(&container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                    let info = client
                        .daemon_status()
                        .map_err(|error| format!("{error:#}"))?;
                    DaemonStatusPayload::from_info(Some(format!("container {container}")), info)
                }
                _ => match Client::try_connect_existing_local()
                    .map_err(|error| format!("{error:#}"))?
                {
                    Some(mut client) => {
                        let info = client
                            .daemon_status()
                            .map_err(|error| format!("{error:#}"))?;
                        DaemonStatusPayload::from_info(None, info)
                    }
                    None => DaemonStatusPayload::stopped(None),
                },
            };
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Stop the running daemon on the active host cleanly.
    pub async fn daemon_stop() -> Result<(), String> {
        blocking(move || {
            let target = active_target().ok();
            drop_all_connections(Some("Daemon stopped".into()));
            match target {
                Some(Target::Ssh { host, .. }) => {
                    let _ = stop_ssh_daemon(&host).map_err(|error| format!("{error:#}"))?;
                }
                Some(Target::Container { container, .. }) => {
                    let user = container_remote_user();
                    let _ = stop_container_daemon(&container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                }
                _ => {
                    let _ = stop_local_daemon().map_err(|error| format!("{error:#}"))?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Restart the daemon on the active host and reopen the workspace.
    pub async fn daemon_restart() -> Result<String, String> {
        blocking(move || {
            let target = active_target()?;
            drop_all_connections(Some("Restarting daemon".into()));
            match &target {
                Target::Ssh { host, .. } => {
                    let _ = restart_ssh_daemon(host).map_err(|error| format!("{error:#}"))?;
                }
                Target::Local(_) => {
                    let _ = restart_local_daemon().map_err(|error| format!("{error:#}"))?;
                }
                Target::Container { container, .. } => {
                    let user = container_remote_user();
                    let _ = restart_container_daemon(container, user.as_deref())
                        .map_err(|error| format!("{error:#}"))?;
                }
            }
            open_workspace(false, true)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List entries in a workspace-relative directory.
    pub async fn list(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::List { path }, |response| match response {
                Response::Listed { entries } => {
                    serde_json::to_string(&entries).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected directory response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Rename a workspace entry. `overwrite` replaces an existing file.
    pub async fn explorer_rename(from: String, to: String, overwrite: bool) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                Request::ExplorerRename {
                    from,
                    to,
                    overwrite,
                },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected rename response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Delete a workspace entry.
    pub async fn explorer_delete(path: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                Request::ExplorerDelete { path },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected delete response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read a workspace-relative UTF-8 file.
    pub async fn read(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::Read { path }, |response| match response {
                Response::File { text } => Ok(text),
                _ => Err("Unexpected file response".into()),
            })
        })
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

    /// Saved `theme` name from the client config. Missing values are empty.
    pub fn client_theme() -> String {
        read_client_theme_at(client_config_path().as_deref())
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

    /// Validate and write the local desktop client configuration.
    pub async fn client_config_update(json: String) -> Result<String, String> {
        blocking(move || {
            let payload = write_client_config_at(client_config_path().as_deref(), json)?;
            serde_json::to_string(&payload).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Read the daemon configuration JSON and file path.
    pub async fn daemon_config() -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update and reload the daemon configuration JSON without restarting the daemon.
    pub async fn daemon_config_update(json: String) -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Reload the daemon configuration from disk without restarting the daemon.
    pub async fn daemon_reload() -> Result<String, String> {
        blocking(move || daemon_config_request(Request::DaemonReload))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the open workspace's .outpost/settings.json file.
    pub async fn workspace_config() -> Result<String, String> {
        blocking(move || workspace_config_request(Request::WorkspaceConfig))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Update the open workspace's .outpost/settings.json file.
    pub async fn workspace_config_update(json: String) -> Result<String, String> {
        blocking(move || workspace_config_request(Request::WorkspaceConfigUpdate { json }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read the trust choice and detected environment for the open workspace.
    pub async fn workspace_trust() -> Result<String, String> {
        blocking(move || {
            with_client_request(Request::WorkspaceTrust, |response| match response {
                Response::WorkspaceTrust { .. } => {
                    serde_json::to_string(&response).map_err(|error| error.to_string())
                }
                _ => Err("Unexpected workspace trust response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Remember a trust choice for the open workspace root.
    pub async fn workspace_trust_set(choice: String) -> Result<String, String> {
        let choice = match choice.as_str() {
            "trusted" => outpost_protocol::TrustChoice::Trusted,
            "blocked" => outpost_protocol::TrustChoice::Blocked,
            "restricted" => outpost_protocol::TrustChoice::Restricted,
            _ => return Err("trust choice must be trusted, restricted, or blocked".into()),
        };
        blocking(move || {
            with_client_request(
                Request::WorkspaceTrustSet { choice },
                |response| match response {
                    Response::WorkspaceTrust { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected workspace trust response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// List user and workspace extensions for the open workspace.
    pub async fn list_extensions() -> Result<String, String> {
        blocking(move || extension_entries(Request::ListExtensions))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Enable or disable one extension in the open workspace.
    pub async fn set_extension_enabled(id: String, enabled: bool) -> Result<String, String> {
        blocking(move || extension_entries(Request::SetExtensionEnabled { id, enabled }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read extension manifests again.
    pub async fn reload_extensions() -> Result<String, String> {
        blocking(move || extension_entries(Request::ReloadExtensions))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Run one contributed command in the workspace root.
    pub async fn run_extension_command(
        extension: String,
        command: String,
    ) -> Result<String, String> {
        blocking(move || extension_run(Request::RunExtensionCommand { extension, command }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Run one sidebar contribution and return its stdout unchanged.
    pub async fn run_extension_sidebar(
        extension: String,
        sidebar: String,
    ) -> Result<String, String> {
        blocking(move || extension_run(Request::RunExtensionSidebar { extension, sidebar }))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Read one window from a workspace file. The window is at most 64 KiB.
    pub async fn file_page(path: String, offset: u64, limit: u32) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::FilePage {
                    path,
                    offset,
                    limit,
                },
                |response| match response {
                    Response::FilePage { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected file page response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Splice an edited page back into a large file.
    pub async fn file_page_save(
        path: String,
        offset: u64,
        end: u64,
        size: u64,
        mtime_secs: i64,
        mtime_nanos: u32,
        text: String,
    ) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::FilePageSave {
                    path,
                    offset,
                    end,
                    size,
                    mtime_secs,
                    mtime_nanos,
                    text,
                },
                |response| match response {
                    Response::FilePage { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected file page response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Apply a journaled page edit.
    pub async fn file_page_recover(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::FilePageRecover { path },
                |response| match response {
                    Response::FilePage { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected file page response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Drop a journaled page edit.
    pub async fn file_page_discard(path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::FilePageDiscard { path },
                |response| match response {
                    Response::Ok => Ok("{}".to_owned()),
                    _ => Err("Unexpected file page response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Open or recover a revisioned workspace buffer.
    pub async fn buffer_open(path: String) -> Result<String, String> {
        buffer_request(Request::BufferOpen { path }).await
    }

    /// List the workspace's recoverable draft paths.
    pub async fn buffer_drafts() -> Result<String, String> {
        buffer_request(Request::BufferDrafts).await
    }

    /// Replace the acknowledged revision with the editor's text.
    pub async fn buffer_edit(path: String, revision: u64, text: String) -> Result<String, String> {
        buffer_request(Request::BufferEdit {
            path,
            revision,
            text,
        })
        .await
    }

    /// Write the accepted revision to disk.
    pub async fn buffer_save(path: String, revision: u64) -> Result<String, String> {
        buffer_request(Request::BufferSave { path, revision }).await
    }

    /// Read the file again with `encoding` and replace the buffer text.
    pub async fn buffer_reload_as(
        path: String,
        revision: u64,
        encoding: String,
    ) -> Result<String, String> {
        buffer_request(Request::BufferReloadAs {
            path,
            revision,
            encoding,
        })
        .await
    }

    /// Change the encoding, BOM, or line ending used the next time the buffer is saved.
    pub async fn buffer_set_format(
        path: String,
        revision: u64,
        encoding: Option<String>,
        bom: Option<bool>,
        eol: Option<String>,
    ) -> Result<String, String> {
        buffer_request(Request::BufferSetFormat {
            path,
            revision,
            encoding,
            bom,
            eol,
        })
        .await
    }

    /// Inspect the disk or resolve a conflict at a known revision.
    pub async fn buffer_refresh(
        path: String,
        action: String,
        revision: Option<u64>,
    ) -> Result<String, String> {
        let action = match action.as_str() {
            "check" => BufferRefreshAction::Check,
            "reload" => BufferRefreshAction::Reload,
            "keep" => BufferRefreshAction::Keep,
            _ => return Err("Unknown buffer refresh action".into()),
        };
        buffer_request(Request::BufferRefresh {
            path,
            action,
            revision,
        })
        .await
    }

    /// Request a feature from the daemon's language servers for a buffer revision.
    pub async fn lsp_request(
        path: String,
        language: String,
        revision: u64,
        feature: String,
        line: Option<u32>,
        character: Option<u32>,
    ) -> Result<String, String> {
        let feature = match feature.as_str() {
            "diagnostics" => LspFeature::Diagnostics,
            "hover" => LspFeature::Hover,
            "completion" => LspFeature::Completion,
            "signature_help" => LspFeature::SignatureHelp,
            "definition" => LspFeature::Definition,
            "references" => LspFeature::References,
            "implementation" => LspFeature::Implementation,
            "document_symbols" => LspFeature::DocumentSymbols,
            "formatting" => LspFeature::Formatting,
            _ => return Err("Unknown language server feature".into()),
        };
        let position = line
            .zip(character)
            .map(|(line, character)| LspPosition { line, character });
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspRequest {
                path,
                language,
                revision,
                feature,
                position,
            },
        )
        .await
    }

    /// Read diagnostics reported across workspace files.
    pub async fn lsp_workspace_diagnostics() -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspWorkspaceDiagnostics).await
    }

    /// Resolve a language-server file URI to a file in the open workspace.
    pub async fn lsp_resolve(uri: String) -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspResolve { uri }).await
    }

    /// Resolve a JSON array of language-server file URIs against the open workspace.
    pub async fn lsp_resolve_many(uris_json: String) -> Result<String, String> {
        let uris: Vec<String> =
            serde_json::from_str(&uris_json).map_err(|error| error.to_string())?;
        background_request(&LANGUAGE_CLIENT, Request::LspResolveMany { uris }).await
    }

    /// Query matching workspace symbol providers across the open workspace.
    pub async fn lsp_workspace_symbols(
        query: String,
        language: Option<String>,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceSymbols { query, language },
        )
        .await
    }

    /// Ask matching language servers whether rename is allowed and get its range/placeholder.
    pub async fn lsp_prepare_rename(
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspPrepareRename {
                path,
                language,
                revision,
                position: LspPosition { line, character },
            },
        )
        .await
    }

    /// Ask matching language servers to compute a workspace edit renaming the symbol at `(line, character)`.
    pub async fn lsp_rename(
        path: String,
        language: String,
        revision: u64,
        line: u32,
        character: u32,
        new_name: String,
    ) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspRename {
                path,
                language,
                revision,
                position: LspPosition { line, character },
                new_name,
            },
        )
        .await
    }

    /// Ask matching language servers for code actions at a range and diagnostics JSON array.
    #[allow(clippy::too_many_arguments)]
    pub async fn lsp_code_actions(
        path: String,
        language: String,
        revision: u64,
        start_line: u32,
        start_character: u32,
        end_line: u32,
        end_character: u32,
        diagnostics_json: String,
    ) -> Result<String, String> {
        let diagnostics: Vec<serde_json::Value> =
            serde_json::from_str(&diagnostics_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspCodeActions {
                path,
                language,
                revision,
                start: LspPosition {
                    line: start_line,
                    character: start_character,
                },
                end: LspPosition {
                    line: end_line,
                    character: end_character,
                },
                diagnostics,
            },
        )
        .await
    }

    /// Resolve a deferred code action on `server`.
    pub async fn lsp_code_action_resolve(
        server: String,
        action_json: String,
    ) -> Result<String, String> {
        let action: serde_json::Value =
            serde_json::from_str(&action_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspCodeActionResolve { server, action },
        )
        .await
    }

    /// Execute a language server command on `server`, applying any server-sent workspace edits transactionally.
    pub async fn lsp_execute_command(
        server: String,
        command: String,
        arguments_json: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let arguments: Vec<serde_json::Value> =
            serde_json::from_str(&arguments_json).map_err(|error| error.to_string())?;
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspExecuteCommand {
                server,
                command,
                arguments,
                known_revisions,
            },
        )
        .await
    }

    /// Validate a WorkspaceEdit JSON against open buffer revisions and disk state and generate per-file diff previews.
    pub async fn lsp_workspace_edit_preview(
        title: Option<String>,
        edit_json: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let edit: serde_json::Value =
            serde_json::from_str(&edit_json).map_err(|error| error.to_string())?;
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceEditPreview {
                title,
                edit,
                known_revisions,
            },
        )
        .await
    }

    /// Apply a previously previewed workspace edit transactionally after re-checking open buffer revisions and disk state.
    pub async fn lsp_workspace_edit_apply(
        proposal_id: String,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceEditApply {
                proposal_id,
                known_revisions,
            },
        )
        .await
    }

    /// Discard a pending workspace edit proposal.
    pub async fn lsp_workspace_edit_cancel(proposal_id: String) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspWorkspaceEditCancel { proposal_id },
        )
        .await
    }

    /// Inspect status of configured language servers for the open workspace.
    pub async fn lsp_server_status() -> Result<String, String> {
        background_request(&LANGUAGE_CLIENT, Request::LspServerStatus).await
    }

    /// Fetch bounded logs captured from a configured language server.
    pub async fn lsp_server_logs(server: String, tail: Option<u32>) -> Result<String, String> {
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspServerLogs {
                server,
                tail: tail.map(|value| value as usize),
            },
        )
        .await
    }

    /// Start, stop, or restart an individual configured language server.
    pub async fn lsp_server_control(server: String, action: String) -> Result<String, String> {
        let action = match action.as_str() {
            "start" => LspServerAction::Start,
            "stop" => LspServerAction::Stop,
            "restart" => LspServerAction::Restart,
            _ => return Err("Unknown language server control action".into()),
        };
        background_request(
            &LANGUAGE_CLIENT,
            Request::LspServerControl { server, action },
        )
        .await
    }

    /// Find workspace paths by name or fuzzy path match.
    pub async fn quick_open(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::QuickOpen { query, limit }).await
    }

    /// Search bounded workspace file contents on the daemon host.
    pub async fn workspace_search(query: String, limit: u16) -> Result<String, String> {
        background_request(&SEARCH_CLIENT, Request::WorkspaceSearch { query, limit }).await
    }

    /// Search workspace file contents and open buffers with options, globs, and cancellation ID.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_search_query(
        search_id: Option<String>,
        query: String,
        limit: u16,
        case_sensitive: bool,
        whole_word: bool,
        regex: bool,
        include_json: String,
        exclude_json: String,
        respect_ignore: bool,
    ) -> Result<String, String> {
        let include: Vec<String> =
            serde_json::from_str(&include_json).map_err(|error| error.to_string())?;
        let exclude: Vec<String> =
            serde_json::from_str(&exclude_json).map_err(|error| error.to_string())?;
        background_request(
            &SEARCH_CLIENT,
            Request::WorkspaceSearchQuery {
                search_id,
                query,
                limit,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
            },
        )
        .await
    }

    /// Cancel an active daemon-side workspace search.
    pub async fn workspace_search_cancel(search_id: String) -> Result<(), String> {
        background_request(
            &SEARCH_CANCEL_CLIENT,
            Request::WorkspaceSearchCancel { search_id },
        )
        .await
        .map(|_| ())
    }

    /// Compute a revision-checked preview for replacing across workspace files and open buffers.
    #[allow(clippy::too_many_arguments)]
    pub async fn workspace_replace_preview(
        query: String,
        replacement: String,
        case_sensitive: bool,
        whole_word: bool,
        regex: bool,
        include_json: String,
        exclude_json: String,
        respect_ignore: bool,
        files_json: Option<String>,
        known_revisions_json: String,
    ) -> Result<String, String> {
        let include: Vec<String> =
            serde_json::from_str(&include_json).map_err(|error| error.to_string())?;
        let exclude: Vec<String> =
            serde_json::from_str(&exclude_json).map_err(|error| error.to_string())?;
        let files: Option<Vec<String>> = match files_json {
            Some(raw) => Some(serde_json::from_str(&raw).map_err(|error| error.to_string())?),
            None => None,
        };
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        background_request(
            &SEARCH_CLIENT,
            Request::WorkspaceReplacePreview {
                query,
                replacement,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
                files,
                known_revisions,
            },
        )
        .await
    }

    /// Apply a previously previewed workspace replace transactionally across files and open buffers.
    pub async fn workspace_replace_apply(
        proposal_id: String,
        known_revisions_json: String,
        files_json: Option<String>,
    ) -> Result<String, String> {
        let known_revisions: Vec<BufferRevision> =
            serde_json::from_str(&known_revisions_json).map_err(|error| error.to_string())?;
        let files: Option<Vec<String>> = match files_json {
            Some(raw) => Some(serde_json::from_str(&raw).map_err(|error| error.to_string())?),
            None => None,
        };
        background_request(
            &SEARCH_CLIENT,
            Request::WorkspaceReplaceApply {
                proposal_id,
                known_revisions,
                files,
            },
        )
        .await
    }

    /// Discard a pending workspace replace preview proposal.
    pub async fn workspace_replace_cancel(proposal_id: String) -> Result<(), String> {
        background_request(
            &SEARCH_CLIENT,
            Request::WorkspaceReplaceCancel { proposal_id },
        )
        .await
        .map(|_| ())
    }

    /// Inspect Git repository status in the open workspace.
    pub async fn git_status() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitStatus).await
    }

    /// Compare a workspace file against HEAD on the daemon host.
    pub async fn git_diff(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitDiff { path }).await
    }

    /// Stage unstaged or untracked changes for a workspace file.
    pub async fn git_stage(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitStage { path })
            .await
            .map(|_| ())
    }

    /// Unstage staged changes for a workspace file.
    pub async fn git_unstage(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitUnstage { path })
            .await
            .map(|_| ())
    }

    /// Restore a tracked file (including staged changes) to HEAD.
    pub async fn git_revert(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitRevert { path })
            .await
            .map(|_| ())
    }

    /// Delete an untracked file from the workspace.
    pub async fn git_remove_untracked(path: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitRemoveUntracked { path })
            .await
            .map(|_| ())
    }

    /// Commit staged changes in the repository root.
    pub async fn git_commit(message: String) -> Result<(), String> {
        background_request(&GIT_CLIENT, Request::GitCommit { message })
            .await
            .map(|_| ())
    }

    /// Fetch and integrate changes from the configured remote tracking branch.
    pub async fn git_pull() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitPull).await
    }

    /// Update remote refs with committed local objects.
    pub async fn git_push() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitPush).await
    }

    /// List commit history for the repository or a single file.
    pub async fn git_log(path: Option<String>, limit: Option<u32>) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        background_request(&GIT_CLIENT, Request::GitLog { path, limit }).await
    }

    /// List the commit graph across all refs, newest first.
    pub async fn git_graph(limit: Option<u32>, skip: Option<u32>) -> Result<String, String> {
        let limit = limit.map(|value| u16::try_from(value).unwrap_or(u16::MAX));
        background_request(&GIT_CLIENT, Request::GitGraph { limit, skip }).await
    }

    /// List Git worktrees for the open repository, including dirty and upstream counts.
    pub async fn git_worktree_list() -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitWorktreeList).await
    }

    /// Add a Git worktree. `path` is absolute, or relative to the parent of the repository.
    /// `create_branch` creates `branch` from optional `base`; otherwise `branch` must already exist.
    pub async fn git_worktree_add(
        path: String,
        branch: String,
        create_branch: bool,
        base: Option<String>,
    ) -> Result<String, String> {
        background_request(
            &GIT_CLIENT,
            Request::GitWorktreeAdd {
                path,
                branch,
                create_branch,
                base,
            },
        )
        .await
    }

    /// Remove a clean linked worktree and return the updated list. The branch is kept.
    pub async fn git_worktree_remove(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitWorktreeRemove { path }).await
    }

    /// Fetch commit metadata and changed files for a single revision.
    pub async fn git_commit_show(rev: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitCommitShow { rev }).await
    }

    /// Compare two Git refs (`Worktree`, `Index`, or `Commit`) for one file.
    pub async fn git_diff_between(
        path: String,
        base_json: Option<String>,
        target_json: Option<String>,
        context_path: Option<String>,
    ) -> Result<String, String> {
        let base: Option<GitDiffRef> = base_json
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| format!("Invalid Git base ref: {error}"))?;
        let target: Option<GitDiffRef> = target_json
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| format!("Invalid Git target ref: {error}"))?;
        background_request(
            &GIT_CLIENT,
            Request::GitDiffBetween {
                path,
                base,
                target,
                context_path,
            },
        )
        .await
    }

    /// Stage, unstage, or revert a single unified diff hunk for a workspace file.
    pub async fn git_apply_hunk(path: String, patch: String, action: String) -> Result<(), String> {
        let action = match action.as_str() {
            "stage" => GitHunkAction::Stage,
            "unstage" => GitHunkAction::Unstage,
            "revert" => GitHunkAction::Revert,
            _ => return Err(format!("Unsupported hunk action: {action}")),
        };
        background_request(
            &GIT_CLIENT,
            Request::GitApplyHunk {
                path,
                patch,
                action,
            },
        )
        .await
        .map(|_| ())
    }

    /// Load index merge-conflict stages (base, current, incoming) for a workspace file.
    pub async fn git_conflict_stages(path: String) -> Result<String, String> {
        background_request(&GIT_CLIENT, Request::GitConflictStages { path }).await
    }

    /// List daemon-owned PTYs in the current workspace.
    pub async fn pty_list() -> Result<String, String> {
        blocking(|| {
            with_client_request(Request::PtyList, |response| match response {
                Response::PtyList { sessions } => {
                    serde_json::to_string(&sessions).map_err(|e| e.to_string())
                }
                _ => Err("Unexpected PTY list response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Launch a shell or configured coding agent on the daemon host.
    pub async fn pty_spawn(agent: Option<String>, rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::PtySpawn {
                    agent,
                    size: TerminalSize { rows, cols },
                },
                |response| match response {
                    Response::PtySpawned { session } => {
                        serde_json::to_string(&session).map_err(|e| e.to_string())
                    }
                    _ => Err("Unexpected PTY spawn response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Exchange input and replay output from the client's cursor.
    pub async fn pty_exchange(
        id: String,
        offset: u64,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<String, String> {
        blocking(move || with_client_request(
            Request::PtyExchange {
                id, offset, data: input.into_bytes(),
                size: (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
            },
            |response| match response {
                Response::PtyUpdate { data, offset, dropped, eof, cwd } => {
                    // An incomplete UTF-8 sequence stays in daemon history for the next read.
                    let mut tail = Vec::new();
                    let text = terminal_text(&mut tail, data, eof);
                    let offset = offset - tail.len() as u64;
                    Ok(serde_json::json!({ "text": text, "offset": offset, "dropped": dropped, "eof": eof, "cwd": cwd }).to_string())
                }
                _ => Err("Unexpected PTY exchange response".into()),
            }
        )).await.map_err(|error| error.to_string())?
    }

    /// Resolve a path relative to a daemon-owned PTY.
    pub async fn pty_resolve(id: String, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::PtyResolve { id, path },
                |response| match response {
                    Response::TerminalResolved { path } => Ok(path),
                    _ => Err("Unexpected PTY path response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// End a daemon-owned PTY and release its transcript.
    pub async fn pty_close(id: String) -> Result<(), String> {
        blocking(move || {
            with_client_request(Request::PtyClose { id }, |response| match response {
                Response::Ok => Ok(()),
                _ => Err("Unexpected PTY close response".into()),
            })
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Create a PTY in the open workspace.
    pub async fn terminal_spawn(rows: u16, cols: u16) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::TerminalSpawn { rows, cols },
                |response| match response {
                    Response::TerminalSpawned { id, shell } => {
                        Ok(serde_json::json!({"id": id, "shell": shell}).to_string())
                    }
                    _ => Err("Unexpected terminal spawn response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Exchange keystrokes, dimensions, and pending terminal output in one request.
    pub async fn terminal_exchange(
        id: u32,
        input: String,
        rows: u16,
        cols: u16,
    ) -> Result<String, String> {
        blocking(move || {
            let mut dropped_reason: Option<String> = None;
            let result = {
                let mut conn = connection()?;
                let Some(session) = conn.as_mut() else {
                    if let Ok(reason) = DISCONNECT_REASON.lock()
                        && let Some(message) = reason.as_ref()
                    {
                        return Err(format!("{DISCONNECT_PREFIX}{message}"));
                    }
                    return Err("Open a workspace first".into());
                };
                match session.client.request(Request::TerminalExchange {
                    id,
                    data: input.into_bytes(),
                    size: (rows != 0 && cols != 0).then_some(TerminalSize { rows, cols }),
                }) {
                    Ok(Response::TerminalUpdate {
                        data,
                        dropped,
                        eof,
                        cwd,
                    }) => {
                        let pending = session.terminal_utf8.entry(id).or_default();
                        if dropped > 0 {
                            pending.clear();
                        }
                        let text = terminal_text(pending, data, eof);
                        Ok(
                            serde_json::json!({"text": text, "dropped": dropped, "eof": eof, "cwd": cwd})
                                .to_string(),
                        )
                    }
                    Ok(_) => Err("Unexpected terminal output response".into()),
                    Err(error) => {
                        let (transport, message) =
                            tag_request_error(describe_request_error(error));
                        if transport {
                            *conn = None;
                            dropped_reason = Some(
                                message.trim_start_matches(DISCONNECT_PREFIX).to_owned(),
                            );
                        }
                        Err(message)
                    }
                }
            };
            if let Some(reason) = dropped_reason {
                clear_background_clients();
                if let Ok(mut slot) = DISCONNECT_REASON.lock() {
                    *slot = Some(reason);
                }
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Close the PTY belonging to a removed tab.
    pub async fn terminal_close(id: u32) -> Result<(), String> {
        blocking(move || {
            let mut dropped_reason: Option<String> = None;
            let result = {
                let mut conn = connection()?;
                let Some(session) = conn.as_mut() else {
                    return Ok(());
                };
                session.terminal_utf8.remove(&id);
                match session.client.request(Request::TerminalClose { id }) {
                    Ok(Response::Ok) => Ok(()),
                    Ok(_) => Err("Unexpected terminal close response".into()),
                    Err(error) => {
                        let (transport, message) = tag_request_error(describe_request_error(error));
                        if transport {
                            *conn = None;
                            dropped_reason =
                                Some(message.trim_start_matches(DISCONNECT_PREFIX).to_owned());
                        }
                        Err(message)
                    }
                }
            };
            if let Some(reason) = dropped_reason {
                clear_background_clients();
                if let Ok(mut slot) = DISCONNECT_REASON.lock() {
                    *slot = Some(reason);
                }
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Poll client commands queued for this workspace after `after`.
    pub async fn client_command_poll(after: u64) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::ClientCommandPoll { after },
                |response| match response {
                    Response::ClientCommands { .. } => {
                        serde_json::to_string(&response).map_err(|error| error.to_string())
                    }
                    _ => Err("Unexpected client command response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Mark a client command done and store its optional result.
    pub async fn client_command_done(id: u64, result: Option<String>) -> Result<(), String> {
        blocking(move || {
            with_client_request(
                Request::ClientCommandDone { id, result },
                |response| match response {
                    Response::Ok => Ok(()),
                    _ => Err("Unexpected client command response".into()),
                },
            )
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

    /// Resolve a terminal path on the daemon, relative to the shell when applicable.
    pub async fn terminal_resolve(id: u32, path: String) -> Result<String, String> {
        blocking(move || {
            with_client_request(
                Request::TerminalResolve { id, path },
                |response| match response {
                    Response::TerminalResolved { path } => Ok(path),
                    _ => Err("Unexpected terminal path response".into()),
                },
            )
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

#[derive(Default)]
struct DevcontainerJob {
    lines: Vec<String>,
    done: bool,
    error: Option<String>,
    container_id: String,
    workspace_folder: String,
}

enum DevcontainerAction {
    Up,
    Rebuild,
    Down,
}

fn require_local_workspace_root(root: &str) -> Result<PathBuf, String> {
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

fn parse_devcontainer_action(action: &str) -> Result<DevcontainerAction, String> {
    match action {
        "up" => Ok(DevcontainerAction::Up),
        "rebuild" => Ok(DevcontainerAction::Rebuild),
        "down" => Ok(DevcontainerAction::Down),
        _ => Err("Dev container action must be up, rebuild, or down".into()),
    }
}

fn devcontainer_jobs() -> MutexGuard<'static, HashMap<String, DevcontainerJob>> {
    DEVCONTAINER_JOBS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

fn push_devcontainer_line(job_id: &str, line: &str) {
    let mut jobs = devcontainer_jobs();
    let Some(job) = jobs.get_mut(job_id) else {
        return;
    };
    if job.done {
        return;
    }
    job.lines.push(line.to_owned());
}

fn complete_devcontainer_job(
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

fn poll_devcontainer_job(job_id: &str, offset: u64) -> Result<String, String> {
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

fn spawn_devcontainer_job(root: PathBuf, action: DevcontainerAction) -> String {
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

fn run_devcontainer_job(job_id: &str, root: &Path, action: DevcontainerAction) {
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

fn open_workspace(approve_upgrade: bool, skip_remote_prepare: bool) -> Result<String, String> {
    open_workspace_target(active_target()?, approve_upgrade, skip_remote_prepare)
}

fn open_workspace_target(
    target: Target,
    approve_upgrade: bool,
    skip_remote_prepare: bool,
) -> Result<String, String> {
    let host = target.host_label();
    if !skip_remote_prepare && let Some(ssh_host) = target.ssh_host() {
        let mut pending = REMOTE_UPGRADE
            .lock()
            .map_err(|_| "Remote upgrade lock failed")?;
        let approved = pending
            .take()
            .filter(|(previous_host, _)| approve_upgrade && previous_host == ssh_host);
        match remote::prepare(ssh_host, approved.as_ref().map(|(_, daemon)| daemon))
            .map_err(|error| format!("Prepare outpostd on {ssh_host}: {error:#}"))?
        {
            Preparation::Ready => {}
            Preparation::ConfirmationRequired(daemon) => {
                let prompt = serde_json::json!({"upgrade": {
                    "host": ssh_host, "pid": daemon.pid, "version": daemon.version,
                }});
                *pending = Some((ssh_host.to_owned(), daemon));
                return Ok(prompt.to_string());
            }
        }
    }
    let mut connection = connection()?;
    let mut client = Client::connect(target.clone()).map_err(|error| format!("{error:#}"))?;
    let root = client.root().to_owned();
    let entries = client.list(".").map_err(|error| format!("{error:#}"))?;
    let workspace = Workspace {
        root: root.clone(),
        host,
        entries,
    };
    let snapshot = serde_json::to_string(&workspace).map_err(|error| error.to_string())?;
    *connection = Some(Session {
        client,
        target: target.clone(),
        terminal_utf8: HashMap::new(),
    });
    drop(connection);
    if let Ok(mut last) = LAST_TARGET.lock() {
        *last = Some(target.clone());
    }
    if let Ok(mut reason) = DISCONNECT_REASON.lock() {
        *reason = None;
    }
    clear_background_clients();
    save_last_target_at(client_state_path().as_deref(), &target, &root);
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::{
        DevcontainerJob, devcontainer_jobs, parse_devcontainer_action, poll_devcontainer_job,
        locale_from_vars, read_client_config_at, read_client_locale_at, read_client_state_at,
        read_client_theme_at, read_last_target_at,
        read_theme_files_at, require_local_workspace_root, save_last_target_at, terminal_text,
        validate_client_config, write_client_config_at, write_client_state_at,
    };
    use outpost::Target;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn preserves_utf8_and_controls_across_output_frames() {
        let mut pending = Vec::new();
        assert_eq!(
            terminal_text(&mut pending, vec![b'\x1b', b'[', 0xe2, 0x82], false),
            "\x1b["
        );
        assert_eq!(
            terminal_text(&mut pending, vec![0xac, 0xff, 0xc3], false),
            "€�"
        );
        assert_eq!(terminal_text(&mut pending, vec![], true), "�");
        assert!(pending.is_empty());
    }

    #[test]
    fn reads_validates_and_writes_client_config_atomically() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "outpost-native-test-{}-{unique}",
            std::process::id()
        ));
        let path = dir.join("outpost/client.json");

        let empty = read_client_config_at(Some(&path)).unwrap();
        assert_eq!(empty.json, "{}");
        assert_eq!(empty.path.as_deref(), Some(path.to_str().unwrap()));

        let valid = r#"{"editor":{"fontSize":15,"wordWrap":true},"explorer":{"hiddenPatterns":[".git","*.pyc"]},"keybindings":[{"key":"mod+k","action":"commands","context":"global"}]}"#;
        let written = write_client_config_at(Some(&path), valid.into()).unwrap();
        assert_eq!(written.json, valid);
        assert_eq!(read_client_config_at(Some(&path)).unwrap().json, valid);

        assert!(validate_client_config("[]").is_err());
        assert!(validate_client_config(r#"{"editor":{"fontSize":4}}"#).is_err());
        assert!(
            validate_client_config(r#"{"appearance":{"contentZoom":150,"uiZoom":80}}"#).is_ok()
        );
        assert!(validate_client_config(r#"{"appearance":{"contentZoom":70}}"#).is_err());
        assert!(
            validate_client_config(
                r#"{"keybindings":[{"key":"mod+s","action":"save","context":"bad"}]}"#
            )
            .is_err()
        );
        assert!(validate_client_config(r#"{"theme":"Dark"}"#).is_ok());
        assert!(validate_client_config(r#"{"theme":null}"#).is_ok());
        assert!(validate_client_config(r#"{"theme":1}"#).is_err());
        assert!(validate_client_config(r#"{"locale":"auto"}"#).is_ok());
        assert!(validate_client_config(r#"{"locale":"de-AT"}"#).is_ok());
        assert!(validate_client_config(r#"{"locale":null}"#).is_ok());
        assert!(validate_client_config(r#"{"locale":1}"#).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_saved_theme_name_and_theme_files() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "outpost-native-theme-test-{}-{unique}",
            std::process::id()
        ));
        let path = dir.join("client.json");
        assert_eq!(read_client_theme_at(Some(&path)), "");
        assert!(read_theme_files_at(Some(&path)).unwrap().is_empty());

        let written = write_client_config_at(
            Some(&path),
            r#"{"theme":"Ocean","editor":{"fontSize":14}}"#.into(),
        )
        .unwrap();
        assert!(written.json.contains("Ocean"));
        assert_eq!(read_client_theme_at(Some(&path)), "Ocean");
        write_client_config_at(Some(&path), r#"{"editor":{"fontSize":14}}"#.into()).unwrap();
        assert_eq!(read_client_theme_at(Some(&path)), "");

        let themes = dir.join("themes");
        fs::create_dir_all(&themes).unwrap();
        fs::write(themes.join("ocean.json"), "{\"outpost\":1}\n").unwrap();
        fs::write(themes.join("notes.txt"), "skip").unwrap();
        fs::write(themes.join("bad.json"), "{").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink("ocean.json", themes.join("link.json")).unwrap();
        }
        let files = read_theme_files_at(Some(&path)).unwrap();
        let names: Vec<&str> = files.iter().map(|file| file.file.as_str()).collect();
        assert_eq!(names, ["bad.json", "ocean.json"]);
        assert_eq!(files[1].text, "{\"outpost\":1}\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_saved_locale_and_prefers_lc_all() {
        assert_eq!(
            locale_from_vars(Some("de_AT.UTF-8"), Some("en_US"), Some("C")),
            "de_AT.UTF-8"
        );
        assert_eq!(locale_from_vars(Some("  "), Some(""), Some("fa_IR")), "fa_IR");
        assert_eq!(locale_from_vars(None, None, None), "en");

        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "outpost-native-locale-test-{}-{unique}",
            std::process::id()
        ));
        let path = dir.join("client.json");
        assert_eq!(read_client_locale_at(Some(&path)), "auto");
        write_client_config_at(Some(&path), r#"{"theme":"Dark"}"#.into()).unwrap();
        assert_eq!(read_client_locale_at(Some(&path)), "auto");
        write_client_config_at(Some(&path), r#"{"locale":" fa ","theme":"Dark"}"#.into()).unwrap();
        assert_eq!(read_client_locale_at(Some(&path)), "fa");
        write_client_config_at(Some(&path), r#"{"locale":"  "}"#.into()).unwrap();
        assert_eq!(read_client_locale_at(Some(&path)), "auto");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_and_restores_client_state_and_last_target() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "outpost-native-state-test-{}-{unique}",
            std::process::id()
        ));
        let path = dir.join("outpost/state.json");

        assert_eq!(read_client_state_at(Some(&path)).unwrap(), "{}");
        assert_eq!(read_last_target_at(Some(&path)), None);

        save_last_target_at(
            Some(&path),
            &Target::Local(PathBuf::from(".")),
            "/home/dev/project",
        );
        assert_eq!(
            read_last_target_at(Some(&path)),
            Some(Target::Local(PathBuf::from("/home/dev/project")))
        );

        // Updating workspace layout preserves lastTarget when omitted.
        let updated = write_client_state_at(
            Some(&path),
            r#"{"workspaces":{"local:/home/dev/project":{"tabs":["README.md"],"activeFile":"README.md","folder":"src"}}}"#.into(),
        )
        .unwrap();
        assert!(updated.contains("lastTarget"));
        assert_eq!(
            read_last_target_at(Some(&path)),
            Some(Target::Local(PathBuf::from("/home/dev/project")))
        );

        save_last_target_at(
            Some(&path),
            &Target::Ssh {
                host: "dev@lab".into(),
                path: "~/repo".into(),
            },
            "/home/dev/repo",
        );
        assert_eq!(
            read_last_target_at(Some(&path)),
            Some(Target::Ssh {
                host: "dev@lab".into(),
                path: "~/repo".into(),
            })
        );

        let _ = fs::remove_dir_all(&dir);
    }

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
