//! Language server processes live on the daemon and are shared per workspace root.

mod install;
mod lifecycle;
mod manifest;

use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
pub use install::WorkspaceInstalls;
use install::{InstallError, Launch, Source};
use lifecycle::Restarts;
pub use lifecycle::{Pool, WorkspaceServers};
use outpost_protocol::{
    LspDiagnosticReport, LspFeature, LspInstallStage, LspLogEntry, LspPosition, LspServerAction,
    LspServerInfo, LspServerResult, LspServerState, Response,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const FRAME_LIMIT: usize = 4 * 1024 * 1024;
/// How long a request waits for a server unless its `timeout_ms` says otherwise.
const TIMEOUT: Duration = Duration::from_secs(3);
const TIMEOUT_RANGE_MS: std::ops::RangeInclusive<u64> = 100..=120_000;
const SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(400);
const EXIT_TIMEOUT: Duration = Duration::from_millis(200);
const IO_POLL: Duration = Duration::from_millis(25);
/// The LSP error code of a request the server gave up on, to be asked again.
const SERVER_CANCELLED: i64 = -32802;
const PULL_ATTEMPTS: usize = 4;
const DOCUMENT_LIMIT: usize = 128;
const RESULT_LIMIT: usize = 512 * 1024;
const LOG_LIMIT: usize = 200;
const LOG_LINE_LIMIT: usize = 2048;

type LogBuffer = Arc<Mutex<VecDeque<LspLogEntry>>>;

/// A language server a package's `language` kind runs.
pub struct PackageServer {
    pub name: String,
    pub argv: Vec<String>,
    pub languages: Vec<String>,
}

#[derive(Clone, Deserialize)]
pub struct Config {
    #[serde(default = "defaults", deserialize_with = "deserialize_servers")]
    servers: Vec<ServerConfig>,
}

impl Config {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.servers.len() <= 8,
            "at most eight language servers may be configured"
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

    /// Adds the language servers that packages' `language` kinds run,
    /// named `<package>/<kind>`, after the configured ones.
    pub fn with_package_servers(mut self, servers: Vec<PackageServer>) -> Self {
        use LspFeature::*;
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
                features: vec![
                    Diagnostics, Hover, Completion, SignatureHelp, Definition, References,
                    Implementation, DocumentSymbols, WorkspaceSymbols, Rename, CodeActions, Formatting,
                ],
                timeout_ms: None,
                enabled: true,
                path: None,
                prefer_path: false,
            });
        }
        self
    }

    fn enabled(&self) -> impl Iterator<Item = &ServerConfig> {
        self.servers.iter().filter(|server| server.enabled)
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            servers: defaults(),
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
            })
        })
        .collect()
}

#[derive(Clone, PartialEq, Eq)]
struct ServerConfig {
    name: String,
    command: String,
    args: Vec<String>,
    languages: Vec<String>,
    features: Vec<LspFeature>,
    timeout_ms: Option<u64>,
    enabled: bool,
    path: Option<PathBuf>,
    prefer_path: bool,
}

impl ServerConfig {
    fn timeout(&self) -> Duration {
        self.timeout_ms.map_or(TIMEOUT, Duration::from_millis)
    }

    fn source(&self) -> Source {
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
    })
    .collect()
}

fn language_for_path(path: &str) -> Option<&'static str> {
    let extension = Path::new(path).extension()?.to_str()?;
    if extension == "C" {
        return Some("cpp");
    }
    match extension.to_ascii_lowercase().as_str() {
        "py" | "pyi" => Some("python"),
        "toml" => Some("toml"),
        "rs" => Some("rust"),
        "c" => Some("c"),
        "h" | "cc" | "cpp" | "cxx" | "hh" | "hpp" | "hxx" => Some("cpp"),
        "json" => Some("json"),
        "jsonc" => Some("jsonc"),
        _ => None,
    }
}

#[derive(Default)]
pub struct Servers {
    root: PathBuf,
    closing: Arc<AtomicBool>,
    installs: WorkspaceInstalls,
    servers: HashMap<String, Server>,
    pending: HashSet<String>,
    restarts: HashMap<String, Restarts>,
    stopped: HashSet<String>,
    last_error: HashMap<String, String>,
    logs: HashMap<String, LogBuffer>,
    last_configs: HashMap<String, ServerConfig>,
}

struct Document {
    language: String,
    revision: u64,
    text: String,
    lsp_version: i64,
}

/// A saved buffer, on its way to the servers that have it open.
struct SavedDocument {
    uri: String,
    text: String,
    revision: u64,
}

/// What a server asked to hear when a document is saved.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SaveNotice {
    #[default]
    None,
    Plain,
    WithText,
}

impl SaveNotice {
    /// Reads the server's `textDocumentSync` capability. The older form is only a
    /// number, and a server that sends it hears about saves unless it is 0.
    fn from_sync(sync: &Value) -> Self {
        let save = &sync["save"];
        if save["includeText"] == true {
            Self::WithText
        } else if save.is_object() || save == true || sync.as_u64().is_some_and(|kind| kind != 0) {
            Self::Plain
        } else {
            Self::None
        }
    }
}

struct Server {
    config: ServerConfig,
    child: Child,
    closing: Arc<AtomicBool>,
    input: SyncSender<Vec<u8>>,
    output: Receiver<Result<Value, String>>,
    next_id: u64,
    documents: HashMap<String, Document>,
    /// Findings the server sent with `publishDiagnostics`, by document URI.
    diagnostics: HashMap<String, Value>,
    diagnostic_versions: HashMap<String, i64>,
    /// Findings the server answered `textDocument/diagnostic` with. They are kept
    /// apart because a server can do both: rust-analyzer answers with its own
    /// findings and publishes the ones from `cargo check`.
    pulled: HashMap<String, Value>,
    incremental: bool,
    pull_diagnostics: bool,
    inlay_hints: bool,
    save: SaveNotice,
    rename_prepare_disabled: bool,
    logs: LogBuffer,
    progress: HashMap<String, String>,
    progress_order: Vec<String>,
}

type ApplyEditHandler<'a> = &'a mut dyn FnMut(&Value) -> Result<()>;

#[derive(Debug)]
struct RpcError {
    code: Option<i64>,
    message: String,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.code {
            Some(code) => write!(f, "language server error ({code}): {}", self.message),
            None => write!(f, "language server error: {}", self.message),
        }
    }
}

impl std::error::Error for RpcError {}

#[derive(Debug)]
struct TransportError(String);

impl std::fmt::Display for TransportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TransportError {}

impl Drop for Server {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
    }
}

fn now_timestamp_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn append_log(sink: &LogBuffer, source: &str, level: &str, message: impl Into<String>) {
    let mut text: String = message.into();
    if text.len() > LOG_LINE_LIMIT {
        let mut end = LOG_LINE_LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push('…');
    }
    if text.is_empty() {
        return;
    }
    if let Ok(mut guard) = sink.lock() {
        while guard.len() >= LOG_LIMIT {
            guard.pop_front();
        }
        guard.push_back(LspLogEntry {
            timestamp_secs: now_timestamp_secs(),
            source: source.to_owned(),
            level: level.to_owned(),
            message: text,
        });
    }
}

fn spawn_stderr_reader(stderr: ChildStderr, logs: LogBuffer) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let mut total = 0usize;
            loop {
                let mut byte = [0u8; 1];
                match reader.read(&mut byte) {
                    Ok(0) => {
                        if !buf.is_empty() {
                            let line = String::from_utf8_lossy(&buf)
                                .trim_end_matches('\r')
                                .to_owned();
                            append_log(&logs, "stderr", "stderr", line);
                        }
                        return;
                    }
                    Ok(_) => {
                        if byte[0] == b'\n' {
                            break;
                        }
                        if total < LOG_LINE_LIMIT {
                            buf.push(byte[0]);
                        }
                        total += 1;
                    }
                    Err(_) => return,
                }
            }
            let line = String::from_utf8_lossy(&buf)
                .trim_end_matches('\r')
                .to_owned();
            append_log(&logs, "stderr", "stderr", line);
        }
    });
}

fn lsp_message_level(level_code: Option<i64>) -> &'static str {
    match level_code {
        Some(1) => "error",
        Some(2) => "warning",
        Some(3) => "info",
        _ => "log",
    }
}

fn progress_token_key(token: Option<&Value>) -> Option<String> {
    match token {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

impl Servers {
    pub fn clear(&mut self) {
        let changed = !self.servers.is_empty()
            || !self.pending.is_empty()
            || !self.restarts.is_empty()
            || !self.last_error.is_empty()
            || !self.stopped.is_empty();
        self.installs.retain(|_| false);
        thread::scope(|scope| {
            for (_, mut server) in self.servers.drain() {
                scope.spawn(move || server.shutdown());
            }
        });
        self.pending.clear();
        self.restarts.clear();
        self.stopped.clear();
        self.last_error.clear();
        self.logs.clear();
        self.last_configs.clear();
        if changed {
            crate::events::lsp_activity(&self.root);
        }
    }

    fn prefetch(&mut self, config: &Config, languages: &HashSet<&str>) {
        self.retain_configured(config);
        for server in config.enabled().filter(|cfg| {
            cfg.languages
                .iter()
                .any(|id| languages.contains(id.as_str()))
        }) {
            let name = &server.name;
            if self.stopped.contains(name)
                || self.servers.contains_key(name)
                || self.restarts.contains_key(name)
            {
                continue;
            }
            if server.source() == Source::Managed {
                let _ = self.installs.prepare(name, true);
            }
            if !self.last_error.contains_key(name) {
                self.pending.insert(name.clone());
            }
        }
    }

    fn launch(&self, cfg: &ServerConfig) -> Result<Launch> {
        match cfg.source() {
            Source::Disabled => bail!("language server {} is disabled", cfg.name),
            Source::Command(path) => {
                let path = if cfg.path.is_some() {
                    self.root.join(path)
                } else {
                    path
                };
                Ok(Launch::direct(path))
            }
            Source::Managed => Ok(self
                .installs
                .prepare(&cfg.name, false)?
                .ok_or(InstallError::Pending)?),
        }
    }

    fn log_sink(&mut self, name: &str) -> LogBuffer {
        Arc::clone(
            self.logs
                .entry(name.to_owned())
                .or_insert_with(|| Arc::new(Mutex::new(VecDeque::with_capacity(LOG_LIMIT)))),
        )
    }

    fn record_failure(&mut self, name: &str, message: String) {
        let sink = self.log_sink(name);
        append_log(&sink, "lifecycle", "error", message.clone());
        self.last_error.insert(name.to_owned(), message);
        crate::events::lsp_activity(&self.root);
    }

    fn schedule_restart(&mut self, name: &str, mut reason: String) {
        let restart = self.restarts.entry(name.to_owned()).or_default();
        let delay = restart.schedule(Instant::now());
        if delay.is_none() {
            reason.push_str("; automatic restart limit reached");
            restart.documents.clear();
        }
        self.record_failure(name, reason);
        if let Some(delay) = delay {
            let logs = self.log_sink(name);
            append_log(
                &logs,
                "lifecycle",
                "info",
                format!("restarting {name} in {} ms", delay.as_millis()),
            );
        }
    }

    fn fail_running(&mut self, name: &str, reason: String) {
        if let Some(mut server) = self.servers.remove(name) {
            self.restarts.entry(name.to_owned()).or_default().documents =
                std::mem::take(&mut server.documents);
            drop(server);
            self.schedule_restart(name, reason);
        }
    }

    fn check_running_health(&mut self) {
        let crashed: Vec<_> = self
            .servers
            .iter_mut()
            .filter_map(|(name, server)| {
                let reason = match server.child.try_wait() {
                    Ok(Some(status)) => format!("language server {name} exited ({status})"),
                    Ok(None) => format!("{:#}", server.drain().err()?),
                    Err(error) => format!("could not check language server {name}: {error}"),
                };
                Some((name.clone(), reason))
            })
            .collect();
        for (name, reason) in crashed {
            self.fail_running(&name, reason);
        }
    }

    fn stop_running(&mut self, name: &str, note: &str) {
        if let Some(mut server) = self.servers.remove(name) {
            server.shutdown();
            append_log(&self.log_sink(name), "lifecycle", "info", note);
        }
        crate::events::lsp_activity(&self.root);
    }

    fn start(&mut self, cfg: &ServerConfig, launch: &Launch) -> Result<()> {
        let name = &cfg.name;
        let logs = self.log_sink(name);
        let spawned = Server::spawn(cfg, launch, &self.root, &self.closing, Arc::clone(&logs));
        let retry = spawned.is_ok() || self.restarts.contains_key(name);
        let initialized = (|| {
            let mut server = spawned?;
            server.initialize(&self.root)?;
            if let Some(restart) = self.restarts.get_mut(name) {
                for (uri, doc) in &restart.documents {
                    server.sync_document(uri, &doc.language, &doc.text, doc.revision)?;
                }
                restart.documents.clear();
            }
            Ok::<_, anyhow::Error>(server)
        })();

        match initialized {
            Ok(server) => {
                self.last_error.remove(name);
                let pid = server.child.id();
                append_log(
                    &logs,
                    "lifecycle",
                    "info",
                    format!("started {name} (pid {pid})"),
                );
                self.servers.insert(name.clone(), server);
                crate::events::lsp_activity(&self.root);
                Ok(())
            }
            Err(error) => {
                let message = format!("{error:#}");
                if retry && !self.closing.load(Ordering::Acquire) {
                    self.schedule_restart(name, message);
                } else {
                    self.record_failure(name, message);
                }
                Err(error)
            }
        }
    }

    fn has_work(&self) -> bool {
        !self.pending.is_empty()
            || !self.servers.is_empty()
            || self.restarts.values().any(Restarts::scheduled)
    }

    fn maintain(&mut self, config: &Config) {
        if self.last_configs.len() != config.enabled().count()
            || config
                .enabled()
                .any(|cfg| self.last_configs.get(&cfg.name) != Some(cfg))
        {
            self.retain_configured(config);
        }
        self.check_running_health();
        for cfg in config.enabled() {
            let name = &cfg.name;
            let due = self
                .restarts
                .get(name)
                .is_some_and(|retry| retry.is_due(Instant::now()));
            if !due && !self.pending.contains(name) {
                continue;
            }
            if self.closing.load(Ordering::Acquire) || !crate::trust::is_trusted(&self.root) {
                return;
            }
            match self.launch(cfg) {
                Ok(launch) => {
                    self.pending.remove(name);
                    if let Some(restart) = self.restarts.get_mut(name) {
                        restart.begin(Instant::now());
                    }
                    let _ = self.start(cfg, &launch);
                }
                Err(error) if matches!(error.downcast_ref(), Some(InstallError::Pending)) => {}
                Err(error) => {
                    self.pending.remove(name);
                    self.restarts.remove(name);
                    if self.installs.status(name).is_none() {
                        self.record_failure(name, format!("{error:#}"));
                    }
                }
            }
        }
    }

    fn start_or_get(&mut self, cfg: &ServerConfig) -> Result<&mut Server> {
        let name = &cfg.name;
        ensure!(
            !self.closing.load(Ordering::Acquire),
            "workspace is closing"
        );
        ensure!(
            crate::trust::is_trusted(&self.root),
            "workspace is not trusted"
        );
        ensure!(
            !self.stopped.contains(name),
            "language server {name} is stopped"
        );
        self.check_running_health();
        if !self.servers.contains_key(name) {
            if self.restarts.contains_key(name)
                && let Some(reason) = self.last_error.get(name)
            {
                bail!("{reason}");
            }
            let launch = match self.launch(cfg) {
                Ok(launch) => launch,
                Err(error) => {
                    if matches!(error.downcast_ref(), Some(InstallError::Pending)) {
                        self.pending.insert(name.clone());
                    }
                    return Err(error);
                }
            };
            self.pending.remove(name);
            self.start(cfg, &launch)?;
        }
        self.servers
            .get_mut(name)
            .context("language server not found")
    }

    /// Tells every server that has the document open that it was saved.
    fn document_saved(&mut self, saved: &SavedDocument) {
        let failed: Vec<_> = self
            .servers
            .iter_mut()
            .filter_map(|(name, server)| {
                let error = server
                    .document_saved(&saved.uri, &saved.text, saved.revision)
                    .err()?;
                Some((name.clone(), error))
            })
            .collect();
        for (name, error) in failed {
            let message = format!("{error:#}");
            if error.downcast_ref::<TransportError>().is_some() {
                self.fail_running(&name, message);
            } else {
                append_log(&self.log_sink(&name), "lifecycle", "error", message);
            }
        }
    }

    pub fn workspace_diagnostics(&mut self, workspace: &Workspace) -> Result<Response> {
        self.check_running_health();
        let mut reports = Vec::new();
        let mut size = 0;
        for (name, server) in &self.servers {
            if self.stopped.contains(name) {
                continue;
            }
            let pulled_only = server
                .pulled
                .keys()
                .filter(|uri| !server.diagnostics.contains_key(*uri));
            for uri in server.diagnostics.keys().chain(pulled_only) {
                let items = server.findings(uri);
                let Ok(path) = resolve_uri(workspace, uri) else {
                    continue;
                };
                let bytes = serde_json::to_vec(&items)?.len();
                if reports.len() >= DOCUMENT_LIMIT || size + bytes > RESULT_LIMIT {
                    break;
                }
                size += bytes;
                reports.push(LspDiagnosticReport {
                    path,
                    server: name.clone(),
                    revision: server.documents.get(uri).map(|document| document.revision),
                    items,
                });
            }
        }
        reports.sort_by(|a, b| (&a.path, &a.server).cmp(&(&b.path, &b.server)));
        Ok(Response::LspWorkspaceDiagnostics { reports })
    }

    /// Removes running servers whose configuration changed or was deleted.
    fn retain_configured(&mut self, config: &Config) {
        let configured: HashMap<&str, &ServerConfig> = config
            .enabled()
            .map(|server| (server.name.as_str(), server))
            .collect();
        let stale: Vec<String> = self
            .servers
            .iter()
            .filter(|(name, running)| {
                configured
                    .get(name.as_str())
                    .is_none_or(|cfg| **cfg != running.config)
            })
            .map(|(name, _)| name.clone())
            .collect();
        for name in stale {
            self.stop_running(&name, "reloading updated server configuration");
        }
        self.stopped.retain(|name| {
            configured
                .get(name.as_str())
                .is_some_and(|cfg| self.last_configs.get(name) == Some(*cfg))
        });
        let unchanged = |name: &String| {
            configured
                .get(name.as_str())
                .is_some_and(|cfg| self.last_configs.get(name) == Some(*cfg))
        };
        self.last_error.retain(|name, _| unchanged(name));
        self.pending.retain(unchanged);
        self.restarts.retain(|name, _| unchanged(name));
        self.logs
            .retain(|name, _| configured.contains_key(name.as_str()));
        self.installs.retain(|name| {
            configured
                .get(name)
                .is_some_and(|cfg| cfg.source() == Source::Managed)
        });
        self.last_configs = config
            .enabled()
            .map(|cfg| (cfg.name.clone(), cfg.clone()))
            .collect();
    }

    /// Starts or reuses a configured language server and records errors on failure.
    fn run_server_call<F>(&mut self, server_config: &ServerConfig, work: F) -> LspServerResult
    where
        F: FnOnce(&mut Server) -> Result<Value>,
    {
        let name = server_config.name.clone();
        let result = (|| -> Result<Value> {
            let server = self.start_or_get(server_config)?;
            let value = work(server)?;
            ensure!(
                serde_json::to_vec(&value)?.len() <= RESULT_LIMIT,
                "language server result is too large"
            );
            Ok(value)
        })();
        match result {
            Ok(result) => LspServerResult {
                name,
                result: Some(result),
                error: None,
            },
            Err(error) if error.downcast_ref::<InstallError>().is_some() => LspServerResult {
                name,
                result: None,
                error: match error.downcast_ref::<InstallError>() {
                    Some(InstallError::Pending) => None,
                    _ => Some(format!("{error:#}")),
                },
            },
            Err(error) => {
                let message = format!("{error:#}");
                if error.downcast_ref::<TransportError>().is_some() {
                    self.fail_running(&name, message.clone());
                }
                LspServerResult {
                    name,
                    result: None,
                    error: Some(message),
                }
            }
        }
    }

    /// Reports per-server state, PID, active progress, last error, and log counts for configured servers.
    pub fn statuses(&mut self, config: &Config) -> Result<Vec<LspServerInfo>> {
        config.validate()?;
        self.retain_configured(config);
        self.check_running_health();
        Ok(config
            .enabled()
            .map(|cfg| {
                let log_count = self
                    .logs
                    .get(&cfg.name)
                    .and_then(|buf| buf.lock().ok())
                    .map_or(0, |guard| guard.len());
                let install = self.installs.status(&cfg.name);
                let install_progress = install.as_ref().and_then(|status| {
                    let label = match status.stage {
                        LspInstallStage::Downloading => "Downloading",
                        LspInstallStage::Verifying => "Verifying",
                        LspInstallStage::Extracting => "Extracting",
                        _ => return None,
                    };
                    Some(format!("{label} {} {}", status.server, status.version))
                });
                let last_error = self
                    .last_error
                    .get(&cfg.name)
                    .cloned()
                    .or_else(|| install.as_ref().and_then(|status| status.error.clone()));
                let running = self.servers.get(&cfg.name);
                let restart_progress = self.restarts.get(&cfg.name).and_then(Restarts::progress);
                let state = if running.is_some() {
                    LspServerState::Running
                } else if restart_progress.is_some() {
                    LspServerState::Restarting
                } else if last_error.is_some() {
                    LspServerState::Error
                } else {
                    LspServerState::Stopped
                };
                LspServerInfo {
                    name: cfg.name.clone(),
                    command: cfg
                        .path
                        .as_ref()
                        .map_or_else(|| cfg.command.clone(), |path| path.display().to_string()),
                    languages: cfg.languages.clone(),
                    features: cfg.features.clone(),
                    state,
                    pid: running.map(|server| server.child.id()),
                    last_error,
                    progress: running
                        .and_then(Server::current_progress)
                        .or(restart_progress)
                        .or(install_progress),
                    install,
                    log_count,
                }
            })
            .collect())
    }

    /// Returns bounded retained logs for `server_name` across restarts and failures.
    pub fn logs(
        &mut self,
        config: &Config,
        server_name: &str,
        tail: Option<usize>,
    ) -> Result<Vec<LspLogEntry>> {
        config.validate()?;
        self.retain_configured(config);
        ensure!(
            config.enabled().any(|cfg| cfg.name == server_name),
            "unknown language server {server_name}"
        );
        self.check_running_health();
        let limit = tail.unwrap_or(LOG_LIMIT).min(LOG_LIMIT);
        let Some(sink) = self.logs.get(server_name) else {
            return Ok(Vec::new());
        };
        let guard = sink
            .lock()
            .map_err(|_| anyhow::anyhow!("server logs unavailable"))?;
        let skip = guard.len().saturating_sub(limit);
        Ok(guard.iter().skip(skip).cloned().collect())
    }

    /// Starts, stops, or restarts an individual configured server and returns updated server statuses.
    pub fn control(
        &mut self,
        config: &Config,
        server_name: &str,
        action: LspServerAction,
    ) -> Result<Vec<LspServerInfo>> {
        config.validate()?;
        self.retain_configured(config);
        let server_config = config
            .enabled()
            .find(|cfg| cfg.name == server_name)
            .with_context(|| format!("unknown language server {server_name}"))?
            .clone();
        self.pending.remove(server_name);
        self.restarts.remove(server_name);
        self.last_error.remove(server_name);
        match action {
            LspServerAction::Stop => {
                self.stopped.insert(server_name.to_owned());
                self.stop_running(server_name, "stopped by user");
            }
            LspServerAction::Start | LspServerAction::Restart => {
                self.stopped.remove(server_name);
                ensure!(
                    crate::trust::is_trusted(&self.root),
                    "workspace is not trusted"
                );
                if action == LspServerAction::Restart {
                    self.stop_running(server_name, "restarting language server");
                }
                if server_config.source() == Source::Managed {
                    self.installs.wait_for_install(server_name, &self.closing)?;
                }
                self.start_or_get(&server_config)?;
            }
        }
        self.statuses(config)
    }

    /// Returns tracked LSP document revisions and versions indexed by document URI.
    pub fn document_versions(&self) -> HashMap<String, (u64, i64)> {
        let mut versions = HashMap::new();
        for server in self.servers.values() {
            for (uri, doc) in &server.documents {
                versions.insert(uri.clone(), (doc.revision, doc.lsp_version));
            }
        }
        versions
    }

    /// Ensures the active server exists, synchronizes a document revision, and returns a URI.
    #[allow(clippy::too_many_arguments)]
    fn validate_doc_request(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        path: &str,
        text: &str,
    ) -> Result<String> {
        ensure!(text.len() <= 1024 * 1024, "document is larger than 1 MiB");
        ensure!(
            !text.contains('\0'),
            "binary content cannot be sent to a language server"
        );
        config.validate()?;
        self.retain_configured(config);
        let document = workspace.path().join(workspace.buffer_path(path)?);
        file_uri(&document)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn request(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        path: String,
        language: String,
        text: String,
        revision: u64,
        feature: LspFeature,
        position: Option<LspPosition>,
    ) -> Result<Response> {
        ensure!(
            feature != LspFeature::WorkspaceSymbols,
            "use workspace symbols request for workspace symbol queries"
        );
        ensure!(
            !matches!(feature, LspFeature::Rename | LspFeature::CodeActions),
            "use dedicated rename and code actions requests"
        );
        if matches!(
            feature,
            LspFeature::Hover
                | LspFeature::Completion
                | LspFeature::SignatureHelp
                | LspFeature::Definition
                | LspFeature::References
                | LspFeature::Implementation
        ) {
            ensure!(
                position.is_some(),
                "a position is required for this language feature"
            );
        }
        let uri = self.validate_doc_request(workspace, config, &path, &text)?;
        let mut results = Vec::new();
        let listed = if feature == LspFeature::InlayHints {
            LspFeature::Hover
        } else {
            feature
        };
        for server_config in config.enabled() {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&listed)
            {
                continue;
            }
            if feature == LspFeature::Diagnostics
                && (self.stopped.contains(&server_config.name)
                    || (!self.servers.contains_key(&server_config.name)
                        && self.last_error.contains_key(&server_config.name)))
            {
                continue;
            }
            results.push(self.run_server_call(server_config, |server| {
                server.sync_document(&uri, &language, &text, revision)?;
                server.feature(&uri, feature, position)
            }));
        }
        Ok(Response::LspResult {
            revision,
            servers: results,
        })
    }

    /// Queries `textDocument/prepareRename` for the cursor position across matching servers.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_rename(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        path: String,
        language: String,
        text: String,
        revision: u64,
        position: LspPosition,
    ) -> Result<Response> {
        let uri = self.validate_doc_request(workspace, config, &path, &text)?;
        let mut saw_fallback = false;
        let mut saw_rejected = false;
        let mut last_error = None;
        let mut matched_server = false;

        for server_config in config.enabled() {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::Rename)
            {
                continue;
            }
            matched_server = true;
            if self.stopped.contains(&server_config.name) {
                last_error = Some(format!("language server {} is stopped", server_config.name));
                continue;
            }
            if let Err(error) = self.start_or_get(server_config) {
                last_error = Some(format!("{error:#}"));
                continue;
            }
            let call_result = {
                let server = self
                    .servers
                    .get_mut(&server_config.name)
                    .context("language server not found")?;
                if let Err(err) = server.sync_document(&uri, &language, &text, revision) {
                    let message = format!("{err:#}");
                    if err.downcast_ref::<TransportError>().is_some() {
                        self.fail_running(&server_config.name, message.clone());
                    }
                    last_error = Some(message);
                    continue;
                }
                if server.rename_prepare_disabled {
                    saw_fallback = true;
                    continue;
                }
                server.call(
                    "textDocument/prepareRename",
                    json!({
                        "textDocument": {"uri": uri},
                        "position": {"line": position.line, "character": position.character},
                    }),
                )
            };
            match call_result {
                Ok(Value::Null) => {
                    saw_rejected = true;
                }
                Ok(val) => {
                    if val.get("defaultBehavior").and_then(Value::as_bool) == Some(true) {
                        return Ok(Response::LspPrepareRenameResult {
                            can_rename: true,
                            range: None,
                            placeholder: None,
                            fallback: true,
                            error: None,
                        });
                    }
                    let range = val.get("range").cloned().or_else(|| {
                        (val.get("start").is_some() && val.get("end").is_some())
                            .then_some(val.clone())
                    });
                    let placeholder = val
                        .get("placeholder")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    return Ok(Response::LspPrepareRenameResult {
                        can_rename: true,
                        range,
                        placeholder,
                        fallback: false,
                        error: None,
                    });
                }
                Err(error) => {
                    if let Some(rpc) = error.downcast_ref::<RpcError>() {
                        if rpc.code == Some(-32601) {
                            saw_fallback = true;
                        } else {
                            last_error = Some(rpc.message.clone());
                        }
                    } else {
                        let message = format!("{error:#}");
                        if error.downcast_ref::<TransportError>().is_some() {
                            self.fail_running(&server_config.name, message.clone());
                        }
                        last_error = Some(message);
                    }
                }
            }
        }

        if !matched_server {
            return Ok(Response::LspPrepareRenameResult {
                can_rename: false,
                range: None,
                placeholder: None,
                fallback: false,
                error: Some("no language server supports rename for this file".into()),
            });
        }
        if saw_rejected || last_error.is_some() {
            return Ok(Response::LspPrepareRenameResult {
                can_rename: false,
                range: None,
                placeholder: None,
                fallback: false,
                error: last_error,
            });
        }
        Ok(Response::LspPrepareRenameResult {
            can_rename: saw_fallback,
            range: None,
            placeholder: None,
            fallback: saw_fallback,
            error: None,
        })
    }

    /// Requests a symbol rename edit across servers configured for `LspFeature::Rename`.
    #[allow(clippy::too_many_arguments)]
    pub fn rename(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        path: String,
        language: String,
        text: String,
        revision: u64,
        position: LspPosition,
        new_name: String,
    ) -> Result<Response> {
        ensure!(
            !new_name.is_empty() && !new_name.contains('\0'),
            "invalid new symbol name"
        );
        let uri = self.validate_doc_request(workspace, config, &path, &text)?;
        let mut results = Vec::new();
        for server_config in config.enabled() {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::Rename)
            {
                continue;
            }
            results.push(self.run_server_call(server_config, |server| {
                server.sync_document(&uri, &language, &text, revision)?;
                server.call(
                    "textDocument/rename",
                    json!({
                        "textDocument": {"uri": uri},
                        "position": {"line": position.line, "character": position.character},
                        "newName": new_name,
                    }),
                )
            }));
        }
        Ok(Response::LspResult {
            revision,
            servers: results,
        })
    }

    /// Requests code actions for a range across servers configured for `LspFeature::CodeActions`.
    #[allow(clippy::too_many_arguments)]
    pub fn code_actions(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        path: String,
        language: String,
        text: String,
        revision: u64,
        start: LspPosition,
        end: LspPosition,
        diagnostics: Vec<Value>,
        only: Vec<String>,
    ) -> Result<Response> {
        ensure!(
            diagnostics.len() <= 200,
            "too many diagnostics in code action request"
        );
        let uri = self.validate_doc_request(workspace, config, &path, &text)?;
        let mut context = json!({"diagnostics": diagnostics});
        if !only.is_empty() {
            context["only"] = json!(only);
        }
        let mut results = Vec::new();
        for server_config in config.enabled() {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::CodeActions)
            {
                continue;
            }
            results.push(self.run_server_call(server_config, |server| {
                server.sync_document(&uri, &language, &text, revision)?;
                server.call(
                    "textDocument/codeAction",
                    json!({
                        "textDocument": {"uri": uri},
                        "range": {
                            "start": {"line": start.line, "character": start.character},
                            "end": {"line": end.line, "character": end.character},
                        },
                        "context": context,
                    }),
                )
            }));
        }
        Ok(Response::LspResult {
            revision,
            servers: results,
        })
    }

    /// Resolves a deferred code action via `codeAction/resolve` on `server_name`.
    pub fn code_action_resolve(
        &mut self,
        config: &Config,
        server_name: String,
        action: Value,
    ) -> Result<Response> {
        config.validate()?;
        self.retain_configured(config);
        let server_config = config
            .enabled()
            .find(|cfg| cfg.name == server_name && cfg.features.contains(&LspFeature::CodeActions))
            .with_context(|| {
                format!("language server {server_name} does not support code actions")
            })?;
        let res = self.run_server_call(server_config, |server| {
            server.call("codeAction/resolve", action)
        });
        if let Some(error) = res.error {
            bail!("{error}");
        }
        Ok(Response::LspCodeActionResolved {
            server: server_name,
            action: res.result.unwrap_or(Value::Null),
        })
    }

    /// Executes `workspace/executeCommand` on `server_name` and applies any server-sent `workspace/applyEdit` atomically.
    #[allow(clippy::too_many_arguments)]
    pub fn execute_command(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        buffers: &std::sync::Mutex<crate::buffer::Buffers>,
        server_name: String,
        command: String,
        arguments: Vec<Value>,
        known_revisions: Vec<outpost_protocol::BufferRevision>,
    ) -> Result<Response> {
        config.validate()?;
        self.retain_configured(config);
        let server_config = config
            .enabled()
            .find(|cfg| cfg.name == server_name)
            .with_context(|| format!("language server {server_name} is not configured"))?
            .clone();
        let _ = self.start_or_get(&server_config)?;

        let mut applied_files = Vec::new();
        let mut buffer_updates = Vec::new();
        let mut current_known = known_revisions;
        let lsp_docs: HashMap<String, (u64, i64)> = self
            .servers
            .get(&server_name)
            .map(|server| {
                server
                    .documents
                    .iter()
                    .map(|(uri, doc)| (uri.clone(), (doc.revision, doc.lsp_version)))
                    .collect()
            })
            .unwrap_or_default();

        let call_outcome = {
            let server = self
                .servers
                .get_mut(&server_name)
                .context("language server not found")?;
            let mut apply_handler = |edit: &Value| -> Result<()> {
                let mut guard = buffers
                    .lock()
                    .map_err(|_| anyhow::anyhow!("buffer state unavailable"))?;
                let prepared = crate::workspace_edit::prepare_workspace_edit(
                    workspace,
                    &guard,
                    &lsp_docs,
                    edit,
                    &current_known,
                )?;
                let (files, updates) =
                    prepared
                        .pending
                        .execute(workspace, &mut guard, &current_known)?;
                for update in &updates {
                    if let Some(old_path) = &update.old_path {
                        current_known.retain(|entry| entry.path != *old_path);
                    }
                    if update.deleted {
                        current_known.retain(|entry| entry.path != update.path);
                    } else if let Some(entry) = current_known
                        .iter_mut()
                        .find(|entry| entry.path == update.path)
                    {
                        entry.revision = update.revision;
                    } else {
                        current_known.push(outpost_protocol::BufferRevision {
                            path: update.path.clone(),
                            revision: update.revision,
                        });
                    }
                }
                applied_files.extend(files);
                buffer_updates.extend(updates);
                Ok(())
            };
            server.call_with_apply(
                "workspace/executeCommand",
                json!({
                    "command": command,
                    "arguments": arguments,
                }),
                &mut apply_handler,
            )
        };

        let result = match call_outcome {
            Ok(val) => val,
            Err(error) => {
                if error.downcast_ref::<TransportError>().is_some() {
                    self.fail_running(&server_name, format!("{error:#}"));
                }
                return Err(error);
            }
        };

        Ok(Response::LspCommandExecuted {
            result,
            applied_files,
            buffers: buffer_updates,
        })
    }

    /// Queries matching workspace-symbol servers across the open workspace.
    pub fn workspace_symbols(
        &mut self,
        config: &Config,
        query: &str,
        language: Option<&str>,
    ) -> Result<Response> {
        config.validate()?;
        self.retain_configured(config);
        let mut results = Vec::new();
        for server_config in config.enabled() {
            if !server_config
                .features
                .contains(&LspFeature::WorkspaceSymbols)
            {
                continue;
            }
            if self.stopped.contains(&server_config.name) {
                continue;
            }
            if let Some(lang) = language
                && !server_config.languages.contains(&lang.to_owned())
            {
                continue;
            }
            if language.is_none()
                && !self.servers.contains_key(&server_config.name)
                && !match server_config.source() {
                    Source::Command(command) => command_exists(&command),
                    Source::Managed => install::cached(&server_config.name),
                    Source::Disabled => false,
                }
            {
                continue;
            }
            results.push(self.run_server_call(server_config, |server| {
                server.call("workspace/symbol", json!({"query": query}))
            }));
        }
        Ok(Response::LspWorkspaceSymbolResults { servers: results })
    }
}

impl Server {
    fn spawn(
        config: &ServerConfig,
        launch: &Launch,
        root: &Path,
        closing: &Arc<AtomicBool>,
        logs: LogBuffer,
    ) -> Result<Self> {
        ensure!(
            !config.name.is_empty() && !config.command.is_empty(),
            "server name and command are required"
        );
        let mut child = Command::new(&launch.program)
            .args(&launch.args)
            .args(&config.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("start language server {}", config.name))?;
        let mut stdin = child.stdin.take().context("server stdin unavailable")?;
        let stdout = child.stdout.take().context("server stdout unavailable")?;
        if let Some(stderr) = child.stderr.take() {
            spawn_stderr_reader(stderr, Arc::clone(&logs));
        }
        let (input, writes) = mpsc::sync_channel::<Vec<u8>>(16);
        let (responses, output) = mpsc::sync_channel(128);
        thread::spawn(move || {
            while let Ok(data) = writes.recv() {
                if stdin.write_all(&data).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        let activity_root = root.to_owned();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let message = read_message(&mut reader).map_err(|error| format!("{error:#}"));
                let finished = message.is_err();
                // Server-initiated messages (diagnostics, progress, logs, requests)
                // and exits are news for event streams. Replies to our own calls
                // are not: the caller is already waiting for them.
                let news = message
                    .as_ref()
                    .map_or(true, |value| value.get("method").is_some());
                if responses.send(message).is_err() || finished {
                    crate::events::lsp_activity(&activity_root);
                    break;
                }
                if news {
                    crate::events::lsp_activity(&activity_root);
                }
            }
        });
        Ok(Self {
            config: config.clone(),
            child,
            closing: Arc::clone(closing),
            input,
            output,
            next_id: 1,
            documents: HashMap::new(),
            diagnostics: HashMap::new(),
            diagnostic_versions: HashMap::new(),
            pulled: HashMap::new(),
            incremental: false,
            pull_diagnostics: false,
            inlay_hints: false,
            save: SaveNotice::None,
            rename_prepare_disabled: false,
            logs,
            progress: HashMap::new(),
            progress_order: Vec::new(),
        })
    }

    fn initialize(&mut self, root: &Path) -> Result<()> {
        let uri = file_uri(root)?;
        let result = self.call("initialize", json!({
            "processId": std::process::id(), "rootUri": uri,
            "workspaceFolders": [{"uri": uri, "name": root.file_name().and_then(|s| s.to_str()).unwrap_or("workspace")}],
            "capabilities": {
                "general": {"positionEncodings": ["utf-16"]},
                "window": {"workDoneProgress": true},
                "textDocument": {
                    "publishDiagnostics": {"versionSupport": true},
                    "diagnostic": {"dynamicRegistration": false},
                    "synchronization": {"didSave": true},
                    "hover": {"contentFormat": ["markdown", "plaintext"]},
                    "completion": {
                        "completionItem": {
                            "snippetSupport": true,
                            "insertReplaceSupport": true
                        }
                    },
                    "signatureHelp": {
                        "signatureInformation": {
                            "parameterInformation": {"labelOffsetSupport": true},
                            "activeParameterSupport": true
                        }
                    },
                    "definition": {"linkSupport": true},
                    "implementation": {"linkSupport": true},
                    "references": {},
                    "documentSymbol": {"hierarchicalDocumentSymbolSupport": true},
                    "inlayHint": {"dynamicRegistration": false},
                    "rename": {"prepareSupport": true, "prepareSupportDefaultBehavior": 1},
                    "codeAction": {
                        "codeActionLiteralSupport": {
                            "codeActionKind": {
                                "valueSet": [
                                    "",
                                    "quickfix",
                                    "refactor",
                                    "refactor.extract",
                                    "refactor.inline",
                                    "refactor.rewrite",
                                    "source",
                                    "source.organizeImports"
                                ]
                            }
                        },
                        "isPreferredSupport": true,
                        "dataSupport": true,
                        "resolveSupport": {"properties": ["edit"]}
                    }
                },
                "workspace": {
                    "configuration": true,
                    "workspaceFolders": true,
                    "symbol": {},
                    "applyEdit": true,
                    "inlayHint": {"refreshSupport": true},
                    "workspaceEdit": {
                        "documentChanges": true,
                        "resourceOperations": ["create", "rename", "delete"]
                    }
                }
            }
        }))?;
        let encoding = result
            .pointer("/capabilities/positionEncoding")
            .and_then(Value::as_str)
            .unwrap_or("utf-16");
        ensure!(
            encoding.eq_ignore_ascii_case("utf-16"),
            "server selected unsupported position encoding {encoding}"
        );
        let sync = result
            .pointer("/capabilities/textDocumentSync")
            .unwrap_or(&Value::Null);
        self.incremental = sync.as_u64().or_else(|| sync["change"].as_u64()) == Some(2);
        self.save = SaveNotice::from_sync(sync);
        self.pull_diagnostics = result
            .pointer("/capabilities/diagnosticProvider")
            .is_some_and(Value::is_object);
        self.inlay_hints = result
            .pointer("/capabilities/inlayHintProvider")
            .is_some_and(|provider| provider.is_object() || provider == &Value::Bool(true));
        self.rename_prepare_disabled = result
            .pointer("/capabilities/renameProvider/prepareProvider")
            .and_then(Value::as_bool)
            == Some(false);
        self.notify("initialized", json!({}))
    }

    fn shutdown(&mut self) {
        if !matches!(self.child.try_wait(), Ok(None)) {
            return;
        }
        let _ = self.call_internal("shutdown", Value::Null, None, SHUTDOWN_TIMEOUT);
        let _ = self.notify("exit", Value::Null);
        let deadline = Instant::now() + EXIT_TIMEOUT;
        while Instant::now() < deadline && matches!(self.child.try_wait(), Ok(None)) {
            thread::sleep(IO_POLL);
        }
        // Drop kills and reaps a child that failed to exit within the deadline.
    }

    fn send(&self, message: Value) -> Result<()> {
        let bytes = serde_json::to_vec(&message)?;
        ensure!(
            bytes.len() <= FRAME_LIMIT,
            "language server message is too large"
        );
        let mut framed = format!("Content-Length: {}\r\n\r\n", bytes.len()).into_bytes();
        framed.extend(bytes);
        let deadline = Instant::now() + Duration::from_millis(100);
        loop {
            match self.input.try_send(framed) {
                Ok(()) => return Ok(()),
                Err(mpsc::TrySendError::Full(data)) if Instant::now() < deadline => {
                    framed = data;
                    thread::sleep(IO_POLL);
                }
                Err(_) => {
                    return Err(
                        TransportError("language server input is unavailable".into()).into(),
                    );
                }
            }
        }
    }
    fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0", "method": method, "params": params}))
    }
    fn current_progress(&self) -> Option<String> {
        self.progress_order
            .iter()
            .rev()
            .find_map(|token| self.progress.get(token).cloned())
    }

    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let timeout = self.config.timeout();
        self.call_internal(method, params, None, timeout)
    }

    fn call_with_apply(
        &mut self,
        method: &str,
        params: Value,
        apply_edit: ApplyEditHandler<'_>,
    ) -> Result<Value> {
        let timeout = self.config.timeout();
        self.call_internal(method, params, Some(apply_edit), timeout)
    }

    fn call_internal(
        &mut self,
        method: &str,
        params: Value,
        mut apply_edit: Option<ApplyEditHandler<'_>>,
        timeout: Duration,
    ) -> Result<Value> {
        let id = self.next_id;
        self.next_id = self
            .next_id
            .checked_add(1)
            .context("language server request IDs exhausted")?;
        self.send(json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}))?;
        let deadline = Instant::now() + timeout;
        loop {
            ensure!(
                method == "shutdown" || !self.closing.load(Ordering::Acquire),
                "workspace is closing"
            );
            let remaining = deadline.saturating_duration_since(Instant::now());
            ensure!(!remaining.is_zero(), "language server timed out");
            let message = match self.output.recv_timeout(remaining.min(IO_POLL)) {
                Ok(message) => message.map_err(TransportError)?,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(TransportError("language server exited".into()).into());
                }
            };
            if message.get("id").and_then(Value::as_u64) == Some(id)
                && message.get("method").is_none()
            {
                if let Some(error) = message.get("error") {
                    let code = error.get("code").and_then(Value::as_i64);
                    let msg = error
                        .get("message")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                        .unwrap_or_else(|| error.to_string());
                    return Err(RpcError { code, message: msg }.into());
                }
                return Ok(message.get("result").cloned().unwrap_or(Value::Null));
            }
            match apply_edit.as_mut() {
                Some(handler) => self.dispatch_with_apply(message, Some(&mut **handler))?,
                None => self.dispatch_with_apply(message, None)?,
            }
        }
    }

    fn dispatch(&mut self, message: Value) -> Result<()> {
        self.dispatch_with_apply(message, None)
    }

    fn dispatch_with_apply(
        &mut self,
        message: Value,
        apply_edit: Option<ApplyEditHandler<'_>>,
    ) -> Result<()> {
        let Some(method) = message.get("method").and_then(Value::as_str) else {
            return Ok(());
        };
        if let Some(id) = message.get("id") {
            let result = if method == "workspace/configuration" {
                Value::Array(vec![
                    Value::Null;
                    message
                        .pointer("/params/items")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len)
                ])
            } else if method == "workspace/applyEdit" {
                match (apply_edit, message.pointer("/params/edit")) {
                    (Some(handler), Some(edit)) => match handler(edit) {
                        Ok(()) => json!({"applied": true}),
                        Err(error) => json!({
                            "applied": false,
                            "failureReason": format!("{error:#}")
                        }),
                    },
                    _ => json!({"applied": false}),
                }
            } else if method == "window/workDoneProgress/create" {
                if let Some(token) = progress_token_key(message.pointer("/params/token")) {
                    self.progress.entry(token.clone()).or_default();
                    if !self.progress_order.contains(&token) {
                        self.progress_order.push(token);
                    }
                }
                Value::Null
            } else {
                Value::Null
            };
            return self.send(json!({"jsonrpc":"2.0", "id":id, "result":result}));
        }
        if method == "window/logMessage" || method == "window/showMessage" {
            let source = if method == "window/logMessage" {
                "logMessage"
            } else {
                "showMessage"
            };
            let level = lsp_message_level(message.pointer("/params/type").and_then(Value::as_i64));
            if let Some(text) = message.pointer("/params/message").and_then(Value::as_str) {
                append_log(&self.logs, source, level, text);
            }
            return Ok(());
        }
        if method == "$/progress" {
            let Some(token) = progress_token_key(message.pointer("/params/token")) else {
                return Ok(());
            };
            let value = message.pointer("/params/value").unwrap_or(&Value::Null);
            let kind = value.get("kind").and_then(Value::as_str).unwrap_or("");
            match kind {
                "begin" => {
                    let title = value
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("Working");
                    let msg = value.get("message").and_then(Value::as_str);
                    let label = match msg.filter(|s| !s.is_empty()) {
                        Some(msg) => format!("{title}: {msg}"),
                        None => title.to_owned(),
                    };
                    self.progress.insert(token.clone(), label);
                    if !self.progress_order.contains(&token) {
                        self.progress_order.push(token);
                    }
                }
                "report" => {
                    let msg = value.get("message").and_then(Value::as_str);
                    let pct = value.get("percentage").and_then(Value::as_u64);
                    let mut parts = Vec::new();
                    if let Some(msg) = msg.filter(|s| !s.is_empty()) {
                        parts.push(msg.to_owned());
                    }
                    if let Some(pct) = pct {
                        parts.push(format!("{pct}%"));
                    }
                    if !parts.is_empty() {
                        self.progress.insert(token.clone(), parts.join(" · "));
                    }
                }
                "end" => {
                    self.progress.remove(&token);
                    self.progress_order.retain(|t| t != &token);
                }
                _ => {}
            }
            return Ok(());
        }
        if method == "textDocument/publishDiagnostics" {
            let Some(uri) = message.pointer("/params/uri").and_then(Value::as_str) else {
                return Ok(());
            };
            if uri.len() > 8192
                || message.pointer("/params/diagnostics").is_none_or(|items| {
                    serde_json::to_vec(items).map_or(true, |encoded| encoded.len() > RESULT_LIMIT)
                })
            {
                return Ok(());
            }
            let version = message.pointer("/params/version").and_then(Value::as_i64);
            let valid = match self.documents.get(uri) {
                Some(document) => version.is_none_or(|version| version == document.lsp_version),
                None => version.is_none_or(|version| {
                    self.diagnostic_versions
                        .get(uri)
                        .is_none_or(|previous| version >= *previous)
                }),
            };
            if valid
                && (self.diagnostics.len() < DOCUMENT_LIMIT || self.diagnostics.contains_key(uri))
            {
                if let Some(version) = version {
                    self.diagnostic_versions.insert(uri.into(), version);
                } else {
                    self.diagnostic_versions.remove(uri);
                }
                self.diagnostics.insert(
                    uri.into(),
                    message
                        .pointer("/params/diagnostics")
                        .cloned()
                        .unwrap_or_else(|| json!([])),
                );
            }
        }
        Ok(())
    }
    fn drain(&mut self) -> Result<()> {
        for _ in 0..128 {
            match self.output.try_recv() {
                Ok(message) => self.dispatch(message.map_err(TransportError)?)?,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    return Err(TransportError("language server exited".into()).into());
                }
            }
        }
        Ok(())
    }
    fn sync_document(
        &mut self,
        uri: &str,
        language: &str,
        text: &str,
        revision: u64,
    ) -> Result<()> {
        self.drain()?;
        if let Some(document) = self.documents.get(uri) {
            ensure!(revision >= document.revision, "stale document revision");
            ensure!(
                revision != document.revision || text == document.text,
                "document text changed without a new revision"
            );
            if revision == document.revision {
                return Ok(());
            }
            let version = document
                .lsp_version
                .checked_add(1)
                .context("language server document version exhausted")?;
            let change = if self.incremental {
                let last_line = document.text.rsplit('\n').next().unwrap_or("");
                let end = json!({ "line": document.text.bytes().filter(|byte| *byte == b'\n').count(), "character": last_line.encode_utf16().count() });
                json!({"range": {"start": {"line": 0, "character": 0}, "end": end}, "text": text})
            } else {
                json!({"text": text})
            };
            self.notify(
                "textDocument/didChange",
                json!({"textDocument":{"uri":uri,"version":version}, "contentChanges":[change]}),
            )?;
            self.documents.insert(
                uri.into(),
                Document {
                    language: language.to_owned(),
                    revision,
                    text: text.into(),
                    lsp_version: version,
                },
            );
        } else {
            ensure!(
                self.documents.len() < DOCUMENT_LIMIT,
                "language server document limit reached"
            );
            self.notify(
                "textDocument/didOpen",
                json!({"textDocument":{"uri":uri,"languageId":language,"version":1,"text":text}}),
            )?;
            self.documents.insert(
                uri.into(),
                Document {
                    language: language.to_owned(),
                    revision,
                    text: text.into(),
                    lsp_version: 1,
                },
            );
            // Findings without a version describe the file on disk. The server may
            // not repeat them for a document that opens with that same text.
            if self.diagnostics.contains_key(uri)
                && !self.diagnostic_versions.contains_key(uri)
                && matches_disk(uri, text)
            {
                return Ok(());
            }
        }
        self.diagnostics.remove(uri);
        self.diagnostic_versions.remove(uri);
        self.pulled.remove(uri);
        Ok(())
    }

    /// Tells the server that an open document was saved, after bringing it up to
    /// the saved text.
    fn document_saved(&mut self, uri: &str, text: &str, revision: u64) -> Result<()> {
        let Some(document) = self.documents.get(uri) else {
            return Ok(());
        };
        // A newer edit may have reached the server before this save did.
        if document.revision < revision {
            let language = document.language.clone();
            self.sync_document(uri, &language, text, revision)?;
        }
        let mut params = json!({"textDocument": {"uri": uri}});
        match self.save {
            SaveNotice::None => return Ok(()),
            SaveNotice::Plain => {}
            SaveNotice::WithText => params["text"] = text.into(),
        }
        self.notify("textDocument/didSave", params)
    }

    /// Asks for a document's findings. A server cancels the request when its state
    /// changes meanwhile, as rust-analyzer does around a save, and wants to be asked
    /// again. If it keeps cancelling, the last answer stands.
    fn pull(&mut self, uri: &str) -> Result<()> {
        for _ in 0..PULL_ATTEMPTS {
            let reply = self.call(
                "textDocument/diagnostic",
                json!({"textDocument": {"uri": uri}}),
            );
            match reply {
                Ok(report) => {
                    let items = report.get("items").cloned().unwrap_or_else(|| json!([]));
                    self.pulled.insert(uri.into(), items);
                    return Ok(());
                }
                Err(error)
                    if error
                        .downcast_ref::<RpcError>()
                        .is_some_and(|rpc| rpc.code == Some(SERVER_CANCELLED)) =>
                {
                    thread::sleep(IO_POLL);
                }
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    /// All current findings for a document, whichever way the server reports them.
    fn findings(&self, uri: &str) -> Value {
        let list = |found: &HashMap<String, Value>| {
            found
                .get(uri)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        let mut items = list(&self.pulled);
        for item in list(&self.diagnostics) {
            if !items.contains(&item) {
                items.push(item);
            }
        }
        Value::Array(items)
    }

    fn feature(
        &mut self,
        uri: &str,
        feature: LspFeature,
        position: Option<LspPosition>,
    ) -> Result<Value> {
        if feature == LspFeature::Diagnostics {
            self.drain()?;
            if self.pull_diagnostics {
                self.pull(uri)?;
            }
            return Ok(self.findings(uri));
        }
        let method = match feature {
            LspFeature::Hover => "textDocument/hover",
            LspFeature::Completion => "textDocument/completion",
            LspFeature::SignatureHelp => "textDocument/signatureHelp",
            LspFeature::Definition => "textDocument/definition",
            LspFeature::References => "textDocument/references",
            LspFeature::Implementation => "textDocument/implementation",
            LspFeature::DocumentSymbols => "textDocument/documentSymbol",
            LspFeature::Formatting => "textDocument/formatting",
            LspFeature::InlayHints => "textDocument/inlayHint",
            LspFeature::Diagnostics
            | LspFeature::WorkspaceSymbols
            | LspFeature::Rename
            | LspFeature::CodeActions => unreachable!(),
        };
        let mut params = json!({"textDocument":{"uri":uri}});
        if feature == LspFeature::InlayHints {
            if !self.inlay_hints {
                return Ok(Value::Null);
            }
            let text = self.documents.get(uri).map_or("", |document| &document.text);
            let last = text.rsplit('\n').next().unwrap_or("");
            params["range"] = json!({
                "start": {"line": 0, "character": 0},
                "end": {
                    "line": text.matches('\n').count(),
                    "character": last.encode_utf16().count(),
                },
            });
        }
        if let Some(position) = position {
            params["position"] = json!({"line":position.line,"character":position.character});
        }
        if feature == LspFeature::References {
            params["context"] = json!({"includeDeclaration": true});
        }
        if feature == LspFeature::Formatting {
            params["options"] = json!({"tabSize":4,"insertSpaces":true});
        }
        self.call(method, params)
    }
}

pub(crate) fn decode_file_uri(uri: &str) -> Result<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let rest = uri
        .strip_prefix("file://")
        .context("only local file URIs can be opened")?;
    let path = if rest.starts_with('/') {
        rest
    } else {
        rest.strip_prefix("localhost/")
            .context("file URI has a nonlocal host")?
    };
    ensure!(
        !path.contains(['?', '#']),
        "file URI contains a query or fragment"
    );
    let path = if path.starts_with('/') {
        path.to_owned()
    } else {
        format!("/{path}")
    };
    let mut bytes = Vec::with_capacity(path.len());
    let raw = path.as_bytes();
    let mut at = 0;
    while at < raw.len() {
        if raw[at] == b'%' {
            ensure!(at + 2 < raw.len(), "incomplete file URI escape");
            let high = (raw[at + 1] as char)
                .to_digit(16)
                .context("invalid file URI escape")?;
            let low = (raw[at + 2] as char)
                .to_digit(16)
                .context("invalid file URI escape")?;
            bytes.push((high * 16 + low) as u8);
            at += 3;
        } else {
            bytes.push(raw[at]);
            at += 1;
        }
    }
    ensure!(!bytes.contains(&0), "file URI contains a NUL byte");
    Ok(PathBuf::from(std::ffi::OsString::from_vec(bytes)))
}

pub fn resolve_uri(workspace: &Workspace, uri: &str) -> Result<String> {
    let path = decode_file_uri(uri)?;
    let text = path.to_str().context("file URI path must be UTF-8")?;
    workspace.resolve_terminal_path(workspace.path(), text)
}

/// Resolves a bounded batch of URIs against the workspace root, returning `None` for out-of-workspace URIs.
pub fn resolve_uris(workspace: &Workspace, uris: &[String]) -> Result<Vec<Option<String>>> {
    ensure!(uris.len() <= 2000, "too many URIs to resolve");
    Ok(uris
        .iter()
        .map(|uri| resolve_uri(workspace, uri).ok())
        .collect())
}

/// Whether a document's text is what its file holds, leaving line endings aside.
fn matches_disk(uri: &str, text: &str) -> bool {
    decode_file_uri(uri)
        .and_then(|path| Ok(std::fs::read_to_string(path)?))
        .is_ok_and(|disk| disk.replace("\r\n", "\n") == text.replace("\r\n", "\n"))
}

fn command_exists(path: &Path) -> bool {
    if path.components().count() > 1 {
        path.is_file()
    } else {
        path.to_str().and_then(install::find_on_path).is_some()
    }
}

fn file_uri(path: &Path) -> Result<String> {
    use std::os::unix::ffi::OsStrExt;
    ensure!(path.is_absolute(), "language server path must be absolute");
    let mut uri = String::from("file://");
    for &byte in path.as_os_str().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            use std::fmt::Write;
            write!(uri, "%{byte:02X}")?;
        }
    }
    Ok(uri)
}

fn read_message(reader: &mut impl BufRead) -> Result<Value> {
    let mut length = None;
    let mut total = 0;
    loop {
        let mut line = String::new();
        ensure!(total < 8192, "language server headers too large");
        ensure!(
            (&mut *reader)
                .take((8193 - total) as u64)
                .read_line(&mut line)?
                > 0,
            "language server closed its output"
        );
        total += line.len();
        ensure!(total <= 8192, "language server headers too large");
        if line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            ensure!(length.is_none(), "duplicate content length");
            let size: usize = value.trim().parse().context("invalid content length")?;
            ensure!(
                size > 0 && size <= FRAME_LIMIT,
                "language server frame size invalid"
            );
            length = Some(size);
        }
    }
    let mut body = vec![0; length.context("missing content length")?];
    reader.read_exact(&mut body)?;
    serde_json::from_slice(&body).context("invalid language server JSON")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(server: Value) -> Config {
        serde_json::from_value(json!({ "servers": [server] })).unwrap()
    }

    #[test]
    fn servers_hear_about_saves_the_way_they_asked() {
        for (sync, expected) in [
            (json!({"change": 2, "save": {}}), SaveNotice::Plain),
            (json!({"change": 1, "save": true}), SaveNotice::Plain),
            (json!({"save": {"includeText": true}}), SaveNotice::WithText),
            (json!({"save": {"includeText": false}}), SaveNotice::Plain),
            (json!({"change": 2, "save": false}), SaveNotice::None),
            (json!({"change": 2}), SaveNotice::None),
            (json!(1), SaveNotice::Plain),
            (json!(0), SaveNotice::None),
            (Value::Null, SaveNotice::None),
        ] {
            assert_eq!(SaveNotice::from_sync(&sync), expected, "{sync}");
        }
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
}

#[cfg(test)]
mod package_server_tests {
    use super::*;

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
