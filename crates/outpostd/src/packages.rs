//! Packages: folders whose `outpost.json` lists block kinds, and nothing
//! else. A package lives in `<config dir>/packages/<id>/` (every workspace)
//! or `<workspace>/.outpost/packages/<id>/` (that workspace, once it is
//! trusted). Each block kind becomes `<package id>/<kind>` in the block
//! registry, and its instances run as programs on this host (see
//! runtime.rs).

use anyhow::{Context, Result, ensure};
use outpost_protocol::{BlockKindInfo, BlockMethod};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

const MANIFEST: &str = "outpost.json";
const MANIFEST_LIMIT: u64 = 1024 * 1024;
const MAX_KINDS: usize = 32;
const MAX_METHODS: usize = 64;

/// How a block of a kind shows itself: a view it pushes, or nothing (a
/// service that runs in the background).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Show {
    View,
    None,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Method {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: Option<Value>,
    #[serde(default)]
    pub output_schema: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KindManifest {
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: Option<String>,
    pub show: Show,
    pub run: Vec<String>,
    #[serde(default)]
    pub methods: Vec<Method>,
    /// Event topics (see bus.rs) the block gets as `event` lines from its start.
    #[serde(default)]
    pub subscribe: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub outpost: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub requires: Vec<String>,
    pub blocks: Vec<KindManifest>,
}

/// A package found on this host, with where it came from and what's wrong
/// with it, if anything.
#[derive(Debug, Clone)]
pub struct Package {
    pub dir: PathBuf,
    pub workspace: bool,
    pub manifest: Option<Manifest>,
    pub error: Option<String>,
    /// Requirements this host can't meet; its blocks don't run while any is.
    pub missing: Vec<String>,
}

/// One block kind of a package, ready to run.
#[derive(Debug, Clone)]
pub struct Kind {
    /// `<package id>/<kind>`.
    pub kind: String,
    pub package: String,
    pub dir: PathBuf,
    pub manifest: KindManifest,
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

/// Checks a manifest read from `dir`, whose folder name must be its id.
pub fn validate(manifest: &Manifest, folder: &str) -> Result<()> {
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
            crate::extensions::valid_requirement(requirement),
            "requirement {requirement:?} isn't protocol:<n>, program:<name>, os:<name> or client:<feature>"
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
            valid_kind(&block.kind),
            "block kind {:?} isn't lowercase letters, digits and -",
            block.kind
        );
        ensure!(
            manifest.blocks[..index]
                .iter()
                .all(|other| other.kind != block.kind),
            "block kind {} is listed twice",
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
    }
    Ok(())
}

fn read_manifest(path: &Path) -> Result<Manifest> {
    let meta = fs::metadata(path).with_context(|| format!("no {MANIFEST}"))?;
    ensure!(meta.len() <= MANIFEST_LIMIT, "{MANIFEST} is over 1 MiB");
    let text = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&text)?)
}

fn scan(dir: &Path, workspace: bool, out: &mut Vec<Package>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let folder = entry.file_name().to_string_lossy().into_owned();
        let (manifest, error) = match read_manifest(&path.join(MANIFEST))
            .and_then(|manifest| validate(&manifest, &folder).map(|()| manifest))
        {
            Ok(manifest) => (Some(manifest), None),
            Err(error) => (None, Some(format!("{error:#}"))),
        };
        let missing = manifest
            .as_ref()
            .map(|manifest| {
                manifest
                    .requires
                    .iter()
                    .filter(|requirement| !crate::extensions::daemon_meets(requirement))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        out.push(Package {
            dir: path,
            workspace,
            manifest,
            error,
            missing,
        });
    }
}

/// Every package of this host and, when it is trusted, of the workspace. A
/// workspace package hides a user package with the same id.
pub fn list(root: &Path) -> Vec<Package> {
    let mut found = Vec::new();
    if crate::trust::is_trusted(root) {
        scan(&root.join(".outpost/packages"), true, &mut found);
    }
    if let Some(config) = crate::shell::config_dir() {
        scan(&config.join("packages"), false, &mut found);
    }
    let mut seen = std::collections::BTreeSet::new();
    found.retain(|package| {
        let id = package
            .manifest
            .as_ref()
            .map(|manifest| manifest.id.clone())
            .unwrap_or_else(|| package.dir.to_string_lossy().into_owned());
        seen.insert(id)
    });
    found
}

/// Every package as `package_list` reports it.
pub fn infos(root: &Path) -> Vec<outpost_protocol::PackageInfo> {
    list(root)
        .into_iter()
        .map(|package| {
            let folder = package
                .dir
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let (id, name, version, description, kinds) = match &package.manifest {
                Some(manifest) => (
                    manifest.id.clone(),
                    manifest.name.clone(),
                    manifest.version.clone(),
                    manifest.description.clone(),
                    manifest
                        .blocks
                        .iter()
                        .map(|block| format!("{}/{}", manifest.id, block.kind))
                        .collect(),
                ),
                None => (
                    folder.clone(),
                    folder,
                    String::new(),
                    String::new(),
                    Vec::new(),
                ),
            };
            outpost_protocol::PackageInfo {
                id,
                name,
                version,
                description,
                source: if package.workspace {
                    "workspace"
                } else {
                    "user"
                }
                .into(),
                path: package.dir.to_string_lossy().into_owned(),
                kinds,
                error: package.error,
                missing: package.missing,
            }
        })
        .collect()
}

/// The kinds of the packages that can run here.
pub fn kinds(root: &Path) -> Vec<Kind> {
    let mut out = Vec::new();
    for package in list(root) {
        let Some(manifest) = package.manifest else {
            continue;
        };
        if !package.missing.is_empty() {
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
/// methods its manifest declares.
pub fn kind_info(kind: &Kind) -> BlockKindInfo {
    let mut methods = vec![
        BlockMethod {
            name: "new".into(),
            description: format!("Starts a {} block.", kind.manifest.title),
            input_schema: object(
                json!({
                    "params": { "type": "object", "description": "Passed to the block's program in start." },
                    "show": { "type": "boolean", "description": "Shows the block in the workspace's window." },
                    "beside": { "type": "string", "description": "A block to open it beside." }
                }),
                &[],
            ),
            output_schema: object(json!({ "id": { "type": "string" } }), &["id"]),
        },
        BlockMethod {
            name: "view".into(),
            description: "The view the block pushed last, its title and activity.".into(),
            input_schema: object(json!({}), &[]),
            output_schema: json!({ "type": "object" }),
        },
        BlockMethod {
            name: "close".into(),
            description: "Stops the block's program.".into(),
            input_schema: object(json!({}), &[]),
            output_schema: object(json!({ "closed": { "type": "boolean" } }), &["closed"]),
        },
    ];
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
        creatable: true,
        methods,
        window: false,
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(text: &str) -> Result<Manifest> {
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
}
