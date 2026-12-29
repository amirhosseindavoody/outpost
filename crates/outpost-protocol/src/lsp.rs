//! What the language server requests and answers hold.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspInstallStage {
    Downloading,
    Verifying,
    Extracting,
    Ready,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspInstallStatus {
    pub server: String,
    pub version: String,
    pub stage: LspInstallStage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspFeature {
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
    /// Types and parameter names for the whole file. Asked of the servers that
    /// have `Hover`.
    InlayHints,
}

impl LspFeature {
    /// What a server configuration can list.
    pub const ALL: [Self; 12] = [
        Self::Diagnostics,
        Self::Hover,
        Self::Completion,
        Self::SignatureHelp,
        Self::Definition,
        Self::References,
        Self::Implementation,
        Self::DocumentSymbols,
        Self::WorkspaceSymbols,
        Self::Rename,
        Self::CodeActions,
        Self::Formatting,
    ];
}

/// The language servers a project's settings pick for a language.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspChoice {
    pub language: String,
    /// Program names, or `environment` for the project's own.
    pub servers: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspSelectionState {
    /// The project picks nothing, or is not trusted.
    None,
    /// Waits for an answer; the usual servers run until then.
    Asking,
    Allowed,
    Refused,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspSelection {
    pub state: LspSelectionState,
    pub choices: Vec<LspChoice>,
    /// What could not be followed, in words for the person.
    pub problems: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspPosition {
    pub line: u32,
    pub character: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspDiagnosticReport {
    pub path: String,
    pub server: String,
    pub revision: Option<u64>,
    pub items: serde_json::Value,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspServerResult {
    pub name: String,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspServerState {
    Stopped,
    Running,
    Restarting,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LspServerAction {
    Start,
    Stop,
    Restart,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspServerInfo {
    pub name: String,
    pub command: String,
    pub languages: Vec<String>,
    pub features: Vec<LspFeature>,
    pub state: LspServerState,
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub progress: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install: Option<LspInstallStatus>,
    pub log_count: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LspLogEntry {
    pub timestamp_secs: u64,
    pub source: String,
    pub level: String,
    pub message: String,
}
