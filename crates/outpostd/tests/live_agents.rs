//! Opt-in tests that make real API calls with the installed agent CLIs.

#![cfg(unix)]

mod support;

use outpost_protocol::{AgentEventBody, AgentStatus, AgentToolStatus, Request, Response};
use serde_json::json;
use std::path::PathBuf;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, StdioDaemon};

const CURSOR_COMMAND: &str = "python3 -c \"print(12345)\"";

fn live_workspace() -> tempfile::TempDir {
    let repo = match std::env::var_os("OUTPOST_LIVE_AGENTS_DIR") {
        Some(dir) => tempfile::tempdir_in(dir),
        None => tempfile::tempdir(),
    }
    .unwrap();
    assert!(
        Command::new("git")
            .args(["init", "--quiet"])
            .current_dir(repo.path())
            .status()
            .unwrap()
            .success()
    );
    repo
}

fn wait_for_turn(client: &mut StdioDaemon, id: &str, after: u64, cursor_tool: bool) -> u64 {
    let deadline = Instant::now() + Duration::from_secs(120);
    let mut approved = false;
    loop {
        let response = client.request(Request::AgentAttach {
            id: id.into(),
            after,
        });
        let Response::AgentAttached { session, events } = response else {
            panic!("could not attach: {response:?}");
        };
        match session.status {
            AgentStatus::WaitingApproval if cursor_tool && !approved => {
                let request_id = session.permission_request.unwrap();
                let (tool_id, option_id) = events
                    .iter()
                    .find_map(|event| match &event.body {
                        AgentEventBody::PermissionRequest {
                            request_id: id,
                            tool_call_id,
                            options,
                            ..
                        } if id == &request_id => Some((
                            tool_call_id.as_ref()?,
                            options
                                .iter()
                                .find(|option| option.kind == "allow_once")?
                                .id
                                .clone(),
                        )),
                        _ => None,
                    })
                    .expect("expected Cursor's allow-once prompt");
                assert!(
                    events.iter().any(|event| matches!(
                        &event.body,
                        AgentEventBody::ToolCall { id, command: Some(command), .. }
                            if id == tool_id && command == CURSOR_COMMAND
                    )),
                    "Cursor requested a different command"
                );
                assert!(matches!(
                    client.request(Request::AgentPermission {
                        id: id.into(),
                        request_id,
                        option_id: Some(option_id)
                    }),
                    Response::AgentUpdated { .. }
                ));
                approved = true;
            }
            AgentStatus::Idle => {
                let answer: String = events
                    .iter()
                    .filter_map(|event| match &event.body {
                        AgentEventBody::AssistantText { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect();
                if cursor_tool {
                    assert!(answer.contains("12345"), "unexpected answer: {answer}");
                    assert!(events.iter().any(|event| matches!(
                        &event.body,
                        AgentEventBody::ToolCall { status: AgentToolStatus::Completed, output: Some(output), .. }
                            if output.contains("12345") && output.contains("Exit code: 0")
                    )), "missing command output and exit code");
                } else {
                    assert!(
                        answer.contains(if after == 0 { "LIVE_OK" } else { "CEDAR" }),
                        "unexpected answer: {answer}"
                    );
                    let user_messages = events
                        .iter()
                        .filter(|event| matches!(event.body, AgentEventBody::UserMessage { .. }))
                        .count();
                    assert_eq!(
                        user_messages, 1,
                        "the transcript must show each prompt once"
                    );
                }
                return session.seq;
            }
            AgentStatus::Error
            | AgentStatus::Canceled
            | AgentStatus::Done
            | AgentStatus::WaitingApproval => {
                panic!(
                    "live agent stopped with status {:?}: {:?}",
                    session.status, session.error
                );
            }
            _ => {}
        }
        assert!(
            Instant::now() < deadline,
            "timed out with status {:?} after seq {after}, received {} events",
            session.status,
            events.len()
        );
        thread::sleep(Duration::from_millis(200));
    }
}

fn run_live(command: &str, args: &[&str], backend: &str, model: Option<&str>, cursor_tool: bool) {
    let daemon = Daemon::start_live(json!({
        "agents": [{"name": "Live", "command": command, "args": args, "backend": backend}]
    }));
    run_live_session(daemon, "Live", model, cursor_tool);
}

fn run_live_session(mut daemon: Daemon, agent: &str, model: Option<&str>, cursor_tool: bool) {
    let repo = live_workspace();
    let root: PathBuf = repo.path().canonicalize().unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    client.trust();
    let prompt = if cursor_tool {
        format!(
            "Remember the word CEDAR for a follow-up. Run exactly this shell command once: {CURSOR_COMMAND}. Then reply only with the output."
        )
    } else {
        "Remember the word CEDAR for a follow-up. Reply only with LIVE_OK.".into()
    };
    let response = client.request(Request::AgentStart {
        agent: agent.into(),
        model: model.map(str::to_owned),
        cwd: None,
        prompt,
        backend: None,
    });
    let Response::AgentStarted { session } = response else {
        panic!("could not start live agent: {response:?}");
    };
    if let Some(model) = model {
        assert_eq!(session.model.as_deref(), Some(model));
    }
    let first_turn = wait_for_turn(&mut client, &session.id, 0, cursor_tool);
    drop(client);

    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&root);
    let restored = client.request(Request::AgentAttach {
        id: session.id.clone(),
        after: first_turn,
    });
    assert!(
        matches!(restored, Response::AgentAttached { session, .. } if session.status == AgentStatus::Done && session.error.is_none())
    );
    let follow_up = client.request(Request::AgentPrompt {
        id: session.id.clone(),
        text: "Reply only with the word I asked you to remember.".into(),
    });
    assert!(
        matches!(follow_up, Response::AgentUpdated { .. }),
        "{follow_up:?}"
    );
    wait_for_turn(&mut client, &session.id, first_turn, false);
    assert_eq!(
        client.request(Request::AgentClose { id: session.id }),
        Response::Ok
    );
}

#[test]
#[ignore = "uses a signed-in Cursor CLI and sends real prompts"]
fn cursor_acp() {
    run_live("agent", &[], "acp", None, true);
}

#[test]
#[ignore = "uses a signed-in Codex CLI and sends real prompts"]
fn codex_jsonl() {
    run_live("codex", &[], "codex", Some("gpt-6.1-terra"), false);
}

#[test]
#[ignore = "uses a signed-in Gemini CLI and sends real prompts"]
fn gemini_acp() {
    run_live("gemini", &[], "acp", None, false);
}

#[test]
#[ignore = "uses a signed-in Copilot CLI and sends real prompts"]
fn copilot_acp() {
    run_live_session(Daemon::start_live(json!({})), "GitHub Copilot", None, false);
}

#[test]
#[ignore = "uses a signed-in Claude CLI and sends real prompts"]
fn claude_jsonl() {
    if std::env::var_os("OUTPOST_LIVE_CLAUDE_NPX").is_some() {
        run_live(
            "npx",
            &["-y", "@anthropic-ai/claude-code"],
            "claude",
            None,
            false,
        );
    } else {
        run_live("claude", &[], "claude", None, false);
    }
}
