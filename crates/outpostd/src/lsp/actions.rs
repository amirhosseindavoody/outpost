//! Code actions: asking for them, running one, and the ones that run on save.

use super::config::{Config, ServerConfig};
use super::{Servers, TransportError};
use crate::buffer::Buffers;
use crate::workspace::Workspace;
use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{
    BufferRevision, LspFeature, LspPosition, LspServerResult, Response, WorkspaceEditBufferUpdate,
    WorkspaceEditFilePreview, WorkspaceEditKind,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;

fn touches_only(previews: &[WorkspaceEditFilePreview], path: &str) -> bool {
    previews
        .iter()
        .all(|file| file.kind == WorkspaceEditKind::Edit && file.path == path)
}

fn matches_kind(action: &Value, kind: &str) -> bool {
    action.get("disabled").is_none_or(Value::is_null)
        && action["kind"].as_str().is_some_and(|found| {
            found
                .strip_prefix(kind)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
        })
}

/// The command an action carries: its name and arguments.
fn command_of(action: &Value) -> Option<(String, Vec<Value>)> {
    // An action is a command itself, or has one.
    let holder = if action["command"].is_string() {
        action
    } else {
        &action["command"]
    };
    let name = holder["command"].as_str()?.to_owned();
    let arguments = holder["arguments"].as_array().cloned().unwrap_or_default();
    Some((name, arguments))
}

impl Servers {
    /// Runs the actions of `kinds`, such as `source.organizeImports`, over a
    /// file that is about to be saved. Edits may change that file alone.
    /// A server's command runs only when its `commandsOnSave` in the daemon's
    /// configuration names it. The answer has the changed buffer, and what
    /// was left out in `result.skipped`.
    pub fn save_actions(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        buffers: &Mutex<Buffers>,
        path: &str,
        language: &str,
        kinds: &[String],
    ) -> Result<Response> {
        let mut skipped: Vec<String> = Vec::new();
        let mut changed: Option<WorkspaceEditBufferUpdate> = None;
        let servers: Vec<ServerConfig> = config
            .enabled()
            .filter(|server| {
                server.languages.iter().any(|served| served == language)
                    && server.features.contains(&LspFeature::CodeActions)
            })
            .cloned()
            .collect();
        for kind in kinds {
            for server in &servers {
                let answered = self.save_action(
                    workspace, config, buffers, path, language, kind, server, &mut skipped,
                );
                match answered {
                    Ok(Some(update)) => changed = Some(update),
                    Ok(None) => {}
                    Err(error) => skipped.push(format!("{}: {error:#}", server.name)),
                }
            }
        }
        Ok(Response::LspCommandExecuted {
            result: json!({"skipped": skipped}),
            applied_files: Vec::new(),
            buffers: changed.into_iter().collect(),
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn save_action(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        buffers: &Mutex<Buffers>,
        path: &str,
        language: &str,
        kind: &str,
        server: &ServerConfig,
        skipped: &mut Vec<String>,
    ) -> Result<Option<WorkspaceEditBufferUpdate>> {
        // Each action works on what the one before it left.
        let snapshot = buffers
            .lock()
            .map_err(|_| anyhow!("buffer state unavailable"))?
            .open(workspace, path)?;
        let Response::Buffer { text, revision, .. } = snapshot else {
            bail!("the file is not open");
        };
        let uri = self.validate_doc_request(workspace, config, path, &text)?;
        let answer = |result: LspServerResult| match result.error {
            Some(error) => Err(anyhow!("{error}")),
            None => Ok(result.result.unwrap_or(Value::Null)),
        };
        let actions = answer(self.run_server_call(server, |server| {
            server.sync_document(&uri, language, &text, revision)?;
            let start = json!({"line": 0, "character": 0});
            server.call(
                "textDocument/codeAction",
                json!({
                    "textDocument": {"uri": uri},
                    "range": {"start": start, "end": start},
                    "context": {"diagnostics": [], "only": [kind]},
                }),
            )
        }))?;
        let Some(action) = actions
            .as_array()
            .and_then(|actions| actions.iter().find(|action| matches_kind(action, kind)))
        else {
            return Ok(None);
        };
        let mut action = action.clone();
        if action["edit"].is_null() && command_of(&action).is_none() {
            action = answer(
                self.run_server_call(server, |server| server.call("codeAction/resolve", action)),
            )?;
        }
        let mut known = vec![BufferRevision {
            path: path.to_owned(),
            revision,
        }];
        let mut changed = None;
        if !action["edit"].is_null() {
            let documents = self.document_versions();
            let mut guard = buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?;
            let prepared = crate::workspace_edit::prepare_workspace_edit(
                workspace,
                &guard,
                &documents,
                &action["edit"],
                &known,
            )?;
            ensure!(
                touches_only(&prepared.previews, path),
                "{kind} wanted to change other files"
            );
            let (_, updates) = prepared.pending.execute(workspace, &mut guard, &known)?;
            if let Some(update) = updates.into_iter().next() {
                known[0].revision = update.revision;
                changed = Some(update);
            }
        }
        if let Some((command, arguments)) = command_of(&action) {
            if !server.commands_on_save.contains(&command) {
                skipped.push(format!(
                    "{} wants to run {command}, which its commandsOnSave doesn't list",
                    server.name
                ));
                return Ok(changed);
            }
            let ran = self.execute_command(
                workspace,
                config,
                buffers,
                server.name.clone(),
                command,
                arguments,
                known,
                Some(path),
            )?;
            if let Response::LspCommandExecuted { buffers, .. } = ran {
                changed = buffers.into_iter().next_back().or(changed);
            }
        }
        Ok(changed)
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
    /// With `only`, an edit of any other file is an error.
    #[allow(clippy::too_many_arguments)]
    pub fn execute_command(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        buffers: &std::sync::Mutex<crate::buffer::Buffers>,
        server_name: String,
        command: String,
        arguments: Vec<Value>,
        known_revisions: Vec<BufferRevision>,
        only: Option<&str>,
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
                if let Some(only) = only {
                    ensure!(
                        touches_only(&prepared.previews, only),
                        "an action on save may change only the saved file"
                    );
                }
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
                        current_known.push(BufferRevision {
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_covers_its_sub_kinds_only() {
        let action = |kind: &str| json!({"title": "x", "kind": kind});
        assert!(matches_kind(&action("source.fixAll"), "source.fixAll"));
        assert!(matches_kind(&action("source.fixAll.ruff"), "source.fixAll"));
        assert!(!matches_kind(&action("source.fixAllways"), "source.fixAll"));
        assert!(!matches_kind(&json!({"title": "x"}), "source.fixAll"));
        assert!(!matches_kind(
            &json!({"kind": "source.fixAll", "disabled": {"reason": "no"}}),
            "source.fixAll"
        ));
    }

    #[test]
    fn finds_the_command_of_both_shapes() {
        let flat = json!({"title": "x", "command": "fix", "arguments": [1]});
        let inside = json!({"title": "x", "command": {"title": "x", "command": "fix", "arguments": [1]}});
        for action in [flat, inside] {
            assert_eq!(command_of(&action), Some(("fix".into(), vec![json!(1)])));
        }
        assert_eq!(command_of(&json!({"title": "x", "edit": {}})), None);
    }
}
