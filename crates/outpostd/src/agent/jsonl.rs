//! One-shot JSON line adapters.
//!
//! Cursor `stream-json`, Codex `exec --json`, and Claude `stream-json` each
//! exit when a turn finishes. The session stays in the daemon. A follow-up
//! spawns the CLI again with the resume id captured from the first turn.
//! Claude's stdio permission prompt is answered on the same stdin.

use super::{
    PendingPermission, PermissionReply, Session, ToolPatch, clip, kind_from_name, option_allows,
    parse_tool_status,
};
use crate::agent::process::{Process, lock, read_line};
use anyhow::{Context, Result, bail};
use outpost_protocol::{
    AgentBackend, AgentEventBody, AgentPermissionOption, AgentPlanEntry, AgentStatus,
    AgentToolKind, AgentToolStatus,
};
use serde_json::{Value, json};
use std::io::BufReader;
use std::process::ChildStdout;
use std::sync::Arc;
use std::thread;

#[derive(Default)]
struct MapState {
    /// Partial assistant deltas have been emitted since the last tool call.
    saw_delta: bool,
    saw_assistant: bool,
}

#[derive(Default)]
struct LineEffect {
    events: Vec<AgentEventBody>,
    tools: Vec<ToolPatch>,
    plan: Vec<AgentPlanEntry>,
    permission: Option<PendingPermission>,
    resume_id: Option<String>,
    model: Option<String>,
    warning: Option<String>,
    end: Option<TurnEnd>,
}

#[derive(Default)]
struct OutputEnd {
    stop_reason: Option<String>,
    warning: Option<String>,
}

enum TurnEnd {
    Done { stop_reason: String },
    Failed { message: String },
}

pub(crate) fn command_args(
    backend: AgentBackend,
    configured: &[String],
    cwd: &str,
    model: Option<&str>,
    resume: Option<&str>,
    prompt: &str,
) -> Vec<String> {
    let mut args = configured.to_vec();
    match backend {
        AgentBackend::Cursor => {
            push_flag(&mut args, "-p");
            push_flag(&mut args, "--stream-partial-output");
            push_flag(&mut args, "--trust");
            push_pair(&mut args, "--output-format", "stream-json");
            push_pair(&mut args, "--workspace", cwd);
            if let Some(model) = model {
                push_pair(&mut args, "--model", model);
            }
            if let Some(resume) = resume {
                push_pair(&mut args, "--resume", resume);
            }
        }
        AgentBackend::Codex => {
            if !args
                .iter()
                .any(|arg| arg == "exec" || arg == "--agent-mock")
            {
                args.insert(0, "exec".into());
            }
            if resume.is_some() && !args.iter().any(|arg| arg == "resume") {
                args.push("resume".into());
            }
            push_flag(&mut args, "--json");
            push_flag(&mut args, "--skip-git-repo-check");
            if resume.is_none() {
                push_pair(&mut args, "--color", "never");
                push_pair(&mut args, "-C", cwd);
            }
            if let Some(model) = model {
                push_pair(&mut args, "-m", model);
            }
            if let Some(resume) = resume {
                args.push(resume.to_owned());
            }
        }
        AgentBackend::Claude => {
            push_flag(&mut args, "-p");
            push_flag(&mut args, "--verbose");
            push_pair(&mut args, "--output-format", "stream-json");
            push_pair(&mut args, "--input-format", "stream-json");
            push_pair(&mut args, "--permission-prompt-tool", "stdio");
            if let Some(model) = model {
                push_pair(&mut args, "--model", model);
            }
            if let Some(resume) = resume {
                push_pair(&mut args, "--resume", resume);
            }
            return args;
        }
        AgentBackend::Acp => {}
    }
    args.push("--".into());
    args.push(prompt.to_owned());
    args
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
    let resume = follow_up.then(|| session.resume_id()).flatten();
    let replay = follow_up.then(|| session.prompt_with_replay(&prompt));
    let agent_prompt = if resume.is_none() {
        replay.as_deref().unwrap_or(&prompt)
    } else {
        &prompt
    };
    let fallback = if resume.is_some() && session.launch.backend == AgentBackend::Codex {
        replay.clone()
    } else {
        None
    };
    launch(
        session,
        agent_prompt,
        Some(&prompt),
        env,
        resume.as_deref(),
        fallback,
    )
}

fn launch(
    session: Arc<Session>,
    agent_prompt: &str,
    user_message: Option<&str>,
    env: Vec<(String, String)>,
    resume: Option<&str>,
    fallback: Option<String>,
) -> Result<()> {
    let cwd = session
        .launch
        .cwd
        .to_str()
        .context("working folder must be UTF-8")?;
    let backend = session.launch.backend;
    let args = command_args(
        backend,
        &session.launch.args,
        cwd,
        session.launch.model.as_deref(),
        resume,
        agent_prompt,
    );
    let (process, stdout) =
        Process::spawn(&session.launch.program, &args, &session.launch.cwd, &env)?;
    session.set_process(Arc::clone(&process));
    session.prepare_turn(if session.status() == AgentStatus::Starting {
        AgentStatus::Starting
    } else {
        AgentStatus::Resuming
    });
    if let Some(prompt) = user_message {
        session.record_user(prompt);
    }
    let start_seq = session.info().seq;
    if backend == AgentBackend::Claude {
        if let Err(error) = process.write_json(&json!({
            "type": "user",
            "message": {"role": "user", "content": agent_prompt}
        })) {
            session.fail(format!("{error:#}"));
            return Err(error);
        }
    } else {
        process.close_input();
    }
    let reader_session = Arc::clone(&session);
    if let Err(error) = thread::Builder::new()
        .name("outpost-agent".into())
        .spawn(move || {
            let result = read_stdout(&reader_session, &process, backend, stdout).and_then(|end| {
                let Some(exit) = process.wait_for_exit().context("wait for agent")? else {
                    return Ok(None);
                };
                if exit.success() && end.stop_reason.is_some() {
                    return Ok(end.stop_reason);
                }
                if let Some(message) = end.warning {
                    bail!("{message}");
                }
                Ok(None)
            });
            let _action = lock(&reader_session.actions);
            if !reader_session.holds(&process) {
                return;
            }
            let stderr = process.stderr_tail();
            // Codex can still hold the thread open when the daemon stops mid-turn.
            // At this point the new process has not started a turn, so replay is safe.
            if let Some(replay) = fallback
                && reader_session.info().seq == start_seq
                && stderr.contains("thread/resume")
                && stderr.contains("already has an active writer")
            {
                if let Err(error) =
                    launch(Arc::clone(&reader_session), &replay, None, env, None, None)
                {
                    reader_session.fail(format!("{error:#}"));
                }
                return;
            }
            match result {
                Ok(Some(reason)) => reader_session.finish_turn(Some(reason)),
                Ok(None) => {}
                Err(error) => reader_session.fail(format!("{error:#}")),
            }
            reader_session.note_exit(&process, &stderr);
        })
    {
        session.fail(format!("start agent reader: {error}"));
        return Err(error).context("start agent reader");
    }
    Ok(())
}

pub(crate) fn answer_claude(
    session: &Session,
    pending: &PendingPermission,
    option_id: Option<String>,
) -> Result<()> {
    let process = session.process().context("agent process is not running")?;
    let allow = option_allows(option_id.as_deref(), &pending.options);
    let response = if allow {
        json!({"behavior": "allow", "updatedInput": pending.claude_input})
    } else {
        json!({"behavior": "deny", "message": "Denied in Outpost"})
    };
    process.write_json(&json!({
        "type": "control_response",
        "response": {
            "subtype": "success",
            "request_id": pending.request_id,
            "response": response,
        }
    }))
}

fn read_stdout(
    session: &Session,
    process: &Arc<Process>,
    backend: AgentBackend,
    stdout: ChildStdout,
) -> Result<OutputEnd> {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    let mut state = MapState::default();
    let mut end = OutputEnd::default();
    loop {
        if read_line(&mut reader, &mut buf)?.is_none() {
            return Ok(end);
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim();
        if line.is_empty() || !line.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let _action = lock(&session.actions);
        if !session.holds(process) {
            return Ok(end);
        }
        let mut effect = map_line(backend, &mut state, &value);
        if let Some(warning) = effect.warning.take() {
            end.warning = Some(warning);
        } else if matches!(
            session.status(),
            AgentStatus::Starting | AgentStatus::Resuming
        ) {
            session.set_status(AgentStatus::Running);
        }
        let turn_end = effect.end.take();
        apply(session, effect);
        match turn_end {
            Some(TurnEnd::Done { stop_reason }) => {
                end.stop_reason = Some(stop_reason);
                process.close_input();
            }
            Some(TurnEnd::Failed { message }) => bail!("{message}"),
            None => {}
        }
    }
}

fn apply(session: &Session, effect: LineEffect) {
    if let Some(id) = effect.resume_id {
        session.set_resume_id(&id);
    }
    if let Some(model) = effect.model {
        session.set_model_if_empty(&model);
    }
    for event in effect.events {
        session.append(event);
    }
    for tool in effect.tools {
        session.emit_tool(tool, None);
    }
    if !effect.plan.is_empty() {
        session.append(AgentEventBody::Plan {
            entries: effect.plan,
        });
    }
    if let Some(pending) = effect.permission {
        session.begin_permission(pending);
    }
}

fn map_line(backend: AgentBackend, state: &mut MapState, value: &Value) -> LineEffect {
    match backend {
        AgentBackend::Cursor => map_cursor(state, value),
        AgentBackend::Codex => map_codex(value),
        AgentBackend::Claude => map_claude(state, value),
        AgentBackend::Acp => LineEffect::default(),
    }
}

fn map_cursor(state: &mut MapState, value: &Value) -> LineEffect {
    let mut effect = LineEffect::default();
    let kind = value
        .get("type")
        .and_then(|kind| kind.as_str())
        .unwrap_or("");
    let subtype = value
        .get("subtype")
        .and_then(|kind| kind.as_str())
        .unwrap_or("");
    if let Some(id) = text_field(value, "session_id") {
        effect.resume_id = Some(id);
    }
    match kind {
        "system" if subtype == "init" => {
            effect.model = text_field(value, "model");
        }
        "assistant" => {
            if let Some(text) = cursor_assistant_text(state, value) {
                state.saw_assistant = true;
                effect.events.push(AgentEventBody::AssistantText { text });
            }
        }
        "tool_call" => {
            state.saw_delta = false;
            if let Some(tool) = cursor_tool(value, subtype) {
                if tool.kind == Some(AgentToolKind::Think)
                    && let Some(entries) = todo_plan(value.get("tool_call"))
                {
                    effect.plan = entries;
                }
                effect.tools.push(tool);
            }
        }
        "result" => {
            let failed = value
                .get("is_error")
                .and_then(|flag| flag.as_bool())
                .unwrap_or(false)
                || subtype == "error";
            if failed {
                effect.end = Some(TurnEnd::Failed {
                    message: text_field(value, "result").unwrap_or_else(|| "agent failed".into()),
                });
            } else {
                if !state.saw_assistant
                    && let Some(text) = text_field(value, "result")
                    && !text.is_empty()
                {
                    effect.events.push(AgentEventBody::AssistantText {
                        text: clip(&text, super::MAX_TEXT),
                    });
                }
                effect.end = Some(TurnEnd::Done {
                    stop_reason: "end_turn".into(),
                });
            }
        }
        _ => {}
    }
    effect
}

/// Cursor's partial stream emits real deltas, then duplicate flushes.
/// A delta has `timestamp_ms` and no `model_call_id`. A flush before a tool
/// call has both. The final flush has neither and repeats the segment.
fn cursor_assistant_text(state: &mut MapState, value: &Value) -> Option<String> {
    let text = message_text(value.get("message"))?;
    if text.is_empty() {
        return None;
    }
    let timestamp = value.get("timestamp_ms").is_some();
    let model_call = value.get("model_call_id").is_some();
    if model_call {
        return None;
    }
    if timestamp {
        state.saw_delta = true;
        return Some(clip(&text, super::MAX_TEXT));
    }
    if state.saw_delta {
        state.saw_delta = false;
        return None;
    }
    Some(clip(&text, super::MAX_TEXT))
}

fn cursor_tool(value: &Value, subtype: &str) -> Option<ToolPatch> {
    let id = value
        .get("call_id")
        .and_then(|id| id.as_str())
        .unwrap_or("tool");
    let tool_call = value.get("tool_call")?.as_object()?;
    let (name, body) = tool_call.iter().find(|(_, body)| body.is_object())?;
    let args = json_arg(body.get("args").or_else(|| body.get("arguments")));
    let mut patch = ToolPatch {
        id: id.to_owned(),
        title: Some(name.trim_end_matches("ToolCall").to_owned()),
        kind: Some(kind_from_name(name)),
        status: Some(if subtype == "completed" {
            AgentToolStatus::Completed
        } else {
            AgentToolStatus::InProgress
        }),
        command: command_of(&args),
        diff: diff_of(&args),
        locations: {
            let locations = locations_of(&args);
            if locations.is_empty() {
                None
            } else {
                Some(locations)
            }
        },
        output: None,
        raw_input: Some(clip(&args.to_string(), 8_000)),
    };
    if subtype == "completed"
        && let Some(result) = body.get("result")
    {
        let (status, output) = output_of(result);
        patch.status = Some(status);
        patch.output = output;
        if patch.diff.is_none() {
            patch.diff = result
                .get("diff")
                .and_then(|diff| diff.as_str())
                .or_else(|| {
                    result
                        .pointer("/success/diff")
                        .and_then(|diff| diff.as_str())
                })
                .map(|diff| clip(diff, super::MAX_TEXT));
        }
    }
    Some(patch)
}

fn map_codex(value: &Value) -> LineEffect {
    let mut effect = LineEffect::default();
    let kind = value
        .get("type")
        .and_then(|kind| kind.as_str())
        .unwrap_or("");
    match kind {
        "thread.started" => effect.resume_id = text_field(value, "thread_id"),
        "error" => {
            effect.warning = text_field(value, "message").or_else(|| text_field(value, "error"));
        }
        "turn.failed" => {
            effect.end = Some(TurnEnd::Failed {
                message: value
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| text_field(value, "message"))
                    .unwrap_or_else(|| "codex failed".into()),
            });
        }
        "turn.completed" => {
            effect.end = Some(TurnEnd::Done {
                stop_reason: "end_turn".into(),
            });
        }
        "item.started" | "item.updated" | "item.completed" => {
            if let Some(item) = value.get("item") {
                map_codex_item(&mut effect, kind, item);
            }
        }
        _ => {}
    }
    effect
}

fn map_codex_item(effect: &mut LineEffect, phase: &str, item: &Value) {
    let id = item.get("id").and_then(|id| id.as_str()).unwrap_or("item");
    let item_type = item
        .get("type")
        .and_then(|kind| kind.as_str())
        .unwrap_or("");
    match item_type {
        "agent_message" if phase == "item.completed" => {
            if let Some(text) = text_field(item, "text") {
                effect.events.push(AgentEventBody::AssistantText {
                    text: clip(&text, super::MAX_TEXT),
                });
            }
        }
        "reasoning" | "agent_reasoning" if phase == "item.completed" => {
            if let Some(text) = text_field(item, "text") {
                effect.events.push(AgentEventBody::Thought {
                    text: clip(&text, super::MAX_TEXT),
                });
            }
        }
        "command_execution" => {
            let status = if phase == "item.completed" {
                let code = item
                    .get("exit_code")
                    .and_then(|code| code.as_i64())
                    .unwrap_or(0);
                if code == 0 {
                    AgentToolStatus::Completed
                } else {
                    AgentToolStatus::Failed
                }
            } else {
                AgentToolStatus::InProgress
            };
            effect.tools.push(ToolPatch {
                id: id.to_owned(),
                title: Some("Run command".into()),
                kind: Some(AgentToolKind::Execute),
                status: Some(status),
                command: text_field(item, "command"),
                diff: None,
                locations: None,
                output: text_field(item, "aggregated_output")
                    .map(|text| clip(&text, super::MAX_TEXT)),
                raw_input: None,
            });
        }
        "file_change" if phase == "item.completed" => {
            let changes = item.get("changes").and_then(|changes| changes.as_array());
            let diff = changes.and_then(|changes| {
                let parts: Vec<_> = changes
                    .iter()
                    .filter_map(|change| {
                        let path = change
                            .get("path")
                            .and_then(|path| path.as_str())
                            .unwrap_or("");
                        let diff = change.get("diff").and_then(|diff| diff.as_str())?;
                        Some(format!("{path}\n{diff}"))
                    })
                    .collect();
                if parts.is_empty() {
                    None
                } else {
                    Some(clip(&parts.join("\n"), super::MAX_TEXT))
                }
            });
            let locations = changes.map(|changes| {
                changes
                    .iter()
                    .filter_map(|change| change.get("path").and_then(|path| path.as_str()))
                    .map(str::to_owned)
                    .collect()
            });
            effect.tools.push(ToolPatch {
                id: id.to_owned(),
                title: Some("Edit files".into()),
                kind: Some(AgentToolKind::Edit),
                status: Some(AgentToolStatus::Completed),
                command: None,
                diff,
                locations,
                output: None,
                raw_input: None,
            });
        }
        "todo_list" | "plan" => {
            if let Some(entries) = plan_from(item.get("items").or_else(|| item.get("entries"))) {
                effect.plan = entries;
            }
        }
        _ => {}
    }
}

fn map_claude(state: &mut MapState, value: &Value) -> LineEffect {
    let mut effect = LineEffect::default();
    let kind = value
        .get("type")
        .and_then(|kind| kind.as_str())
        .unwrap_or("");
    if let Some(id) = text_field(value, "session_id") {
        effect.resume_id = Some(id);
    }
    match kind {
        "system" => {
            effect.model = text_field(value, "model");
        }
        "assistant" => {
            for block in message_blocks(value.get("message")) {
                apply_claude_block(state, &mut effect, &block);
            }
        }
        "user" => {
            for block in message_blocks(value.get("message")) {
                if block.get("type").and_then(|kind| kind.as_str()) != Some("tool_result") {
                    continue;
                }
                let Some(id) = block.get("tool_use_id").and_then(|id| id.as_str()) else {
                    continue;
                };
                let failed = block
                    .get("is_error")
                    .and_then(|flag| flag.as_bool())
                    .unwrap_or(false);
                effect.tools.push(ToolPatch {
                    id: id.to_owned(),
                    title: None,
                    kind: None,
                    status: Some(if failed {
                        AgentToolStatus::Failed
                    } else {
                        AgentToolStatus::Completed
                    }),
                    command: None,
                    diff: None,
                    locations: None,
                    output: Some(clip(
                        &content_to_text(block.get("content")),
                        super::MAX_TEXT,
                    )),
                    raw_input: None,
                });
            }
        }
        "stream_event" => {
            if let Some(text) = value
                .pointer("/event/delta/text")
                .and_then(|text| text.as_str())
            {
                let delta = value
                    .pointer("/event/delta/type")
                    .and_then(|kind| kind.as_str())
                    .unwrap_or("");
                if delta == "thinking_delta" {
                    effect.events.push(AgentEventBody::Thought {
                        text: clip(text, super::MAX_TEXT),
                    });
                } else if !text.is_empty() {
                    state.saw_assistant = true;
                    effect.events.push(AgentEventBody::AssistantText {
                        text: clip(text, super::MAX_TEXT),
                    });
                }
            }
        }
        "result" => {
            let failed = value
                .get("is_error")
                .and_then(|flag| flag.as_bool())
                .unwrap_or(false)
                || value
                    .get("subtype")
                    .and_then(Value::as_str)
                    .is_some_and(|kind| kind.starts_with("error"));
            if failed {
                effect.end = Some(TurnEnd::Failed {
                    message: text_field(value, "result")
                        .or_else(|| {
                            value
                                .pointer("/errors/0")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                        })
                        .unwrap_or_else(|| "claude failed".into()),
                });
            } else {
                if !state.saw_assistant
                    && let Some(text) = text_field(value, "result")
                    && !text.is_empty()
                {
                    effect.events.push(AgentEventBody::AssistantText {
                        text: clip(&text, super::MAX_TEXT),
                    });
                }
                effect.end = Some(TurnEnd::Done {
                    stop_reason: "end_turn".into(),
                });
            }
        }
        "control_request" => {
            let request = value.get("request").unwrap_or(value);
            if request.get("subtype").and_then(Value::as_str) != Some("can_use_tool") {
                return effect;
            }
            let request_id = text_field(value, "request_id").unwrap_or_else(|| "permission".into());
            let tool_call_id =
                text_field(request, "tool_use_id").unwrap_or_else(|| request_id.clone());
            let tool = text_field(request, "tool_name").unwrap_or_else(|| "tool".into());
            let input = request.get("input").cloned().unwrap_or(Value::Null);
            effect.tools.push(ToolPatch {
                id: tool_call_id.clone(),
                title: Some(tool.clone()),
                kind: Some(kind_from_name(&tool)),
                status: Some(AgentToolStatus::Pending),
                command: command_of(&input),
                diff: diff_of(&input),
                locations: {
                    let locations = locations_of(&input);
                    if locations.is_empty() {
                        None
                    } else {
                        Some(locations)
                    }
                },
                output: None,
                raw_input: Some(clip(&input.to_string(), 8_000)),
            });
            effect.permission = Some(PendingPermission {
                request_id,
                title: format!("Allow {tool}?"),
                options: vec![
                    AgentPermissionOption {
                        id: "allow".into(),
                        name: "Allow".into(),
                        kind: "allow_once".into(),
                    },
                    AgentPermissionOption {
                        id: "deny".into(),
                        name: "Deny".into(),
                        kind: "reject_once".into(),
                    },
                ],
                tool_call_id: Some(tool_call_id),
                acp_id: None,
                reply: PermissionReply::Claude,
                question_id: None,
                claude_input: Some(input),
            });
        }
        _ => {}
    }
    effect
}

fn apply_claude_block(state: &mut MapState, effect: &mut LineEffect, block: &Value) {
    match block.get("type").and_then(|kind| kind.as_str()) {
        Some("text") => {
            if let Some(text) = block.get("text").and_then(|text| text.as_str())
                && !text.is_empty()
            {
                state.saw_assistant = true;
                effect.events.push(AgentEventBody::AssistantText {
                    text: clip(text, super::MAX_TEXT),
                });
            }
        }
        Some("thinking") => {
            if let Some(text) = block.get("thinking").and_then(|text| text.as_str()) {
                effect.events.push(AgentEventBody::Thought {
                    text: clip(text, super::MAX_TEXT),
                });
            }
        }
        Some("tool_use") => {
            let id = block.get("id").and_then(|id| id.as_str()).unwrap_or("tool");
            let name = block
                .get("name")
                .and_then(|name| name.as_str())
                .unwrap_or("tool");
            let input = block.get("input").cloned().unwrap_or(Value::Null);
            effect.tools.push(ToolPatch {
                id: id.to_owned(),
                title: Some(name.to_owned()),
                kind: Some(kind_from_name(name)),
                status: Some(AgentToolStatus::InProgress),
                command: command_of(&input),
                diff: diff_of(&input),
                locations: {
                    let locations = locations_of(&input);
                    if locations.is_empty() {
                        None
                    } else {
                        Some(locations)
                    }
                },
                output: None,
                raw_input: Some(clip(&input.to_string(), 8_000)),
            });
        }
        _ => {}
    }
}

fn push_flag(args: &mut Vec<String>, flag: &str) {
    if !args.iter().any(|arg| arg == flag) {
        args.push(flag.to_owned());
    }
}

fn push_pair(args: &mut Vec<String>, flag: &str, value: &str) {
    if !args.iter().any(|arg| arg == flag) {
        args.push(flag.to_owned());
        args.push(value.to_owned());
    }
}

fn text_field(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|text| text.as_str())
        .map(str::to_owned)
}

fn message_text(message: Option<&Value>) -> Option<String> {
    let message = message?;
    let text = content_to_text(message.get("content"));
    if text.is_empty() { None } else { Some(text) }
}

fn message_blocks(message: Option<&Value>) -> Vec<Value> {
    message
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_array())
        .cloned()
        .unwrap_or_default()
}

fn content_to_text(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    if let Some(blocks) = content.as_array() {
        return blocks
            .iter()
            .filter_map(|block| {
                block
                    .get("text")
                    .and_then(|text| text.as_str())
                    .or_else(|| block.as_str())
            })
            .collect::<Vec<_>>()
            .join("");
    }
    if let Some(text) = content.get("text").and_then(|text| text.as_str()) {
        return text.to_owned();
    }
    String::new()
}

fn json_arg(value: Option<&Value>) -> Value {
    match value {
        Some(Value::String(text)) => {
            serde_json::from_str(text).unwrap_or(Value::String(text.clone()))
        }
        Some(other) => other.clone(),
        None => Value::Null,
    }
}

fn command_of(value: &Value) -> Option<String> {
    value
        .get("command")
        .or_else(|| value.get("cmd"))
        .and_then(|command| command.as_str())
        .map(|command| clip(command, super::MAX_TEXT))
}

fn locations_of(value: &Value) -> Vec<String> {
    let mut locations = Vec::new();
    if let Some(path) = value.get("path").and_then(|path| path.as_str()) {
        locations.push(path.to_owned());
    }
    if let Some(paths) = value.get("paths").and_then(|paths| paths.as_array()) {
        for path in paths {
            if let Some(path) = path.as_str() {
                locations.push(path.to_owned());
            }
        }
    }
    locations
}

fn diff_of(value: &Value) -> Option<String> {
    if let Some(diff) = value.get("diff").and_then(|diff| diff.as_str()) {
        return Some(clip(diff, super::MAX_TEXT));
    }
    let path = value
        .get("path")
        .and_then(|path| path.as_str())
        .unwrap_or("");
    let old = value
        .get("old_string")
        .or_else(|| value.get("oldText"))
        .and_then(|text| text.as_str());
    let new = value
        .get("new_string")
        .or_else(|| value.get("newText"))
        .or_else(|| value.get("contents"))
        .and_then(|text| text.as_str());
    match (old, new) {
        (Some(old), Some(new)) => Some(clip(
            &format!("--- a/{path}\n+++ b/{path}\n-{old}\n+{new}"),
            super::MAX_TEXT,
        )),
        (None, Some(new)) if !path.is_empty() => {
            Some(clip(&format!("+++ b/{path}\n+{new}"), super::MAX_TEXT))
        }
        _ => None,
    }
}

fn output_of(result: &Value) -> (AgentToolStatus, Option<String>) {
    if let Some(failure) = result.get("failure").or_else(|| result.get("error")) {
        let text = failure
            .as_str()
            .map(str::to_owned)
            .or_else(|| {
                failure
                    .get("message")
                    .or_else(|| failure.get("error"))
                    .and_then(|message| message.as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| failure.to_string());
        return (AgentToolStatus::Failed, Some(clip(&text, super::MAX_TEXT)));
    }
    let success = result.get("success").unwrap_or(result);
    let text = success
        .get("stdout")
        .or_else(|| success.get("output"))
        .or_else(|| success.get("content"))
        .and_then(|text| text.as_str())
        .map(|text| clip(text, super::MAX_TEXT));
    let status = success
        .get("status")
        .and_then(|status| status.as_str())
        .map(parse_tool_status)
        .unwrap_or(AgentToolStatus::Completed);
    (status, text)
}

fn todo_plan(tool_call: Option<&Value>) -> Option<Vec<AgentPlanEntry>> {
    let tool_call = tool_call?.as_object()?;
    let body = tool_call.values().find(|body| body.is_object())?;
    plan_from(
        body.pointer("/args/todos")
            .or_else(|| body.pointer("/args/items")),
    )
}

fn plan_from(value: Option<&Value>) -> Option<Vec<AgentPlanEntry>> {
    let entries = value?.as_array()?;
    let entries: Vec<_> = entries
        .iter()
        .filter_map(|entry| {
            let content = entry
                .get("content")
                .or_else(|| entry.get("text"))
                .and_then(|content| content.as_str())?;
            let status =
                if let Some(status) = entry.get("status").and_then(|status| status.as_str()) {
                    status.to_owned()
                } else if entry
                    .get("completed")
                    .and_then(|flag| flag.as_bool())
                    .unwrap_or(false)
                {
                    "completed".into()
                } else {
                    "pending".into()
                };
            Some(AgentPlanEntry {
                content: clip(content, 2_000),
                status,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_partial_output_skips_duplicate_flushes() {
        let mut state = MapState::default();
        let first = map_cursor(
            &mut state,
            &json!({"type":"assistant","timestamp_ms":1,"message":{"content":[{"type":"text","text":"Hel"}]}}),
        );
        let second = map_cursor(
            &mut state,
            &json!({"type":"assistant","timestamp_ms":2,"message":{"content":[{"type":"text","text":"lo"}]}}),
        );
        let flush = map_cursor(
            &mut state,
            &json!({"type":"assistant","timestamp_ms":3,"model_call_id":"m","message":{"content":[{"type":"text","text":"Hello"}]}}),
        );
        let result = map_cursor(
            &mut state,
            &json!({"type":"result","subtype":"success","is_error":false,"result":"Hello","session_id":"s"}),
        );
        assert!(
            matches!(first.events[0], AgentEventBody::AssistantText { ref text } if text == "Hel")
        );
        assert!(
            matches!(second.events[0], AgentEventBody::AssistantText { ref text } if text == "lo")
        );
        assert!(flush.events.is_empty());
        assert!(result.events.is_empty());
        assert!(matches!(result.end, Some(TurnEnd::Done { .. })));
        assert_eq!(result.resume_id.as_deref(), Some("s"));
    }

    #[test]
    fn cursor_and_codex_commands_include_their_json_flags() {
        let cursor = command_args(AgentBackend::Cursor, &[], "/work", Some("gpt"), None, "hi");
        assert!(
            cursor
                .windows(2)
                .any(|pair| { pair[0] == "--output-format" && pair[1] == "stream-json" })
        );
        assert!(
            cursor
                .windows(2)
                .any(|pair| pair[0] == "--model" && pair[1] == "gpt")
        );
        assert_eq!(cursor.last().map(String::as_str), Some("hi"));
        let claude = command_args(AgentBackend::Claude, &[], "/work", Some("opus"), None, "hi");
        assert!(
            claude
                .windows(2)
                .any(|pair| { pair[0] == "--output-format" && pair[1] == "stream-json" })
        );
        assert!(
            claude
                .windows(2)
                .any(|pair| pair[0] == "--model" && pair[1] == "opus")
        );
        let codex = command_args(
            AgentBackend::Codex,
            &[],
            "/work",
            None,
            Some("thread-1"),
            "next",
        );
        assert_eq!(codex.first().map(String::as_str), Some("exec"));
        assert!(codex.iter().any(|arg| arg == "--json"));
        assert!(codex.iter().any(|arg| arg == "resume"));
        assert!(codex.iter().any(|arg| arg == "thread-1"));
    }

    #[test]
    fn codex_items_become_text_and_tool_calls() {
        let effect = map_codex(&json!({
            "type": "item.completed",
            "item": {
                "id": "item-1",
                "type": "command_execution",
                "command": "ls",
                "aggregated_output": "src\n",
                "exit_code": 0,
                "status": "completed"
            }
        }));
        assert_eq!(effect.tools[0].command.as_deref(), Some("ls"));
        assert_eq!(effect.tools[0].status, Some(AgentToolStatus::Completed));
        assert_eq!(effect.tools[0].output.as_deref(), Some("src\n"));
    }

    #[test]
    fn claude_matches_permissions_to_tools_and_surfaces_login_errors() {
        let mut state = MapState::default();
        let effect = map_claude(
            &mut state,
            &json!({
                "type": "control_request",
                "request_id": "permission-1",
                "request": {
                    "subtype": "can_use_tool",
                    "tool_name": "Bash",
                    "tool_use_id": "tool-1",
                    "input": {"command": "echo hi"}
                }
            }),
        );
        let pending = effect.permission.expect("permission request");
        assert_eq!(pending.tool_call_id.as_deref(), Some("tool-1"));
        assert_eq!(effect.tools[0].id, "tool-1");
        assert_eq!(pending.claude_input, Some(json!({"command": "echo hi"})));

        let effect = map_claude(
            &mut state,
            &json!({
                "type": "result",
                "subtype": "success",
                "is_error": true,
                "result": "Not logged in"
            }),
        );
        assert!(
            matches!(effect.end, Some(TurnEnd::Failed { message }) if message == "Not logged in")
        );
    }
}
