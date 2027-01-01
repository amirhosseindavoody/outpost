//! Which agents can run on this host and how to get the ones that can't.
//!
//! Outpost installs an agent only when its user presses Install. GitHub
//! Copilot is one program with a known checksum, so outpost downloads it into
//! its own folder, as it does language servers. The others come as npm
//! packages with many parts; for those outpost shows the command and runs it
//! in a terminal.

#![allow(clippy::disallowed_methods, reason = "keeps choices in the state folder")]

use super::{file_name, resolve_backend};
use crate::lsp::install::agent_programs as programs;
use crate::shell::{AgentConfig, Config};
use anyhow::{Context, Result, ensure};
use outpost_protocol::{AgentEntry, AgentOptionRole, AgentState, LspInstallStage};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

struct Known {
    command: &'static str,
    /// Names the same program had before.
    before: &'static [&'static str],
    /// The npm package that has it.
    package: &'static str,
}

const KNOWN: &[Known] = &[
    Known {
        command: "copilot",
        before: &[],
        package: "@github/copilot",
    },
    Known {
        command: "claude",
        before: &[],
        package: "@anthropic-ai/claude-code",
    },
    Known {
        command: "claude-agent-acp",
        before: &["claude-code-acp"],
        package: "@agentclientprotocol/claude-agent-acp",
    },
    Known {
        command: "codex",
        before: &[],
        package: "@openai/codex",
    },
    Known {
        command: "codex-acp",
        before: &[],
        package: "@agentclientprotocol/codex-acp",
    },
    Known {
        command: "gemini",
        before: &[],
        package: "@google/gemini-cli",
    },
    Known {
        command: "opencode",
        before: &[],
        package: "opencode-ai",
    },
];

fn known(command: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|known| known.command == command)
}

/// The program that runs for a configured command: outpost's own copy, then
/// the one on PATH, then one with an older name.
pub(super) fn find(command: &str, path: Option<&OsStr>, cwd: &Path) -> Option<PathBuf> {
    if command.is_empty() || command.contains('\0') {
        return None;
    }
    if command.contains(std::path::is_separator) {
        return crate::host::program(&cwd.join(command));
    }
    if let Some(own) = programs::installed(command) {
        return Some(own);
    }
    let on_path = |name: &str| {
        std::env::split_paths(path?).find_map(|dir| crate::host::program(&cwd.join(dir).join(name)))
    };
    on_path(command).or_else(|| {
        known(command)?
            .before
            .iter()
            .find_map(|name| on_path(name))
    })
}

/// How to start `command`. When nothing is found it stays as it is, and
/// starting it says so.
pub(super) fn program(command: &str, env: &[(String, String)], cwd: &Path) -> String {
    find(command, path_of(env).as_deref(), cwd)
        .and_then(|path| path.to_str().map(str::to_owned))
        .unwrap_or_else(|| command.to_owned())
}

/// Whether that program is outpost's own copy. It stays at the version
/// outpost pinned, so it must not update itself.
pub(super) fn is_own(program: &str) -> bool {
    programs::installed("copilot").is_some_and(|own| own == Path::new(program))
}

pub(super) fn path_of(env: &[(String, String)]) -> Option<std::ffi::OsString> {
    env.iter()
        .rev()
        .find(|(name, _)| name == "PATH")
        .map(|(_, value)| value.into())
        .or_else(|| std::env::var_os("PATH"))
}

pub(super) fn entries(config: &Config, env: &[(String, String)], cwd: &Path) -> Vec<AgentEntry> {
    let path = path_of(env);
    config
        .agents
        .iter()
        .map(|agent| entry(agent, path.as_deref(), cwd))
        .collect()
}

fn entry(agent: &AgentConfig, path: Option<&OsStr>, cwd: &Path) -> AgentEntry {
    let program = find(&agent.command, path, cwd);
    let install = programs::version(&agent.command);
    let status = install.and_then(|_| programs::status(&agent.command));
    let installing = status.as_ref().is_some_and(|status| {
        !matches!(
            status.stage,
            LspInstallStage::Ready | LspInstallStage::Failed
        )
    });
    let missing = program.is_none();
    AgentEntry {
        name: agent.name.clone(),
        command: agent.command.clone(),
        backend: resolve_backend(agent, None),
        models: agent.models.clone(),
        state: match program {
            _ if installing => AgentState::Installing,
            Some(_) => AgentState::Ready,
            None => AgentState::Missing,
        },
        needs_trust: needs_trust(&agent.command),
        managed: programs::installed(&agent.command).is_some(),
        program: program.map(|path| crate::host::lossy(&path)),
        install: install.map(str::to_owned),
        install_command: if missing && install.is_none() {
            install_command(&agent.command)
        } else {
            Vec::new()
        },
        error: status.and_then(|status| status.error).filter(|_| missing),
    }
}

fn install_command(command: &str) -> Vec<String> {
    known(command).map_or_else(Vec::new, |known| {
        ["npm", "install", "--global", known.package]
            .map(str::to_owned)
            .to_vec()
    })
}

fn configured<'a>(config: &'a Config, name: &str) -> Result<&'a AgentConfig> {
    config
        .agents
        .iter()
        .find(|agent| agent.name == name)
        .with_context(|| format!("unknown configured agent {name}"))
}

pub(super) fn install(config: &Config, name: &str) -> Result<()> {
    let agent = configured(config, name)?;
    ensure!(
        programs::version(&agent.command).is_some(),
        "outpost can't install {name} on this host"
    );
    programs::install(&agent.command)
}

pub(super) fn remove(config: &Config, name: &str) -> Result<()> {
    programs::remove(&configured(config, name)?.command)
}

/// The command that installs the agent, to run in a terminal.
pub(super) fn terminal_install(config: &Config, name: &str) -> Result<Vec<String>> {
    let command = install_command(&configured(config, name)?.command);
    ensure!(
        !command.is_empty(),
        "outpost doesn't know how to install {name}"
    );
    Ok(command)
}

/// The model and effort last chosen for an agent, which its next session gets.
#[derive(Default, Serialize, Deserialize)]
struct Choices(BTreeMap<String, BTreeMap<String, String>>);

static CHOICES: Mutex<()> = Mutex::new(());

fn role_key(role: AgentOptionRole) -> Option<&'static str> {
    // A mode or a permission that reaches further must be chosen each time.
    match role {
        AgentOptionRole::Model => Some("model"),
        AgentOptionRole::Effort => Some("effort"),
        _ => None,
    }
}

fn read_choices(dir: &Path) -> Choices {
    std::fs::read(dir.join("choices.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// `dir` is the folder that has the sessions.
pub(super) fn remember(dir: &Path, agent: &str, role: AgentOptionRole, value: &str) {
    let Some(key) = role_key(role) else { return };
    let _guard = super::process::lock(&CHOICES);
    let mut choices = read_choices(dir);
    choices
        .0
        .entry(agent.to_owned())
        .or_default()
        .insert(key.to_owned(), value.to_owned());
    let temporary = dir.join("choices.json.tmp");
    if let Ok(text) = serde_json::to_vec(&choices)
        && std::fs::write(&temporary, text).is_ok()
    {
        let _ = std::fs::rename(temporary, dir.join("choices.json"));
    }
}

pub(super) fn remembered(dir: &Path, agent: &str, role: AgentOptionRole) -> Option<String> {
    read_choices(dir).0.get(agent)?.get(role_key(role)?).cloned()
}

/// Copilot says what is wrong with an untrusted folder only in words of its
/// own, so outpost asks first.
pub(super) fn needs_trust(program: &str) -> bool {
    file_name(program) == "copilot"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_is_found_by_its_name_or_the_one_it_had() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        let name = if cfg!(windows) {
            "claude-code-acp.exe"
        } else {
            "claude-code-acp"
        };
        let old = bin.join(name);
        std::fs::write(&old, "#!/bin/sh\n").unwrap();
        crate::host::make_program(&old).unwrap();
        let config = crate::shell::ConfigState::parse("{}").unwrap();
        let env = [("PATH".to_owned(), bin.to_str().unwrap().to_owned())];
        let entries = entries(&config, &env, temp.path());
        let of = |command: &str| entries.iter().find(|entry| entry.command == command).unwrap();

        assert_eq!(of("claude-agent-acp").state, AgentState::Ready);
        assert!(of("claude-agent-acp").install_command.is_empty());
        let gemini = of("gemini");
        assert_eq!(gemini.state, AgentState::Missing);
        assert_eq!(gemini.install_command.last().unwrap(), "@google/gemini-cli");
        assert!(gemini.install.is_none());
        assert!(of("cursor-agent").install_command.is_empty());
    }

    #[test]
    fn the_last_model_is_remembered_and_a_mode_is_not() {
        let temp = tempfile::tempdir().unwrap();
        remember(temp.path(), "A", AgentOptionRole::Model, "m1");
        remember(temp.path(), "A", AgentOptionRole::Mode, "autopilot");
        let of = |role| remembered(temp.path(), "A", role);
        assert_eq!(of(AgentOptionRole::Model).as_deref(), Some("m1"));
        assert_eq!(of(AgentOptionRole::Mode), None);
    }
}
