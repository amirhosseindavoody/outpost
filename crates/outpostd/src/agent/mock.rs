//! A fake agent for tests. `outpostd --agent-mock acp` speaks Agent Client
//! Protocol. `outpostd --agent-mock cursor` writes Cursor stream-json.
//!
//! Prompts containing `slow` wait until cancelled. Prompts containing
//! `skip-permission` finish without asking.
//!
//! `--studio` adds what a complete agent offers: modes, models, commands,
//! usage, questions and edits that change files (see `mock/studio.rs`).
//! `--locked FILE` refuses a session until FILE is there, which either way to
//! sign in makes.

#![allow(clippy::disallowed_methods, reason = "writes what the pretend agent is told to write")]

mod studio;

use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub(crate) fn run(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        Some("acp") => acp(&args[1..]),
        Some("cursor") => cursor(&args[1..]),
        Some("login") => studio::login(&args[1..]),
        Some(other) => bail!("unknown mock agent {other}"),
        None => bail!("usage: outpostd --agent-mock acp|cursor"),
    }
}

#[derive(Clone, Copy)]
enum Perm {
    Allow,
    Reject,
    Cancel,
}

struct Mock {
    stdout: Mutex<io::Stdout>,
    cancelled: AtomicBool,
    permission: Mutex<Option<(i64, Sender<Perm>)>>,
    next_permission: AtomicI64,
    /// The answer to a question, as it came.
    answer: Mutex<Option<(i64, Sender<Value>)>>,
    chosen: Mutex<studio::Chosen>,
}

impl Mock {
    fn write(&self, value: &Value) {
        let mut stdout = self
            .stdout
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let _ = serde_json::to_writer(&mut *stdout, value);
        let _ = stdout.write_all(b"\n");
        let _ = stdout.flush();
    }

    fn notify(&self, update: Value) {
        self.write(&json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {"sessionId": "mock-session", "update": update}
        }));
    }

    fn result(&self, id: &Value, result: Value) {
        self.write(&json!({"jsonrpc": "2.0", "id": id, "result": result}));
    }

    fn ask(&self, call: Value, options: Value) -> Perm {
        let id = self.next_permission.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        let mut pending = self
            .permission
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if self.cancelled.load(Ordering::SeqCst) {
            return Perm::Cancel;
        }
        *pending = Some((id, sender));
        self.write(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "session/request_permission",
            "params": {"sessionId": "mock-session", "toolCall": call, "options": options}
        }));
        drop(pending);
        // The input loop wakes this wait on an answer, Stop, or EOF.
        receiver.recv().unwrap_or(Perm::Cancel)
    }

    fn error(&self, id: &Value, message: &str) {
        self.write(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": -32000, "message": message}
        }));
    }
}

fn acp(args: &[String]) -> Result<()> {
    let mock = Arc::new(Mock {
        stdout: Mutex::new(io::stdout()),
        cancelled: AtomicBool::new(false),
        permission: Mutex::new(None),
        next_permission: AtomicI64::new(50_000),
        answer: Mutex::new(None),
        chosen: Mutex::default(),
    });
    let studio = args.iter().any(|arg| arg == "--studio");
    let locked = args
        .iter()
        .position(|arg| arg == "--locked")
        .and_then(|at| args.get(at + 1))
        .map(std::path::PathBuf::from);
    let mut turn: Option<JoinHandle<()>> = None;
    let load = args.iter().any(|arg| arg == "--load");
    let resume = args.iter().any(|arg| arg == "--resume");
    let mut restored = None;
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if deliver_permission(&mock, &value) || studio::deliver_answer(&mock, &value) {
            continue;
        }
        let method = value.get("method").and_then(|method| method.as_str());
        let id = value.get("id").filter(|id| !id.is_null()).cloned();
        match method {
            Some("initialize") => {
                if let Some(id) = id {
                    mock.result(
                        &id,
                        json!({
                            "protocolVersion": 1,
                            "agentCapabilities": {
                                "loadSession": load,
                                "promptCapabilities": {"image": studio, "embeddedContext": studio},
                                "auth": if locked.is_some() { json!({"logout": {}}) } else { json!({}) },
                                "sessionCapabilities": if resume { json!({"resume": {}}) } else { json!({}) }
                            },
                            "authMethods": studio::sign_in_methods(locked.as_deref())
                        }),
                    );
                }
            }
            Some("session/new") => {
                let Some(id) = id else { continue };
                if locked.as_ref().is_some_and(|file| !file.exists()) {
                    mock.error(&id, "Authentication required");
                } else if studio {
                    studio::open(&mock, &id);
                } else {
                    mock.result(&id, json!({"sessionId": "mock-session"}));
                }
            }
            Some("authenticate") => {
                let Some(id) = id else { continue };
                if let Some(file) = &locked {
                    std::fs::write(file, "")?;
                }
                mock.result(&id, json!({}));
            }
            Some("logout") => {
                let Some(id) = id else { continue };
                if let Some(file) = &locked {
                    std::fs::remove_file(file)?;
                }
                mock.result(&id, json!({}));
            }
            Some("session/set_config_option") => {
                if let Some(id) = id {
                    studio::choose(&mock, &id, &value["params"]);
                }
            }
            Some("session/load" | "session/resume") => {
                let Some(id) = id else { continue };
                if value.pointer("/params/sessionId").and_then(Value::as_str)
                    != Some("mock-session")
                    || !(method == Some("session/load") && load
                        || method == Some("session/resume") && resume)
                {
                    mock.error(&id, "session cannot be restored");
                    continue;
                }
                if method == Some("session/load") {
                    mock.notify(json!({
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": "Replayed ACP history."}
                    }));
                }
                mock.result(&id, json!({}));
                restored = if method == Some("session/load") {
                    Some("session/load")
                } else {
                    Some("session/resume")
                };
            }
            Some("session/set_model") => {
                if let Some(id) = id {
                    mock.result(&id, json!({}));
                }
            }
            Some("session/prompt") => {
                if turn.as_ref().is_some_and(|handle| !handle.is_finished()) {
                    if let Some(id) = id {
                        mock.error(&id, "turn in progress");
                    }
                    continue;
                }
                if let Some(handle) = turn.take() {
                    let _ = handle.join();
                }
                let Some(id) = id else { continue };
                let text = prompt_text(value.get("params"));
                mock.cancelled.store(false, Ordering::SeqCst);
                let mock = Arc::clone(&mock);
                let restored = restored.take();
                turn = Some(thread::spawn(move || {
                    if studio {
                        studio::run_turn(&mock, &id, &value["params"]);
                    } else {
                        run_turn(&mock, id, text, restored);
                    }
                }));
            }
            Some("session/cancel") => {
                mock.cancelled.store(true, Ordering::SeqCst);
                if let Some((_, sender)) = mock
                    .permission
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .take()
                {
                    let _ = sender.send(Perm::Cancel);
                }
                studio::drop_question(&mock);
            }
            Some(_) => {
                if let Some(id) = id {
                    mock.error(&id, "method not found");
                }
            }
            None => {}
        }
    }
    mock.cancelled.store(true, Ordering::SeqCst);
    if let Some((_, sender)) = mock
        .permission
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take()
    {
        let _ = sender.send(Perm::Cancel);
    }
    studio::drop_question(&mock);
    if let Some(handle) = turn {
        let _ = handle.join();
    }
    Ok(())
}

fn deliver_permission(mock: &Mock, value: &Value) -> bool {
    if value.get("method").is_some() {
        return false;
    }
    let Some(id) = value.get("id").and_then(|id| id.as_i64()) else {
        return false;
    };
    let mut slot = mock
        .permission
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let waiting = slot.as_ref().map(|(waiting, _)| *waiting);
    if waiting != Some(id) {
        return false;
    }
    let outcome = value
        .pointer("/result/outcome/outcome")
        .and_then(|outcome| outcome.as_str());
    let option = value
        .pointer("/result/outcome/optionId")
        .and_then(|option| option.as_str())
        .unwrap_or("");
    let answer = if outcome == Some("cancelled") {
        Perm::Cancel
    } else if option.contains("reject") || option == "deny" {
        Perm::Reject
    } else {
        Perm::Allow
    };
    if let Some((_, sender)) = slot.take() {
        let _ = sender.send(answer);
    }
    true
}

fn run_turn(mock: &Mock, id: Value, text: String, restored: Option<&str>) {
    let current = text
        .rsplit_once("\nCurrent user message:\n")
        .map_or(text.as_str(), |(_, current)| current);
    mock.notify(json!({
        "sessionUpdate": "agent_thought_chunk",
        "content": {"type": "text", "text": "Considering the request."}
    }));
    if current.contains("slow") {
        mock.notify(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": "Working."}
        }));
        for _ in 0..1500 {
            if mock.cancelled.load(Ordering::SeqCst) {
                mock.result(&id, json!({"stopReason": "cancelled"}));
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
    if text.starts_with("You are answering a side question") {
        mock.notify(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": format!("Side answer: {current}")}
        }));
        mock.result(&id, json!({"stopReason": "end_turn"}));
        return;
    }
    if current.contains("make-changes") {
        make_changes(mock);
        mock.result(&id, json!({"stopReason": "end_turn"}));
        return;
    }
    if current.contains("skip-permission") {
        let prefix = match restored {
            Some("session/load") => "Loaded: ",
            Some("session/resume") => "Resumed: ",
            _ => "Follow up: ",
        };
        mock.notify(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": format!("{prefix}{text}")}
        }));
        mock.result(&id, json!({"stopReason": "end_turn"}));
        return;
    }
    mock.notify(json!({
        "sessionUpdate": "agent_message_chunk",
        "content": {"type": "text", "text": "Hello "}
    }));
    mock.notify(json!({
        "sessionUpdate": "agent_message_chunk",
        "content": {"type": "text", "text": "from mock."}
    }));
    mock.notify(json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-1",
        "title": "Run echo",
        "kind": "execute",
        "status": "pending",
        "rawInput": {"command": "echo hi"}
    }));
    let answer = mock.ask(
        json!({
            "toolCallId": "call-1",
            "title": "Run echo",
            "kind": "execute",
            "status": "pending"
        }),
        json!([
            {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
            {"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}
        ]),
    );
    if mock.cancelled.load(Ordering::SeqCst) || matches!(answer, Perm::Cancel) {
        mock.notify(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "failed"
        }));
        mock.result(&id, json!({"stopReason": "cancelled"}));
        return;
    }
    if matches!(answer, Perm::Reject) {
        mock.notify(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "failed"
        }));
        mock.notify(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": "Denied."}
        }));
        mock.result(&id, json!({"stopReason": "end_turn"}));
        return;
    }
    mock.notify(json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-1",
        "status": "completed",
        "content": [{
            "type": "diff",
            "path": "README.md",
            "oldText": "old",
            "newText": "new"
        }]
    }));
    mock.notify(json!({
        "sessionUpdate": "plan",
        "entries": [{
            "content": "Update the readme",
            "priority": "high",
            "status": "completed"
        }]
    }));
    mock.notify(json!({
        "sessionUpdate": "agent_message_chunk",
        "content": {"type": "text", "text": "Done."}
    }));
    mock.result(&id, json!({"stopReason": "end_turn"}));
}

/// Edits one file, creates one and deletes one, then replies with a code
/// block and a link, so clients can show changed files and artifacts.
fn make_changes(mock: &Mock) {
    for (id, title, kind, content, locations) in [
        (
            "edit-readme",
            "Edit README.md",
            "edit",
            json!([{"type": "diff", "path": "README.md", "oldText": "# Demo\nOld intro.\n", "newText": "# Demo\nNew intro.\nSecond line.\n"}]),
            json!([{"path": "README.md"}]),
        ),
        (
            "write-notes",
            "Write docs/notes.md",
            "edit",
            json!([{"type": "diff", "path": "docs/notes.md", "oldText": null, "newText": "# Notes\n\nWritten by the mock agent.\n"}]),
            json!([{"path": "docs/notes.md"}]),
        ),
        (
            "remove-old",
            "Delete old.txt",
            "delete",
            json!([]),
            json!([{"path": "old.txt"}]),
        ),
    ] {
        mock.notify(json!({
            "sessionUpdate": "tool_call",
            "toolCallId": id,
            "title": title,
            "kind": kind,
            "status": "in_progress",
            "locations": locations
        }));
        mock.notify(json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": id,
            "status": "completed",
            "content": content,
            "locations": locations
        }));
    }
    mock.notify(json!({
        "sessionUpdate": "agent_message_chunk",
        "content": {"type": "text", "text": "I updated the readme and wrote [the notes](docs/notes.md). Run it with:\n\n```sh\ncargo run -- --demo\n```\n\nMore at https://example.com/demo."}
    }));
}

fn prompt_text(params: Option<&Value>) -> String {
    params
        .and_then(|params| params.get("prompt"))
        .and_then(|prompt| prompt.as_array())
        .and_then(|blocks| {
            blocks.iter().find_map(|block| {
                block
                    .get("text")
                    .and_then(|text| text.as_str())
                    .map(str::to_owned)
            })
        })
        .unwrap_or_default()
}

fn cursor(args: &[String]) -> Result<()> {
    let mut resume = false;
    let mut prompt = None;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--" => {
                prompt = iter.next().cloned();
                break;
            }
            "--resume"
            | "--model"
            | "--workspace"
            | "--output-format"
            | "--mode"
            | "-m"
            | "-C"
            | "--permission-prompt-tool"
            | "--input-format"
            | "--color" => {
                let value = iter.next();
                if arg == "--resume" && value.is_some() {
                    resume = true;
                }
            }
            other if !other.starts_with('-') && prompt.is_none() => {
                prompt = Some(other.to_owned());
            }
            _ => {}
        }
    }
    let prompt = prompt.unwrap_or_default();
    let mut stdout = io::stdout().lock();
    let write = |stdout: &mut io::StdoutLock<'_>, value: Value| {
        let _ = serde_json::to_writer(&mut *stdout, &value);
        let _ = stdout.write_all(b"\n");
        let _ = stdout.flush();
    };
    write(
        &mut stdout,
        json!({
            "type": "system",
            "subtype": "init",
            "session_id": "mock-cursor",
            "model": "mock",
            "cwd": "/work"
        }),
    );
    if prompt.contains("slow") {
        write(
            &mut stdout,
            json!({
                "type": "assistant",
                "timestamp_ms": 1,
                "message": {"role": "assistant", "content": [{"type": "text", "text": "Working."}]},
                "session_id": "mock-cursor"
            }),
        );
        drop(stdout);
        thread::sleep(Duration::from_secs(30));
        return Ok(());
    }
    if resume {
        write(
            &mut stdout,
            json!({
                "type": "result",
                "subtype": "success",
                "is_error": false,
                "result": format!("Follow up: {prompt}"),
                "session_id": "mock-cursor"
            }),
        );
        return Ok(());
    }
    write(
        &mut stdout,
        json!({
            "type": "user",
            "message": {"role": "user", "content": [{"type": "text", "text": prompt}]},
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "assistant",
            "timestamp_ms": 1,
            "message": {"role": "assistant", "content": [{"type": "text", "text": "Hel"}]},
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "assistant",
            "timestamp_ms": 2,
            "message": {"role": "assistant", "content": [{"type": "text", "text": "lo"}]},
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "assistant",
            "timestamp_ms": 3,
            "model_call_id": "flush",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "Hello"}]},
            "session_id": "mock-cursor"
        }),
    );
    // Final flush of the same segment: no timestamp. The adapter must skip it.
    write(
        &mut stdout,
        json!({
            "type": "assistant",
            "message": {"role": "assistant", "content": [{"type": "text", "text": "Hello"}]},
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "tool_call",
            "subtype": "started",
            "call_id": "call-1",
            "tool_call": {"shellToolCall": {"args": {"command": "echo hi"}}},
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "tool_call",
            "subtype": "completed",
            "call_id": "call-1",
            "tool_call": {
                "shellToolCall": {
                    "args": {"command": "echo hi"},
                    "result": {"success": {"stdout": "hi\n", "exitCode": 0}}
                }
            },
            "session_id": "mock-cursor"
        }),
    );
    write(
        &mut stdout,
        json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "result": "Hello",
            "duration_ms": 5,
            "session_id": "mock-cursor"
        }),
    );
    if prompt == "hold after result" {
        std::fs::write("mock-result-sent", "")?;
        for _ in 0..150 {
            if std::path::Path::new("mock-exit").exists() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
    Ok(())
}
