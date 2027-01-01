//! Files the desktop app keeps on the client: window state, the last
//! workspace, client configuration, theme files and the display locale.

use outpost::Target;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use std::io::{Read, Write};
use std::{env, fs};

pub(crate) const CONFIG_LIMIT: usize = 1024 * 1024;
pub(crate) static NEXT_CLIENT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
pub(crate) struct ConfigPayload {
    pub(crate) path: Option<String>,
    pub(crate) json: String,
}

/// Client configuration fields this host reads. Other keys are ignored.
#[derive(Debug, Deserialize)]
pub(crate) struct ClientConfig {
    #[serde(default)]
    pub(crate) theme: Option<String>,
    /// Missing, null, or blank means `auto` (the process locale).
    #[serde(default)]
    pub(crate) locale: Option<String>,
    /// Anything goes here: a wrong value must not take the theme with it.
    #[serde(default)]
    pub(crate) appearance: serde_json::Value,
}

#[derive(Serialize)]
pub(crate) struct ThemeFileText {
    pub(crate) file: String,
    pub(crate) text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum PersistedTarget {
    Local { path: String },
    Ssh { host: String, path: String },
    Container { container: String, path: String },
}

impl PersistedTarget {
    pub(crate) fn from_target(target: &Target, canonical_root: &str) -> Self {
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

    pub(crate) fn into_target(self) -> Result<Target, String> {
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

pub(crate) fn client_state_path() -> Option<PathBuf> {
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

/// Makes a folder of outpost's own that others can't open. The daemon shares it
/// and refuses to keep drafts in an open one.
pub(crate) fn private_folder(folder: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder).map_err(|error| format!("Create {}: {error}", folder.display()))
}

pub(crate) fn read_json_file_at(path: Option<&Path>, label: &str) -> Result<String, String> {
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

pub(crate) fn write_json_file_at(
    path: Option<&Path>,
    json: &str,
    label: &str,
) -> Result<(), String> {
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
    private_folder(parent)?;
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

pub(crate) fn read_client_state_at(path: Option<&Path>) -> Result<String, String> {
    let text = read_json_file_at(path, "Client state")?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("Invalid client state JSON: {error}"))?;
    if !value.is_object() {
        return Err("Client state must be a JSON object".into());
    }
    Ok(text)
}

pub(crate) fn write_client_state_at(path: Option<&Path>, json: String) -> Result<String, String> {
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

pub(crate) fn read_last_target_at(path: Option<&Path>) -> Option<Target> {
    let text = read_client_state_at(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let last = value.get("lastTarget")?.clone();
    let parsed: PersistedTarget = serde_json::from_value(last).ok()?;
    parsed.into_target().ok()
}

pub(crate) fn save_last_target_at(path: Option<&Path>, target: &Target, canonical_root: &str) {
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

pub(crate) fn client_config_path() -> Option<PathBuf> {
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

pub(crate) fn validate_client_config(json: &str) -> Result<(), String> {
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

pub(crate) fn read_client_config_at(path: Option<&Path>) -> Result<ConfigPayload, String> {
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

pub(crate) fn write_client_config_at(
    path: Option<&Path>,
    json: String,
) -> Result<ConfigPayload, String> {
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
    private_folder(parent)?;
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
pub(crate) fn locale_from_vars(
    lc_all: Option<&str>,
    lc_messages: Option<&str>,
    lang: Option<&str>,
) -> String {
    for value in [lc_all, lc_messages, lang].into_iter().flatten() {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    "en".to_owned()
}

pub(crate) fn read_process_locale() -> String {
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

pub(crate) fn read_client_locale_at(path: Option<&Path>) -> String {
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

pub(crate) fn read_client_theme_at(path: Option<&Path>) -> String {
    let Ok(payload) = read_client_config_at(path) else {
        return String::new();
    };
    serde_json::from_str::<ClientConfig>(&payload.json)
        .ok()
        .and_then(|config| config.theme)
        .unwrap_or_default()
}

/// `appearance.uiZoom` in percent, or 100 for none and for what is no number.
pub(crate) fn read_client_ui_zoom_at(path: Option<&Path>) -> f64 {
    read_client_config_at(path)
        .ok()
        .and_then(|payload| serde_json::from_str::<ClientConfig>(&payload.json).ok())
        .and_then(|config| config.appearance.get("uiZoom")?.as_f64())
        .unwrap_or(100.0)
}

pub(crate) fn read_theme_file(path: &Path) -> Option<String> {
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

pub(crate) fn read_theme_files_at(
    config_path: Option<&Path>,
) -> Result<Vec<ThemeFileText>, String> {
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

/// Writes `themes/<file>` next to the client configuration.
pub(crate) fn write_theme_file_at(
    config_path: Option<&Path>,
    file: &str,
    text: &str,
) -> Result<(), String> {
    let plain = file.len() <= 255
        && file.ends_with(".json")
        && !file.starts_with('.')
        && file.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte));
    if !plain || text.len() > CONFIG_LIMIT {
        return Err(format!("{file} can't be saved as a theme"));
    }
    let dir = config_path
        .and_then(Path::parent)
        .ok_or("Client configuration path is unavailable")?
        .join("themes");
    fs::create_dir_all(&dir).map_err(|error| format!("Create {}: {error}", dir.display()))?;
    let path = dir.join(file);
    let temp = dir.join(format!("{file}.{}.tmp", std::process::id()));
    fs::write(&temp, text)
        .and_then(|()| fs::rename(&temp, &path))
        .map_err(|error| format!("Write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::{
        locale_from_vars, read_client_config_at, read_client_locale_at, read_client_state_at,
        read_client_theme_at, read_client_ui_zoom_at, read_last_target_at, read_theme_files_at, save_last_target_at,
        validate_client_config, write_client_config_at, write_client_state_at,
    };
    use outpost::Target;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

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

        assert_eq!(read_client_ui_zoom_at(Some(&path)), 100.0);
        let zoomed = r#"{"theme":"Ocean","appearance":{"uiZoom":130}}"#;
        write_client_config_at(Some(&path), zoomed.into()).unwrap();
        assert_eq!(read_client_ui_zoom_at(Some(&path)), 130.0);
        let wrong = r#"{"theme":"Ocean","appearance":"large"}"#;
        write_client_config_at(Some(&path), wrong.into()).unwrap();
        assert_eq!(read_client_ui_zoom_at(Some(&path)), 100.0);
        assert_eq!(read_client_theme_at(Some(&path)), "Ocean");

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
        assert!(super::write_theme_file_at(Some(&path), "../up.json", "{}").is_err());
        super::write_theme_file_at(Some(&path), "me.pack.night.json", "{}").unwrap();
        assert!(read_theme_files_at(Some(&path)).unwrap().iter().any(|theme| theme.file == "me.pack.night.json"));
        fs::remove_file(path.parent().unwrap().join("themes/me.pack.night.json")).unwrap();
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
        assert_eq!(
            locale_from_vars(Some("  "), Some(""), Some("fa_IR")),
            "fa_IR"
        );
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
}
