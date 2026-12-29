//! Agent Client Protocol client (JSON-RPC 2.0, one message per line).
//!
//! Speaks the protocol used by Gemini, Cursor, and GitHub Copilot:
//! `initialize`, `session/new`, `session/prompt`, `session/update`,
//! `session/request_permission`, and `session/cancel`. Cursor's `cursor/create_plan`
//! and `cursor/ask_question` requests become permission prompts so the turn
//! does not stall.

mod title;

pub(super) use title::ToolTitle;

use super::{
    Launch, PendingPermission, PermissionReply, Session, ToolPatch, clip, file_name,
    kind_from_name, parse_tool_kind, parse_tool_status,
};
use crate::agent::process::{Process, lock, read_line};
use anyhow::{Context, Result, bail};
use outpost_protocol::{AgentEventBody, AgentPermissionOption, AgentPlanEntry, AgentStatus};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::BufReader;
use std::process::ChildStdout;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const RPC_TIMEOUT: Duration = Duration::from_secs(20);

pub(crate) struct AcpState {
    pub process: Arc<Process>,
    pending: Mutex<HashMap<i64, Sender<std::result::Result<Value, String>>>>,
    next_id: AtomicI64,
    prompt_id: AtomicI64,
    replaying: AtomicBool,
    disconnected: AtomicBool,
}

pub(crate) fn command_args(launch: &Launch) -> Vec<String> {
    let mut args = launch.args.clone();
    if args.iter().any(|arg| arg == "--agent-mock") {
        return args;
    }
    let name = file_name(&launch.program);
    if name == "gemini" {
        if !args
            .iter()
            .any(|arg| arg == "--acp" || arg == "--experimental-acp")
        {
            args.push(gemini_acp_flag(&launch.program).to_owned());
        }
        if let Some(model) = launch.model.as_deref() {
            push_model_flag(&mut args, "-m", model);
        }
        // `--skip-trust` trusts this workspace for the process. `--yolo` also
        // approves every tool, so a trusted outpost workspace does not pass it.
        if launch.trust_workspace {
            push_flag(&mut args, "--skip-trust");
        }
        return args;
    }
    if name == "claude-code-acp" {
        return args;
    }
    if name == "copilot" {
        push_flag(&mut args, "--acp");
        if let Some(model) = launch.model.as_deref() {
            push_model_flag(&mut args, "--model", model);
        }
        return args;
    }
    let cursor = name == "agent" || name == "cursor-agent";
    if cursor && let Some(model) = launch.model.as_deref() {
        // `--model` is a global option and has to precede the `acp` subcommand.
        insert_model_before_acp(&mut args, model);
    }
    if cursor && launch.trust_workspace {
        // `--trust` is global and has to precede the `acp` subcommand.
        insert_flag_before_acp(&mut args, "--trust");
    }
    if !args
        .iter()
        .any(|arg| arg == "acp" || arg == "--acp" || arg == "--experimental-acp")
    {
        if cursor {
            args.push("acp".into());
        } else {
            args.insert(0, "acp".into());
        }
    }
    args
}

/// Gemini renamed `--experimental-acp` to `--acp`. Older builds only accept the old flag.
fn gemini_acp_flag(program: &str) -> &'static str {
    gemini_help(program)
        .as_deref()
        .map(gemini_acp_flag_from_help)
        .unwrap_or("--acp")
}

fn gemini_acp_flag_from_help(help: &str) -> &'static str {
    if help_has_flag(help, "--experimental-acp") && !help_has_flag(help, "--acp") {
        "--experimental-acp"
    } else {
        "--acp"
    }
}

fn help_has_flag(help: &str, flag: &str) -> bool {
    help.match_indices(flag).any(|(index, _)| {
        let before = help[..index].chars().next_back();
        let after = help[index + flag.len()..].chars().next();
        let before_ok =
            before.is_none_or(|ch| ch.is_whitespace() || matches!(ch, '[' | ',' | '(' | '{'));
        let after_ok = after.is_none_or(|ch| !ch.is_ascii_alphanumeric() && ch != '-' && ch != '_');
        before_ok && after_ok
    })
}

fn gemini_help(program: &str) -> Option<String> {
    use std::process::Stdio;

    let mut child = crate::host::command(program)
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let read_out = thread::spawn(move || read_pipe(stdout));
    let read_err = thread::spawn(move || read_pipe(stderr));
    let deadline = Instant::now() + Duration::from_secs(2);
    let finished = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() >= deadline => {
                let _ = crate::host::stop(&mut child);
                let _ = child.wait();
                break false;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                let _ = crate::host::stop(&mut child);
                let _ = child.wait();
                break false;
            }
        }
    };
    let mut text = read_out.join().unwrap_or_default();
    text.push_str(&read_err.join().unwrap_or_default());
    if finished && !text.is_empty() {
        Some(text)
    } else {
        None
    }
}

fn read_pipe(pipe: Option<impl std::io::Read>) -> String {
    use std::io::Read;
    let Some(pipe) = pipe else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = pipe.take(32 * 1024).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn model_flag_present(args: &[String]) -> bool {
    args.iter()
        .any(|arg| arg == "--model" || arg == "-m" || arg.starts_with("--model="))
}

fn push_model_flag(args: &mut Vec<String>, flag: &str, model: &str) {
    if model_flag_present(args) {
        return;
    }
    args.push(flag.to_owned());
    args.push(model.to_owned());
}

fn insert_model_before_acp(args: &mut Vec<String>, model: &str) {
    if model_flag_present(args) {
        return;
    }
    let at = args.iter().position(|arg| arg == "acp").unwrap_or(0);
    args.insert(at, model.to_owned());
    args.insert(at, "--model".into());
}

fn push_flag(args: &mut Vec<String>, flag: &str) {
    if !flag_present(args, flag) {
        args.push(flag.to_owned());
    }
}

fn insert_flag_before_acp(args: &mut Vec<String>, flag: &str) {
    if flag_present(args, flag) {
        return;
    }
    let at = args
        .iter()
        .position(|arg| arg == "acp")
        .unwrap_or(args.len());
    args.insert(at, flag.to_owned());
}

fn flag_present(args: &[String], flag: &str) -> bool {
    args.iter().any(|arg| {
        arg == flag
            || arg
                .strip_prefix(flag)
                .is_some_and(|rest| rest.starts_with('='))
    })
}

pub(crate) fn start(
    session: Arc<Session>,
    prompt: String,
    env: Vec<(String, String)>,
    follow_up: bool,
) -> Result<()> {
    let mut env = env;
    env.extend(crate::pty::outpost_environment(
        &format!("agent:{}", session.id),
        &session.root,
    ));
    let mut launch = session.launch.clone();
    launch.trust_workspace = crate::trust::is_trusted(&session.root);
    // Copilot loads repository instructions in ACP mode without a trust prompt.
    // Its --trust-folder flag works only in prompt mode and conflicts with --acp.
    let child = if file_name(&launch.program) == "copilot" && !launch.trust_workspace {
        None
    } else {
        let args = command_args(&launch);
        Some(Process::spawn(&launch.program, &args, &launch.cwd, &env)?)
    };
    let replay = follow_up.then(|| session.prompt_with_replay(&prompt));
    session.prepare_turn(if follow_up {
        AgentStatus::Resuming
    } else {
        AgentStatus::Starting
    });
    // The prompt is part of the session even when `session/new` is rejected.
    session.record_user(&prompt);
    let Some((process, stdout)) = child else {
        session.fail("GitHub Copilot requires workspace trust.");
        return Ok(());
    };
    let acp = Arc::new(AcpState {
        process: Arc::clone(&process),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicI64::new(1),
        prompt_id: AtomicI64::new(-1),
        replaying: AtomicBool::new(false),
        disconnected: AtomicBool::new(false),
    });
    session.set_process(Arc::clone(&process));
    session.set_acp(Arc::clone(&acp));
    let reader_session = Arc::clone(&session);
    let reader_acp = Arc::clone(&acp);
    if let Err(error) = thread::Builder::new()
        .name("outpost-agent".into())
        .spawn(move || {
            let read_error = read_loop(&reader_session, &reader_acp, stdout).err();
            let _action = lock(&reader_session.actions);
            {
                let mut pending = lock(&reader_acp.pending);
                reader_acp.disconnected.store(true, Ordering::SeqCst);
                pending.clear();
            }
            if !reader_session.holds(&process)
                || matches!(
                    reader_session.status(),
                    AgentStatus::Starting | AgentStatus::Resuming
                )
            {
                // An in-flight handshake reports its own failure.
                return;
            }
            if let Some(error) = read_error.filter(|_| reader_session.holds(&process)) {
                reader_session.fail(format!("{error:#}"));
            }
            reader_session.note_exit(&process, &process.stderr_tail());
        })
    {
        session.fail(format!("start agent reader: {error}"));
        return Err(error).context("start agent reader");
    }
    let handshake_session = Arc::clone(&session);
    if let Err(error) = thread::Builder::new()
        .name("outpost-agent-rpc".into())
        .spawn(move || {
            if let Err(error) = handshake(&handshake_session, &acp, &prompt, replay.as_deref()) {
                let _action = lock(&handshake_session.actions);
                if handshake_session.holds(&acp.process) {
                    let stderr = acp.process.stderr_tail();
                    let message = if stderr.is_empty() {
                        format!("{error:#}")
                    } else {
                        format!("{error:#}: {stderr}")
                    };
                    handshake_session.fail(message);
                }
            }
        })
    {
        session.fail(format!("start agent handshake: {error}"));
        return Err(error).context("start agent handshake");
    }
    Ok(())
}

pub(crate) fn follow_up(session: &Session, text: &str) -> bool {
    if file_name(&session.launch.program) == "copilot" && !crate::trust::is_trusted(&session.root) {
        // The workspace trust choice can change between turns.
        return false;
    }
    let (Some(acp), Some(remote)) = (session.acp_state(), session.remote_id()) else {
        return false;
    };
    if acp.prompt_id.load(Ordering::SeqCst) != -1 || send_prompt(&acp, &remote, text).is_err() {
        session.stop_process();
        session.set_status(AgentStatus::Done);
        return false;
    }
    session.prepare_turn(AgentStatus::Running);
    session.record_user(text);
    true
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

fn handshake(session: &Session, acp: &AcpState, prompt: &str, replay: Option<&str>) -> Result<()> {
    let program = file_name(&session.launch.program);
    let copilot = program == "copilot";
    let mut capabilities = json!({
        "fs": {"readTextFile": false, "writeTextFile": false},
        "terminal": false
    });
    if copilot {
        capabilities["_meta"] = json!({"github.com/copilot": {"interactive": true}});
    }
    let initialized = rpc(
        acp,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": capabilities,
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
    let restored = if let Some(id) = replay.and_then(|_| session.resume_id()) {
        restore(acp, &initialized, cwd, &id).map(|result| (id, result))
    } else {
        None
    };
    let (remote, settings, prompt) = if let Some((id, settings)) = restored {
        (id, settings, prompt)
    } else {
        let created =
            rpc(acp, "session/new", json!({"cwd": cwd, "mcpServers": []})).map_err(|error| {
                if copilot && error.to_string().contains("Authentication required") {
                    error.context("Run `copilot login` on the workspace host")
                } else {
                    error
                }
            })?;
        let id = created
            .get("sessionId")
            .and_then(Value::as_str)
            .context("agent did not return a session id")?
            .to_owned();
        (id, created, replay.unwrap_or(prompt))
    };
    {
        let _action = lock(&session.actions);
        if !session.holds(&acp.process) {
            return Ok(());
        }
        session.set_remote_id(&remote);
        session.set_available_models(available_models(&settings, copilot));
    }
    if let Some(model) = session.launch.model.as_deref()
        && program != "gemini"
        && !copilot
    {
        // Best effort. Agents that have no `session/set_model` keep their default.
        let _ = rpc(
            acp,
            "session/set_model",
            json!({"sessionId": remote, "modelId": model}),
        );
    }
    let _action = lock(&session.actions);
    if !session.holds(&acp.process) {
        return Ok(());
    }
    session.set_status(AgentStatus::Running);
    send_prompt(acp, &remote, prompt)?;
    Ok(())
}

fn restore(acp: &AcpState, initialized: &Value, cwd: &str, id: &str) -> Option<Value> {
    let caps = initialized.get("agentCapabilities")?;
    let params = json!({"sessionId": id, "cwd": cwd, "mcpServers": []});
    if caps
        .pointer("/sessionCapabilities/resume")
        .is_some_and(Value::is_object)
        && let Ok(result) = rpc(acp, "session/resume", params.clone())
    {
        return Some(result);
    }
    if caps.get("loadSession").and_then(Value::as_bool) == Some(true) {
        // Outpost already has this history. ACP sends it again during load.
        acp.replaying.store(true, Ordering::SeqCst);
        let result = rpc(acp, "session/load", params).ok();
        acp.replaying.store(false, Ordering::SeqCst);
        return result;
    }
    None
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
    {
        let mut pending = lock(&acp.pending);
        anyhow::ensure!(
            !acp.disconnected.load(Ordering::SeqCst),
            "{method}: agent process exited"
        );
        pending.insert(id, sender);
    }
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
        Err(mpsc::RecvTimeoutError::Disconnected) => bail!("{method}: agent process exited"),
        Err(mpsc::RecvTimeoutError::Timeout) => {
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
    let _action = lock(&session.actions);
    if !session.holds(&acp.process) {
        return;
    }
    let method = value.get("method").and_then(|method| method.as_str());
    let id = value.get("id").filter(|id| !id.is_null());
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    match (method, id) {
        (Some(method), Some(id)) => handle_request(session, acp, method, id, &params),
        (Some(method), None) if !acp.replaying.load(Ordering::SeqCst) => {
            handle_notification(session, method, &params);
        }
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
    if acp
        .prompt_id
        .compare_exchange(id, -1, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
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
            if let Some(entries) =
                plan_entries(params.get("todos").or_else(|| params.get("entries")))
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
            if let Some(update) = params.get("toolCall")
                && let Some(tool) = tool_patch(update)
            {
                session.emit_tool(tool, Some(update));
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
                claude_input: None,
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
        session.emit_tool(tool, Some(update));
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
    let mut output_parts = Vec::new();
    if let Some(content) = update.get("content").and_then(|content| content.as_array()) {
        let mut locations = Vec::new();
        for item in content {
            match item.get("type").and_then(|kind| kind.as_str()) {
                Some("diff") => {
                    let path = item
                        .get("path")
                        .and_then(|path| path.as_str())
                        .unwrap_or("");
                    let old = item
                        .get("oldText")
                        .and_then(|text| text.as_str())
                        .unwrap_or("");
                    let new = item
                        .get("newText")
                        .and_then(|text| text.as_str())
                        .unwrap_or("");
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
                        output_parts.push(text);
                    }
                }
                _ => {
                    let text = content_text(item);
                    if !text.is_empty() {
                        output_parts.push(text);
                    }
                }
            }
        }
        if !locations.is_empty() {
            patch.locations = Some(locations);
        }
    } else if let Some(content) = update.get("content") {
        let text = content_text(content);
        if !text.is_empty() {
            output_parts.push(text);
        }
    }
    if !output_parts.is_empty() {
        // A later update replaces the previous output. It does not append.
        patch.output = Some(clip(&output_parts.join("\n"), super::MAX_TEXT));
    }
    apply_raw_output(&mut patch, update);
    if let Some(locations) = update
        .get("locations")
        .and_then(|locations| locations.as_array())
    {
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
        claude_input: None,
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
        claude_input: None,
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
    if entries.is_empty() {
        None
    } else {
        Some(entries)
    }
}

/// Cursor often finishes a command with `rawOutput` (`stdout`, `stderr`,
/// `exitCode`) and leaves the earlier content, such as "Not in allowlist",
/// unchanged. That result replaces the previous output.
fn apply_raw_output(patch: &mut ToolPatch, update: &Value) {
    let raw = update
        .get("rawOutput")
        .filter(|value| !value.is_null())
        .or_else(|| update.get("output").filter(|value| !value.is_null()));
    let Some(raw) = raw else {
        return;
    };
    let Some((text, exit)) = raw_tool_output(raw) else {
        return;
    };
    patch.output = Some(clip(&text, super::MAX_TEXT));
    if exit.is_some_and(|code| code != 0)
        && matches!(
            patch.status,
            None | Some(outpost_protocol::AgentToolStatus::Completed)
        )
    {
        patch.status = Some(outpost_protocol::AgentToolStatus::Failed);
    }
}

fn raw_tool_output(value: &Value) -> Option<(String, Option<i64>)> {
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        return Some((text.to_owned(), None));
    }
    let obj = value.as_object()?;
    if let Some(error) = obj.get("error").and_then(|error| error.as_str()) {
        let error = error.trim();
        if !error.is_empty() {
            return Some((error.to_owned(), None));
        }
    }
    let exit = obj
        .get("exitCode")
        .or_else(|| obj.get("exit_code"))
        .and_then(|code| code.as_i64());
    let stdout = obj.get("stdout").and_then(|text| text.as_str());
    let stderr = obj.get("stderr").and_then(|text| text.as_str());
    if exit.is_some() || stdout.is_some() || stderr.is_some() {
        let mut parts = Vec::new();
        if let Some(code) = exit {
            parts.push(format!("Exit code: {code}"));
        }
        if let Some(text) = stdout.map(str::trim_end).filter(|text| !text.is_empty()) {
            parts.push(text.to_owned());
        }
        if let Some(text) = stderr.map(str::trim_end).filter(|text| !text.is_empty()) {
            parts.push(text.to_owned());
        }
        if parts.is_empty() {
            return None;
        }
        return Some((parts.join("\n\n"), exit));
    }
    for key in ["content", "output"] {
        if let Some(text) = obj
            .get(key)
            .and_then(|text| text.as_str())
            .map(str::trim_end)
            .filter(|text| !text.is_empty())
        {
            return Some((text.to_owned(), None));
        }
    }
    None
}

fn content_text(content: &Value) -> String {
    if let Some(text) = content.get("text").and_then(|text| text.as_str())
        && content
            .get("type")
            .and_then(|kind| kind.as_str())
            .unwrap_or("text")
            == "text"
    {
        return text.to_owned();
    }
    if let Some(blocks) = content.as_array() {
        return blocks
            .iter()
            .filter_map(|block| {
                let kind = block
                    .get("type")
                    .and_then(|kind| kind.as_str())
                    .unwrap_or("text");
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

fn available_models(created: &Value, use_ids: bool) -> Vec<String> {
    let Some(models) = created
        .pointer("/models/availableModels")
        .and_then(|models| models.as_array())
    else {
        return Vec::new();
    };
    let fields = if use_ids {
        ["modelId", "name"]
    } else {
        ["name", "modelId"]
    };
    models
        .iter()
        .filter_map(|model| fields.iter().find_map(|field| model[*field].as_str()))
        .map(str::to_owned)
        .collect()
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
    let code = error
        .get("code")
        .and_then(|code| code.as_i64())
        .unwrap_or(-1);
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
            trust_workspace: false,
        };
        assert_eq!(
            command_args(&cursor),
            vec!["--model".to_owned(), "composer".into(), "acp".into()]
        );
        let mut trusted = cursor.clone();
        trusted.trust_workspace = true;
        assert_eq!(
            command_args(&trusted),
            vec![
                "--model".to_owned(),
                "composer".into(),
                "--trust".into(),
                "acp".into()
            ]
        );
        let cursor_agent = Launch {
            program: "/usr/local/bin/cursor-agent".into(),
            args: vec!["acp".into()],
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(
            command_args(&cursor_agent),
            vec![
                "--model".to_owned(),
                "composer".into(),
                "--trust".into(),
                "acp".into()
            ]
        );
        let pinned = Launch {
            program: "agent".into(),
            args: vec![
                "--trust".into(),
                "--model".into(),
                "fixed".into(),
                "acp".into(),
            ],
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(
            command_args(&pinned),
            vec![
                "--trust".to_owned(),
                "--model".into(),
                "fixed".into(),
                "acp".into()
            ]
        );
        let gemini = Launch {
            program: "/no/such/gemini".into(),
            args: Vec::new(),
            cwd: "/work".into(),
            model: Some("gemini-2.5".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: false,
        };
        let gemini_args = command_args(&gemini);
        assert!(
            gemini_args
                .iter()
                .any(|arg| arg == "--acp" || arg == "--experimental-acp"),
            "{gemini_args:?}"
        );
        assert!(
            gemini_args
                .windows(2)
                .any(|pair| pair[0] == "-m" && pair[1] == "gemini-2.5")
        );
        assert!(
            !gemini_args
                .iter()
                .any(|arg| arg == "--skip-trust" || arg == "--yolo")
        );
        let mut trusted_gemini = gemini.clone();
        trusted_gemini.trust_workspace = true;
        let trusted_gemini_args = command_args(&trusted_gemini);
        assert!(
            trusted_gemini_args.iter().any(|arg| arg == "--skip-trust"),
            "{trusted_gemini_args:?}"
        );
        assert!(
            !trusted_gemini_args.iter().any(|arg| arg == "--yolo"),
            "{trusted_gemini_args:?}"
        );
        let mock = Launch {
            program: "outpostd".into(),
            args: vec!["--agent-mock".into(), "acp".into()],
            cwd: "/work".into(),
            model: None,
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(command_args(&mock), mock.args);
    }

    #[test]
    fn gemini_help_picks_the_flag_that_version_advertises() {
        assert_eq!(
            gemini_acp_flag_from_help("  --experimental-acp   start ACP"),
            "--experimental-acp"
        );
        assert_eq!(
            gemini_acp_flag_from_help(
                "--acp  Starts ACP\n--experimental-acp  deprecated, use --acp"
            ),
            "--acp"
        );
        assert_eq!(gemini_acp_flag_from_help("no flags here"), "--acp");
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
        assert_eq!(
            mapped.tools[0].kind,
            Some(outpost_protocol::AgentToolKind::Execute)
        );
    }

    #[test]
    fn tool_call_update_replaces_allowlist_output() {
        use outpost_protocol::AgentToolStatus;

        let started = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-1",
            "title": "Run `python3 -m pytest`",
            "kind": "execute",
            "status": "pending",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "Not in allowlist: python3"}
            }]
        });
        let finished = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "Not in allowlist: python3"}
            }],
            "rawOutput": {
                "exitCode": 1,
                "stdout": "No module named pytest\n",
                "stderr": ""
            }
        });
        let mut tool = super::super::ToolSnap::new("call-1");
        tool.merge(map_update(&started).tools.remove(0));
        tool.merge(map_update(&finished).tools.remove(0));
        match tool.event() {
            AgentEventBody::ToolCall { output, status, .. } => {
                let output = output.unwrap_or_default();
                assert!(output.contains("Exit code: 1"), "{output}");
                assert!(output.contains("No module named pytest"), "{output}");
                assert!(!output.contains("allowlist"), "{output}");
                assert_eq!(status, AgentToolStatus::Failed);
            }
            other => panic!("expected a tool call, got {other:?}"),
        }

        let content_only = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "No module named pytest"}
            }]
        });
        let mut again = super::super::ToolSnap::new("call-1");
        again.merge(map_update(&started).tools.remove(0));
        again.merge(map_update(&content_only).tools.remove(0));
        match again.event() {
            AgentEventBody::ToolCall { output, .. } => {
                assert_eq!(output.as_deref(), Some("No module named pytest"));
            }
            other => panic!("expected a tool call, got {other:?}"),
        }

        // Cursor can omit content from the final update and send rawOutput alone.
        let actual_shape = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "rawOutput": { "exitCode": 0, "stdout": "12345\n", "stderr": "" }
        });
        let mut actual = super::super::ToolSnap::new("call-1");
        actual.merge(map_update(&started).tools.remove(0));
        actual.merge(map_update(&actual_shape).tools.remove(0));
        match actual.event() {
            AgentEventBody::ToolCall { output, status, .. } => {
                assert_eq!(output.as_deref(), Some("Exit code: 0\n\n12345"));
                assert_eq!(status, AgentToolStatus::Completed);
            }
            other => panic!("expected a tool call, got {other:?}"),
        }
    }
}
