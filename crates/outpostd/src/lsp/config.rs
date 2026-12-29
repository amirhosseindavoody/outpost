//! Which language servers there are: the built-in ones, what `lsp.servers` in
//! the daemon's configuration says, and those that packages add.

use super::install::{self, Source};
use anyhow::{Result, ensure};
use outpost_protocol::LspFeature;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// How long a request waits for a server unless its `timeout_ms` says otherwise.
const TIMEOUT: Duration = Duration::from_secs(3);
const TIMEOUT_RANGE_MS: std::ops::RangeInclusive<u64> = 100..=120_000;

/// A language server a package's `language` kind runs.
pub struct PackageServer {
    pub name: String,
    pub argv: Vec<String>,
    pub languages: Vec<String>,
}

/// The last resolved configuration of each workspace, with what it came from.
static RESOLVED: LazyLock<Mutex<HashMap<PathBuf, Resolved>>> = LazyLock::new(Mutex::default);
type Resolved = (Instant, Config, Config);

#[derive(Clone, PartialEq, Deserialize)]
pub struct Config {
    #[serde(default = "defaults", deserialize_with = "deserialize_servers")]
    pub(super) servers: Vec<ServerConfig>,
    #[serde(skip)]
    off: bool,
}

impl Config {
    /// No servers at all, whatever packages and projects add.
    pub fn off() -> Self {
        Self {
            servers: Vec::new(),
            off: true,
        }
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.servers.len() <= 32,
            "at most 32 language servers may be configured"
        );
        let mut names = HashSet::new();
        for server in &self.servers {
            ensure!(
                !server.name.is_empty() && !server.command.is_empty(),
                "server name and command are required"
            );
            ensure!(
                !server.name.contains('\0')
                    && !server.command.contains('\0')
                    && server
                        .path
                        .as_ref()
                        .is_none_or(|path| !path.as_os_str().is_empty()
                            && !path.as_os_str().as_encoded_bytes().contains(&0)),
                "language server configuration must not contain NUL"
            );
            ensure!(
                names.insert(&server.name),
                "language server names must be unique"
            );
            ensure!(
                server.args.iter().all(|arg| !arg.contains('\0')),
                "language server arguments must not contain NUL"
            );
            ensure!(
                server
                    .languages
                    .iter()
                    .all(|lang| !lang.is_empty() && !lang.contains('\0')),
                "language server languages must be non-empty and not contain NUL"
            );
            ensure!(
                server
                    .timeout_ms
                    .is_none_or(|timeout| TIMEOUT_RANGE_MS.contains(&timeout)),
                "language server timeout_ms must be 100 through 120000"
            );
        }
        Ok(())
    }

    /// The servers of the workspace at `root`: the configured ones, those its
    /// packages run, and what the project picks where that was allowed.
    pub fn for_workspace(self, root: &Path) -> Self {
        if self.off {
            return self;
        }
        let config = self
            .clone()
            .with_package_servers(crate::packages::language_servers(root));
        let config = super::select::for_project(config, root);
        RESOLVED
            .lock()
            .unwrap()
            .insert(root.to_owned(), (Instant::now(), self, config.clone()));
        config
    }

    /// As [`Config::for_workspace`], up to a second old: for the supervisor,
    /// which asks many times a second.
    pub(super) fn for_workspace_lately(self, root: &Path) -> Self {
        if let Some((read, base, config)) = RESOLVED.lock().unwrap().get(root)
            && read.elapsed() < Duration::from_secs(1)
            && *base == self
        {
            return config.clone();
        }
        self.for_workspace(root)
    }

    /// Adds the language servers that packages' `language` kinds run,
    /// named `<package>/<kind>`, after the configured ones.
    fn with_package_servers(mut self, servers: Vec<PackageServer>) -> Self {
        for server in servers {
            let Some((command, args)) = server.argv.split_first() else {
                continue;
            };
            if self.servers.iter().any(|known| known.name == server.name) {
                continue;
            }
            self.servers.push(ServerConfig {
                name: server.name,
                command: command.clone(),
                args: args.to_vec(),
                languages: server.languages,
                features: LspFeature::ALL.to_vec(),
                timeout_ms: None,
                enabled: true,
                path: None,
                prefer_path: false,
                commands_on_save: Vec::new(),
            });
        }
        self
    }

    pub(super) fn enabled(&self) -> impl Iterator<Item = &ServerConfig> {
        self.servers.iter().filter(|server| server.enabled)
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            servers: defaults(),
            off: false,
        }
    }
}

#[derive(Deserialize)]
struct ServerEntry {
    name: String,
    command: Option<String>,
    args: Option<Vec<String>>,
    languages: Option<Vec<String>>,
    features: Option<Vec<LspFeature>>,
    timeout_ms: Option<u64>,
    enabled: Option<bool>,
    path: Option<PathBuf>,
    #[serde(rename = "preferPath", default)]
    prefer_path: bool,
    #[serde(rename = "commandsOnSave", default)]
    commands_on_save: Vec<String>,
}

fn deserialize_servers<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<ServerConfig>, D::Error> {
    use serde::de::Error;
    let defaults = defaults();
    Vec::<ServerEntry>::deserialize(deserializer)?
        .into_iter()
        .map(|entry| {
            let default = defaults.iter().find(|cfg| cfg.name == entry.name);
            Ok(ServerConfig {
                name: entry.name,
                command: entry
                    .command
                    .or_else(|| default.map(|cfg| cfg.command.clone()))
                    .ok_or_else(|| D::Error::missing_field("command"))?,
                args: entry
                    .args
                    .or_else(|| default.map(|cfg| cfg.args.clone()))
                    .unwrap_or_default(),
                languages: entry
                    .languages
                    .or_else(|| default.map(|cfg| cfg.languages.clone()))
                    .ok_or_else(|| D::Error::missing_field("languages"))?,
                features: entry
                    .features
                    .or_else(|| default.map(|cfg| cfg.features.clone()))
                    .ok_or_else(|| D::Error::missing_field("features"))?,
                timeout_ms: entry.timeout_ms,
                enabled: entry.enabled.unwrap_or(true),
                path: entry.path,
                prefer_path: entry.prefer_path,
                commands_on_save: entry.commands_on_save,
            })
        })
        .collect()
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct ServerConfig {
    pub(super) name: String,
    pub(super) command: String,
    pub(super) args: Vec<String>,
    pub(super) languages: Vec<String>,
    pub(super) features: Vec<LspFeature>,
    pub(super) timeout_ms: Option<u64>,
    pub(super) enabled: bool,
    pub(super) path: Option<PathBuf>,
    pub(super) prefer_path: bool,
    /// Commands of the server that may run when a file is saved.
    pub(super) commands_on_save: Vec<String>,
}

impl ServerConfig {
    pub(super) fn timeout(&self) -> Duration {
        self.timeout_ms.map_or(TIMEOUT, Duration::from_millis)
    }

    pub(super) fn source(&self) -> Source {
        install::source(
            self.enabled,
            self.path.as_deref(),
            &self.command,
            built_in_command(&self.name),
            self.prefer_path,
            install::find_on_path,
        )
    }
}

fn built_in_command(name: &str) -> Option<&str> {
    match name {
        "tombi" | "ruff" | "ty" | "clangd" | "rust-analyzer" => Some(name),
        "json" => Some("light-json-lsp"),
        _ => None,
    }
}

fn defaults() -> Vec<ServerConfig> {
    use LspFeature::*;
    let navigation = [
        Diagnostics,
        Hover,
        Completion,
        SignatureHelp,
        Definition,
        References,
        Implementation,
        DocumentSymbols,
        WorkspaceSymbols,
        Rename,
        CodeActions,
    ];
    let all = [navigation.as_slice(), &[Formatting]].concat();
    [
        ("tombi", &["lsp"][..], &["toml"][..], all.clone()),
        (
            "ruff",
            &["server"][..],
            &["python"][..],
            vec![Diagnostics, CodeActions, Formatting],
        ),
        ("ty", &["server"][..], &["python"][..], navigation.to_vec()),
        ("clangd", &[][..], &["c", "cpp"][..], all.clone()),
        ("rust-analyzer", &[][..], &["rust"][..], all),
        (
            "json",
            &[][..],
            &["json", "jsonc"][..],
            vec![
                Diagnostics,
                Hover,
                Completion,
                Definition,
                DocumentSymbols,
                Formatting,
            ],
        ),
    ]
    .into_iter()
    .map(|(name, args, languages, features)| ServerConfig {
        name: name.into(),
        command: built_in_command(name).expect("built-in command").into(),
        args: args.iter().map(|arg| (*arg).into()).collect(),
        languages: languages
            .iter()
            .map(|language| (*language).into())
            .collect(),
        features,
        timeout_ms: None,
        enabled: true,
        path: None,
        prefer_path: false,
        commands_on_save: Vec::new(),
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn config(server: Value) -> Config {
        serde_json::from_value(json!({ "servers": [server] })).unwrap()
    }

    #[test]
    fn timeout_defaults_and_can_be_configured_within_range() {
        let default =
            config(json!({"name": "a", "command": "a", "languages": ["x"], "features": ["hover"]}));
        default.validate().unwrap();
        assert_eq!(default.servers[0].timeout(), TIMEOUT);

        let slow = config(
            json!({"name": "a", "command": "a", "languages": ["x"], "features": ["hover"], "timeout_ms": 20000}),
        );
        slow.validate().unwrap();
        assert_eq!(slow.servers[0].timeout(), Duration::from_secs(20));

        for bad in [0, 99, 120_001] {
            let error =
                config(json!({"name": "a", "command": "a", "languages": ["x"], "features": ["hover"], "timeout_ms": bad}))
                    .validate()
                    .unwrap_err();
            assert!(error.to_string().contains("timeout_ms"), "{error}");
        }
    }

    #[test]
    fn packages_add_language_servers_after_the_configured_ones() {
        let server = |name: &str| PackageServer {
            name: name.into(),
            argv: vec!["/pkg/zls".into(), "--stdio".into()],
            languages: vec!["zig".into()],
        };
        let config = Config::default().with_package_servers(vec![
            server("dev.zig/zls"),
            server("dev.zig/zls"),
            PackageServer { name: "dev.empty/none".into(), argv: Vec::new(), languages: vec!["x".into()] },
        ]);
        let added: Vec<_> = config.servers.iter().filter(|item| item.name.contains('/')).collect();
        assert_eq!(added.len(), 1);
        assert_eq!(added[0].command, "/pkg/zls");
        assert_eq!(added[0].args, ["--stdio"]);
        assert_eq!(added[0].languages, ["zig"]);
        assert!(added[0].enabled && added[0].features.contains(&LspFeature::Formatting));
        assert!(matches!(added[0].source(), Source::Command(_)));
        assert_eq!(config.servers.last().map(|item| item.name.as_str()), Some("dev.zig/zls"));
    }
}
