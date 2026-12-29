//! The official packages: `packages/<id>/` holds each one, and
//! `packages/official.json` is the list outpost offers. An entry names the
//! commit its files are read at and their digest, so changing a package
//! changes nothing for users until the list says so.

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::process::Command;

const LIST: &str = "packages/official.json";
const URL: &str = "https://github.com/amirhosseindavoody/outpost";

fn digest(dir: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    outpost_protocol::digest::package_bytes(dir, &mut |bytes| hash.update(bytes))?;
    Ok(hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

fn git(root: &Path, args: &[&str]) -> Result<String> {
    let output = Command::new("git").args(args).current_dir(root).output()?;
    ensure!(output.status.success(), "git {}: {}", args[0], String::from_utf8_lossy(&output.stderr).trim());
    Ok(String::from_utf8(output.stdout)?.trim().to_owned())
}

/// Checks the list against the folders; with `update`, first lists every
/// package whose version changed, at the commit that last touched it.
pub fn check(root: &Path, update: bool) -> Result<bool> {
    let text = fs::read_to_string(root.join(LIST)).unwrap_or_else(|_| r#"{"packages":[]}"#.into());
    let list: Value = serde_json::from_str(&text).with_context(|| format!("read {LIST}"))?;
    let listed: Vec<Value> = list["packages"].as_array().cloned().unwrap_or_default();
    let mut entries = Vec::new();
    let mut problems = Vec::new();
    let mut folders: Vec<_> = fs::read_dir(root.join("packages"))?
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    folders.sort();
    for id in &folders {
        let path = format!("packages/{id}");
        let dir = root.join(&path);
        let manifest: Value = serde_json::from_str(&fs::read_to_string(dir.join("outpost.json"))?)
            .with_context(|| format!("read {path}/outpost.json"))?;
        ensure!(manifest["id"] == id.as_str(), "{path} is named {}", manifest["id"]);
        let sha256 = digest(&dir)?;
        let entry = listed.iter().find(|entry| entry["id"] == id.as_str());
        match entry {
            Some(entry) if entry["version"] == manifest["version"] => {
                if entry["sha256"] != sha256.as_str() {
                    problems.push(format!("{id} changed; raise its version, commit, and run cargo xtask packages --update"));
                }
                entries.push(entry.clone());
            }
            _ if update => {
                if !git(root, &["status", "--porcelain", "--", &path])?.is_empty() {
                    bail!("{path} has changes that aren't committed; the list names a commit");
                }
                entries.push(json!({
                    "id": id,
                    "name": manifest["name"],
                    "version": manifest["version"],
                    "description": manifest["description"],
                    "url": URL,
                    "path": path,
                    "commit": git(root, &["log", "-1", "--format=%H", "--", &path])?,
                    "sha256": sha256,
                }));
            }
            // Users keep what the list names until it is updated.
            Some(entry) => {
                println!("{id} {} is not offered yet; the list has {}", manifest["version"], entry["version"]);
                entries.push(entry.clone());
            }
            None => println!("{id} is not in the list yet"),
        }
    }
    for entry in &listed {
        if !folders.iter().any(|id| entry["id"] == id.as_str()) {
            problems.push(format!("the list has {}, which has no folder", entry["id"]));
        }
    }
    if update {
        let text = serde_json::to_string_pretty(&json!({ "outpost": 1, "packages": entries }))?;
        fs::write(root.join(LIST), text + "\n")?;
    }
    for problem in &problems {
        println!("{problem}");
    }
    println!("{} official packages", folders.len());
    Ok(problems.is_empty())
}
