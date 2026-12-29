//! Packages: folders whose `outpost.json` lists block kinds, and themes,
//! languages and highlighters, which are data that nothing runs. A package lives in `<config dir>/packages/<id>/` (every workspace)
//! or `<workspace>/.outpost/packages/<id>/` (that workspace, once it is
//! trusted). Each block kind becomes `<package id>/<kind>` in the block
//! registry, and its instances run as programs on this host (see
//! runtime.rs). Packages are turned on or off per workspace, can be
//! installed (see packages/install.rs), and have settings and secrets kept in a file only
//! the daemon's user can read.

mod check;
mod install;

pub use check::validate;
use check::{valid_kind, valid_package_id};
use install::read_install_record;
use install::{Outcome, catalog, install, uninstall, updates};

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    BlockKindInfo, BlockMethod, PackageKind, PackageManifest, PackageShow, Request, Response,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

const MANIFEST: &str = "outpost.json";
const MANIFEST_LIMIT: u64 = 1024 * 1024;
const THEME_LIMIT: u64 = 64 * 1024;
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
pub const OUTPUT_LIMIT: usize = 1024 * 1024;

/// Serializes changes to the packages folder, its state and its settings.
static PACKAGE_IO: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    PACKAGE_IO.lock().unwrap_or_else(|error| error.into_inner())
}

/// A package found on this host, with where it came from and what's wrong
/// with it, if anything.
#[derive(Debug, Clone)]
pub struct Package {
    pub dir: PathBuf,
    pub workspace: bool,
    pub manifest: Option<PackageManifest>,
    pub error: Option<String>,
    /// Requirements this host can't meet; its blocks don't run while any is.
    pub missing: Vec<String>,
    pub enabled: bool,
    pub installed_from: Option<String>,
}

/// One block kind of a package, ready to run.
#[derive(Debug, Clone)]
pub struct Kind {
    /// `<package id>/<kind>`.
    pub kind: String,
    pub package: String,
    pub dir: PathBuf,
    pub manifest: PackageKind,
}

/// Methods every package block has, which the daemon answers itself.
pub const BUILT_IN_METHODS: [&str; 2] = ["view", "close"];

fn read_manifest(path: &Path) -> Result<PackageManifest> {
    let meta = fs::metadata(path).with_context(|| format!("no {MANIFEST}"))?;
    ensure!(meta.len() <= MANIFEST_LIMIT, "{MANIFEST} is over 1 MiB");
    let text = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&text)?)
}

/// Where this host keeps its packages and what it knows about them.
struct Roots {
    user_dir: PathBuf,
    state_path: PathBuf,
    settings_dir: PathBuf,
}

fn roots() -> Result<Roots> {
    let dir = crate::shell::config_dir().context("the config directory is unavailable")?;
    Ok(Roots {
        user_dir: dir.join("packages"),
        state_path: dir.join("package-state.json"),
        settings_dir: dir.join("package-settings"),
    })
}

fn workspace_key(workspace: &Path) -> Result<String> {
    workspace
        .to_str()
        .context("workspace path must be UTF-8")
        .map(str::to_owned)
}

fn read_state(path: &Path) -> BTreeMap<String, BTreeMap<String, bool>> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_enabled(path: &Path, workspace: &Path, id: &str, enabled: bool) -> Result<()> {
    let key = workspace_key(workspace)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut map = read_state(path);
    map.entry(key).or_default().insert(id.to_owned(), enabled);
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_string(&map)?)?;
    fs::rename(&temporary, path)?;
    Ok(())
}

fn scan(dir: &Path, workspace: bool, enabled: &BTreeMap<String, bool>, out: &mut Vec<Package>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        let folder = entry.file_name().to_string_lossy().into_owned();
        if folder.starts_with('.') || !(file_type.is_dir() || file_type.is_symlink()) {
            continue;
        }
        let (manifest, error) = if file_type.is_symlink() {
            (None, Some("a package folder must not be a symlink".to_owned()))
        } else {
            match read_manifest(&path.join(MANIFEST))
                .and_then(|manifest| validate(&manifest, &folder).map(|()| manifest))
            {
                Ok(manifest) => (Some(manifest), None),
                Err(error) => (None, Some(format!("{error:#}"))),
            }
        };
        let missing = manifest
            .as_ref()
            .map(|manifest| {
                manifest
                    .requires
                    .iter()
                    .filter(|requirement| !daemon_meets(requirement))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        out.push(Package {
            installed_from: read_install_record(&path).map(|record| record.url),
            dir: path,
            workspace,
            manifest,
            error,
            missing,
            enabled: enabled.get(&folder).copied().unwrap_or(true),
        });
    }
}

/// Every package of this host and, when it is trusted, of the workspace. A
/// workspace package hides a user package with the same id.
pub fn list(root: &Path) -> Vec<Package> {
    let Ok(roots) = roots() else {
        return Vec::new();
    };
    let enabled = workspace_key(root)
        .ok()
        .and_then(|key| read_state(&roots.state_path).remove(&key))
        .unwrap_or_default();
    let mut found = Vec::new();
    if crate::trust::is_trusted(root) {
        scan(&root.join(".outpost/packages"), true, &enabled, &mut found);
    }
    scan(&roots.user_dir, false, &enabled, &mut found);
    let mut seen = std::collections::BTreeSet::new();
    found.retain(|package| {
        let id = package
            .dir
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        seen.insert(id)
    });
    found
}

fn package_id(package: &Package) -> String {
    package
        .manifest
        .as_ref()
        .map(|manifest| manifest.id.clone())
        .or_else(|| {
            package
                .dir
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or_default()
}

/// The package's theme files that can be read, as text for the window.
fn read_themes(dir: &Path, files: &[String]) -> Vec<outpost_protocol::PackageTheme> {
    files
        .iter()
        .filter_map(|file| {
            let path = dir.join(file).canonicalize().ok()?;
            if !path.starts_with(dir.canonicalize().ok()?) || path.metadata().ok()?.len() > THEME_LIMIT {
                return None;
            }
            Some(outpost_protocol::PackageTheme {
                file: file.clone(),
                text: fs::read_to_string(path).ok()?,
            })
        })
        .collect()
}

/// Every package as `package_list` reports it.
pub fn infos(root: &Path) -> Vec<outpost_protocol::PackageInfo> {
    list(root)
        .into_iter()
        .map(|package| {
            let id = package_id(&package);
            let source = if package.workspace { "workspace" } else { "user" };
            let path = package.dir.to_string_lossy().into_owned();
            match package.manifest {
                Some(manifest) => outpost_protocol::PackageInfo {
                    id,
                    name: manifest.name,
                    version: manifest.version,
                    description: manifest.description,
                    source: source.into(),
                    path,
                    enabled: package.enabled,
                    kinds: manifest.blocks,
                    settings: manifest.settings,
                    requires: manifest.requires,
                    themes: read_themes(&package.dir, &manifest.themes),
                    languages: manifest.languages,
                    highlighters: manifest.highlighters,
                    installed_from: package.installed_from,
                    error: package.error,
                    missing: package.missing,
                },
                None => outpost_protocol::PackageInfo {
                    name: id.clone(),
                    id,
                    version: String::new(),
                    description: String::new(),
                    source: source.into(),
                    path,
                    enabled: package.enabled,
                    kinds: Vec::new(),
                    settings: Vec::new(),
                    requires: Vec::new(),
                    themes: Vec::new(),
                    languages: Vec::new(),
                    highlighters: Vec::new(),
                    installed_from: package.installed_from,
                    error: package.error,
                    missing: package.missing,
                },
            }
        })
        .collect()
}

/// Answers the requests that change packages or ask about their sources.
pub fn serve(root: &Path, request: Request) -> Result<Response> {
    Ok(match request {
        Request::PackageList => Response::Packages { packages: infos(root) },
        Request::SetPackageEnabled { id, enabled } => {
            set_enabled(root, &id, enabled)?;
            crate::runtime::sync_packages(root);
            Response::Packages { packages: infos(root) }
        }
        Request::InstallPackage { source, git_ref, update, only } => {
            match install(root, &source, git_ref.as_deref(), update, &only)? {
                Outcome::Offers(offers) => Response::PackageOffers { offers },
                Outcome::Installed(ids) => {
                    // An update replaces the program: its running blocks stop.
                    ids.iter().for_each(|id| crate::runtime::stop_package(id));
                    crate::runtime::sync_packages(root);
                    Response::Packages { packages: infos(root) }
                }
            }
        }
        Request::PackageCatalog => Response::PackageOffers { offers: catalog()? },
        Request::PackageUpdates => Response::PackageUpdates { updates: updates()? },
        Request::UninstallPackage { id } => {
            crate::runtime::stop_package(&id);
            uninstall(&id)?;
            Response::Packages { packages: infos(root) }
        }
        Request::PackageSettings { id } => {
            let (values, secrets_set) = settings(root, &id)?;
            Response::PackageSettings { id, values, secrets_set }
        }
        Request::SetPackageSettings { id, values } => {
            let (values, secrets_set) = set_settings(root, &id, values)?;
            Response::PackageSettings { id, values, secrets_set }
        }
        _ => bail!("not a package request"),
    })
}

/// Set while the daemon's configuration turns packages off: they are still
/// listed, but none of their kinds is usable and nothing of theirs runs.
static OFF: AtomicBool = AtomicBool::new(false);

pub fn set_on(on: bool) {
    OFF.store(!on, Ordering::Relaxed);
}

/// The kinds of the packages that can run here: loaded, with what they
/// need, and on for this workspace.
pub fn kinds(root: &Path) -> Vec<Kind> {
    let mut out = Vec::new();
    if OFF.load(Ordering::Relaxed) {
        return out;
    }
    for package in list(root) {
        let Some(manifest) = package.manifest else {
            continue;
        };
        if !package.missing.is_empty() || !package.enabled {
            continue;
        }
        for block in manifest.blocks {
            out.push(Kind {
                kind: format!("{}/{}", manifest.id, block.kind),
                package: manifest.id.clone(),
                dir: package.dir.clone(),
                manifest: block,
            });
        }
    }
    out
}

pub fn kind(root: &Path, kind: &str) -> Option<Kind> {
    kinds(root).into_iter().find(|item| item.kind == kind)
}

/// Whether `kind` names a package kind (`<package>/<kind>`), runnable or not.
pub fn is_package_kind(kind: &str) -> bool {
    kind.split_once('/')
        .is_some_and(|(package, name)| valid_package_id(package) && valid_kind(name))
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required, "additionalProperties": false })
}

/// A package kind as the registry lists it: `new`, `view`, `close` and the
/// methods its manifest declares. A terminal kind has `new` only: its
/// blocks are terminals.
pub fn kind_info(kind: &Kind) -> BlockKindInfo {
    let language = kind.manifest.roles.iter().any(|role| role == "language");
    let mut methods = if language { Vec::new() } else { vec![BlockMethod {
        name: "new".into(),
        description: format!("Starts a {} block.", kind.manifest.title),
        input_schema: object(
            json!({
                "params": { "type": "object", "description": "Passed to the block's program in start; path is the file it opens." },
                "show": { "type": "boolean", "description": "Shows the block in the workspace's window." },
                "beside": { "type": "string", "description": "A block to open it beside." }
            }),
            &[],
        ),
        output_schema: object(json!({ "id": { "type": "string" } }), &["id"]),
    }] };
    if kind.manifest.show != PackageShow::Terminal && !language {
        methods.push(BlockMethod {
            name: "view".into(),
            description: "The view the block pushed last, its title and activity.".into(),
            input_schema: object(json!({}), &[]),
            output_schema: json!({ "type": "object" }),
        });
        methods.push(BlockMethod {
            name: "close".into(),
            description: "Stops the block's program.".into(),
            input_schema: object(json!({}), &[]),
            output_schema: object(json!({ "closed": { "type": "boolean" } }), &["closed"]),
        });
    }
    for method in &kind.manifest.methods {
        methods.push(BlockMethod {
            name: method.name.clone(),
            description: method.description.clone(),
            input_schema: method
                .input_schema
                .clone()
                .unwrap_or_else(|| json!({ "type": "object" })),
            output_schema: method
                .output_schema
                .clone()
                .unwrap_or_else(|| json!({ "type": "object" })),
        });
    }
    BlockKindInfo {
        kind: kind.kind.clone(),
        title: kind.manifest.title.clone(),
        description: if kind.manifest.description.is_empty() {
            format!("From the {} package.", kind.package)
        } else {
            kind.manifest.description.clone()
        },
        // A language server runs under the lsp block, not as a block.
        creatable: !language,
        methods,
        window: false,
        roles: roles_of(&kind.manifest),
    }
}

/// The roles a kind fills: those it lists, and `viewer` when it opens files.
pub fn roles_of(kind: &PackageKind) -> Vec<String> {
    let mut roles = kind.roles.clone();
    if kind.opens.is_some() && !roles.iter().any(|role| role == "viewer") {
        roles.push("viewer".into());
    }
    roles
}

/// The program a kind runs, with `${package}` replaced by its folder.
pub fn argv(kind: &Kind) -> Vec<String> {
    let dir = kind.dir.to_string_lossy();
    kind.manifest
        .run
        .iter()
        .map(|arg| arg.replace("${package}", &dir))
        .collect()
}

/// The language servers that the usable packages of `root` run: each kind
/// with the `language` role, serving the languages it lists.
pub fn language_servers(root: &Path) -> Vec<crate::lsp::PackageServer> {
    kinds(root)
        .into_iter()
        .filter(|kind| kind.manifest.roles.iter().any(|role| role == "language"))
        .map(|kind| crate::lsp::PackageServer {
            argv: argv(&kind),
            languages: kind.manifest.languages.iter().map(|language| language.id.clone()).collect(),
            name: kind.kind,
        })
        .collect()
}

/// The environment a kind's program gets: its package folder and a
/// variable per setting (`OUTPOST_SETTING_<KEY>`, a switch as 1 or 0).
pub fn environment(kind: &Kind) -> Vec<(String, String)> {
    let mut env = vec![(
        "OUTPOST_PACKAGE_DIR".to_owned(),
        kind.dir.to_string_lossy().into_owned(),
    )];
    for (key, value) in setting_values(kind, true) {
        let text = match value {
            Value::String(text) => text,
            Value::Bool(on) => if on { "1" } else { "0" }.to_owned(),
            _ => continue,
        };
        env.push((format!("OUTPOST_SETTING_{}", key.to_ascii_uppercase()), text));
    }
    env
}

/// A kind's package settings with defaults filled in; secrets only when
/// `secrets` is set (for its program, never for a client).
pub fn setting_values(kind: &Kind, secrets: bool) -> BTreeMap<String, Value> {
    let Ok(roots) = roots() else {
        return BTreeMap::new();
    };
    let Ok(manifest) = read_manifest(&kind.dir.join(MANIFEST)) else {
        return BTreeMap::new();
    };
    let stored = read_settings(&roots.settings_dir, &kind.package);
    let mut values = BTreeMap::new();
    for setting in &manifest.settings {
        if setting.kind == "secret" && !secrets {
            continue;
        }
        if let Some(value) = stored.get(&setting.key).cloned().or_else(|| setting.default.clone()) {
            values.insert(setting.key.clone(), value);
        }
    }
    values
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

fn find_package(root: &Path, id: &str) -> Result<(Package, PackageManifest)> {
    let package = list(root)
        .into_iter()
        .find(|package| package_id(package) == id)
        .with_context(|| format!("unknown package {id}"))?;
    let manifest = package
        .manifest
        .clone()
        .with_context(|| format!("{id}: {}", package.error.clone().unwrap_or_default()))?;
    Ok((package, manifest))
}

fn settings_view(
    settings_dir: &Path,
    id: &str,
    manifest: &PackageManifest,
) -> (BTreeMap<String, Value>, Vec<String>) {
    let stored = read_settings(settings_dir, id);
    let mut values = BTreeMap::new();
    let mut secrets = Vec::new();
    for setting in &manifest.settings {
        let value = stored.get(&setting.key).cloned();
        if setting.kind == "secret" {
            if matches!(value, Some(Value::String(ref text)) if !text.is_empty()) {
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

/// A package's settings for a client: every value but a secret's, defaults
/// filled in, and which secrets have a value.
pub fn settings(root: &Path, id: &str) -> Result<(BTreeMap<String, Value>, Vec<String>)> {
    let _guard = lock();
    let roots = roots()?;
    let (_, manifest) = find_package(root, id)?;
    Ok(settings_view(&roots.settings_dir, id, &manifest))
}

/// Changes a package's settings. Each value must fit its setting's type;
/// null clears it. The file is readable by the daemon's user only.
pub fn set_settings(
    root: &Path,
    id: &str,
    values: BTreeMap<String, Value>,
) -> Result<(BTreeMap<String, Value>, Vec<String>)> {
    let _guard = lock();
    let roots = roots()?;
    let (_, manifest) = find_package(root, id)?;
    let mut stored = read_settings(&roots.settings_dir, id);
    for (key, value) in values {
        let setting = manifest
            .settings
            .iter()
            .find(|setting| setting.key == key)
            .with_context(|| format!("{id} has no setting {key}"))?;
        match (&value, setting.kind.as_str()) {
            (Value::Null, _) => {
                stored.remove(&key);
                continue;
            }
            (Value::Bool(_), "switch") => {}
            (Value::String(text), "text" | "secret") => {
                ensure!(text.len() <= 64 * 1024, "setting {key} is longer than 64 KiB");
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
    Ok(settings_view(&roots.settings_dir, id, &manifest))
}

/// Turns a package on or off for a workspace. Turning it off stops its blocks.
pub fn set_enabled(root: &Path, id: &str, enabled: bool) -> Result<()> {
    let _guard = lock();
    let roots = roots()?;
    // A package whose manifest is broken can still be turned off.
    ensure!(
        list(root).iter().any(|package| package_id(package) == id),
        "no package named {id}"
    );
    write_enabled(&roots.state_path, root, id, enabled)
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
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
    use outpost_protocol::PackagePlace;

    fn manifest(text: &str) -> Result<PackageManifest> {
        Ok(serde_json::from_str(text)?)
    }

    const NOTES: &str = r#"{
        "outpost": 2, "id": "dev.example.notes", "name": "Notes", "version": "1.0.0",
        "blocks": [{ "kind": "board", "title": "Notes board", "show": "view", "run": ["${package}/board"],
                     "methods": [{ "name": "add", "input_schema": { "type": "object" } }] }]
    }"#;

    #[test]
    fn a_manifest_lists_blocks_and_is_checked() {
        let notes = manifest(NOTES).unwrap();
        validate(&notes, "dev.example.notes").unwrap();
        assert!(validate(&notes, "other").is_err());
        let mut bad = notes.clone();
        bad.blocks[0].methods[0].name = "view".into();
        assert!(
            validate(&bad, "dev.example.notes")
                .unwrap_err()
                .to_string()
                .contains("every block has")
        );
        let mut bad = notes.clone();
        bad.blocks[0].kind = "Board".into();
        assert!(validate(&bad, "dev.example.notes").is_err());
        let mut bad = notes.clone();
        bad.blocks.push(bad.blocks[0].clone());
        assert!(
            validate(&bad, "dev.example.notes")
                .unwrap_err()
                .to_string()
                .contains("twice")
        );
        // Fields from the old extension format are refused, not ignored.
        assert!(manifest(&NOTES.replace("\"blocks\"", "\"contributes\": {}, \"blocks\"")).is_err());
        assert!(is_package_kind("dev.example.notes/board"));
        assert!(!is_package_kind("terminal"));
        assert!(!is_package_kind("ext:a/b"));
    }

    #[test]
    fn a_kind_runs_from_its_folder_with_built_in_methods() {
        let notes = manifest(NOTES).unwrap();
        let kind = Kind {
            kind: "dev.example.notes/board".into(),
            package: notes.id.clone(),
            dir: PathBuf::from("/pkg/dev.example.notes"),
            manifest: notes.blocks[0].clone(),
        };
        assert_eq!(argv(&kind), vec!["/pkg/dev.example.notes/board"]);
        let info = kind_info(&kind);
        let names: Vec<_> = info
            .methods
            .iter()
            .map(|method| method.name.as_str())
            .collect();
        assert_eq!(names, ["new", "view", "close", "add"]);
        assert!(info.creatable);
    }

    #[test]
    fn what_a_kind_adds_is_checked() {
        let base = manifest(NOTES).unwrap();
        let check = |edit: &dyn Fn(&mut PackageKind)| {
            let mut changed = base.clone();
            edit(&mut changed.blocks[0]);
            validate(&changed, "dev.example.notes").map_err(|error| error.to_string())
        };
        assert!(check(&|kind| kind.methods[0].palette = Some("Add a note".into())).is_ok());
        assert!(check(&|kind| kind.methods[0].key = Some("mod+shift+n".into())).is_ok());
        assert!(check(&|kind| kind.methods[0].key = Some("hyper+n".into())).is_err());
        assert!(check(&|kind| {
            kind.show = PackageShow::None;
            kind.place = PackagePlace::Sidebar;
        })
        .unwrap_err()
        .contains("sidebar"));
        assert!(check(&|kind| kind.show = PackageShow::Terminal).unwrap_err().contains("terminal"));
        assert!(check(&|kind| {
            kind.show = PackageShow::None;
            kind.opens = Some(outpost_protocol::PackageOpens { extensions: vec!["note".into()], globs: vec![], priority: 80 });
        })
        .is_err());
        assert!(check(&|kind| kind.opens = Some(outpost_protocol::PackageOpens { extensions: vec!["tar.gz".into()], globs: vec![], priority: 80 })).is_ok());
        assert!(check(&|kind| kind.highlighters = vec![outpost_protocol::PackageHighlighter {
            id: "todo".into(), pattern: "TODO(".into(), scope: None, color: "keyword".into(),
        }])
        .is_err());
        assert!(check(&|kind| kind.languages = vec![outpost_protocol::PackageLanguage {
            id: "notes".into(), extensions: vec![".note".into()], filenames: vec![], maps_to: Some("markdown".into()), tokens: vec![],
        }])
        .is_ok());
        assert!(check(&|kind| kind.roles = vec!["explorer".into()]).unwrap_err().contains("reveal"));
        assert!(check(&|kind| kind.roles = vec!["sorcerer".into()]).is_err());
        assert!(check(&|kind| kind.roles = vec!["terminal".into()]).is_err());
        assert!(check(&|kind| {
            kind.roles = vec!["formatter".into()];
            kind.methods.push(outpost_protocol::PackageMethod {
                name: "format".into(), description: String::new(), input_schema: None,
                output_schema: None, palette: None, key: None,
            });
            kind.formats = vec!["zig".into()];
        })
        .is_ok());
        assert!(check(&|kind| {
            kind.roles = vec!["formatter".into()];
            kind.methods.push(outpost_protocol::PackageMethod {
                name: "format".into(), description: String::new(), input_schema: None,
                output_schema: None, palette: None, key: None,
            });
            kind.formats = vec![".zig".into()];
        })
        .is_err());
        assert!(check(&|kind| kind.formats = vec!["zig".into()]).unwrap_err().contains("formatter"));
        assert!(check(&|kind| {
            kind.roles = vec!["language".into()];
            kind.show = PackageShow::None;
            kind.methods.clear();
        })
        .unwrap_err()
        .contains("languages it serves"));
        assert!(check(&|kind| {
            kind.roles = vec!["language".into()];
            kind.show = PackageShow::None;
            kind.methods.clear();
            kind.languages = vec![outpost_protocol::PackageLanguage {
                id: "zig".into(), extensions: vec![".zig".into()], filenames: vec![], maps_to: None, tokens: vec![],
            }];
        })
        .is_ok());
        let mut viewer = base.blocks[0].clone();
        viewer.opens = Some(outpost_protocol::PackageOpens { extensions: vec!["note".into()], globs: vec![], priority: 1 });
        assert_eq!(roles_of(&viewer), ["viewer"]);
        let mut with_settings = base.clone();
        with_settings.settings = serde_json::from_value(json!([
            { "key": "ok", "title": "Ok", "type": "switch", "default": true },
            { "key": "token", "title": "Token", "type": "secret" }
        ]))
        .unwrap();
        assert!(validate(&with_settings, "dev.example.notes").is_ok());
        with_settings.settings[0].default = Some(json!("yes"));
        assert!(validate(&with_settings, "dev.example.notes").is_err());
    }

    #[test]
    fn the_example_and_official_packages_are_valid() {
        for folder in ["docs/examples/packages", "packages"] {
            let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(folder);
            let mut seen = 0;
            for entry in fs::read_dir(&dir).unwrap().flatten().filter(|entry| entry.path().is_dir()) {
                let folder = entry.file_name().to_string_lossy().into_owned();
                let manifest = read_manifest(&entry.path().join(MANIFEST)).unwrap();
                validate(&manifest, &folder).unwrap_or_else(|error| panic!("{folder}: {error:#}"));
                assert_eq!(read_themes(&entry.path(), &manifest.themes).len(), manifest.themes.len());
                seen += 1;
            }
            assert!(seen >= 2);
        }
    }
}
