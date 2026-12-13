//! Language server processes live on the workspace host and belong to a connection.

use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    LspDiagnosticReport, LspFeature, LspPosition, LspServerResult, Response,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread;
use std::time::{Duration, Instant};

const FRAME_LIMIT: usize = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(3);
const DOCUMENT_LIMIT: usize = 128;
const RESULT_LIMIT: usize = 512 * 1024;

#[derive(Clone, Deserialize)]
pub struct Config {
    #[serde(default = "defaults")]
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
                !server.name.contains('\0') && !server.command.contains('\0'),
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
        }
        Ok(())
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            servers: defaults(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
struct ServerConfig {
    name: String,
    command: String,
    #[serde(default)]
    args: Vec<String>,
    languages: Vec<String>,
    features: Vec<LspFeature>,
}

fn defaults() -> Vec<ServerConfig> {
    use LspFeature::*;
    let all = vec![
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
        Formatting,
    ];
    vec![
        ServerConfig {
            name: "tombi".into(),
            command: "tombi".into(),
            args: vec!["lsp".into()],
            languages: vec!["toml".into()],
            features: all,
        },
        ServerConfig {
            name: "ruff".into(),
            command: "ruff".into(),
            args: vec!["server".into()],
            languages: vec!["python".into()],
            features: vec![Diagnostics, CodeActions, Formatting],
        },
        ServerConfig {
            name: "ty".into(),
            command: "ty".into(),
            args: vec!["server".into()],
            languages: vec!["python".into()],
            features: vec![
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
            ],
        },
    ]
}

#[derive(Default)]
pub struct Servers {
    servers: HashMap<String, Server>,
}

struct Document {
    revision: u64,
    text: String,
    lsp_version: i64,
}
struct Server {
    config: ServerConfig,
    child: Child,
    input: SyncSender<Vec<u8>>,
    output: Receiver<Result<Value, String>>,
    next_id: u64,
    documents: HashMap<String, Document>,
    diagnostics: HashMap<String, Value>,
    diagnostic_versions: HashMap<String, i64>,
    incremental: bool,
    pull_diagnostics: bool,
    rename_prepare_disabled: bool,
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

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Servers {
    pub fn workspace_diagnostics(&mut self, workspace: &Workspace) -> Result<Response> {
        let mut crashed = Vec::new();
        let mut reports = Vec::new();
        let mut size = 0;
        for (name, server) in &mut self.servers {
            if server.drain().is_err() {
                crashed.push(name.clone());
                continue;
            }
            for (uri, items) in &server.diagnostics {
                let Ok(path) = resolve_uri(workspace, uri) else {
                    continue;
                };
                let bytes = serde_json::to_vec(items)?.len();
                if reports.len() >= DOCUMENT_LIMIT || size + bytes > RESULT_LIMIT {
                    break;
                }
                size += bytes;
                reports.push(LspDiagnosticReport {
                    path,
                    server: name.clone(),
                    revision: server.documents.get(uri).map(|document| document.revision),
                    items: items.clone(),
                });
            }
        }
        for name in crashed {
            self.servers.remove(&name);
        }
        reports.sort_by(|a, b| (&a.path, &a.server).cmp(&(&b.path, &b.server)));
        Ok(Response::LspWorkspaceDiagnostics { reports })
    }

    /// Removes running servers whose configuration changed or was deleted.
    fn retain_configured(&mut self, config: &Config) {
        self.servers.retain(|name, running| {
            config
                .servers
                .iter()
                .any(|server| server.name == *name && running.config == *server)
        });
    }

    /// Starts or reuses a configured language server and resets it on failure.
    fn run_server_call<F>(&mut self, workspace: &Workspace, server_config: &ServerConfig, work: F) -> LspServerResult
    where
        F: FnOnce(&mut Server) -> Result<Value>,
    {
        let name = server_config.name.clone();
        let result = (|| -> Result<Value> {
            if !self.servers.contains_key(&name) {
                let server = Server::start(server_config, workspace.path())?;
                self.servers.insert(name.clone(), server);
            }
            let server = self
                .servers
                .get_mut(&name)
                .context("language server not found")?;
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
            Err(error) => {
                // A timed-out stream is no longer synchronized. Restart it on the next request.
                self.servers.remove(&name);
                LspServerResult {
                    name,
                    result: None,
                    error: Some(format!("{error:#}")),
                }
            }
        }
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
        for server_config in &config.servers {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&feature)
            {
                continue;
            }
            results.push(self.run_server_call(workspace, server_config, |server| {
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

        for server_config in &config.servers {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::Rename)
            {
                continue;
            }
            matched_server = true;
            if !self.servers.contains_key(&server_config.name) {
                match Server::start(server_config, workspace.path()) {
                    Ok(server) => {
                        self.servers.insert(server_config.name.clone(), server);
                    }
                    Err(error) => {
                        last_error = Some(format!("{error:#}"));
                        continue;
                    }
                }
            }
            let call_result = {
                let server = self
                    .servers
                    .get_mut(&server_config.name)
                    .context("language server not found")?;
                if let Err(err) = server.sync_document(&uri, &language, &text, revision) {
                    self.servers.remove(&server_config.name);
                    last_error = Some(format!("{err:#}"));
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
                    if val
                        .get("defaultBehavior")
                        .and_then(Value::as_bool)
                        == Some(true)
                    {
                        return Ok(Response::LspPrepareRenameResult {
                            can_rename: true,
                            range: None,
                            placeholder: None,
                            fallback: true,
                            error: None,
                        });
                    }
                    let range = val.get("range").cloned().or_else(|| {
                        (val.get("start").is_some() && val.get("end").is_some()).then_some(val.clone())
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
                        self.servers.remove(&server_config.name);
                        last_error = Some(format!("{error:#}"));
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
        for server_config in &config.servers {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::Rename)
            {
                continue;
            }
            results.push(self.run_server_call(workspace, server_config, |server| {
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

    /// Requests code actions for a range and diagnostics across servers configured for `LspFeature::CodeActions`.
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
    ) -> Result<Response> {
        ensure!(diagnostics.len() <= 200, "too many diagnostics in code action request");
        let uri = self.validate_doc_request(workspace, config, &path, &text)?;
        let mut results = Vec::new();
        for server_config in &config.servers {
            if !server_config.languages.contains(&language)
                || !server_config.features.contains(&LspFeature::CodeActions)
            {
                continue;
            }
            results.push(self.run_server_call(workspace, server_config, |server| {
                server.sync_document(&uri, &language, &text, revision)?;
                server.call(
                    "textDocument/codeAction",
                    json!({
                        "textDocument": {"uri": uri},
                        "range": {
                            "start": {"line": start.line, "character": start.character},
                            "end": {"line": end.line, "character": end.character},
                        },
                        "context": {"diagnostics": diagnostics},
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
        workspace: &Workspace,
        config: &Config,
        server_name: String,
        action: Value,
    ) -> Result<Response> {
        config.validate()?;
        self.retain_configured(config);
        let server_config = config
            .servers
            .iter()
            .find(|cfg| cfg.name == server_name && cfg.features.contains(&LspFeature::CodeActions))
            .with_context(|| format!("language server {server_name} does not support code actions"))?;
        let res = self.run_server_call(workspace, server_config, |server| {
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
            .servers
            .iter()
            .find(|cfg| cfg.name == server_name)
            .with_context(|| format!("language server {server_name} is not configured"))?;
        if !self.servers.contains_key(&server_name) {
            let server = Server::start(server_config, workspace.path())?;
            self.servers.insert(server_name.clone(), server);
        }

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
                    } else if let Some(entry) =
                        current_known.iter_mut().find(|entry| entry.path == update.path)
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
                if error.downcast_ref::<RpcError>().is_none() {
                    self.servers.remove(&server_name);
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
        workspace: &Workspace,
        config: &Config,
        query: &str,
        language: Option<&str>,
    ) -> Result<Response> {
        config.validate()?;
        self.retain_configured(config);
        let mut results = Vec::new();
        for server_config in &config.servers {
            if !server_config.features.contains(&LspFeature::WorkspaceSymbols) {
                continue;
            }
            if let Some(lang) = language
                && !server_config.languages.contains(&lang.to_owned())
            {
                continue;
            }
            if language.is_none()
                && !self.servers.contains_key(&server_config.name)
                && !command_exists(&server_config.command)
            {
                continue;
            }
            results.push(self.run_server_call(workspace, server_config, |server| {
                server.call("workspace/symbol", json!({"query": query}))
            }));
        }
        Ok(Response::LspWorkspaceSymbolResults { servers: results })
    }
}

impl Server {
    fn start(config: &ServerConfig, root: &Path) -> Result<Self> {
        ensure!(
            !config.name.is_empty() && !config.command.is_empty(),
            "server name and command are required"
        );
        let mut child = Command::new(&config.command)
            .args(&config.args)
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("start language server {}", config.name))?;
        let mut stdin = child.stdin.take().context("server stdin unavailable")?;
        let stdout = child.stdout.take().context("server stdout unavailable")?;
        let (input, writes) = mpsc::sync_channel::<Vec<u8>>(16);
        let (responses, output) = mpsc::sync_channel(128);
        thread::spawn(move || {
            while let Ok(data) = writes.recv() {
                if stdin.write_all(&data).and_then(|()| stdin.flush()).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let message = read_message(&mut reader).map_err(|error| format!("{error:#}"));
                let finished = message.is_err();
                if responses.send(message).is_err() || finished {
                    break;
                }
            }
        });
        let mut server = Self {
            config: config.clone(),
            child,
            input,
            output,
            next_id: 1,
            documents: HashMap::new(),
            diagnostics: HashMap::new(),
            diagnostic_versions: HashMap::new(),
            incremental: false,
            pull_diagnostics: false,
            rename_prepare_disabled: false,
        };
        let uri = file_uri(root)?;
        let result = server.call("initialize", json!({
            "processId": std::process::id(), "rootUri": uri,
            "workspaceFolders": [{"uri": uri, "name": root.file_name().and_then(|s| s.to_str()).unwrap_or("workspace")}],
            "capabilities": {
                "general": {"positionEncodings": ["utf-16"]},
                "textDocument": {
                    "publishDiagnostics": {"versionSupport": true},
                    "diagnostic": {"dynamicRegistration": false},
                    "synchronization": {"didSave": false},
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
        server.incremental = sync.as_u64().or_else(|| sync["change"].as_u64()) == Some(2);
        server.pull_diagnostics = result
            .pointer("/capabilities/diagnosticProvider")
            .is_some_and(Value::is_object);
        server.rename_prepare_disabled = result
            .pointer("/capabilities/renameProvider/prepareProvider")
            .and_then(Value::as_bool)
            == Some(false);
        server.notify("initialized", json!({}))?;
        Ok(server)
    }

    fn send(&self, message: Value) -> Result<()> {
        let bytes = serde_json::to_vec(&message)?;
        ensure!(
            bytes.len() <= FRAME_LIMIT,
            "language server message is too large"
        );
        let mut framed = format!("Content-Length: {}\r\n\r\n", bytes.len()).into_bytes();
        framed.extend(bytes);
        self.input
            .try_send(framed)
            .map_err(|_| anyhow::anyhow!("language server input is unavailable"))
    }
    fn notify(&self, method: &str, params: Value) -> Result<()> {
        self.send(json!({"jsonrpc":"2.0", "method": method, "params": params}))
    }
    fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let mut reject_apply = |_: &Value| -> Result<()> {
            bail!("workspace edits from {method} are not permitted")
        };
        self.call_with_apply(method, params, &mut reject_apply)
    }

    fn call_with_apply(
        &mut self,
        method: &str,
        params: Value,
        apply_edit: ApplyEditHandler<'_>,
    ) -> Result<Value> {
        let id = self.next_id;
        self.next_id = self
            .next_id
            .checked_add(1)
            .context("language server request IDs exhausted")?;
        self.send(json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}))?;
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let message = self
                .output
                .recv_timeout(remaining)
                .context("language server timed out or exited")?
                .map_err(anyhow::Error::msg)?;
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
            self.dispatch_with_apply(message, Some(apply_edit))?;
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
            } else {
                Value::Null
            };
            return self.send(json!({"jsonrpc":"2.0", "id":id, "result":result}));
        }
        if method == "textDocument/publishDiagnostics" {
            let Some(uri) = message.pointer("/params/uri").and_then(Value::as_str) else {
                return Ok(());
            };
            if uri.len() > 8192
                || message
                    .pointer("/params/diagnostics")
                    .is_none_or(|items| {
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
                Ok(message) => self.dispatch(message.map_err(anyhow::Error::msg)?)?,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => bail!("language server exited"),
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
                    revision,
                    text: text.into(),
                    lsp_version: 1,
                },
            );
        }
        self.diagnostics.remove(uri);
        self.diagnostic_versions.remove(uri);
        Ok(())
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
                let report = self.call(
                    "textDocument/diagnostic",
                    json!({"textDocument": {"uri": uri}}),
                )?;
                let items = report.get("items").cloned().unwrap_or_else(|| json!([]));
                self.diagnostics.insert(uri.into(), items.clone());
                return Ok(items);
            }
            return Ok(self
                .diagnostics
                .get(uri)
                .cloned()
                .unwrap_or_else(|| json!([])));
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
            LspFeature::Diagnostics
            | LspFeature::WorkspaceSymbols
            | LspFeature::Rename
            | LspFeature::CodeActions => unreachable!(),
        };
        let mut params = json!({"textDocument":{"uri":uri}});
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

fn command_exists(command: &str) -> bool {
    let path = Path::new(command);
    if path.components().count() > 1 {
        return path.is_file();
    }
    std::env::var_os("PATH")
        .is_some_and(|paths| std::env::split_paths(&paths).any(|dir| dir.join(command).is_file()))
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
