//! Settings ▸ Agents ▸ "Teach agents to use outpost": a stub skill and a
//! `SessionStart` hook in each coding agent's own folder on this host, so an
//! agent started in an outpost terminal or session knows the `outpost`
//! command. Both are stubs (see `outpost_protocol::agentguide`).
//!
//! - Claude Code: `~/.claude/skills/outpost/SKILL.md`, and a hook in
//!   `~/.claude/settings.json`.
//! - Codex, OpenCode and Pi: `~/.agents/skills/outpost/SKILL.md`; Codex also
//!   gets a hook in `~/.codex/hooks.json`.
//!
//! The settings files are the agents' own, and may hold the user's keys and
//! hooks, so: a hook goes only into an agent whose folder exists, a file that
//! isn't valid JSON is left alone, a link is followed and stays a link, the
//! file keeps its permissions, and removal takes out only outpost's hook.
//! The same layout as Rex's and nex's integrations, so the three can sit side
//! by side.

use outpost_protocol::AgentSetupEntry;
use outpost_protocol::agentguide::{HOOK_MARK, SKILL_MARK, SKILL_STUB, hook_command};
use serde_json::{Map, Value, json};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

struct Place {
    name: &'static str,
    /// The agent's own folder; the hook goes in only when it exists.
    folder: PathBuf,
    skill: PathBuf,
    hook: Option<(PathBuf, &'static str)>,
}

fn places(home: &Path) -> Vec<Place> {
    vec![
        Place {
            name: "Claude Code",
            folder: home.join(".claude"),
            skill: home.join(".claude/skills/outpost/SKILL.md"),
            hook: Some((home.join(".claude/settings.json"), "claude")),
        },
        Place {
            name: "Codex, OpenCode and Pi",
            folder: home.join(".codex"),
            skill: home.join(".agents/skills/outpost/SKILL.md"),
            hook: Some((home.join(".codex/hooks.json"), "codex")),
        },
    ]
}

pub fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
}

fn has_skill(path: &Path) -> bool {
    fs::read_to_string(path).is_ok_and(|text| text.contains(SKILL_MARK))
}

fn is_our_hook(hook: &Value) -> bool {
    hook["command"]
        .as_str()
        .is_some_and(|command| command.contains(HOOK_MARK))
}

fn has_hook(settings: &Value) -> bool {
    settings["hooks"]["SessionStart"]
        .as_array()
        .is_some_and(|entries| {
            entries.iter().any(|entry| {
                entry["hooks"]
                    .as_array()
                    .is_some_and(|hooks| hooks.iter().any(is_our_hook))
            })
        })
}

/// The file's JSON; None when it isn't there. Empty counts as `{}`.
fn read_json(path: &Path) -> Result<Option<Value>, String> {
    match fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Some(json!({}))),
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|error| {
            format!(
                "{} is not valid JSON ({error}); left it alone",
                path.display()
            )
        }),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("could not read {}: {error}", path.display())),
    }
}

/// Replaces the file the path names (through a link) with `value` at once,
/// keeping its permissions; never readable by others on the way.
fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())? + "\n";
    let target = match crate::host::canonicalize(path) {
        Ok(real) => real,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if fs::symlink_metadata(path).is_ok() {
                return Err(format!(
                    "{} is a link to a file that isn't there; left it alone",
                    path.display()
                ));
            }
            path.to_owned()
        }
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let dir = target.parent().unwrap_or(Path::new("."));
    let mode = fs::metadata(&target).ok().map(|meta| meta.permissions());
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temp = dir.join(format!(".{name}.outpost-{}", std::process::id()));
    let result = (|| -> io::Result<()> {
        use crate::host::Private;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .private()
            .open(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        if let Some(mode) = mode {
            fs::set_permissions(&temp, mode)?;
        }
        fs::rename(&temp, &target)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(format!("could not write {}: {error}", path.display()));
    }
    Ok(())
}

fn add_hook(settings: &mut Value, agent: &str) -> Result<(), String> {
    let root = settings
        .as_object_mut()
        .ok_or("its top level isn't an object")?;
    let hooks = root
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or("its \"hooks\" isn't an object")?;
    let start = hooks
        .entry("SessionStart")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or("its \"hooks.SessionStart\" isn't a list")?;
    start.push(
        json!({ "hooks": [{ "type": "command", "command": hook_command(agent), "timeout": 5 }] }),
    );
    Ok(())
}

pub fn status(home: &Path) -> Vec<AgentSetupEntry> {
    places(home)
        .into_iter()
        .map(|place| AgentSetupEntry {
            name: place.name.into(),
            present: place.folder.is_dir(),
            skill_path: place.skill.display().to_string(),
            skill: has_skill(&place.skill),
            hook_path: place
                .hook
                .as_ref()
                .map(|(file, _)| file.display().to_string()),
            hook: place.hook.as_ref().map(|(file, _)| {
                read_json(file)
                    .ok()
                    .flatten()
                    .is_some_and(|settings| has_hook(&settings))
            }),
        })
        .collect()
}

/// Adds what is missing and says what it changed. Every agent gets the skill,
/// so one installed later finds it; hooks go only into agents that are here.
pub fn install(home: &Path) -> Result<Vec<String>, String> {
    let mut changed = Vec::new();
    let mut errors = Vec::new();
    for place in places(home) {
        if !has_skill(&place.skill) {
            if fs::symlink_metadata(&place.skill).is_ok() {
                errors.push(format!(
                    "{} exists and isn't outpost's skill; left it alone",
                    place.skill.display()
                ));
            } else {
                let dir = place.skill.parent().unwrap_or(home);
                match fs::create_dir_all(dir).and_then(|()| fs::write(&place.skill, SKILL_STUB)) {
                    Ok(()) => changed.push(format!("added the skill at {}", place.skill.display())),
                    Err(error) => errors.push(format!(
                        "could not write {}: {error}",
                        place.skill.display()
                    )),
                }
            }
        }
        let Some((file, agent)) = &place.hook else {
            continue;
        };
        if !place.folder.is_dir() {
            continue;
        }
        let mut settings = match read_json(file) {
            Ok(settings) => settings.unwrap_or_else(|| json!({})),
            Err(error) => {
                errors.push(error);
                continue;
            }
        };
        if has_hook(&settings) {
            continue;
        }
        if let Err(error) = add_hook(&mut settings, agent) {
            errors.push(format!("{}: {error}; left it alone", file.display()));
            continue;
        }
        match write_json(file, &settings) {
            Ok(()) => changed.push(format!("added the session hook to {}", file.display())),
            Err(error) => errors.push(error),
        }
    }
    if errors.is_empty() {
        Ok(changed)
    } else {
        Err(errors.join("\n"))
    }
}

/// Takes out outpost's skills and hooks, and nothing else.
pub fn remove(home: &Path) -> Result<Vec<String>, String> {
    let mut changed = Vec::new();
    let mut errors = Vec::new();
    for place in places(home) {
        if has_skill(&place.skill) {
            match fs::remove_file(&place.skill) {
                Ok(()) => {
                    if let Some(dir) = place.skill.parent() {
                        let _ = fs::remove_dir(dir);
                    }
                    changed.push(format!("removed {}", place.skill.display()));
                }
                Err(error) => errors.push(format!(
                    "could not remove {}: {error}",
                    place.skill.display()
                )),
            }
        }
        let Some((file, _)) = &place.hook else {
            continue;
        };
        match read_json(file) {
            Ok(Some(mut settings)) if has_hook(&settings) => {
                if let Some(start) = settings["hooks"]["SessionStart"].as_array_mut() {
                    for entry in start.iter_mut() {
                        if let Some(hooks) = entry["hooks"].as_array_mut() {
                            hooks.retain(|hook| !is_our_hook(hook));
                        }
                    }
                    start.retain(|entry| {
                        entry["hooks"]
                            .as_array()
                            .is_none_or(|hooks| !hooks.is_empty())
                    });
                }
                match write_json(file, &settings) {
                    Ok(()) => {
                        changed.push(format!("removed the session hook from {}", file.display()))
                    }
                    Err(error) => errors.push(error),
                }
            }
            Ok(_) => {}
            Err(error) => errors.push(error),
        }
    }
    if errors.is_empty() {
        Ok(changed)
    } else {
        Err(errors.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    fn temp_home(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("outpost-agents-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(path: &Path) -> Value {
        serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn install_is_idempotent_keeps_other_settings_and_remove_undoes_it() {
        let home = temp_home("install");
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(
            home.join(".claude/settings.json"),
            r#"{"model":"opus","hooks":{"Stop":[{"hooks":[{"type":"command","command":"x"}]}]},"alpha":1}"#,
        )
        .unwrap();
        let first = install(&home).unwrap();
        // Two skills and Claude's hook; no ~/.codex, so no Codex hook.
        assert_eq!(first.len(), 3, "{first:?}");
        assert!(install(&home).unwrap().is_empty());
        let settings = read(&home.join(".claude/settings.json"));
        assert_eq!(settings["model"], "opus");
        assert_eq!(settings["alpha"], 1);
        assert_eq!(settings["hooks"]["Stop"][0]["hooks"][0]["command"], "x");
        assert!(has_hook(&settings));
        assert!(!home.join(".codex/hooks.json").exists());
        let entries = status(&home);
        assert!(entries.iter().all(|entry| entry.skill));
        assert_eq!(entries[0].hook, Some(true));
        assert!(entries[0].present && !entries[1].present);

        let removed = remove(&home).unwrap();
        assert_eq!(removed.len(), 3, "{removed:?}");
        let settings = read(&home.join(".claude/settings.json"));
        assert!(!has_hook(&settings));
        assert_eq!(settings["hooks"]["Stop"][0]["hooks"][0]["command"], "x");
        assert!(!home.join(".claude/skills/outpost").exists());
        assert!(!home.join(".agents/skills/outpost").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_gets_its_hook_when_its_folder_exists() {
        let home = temp_home("codex");
        fs::create_dir_all(home.join(".codex")).unwrap();
        install(&home).unwrap();
        let hooks = read(&home.join(".codex/hooks.json"));
        let command = hooks["hooks"]["SessionStart"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        assert!(command.contains("--agent codex"), "{command}");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn remove_keeps_the_users_hooks_in_the_same_entry() {
        let home = temp_home("mixed");
        fs::create_dir_all(home.join(".claude")).unwrap();
        let ours = hook_command("claude");
        let settings = json!({ "hooks": { "SessionStart": [
            { "hooks": [{ "type": "command", "command": "mine.sh" }, { "type": "command", "command": ours }] },
            { "hooks": [{ "type": "command", "command": ours }] }
        ] } });
        fs::write(home.join(".claude/settings.json"), settings.to_string()).unwrap();
        remove(&home).unwrap();
        let settings = read(&home.join(".claude/settings.json"));
        let start = settings["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(start.len(), 1);
        assert_eq!(start[0]["hooks"].as_array().unwrap().len(), 1);
        assert_eq!(start[0]["hooks"][0]["command"], "mine.sh");
        let _ = fs::remove_dir_all(&home);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_private_settings_file_stays_linked_and_private() {
        let home = temp_home("link");
        fs::create_dir_all(home.join("dotfiles")).unwrap();
        fs::create_dir_all(home.join(".claude")).unwrap();
        let real = home.join("dotfiles/claude.json");
        fs::write(&real, r#"{"env":{"KEY":"secret"}}"#).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        let link = home.join(".claude/settings.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        for step in [install, remove] {
            step(&home).unwrap();
            assert!(
                fs::symlink_metadata(&link)
                    .unwrap()
                    .file_type()
                    .is_symlink()
            );
            assert_eq!(
                fs::metadata(&real).unwrap().permissions().mode() & 0o777,
                0o600
            );
            assert_eq!(read(&real)["env"]["KEY"], "secret");
        }
        let _ = fs::remove_dir_all(&home);
    }

    #[cfg(unix)]
    #[test]
    fn bad_json_and_dangling_links_are_left_alone() {
        let home = temp_home("bad");
        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(home.join(".claude/settings.json"), "{ not json").unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        std::os::unix::fs::symlink(home.join("gone.json"), home.join(".codex/hooks.json")).unwrap();
        let error = install(&home).unwrap_err();
        assert!(error.contains("not valid JSON"), "{error}");
        assert_eq!(
            fs::read_to_string(home.join(".claude/settings.json")).unwrap(),
            "{ not json"
        );
        assert!(!home.join("gone.json").exists());
        // The skills still went in.
        assert!(status(&home).iter().all(|entry| entry.skill));
        let _ = fs::remove_dir_all(&home);
    }
}
