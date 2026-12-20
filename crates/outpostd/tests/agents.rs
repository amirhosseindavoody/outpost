//! Structured agent sessions: ACP and Cursor stream-json adapters, using the
//! built-in mock (`outpostd --agent-mock`) so the tests never launch a real agent.

#![cfg(unix)]

mod support;

use outpost_protocol::{
    AgentBackend, AgentEvent, AgentEventBody, AgentSessionInfo, AgentStatus, AgentToolKind,
    AgentToolStatus, AgentWorkspaceSessions, Request, Response, StreamEvent, TerminalSize, VERSION,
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
fn agent_commands_are_checked_on_the_daemon_host() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let executable = workspace.join("executable-agent");
    let non_executable = workspace.join("non-executable-agent");
    fs::write(&executable, "#!/bin/sh\n").unwrap();
    fs::write(&non_executable, "#!/bin/sh\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    fs::set_permissions(&non_executable, fs::Permissions::from_mode(0o644)).unwrap();
    let mut client = daemon.stdio();
    client.open(&workspace);

    let commands = vec![
        "curl".to_owned(),
        "outpost-agent-missing-command".to_owned(),
        executable.to_string_lossy().into_owned(),
        "./executable-agent".to_owned(),
        "./non-executable-agent".to_owned(),
        "./missing-agent".to_owned(),
    ];
    let Response::AgentCommands { found } = client.request(Request::AgentCommands {
        commands: commands.clone(),
    }) else {
        panic!("agent command probe failed");
    };
    assert_eq!(
        found,
        vec![
            commands[0].clone(),
            commands[2].clone(),
            commands[3].clone()
        ]
    );
}

#[test]
fn copilot_default_uses_recorded_acp_sessions() {
    // Copilot 1.0.127 capture. The model used a local test provider.
    let temp = tempfile::tempdir().unwrap();
    let bin = temp.path().join("bin");
    fs::create_dir(&bin).unwrap();
    fs::write(
        bin.join("copilot-acp.json"),
        include_str!("fixtures/copilot-acp.json"),
    )
    .unwrap();
    let program = bin.join("copilot");
    fs::write(
        &program,
        r#"#!/usr/bin/python3
import json, pathlib, sys

root = pathlib.Path(__file__).parent
recorded = json.loads((root / "copilot-acp.json").read_text())
assert sys.argv[1:] == ["--acp", "--model", "fake-local"], sys.argv
for line in sys.stdin:
    request = json.loads(line)
    method = request["method"]
    with (root / "copilot-requests").open("a") as log:
        log.write(line)
    if method == "initialize":
        assert request["params"]["clientCapabilities"]["_meta"]["github.com/copilot"]["interactive"]
    if method == "session/load":
        assert request["params"]["sessionId"] == "fixture-copilot"
    if method in ("session/load", "session/prompt"):
        for notification in recorded["updates"]:
            print(json.dumps(notification), flush=True)
    response = recorded[method]
    if method == "session/new" and (root / "signed-out").exists():
        response = recorded["unauthenticated"]
    response["id"] = request["id"]
    print(json.dumps(response), flush=True)
"#,
    )
    .unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    let mut daemon = Daemon::start_with_config(temp, serde_json::json!({}));
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    assert_eq!(
        client.request(Request::AgentCommands {
            commands: vec!["copilot".into()]
        }),
        Response::AgentCommands {
            found: vec!["copilot".into()]
        }
    );

    let prompt = "Reply only with LIVE_OK.";
    let start_copilot = |client: &mut StdioDaemon| {
        let response = client.request(Request::AgentStart {
            agent: "GitHub Copilot".into(),
            model: Some("fake-local".into()),
            cwd: None,
            prompt: prompt.into(),
            backend: None,
        });
        let Response::AgentStarted { session } = response else {
            panic!("Copilot default did not start: {response:?}");
        };
        assert_eq!(session.backend, AgentBackend::Acp);
        session
    };
    let requests = bin.join("copilot-requests");
    let restricted = start_copilot(&mut client);
    assert_eq!(restricted.status, AgentStatus::Error);
    assert!(restricted.error.unwrap().contains("workspace trust"));
    assert!(!requests.exists());
    client.trust();

    let signed_out = bin.join("signed-out");
    fs::write(&signed_out, "").unwrap();
    let signed_out_session = start_copilot(&mut client);
    let (failed, _) = wait_until(&mut client, &signed_out_session.id, |session, _| {
        session.status == AgentStatus::Error
    });
    let error = failed.error.unwrap();
    assert!(
        error.contains("copilot login") && error.contains("Authentication required"),
        "{error}"
    );
    fs::remove_file(signed_out).unwrap();

    let session = start_copilot(&mut client);
    let (first, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert_eq!(first.available_models, ["auto", "fake-local"]);
    assert_eq!(user_text(&events), [prompt]);
    assert_eq!(assistant(&events), "LIVE_OK");
    drop(client);
    daemon.restart();

    let mut client = daemon.stdio();
    client.open(&workspace);
    let follow_up = "Reply again.";
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: follow_up.into()
        }),
        Response::AgentUpdated { .. }
    ));
    let (resumed, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert_eq!(resumed.available_models, ["auto", "fake-local"]);
    assert_eq!(user_text(&events), [prompt, follow_up]);
    assert_eq!(assistant(&events), "LIVE_OKLIVE_OK");
    let sent: Vec<serde_json::Value> = fs::read_to_string(requests)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(sent[sent.len() - 2]["method"], "session/load");
    assert_eq!(
        sent.last().unwrap()["params"]["prompt"][0]["text"],
        follow_up
    );
    assert_eq!(
        client.request(Request::AgentClose { id: session.id }),
        Response::Ok
    );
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
    let follow_up = "skip-permission explain the change";
    assert!(matches!(
        client.request(Request::AgentPrompt { id: session.id.clone(), text: follow_up.into() }),
        Response::AgentUpdated { session } if session.status == AgentStatus::Resuming
    ));
    let (resumed, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert!(resumed.error.is_none());
    assert!(
        assistant(&events)
            .contains("Earlier conversation (context only):\nUser: Explain the readme\n")
    );
    assert!(assistant(&events).contains(&format!("Current user message:\n{follow_up}")));
    assert_eq!(user_text(&events), ["Explain the readme", follow_up]);
}

#[test]
fn acp_restores_the_saved_id_when_the_daemon_restarts() {
    for (capability, expected) in [("--load", "Loaded: "), ("--resume", "Resumed: ")] {
        let mut config = mock_config();
        config["agents"][0]["args"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!(capability));
        let mut daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), config);
        let workspace = daemon.workspace();
        let mut client = daemon.stdio();
        client.open(&workspace);
        let session = start(&mut client, "Mock ACP", "skip-permission first");
        let (finished, _) = wait_until(&mut client, &session.id, |session, _| {
            session.status == AgentStatus::Idle
        });
        drop(client);

        daemon.restart();
        let mut client = daemon.stdio();
        client.open(&workspace);
        let after = "skip-permission next";
        assert!(matches!(
            client.request(Request::AgentPrompt {
                id: session.id.clone(),
                text: after.into()
            }),
            Response::AgentUpdated { .. }
        ));
        let (_, events) = wait_until(&mut client, &session.id, |session, _| {
            session.status == AgentStatus::Idle
        });
        let later: Vec<_> = events
            .into_iter()
            .filter(|event| event.seq > finished.seq)
            .collect();
        assert_eq!(assistant(&later), format!("{expected}{after}"));
        assert_eq!(user_text(&later), [after]);
    }
}

#[test]
fn restart_stops_an_approval_and_allows_a_follow_up() {
    let mut daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock ACP", "Check the readme");
    let (waiting, _) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::WaitingApproval
    });
    drop(client);
    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let (stopped, events) = attached(&mut client, &session.id);
    assert_eq!(stopped.status, AgentStatus::Done);
    assert!(stopped.error.is_none());
    assert!(stopped.permission_request.is_none());
    assert!(events.iter().any(|event| matches!(
        &event.body,
        AgentEventBody::PermissionResolved { request_id, option_id: None }
            if Some(request_id) == waiting.permission_request.as_ref()
    )));
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: "skip-permission after restart".into()
        }),
        Response::AgentUpdated { .. }
    ));
    wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
}

#[test]
fn jsonl_restores_the_saved_id_when_the_daemon_restarts() {
    let mut daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock Cursor", "First prompt");
    wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    drop(client);

    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&workspace);
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: "Next prompt".into()
        }),
        Response::AgentUpdated { .. }
    ));
    let (_, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert_eq!(assistant(&events), "HelloFollow up: Next prompt");
}

#[test]
fn one_shot_agent_finishes_after_its_process_exits() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock Cursor", "hold after result");
    wait_until(&mut client, &session.id, |_, _| {
        workspace.join("mock-result-sent").exists()
    });
    let (finishing, _) = attached(&mut client, &session.id);
    assert_eq!(finishing.status, AgentStatus::Running);
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: "Too early".into()
        }),
        Response::Error { .. }
    ));
    fs::write(workspace.join("mock-exit"), "").unwrap();
    wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
}

#[test]
fn codex_replays_context_if_the_interrupted_process_holds_the_thread() {
    let temp = tempfile::tempdir().unwrap();
    let command = temp.path().join("mock-codex");
    fs::write(
        &command,
        r#"#!/usr/bin/python3
import json, sys
if sys.argv[1:3] == ["exec", "resume"]:
    sys.exit("Error: thread/resume failed: thread already has an active writer")
print(json.dumps({"type": "thread.started", "thread_id": "test-thread"}))
print(json.dumps({"type": "item.completed", "item": {"type": "agent_message", "text": sys.argv[-1]}}))
print(json.dumps({"type": "turn.completed"}))
"#,
    )
    .unwrap();
    fs::set_permissions(&command, fs::Permissions::from_mode(0o755)).unwrap();
    let config = serde_json::json!({
        "agents": [{"name": "Mock Codex", "command": command, "backend": "codex"}]
    });
    let mut daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let session = start(&mut client, "Mock Codex", "First prompt");
    wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    drop(client);
    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&workspace);
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: session.id.clone(),
            text: "Next prompt".into()
        }),
        Response::AgentUpdated { .. }
    ));
    let (_, events) = wait_until(&mut client, &session.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    assert!(
        assistant(&events).contains("Earlier conversation (context only):\nUser: First prompt")
    );
    assert_eq!(user_text(&events), ["First prompt", "Next prompt"]);
    assert!(error_messages(&events).is_empty());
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

fn listed(client: &mut StdioDaemon) -> Vec<AgentSessionInfo> {
    let Response::AgentList { sessions } = client.request(Request::AgentList) else {
        panic!("expected agent list");
    };
    sessions
}

fn ids(sessions: &[AgentSessionInfo]) -> Vec<String> {
    let mut ids: Vec<String> = sessions.iter().map(|session| session.id.clone()).collect();
    ids.sort();
    ids
}

#[test]
fn each_workspace_lists_all_of_its_agents_and_no_others() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let first = daemon.workspace();
    fs::create_dir(first.join("api")).unwrap();
    let second = first.parent().unwrap().join("second project");
    fs::create_dir(&second).unwrap();

    let mut a = daemon.stdio();
    a.open(&first);
    let mut b = daemon.stdio();
    b.open(&second);

    // Three agents in the first workspace: two kinds, and one in a subfolder.
    let a1 = start(&mut a, "Mock ACP", "skip-permission one");
    let a2 = start(&mut a, "Mock Cursor", "two");
    let a3 = match a.request(Request::AgentStart {
        agent: "Mock ACP".into(),
        model: None,
        cwd: Some("api".into()),
        prompt: "skip-permission three".into(),
        backend: None,
    }) {
        Response::AgentStarted { session } => session,
        other => panic!("agent start in a subfolder failed: {other:?}"),
    };
    // Two in the second.
    let b1 = start(&mut b, "Mock ACP", "skip-permission four");
    let b2 = start(&mut b, "Mock Cursor", "five");

    let mut first_ids = vec![a1.id.clone(), a2.id.clone(), a3.id.clone()];
    first_ids.sort();
    let mut second_ids = vec![b1.id.clone(), b2.id.clone()];
    second_ids.sort();

    let first_list = listed(&mut a);
    assert_eq!(ids(&first_list), first_ids);
    assert_eq!(ids(&listed(&mut b)), second_ids);
    let agents: Vec<&str> = first_list.iter().map(|s| s.agent.as_str()).collect();
    assert_eq!(agents.iter().filter(|a| **a == "Mock ACP").count(), 2);
    assert_eq!(agents.iter().filter(|a| **a == "Mock Cursor").count(), 1);

    // A new client on either workspace sees the same sessions, which is what a
    // reconnect or a second window does.
    let mut a_again = daemon.stdio();
    a_again.open(&first);
    assert_eq!(ids(&listed(&mut a_again)), first_ids);
    let mut b_again = daemon.stdio();
    b_again.open(&second);
    assert_eq!(ids(&listed(&mut b_again)), second_ids);

    // The lists stay whole once the turns finish.
    wait_until(&mut a, &a1.id, |s, _| s.status == AgentStatus::Idle);
    wait_until(&mut b, &b1.id, |s, _| s.status == AgentStatus::Idle);
    assert_eq!(ids(&listed(&mut a)), first_ids);
    assert_eq!(ids(&listed(&mut b)), second_ids);
}

fn listed_all(client: &mut StdioDaemon) -> Vec<AgentWorkspaceSessions> {
    let Response::AgentListAll { workspaces } = client.request(Request::AgentListAll) else {
        panic!("expected agent list for every workspace");
    };
    workspaces
}

#[test]
fn every_workspace_lists_together_on_request() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let first = daemon.workspace();
    let second = first.parent().unwrap().join("second project");
    fs::create_dir(&second).unwrap();
    let empty = first.parent().unwrap().join("empty project");
    fs::create_dir(&empty).unwrap();

    // Listing needs an open workspace, like every agent request.
    let mut closed = daemon.stdio();
    assert_eq!(
        closed.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );
    assert!(matches!(
        closed.request(Request::AgentListAll),
        Response::Error { .. }
    ));

    let mut a = daemon.stdio();
    a.open(&first);
    let mut b = daemon.stdio();
    b.open(&second);
    let mut c = daemon.stdio();
    c.open(&empty);
    assert!(listed_all(&mut c).is_empty());

    let a1 = start(&mut a, "Mock ACP", "skip-permission one");
    let a2 = start(&mut a, "Mock Cursor", "two");
    let b1 = start(&mut b, "Mock ACP", "skip-permission three");

    // Every connection sees every workspace's sessions, grouped by root and
    // sorted by root, oldest session first, whichever workspace it opened.
    let mut roots = vec![
        first.to_str().unwrap().to_owned(),
        second.to_str().unwrap().to_owned(),
    ];
    roots.sort();
    for client in [&mut a, &mut b, &mut c] {
        let all = listed_all(client);
        let listed_roots: Vec<&str> = all.iter().map(|group| group.root.as_str()).collect();
        assert_eq!(listed_roots, roots);
        let group = |root: &Path| {
            all.iter()
                .find(|group| group.root == root.to_str().unwrap())
                .unwrap()
                .sessions
                .iter()
                .map(|session| session.id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(group(&first), vec![a1.id.clone(), a2.id.clone()]);
        assert_eq!(group(&second), vec![b1.id.clone()]);
    }
    // The workspace list is unchanged.
    assert_eq!(ids(&listed(&mut c)), Vec::<String>::new());

    // A session stays tied to its own workspace: listing it elsewhere does
    // not let another workspace attach to, prompt or close it.
    assert!(matches!(
        c.request(Request::AgentAttach {
            id: a1.id.clone(),
            after: 0
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        c.request(Request::AgentPrompt {
            id: a1.id.clone(),
            text: "hello".into()
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        c.request(Request::AgentClose { id: b1.id.clone() }),
        Response::Error { .. }
    ));

    // Status changes in another workspace show in the next list.
    wait_until(&mut b, &b1.id, |s, _| s.status == AgentStatus::Idle);
    let all = listed_all(&mut a);
    let status = all
        .iter()
        .flat_map(|group| group.sessions.iter())
        .find(|session| session.id == b1.id)
        .unwrap()
        .status;
    assert_eq!(status, AgentStatus::Idle);

    // A closed session leaves the list, and so does a workspace with none.
    assert_eq!(
        b.request(Request::AgentClose { id: b1.id.clone() }),
        Response::Ok
    );
    let all = listed_all(&mut c);
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].root, first.to_str().unwrap());
}

fn user_seqs(events: &[AgentEvent]) -> Vec<u64> {
    events
        .iter()
        .filter(|event| matches!(event.body, AgentEventBody::UserMessage { .. }))
        .map(|event| event.seq)
        .collect()
}

fn fork(client: &mut StdioDaemon, id: &str, before_seq: Option<u64>) -> AgentSessionInfo {
    match client.request(Request::AgentFork {
        id: id.into(),
        before_seq,
    }) {
        Response::AgentStarted { session } => session,
        other => panic!("fork of {id} failed: {other:?}"),
    }
}

fn prompt_and_wait(client: &mut StdioDaemon, id: &str, text: &str) -> Vec<AgentEvent> {
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: id.into(),
            text: text.into()
        }),
        Response::AgentUpdated { .. }
    ));
    let (_, events) = wait_until(client, id, |session, events| {
        session.status == AgentStatus::Idle
            && user_text(events).last().map(String::as_str) == Some(text)
    });
    events
}

#[test]
fn a_fork_copies_the_conversation_and_continues_on_its_own() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let source = start(&mut client, "Mock ACP", "skip-permission first question");
    wait_until(&mut client, &source.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    let source_events = prompt_and_wait(&mut client, &source.id, "skip-permission second question");

    // A fork of the whole conversation is idle, keeps the title and has both turns.
    let whole = fork(&mut client, &source.id, None);
    assert_ne!(whole.id, source.id);
    assert_eq!(whole.forked_from.as_deref(), Some(source.id.as_str()));
    assert_eq!(whole.side_of, None);
    assert_eq!(whole.status, AgentStatus::Done);
    assert_eq!(whole.title, "skip-permission first question");
    assert_eq!(whole.agent, "Mock ACP");
    let (_, copied) = attached(&mut client, &whole.id);
    assert_eq!(user_text(&copied), user_text(&source_events));
    assert_eq!(assistant(&copied), assistant(&source_events));
    assert!(copied.iter().all(|event| event.session_id == whole.id));
    let copied_seq = whole.copied_seq.expect("copied events");
    assert!(
        copied
            .iter()
            .filter(|event| event.seq <= copied_seq)
            .all(|event| !matches!(
                event.body,
                AgentEventBody::Status { .. } | AgentEventBody::PermissionRequest { .. }
            ))
    );

    // Its next prompt starts a new process that gets the copy as context.
    let forked = prompt_and_wait(&mut client, &whole.id, "skip-permission fork follow up");
    // Its own first message names it.
    let (renamed, _) = attached(&mut client, &whole.id);
    assert_eq!(renamed.title, "skip-permission fork follow up");
    let reply = assistant(&forked);
    assert!(
        reply.contains(
            "Earlier conversation (context only):\nUser: skip-permission first question\n"
        )
    );
    assert!(reply.contains("Current user message:\nskip-permission fork follow up"));
    // The original conversation is unchanged.
    let (_, original) = attached(&mut client, &source.id);
    assert_eq!(
        user_text(&original),
        [
            "skip-permission first question",
            "skip-permission second question"
        ]
    );
    assert!(!assistant(&original).contains("fork follow up"));

    // A fork from the second question keeps only what came before it.
    let second_seq = user_seqs(&source_events)[1];
    let earlier = fork(&mut client, &source.id, Some(second_seq));
    let (_, copied) = attached(&mut client, &earlier.id);
    assert_eq!(user_text(&copied), ["skip-permission first question"]);

    // A fork of a turn that is still running leaves the running turn out.
    assert!(matches!(
        client.request(Request::AgentPrompt {
            id: source.id.clone(),
            text: "slow third question".into()
        }),
        Response::AgentUpdated { .. }
    ));
    wait_until(&mut client, &source.id, |_, events| {
        assistant(events).contains("Working.")
    });
    let running = fork(&mut client, &source.id, None);
    let (_, copied) = attached(&mut client, &running.id);
    assert_eq!(
        user_text(&copied),
        [
            "skip-permission first question",
            "skip-permission second question"
        ]
    );
    client.request(Request::AgentCancel {
        id: source.id.clone(),
    });

    let mut listed_ids = ids(&listed(&mut client));
    listed_ids.retain(|id| id != &source.id);
    let mut forks = vec![whole.id, earlier.id, running.id];
    forks.sort();
    assert_eq!(listed_ids, forks);
}

#[test]
fn a_side_question_answers_without_changing_the_main_conversation() {
    let daemon = Daemon::start_with_config(tempfile::tempdir().unwrap(), mock_config());
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let main = start(&mut client, "Mock ACP", "slow refactor the parser");
    wait_until(&mut client, &main.id, |_, events| {
        assistant(events).contains("Working.")
    });

    // The side question runs while the main turn keeps going.
    let Response::AgentStarted { session: side } = client.request(Request::AgentSideQuestion {
        id: main.id.clone(),
        text: "What are you working on?".into(),
    }) else {
        panic!("side question failed");
    };
    assert_eq!(side.side_of.as_deref(), Some(main.id.as_str()));
    assert_eq!(side.forked_from, None);
    let copied_seq = side
        .copied_seq
        .expect("the side question copies the conversation");
    let (_, events) = wait_until(&mut client, &side.id, |session, _| {
        session.status == AgentStatus::Idle
    });
    let own: Vec<AgentEvent> = events
        .into_iter()
        .filter(|event| event.seq > copied_seq)
        .collect();
    assert_eq!(user_text(&own), ["What are you working on?"]);
    let answer = assistant(&own);
    assert!(
        answer.contains("Side answer: What are you working on?"),
        "{answer}"
    );

    let (main_now, main_events) = attached(&mut client, &main.id);
    assert_eq!(main_now.status, AgentStatus::Running);
    assert_eq!(user_text(&main_events), ["slow refactor the parser"]);
    assert!(!assistant(&main_events).contains("Side answer"));

    // A side session can take a follow-up, cannot be forked, and does not
    // count toward the workspace limit.
    let follow = prompt_and_wait(&mut client, &side.id, "skip-permission and after that?");
    assert_eq!(
        user_text(&follow).last().map(String::as_str),
        Some("skip-permission and after that?")
    );
    assert!(matches!(
        client.request(Request::AgentFork {
            id: side.id.clone(),
            before_seq: None
        }),
        Response::Error { .. }
    ));

    // A new side question keeps the earlier ones, up to eight. The ninth
    // closes the oldest one that is not answering.
    let ask = |client: &mut StdioDaemon, text: String| {
        let Response::AgentStarted { session } = client.request(Request::AgentSideQuestion {
            id: main.id.clone(),
            text,
        }) else {
            panic!("side question failed");
        };
        session
    };
    let second = ask(&mut client, "Which files changed?".into());
    let sides = |client: &mut StdioDaemon| -> Vec<String> {
        let mut found: Vec<String> = listed(client)
            .into_iter()
            .filter(|session| session.side_of.as_deref() == Some(main.id.as_str()))
            .map(|session| session.id)
            .collect();
        found.sort();
        found
    };
    let mut both = vec![side.id.clone(), second.id.clone()];
    both.sort();
    assert_eq!(sides(&mut client), both);
    for index in 3..=9 {
        ask(&mut client, format!("Side question {index}"));
    }
    let kept = sides(&mut client);
    assert_eq!(kept.len(), 8);
    assert!(!kept.contains(&side.id));
    assert!(kept.contains(&second.id));

    // Closing the main session closes its side questions.
    client.request(Request::AgentCancel {
        id: main.id.clone(),
    });
    assert!(matches!(
        client.request(Request::AgentClose {
            id: main.id.clone()
        }),
        Response::Ok
    ));
    assert!(listed(&mut client).is_empty());
}
