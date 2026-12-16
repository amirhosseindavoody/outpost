//! Agent Client Protocol client (JSON-RPC 2.0, one message per line).
//!
//! Speaks the protocol Gemini (`--acp`) and Cursor (`agent acp`) implement:
//! `initialize`, `session/new`, `session/prompt`, `session/update`,
//! `session/request_permission`, and `session/cancel`. Cursor's `cursor/create_plan`
//! and `cursor/ask_question` requests become permission prompts so the turn
//! does not stall.

use super::{
    Launch, PendingPermission, PermissionReply, Session, ToolPatch, clip, file_name, kind_from_name,
    parse_tool_kind, parse_tool_status,
};
use crate::agent::process::{Process, lock, read_line};
use anyhow::{Context, Result, bail};
use outpost_protocol::{AgentEventBody, AgentPermissionOption, AgentPlanEntry};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::BufReader;
use std::process::ChildStdout;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const RPC_TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) struct AcpState {
    pub process: Arc<Process>,
    pending: Mutex<HashMap<i64, Sender<std::result::Result<Value, String>>>>,
    next_id: AtomicI64,
    prompt_id: AtomicI64,
}

pub(crate) fn command_args(launch: &Launch) -> Vec<String> {
    let mut args = launch.args.clone();
    if args.iter().any(|arg| {
        arg == "--agent-mock" || arg == "acp" || arg == "--acp" || arg == "--experimental-acp"
    }) {
        return args;
    }
    let name = file_name(&launch.program);
    if name == "gemini" {
        args.push("--acp".into());
        if let Some(model) = &launch.model {
            args.push("-m".into());
            args.push(model.clone());
        }
        return args;
    }
    if name == "claude-code-acp" {
        return args;
    }
    args.insert(0, "acp".into());
    args
}

pub(crate) fn start(session: Arc<Session>, prompt: String, env: Vec<(String, String)>) -> Result<()> {
    let args = command_args(&session.launch);
    let (process, stdout) = Process::spawn(
        &session.launch.program,
        &args,
        &session.launch.cwd,
        &env,
    )?;
    let acp = Arc::new(AcpState {
        process: Arc::clone(&process),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicI64::new(1),
        prompt_id: AtomicI64::new(-1),
    });
    session.set_process(Arc::clone(&process));
    session.set_acp(Arc::clone(&acp));
    let reader_session = Arc::clone(&session);
    let reader_acp = Arc::clone(&acp);
    thread::Builder::new()
        .name("outpost-agent".into())
        .spawn(move || {
            if let Err(error) = read_loop(&reader_session, &reader_acp, stdout) {
                if reader_session.holds(&process) {
                    reader_session.fail(format!("{error:#}"));
                }
            }
            reader_session.note_exit(&process, &process.stderr_tail());
        })
        .context("start agent reader")?;
    thread::Builder::new()
        .name("outpost-agent-rpc".into())
        .spawn(move || {
            if let Err(error) = handshake(&session, &acp, &prompt) {
                session.fail(format!("{error:#}"));
            }
        })
        .context("start agent handshake")?;
    Ok(())
}

pub(crate) fn follow_up(session: &Session, text: &str) -> Result<()> {
    let acp = session
        .acp_state()
        .context("agent process is not running")?;
    let remote = session
        .remote_id()
        .context("agent session is not ready")?;
    session.begin_turn();
    session.record_user(text);
    if let Err(error) = send_prompt(&acp, &remote, text) {
        session.fail(format!("{error:#}"));
        return Err(error);
    }
    Ok(())
}

pub(crate) fn notify_cancel(session: &Session) -> Result<()> {
    let Some(acp) = session.acp_state() else {
        return Ok(());
    };
    let Some(remote) = session.remote_id() else {
        return Ok(());
    };
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {"sessionId": remote}
    }))
}

pub(crate) fn answer(
    session: &Session,
    pending: &PendingPermission,
    option_id: Option<String>,
) -> Result<()> {
    let acp = session
        .acp_state()
        .context("agent process is not running")?;
    let id = pending
        .acp_id
        .clone()
        .context("permission request has no JSON-RPC id")?;
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": permission_result(pending, option_id),
    }))
}

fn handshake(session: &Session, acp: &AcpState, prompt: &str) -> Result<()> {
    rpc(
        acp,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false
            },
            "clientInfo": {
                "name": "outpost",
                "version": env!("CARGO_PKG_VERSION")
            }
        }),
    )?;
    let cwd = session
        .launch
        .cwd
        .to_str()
        .context("working folder must be UTF-8")?;
    let created = rpc(
        acp,
        "session/new",
        json!({"cwd": cwd, "mcpServers": []}),
    )?;
    let remote = created
        .get("sessionId")
        .and_then(|id| id.as_str())
        .context("agent did not return a session id")?
        .to_owned();
    session.set_remote_id(&remote);
    capture_models(session, &created);
    if let Some(model) = session.launch.model.clone()
        && file_name(&session.launch.program) != "gemini"
    {
        // Best effort. Agents that have no `session/set_model` keep their default.
        let _ = rpc(
            acp,
            "session/set_model",
            json!({"sessionId": remote, "modelId": model}),
        );
    }
    session.begin_turn();
    session.record_user(prompt);
    send_prompt(acp, &remote, prompt)?;
    Ok(())
}

fn send_prompt(acp: &AcpState, remote: &str, text: &str) -> Result<()> {
    let id = acp.next_id.fetch_add(1, Ordering::Relaxed);
    acp.prompt_id.store(id, Ordering::SeqCst);
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {
            "sessionId": remote,
            "prompt": [{"type": "text", "text": text}]
        }
    }))
}

fn rpc(acp: &AcpState, method: &str, params: Value) -> Result<Value> {
    let id = acp.next_id.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = mpsc::channel();
    lock(&acp.pending).insert(id, sender);
    if let Err(error) = acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })) {
        lock(&acp.pending).remove(&id);
        return Err(error);
    }
    match receiver.recv_timeout(RPC_TIMEOUT) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => bail!("{method} failed: {error}"),
        Err(_) => {
            lock(&acp.pending).remove(&id);
            bail!("{method} timed out");
        }
    }
}

fn read_loop(session: &Session, acp: &AcpState, stdout: ChildStdout) -> Result<()> {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
        if read_line(&mut reader, &mut buf)?.is_none() {
            return Ok(());
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim();
        if line.is_empty() || !line.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        dispatch(session, acp, &value);
    }
}

fn dispatch(session: &Session, acp: &AcpState, value: &Value) {
    let method = value.get("method").and_then(|method| method.as_str());
    let id = value.get("id").filter(|id| !id.is_null());
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    match (method, id) {
        (Some(method), Some(id)) => handle_request(session, acp, method, id, &params),
        (Some(method), None) => handle_notification(session, method, &params),
        (None, Some(id)) => handle_response(session, acp, id, value),
        _ => {}
    }
}

fn handle_response(session: &Session, acp: &AcpState, id: &Value, value: &Value) {
    let Some(id) = id.as_i64() else {
        return;
    };
    if let Some(sender) = lock(&acp.pending).remove(&id) {
        let result = if let Some(error) = value.get("error") {
            Err(json_error(error))
        } else {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        };
        let _ = sender.send(result);
        return;
    }
    if acp.prompt_id.load(Ordering::SeqCst) != id {
        return;
    }
    if let Some(error) = value.get("error") {
        session.fail(json_error(error));
        return;
    }
    let stop = value
        .pointer("/result/stopReason")
        .and_then(|reason| reason.as_str())
        .map(str::to_owned);
    session.finish_turn(stop);
}

fn handle_notification(session: &Session, method: &str, params: &Value) {
    match method {
        "session/update" => {
            let update = params.get("update").unwrap_or(params);
            apply_update(session, update);
        }
        "cursor/update_todos" => {
            if let Some(entries) = plan_entries(params.get("todos").or_else(|| params.get("entries")))
            {
                session.append(AgentEventBody::Plan { entries });
            }
        }
        _ => {}
    }
}

fn handle_request(session: &Session, acp: &AcpState, method: &str, id: &Value, params: &Value) {
    match method {
        "session/request_permission" => {
            if let Some(tool) = params.get("toolCall").and_then(tool_patch) {
                session.emit_tool(tool);
            }
            session.begin_permission(acp_permission(id, params));
        }
        "cursor/create_plan" => {
            let text = params
                .get("plan")
                .and_then(|plan| plan.as_str())
                .or_else(|| params.get("overview").and_then(|plan| plan.as_str()))
                .unwrap_or("");
            if !text.is_empty() {
                session.append(AgentEventBody::Plan {
                    entries: vec![AgentPlanEntry {
                        content: clip(text, 8_000),
                        status: "pending".into(),
                        priority: None,
                    }],
                });
            }
            if let Some(entries) = plan_entries(params.get("todos")) {
                session.append(AgentEventBody::Plan { entries });
            }
            session.begin_permission(PendingPermission {
                request_id: id_string(id),
                title: params
                    .get("name")
                    .and_then(|name| name.as_str())
                    .unwrap_or("Approve this plan?")
                    .to_owned(),
                options: allow_reject(),
                tool_call_id: None,
                acp_id: Some(id.clone()),
                reply: PermissionReply::CursorPlan,
                question_id: None,
            });
        }
        "cursor/ask_question" => session.begin_permission(question_permission(id, params)),
        _ => {
            let _ = method_not_found(&acp.process, id, method);
        }
    }
}

fn apply_update(session: &Session, update: &Value) {
    let mapped = map_update(update);
    for text in mapped.assistant {
        if !text.is_empty() {
            session.append(AgentEventBody::AssistantText { text });
        }
    }
    for text in mapped.thought {
        if !text.is_empty() {
            session.append(AgentEventBody::Thought { text });
        }
    }
    for tool in mapped.tools {
        session.emit_tool(tool);
    }
    if !mapped.plan.is_empty() {
        session.append(AgentEventBody::Plan {
            entries: mapped.plan,
        });
    }
}

pub(crate) struct Mapped {
    pub assistant: Vec<String>,
    pub thought: Vec<String>,
    pub tools: Vec<ToolPatch>,
    pub plan: Vec<AgentPlanEntry>,
}

pub(crate) fn map_update(update: &Value) -> Mapped {
    let mut mapped = Mapped {
        assistant: Vec::new(),
        thought: Vec::new(),
        tools: Vec::new(),
        plan: Vec::new(),
    };
    match update.get("sessionUpdate").and_then(|kind| kind.as_str()) {
        Some("agent_message_chunk" | "agent_message") => {
            let text = content_text(update.get("content").unwrap_or(&Value::Null));
            if !text.is_empty() {
                mapped.assistant.push(clip(&text, super::MAX_TEXT));
            }
        }
        Some("agent_thought_chunk" | "agent_thought") => {
            let text = content_text(update.get("content").unwrap_or(&Value::Null));
            if !text.is_empty() {
                mapped.thought.push(clip(&text, super::MAX_TEXT));
            }
        }
        Some("tool_call" | "tool_call_update") => {
            if let Some(tool) = tool_patch(update) {
                mapped.tools.push(tool);
            }
        }
        Some("plan") => {
            if let Some(entries) = plan_entries(update.get("entries")) {
                mapped.plan = entries;
            }
        }
        _ => {}
    }
    mapped
}

fn tool_patch(update: &Value) -> Option<ToolPatch> {
    let id = update.get("toolCallId").and_then(|id| id.as_str())?;
    let mut patch = ToolPatch {
        id: id.to_owned(),
        title: update
            .get("title")
            .and_then(|title| title.as_str())
            .map(str::to_owned),
        kind: update
            .get("kind")
            .and_then(|kind| kind.as_str())
            .map(parse_tool_kind),
        status: update
            .get("status")
            .and_then(|status| status.as_str())
            .map(parse_tool_status),
        command: None,
        diff: None,
        locations: None,
        output: None,
        raw_input: None,
    };
    if let Some(raw) = update.get("rawInput").filter(|raw| !raw.is_null()) {
        patch.command = raw
            .get("command")
            .and_then(|command| command.as_str())
            .map(str::to_owned);
        patch.raw_input = Some(clip(&raw.to_string(), 8_000));
    }
    if let Some(name) = update.get("name").and_then(|name| name.as_str())
        && patch.kind.is_none()
    {
        patch.kind = Some(kind_from_name(name));
    }
    if let Some(content) = update.get("content").and_then(|content| content.as_array()) {
        let mut locations = Vec::new();
        for item in content {
            match item.get("type").and_then(|kind| kind.as_str()) {
                Some("diff") => {
                    let path = item.get("path").and_then(|path| path.as_str()).unwrap_or("");
                    let old = item.get("oldText").and_then(|text| text.as_str()).unwrap_or("");
                    let new = item.get("newText").and_then(|text| text.as_str()).unwrap_or("");
                    patch.diff = Some(clip(
                        &format!("--- a/{path}\n+++ b/{path}\n{old}\n---\n{new}"),
                        super::MAX_TEXT,
                    ));
                    if !path.is_empty() {
                        locations.push(path.to_owned());
                    }
                }
                Some("content") => {
                    let text = content_text(item.get("content").unwrap_or(item));
                    if !text.is_empty() {
                        patch.output = Some(clip(&text, super::MAX_TEXT));
                    }
                }
                _ => {}
            }
        }
        if !locations.is_empty() {
            patch.locations = Some(locations);
        }
    }
    if let Some(locations) = update.get("locations").and_then(|locations| locations.as_array()) {
        let paths: Vec<_> = locations
            .iter()
            .filter_map(|location| location.get("path").and_then(|path| path.as_str()))
            .map(str::to_owned)
            .collect();
        if !paths.is_empty() {
            patch.locations = Some(paths);
        }
    }
    Some(patch)
}

fn acp_permission(id: &Value, params: &Value) -> PendingPermission {
    let mut options = params
        .get("options")
        .and_then(|options| options.as_array())
        .map(|options| {
            options
                .iter()
                .filter_map(|option| {
                    Some(AgentPermissionOption {
                        id: option.get("optionId")?.as_str()?.to_owned(),
                        name: option
                            .get("name")
                            .and_then(|name| name.as_str())
                            .unwrap_or("Choose")
                            .to_owned(),
                        kind: option
                            .get("kind")
                            .and_then(|kind| kind.as_str())
                            .unwrap_or("allow_once")
                            .to_owned(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if options.is_empty() {
        options = allow_reject();
    }
    let title = params
        .get("title")
        .and_then(|title| title.as_str())
        .or_else(|| {
            params
                .pointer("/toolCall/title")
                .and_then(|title| title.as_str())
        })
        .unwrap_or("Permission requested");
    let tool_call_id = params
        .pointer("/toolCall/toolCallId")
        .or_else(|| params.pointer("/subject/toolCall/toolCallId"))
        .and_then(|id| id.as_str())
        .map(str::to_owned);
    PendingPermission {
        request_id: id_string(id),
        title: title.to_owned(),
        options,
        tool_call_id,
        acp_id: Some(id.clone()),
        reply: PermissionReply::Acp,
        question_id: None,
    }
}

fn question_permission(id: &Value, params: &Value) -> PendingPermission {
    let question = params.pointer("/questions/0");
    let question_id = question
        .and_then(|question| question.get("id"))
        .and_then(|id| id.as_str())
        .unwrap_or("question")
        .to_owned();
    let title = question
        .and_then(|question| question.get("prompt"))
        .and_then(|prompt| prompt.as_str())
        .or_else(|| params.get("title").and_then(|title| title.as_str()))
        .unwrap_or("Question");
    let options = question
        .and_then(|question| question.get("options"))
        .and_then(|options| options.as_array())
        .map(|options| {
            options
                .iter()
                .filter_map(|option| {
                    let id = option.get("id").and_then(|id| id.as_str())?;
                    let name = option
                        .get("label")
                        .or_else(|| option.get("name"))
                        .and_then(|name| name.as_str())
                        .unwrap_or(id);
                    Some(AgentPermissionOption {
                        id: id.to_owned(),
                        name: name.to_owned(),
                        kind: "allow_once".into(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .filter(|options| !options.is_empty())
        .unwrap_or_else(allow_reject);
    PendingPermission {
        request_id: id_string(id),
        title: title.to_owned(),
        options,
        tool_call_id: None,
        acp_id: Some(id.clone()),
        reply: PermissionReply::CursorQuestion,
        question_id: Some(question_id),
    }
}

fn permission_result(pending: &PendingPermission, option_id: Option<String>) -> Value {
    match pending.reply {
        PermissionReply::Acp => {
            if let Some(option_id) = option_id {
                json!({"outcome": {"outcome": "selected", "optionId": option_id}})
            } else {
                json!({"outcome": {"outcome": "cancelled"}})
            }
        }
        PermissionReply::CursorPlan => {
            json!({"approved": super::option_allows(option_id.as_deref(), &pending.options)})
        }
        PermissionReply::CursorQuestion => {
            let mut answers = serde_json::Map::new();
            if let (Some(question), Some(option)) = (&pending.question_id, option_id) {
                answers.insert(question.clone(), Value::String(option));
            }
            json!({"answers": answers})
        }
        PermissionReply::Claude => Value::Null,
    }
}

fn plan_entries(value: Option<&Value>) -> Option<Vec<AgentPlanEntry>> {
    let entries = value?.as_array()?;
    let entries: Vec<_> = entries
        .iter()
        .filter_map(|entry| {
            let content = entry
                .get("content")
                .or_else(|| entry.get("text"))
                .and_then(|content| content.as_str())?;
            let status = entry
                .get("status")
                .and_then(|status| status.as_str())
                .unwrap_or("pending");
            Some(AgentPlanEntry {
                content: clip(content, 2_000),
                status: status.to_owned(),
                priority: entry
                    .get("priority")
                    .and_then(|priority| priority.as_str())
                    .map(str::to_owned),
            })
        })
        .collect();
    if entries.is_empty() { None } else { Some(entries) }
}

fn content_text(content: &Value) -> String {
    if let Some(text) = content.get("text").and_then(|text| text.as_str())
        && content.get("type").and_then(|kind| kind.as_str()).unwrap_or("text") == "text"
    {
        return text.to_owned();
    }
    if let Some(blocks) = content.as_array() {
        return blocks
            .iter()
            .filter_map(|block| {
                let kind = block.get("type").and_then(|kind| kind.as_str()).unwrap_or("text");
                if kind == "text" {
                    block.get("text").and_then(|text| text.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("");
    }
    if let Some(inner) = content.get("content") {
        return content_text(inner);
    }
    String::new()
}

fn capture_models(session: &Session, created: &Value) {
    let Some(models) = created
        .pointer("/models/availableModels")
        .and_then(|models| models.as_array())
    else {
        return;
    };
    let names: Vec<String> = models
        .iter()
        .filter_map(|model| {
            model
                .get("name")
                .and_then(|name| name.as_str())
                .or_else(|| model.get("modelId").and_then(|name| name.as_str()))
                .map(str::to_owned)
        })
        .collect();
    session.set_available_models(names);
}

fn method_not_found(process: &Process, id: &Value, method: &str) -> Result<()> {
    process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {"code": -32601, "message": format!("{method} is not supported by Outpost")}
    }))
}

fn json_error(error: &Value) -> String {
    let message = error
        .get("message")
        .and_then(|message| message.as_str())
        .unwrap_or("agent request failed");
    let code = error.get("code").and_then(|code| code.as_i64()).unwrap_or(-1);
    format!("{message} ({code})")
}

fn id_string(id: &Value) -> String {
    match id {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        other => other.to_string(),
    }
}

pub(crate) fn allow_reject() -> Vec<AgentPermissionOption> {
    vec![
        AgentPermissionOption {
            id: "allow-once".into(),
            name: "Allow once".into(),
            kind: "allow_once".into(),
        },
        AgentPermissionOption {
            id: "reject-once".into(),
            name: "Reject".into(),
            kind: "reject_once".into(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_and_gemini_commands_enter_acp_mode() {
        let cursor = Launch {
            program: "agent".into(),
            args: Vec::new(),
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
        };
        assert_eq!(command_args(&cursor), vec!["acp".to_owned()]);
        let gemini = Launch {
            program: "/usr/bin/gemini".into(),
            args: Vec::new(),
            cwd: "/work".into(),
            model: Some("gemini-2.5".into()),
            backend: outpost_protocol::AgentBackend::Acp,
        };
        assert_eq!(
            command_args(&gemini),
            vec!["--acp".to_owned(), "-m".into(), "gemini-2.5".into()]
        );
        let mock = Launch {
            program: "outpostd".into(),
            args: vec!["--agent-mock".into(), "acp".into()],
            cwd: "/work".into(),
            model: None,
            backend: outpost_protocol::AgentBackend::Acp,
        };
        assert_eq!(command_args(&mock), mock.args);
    }

    #[test]
    fn maps_message_chunks_tools_and_plans() {
        let message = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": "Hello"}
        });
        assert_eq!(map_update(&message).assistant, vec!["Hello".to_owned()]);
        let tool = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-1",
            "title": "Run echo",
            "kind": "execute",
            "status": "pending",
            "rawInput": {"command": "echo hi"}
        });
        let mapped = map_update(&tool);
        assert_eq!(mapped.tools.len(), 1);
        assert_eq!(mapped.tools[0].command.as_deref(), Some("echo hi"));
        assert_eq!(mapped.tools[0].kind, Some(outpost_protocol::AgentToolKind::Execute));
    }
}
