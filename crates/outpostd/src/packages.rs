//! Packages: folders whose `outpost.json` lists block kinds, and nothing
//! else. A package lives in `<config dir>/packages/<id>/` (every workspace)
//! or `<workspace>/.outpost/packages/<id>/` (that workspace, once it is
//! trusted). Each block kind becomes `<package id>/<kind>` in the block
//! registry, and its instances run as programs on this host (see
//! runtime.rs). Packages are turned on or off per workspace, can be
//! installed from Git, and have settings and secrets kept in a file only
//! the daemon's user can read.

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    BlockKindInfo, BlockMethod, PackageKind, PackageManifest, PackagePlace, PackageSetting,
    PackageShow,
};
use regex::Regex;
use serde::Deserialize;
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
const MAX_KINDS: usize = 32;
const MAX_METHODS: usize = 64;
const MAX_SETTINGS: usize = 64;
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

fn valid_package_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_'))
        && !id.contains("..")
}

fn valid_kind(kind: &str) -> bool {
    !kind.is_empty()
        && kind.len() <= 32
        && kind.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && kind
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn valid_method(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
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

fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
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

/// Checks a manifest read from `dir`, whose folder name must be its id.
pub fn validate(manifest: &PackageManifest, folder: &str) -> Result<()> {
    ensure!(manifest.outpost == 2, "outpost must be 2");
    ensure!(
        valid_package_id(&manifest.id),
        "id {:?} is not a package id",
        manifest.id
    );
    ensure!(
        manifest.id == folder,
        "id {} doesn't match its folder {folder}",
        manifest.id
    );
    ensure!(
        manifest.name.len() <= 200
            && manifest.version.len() <= 64
            && manifest.description.len() <= 2000,
        "name, version or description is too long"
    );
    for requirement in &manifest.requires {
        ensure!(
            valid_requirement(requirement),
            "requirement {requirement:?} isn't protocol:<n>, program:<name>, os:<name> or client:<feature>"
        );
    }
    ensure!(
        manifest.settings.len() <= MAX_SETTINGS,
        "a package has at most {MAX_SETTINGS} settings"
    );
    for (index, setting) in manifest.settings.iter().enumerate() {
        validate_setting(setting)?;
        ensure!(
            manifest.settings[..index]
                .iter()
                .all(|other| other.key != setting.key),
            "setting {} is listed twice",
            setting.key
        );
    }
    ensure!(
        !manifest.blocks.is_empty(),
        "a package lists at least one block"
    );
    ensure!(
        manifest.blocks.len() <= MAX_KINDS,
        "a package lists at most {MAX_KINDS} blocks"
    );
    for (index, block) in manifest.blocks.iter().enumerate() {
        ensure!(
            manifest.blocks[..index]
                .iter()
                .all(|other| other.kind != block.kind),
            "block kind {} is listed twice",
            block.kind
        );
        validate_kind(block)?;
    }
    Ok(())
}

fn validate_setting(setting: &PackageSetting) -> Result<()> {
    ensure!(
        valid_setting_key(&setting.key),
        "setting key {:?} must be letters, digits and _",
        setting.key
    );
    ensure!(
        !setting.title.is_empty() && setting.title.len() <= 200 && setting.description.len() <= 2000,
        "setting {} needs a short title",
        setting.key
    );
    match (setting.kind.as_str(), &setting.default) {
        ("text", None | Some(Value::String(_))) | ("switch", None | Some(Value::Bool(_))) => {}
        ("secret", None) => {}
        ("secret", Some(_)) => bail!("secret setting {} can't have a default", setting.key),
        ("text" | "switch", Some(_)) => bail!(
            "setting {}'s default doesn't fit its type",
            setting.key
        ),
        (other, _) => bail!(
            "setting {} has type {other:?}; use text, switch or secret",
            setting.key
        ),
    }
    Ok(())
}

fn validate_kind(block: &PackageKind) -> Result<()> {
    ensure!(
        valid_kind(&block.kind),
        "block kind {:?} isn't lowercase letters, digits and -",
        block.kind
    );
    ensure!(
        !block.title.is_empty() && block.title.len() <= 200,
        "block {} needs a short title",
        block.kind
    );
    ensure!(
        !block.run.is_empty() && block.run.len() <= 64,
        "block {} needs run, a program and its arguments",
        block.kind
    );
    ensure!(
        block
            .run
            .iter()
            .all(|arg| !arg.contains('\0') && arg.len() <= 4096),
        "block {}'s run has a bad argument",
        block.kind
    );
    ensure!(
        block.methods.len() <= MAX_METHODS,
        "block {} has too many methods",
        block.kind
    );
    if block.place == PackagePlace::Sidebar {
        ensure!(
            block.show == PackageShow::View,
            "block {} shows in the sidebar, so it must show a view",
            block.kind
        );
    }
    if block.autostart {
        ensure!(
            block.show != PackageShow::Terminal,
            "block {} starts with the workspace, so it can't be a terminal",
            block.kind
        );
    }
    if block.show == PackageShow::Terminal {
        ensure!(
            block.methods.is_empty() && block.subscribe.is_empty(),
            "block {} runs in a terminal; it has no methods or subscriptions",
            block.kind
        );
    }
    if let Some(opens) = &block.opens {
        ensure!(
            block.show != PackageShow::None && block.place == PackagePlace::Dock,
            "block {} opens files, so it must show in the dock",
            block.kind
        );
        ensure!(
            !opens.extensions.is_empty() || !opens.globs.is_empty(),
            "block {}'s opens needs extensions or globs",
            block.kind
        );
        ensure!(
            (-1000..=1000).contains(&opens.priority),
            "block {}'s opens priority is -1000 to 1000",
            block.kind
        );
        for ext in &opens.extensions {
            ensure!(
                (1..=32).contains(&ext.len()) && ext.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric())),
                "block {} opens extension {ext:?}, which isn't like csv or tar.gz",
                block.kind
            );
        }
        for glob in &opens.globs {
            ensure!(
                !glob.is_empty() && glob.len() <= 256 && !glob.contains('\0'),
                "block {} has a bad glob",
                block.kind
            );
        }
    }
    for topic in &block.subscribe {
        ensure!(
            crate::bus::valid_topic(topic),
            "block {} subscribes to {topic:?}, which isn't a topic",
            block.kind
        );
    }
    for (at, method) in block.methods.iter().enumerate() {
        ensure!(
            valid_method(&method.name),
            "block {} has a method named {:?}",
            block.kind,
            method.name
        );
        ensure!(
            method.name != "new" && !BUILT_IN_METHODS.contains(&method.name.as_str()),
            "block {}: {} is a method every block has",
            block.kind,
            method.name
        );
        ensure!(
            block.methods[..at]
                .iter()
                .all(|other| other.name != method.name),
            "block {} lists {} twice",
            block.kind,
            method.name
        );
        if let Some(title) = &method.palette {
            ensure!(
                !title.is_empty() && title.len() <= 200,
                "{}.{}'s palette title must be short",
                block.kind,
                method.name
            );
        }
        if let Some(key) = &method.key {
            ensure!(
                valid_key(key),
                "{}.{}'s key {key:?} isn't like mod+shift+n or f6",
                block.kind,
                method.name
            );
        }
        for schema in [&method.input_schema, &method.output_schema]
            .into_iter()
            .flatten()
        {
            ensure!(
                schema.is_object(),
                "{}.{}'s schemas must be objects",
                block.kind,
                method.name
            );
        }
    }
    for (at, role) in block.roles.iter().enumerate() {
        let Some((_, needs)) = outpost_protocol::ROLES.iter().find(|(name, _)| name == role) else {
            bail!(
                "block {} lists role {role:?}; roles are {}",
                block.kind,
                outpost_protocol::ROLES.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(", ")
            );
        };
        ensure!(
            !matches!(role.as_str(), "agent" | "terminal"),
            "block {}: the {role} role is the built-in kinds'",
            block.kind
        );
        ensure!(
            block.roles[..at].iter().all(|other| other != role),
            "block {} lists role {role} twice",
            block.kind
        );
        for method in *needs {
            ensure!(
                block.methods.iter().any(|item| item.name == *method),
                "block {} fills the {role} role, so it needs a {method} method",
                block.kind
            );
        }
    }
    let formatter = block.roles.iter().any(|role| role == "formatter");
    ensure!(
        formatter == !block.formats.is_empty(),
        "block {}: a formatter lists the extensions it formats in formats, and only a formatter has formats",
        block.kind
    );
    ensure!(
        block.formats.len() <= 32
            && block
                .formats
                .iter()
                .all(|ext| valid_extension(&format!(".{ext}"))),
        "block {}: formats are up to 32 extensions without the dot, such as \"zig\"",
        block.kind
    );
    if block.roles.iter().any(|role| role == "language") {
        ensure!(
            block.show == PackageShow::None && !block.autostart && block.methods.is_empty(),
            "block {}: a language server shows none, has no methods and isn't autostarted; the lsp block runs it",
            block.kind
        );
        ensure!(
            !block.languages.is_empty(),
            "block {}: a language server lists the languages it serves",
            block.kind
        );
    }
    for language in &block.languages {
        ensure!(
            valid_id(&language.id),
            "language id {:?} must match [a-z0-9.-]",
            language.id
        );
        ensure!(
            !language.extensions.is_empty() || !language.filenames.is_empty(),
            "language {} needs an extension or a file name",
            language.id
        );
        ensure!(
            language.extensions.iter().all(|ext| valid_extension(ext)),
            "language {} extensions look like .ext",
            language.id
        );
        ensure!(
            language.filenames.iter().all(|name| valid_filename(name)),
            "language {} has a bad file name",
            language.id
        );
        if let Some(maps_to) = &language.maps_to {
            ensure!(
                valid_id(maps_to),
                "language {} mapsTo must match [a-z0-9.-]",
                language.id
            );
        }
    }
    for highlighter in &block.highlighters {
        ensure!(
            valid_id(&highlighter.id),
            "highlighter id {:?} must match [a-z0-9.-]",
            highlighter.id
        );
        ensure!(
            !highlighter.pattern.is_empty() && highlighter.pattern.len() <= 1024,
            "highlighter {} pattern must be 1 to 1024 characters",
            highlighter.id
        );
        if let Err(error) = Regex::new(&highlighter.pattern) {
            bail!("highlighter {} pattern: {error}", highlighter.id);
        }
        if let Some(scope) = &highlighter.scope {
            ensure!(
                !scope.is_empty() && !scope.contains('\0') && scope.len() <= 1024,
                "highlighter {} scope must be a glob",
                highlighter.id
            );
        }
        ensure!(
            valid_color(&highlighter.color),
            "highlighter {} color must be a theme token or #rrggbb",
            highlighter.id
        );
    }
    Ok(())
}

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
                    installed_from: package.installed_from,
                    error: package.error,
                    missing: package.missing,
                },
            }
        })
        .collect()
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
    find_package(root, id).or_else(|error| {
        // A package whose manifest is broken can still be turned off.
        list(root)
            .into_iter()
            .find(|package| package_id(package) == id)
            .map(|package| (package, PackageManifest {
                outpost: 2, id: id.into(), name: String::new(), version: String::new(),
                description: String::new(), requires: Vec::new(), settings: Vec::new(), blocks: Vec::new(),
            }))
            .ok_or(error)
    })?;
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

/// Clones a package into the user packages folder and turns it on for this
/// workspace. It runs in every workspace of this daemon, like any user
/// package, so clients ask before they call this.
pub fn install(root: &Path, url: &str, git_ref: Option<&str>, update: bool) -> Result<String> {
    ensure!(
        valid_git_url(url),
        "use an https, ssh or user@host:path Git URL"
    );
    if let Some(name) = git_ref {
        ensure!(valid_git_ref(name), "{name} is not a branch or tag name");
    }
    let roots = roots()?;
    fs::create_dir_all(&roots.user_dir)?;
    let staging = roots.user_dir.join(format!(
        ".install-{}-{}",
        std::process::id(),
        crate::agent::now_ms()
    ));
    let result = install_into(&roots, &staging, url, git_ref, update);
    let _ = fs::remove_dir_all(&staging);
    let id = result?;
    let _guard = lock();
    write_enabled(&roots.state_path, root, &id, true)?;
    Ok(id)
}

fn install_into(
    roots: &Roots,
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
    let manifest = read_manifest(&staging.join(MANIFEST))
        .map_err(|error| anyhow::anyhow!("{url} has no outpost package: {error:#}"))?;
    validate(&manifest, &manifest.id.clone())
        .map_err(|error| anyhow::anyhow!("{} is not a valid package: {error:#}", manifest.id))?;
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
            "a package named {} is already installed{}",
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

/// Removes a user package that was installed from a URL, and its settings.
pub fn uninstall(id: &str) -> Result<()> {
    ensure!(valid_package_id(id), "invalid package id");
    let _guard = lock();
    let roots = roots()?;
    let dir = roots.user_dir.join(id);
    let meta = fs::symlink_metadata(&dir).with_context(|| format!("{id} is not installed"))?;
    ensure!(
        meta.is_dir() && !meta.file_type().is_symlink(),
        "{id} is not an installed package"
    );
    ensure!(
        read_install_record(&dir).is_some(),
        "{id} was not installed from a URL; remove its folder by hand"
    );
    fs::remove_dir_all(&dir)?;
    let _ = fs::remove_file(settings_path(&roots.settings_dir, id));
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

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn temp_tree() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "outpost-packages-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        path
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
            id: "notes".into(), extensions: vec![".note".into()], filenames: vec![], maps_to: Some("markdown".into()),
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
                id: "zig".into(), extensions: vec![".zig".into()], filenames: vec![], maps_to: None,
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
    fn installs_from_git_and_refuses_a_second_install_without_update() {
        let dir = temp_tree();
        let roots = Roots {
            user_dir: dir.join("packages"),
            state_path: dir.join("package-state.json"),
            settings_dir: dir.join("package-settings"),
        };
        fs::create_dir_all(&roots.user_dir).unwrap();
        let source = dir.join("source");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join(MANIFEST), NOTES.replace("dev.example.notes", "me.hello")).unwrap();
        git(&source, &["init", "-q"]);
        git(&source, &["add", "."]);
        git(&source, &["commit", "-qm", "one"]);
        let url = source.to_string_lossy().into_owned();
        let staging = roots.user_dir.join(".install-test");
        assert_eq!(install_into(&roots, &staging, &url, None, false).unwrap(), "me.hello");
        let installed = roots.user_dir.join("me.hello");
        assert!(installed.join(MANIFEST).is_file());
        assert!(!installed.join(".git").exists());
        assert_eq!(read_install_record(&installed).unwrap().url, url);
        let error = install_into(&roots, &staging, &url, None, false).unwrap_err().to_string();
        assert!(error.contains("already installed"), "{error}");
        let _ = fs::remove_dir_all(&staging);
        install_into(&roots, &staging, &url, None, true).unwrap();
        // Settings are written for the daemon's user only.
        write_private(&settings_path(&roots.settings_dir, "me.hello"), b"{}").unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(settings_path(&roots.settings_dir, "me.hello"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
        assert!(!valid_git_url("file:///tmp/x") && valid_git_url("https://example.com/a.git"));
        let _ = fs::remove_dir_all(&dir);
    }


    #[test]
    fn the_example_packages_are_valid() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/examples/packages");
        let mut seen = 0;
        for entry in fs::read_dir(&dir).unwrap().flatten() {
            let folder = entry.file_name().to_string_lossy().into_owned();
            let manifest = read_manifest(&entry.path().join(MANIFEST)).unwrap();
            validate(&manifest, &folder).unwrap_or_else(|error| panic!("{folder}: {error:#}"));
            seen += 1;
        }
        assert!(seen >= 2);
    }
}
