//! Structured agent sessions: ACP and Cursor stream-json adapters, using the
//! built-in mock (`outpostd --agent-mock`) so the tests never launch a real agent.

#![cfg(unix)]

mod support;

use outpost_protocol::{
    AgentBackend, AgentEvent, AgentEventBody, AgentSessionInfo, AgentStatus, AgentToolKind,
    AgentToolStatus, Request, Response, StreamEvent, TerminalSize,
};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, StdioDaemon};

const WAIT: Duration = Duration::from_secs(8);

fn mock_config() -> serde_json::Value {
    let bin = env!("CARGO_BIN_EXE_outpostd");
    serde_json::json!({
        "agents": [
            {
                "name": "Mock ACP",
                "command": bin,
                "args": ["--agent-mock", "acp"],
                "backend": "acp",
                "models": ["mock-model"]
            },
            {
                "name": "Mock Cursor",
                "command": bin,
                "args": ["--agent-mock", "cursor"],
                "backend": "cursor"
            },
            {
                "name": "Missing Binary",
                "command": "/workspace/outpost/does-not-exist-agent",
                "args": [],
                "backend": "acp"
            }
        ]
    })
}

fn start(client: &mut StdioDaemon, agent: &str, prompt: &str) -> AgentSessionInfo {
    match client.request(Request::AgentStart {
        agent: agent.into(),
        model: None,
        cwd: None,
        prompt: prompt.into(),
        backend: None,
    }) {
        Response::AgentStarted { session } => session,
        other => panic!("agent start failed: {other:?}"),
    }
}

fn attached(client: &mut StdioDaemon, id: &str) -> (AgentSessionInfo, Vec<AgentEvent>) {
    match client.request(Request::AgentAttach {
        id: id.into(),
        after: 0,
    }) {
        Response::AgentAttached { session, events } => (session, events),
        other => panic!("attach {id} failed: {other:?}"),
    }
}

fn wait_until(
    client: &mut StdioDaemon,
    id: &str,
    mut ready: impl FnMut(&AgentSessionInfo, &[AgentEvent]) -> bool,
) -> (AgentSessionInfo, Vec<AgentEvent>) {
    let deadline = Instant::now() + WAIT;
    loop {
        let (session, events) = attached(client, id);
        if ready(&session, &events) {
            return (session, events);
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {id}: status {:?} error {:?} events {}",
            session.status,
            session.error,
            events.len()
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn assistant(events: &[AgentEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::AssistantText { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn thought(events: &[AgentEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::Thought { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn error_messages(events: &[AgentEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::Error { message } => Some(message.clone()),
            _ => None,
        })
        .collect()
}

fn user_text(events: &[AgentEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::UserMessage { text } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn acp_mock_approves_a_tool_replays_and_accepts_a_follow_up() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);

    let session = start(&mut client, "Mock ACP", "Explain the readme");
    assert_eq!(session.backend, AgentBackend::Acp);
    assert_eq!(session.agent, "Mock ACP");
    assert_eq!(session.available_models, vec!["mock-model".to_owned()]);

    let (waiting, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::WaitingApproval
    });
    let request_id = waiting
        .permission_request
        .clone()
        .expect("permission request id");
    assert!(
        events.iter().any(|event| matches!(
            &event.body,
            AgentEventBody::PermissionRequest { title, .. } if title == "Run echo"
        )),
        "missing permission request"
    );
    assert_eq!(assistant(&events), "Hello from mock.");
    assert_eq!(thought(&events), "Considering the request.");
    assert_eq!(user_text(&events), vec!["Explain the readme".to_owned()]);

    let Response::AgentUpdated { session: updated } = client.request(Request::AgentPermission {
        id: session.id.clone(),
        request_id,
        option_id: Some("allow-once".into()),
    }) else {
        panic!("permission response was not accepted");
    };
    assert_ne!(updated.status, AgentStatus::WaitingApproval);

    let (idle, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Idle && assistant(events).contains("Done.")
    });
    assert_eq!(assistant(&events), "Hello from mock.Done.");
    assert!(events.iter().any(|event| match &event.body {
        AgentEventBody::ToolCall {
            id,
            kind,
            status,
            command,
            diff,
            ..
        } => {
            id == "call-1"
                && *kind == AgentToolKind::Execute
                && *status == AgentToolStatus::Completed
                && command.as_deref() == Some("echo hi")
                && diff
                    .as_deref()
                    .is_some_and(|diff| diff.contains("README.md") && diff.contains("new"))
        }
        _ => false,
    }));
    assert!(events.iter().any(|event| match &event.body {
        AgentEventBody::Plan { entries } => {
            entries
                .iter()
                .any(|entry| entry.content == "Update the readme")
        }
        _ => false,
    }));
    assert!(events.iter().any(|event| matches!(
        &event.body,
        AgentEventBody::Done { stop_reason: Some(reason) } if reason == "end_turn"
    )));
    assert_eq!(idle.title, "Explain the readme");

    let mut other = daemon.stdio();
    other.open(&workspace);
    let (replayed, replay) = attached(&mut other, &session.id);
    assert_eq!(replayed.status, AgentStatus::Idle);
    assert_eq!(assistant(&replay), assistant(&events));
    assert_eq!(replayed.seq, idle.seq);

    let Response::AgentUpdated { .. } = client.request(Request::AgentPrompt {
        id: session.id.clone(),
        text: "skip-permission next".into(),
    }) else {
        panic!("follow-up was rejected");
    };
    let (_, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Idle && assistant(events).contains("Follow up:")
    });
    assert!(assistant(&events).contains("Follow up: skip-permission next"));
    assert_eq!(
        user_text(&events),
        vec![
            "Explain the readme".to_owned(),
            "skip-permission next".to_owned()
        ]
    );

    let last = events.last().map(|event| event.seq).unwrap_or(0);
    let Response::AgentAttached { events: fresh, .. } = other.request(Request::AgentAttach {
        id: session.id.clone(),
        after: last,
    }) else {
        panic!("incremental attach failed");
    };
    assert!(
        fresh.is_empty() || fresh.iter().all(|event| event.seq > last),
        "incremental attach returned old events"
    );

    assert_eq!(
        client.request(Request::AgentClose {
            id: session.id.clone()
        }),
        Response::Ok
    );
    let Response::AgentList { sessions } = client.request(Request::AgentList) else {
        panic!("expected agent list");
    };
    assert!(sessions.is_empty());
    assert!(matches!(
        other.request(Request::AgentAttach {
            id: session.id,
            after: 0
        }),
        Response::Error { .. }
    ));
}

#[test]
fn acp_mock_cancel_then_follow_up() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock ACP", "slow please");
    wait_until(&mut client, &session.id, |_, events| {
        assistant(events).contains("Working.")
    });
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: "too soon".into(),
        }),
        Response::Error { .. }
    ));
    let Response::AgentUpdated { session: canceled } = client.request(Request::AgentCancel {
        id: session.id.clone(),
    }) else {
        panic!("cancel failed");
    };
    assert_eq!(canceled.status, AgentStatus::Canceled);
    // The mock notices session/cancel on its next 20ms tick and only then
    // accepts another prompt. Cancel itself returns as soon as the flag is set.
    thread::sleep(Duration::from_millis(500));
    let Response::AgentUpdated { .. } = client.request(Request::AgentPrompt {
        id: session.id.clone(),
        text: "skip-permission after cancel".into(),
    }) else {
        panic!("follow-up after cancel was rejected");
    };
    let (idle, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Idle && assistant(events).contains("Follow up:")
    });
    assert_eq!(idle.status, AgentStatus::Idle);
    assert!(assistant(&events).contains("Follow up: skip-permission after cancel"));
}

#[test]
fn cursor_stream_json_skips_duplicate_flushes_and_resumes() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock Cursor", "hello");
    assert_eq!(session.backend, AgentBackend::Cursor);
    let (idle, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert_eq!(assistant(&events), "Hello");
    assert_eq!(idle.model.as_deref(), Some("mock"));
    assert!(events.iter().any(|event| match &event.body {
        AgentEventBody::ToolCall {
            kind,
            status,
            command,
            output,
            ..
        } => {
            *kind == AgentToolKind::Execute
                && *status == AgentToolStatus::Completed
                && command.as_deref() == Some("echo hi")
                && output.as_deref() == Some("hi\n")
        }
        _ => false,
    }));

    let Response::AgentUpdated { .. } = client.request(Request::AgentPrompt {
        id: session.id.clone(),
        text: "next".into(),
    }) else {
        panic!("cursor follow-up was rejected");
    };
    let (_, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Idle && assistant(events).contains("Follow up:")
    });
    assert!(assistant(&events).contains("Follow up: next"));
    assert!(!assistant(&events).contains("HelloHello"));
}

#[test]
fn cursor_stream_json_cancel_stops_a_slow_turn() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock Cursor", "slow please");
    wait_until(&mut client, &session.id, |_, events| {
        assistant(events).contains("Working.")
    });
    let Response::AgentUpdated { session: canceled } = client.request(Request::AgentCancel {
        id: session.id.clone(),
    }) else {
        panic!("cancel failed");
    };
    assert_eq!(canceled.status, AgentStatus::Canceled);
    let (session, events) = attached(&mut client, &session.id);
    assert_eq!(session.status, AgentStatus::Canceled);
    assert!(events.iter().any(|event| matches!(
        &event.body,
        AgentEventBody::Done { stop_reason: Some(reason) } if reason == "cancelled"
    )));
}

#[test]
fn structured_sessions_survive_a_daemon_restart() {
    let mut daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock ACP", "Explain the readme");
    let (waiting, _) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::WaitingApproval
    });
    let request_id = waiting.permission_request.expect("permission request");
    client.request(Request::AgentPermission {
        id: session.id.clone(),
        request_id,
        option_id: Some("allow-once".into()),
    });
    let (_, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Idle && assistant(events).contains("Done.")
    });
    drop(client);

    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let Response::AgentList { sessions } = client.request(Request::AgentList) else {
        panic!("expected agent list");
    };
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].id, session.id);
    assert_eq!(sessions[0].status, AgentStatus::Done);
    let (restored, replay) = attached(&mut client, &session.id);
    assert_eq!(restored.status, AgentStatus::Done);
    assert_eq!(assistant(&replay), assistant(&events));
    assert!(replay.iter().any(|event| matches!(
        &event.body,
        AgentEventBody::Status {
            status: AgentStatus::Done
        }
    )));
}

#[test]
fn terminal_agent_spawn_still_works_beside_structured_sessions() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: Some("Mock ACP".into()),
        size: TerminalSize { rows: 24, cols: 80 },
    }) else {
        panic!("terminal agent spawn failed");
    };
    assert_eq!(session.agent.as_deref(), Some("Mock ACP"));
    let Response::PtyList { sessions } = client.request(Request::PtyList) else {
        panic!("expected pty list");
    };
    assert!(sessions.iter().any(|pty| pty.id == session.id));
    assert_eq!(
        client.request(Request::PtyClose {
            id: session.id.clone()
        }),
        Response::Ok
    );
    let Response::PtyList { sessions } = client.request(Request::PtyList) else {
        panic!("expected pty list");
    };
    assert!(sessions.iter().all(|pty| pty.id != session.id));
    let Response::AgentList { sessions } = client.request(Request::AgentList) else {
        panic!("expected agent list");
    };
    assert!(sessions.is_empty());
}

#[test]
fn unknown_agent_and_missing_binary_do_not_leave_a_session() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    assert!(matches!(
        client.request(Request::AgentStart {
            agent: "Not configured".into(),
            model: None,
            cwd: None,
            prompt: "hi".into(),
            backend: None,
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::AgentStart {
            agent: "Missing Binary".into(),
            model: None,
            cwd: None,
            prompt: "hi".into(),
            backend: None,
        }),
        Response::Error { .. }
    ));
    let Response::AgentList { sessions } = client.request(Request::AgentList) else {
        panic!("expected agent list");
    };
    assert!(sessions.is_empty());
}

#[test]
fn stream_pushes_agent_events() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock ACP", "skip-permission stream");
    let saw = stream.event_where(WAIT, |event| match event {
        StreamEvent::AgentEvent { event }
            if event.session_id == session.id
                && matches!(event.body, AgentEventBody::UserMessage { .. }) =>
        {
            Some(())
        }
        _ => None,
    });
    assert!(saw.is_some(), "stream did not push the user message");
    let changed = stream.event_where(WAIT, |event| match event {
        StreamEvent::AgentsChanged { generation } if generation > 0 => Some(generation),
        _ => None,
    });
    assert!(
        changed.is_some(),
        "stream did not push an agents roster change"
    );
}

/// A program named `agent` so the ACP adapter treats it as Cursor. It records
/// its argv, accepts `initialize`, and rejects `session/new` as untrusted.
fn write_cursor_trust_agent(dir: &Path) -> std::path::PathBuf {
    let program = dir.join("agent");
    let log = serde_json::to_string(dir.join("argv.txt").to_str().unwrap()).unwrap();
    let script = format!(
        r#"#!/usr/bin/python3
import json, sys
with open({log}, "w", encoding="utf-8") as handle:
    handle.write("\n".join(sys.argv[1:]))
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    message = json.loads(raw)
    method = message.get("method")
    ident = message.get("id")
    if method == "initialize":
        sys.stdout.write(json.dumps({{"jsonrpc": "2.0", "id": ident, "result": {{"protocolVersion": 1}}}}) + "\n")
        sys.stdout.flush()
    elif method == "session/new":
        sys.stdout.write(json.dumps({{
            "jsonrpc": "2.0",
            "id": ident,
            "error": {{"code": -32600, "message": "Invalid request: Workspace Trust Required: /tmp/demo is not trusted"}},
        }}) + "\n")
        sys.stdout.flush()
        break
"#
    );
    fs::write(&program, script).unwrap();
    let mut permissions = fs::metadata(&program).unwrap().permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&program, permissions).unwrap();
    program
}

#[test]
fn cursor_acp_trusts_a_trusted_workspace_and_keeps_one_error() {
    let bin = tempfile::tempdir().unwrap();
    let program = write_cursor_trust_agent(bin.path());
    let log = bin.path().join("argv.txt");
    let config = serde_json::json!({
        "agents": [{
            "name": "Cursor",
            "command": program.to_str().unwrap(),
            "backend": "acp"
        }]
    });
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), config);
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);

    let prompt = "Explain the readme\nsecond line";
    let session = start(&mut client, "Cursor", prompt);
    assert_eq!(session.title, "Explain the readme");
    let (failed, events) = wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Error && error_messages(events).len() == 1
    });
    assert_eq!(failed.title, "Explain the readme");
    assert_eq!(user_text(&events), vec![prompt.to_owned()]);
    let messages = error_messages(&events);
    assert_eq!(messages.len(), 1, "{messages:?}");
    assert!(
        messages[0].contains("Workspace Trust Required"),
        "{}",
        messages[0]
    );
    let argv = fs::read_to_string(&log).unwrap();
    let args: Vec<&str> = argv.lines().collect();
    assert!(args.contains(&"acp"), "{argv}");
    assert!(!args.contains(&"--trust"), "{argv}");

    thread::sleep(Duration::from_millis(200));
    let (again, events) = attached(&mut client, &session.id);
    assert_eq!(again.status, AgentStatus::Error);
    assert_eq!(error_messages(&events), messages);

    client.trust();
    let session = start(&mut client, "Cursor", prompt);
    wait_until(&mut client, &session.id, |session, events| {
        session.status == AgentStatus::Error && error_messages(events).len() == 1
    });
    let argv = fs::read_to_string(&log).unwrap();
    let args: Vec<&str> = argv.lines().collect();
    let trust_at = args
        .iter()
        .position(|arg| *arg == "--trust")
        .unwrap_or_else(|| {
            panic!("missing --trust in {argv}");
        });
    let acp_at = args
        .iter()
        .position(|arg| *arg == "acp")
        .unwrap_or_else(|| {
            panic!("missing acp in {argv}");
        });
    assert!(trust_at < acp_at, "{argv}");
}
