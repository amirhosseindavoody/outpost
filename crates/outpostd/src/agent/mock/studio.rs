//! The fake agent at its fullest. A word in the prompt picks what it does:
//!
//! - `edit` changes README.md, writes notes.md and runs a command, asking first
//!   unless its permissions say otherwise
//! - `ask` asks a question with a few answers, and then a form
//! - `plan` works through a plan
//! - `stream` writes a long answer while a command prints
//! - `slow` works until it is stopped
//! - `fail` ends in an error, the first time

use super::{Mock, Perm};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use std::{fs, thread};

pub(super) struct Chosen {
    mode: String,
    model: String,
    effort: String,
    allow_all: bool,
    turns: u64,
}

impl Default for Chosen {
    fn default() -> Self {
        Self {
            mode: "agent".into(),
            model: "swift".into(),
            effort: "medium".into(),
            allow_all: false,
            turns: 0,
        }
    }
}

pub(super) fn login(args: &[String]) -> Result<()> {
    let file = args.first().context("usage: --agent-mock login FILE")?;
    println!("Signing in to the mock agent.");
    thread::sleep(Duration::from_millis(300));
    fs::write(file, "")?;
    println!("Signed in.");
    Ok(())
}

pub(super) fn sign_in_methods(file: Option<&Path>) -> Value {
    let Some(file) = file else {
        return json!([]);
    };
    let program = std::env::current_exe().unwrap_or_default();
    json!([
        {
            "id": "terminal",
            "name": "Sign in",
            "description": "Runs the agent's own sign-in in a terminal.",
            "_meta": {"terminal-auth": {"command": program, "args": ["--agent-mock", "login", file]}}
        },
        {"id": "browser", "name": "Sign in with the browser"}
    ])
}

fn options(chosen: &Chosen) -> Value {
    json!([
        {
            "type": "select", "id": "mode", "name": "Mode", "category": "mode",
            "currentValue": chosen.mode,
            "options": [
                {"value": "agent", "name": "Agent", "description": "Works on the task and asks before it changes things"},
                {"value": "plan", "name": "Plan", "description": "Reads and plans, and changes nothing"},
                {"value": "autopilot", "name": "Autopilot", "description": "Works until the task is done"}
            ]
        },
        {
            "type": "select", "id": "model", "name": "Model", "category": "model",
            "currentValue": chosen.model,
            "options": [
                {"value": "swift", "name": "Swift", "description": "For small jobs"},
                {"value": "deep", "name": "Deep", "description": "For hard ones"}
            ]
        },
        {
            "type": "select", "id": "effort", "name": "Effort", "category": "thought_level",
            "currentValue": chosen.effort,
            "options": [
                {"value": "low", "name": "Low"},
                {"value": "medium", "name": "Medium"},
                {"value": "high", "name": "High"}
            ]
        },
        {
            "type": "boolean", "id": "allow_all", "name": "Allow all", "category": "permissions",
            "currentValue": chosen.allow_all
        }
    ])
}

impl Mock {
    fn chosen(&self) -> std::sync::MutexGuard<'_, Chosen> {
        self.chosen
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn say(&self, text: &str) {
        self.notify(json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": text}
        }));
    }

    fn call(&self, kind: &str, call: Value) {
        let mut update = json!({"sessionUpdate": kind});
        if let (Some(update), Some(call)) = (update.as_object_mut(), call.as_object()) {
            update.extend(call.clone());
        }
        self.notify(update);
    }

    /// Waits as work would. False when the turn was stopped.
    fn work(&self, milliseconds: u64) -> bool {
        for _ in 0..milliseconds.div_ceil(10) {
            if self.cancelled.load(Ordering::SeqCst) {
                return false;
            }
            thread::sleep(Duration::from_millis(10));
        }
        !self.cancelled.load(Ordering::SeqCst)
    }

    fn question(&self, params: Value) -> Value {
        let id = self.next_permission.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        *self
            .answer
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some((id, sender));
        let mut params = params;
        params["sessionId"] = "mock-session".into();
        self.write(&json!({
            "jsonrpc": "2.0", "id": id, "method": "elicitation/create", "params": params
        }));
        receiver.recv().unwrap_or(Value::Null)
    }
}

pub(super) fn open(mock: &Mock, id: &Value) {
    let options = options(&mock.chosen());
    mock.result(id, json!({"sessionId": "mock-session", "configOptions": options}));
    mock.notify(json!({
        "sessionUpdate": "available_commands_update",
        "availableCommands": [
            {"name": "compact", "description": "Shorten the conversation to free its context"},
            {"name": "review", "description": "Look over the uncommitted changes", "input": {"hint": "what to look at"}},
            {"name": "tests", "description": "Write tests for the last change"}
        ]
    }));
}

pub(super) fn choose(mock: &Mock, id: &Value, params: &Value) {
    let value = params["value"].as_str().unwrap_or("").to_owned();
    if value == "deep" && mock.chosen().mode == "autopilot" {
        mock.error(id, "Deep does not work in Autopilot");
        return;
    }
    let mut chosen = mock.chosen();
    match params["configId"].as_str() {
        Some("mode") => chosen.mode = value,
        Some("model") => chosen.model = value,
        Some("effort") => chosen.effort = value,
        Some("allow_all") => chosen.allow_all = params["value"] == true,
        _ => {}
    }
    mock.result(id, json!({"configOptions": options(&chosen)}));
}

pub(super) fn deliver_answer(mock: &Mock, value: &Value) -> bool {
    let mut slot = mock
        .answer
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let waiting = slot.as_ref().map(|(id, _)| *id);
    if value.get("method").is_some() || waiting.is_none() || value["id"].as_i64() != waiting {
        return false;
    }
    if let Some((_, sender)) = slot.take() {
        let _ = sender.send(value["result"].clone());
    }
    true
}

pub(super) fn drop_question(mock: &Mock) {
    mock.answer
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take();
}

pub(super) fn run_turn(mock: &Mock, id: &Value, params: &Value) {
    let blocks = params["prompt"].as_array().cloned().unwrap_or_default();
    let text = blocks
        .iter()
        .find_map(|block| block["text"].as_str())
        .unwrap_or("");
    let current = text
        .rsplit_once("\nCurrent user message:\n")
        .map_or(text, |(_, current)| current)
        .to_ascii_lowercase();
    let (turn, mode) = {
        let mut chosen = mock.chosen();
        chosen.turns += 1;
        (chosen.turns, chosen.mode.clone())
    };
    if current.contains("fail") && turn == 1 {
        mock.error(id, "The model is overloaded");
        return;
    }
    mock.notify(json!({
        "sessionUpdate": "agent_thought_chunk",
        "content": {"type": "text", "text": "The request names a file, so I look at it first."}
    }));
    let went_on = if current.contains("slow") {
        mock.say("Working.");
        mock.work(30_000)
    } else if current.contains("edit") {
        edit(mock)
    } else if current.contains("ask") {
        ask(mock)
    } else if current.contains("plan") {
        plan(mock)
    } else if current.contains("stream") {
        stream(mock)
    } else {
        let others: Vec<_> = blocks
            .iter()
            .skip(1)
            .filter_map(|block| block["type"].as_str())
            .collect();
        mock.say(&format!("In {mode} mode: {}", current.trim()));
        if !others.is_empty() {
            mock.say(&format!("\n\nAttached: {}", others.join(", ")));
        }
        mock.work(50)
    };
    if went_on {
        mock.notify(json!({
            "sessionUpdate": "usage_update", "used": 12_000 * turn + 6_000, "size": 128_000,
            "cost": {"amount": 0.02 * turn as f64, "currency": "USD"}
        }));
        mock.notify(json!({
            "sessionUpdate": "session_info_update",
            "title": format!("Mock work on {}", current.split_whitespace().next().unwrap_or("it"))
        }));
    }
    let reason = if went_on { "end_turn" } else { "cancelled" };
    mock.result(id, json!({"stopReason": reason}));
}

/// Asks unless everything is allowed. None when the turn was stopped.
fn allowed(mock: &Mock, call: &Value) -> Option<bool> {
    if mock.chosen().allow_all {
        return Some(true);
    }
    match mock.ask(
        call.clone(),
        json!([
            {"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
            {"optionId": "allow-always", "name": "Always allow edits in this folder", "kind": "allow_always"},
            {"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}
        ]),
    ) {
        Perm::Allow => Some(true),
        Perm::Reject => Some(false),
        Perm::Cancel => None,
    }
}

fn change(mock: &Mock, id: &str, path: &str, old: Option<&str>, new: &str) -> Option<()> {
    let verb = if old.is_some() { "Edit" } else { "Create" };
    let call = json!({
        "toolCallId": id, "title": format!("{verb} {path}"), "kind": "edit", "status": "pending",
        "locations": [{"path": path}],
        "content": [{"type": "diff", "path": path, "oldText": old, "newText": new}]
    });
    mock.call("tool_call", call.clone());
    let done = allowed(mock, &call)?;
    let failed = json!({"toolCallId": id, "status": "failed"});
    if !done {
        mock.call("tool_call_update", failed);
        return Some(());
    }
    mock.call("tool_call_update", json!({"toolCallId": id, "status": "in_progress"}));
    let text = match old {
        Some(old) => fs::read_to_string(path).ok()?.replacen(old, new, 1),
        None => new.to_owned(),
    };
    let written = fs::write(path, text).is_ok() && mock.work(60);
    let status = if written { "completed" } else { "failed" };
    mock.call("tool_call_update", json!({"toolCallId": id, "status": status}));
    Some(())
}

fn edit(mock: &Mock) -> bool {
    mock.say("I'll look at the files first.");
    for (id, path) in [("read-1", "README.md"), ("read-2", "Cargo.toml")] {
        mock.call(
            "tool_call",
            json!({
                "toolCallId": id, "title": format!("Read {path}"), "kind": "read", "status": "completed",
                "locations": [{"path": path}]
            }),
        );
    }
    mock.call(
        "tool_call",
        json!({
            "toolCallId": "search-1", "title": "Search intro", "kind": "search",
            "status": "completed", "rawInput": {"pattern": "intro"}
        }),
    );
    let readme = fs::read_to_string("README.md").unwrap_or_default();
    let line = readme.lines().find(|line| !line.is_empty()).unwrap_or("").to_owned();
    let title = format!("{line}, by the mock agent");
    let done = change(mock, "edit-1", "README.md", Some(&line), &title)
        .and_then(|()| change(mock, "edit-2", "notes.md", None, "# Notes\n\nWritten by the mock agent.\n"));
    if done.is_none() {
        return false;
    }
    run(mock, "echo checked", "checked\n")
        && {
            mock.say("I changed the title of [the readme](README.md) and wrote [notes](notes.md).\n\nBoth are in the review.");
            true
        }
}

fn run(mock: &Mock, command: &str, output: &str) -> bool {
    let call = json!({
        "toolCallId": "run-1", "title": format!("Run {command}"), "kind": "execute",
        "status": "pending", "rawInput": {"command": command}
    });
    mock.call("tool_call", call.clone());
    let Some(allowed) = allowed(mock, &call) else {
        return false;
    };
    let result = if allowed {
        json!({
            "toolCallId": "run-1", "status": "completed",
            "content": [{"type": "content", "content": {"type": "text", "text": output}}]
        })
    } else {
        json!({"toolCallId": "run-1", "status": "failed"})
    };
    mock.call("tool_call_update", result);
    true
}

fn ask(mock: &Mock) -> bool {
    let answer = mock.question(json!({
        "mode": "form",
        "message": "Which color should the button have?",
        "requestedSchema": {
            "type": "object",
            "properties": {
                "color": {
                    "type": "string", "title": "Color",
                    "oneOf": [
                        {"const": "blue", "title": "Blue", "description": "As the other buttons"},
                        {"const": "green", "title": "Green"}
                    ]
                }
            },
            "required": ["color"]
        }
    }));
    if mock.cancelled.load(Ordering::SeqCst) {
        return false;
    }
    if answer["action"] != "accept" {
        mock.say("I leave the color as it is.");
        return true;
    }
    mock.say(&format!("{} it is.", answer["content"]["color"].as_str().unwrap_or("?")));
    let answer = mock.question(json!({
        "mode": "form",
        "message": "And where?",
        "requestedSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "title": "Its name", "description": "A word or two"},
                "pages": {"type": "array", "title": "Pages", "items": {"type": "string", "enum": ["Home", "Settings", "Help"]}},
                "large": {"type": "boolean", "title": "Make it large"}
            },
            "required": ["name"]
        }
    }));
    mock.say(&format!("\n\nNoted: {}", answer["content"]));
    !mock.cancelled.load(Ordering::SeqCst)
}

fn plan(mock: &Mock) -> bool {
    let steps = ["Read the code", "Change the title", "Run the tests"];
    for done in 0..=steps.len() {
        let entries: Vec<_> = steps
            .iter()
            .enumerate()
            .map(|(at, step)| {
                let status = match at.cmp(&done) {
                    std::cmp::Ordering::Less => "completed",
                    std::cmp::Ordering::Equal => "in_progress",
                    std::cmp::Ordering::Greater => "pending",
                };
                json!({"content": step, "priority": "medium", "status": status})
            })
            .collect();
        mock.notify(json!({"sessionUpdate": "plan", "entries": entries}));
        if !mock.work(400) {
            return false;
        }
    }
    mock.say("All three steps are done.");
    true
}

fn stream(mock: &Mock) -> bool {
    mock.call(
        "tool_call",
        json!({
            "toolCallId": "run-long", "title": "Run the tests", "kind": "execute",
            "status": "in_progress", "rawInput": {"command": "cargo test"}
        }),
    );
    let mut output = String::new();
    for line in 0..400 {
        output.push_str(&format!("test number_{line} ... ok\n"));
        mock.call(
            "tool_call_update",
            json!({
                "toolCallId": "run-long", "status": "in_progress",
                "content": [{"type": "content", "content": {"type": "text", "text": output}}]
            }),
        );
        // Few pauses: a busy Mac makes each of them much longer than it says.
        if line % 20 == 0 {
            thread::sleep(Duration::from_millis(40));
        }
    }
    mock.call("tool_call_update", json!({"toolCallId": "run-long", "status": "completed"}));
    for part in 0..3_000 {
        if part % 40 == 0 {
            mock.say("\n\n");
        }
        mock.say(if part % 7 == 0 { "`code` " } else { "word " });
        if part % 100 == 0 && !mock.work(20) {
            return false;
        }
    }
    true
}
