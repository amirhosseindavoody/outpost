//! Declarative process extensions from the workspace and the user config directory.

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    ExtensionBlock, ExtensionCommand, ExtensionContributes, ExtensionEntry, ExtensionHighlighter,
    ExtensionLanguage, ExtensionSidebar, ExtensionSource,
};
use regex::Regex;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const MANIFEST_LIMIT: u64 = 1024 * 1024;
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
pub const OUTPUT_LIMIT: usize = 1024 * 1024;

static EXTENSION_IO: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

struct Resolved {
    workspace: PathBuf,
    user_dir: PathBuf,
    state_path: PathBuf,
    settings_dir: PathBuf,
}

#[derive(Debug, Deserialize)]
struct Manifest {
    outpost: u32,
    id: String,
    name: String,
    version: String,
    description: String,
    #[serde(default)]
    contributes: ExtensionContributes,
    #[serde(default)]
    requires: Vec<String>,
}

pub fn list(workspace: &Path) -> Result<Vec<ExtensionEntry>> {
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    list_locked(&resolve(workspace)?, trusted)
}

pub fn set_enabled(workspace: &Path, id: &str, enabled: bool) -> Result<Vec<ExtensionEntry>> {
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    let roots = resolve(workspace)?;
    let entries = list_locked(&roots, trusted)?;
    ensure!(
        entries.iter().any(|entry| entry.id == id),
        "unknown extension {id}"
    );
    write_enabled(&roots.state_path, &roots.workspace, id, enabled)?;
    list_locked(&roots, trusted)
}

pub fn run_command(workspace: &Path, extension: &str, command: &str) -> Result<RunOutput> {
    let (argv, env) = {
        let trusted = crate::trust::is_trusted(workspace);
        let _guard = lock();
        let roots = resolve(workspace)?;
        let entries = list_locked(&roots, trusted)?;
        let entry = runnable(&entries, extension, trusted)?;
        let run = &entry
            .contributes
            .commands
            .iter()
            .find(|item| item.id == command)
            .with_context(|| format!("unknown command {command}"))?
            .run;
        prepare(&roots, entry, run)
    };
    run_argv_with_input(workspace, &argv, None, &env, COMMAND_TIMEOUT, OUTPUT_LIMIT)
}

pub fn run_sidebar(workspace: &Path, extension: &str, sidebar: &str) -> Result<RunOutput> {
    let (argv, env) = {
        let trusted = crate::trust::is_trusted(workspace);
        let _guard = lock();
        let roots = resolve(workspace)?;
        let entries = list_locked(&roots, trusted)?;
        let entry = runnable(&entries, extension, trusted)?;
        let run = &entry
            .contributes
            .sidebar
            .iter()
            .find(|item| item.id == sidebar)
            .with_context(|| format!("unknown sidebar {sidebar}"))?
            .run;
        prepare(&roots, entry, run)
    };
    run_argv_with_input(workspace, &argv, None, &env, COMMAND_TIMEOUT, OUTPUT_LIMIT)
}

/// The folder an extension lives in.
fn extension_dir(roots: &Resolved, entry: &ExtensionEntry) -> PathBuf {
    match entry.source {
        ExtensionSource::User => roots.user_dir.join(&entry.id),
        ExtensionSource::Workspace => roots.workspace.join(".outpost/extensions").join(&entry.id),
    }
}

/// An extension program's argv with `${extension}` replaced by its folder,
/// and its environment: `OUTPOST_EXTENSION_DIR` and a variable per setting.
fn prepare(
    roots: &Resolved,
    entry: &ExtensionEntry,
    run: &[String],
) -> (Vec<String>, Vec<(String, String)>) {
    let dir = extension_dir(roots, entry);
    let dir_text = dir.to_string_lossy().into_owned();
    let argv = run
        .iter()
        .map(|arg| arg.replace("${extension}", &dir_text))
        .collect();
    let mut env = vec![("OUTPOST_EXTENSION_DIR".to_owned(), dir_text)];
    let stored = read_settings(&roots.settings_dir, &entry.id);
    for setting in &entry.contributes.settings {
        let value = stored
            .get(&setting.key)
            .or(setting.default.as_ref())
            .cloned();
        let text = match value {
            Some(serde_json::Value::String(text)) => text,
            Some(serde_json::Value::Bool(on)) => if on { "1" } else { "0" }.to_owned(),
            _ => continue,
        };
        env.push((
            format!("OUTPOST_SETTING_{}", setting.key.to_ascii_uppercase()),
            text,
        ));
    }
    (argv, env)
}

fn settings_path(settings_dir: &Path, id: &str) -> PathBuf {
    settings_dir.join(format!("{id}.json"))
}

fn read_settings(settings_dir: &Path, id: &str) -> BTreeMap<String, serde_json::Value> {
    fs::read_to_string(settings_path(settings_dir, id))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// The extension's settings for a client: every value but a secret's,
/// defaults filled in, and which secrets have a value.
pub fn settings(
    workspace: &Path,
    id: &str,
) -> Result<(BTreeMap<String, serde_json::Value>, Vec<String>)> {
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    let roots = resolve(workspace)?;
    let entries = list_locked(&roots, trusted)?;
    let entry = entries
        .iter()
        .find(|entry| entry.id == id && entry.error.is_none())
        .with_context(|| format!("unknown extension {id}"))?;
    Ok(settings_view(&roots, entry))
}

fn settings_view(
    roots: &Resolved,
    entry: &ExtensionEntry,
) -> (BTreeMap<String, serde_json::Value>, Vec<String>) {
    let stored = read_settings(&roots.settings_dir, &entry.id);
    let mut values = BTreeMap::new();
    let mut secrets = Vec::new();
    for setting in &entry.contributes.settings {
        let value = stored.get(&setting.key).cloned();
        if setting.kind == "secret" {
            if matches!(value, Some(serde_json::Value::String(ref text)) if !text.is_empty()) {
                secrets.push(setting.key.clone());
            }
            continue;
        }
        if let Some(value) = value.or_else(|| setting.default.clone()) {
            values.insert(setting.key.clone(), value);
        }
    }
    (values, secrets)
}

/// Changes an extension's settings. Each value must fit its setting's type;
/// null clears it. The file is readable by the daemon's user only.
pub fn set_settings(
    workspace: &Path,
    id: &str,
    values: BTreeMap<String, serde_json::Value>,
) -> Result<(BTreeMap<String, serde_json::Value>, Vec<String>)> {
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    let roots = resolve(workspace)?;
    let entries = list_locked(&roots, trusted)?;
    let entry = entries
        .iter()
        .find(|entry| entry.id == id && entry.error.is_none())
        .with_context(|| format!("unknown extension {id}"))?;
    let mut stored = read_settings(&roots.settings_dir, id);
    for (key, value) in values {
        let setting = entry
            .contributes
            .settings
            .iter()
            .find(|setting| setting.key == key)
            .with_context(|| format!("{id} has no setting {key}"))?;
        match (&value, setting.kind.as_str()) {
            (serde_json::Value::Null, _) => {
                stored.remove(&key);
                continue;
            }
            (serde_json::Value::Bool(_), "switch") => {}
            (serde_json::Value::String(text), "text" | "secret") => {
                ensure!(
                    text.len() <= 64 * 1024,
                    "setting {key} is longer than 64 KiB"
                );
                ensure!(!text.contains('\0'), "setting {key} must not contain NUL");
            }
            _ => bail!("setting {key} takes a {}", setting.kind),
        }
        stored.insert(key, value);
    }
    write_private(
        &settings_path(&roots.settings_dir, id),
        &serde_json::to_vec_pretty(&stored)?,
    )?;
    Ok(settings_view(&roots, entry))
}

/// Writes a file that only the daemon's user can read, through a temporary file.
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let dir = path.parent().context("settings file has no folder")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let temporary = path.with_extension(format!("tmp{}", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, path)?;
    Ok(())
}

#[derive(serde::Serialize, Deserialize)]
struct InstallRecord {
    url: String,
    #[serde(default)]
    git_ref: Option<String>,
    #[serde(default)]
    commit: String,
    #[serde(default)]
    installed_ms: u64,
}

const INSTALL_RECORD: &str = ".outpost-install.json";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(120);

fn read_install_record(dir: &Path) -> Option<InstallRecord> {
    serde_json::from_str(&fs::read_to_string(dir.join(INSTALL_RECORD)).ok()?).ok()
}

/// A URL `git clone` may take here: https, ssh, or scp-style `user@host:path`.
fn valid_git_url(url: &str) -> bool {
    if url.is_empty() || url.len() > 2048 || url.starts_with('-') {
        return false;
    }
    if url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return false;
    }
    if let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("ssh://"))
    {
        return !rest.is_empty() && !rest.starts_with('/');
    }
    match url.split_once(':') {
        Some((host, path)) => {
            !host.is_empty()
                && !host.contains('/')
                && host.contains('@')
                && !path.is_empty()
                && !path.starts_with("//")
        }
        None => false,
    }
}

fn valid_git_ref(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('-')
        && !name.contains("..")
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/'))
}

/// Clones an extension into the user extensions folder and turns it on for
/// this workspace. It runs in every workspace of this daemon, like any user
/// extension, so clients ask before they call this.
pub fn install(
    workspace: &Path,
    url: &str,
    git_ref: Option<&str>,
    update: bool,
) -> Result<Vec<ExtensionEntry>> {
    ensure!(
        valid_git_url(url),
        "use an https, ssh or user@host:path Git URL"
    );
    if let Some(name) = git_ref {
        ensure!(valid_git_ref(name), "{name} is not a branch or tag name");
    }
    let roots = resolve(workspace)?;
    fs::create_dir_all(&roots.user_dir)?;
    let staging = roots.user_dir.join(format!(
        ".install-{}-{}",
        std::process::id(),
        crate::agent::now_ms()
    ));
    let result = install_into(&roots, &staging, url, git_ref, update);
    let _ = fs::remove_dir_all(&staging);
    let id = result?;
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    write_enabled(&roots.state_path, &roots.workspace, &id, true)?;
    list_locked(&roots, trusted)
}

fn install_into(
    roots: &Resolved,
    staging: &Path,
    url: &str,
    git_ref: Option<&str>,
    update: bool,
) -> Result<String> {
    let mut argv: Vec<String> = [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        if cfg!(test) {
            "protocol.file.allow=always"
        } else {
            "protocol.file.allow=never"
        },
        "-c",
        "protocol.ext.allow=never",
        "clone",
        "--quiet",
        "--depth",
        "1",
        "--no-recurse-submodules",
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(name) = git_ref {
        argv.extend(["--branch".to_owned(), name.to_owned()]);
    }
    argv.extend([
        "--".to_owned(),
        url.to_owned(),
        staging.to_string_lossy().into_owned(),
    ]);
    let env = [("GIT_TERMINAL_PROMPT".to_owned(), "0".to_owned())];
    let cloned = run_argv_with_input(
        &roots.user_dir,
        &argv,
        None,
        &env,
        INSTALL_TIMEOUT,
        OUTPUT_LIMIT,
    )?;
    ensure!(
        cloned.exit_code == 0,
        "git clone failed: {}",
        cloned.stderr.trim()
    );
    let commit = run_argv_with_input(
        staging,
        &["git".to_owned(), "rev-parse".to_owned(), "HEAD".to_owned()],
        None,
        &[],
        COMMAND_TIMEOUT,
        OUTPUT_LIMIT,
    )
    .map(|output| output.stdout.trim().to_owned())
    .unwrap_or_default();
    let manifest = read_manifest(&staging.join("extension.json"))
        .map_err(|message| anyhow::anyhow!("{url} has no outpost extension: {message}"))?;
    ensure!(
        valid_id(&manifest.id),
        "extension id {} is not valid",
        manifest.id
    );
    let checked = validate_manifest(
        manifest_clone(&manifest),
        &manifest.id,
        ExtensionSource::User,
        true,
    );
    if let Some(error) = checked.error {
        bail!("{} is not a valid extension: {error}", manifest.id);
    }
    let _ = fs::remove_dir_all(staging.join(".git"));
    let record = InstallRecord {
        url: url.to_owned(),
        git_ref: git_ref.map(str::to_owned),
        commit,
        installed_ms: crate::agent::now_ms(),
    };
    fs::write(
        staging.join(INSTALL_RECORD),
        serde_json::to_vec_pretty(&record)?,
    )?;
    let _guard = lock();
    let target = roots.user_dir.join(&manifest.id);
    if fs::symlink_metadata(&target).is_ok() {
        ensure!(
            update && read_install_record(&target).is_some(),
            "an extension named {} is already installed{}",
            manifest.id,
            if update {
                " and was not installed from a URL"
            } else {
                "; update it instead"
            }
        );
        let old = roots
            .user_dir
            .join(format!(".old-{}-{}", manifest.id, std::process::id()));
        fs::rename(&target, &old)?;
        if let Err(error) = fs::rename(staging, &target) {
            let _ = fs::rename(&old, &target);
            return Err(error.into());
        }
        let _ = fs::remove_dir_all(&old);
    } else {
        fs::rename(staging, &target)?;
    }
    Ok(manifest.id)
}

fn manifest_clone(manifest: &Manifest) -> Manifest {
    Manifest {
        outpost: manifest.outpost,
        id: manifest.id.clone(),
        name: manifest.name.clone(),
        version: manifest.version.clone(),
        description: manifest.description.clone(),
        contributes: manifest.contributes.clone(),
        requires: manifest.requires.clone(),
    }
}

/// Removes a user extension that was installed from a URL, and its settings.
pub fn uninstall(workspace: &Path, id: &str) -> Result<Vec<ExtensionEntry>> {
    ensure!(valid_id(id), "invalid extension id");
    let trusted = crate::trust::is_trusted(workspace);
    let _guard = lock();
    let roots = resolve(workspace)?;
    let dir = roots.user_dir.join(id);
    let meta = fs::symlink_metadata(&dir).with_context(|| format!("{id} is not installed"))?;
    ensure!(
        meta.is_dir() && !meta.file_type().is_symlink(),
        "{id} is not an installed extension"
    );
    ensure!(
        read_install_record(&dir).is_some(),
        "{id} was not installed from a URL; remove its folder by hand"
    );
    fs::remove_dir_all(&dir)?;
    let _ = fs::remove_file(settings_path(&roots.settings_dir, id));
    list_locked(&roots, trusted)
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    EXTENSION_IO
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

fn resolve(workspace: &Path) -> Result<Resolved> {
    let dir = crate::shell::config_dir().context("extension config directory is unavailable")?;
    Ok(Resolved {
        workspace: workspace.to_path_buf(),
        user_dir: dir.join("extensions"),
        state_path: dir.join("extension-state.json"),
        settings_dir: dir.join("extension-settings"),
    })
}

fn list_locked(roots: &Resolved, trusted: bool) -> Result<Vec<ExtensionEntry>> {
    let key = workspace_key(&roots.workspace)?;
    let enabled = read_state(&roots.state_path)
        .get(&key)
        .cloned()
        .unwrap_or_default();
    let mut entries = scan(&roots.user_dir, ExtensionSource::User, true, &enabled);
    entries.extend(scan(
        &roots.workspace.join(".outpost/extensions"),
        ExtensionSource::Workspace,
        trusted,
        &enabled,
    ));
    entries.sort_by(|left, right| {
        left.id
            .cmp(&right.id)
            .then_with(|| source_rank(left.source).cmp(&source_rank(right.source)))
    });
    Ok(entries)
}

fn source_rank(source: ExtensionSource) -> u8 {
    match source {
        ExtensionSource::Workspace => 0,
        ExtensionSource::User => 1,
    }
}

fn workspace_key(workspace: &Path) -> Result<String> {
    workspace
        .to_str()
        .context("workspace path must be UTF-8")
        .map(str::to_owned)
}

fn read_state(path: &Path) -> BTreeMap<String, BTreeMap<String, bool>> {
    let Ok(text) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_enabled(path: &Path, workspace: &Path, id: &str, enabled: bool) -> Result<()> {
    let key = workspace_key(workspace)?;
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    let mut map = read_state(path);
    map.entry(key).or_default().insert(id.to_owned(), enabled);
    let text = serde_json::to_string(&map)?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, text)?;
    fs::rename(&temporary, path)?;
    Ok(())
}

fn scan(
    dir: &Path,
    source: ExtensionSource,
    load: bool,
    enabled: &BTreeMap<String, bool>,
) -> Vec<ExtensionEntry> {
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            return vec![error_entry(
                "extensions",
                source,
                false,
                format!("read extensions: {error}"),
            )];
        }
    };
    if meta.file_type().is_symlink() {
        return vec![error_entry(
            "extensions",
            source,
            false,
            "extensions directory must not be a symlink".into(),
        )];
    }
    if !meta.is_dir() {
        return vec![error_entry(
            "extensions",
            source,
            false,
            "extensions path must be a directory".into(),
        )];
    }
    let read = match fs::read_dir(dir) {
        Ok(read) => read,
        Err(error) => {
            return vec![error_entry(
                "extensions",
                source,
                false,
                format!("read extensions: {error}"),
            )];
        }
    };
    let mut entries = Vec::new();
    for item in read {
        let Ok(item) = item else {
            continue;
        };
        let Some(id) = item.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let on = enabled.get(&id).copied().unwrap_or(true);
        let file_type = match item.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                entries.push(error_entry(
                    &id,
                    source,
                    on,
                    format!("inspect extension: {error}"),
                ));
                continue;
            }
        };
        if file_type.is_symlink() {
            entries.push(error_entry(
                &id,
                source,
                on,
                "extension directory must not be a symlink".into(),
            ));
            continue;
        }
        if !file_type.is_dir() {
            continue;
        }
        if !load {
            entries.push(error_entry(
                &id,
                source,
                on,
                "workspace is not trusted".into(),
            ));
            continue;
        }
        entries.push(load_extension(&dir.join(&id), &id, source, on));
    }
    entries
}

fn error_entry(
    id: &str,
    source: ExtensionSource,
    enabled: bool,
    message: String,
) -> ExtensionEntry {
    ExtensionEntry {
        id: id.to_owned(),
        name: String::new(),
        version: String::new(),
        description: String::new(),
        source,
        enabled,
        trusted_required: source == ExtensionSource::Workspace,
        error: Some(message),
        contributes: ExtensionContributes::default(),
        installed_from: None,
        requires: Vec::new(),
        missing: Vec::new(),
    }
}

fn load_extension(dir: &Path, id: &str, source: ExtensionSource, enabled: bool) -> ExtensionEntry {
    if !valid_id(id) {
        return error_entry(id, source, enabled, "invalid extension id".into());
    }
    let mut entry = match read_manifest(&dir.join("extension.json")) {
        Ok(manifest) => validate_manifest(manifest, id, source, enabled),
        Err(message) => error_entry(id, source, enabled, message),
    };
    if source == ExtensionSource::User {
        entry.installed_from = read_install_record(dir).map(|record| record.url);
    }
    // `${extension}` in a program's argv is the extension's folder, also for
    // the commands and blocks a client runs in a terminal.
    let folder = dir.to_string_lossy().into_owned();
    let expand = |run: &mut Vec<String>| {
        for arg in run.iter_mut() {
            if arg.contains("${extension}") {
                *arg = arg.replace("${extension}", &folder);
            }
        }
    };
    entry
        .contributes
        .commands
        .iter_mut()
        .for_each(|item| expand(&mut item.run));
    entry
        .contributes
        .sidebar
        .iter_mut()
        .for_each(|item| expand(&mut item.run));
    entry
        .contributes
        .blocks
        .iter_mut()
        .for_each(|item| expand(&mut item.run));
    entry
}

fn read_manifest(path: &Path) -> Result<Manifest, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err("missing extension.json".into());
        }
        Err(error) => return Err(format!("read extension.json: {error}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("extension.json must be a regular file".into());
    }
    if meta.len() > MANIFEST_LIMIT {
        return Err("extension.json exceeds 1 MiB".into());
    }
    let file = fs::File::open(path).map_err(|error| format!("read extension.json: {error}"))?;
    let mut bytes = Vec::new();
    file.take(MANIFEST_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("read extension.json: {error}"))?;
    if bytes.len() as u64 > MANIFEST_LIMIT {
        return Err("extension.json exceeds 1 MiB".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "extension.json is not UTF-8".to_owned())?;
    serde_json::from_str(&text).map_err(|error| format!("invalid extension.json: {error}"))
}

fn validate_manifest(
    manifest: Manifest,
    dir_id: &str,
    source: ExtensionSource,
    enabled: bool,
) -> ExtensionEntry {
    let mut problems = Vec::new();
    if manifest.outpost != 1 {
        problems.push("extension manifest version must be 1".into());
    }
    if manifest.id != dir_id {
        problems.push(format!(
            "extension id {} does not match directory {dir_id}",
            manifest.id
        ));
    }
    if !valid_id(&manifest.id) {
        problems.push("invalid extension id".into());
    }
    if manifest.name.is_empty() || manifest.name.contains('\0') {
        problems.push("extension name must be a non-empty string".into());
    }
    if manifest.version.is_empty() || manifest.version.contains('\0') {
        problems.push("extension version must be a non-empty string".into());
    }
    if manifest.description.contains('\0') {
        problems.push("extension description must not contain NUL".into());
    }
    let contributes = validate_contributes(manifest.contributes, &mut problems);
    if manifest.requires.len() > 32 {
        problems.push("an extension lists at most 32 requirements".into());
    }
    for requirement in &manifest.requires {
        if !valid_requirement(requirement) {
            problems.push(format!(
                "requirement {requirement} is not protocol:<n>, program:<name>, os:<name> or client:<feature>"
            ));
        }
    }
    let missing: Vec<String> = manifest
        .requires
        .iter()
        .filter(|requirement| valid_requirement(requirement) && !daemon_meets(requirement))
        .cloned()
        .collect();
    if problems.is_empty() {
        ExtensionEntry {
            id: dir_id.to_owned(),
            name: manifest.name,
            version: manifest.version,
            description: manifest.description,
            source,
            enabled,
            trusted_required: source == ExtensionSource::Workspace,
            error: None,
            contributes,
            installed_from: None,
            requires: manifest.requires,
            missing,
        }
    } else {
        error_entry(dir_id, source, enabled, problems.join("; "))
    }
}

fn validate_contributes(
    contributes: ExtensionContributes,
    problems: &mut Vec<String>,
) -> ExtensionContributes {
    let mut commands = Vec::new();
    let mut command_ids = BTreeSet::new();
    for command in contributes.commands {
        if validate_command(&command, problems) && command_ids.insert(command.id.clone()) {
            commands.push(command);
        } else if !command.id.is_empty() && !command_ids.insert(command.id.clone()) {
            problems.push(format!("duplicate command id {}", command.id));
        }
    }
    let mut highlighters = Vec::new();
    let mut highlighter_ids = BTreeSet::new();
    for highlighter in contributes.highlighters {
        if validate_highlighter(&highlighter, problems)
            && highlighter_ids.insert(highlighter.id.clone())
        {
            highlighters.push(highlighter);
        } else if !highlighter.id.is_empty() && !highlighter_ids.insert(highlighter.id.clone()) {
            problems.push(format!("duplicate highlighter id {}", highlighter.id));
        }
    }
    let mut sidebar = Vec::new();
    let mut sidebar_ids = BTreeSet::new();
    for item in contributes.sidebar {
        if validate_sidebar(&item, problems) && sidebar_ids.insert(item.id.clone()) {
            sidebar.push(item);
        } else if !item.id.is_empty() && !sidebar_ids.insert(item.id.clone()) {
            problems.push(format!("duplicate sidebar id {}", item.id));
        }
    }
    let mut languages = Vec::new();
    let mut language_ids = BTreeSet::new();
    for language in contributes.languages {
        if validate_language(&language, problems) && language_ids.insert(language.id.clone()) {
            languages.push(language);
        } else if !language.id.is_empty() && !language_ids.insert(language.id.clone()) {
            problems.push(format!("duplicate language id {}", language.id));
        }
    }
    let mut blocks = Vec::new();
    let mut block_ids = BTreeSet::new();
    for block in contributes.blocks {
        if validate_block(&block, problems) && block_ids.insert(block.id.clone()) {
            blocks.push(block);
        } else if !block.id.is_empty() && !block_ids.insert(block.id.clone()) {
            problems.push(format!("duplicate block id {}", block.id));
        }
    }
    let mut openers = Vec::new();
    let mut opener_ids = BTreeSet::new();
    for opener in contributes.openers {
        let before = problems.len();
        check_id("opener", &opener.id, problems);
        if opener.title.is_empty() || opener.title.contains('\0') {
            problems.push("opener title must be a non-empty string".into());
        }
        if !block_ids.contains(&opener.block) {
            problems.push(format!(
                "opener {} names no block of this extension",
                opener.id
            ));
        }
        if opener.extensions.is_empty() && opener.globs.is_empty() {
            problems.push(format!("opener {} needs extensions or globs", opener.id));
        }
        if !(-1000..=1000).contains(&opener.priority) {
            problems.push(format!(
                "opener {} priority must be from -1000 to 1000",
                opener.id
            ));
        }
        if problems.len() == before && opener_ids.insert(opener.id.clone()) {
            openers.push(opener);
        }
    }
    let mut settings = Vec::new();
    let mut setting_keys = BTreeSet::new();
    for setting in contributes.settings {
        let before = problems.len();
        if !valid_setting_key(&setting.key) {
            problems.push(format!(
                "setting key {} must be letters, digits and _ (at most 64)",
                setting.key
            ));
        }
        if setting.title.is_empty() || setting.title.contains('\0') {
            problems.push("setting title must be a non-empty string".into());
        }
        if !matches!(setting.kind.as_str(), "text" | "switch" | "secret") {
            problems.push(format!(
                "setting {} type must be text, switch or secret",
                setting.key
            ));
        }
        if let Some(default) = &setting.default {
            let fits = match setting.kind.as_str() {
                "switch" => default.is_boolean(),
                "text" => default.is_string(),
                _ => false,
            };
            if !fits {
                problems.push(format!(
                    "setting {} has a default of the wrong type",
                    setting.key
                ));
            }
        }
        if problems.len() == before && setting_keys.insert(setting.key.clone()) {
            settings.push(setting);
        } else if problems.len() == before {
            problems.push(format!("duplicate setting key {}", setting.key));
        }
    }
    if settings.len() > 64 {
        problems.push("an extension has at most 64 settings".into());
    }
    let mut keybindings = Vec::new();
    for binding in contributes.keybindings {
        let key = binding.key.trim().to_ascii_lowercase();
        if !valid_key(&key) {
            problems.push(format!(
                "keybinding {} is not a key such as mod+shift+n",
                binding.key
            ));
        } else if !command_ids.contains(&binding.command) {
            problems.push(format!(
                "keybinding {} names no command of this extension",
                binding.key
            ));
        } else {
            keybindings.push(outpost_protocol::ExtensionKeybinding {
                key,
                command: binding.command,
            });
        }
    }
    let mut events = Vec::new();
    let mut event_ids = BTreeSet::new();
    for handler in contributes.events {
        let before = problems.len();
        check_id("event handler", &handler.id, problems);
        check_argv("event handler", &handler.run, problems);
        if handler.on.is_empty() {
            problems.push(format!("event handler {} names no event", handler.id));
        }
        for kind in &handler.on {
            if !EVENT_KINDS.contains(&kind.as_str()) {
                problems.push(format!(
                    "event handler {} listens for unknown event {kind} (use {})",
                    handler.id,
                    EVENT_KINDS.join(", ")
                ));
            }
        }
        if problems.len() == before && event_ids.insert(handler.id.clone()) {
            events.push(handler);
        }
    }
    ExtensionContributes {
        commands,
        highlighters,
        sidebar,
        languages,
        blocks,
        openers,
        settings,
        keybindings,
        events,
    }
}

/// The events an extension's handlers can listen for.
pub const EVENT_KINDS: &[&str] = &[
    "agent_status",
    "terminal_activity",
    "terminal_exit",
    "file_saved",
];
const MAX_RUNNING_HANDLERS: usize = 8;
static RUNNING_HANDLERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A key such as `mod+shift+n`: modifiers, then one key.
fn valid_key(key: &str) -> bool {
    let parts: Vec<&str> = key.split('+').collect();
    let Some((main, mods)) = parts.split_last() else {
        return false;
    };
    let named = matches!(
        *main,
        "enter"
            | "escape"
            | "tab"
            | "space"
            | "backspace"
            | "delete"
            | "home"
            | "end"
            | "pageup"
            | "pagedown"
            | "up"
            | "down"
            | "left"
            | "right"
            | "arrowup"
            | "arrowdown"
            | "arrowleft"
            | "arrowright"
            | "comma"
            | "period"
            | "slash"
            | "backslash"
            | "minus"
            | "equal"
            | "semicolon"
            | "quote"
            | "bracketleft"
            | "bracketright"
            | "backquote"
    );
    let function = main
        .strip_prefix('f')
        .and_then(|number| number.parse::<u8>().ok())
        .is_some_and(|number| (1..=24).contains(&number));
    let single = main.len() == 1
        && main
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ",./;'[]\\`-=".contains(ch));
    (named || function || single)
        && mods.len() <= 4
        && mods
            .iter()
            .all(|part| matches!(*part, "mod" | "cmd" | "ctrl" | "alt" | "shift" | "meta"))
}

/// Something happened in a workspace: runs the matching event handlers of
/// its runnable extensions on another thread, with `{"event": kind, ...}`
/// on stdin. At most 8 run at once; more are dropped.
pub fn emit(root: &Path, kind: &'static str, payload: serde_json::Value) {
    let root = root.to_path_buf();
    let _ = thread::Builder::new()
        .name("outpost-ext-event".into())
        .spawn(move || run_handlers(&root, kind, payload));
}

fn run_handlers(root: &Path, kind: &str, payload: serde_json::Value) {
    let trusted = crate::trust::is_trusted(root);
    let Ok(roots) = resolve(root) else { return };
    run_handlers_in(&roots, trusted, kind, payload);
}

/// An event handler ready to run: extension, handler id, argv and environment.
type Handler = (String, String, Vec<String>, Vec<(String, String)>);

fn run_handlers_in(roots: &Resolved, trusted: bool, kind: &str, payload: serde_json::Value) {
    let root = roots.workspace.as_path();
    let handlers: Vec<Handler> = {
        let _guard = lock();
        let Ok(entries) = list_locked(roots, trusted) else {
            return;
        };
        let mut seen = BTreeSet::new();
        let mut handlers = Vec::new();
        for entry in &entries {
            let Ok(entry) = runnable(&entries, &entry.id, trusted) else {
                continue;
            };
            if !seen.insert(entry.id.clone()) {
                continue;
            }
            for handler in &entry.contributes.events {
                if handler.on.iter().any(|on| on == kind) {
                    let (argv, env) = prepare(roots, entry, &handler.run);
                    handlers.push((entry.id.clone(), handler.id.clone(), argv, env));
                }
            }
        }
        handlers
    };
    if handlers.is_empty() {
        return;
    }
    let mut input = match payload {
        serde_json::Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    input.insert("event".into(), serde_json::Value::String(kind.to_owned()));
    let input = serde_json::Value::Object(input).to_string().into_bytes();
    for (extension, handler, argv, env) in handlers {
        if RUNNING_HANDLERS.fetch_add(1, Ordering::AcqRel) >= MAX_RUNNING_HANDLERS {
            RUNNING_HANDLERS.fetch_sub(1, Ordering::AcqRel);
            eprintln!(
                "extension {extension}: too many event handlers running; skipped {handler} for {kind}"
            );
            continue;
        }
        let result = run_argv_with_input(
            root,
            &argv,
            Some(input.clone()),
            &env,
            COMMAND_TIMEOUT,
            64 * 1024,
        );
        RUNNING_HANDLERS.fetch_sub(1, Ordering::AcqRel);
        match result {
            Ok(output) if output.exit_code != 0 => eprintln!(
                "extension {extension}: event handler {handler} for {kind} exited {}: {}",
                output.exit_code,
                output.stderr.trim()
            ),
            Err(error) => {
                eprintln!("extension {extension}: event handler {handler} for {kind}: {error:#}")
            }
            Ok(_) => {}
        }
    }
}

fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn validate_block(block: &ExtensionBlock, problems: &mut Vec<String>) -> bool {
    let before = problems.len();
    check_id("block", &block.id, problems);
    if block.title.is_empty() || block.title.contains('\0') {
        problems.push("block title must be a non-empty string".into());
    }
    check_argv("block", &block.run, problems);
    if block.view != "form" && block.view != "tui" {
        problems.push(format!(
            "block {} view must be \"form\" or \"tui\"",
            block.id
        ));
    }
    let mut names = BTreeSet::new();
    for method in &block.methods {
        if method.name.is_empty() || method.name == "new" || !names.insert(method.name.clone()) {
            problems.push(format!(
                "block {} has a bad or repeated method name",
                block.id
            ));
        }
    }
    problems.len() == before
}

/// Calls `method` on extension block `block` of `extension`: runs its program
/// with `{"method", "args"}` on stdin and reads one JSON value from stdout.
/// Only in a trusted workspace, for an enabled extension.
pub fn call_block(
    workspace: &Path,
    extension: &str,
    block: &str,
    method: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value> {
    let trusted = crate::trust::is_trusted(workspace);
    call_block_in(
        &resolve(workspace)?,
        trusted,
        extension,
        block,
        method,
        args,
    )
}

fn call_block_in(
    roots: &Resolved,
    trusted: bool,
    extension: &str,
    block: &str,
    method: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value> {
    ensure!(trusted, "extension blocks run only in a trusted workspace");
    let (argv, env) = {
        let _guard = lock();
        let entries = list_locked(roots, trusted)?;
        let entry = runnable(&entries, extension, trusted)?;
        let run = &entry
            .contributes
            .blocks
            .iter()
            .find(|item| item.id == block)
            .with_context(|| format!("unknown block {block}"))?
            .run;
        prepare(roots, entry, run)
    };
    let input = serde_json::to_vec(&serde_json::json!({ "method": method, "args": args }))?;
    let output = run_argv_with_input(
        &roots.workspace,
        &argv,
        Some(input),
        &env,
        COMMAND_TIMEOUT,
        OUTPUT_LIMIT,
    )?;
    ensure!(
        output.exit_code == 0,
        "block {extension}/{block} failed ({}): {}",
        output.exit_code,
        output.stderr.trim()
    );
    serde_json::from_str(output.stdout.trim())
        .with_context(|| format!("block {extension}/{block} printed no JSON"))
}

/// The enabled extension blocks a trusted workspace can run, as
/// `(extension, block)`.
pub fn blocks(workspace: &Path) -> Result<Vec<(String, ExtensionBlock)>> {
    let trusted = crate::trust::is_trusted(workspace);
    if !trusted {
        return Ok(Vec::new());
    }
    let _guard = lock();
    Ok(list_locked(&resolve(workspace)?, trusted)?
        .into_iter()
        .filter(|entry| is_runnable(entry, trusted))
        .flat_map(|entry| {
            let id = entry.id.clone();
            entry
                .contributes
                .blocks
                .into_iter()
                .map(move |block| (id.clone(), block))
        })
        .collect())
}

fn validate_command(command: &ExtensionCommand, problems: &mut Vec<String>) -> bool {
    let before = problems.len();
    check_id("command", &command.id, problems);
    if command.title.is_empty() || command.title.contains('\0') {
        problems.push("command title must be a non-empty string".into());
    }
    check_argv("command", &command.run, problems);
    match command.cwd.as_deref() {
        None | Some("workspace") => {}
        Some(_) => problems.push("command cwd must be \"workspace\"".into()),
    }
    problems.len() == before
}

fn validate_highlighter(highlighter: &ExtensionHighlighter, problems: &mut Vec<String>) -> bool {
    let before = problems.len();
    check_id("highlighter", &highlighter.id, problems);
    if highlighter.pattern.is_empty() || highlighter.pattern.len() > 1024 {
        problems.push(format!(
            "highlighter {} pattern must be 1 to 1024 characters",
            highlighter.id
        ));
    } else if let Err(error) = Regex::new(&highlighter.pattern) {
        problems.push(format!("highlighter {} pattern: {error}", highlighter.id));
    }
    if let Some(scope) = &highlighter.scope
        && (scope.is_empty() || scope.contains('\0') || scope.len() > 1024)
    {
        problems.push(format!(
            "highlighter {} scope must be a non-empty glob",
            highlighter.id
        ));
    }
    if !valid_color(&highlighter.color) {
        problems.push(format!(
            "highlighter {} color must be a theme token or #rrggbb",
            highlighter.id
        ));
    }
    problems.len() == before
}

fn validate_language(language: &ExtensionLanguage, problems: &mut Vec<String>) -> bool {
    let before = problems.len();
    check_id("language", &language.id, problems);
    if language.extensions.is_empty() && language.filenames.is_empty() {
        problems.push(format!(
            "language {} needs an extension or a file name",
            language.id
        ));
    }
    for ext in &language.extensions {
        if !valid_extension(ext) {
            problems.push(format!(
                "language {} extension must look like .ext",
                language.id
            ));
        }
    }
    for name in &language.filenames {
        if !valid_filename(name) {
            problems.push(format!("language {} file name is invalid", language.id));
        }
    }
    if let Some(maps_to) = &language.maps_to
        && !valid_id(maps_to)
    {
        problems.push(format!(
            "language {} mapsTo must match [a-z0-9.-]",
            language.id
        ));
    }
    problems.len() == before
}

fn valid_extension(ext: &str) -> bool {
    let Some(rest) = ext.strip_prefix('.') else {
        return false;
    };
    (1..=32).contains(&rest.len()) && rest.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn valid_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

fn validate_sidebar(item: &ExtensionSidebar, problems: &mut Vec<String>) -> bool {
    let before = problems.len();
    check_id("sidebar", &item.id, problems);
    if item.title.is_empty() || item.title.contains('\0') {
        problems.push("sidebar title must be a non-empty string".into());
    }
    check_argv("sidebar", &item.run, problems);
    problems.len() == before
}

fn check_id(kind: &str, id: &str, problems: &mut Vec<String>) {
    if !valid_id(id) {
        problems.push(format!("{kind} id must match [a-z0-9.-]"));
    }
}

fn check_argv(kind: &str, argv: &[String], problems: &mut Vec<String>) {
    if argv.is_empty() {
        problems.push(format!("{kind} argv must not be empty"));
        return;
    }
    if argv.iter().any(|arg| arg.contains('\0')) {
        problems.push(format!("{kind} argv must not contain NUL"));
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-'))
}

fn valid_color(color: &str) -> bool {
    if let Some(hex) = color.strip_prefix('#') {
        return hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    let mut chars = color.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

fn runnable<'a>(
    entries: &'a [ExtensionEntry],
    id: &str,
    trusted: bool,
) -> Result<&'a ExtensionEntry> {
    let mut matches = entries.iter().filter(|entry| entry.id == id);
    let Some(first) = matches.next() else {
        bail!("unknown extension {id}");
    };
    let entry = matches.fold(first, |best, entry| preferred(best, entry, trusted));
    if let Some(error) = &entry.error {
        bail!("{error}");
    }
    ensure!(
        entry.missing.is_empty(),
        "{id} needs {}, which this host does not have",
        entry.missing.join(", ")
    );
    ensure!(entry.enabled, "extension is disabled");
    if entry.trusted_required && !trusted {
        bail!("workspace is not trusted");
    }
    Ok(entry)
}

fn preferred<'a>(
    left: &'a ExtensionEntry,
    right: &'a ExtensionEntry,
    trusted: bool,
) -> &'a ExtensionEntry {
    match (is_runnable(left, trusted), is_runnable(right, trusted)) {
        (true, false) => left,
        (false, true) => right,
        _ => match (left.source, right.source) {
            (ExtensionSource::Workspace, ExtensionSource::User) => left,
            (ExtensionSource::User, ExtensionSource::Workspace) => right,
            _ => left,
        },
    }
}

/// A requirement the manifest may list.
pub(crate) fn valid_requirement(requirement: &str) -> bool {
    let Some((kind, value)) = requirement.split_once(':') else {
        return false;
    };
    let word = !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '+'));
    match kind {
        "protocol" => value.parse::<u32>().is_ok(),
        "program" | "os" | "client" => word,
        _ => false,
    }
}

/// Whether this daemon meets a requirement. `client:` ones are the window's.
pub(crate) fn daemon_meets(requirement: &str) -> bool {
    let Some((kind, value)) = requirement.split_once(':') else {
        return false;
    };
    match kind {
        "protocol" => value
            .parse::<u32>()
            .is_ok_and(|version| version <= outpost_protocol::VERSION),
        "program" => program_on_path(value),
        "os" => value == std::env::consts::OS,
        "client" => true,
        _ => false,
    }
}

fn program_on_path(name: &str) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let Some(path) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&path).any(|dir| {
        fs::metadata(dir.join(name))
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    })
}

fn is_runnable(entry: &ExtensionEntry, trusted: bool) -> bool {
    entry.error.is_none()
        && entry.missing.is_empty()
        && entry.enabled
        && (trusted || !entry.trusted_required)
}

#[cfg(test)]
fn run_argv(
    root: &Path,
    argv: &[String],
    timeout: Duration,
    output_limit: usize,
) -> Result<RunOutput> {
    run_argv_with_input(root, argv, None, &[], timeout, output_limit)
}

fn run_argv_with_input(
    root: &Path,
    argv: &[String],
    input: Option<Vec<u8>>,
    env: &[(String, String)],
    timeout: Duration,
    output_limit: usize,
) -> Result<RunOutput> {
    ensure!(!argv.is_empty(), "command argv must not be empty");
    let program = command_program(root, &argv[0])?;
    let mut child = Command::new(&program)
        .args(&argv[1..])
        .envs(env.iter().map(|(key, value)| (key, value)))
        .current_dir(root)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("run {}", program.display()))?;
    if let Some(input) = input {
        let mut stdin = child.stdin.take().context("open command stdin")?;
        thread::spawn(move || {
            use std::io::Write;
            let _ = stdin.write_all(&input);
        });
    }
    let stdout = child.stdout.take().context("open command stdout")?;
    let stderr = child.stderr.take().context("open command stderr")?;
    let exceeded = AtomicBool::new(false);
    thread::scope(|scope| {
        let stdout_thread = scope.spawn(|| read_capped(stdout, output_limit, &exceeded));
        let stderr_thread = scope.spawn(|| read_capped(stderr, output_limit, &exceeded));
        let stop = wait_for(&mut child, timeout, &exceeded);
        let stdout = join_reader(stdout_thread.join())?;
        let stderr = join_reader(stderr_thread.join())?;
        if exceeded.load(Ordering::Acquire) {
            bail!("command output exceeds {output_limit} bytes");
        }
        let status = stop?;
        Ok(RunOutput {
            exit_code: status.code().unwrap_or(1),
            stdout: String::from_utf8(stdout).context("command stdout is not UTF-8")?,
            stderr: String::from_utf8(stderr).context("command stderr is not UTF-8")?,
        })
    })
}

fn join_reader(result: thread::Result<io::Result<Vec<u8>>>) -> Result<Vec<u8>> {
    result
        .map_err(|_| anyhow::anyhow!("command output reader panicked"))?
        .context("read command output")
}

fn wait_for(child: &mut Child, timeout: Duration, exceeded: &AtomicBool) -> Result<ExitStatus> {
    let started = Instant::now();
    loop {
        if exceeded.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            bail!("command output exceeds the output cap");
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                bail!("command timed out");
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error).context("wait for command");
            }
        }
    }
}

fn read_capped(mut input: impl Read, limit: usize, exceeded: &AtomicBool) -> io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        match input.read(&mut chunk) {
            Ok(0) => return Ok(buf),
            Ok(count) => {
                let room = limit.saturating_sub(buf.len());
                if count > room {
                    buf.extend_from_slice(&chunk[..room]);
                    exceeded.store(true, Ordering::Release);
                    return Ok(buf);
                }
                buf.extend_from_slice(&chunk[..count]);
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

pub(crate) fn command_program(root: &Path, program: &str) -> Result<PathBuf> {
    ensure!(!program.is_empty(), "command argv must not be empty");
    ensure!(!program.contains('\0'), "command argv must not contain NUL");
    let path = Path::new(program);
    if path.is_absolute() {
        return Ok(path.to_path_buf());
    }
    if program.contains('/') {
        ensure!(
            path.components()
                .all(|component| component != Component::ParentDir),
            "command path must stay in the workspace"
        );
        return Ok(root.join(path));
    }
    Ok(PathBuf::from(program))
}

#[cfg(test)]
mod tests {
    use super::*;
    use outpost_protocol::ExtensionOutputMode;
    use std::os::unix::fs::PermissionsExt;

    fn temp_tree() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "outpost-extensions-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn roots(dir: &Path) -> Resolved {
        Resolved {
            workspace: dir.join("workspace"),
            user_dir: dir.join("user/extensions"),
            state_path: dir.join("extension-state.json"),
            settings_dir: dir.join("user/extension-settings"),
        }
    }

    fn write_manifest(dir: &Path, id: &str, body: &str) {
        let extension = dir.join(id);
        fs::create_dir_all(&extension).unwrap();
        fs::write(extension.join("extension.json"), body).unwrap();
    }

    fn write_exe(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).unwrap();
    }

    /// Runs a script the test just wrote. When another test thread forks meanwhile, its
    /// child holds the script open for writing until it execs, and running the script
    /// fails with ETXTBSY ("Text file busy"): try again then.
    fn run_fresh_exe<T>(mut run: impl FnMut() -> Result<T>) -> Result<T> {
        for _ in 0..50 {
            match run() {
                Err(error) if format!("{error:#}").contains("os error 26") => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                other => return other,
            }
        }
        run()
    }

    fn user_manifest(id: &str) -> String {
        format!(
            r#"{{
                "outpost": 1,
                "id": "{id}",
                "name": "User Tools",
                "version": "1.2.0",
                "description": "from the user",
                "license": "MIT",
                "contributes": {{
                    "commands": [{{
                        "id": "echo",
                        "title": "Echo",
                        "run": ["/bin/echo", "from-user"],
                        "output": "buffer"
                    }}],
                    "sidebar": [{{
                        "id": "items",
                        "title": "Items",
                        "run": ["/bin/echo", "item"]
                    }}]
                }}
            }}"#
        )
    }

    fn workspace_manifest() -> &'static str {
        r##"{
            "outpost": 1,
            "id": "ws.tools",
            "name": "Workspace Tools",
            "version": "0.1.0",
            "description": "from the workspace",
            "contributes": {
                "commands": [{
                    "id": "echo",
                    "title": "Echo",
                    "run": ["/bin/echo", "from-workspace"],
                    "cwd": "workspace",
                    "output": "terminal"
                }],
                "highlighters": [{
                    "id": "todo",
                    "pattern": "TODO|FIXME",
                    "scope": "*.rs",
                    "color": "#ff8800"
                }]
            }
        }"##
    }

    #[test]
    fn manifest_validation_rejects_bad_ids_regex_colors_and_argv() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(
            &roots.user_dir,
            "bad.ext",
            r##"{
                "outpost": 2,
                "id": "other",
                "name": "",
                "version": "1",
                "description": "bad",
                "contributes": {
                    "commands": [{
                        "id": "Bad",
                        "title": "Run",
                        "run": [],
                        "cwd": "home",
                        "output": "none"
                    }],
                    "highlighters": [{
                        "id": "mark",
                        "pattern": "(",
                        "color": "#abc"
                    }],
                    "sidebar": [{
                        "id": "list",
                        "title": "List",
                        "run": ["echo", "ok"]
                    }]
                }
            }"##,
        );
        let entries = list_locked(&roots, false).unwrap();
        let entry = entries.iter().find(|entry| entry.id == "bad.ext").unwrap();
        let error = entry.error.as_deref().unwrap();
        assert!(error.contains("version must be 1"), "{error}");
        assert!(error.contains("does not match directory"), "{error}");
        assert!(error.contains("name"), "{error}");
        assert!(error.contains("command id"), "{error}");
        assert!(error.contains("argv"), "{error}");
        assert!(error.contains("cwd"), "{error}");
        assert!(error.contains("pattern"), "{error}");
        assert!(error.contains("color"), "{error}");
        assert!(entry.contributes.commands.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovery_reads_both_directories_and_gates_workspace_extensions_on_trust() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(&roots.user_dir, "user.tools", &user_manifest("user.tools"));
        write_manifest(
            &roots.workspace.join(".outpost/extensions"),
            "ws.tools",
            "{not json",
        );
        let hidden = list_locked(&roots, false).unwrap();
        let user = hidden
            .iter()
            .find(|entry| entry.id == "user.tools")
            .unwrap();
        assert_eq!(user.source, ExtensionSource::User);
        assert!(user.enabled);
        assert!(!user.trusted_required);
        assert!(user.error.is_none());
        assert_eq!(user.contributes.commands[0].id, "echo");
        assert_eq!(user.name, "User Tools");
        let workspace = hidden.iter().find(|entry| entry.id == "ws.tools").unwrap();
        assert_eq!(workspace.source, ExtensionSource::Workspace);
        assert!(workspace.trusted_required);
        assert_eq!(workspace.error.as_deref(), Some("workspace is not trusted"));
        assert!(workspace.contributes.commands.is_empty());

        let loaded = list_locked(&roots, true).unwrap();
        let workspace = loaded.iter().find(|entry| entry.id == "ws.tools").unwrap();
        let error = workspace.error.as_deref().unwrap();
        assert!(!error.contains("not trusted"), "{error}");
        assert!(error.contains("extension.json"), "{error}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn valid_workspace_manifest_keeps_commands_highlighters_and_sidebar() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(
            &roots.workspace.join(".outpost/extensions"),
            "ws.tools",
            workspace_manifest(),
        );
        let entries = list_locked(&roots, true).unwrap();
        let entry = &entries[0];
        assert!(entry.error.is_none(), "{entry:?}");
        assert_eq!(
            entry.contributes.commands[0].cwd.as_deref(),
            Some("workspace")
        );
        assert_eq!(
            entry.contributes.commands[0].output,
            ExtensionOutputMode::Terminal
        );
        assert_eq!(entry.contributes.highlighters[0].color, "#ff8800");
        assert_eq!(
            entry.contributes.highlighters[0].scope.as_deref(),
            Some("*.rs")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn languages_are_kept_and_invalid_ones_fail_the_manifest() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(
            &roots.user_dir,
            "user.tools",
            r##"{
                "outpost": 1,
                "id": "user.tools",
                "name": "User Tools",
                "version": "1",
                "description": "langs",
                "contributes": {
                    "languages": [{
                        "id": "wgsl",
                        "extensions": [".wgsl"],
                        "filenames": ["shader.wgsl"],
                        "mapsTo": "rust"
                    }]
                }
            }"##,
        );
        let entries = list_locked(&roots, true).unwrap();
        let language = &entries[0].contributes.languages[0];
        assert!(entries[0].error.is_none(), "{:?}", entries[0].error);
        assert_eq!(language.id, "wgsl");
        assert_eq!(language.extensions, vec![".wgsl".to_string()]);
        assert_eq!(language.filenames, vec!["shader.wgsl".to_string()]);
        assert_eq!(language.maps_to.as_deref(), Some("rust"));

        write_manifest(
            &roots.user_dir,
            "bad.lang",
            r##"{
                "outpost": 1,
                "id": "bad.lang",
                "name": "Bad",
                "version": "1",
                "description": "",
                "contributes": {
                    "languages": [{
                        "id": "Nope",
                        "extensions": ["wgsl"],
                        "filenames": ["../secret"],
                        "mapsTo": "Rust"
                    }]
                }
            }"##,
        );
        let entries = list_locked(&roots, true).unwrap();
        let bad = entries.iter().find(|entry| entry.id == "bad.lang").unwrap();
        let error = bad.error.as_deref().unwrap();
        assert!(error.contains("language id"), "{error}");
        assert!(error.contains("extension"), "{error}");
        assert!(error.contains("file name"), "{error}");
        assert!(error.contains("mapsTo"), "{error}");
        assert!(bad.contributes.languages.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn enablement_persists_per_workspace() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(&roots.user_dir, "user.tools", &user_manifest("user.tools"));
        write_enabled(&roots.state_path, &roots.workspace, "user.tools", false).unwrap();
        let disabled = list_locked(&roots, true).unwrap();
        assert!(!disabled[0].enabled);
        write_enabled(&roots.state_path, &roots.workspace, "user.tools", true).unwrap();
        let enabled = list_locked(&roots, true).unwrap();
        assert!(enabled[0].enabled);
        let stored = fs::read_to_string(&roots.state_path).unwrap();
        assert!(stored.contains("user.tools"), "{stored}");
        assert!(stored.contains(&roots.workspace.to_string_lossy().to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn duplicate_ids_prefer_a_loaded_workspace_extension() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(&roots.user_dir, "tools", &user_manifest("tools"));
        let mut workspace = workspace_manifest().replace("ws.tools", "tools");
        workspace = workspace.replace("from-workspace", "from-ws");
        write_manifest(
            &roots.workspace.join(".outpost/extensions"),
            "tools",
            &workspace,
        );
        let untrusted = list_locked(&roots, false).unwrap();
        let picked = runnable(&untrusted, "tools", false).unwrap();
        assert_eq!(picked.source, ExtensionSource::User);
        let trusted = list_locked(&roots, true).unwrap();
        let picked = runnable(&trusted, "tools", true).unwrap();
        assert_eq!(picked.source, ExtensionSource::Workspace);
        assert_eq!(picked.contributes.commands[0].run[1], "from-ws");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn command_timeout_and_output_cap_are_enforced() {
        assert_eq!(COMMAND_TIMEOUT, Duration::from_secs(30));
        assert_eq!(OUTPUT_LIMIT, 1024 * 1024);
        let root = temp_tree();
        let started = Instant::now();
        let timed_out = run_argv(
            &root,
            &["/bin/sh".into(), "-c".into(), "exec sleep 30".into()],
            Duration::from_millis(200),
            OUTPUT_LIMIT,
        )
        .unwrap_err();
        assert!(timed_out.to_string().contains("timed out"), "{timed_out}");
        assert!(started.elapsed() < Duration::from_secs(3));

        let capped = run_argv(
            &root,
            &[
                "/bin/sh".into(),
                "-c".into(),
                "exec dd if=/dev/zero bs=4096 count=128".into(),
            ],
            Duration::from_secs(2),
            64,
        )
        .unwrap_err();
        assert!(capped.to_string().contains("output"), "{capped}");
        assert!(started.elapsed() < Duration::from_secs(5));

        let ran = run_argv(
            &root,
            &[
                "/bin/sh".into(),
                "-c".into(),
                "printf out; printf err >&2; exit 4".into(),
            ],
            Duration::from_secs(2),
            OUTPUT_LIMIT,
        )
        .unwrap();
        assert_eq!(ran.exit_code, 4);
        assert_eq!(ran.stdout, "out");
        assert_eq!(ran.stderr, "err");

        write_exe(&root.join("tool.sh"), "#!/bin/sh\nprintf '%s' \"$PWD\"\n");
        let cwd = run_fresh_exe(|| {
            run_argv(
                &root,
                &["./tool.sh".into()],
                Duration::from_secs(2),
                OUTPUT_LIMIT,
            )
        })
        .unwrap();
        assert_eq!(cwd.stdout, root.to_str().unwrap());
        let escaped = run_argv(
            &root,
            &["../tool.sh".into()],
            Duration::from_secs(2),
            OUTPUT_LIMIT,
        )
        .unwrap_err();
        assert!(escaped.to_string().contains("workspace"), "{escaped}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn extension_blocks_and_openers_validate_and_run_with_json_on_stdin() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        let script = dir.join("block.sh");
        write_exe(
            &script,
            "#!/bin/sh\ncat > \"$0.in\"\necho '{\"items\":[{\"type\":\"text\",\"text\":\"hi\"}]}'\n",
        );
        let manifest = format!(
            r#"{{
                "outpost": 1,
                "id": "user.blocks",
                "name": "Blocks",
                "version": "1.0.0",
                "description": "blocks",
                "contributes": {{
                    "blocks": [
                        {{ "id": "notes", "title": "Notes", "run": ["{}"], "view": "form",
                           "methods": [{{ "name": "add", "description": "Adds a note" }}] }}
                    ],
                    "openers": [
                        {{ "id": "notes-md", "title": "Notes", "block": "notes", "extensions": ["note"], "priority": 80 }}
                    ]
                }}
            }}"#,
            script.display()
        );
        write_manifest(&roots.user_dir, "user.blocks", &manifest);
        write_manifest(
            &roots.user_dir,
            "user.bad",
            r#"{
                "outpost": 1,
                "id": "user.bad",
                "name": "Bad",
                "version": "1.0.0",
                "description": "bad",
                "contributes": {
                    "blocks": [{ "id": "bad", "title": "Bad", "run": ["/bin/true"], "view": "web" }],
                    "openers": [{ "id": "orphan", "title": "Orphan", "block": "missing", "globs": ["*"] }]
                }
            }"#,
        );
        let entries = list_locked(&roots, true).unwrap();
        let entry = entries
            .iter()
            .find(|entry| entry.id == "user.blocks")
            .unwrap();
        assert!(entry.error.is_none(), "{entry:?}");
        let bad = entries.iter().find(|entry| entry.id == "user.bad").unwrap();
        let error = bad.error.as_deref().unwrap_or_default();
        assert!(error.contains("view must be"), "{error}");
        assert!(error.contains("names no block"), "{error}");
        assert_eq!(entry.contributes.blocks.len(), 1);
        assert_eq!(entry.contributes.blocks[0].methods[0].name, "add");
        assert_eq!(entry.contributes.openers.len(), 1);
        assert_eq!(entry.contributes.openers[0].priority, 80);

        let refused = call_block_in(
            &roots,
            false,
            "user.blocks",
            "notes",
            "render",
            &serde_json::json!({}),
        );
        assert!(format!("{:#}", refused.unwrap_err()).contains("trusted"));
        let value = run_fresh_exe(|| {
            call_block_in(
                &roots,
                true,
                "user.blocks",
                "notes",
                "render",
                &serde_json::json!({ "path": "a.note" }),
            )
        })
        .unwrap();
        assert_eq!(value["items"][0]["text"], "hi");
        let input: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("block.sh.in")).unwrap()).unwrap();
        assert_eq!(input["method"], "render");
        assert_eq!(input["args"]["path"], "a.note");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_urls_are_https_ssh_or_scp_style() {
        assert!(valid_git_url("https://github.com/me/tool.git"));
        assert!(valid_git_url("ssh://git@host/me/tool"));
        assert!(valid_git_url("git@github.com:me/tool.git"));
        assert!(!valid_git_url("--upload-pack=touch /tmp/x"));
        assert!(!valid_git_url("/tmp/repo"));
        assert!(!valid_git_url("file:///tmp/repo"));
        assert!(!valid_git_url("ext::sh -c touch% /tmp/x"));
        assert!(!valid_git_url("host:path"));
        assert!(!valid_git_url("https://"));
        assert!(valid_git_ref("v1.2"));
        assert!(!valid_git_ref("-x"));
        assert!(!valid_git_ref("a..b"));
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args([
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "-c",
                "init.defaultBranch=main",
            ])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    #[test]
    fn installs_from_git_keeps_settings_and_passes_them_to_programs() {
        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        fs::create_dir_all(&roots.user_dir).unwrap();
        let source = dir.join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("extension.json"),
            r#"{"outpost":1,"id":"me.hello","name":"Hello","version":"1.0.0","description":"","contributes":{
                "commands":[{"id":"say","title":"Say","run":["sh","${extension}/say.sh"],"output":"buffer"}],
                "settings":[{"key":"greeting","title":"Greeting","type":"text","default":"hi"},
                            {"key":"loud","title":"Loud","type":"switch"},
                            {"key":"token","title":"Token","type":"secret"}]}}"#,
        )
        .unwrap();
        fs::write(
            source.join("say.sh"),
            "echo \"$OUTPOST_SETTING_GREETING/$OUTPOST_SETTING_LOUD/$OUTPOST_SETTING_TOKEN\"\n",
        )
        .unwrap();
        git(&source, &["init", "-q"]);
        git(&source, &["add", "."]);
        git(&source, &["commit", "-qm", "one"]);
        let url = source.to_string_lossy().into_owned();

        let staging = roots.user_dir.join(".install-test");
        assert_eq!(
            install_into(&roots, &staging, &url, None, false).unwrap(),
            "me.hello"
        );
        let installed = roots.user_dir.join("me.hello");
        assert!(installed.join("say.sh").is_file());
        assert!(!installed.join(".git").exists());
        assert_eq!(read_install_record(&installed).unwrap().url, url);
        // A second install of the same id needs update.
        let error = install_into(&roots, &staging, &url, None, false)
            .unwrap_err()
            .to_string();
        assert!(error.contains("already installed"), "{error}");
        let _ = fs::remove_dir_all(&staging);
        install_into(&roots, &staging, &url, None, true).unwrap();

        let entries = list_locked(&roots, true).unwrap();
        let entry = entries.iter().find(|entry| entry.id == "me.hello").unwrap();
        assert_eq!(entry.installed_from.as_deref(), Some(url.as_str()));
        assert_eq!(entry.contributes.settings.len(), 3);

        let (values, secrets) = settings_view(&roots, entry);
        assert_eq!(values["greeting"], serde_json::json!("hi"));
        assert!(secrets.is_empty());
        let mut stored = BTreeMap::new();
        stored.insert("loud".to_owned(), serde_json::json!(true));
        stored.insert("token".to_owned(), serde_json::json!("s3cret"));
        write_private(
            &settings_path(&roots.settings_dir, "me.hello"),
            &serde_json::to_vec(&stored).unwrap(),
        )
        .unwrap();
        let mode = fs::metadata(settings_path(&roots.settings_dir, "me.hello"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        let (values, secrets) = settings_view(&roots, entry);
        assert!(!values.contains_key("token"));
        assert_eq!(secrets, ["token".to_owned()]);

        let (argv, env) = prepare(&roots, entry, &entry.contributes.commands[0].run);
        assert_eq!(argv[1], format!("{}/say.sh", installed.display()));
        let output = run_argv_with_input(
            &roots.workspace,
            &argv,
            None,
            &env,
            COMMAND_TIMEOUT,
            OUTPUT_LIMIT,
        )
        .unwrap();
        assert_eq!(output.stdout.trim(), "hi/1/s3cret");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_must_have_a_known_type_and_key() {
        let mut problems = Vec::new();
        let contributes: ExtensionContributes = serde_json::from_value(serde_json::json!({
            "settings": [
                {"key": "ok", "title": "Ok", "type": "switch", "default": true},
                {"key": "bad key", "title": "Bad", "type": "text"},
                {"key": "x", "title": "X", "type": "number"},
                {"key": "y", "title": "Y", "type": "text", "default": 3}
            ]
        }))
        .unwrap();
        let checked = validate_contributes(contributes, &mut problems);
        assert_eq!(checked.settings.len(), 1);
        assert_eq!(problems.len(), 3, "{problems:?}");
    }

    #[test]
    fn keybindings_and_event_handlers_are_checked_and_run() {
        assert!(valid_key("mod+shift+n"));
        assert!(valid_key("f6"));
        assert!(valid_key("ctrl+alt+arrowup"));
        assert!(!valid_key("hyper+x"));
        assert!(!valid_key("mod+"));
        assert!(!valid_key("mod+shift+ctrl+alt+cmd+x"));

        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(
            &roots.user_dir,
            "me.hooks",
            r#"{"outpost":1,"id":"me.hooks","name":"Hooks","version":"1","description":"","contributes":{
                "commands":[{"id":"hi","title":"Hi","run":["true"],"output":"none"}],
                "keybindings":[{"key":"Mod+Shift+H","command":"hi"},{"key":"mod+h","command":"missing"}],
                "events":[{"id":"log","on":["file_saved","agent_status"],"run":["sh","-c","cat >> events.log; echo >> events.log"]}]}}"#,
        );
        let entries = list_locked(&roots, true).unwrap();
        let entry = entries.iter().find(|entry| entry.id == "me.hooks").unwrap();
        assert!(
            entry
                .error
                .as_deref()
                .unwrap_or("")
                .contains("names no command"),
            "{entry:?}"
        );

        write_manifest(
            &roots.user_dir,
            "me.hooks",
            r#"{"outpost":1,"id":"me.hooks","name":"Hooks","version":"1","description":"","contributes":{
                "commands":[{"id":"hi","title":"Hi","run":["true"],"output":"none"}],
                "keybindings":[{"key":"Mod+Shift+H","command":"hi"}],
                "events":[{"id":"log","on":["file_saved","agent_status"],"run":["sh","-c","cat >> events.log; echo >> events.log"]}]}}"#,
        );
        let entries = list_locked(&roots, true).unwrap();
        let entry = entries.iter().find(|entry| entry.id == "me.hooks").unwrap();
        assert_eq!(entry.error, None);
        assert_eq!(entry.contributes.keybindings[0].key, "mod+shift+h");
        run_handlers_in(
            &roots,
            true,
            "file_saved",
            serde_json::json!({ "path": "a.txt" }),
        );
        run_handlers_in(
            &roots,
            true,
            "terminal_exit",
            serde_json::json!({ "block": "terminal:1" }),
        );
        let log = fs::read_to_string(roots.workspace.join("events.log")).unwrap();
        assert_eq!(log.trim(), r#"{"event":"file_saved","path":"a.txt"}"#);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_extension_that_needs_what_the_host_lacks_lists_it_and_does_not_run() {
        assert!(valid_requirement("protocol:52"));
        assert!(valid_requirement("program:git"));
        assert!(valid_requirement("client:tui"));
        assert!(!valid_requirement("program:"));
        assert!(!valid_requirement("program:a b"));
        assert!(!valid_requirement("gpu:yes"));
        assert!(daemon_meets("program:sh"));
        assert!(!daemon_meets("program:surely-not-installed-outpost"));
        assert!(daemon_meets(&format!(
            "protocol:{}",
            outpost_protocol::VERSION
        )));
        assert!(!daemon_meets(&format!(
            "protocol:{}",
            outpost_protocol::VERSION + 1
        )));
        assert!(daemon_meets(&format!("os:{}", std::env::consts::OS)));

        let dir = temp_tree();
        let roots = roots(&dir);
        fs::create_dir_all(&roots.workspace).unwrap();
        write_manifest(
            &roots.user_dir,
            "me.needs",
            r#"{"outpost":1,"id":"me.needs","name":"Needs","version":"1","description":"",
                "requires":["program:sh","program:surely-not-installed-outpost","client:tui"],
                "contributes":{"commands":[{"id":"go","title":"Go","run":["true"],"output":"none"}]}}"#,
        );
        let entries = list_locked(&roots, true).unwrap();
        let entry = entries.iter().find(|entry| entry.id == "me.needs").unwrap();
        assert_eq!(entry.error, None);
        assert_eq!(
            entry.missing,
            ["program:surely-not-installed-outpost".to_owned()]
        );
        let error = runnable(&entries, "me.needs", true)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("needs program:surely-not-installed-outpost"),
            "{error}"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
