//! The language server a project's settings pick, from the first question to
//! the running program.

#![cfg(unix)]

mod support;

use outpost_protocol::{
    LspFeature, LspPosition, LspSelection, LspSelectionState, Request, Response,
};
use serde_json::json;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::thread;
use std::time::Duration;
use support::{Daemon, StdioDaemon};

/// Answers a hover with its own process id.
const SERVER: &str = r#"#!/usr/bin/env python3
import json, os, sys
def send(message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(b'Content-Length: %d\r\n\r\n' % len(data) + data)
    sys.stdout.buffer.flush()
while True:
    size = 0
    while (line := sys.stdin.buffer.readline().strip()):
        if line.lower().startswith(b'content-length:'):
            size = int(line.split(b':')[1])
    if not size:
        break
    message = json.loads(sys.stdin.buffer.read(size))
    if 'id' in message and 'method' in message:
        started = {'capabilities': {'textDocumentSync': 1, 'hoverProvider': True}}
        result = started if message['method'] == 'initialize' else {'contents': str(os.getpid())}
        send({'jsonrpc': '2.0', 'id': message['id'], 'result': result})
"#;

fn program(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, SERVER).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn selection(client: &mut StdioDaemon, answer: Option<bool>) -> LspSelection {
    match client.request(Request::LspSelect { answer }) {
        Response::LspSelection { selection } => selection,
        other => panic!("expected a selection, got {other:?}"),
    }
}

/// The servers that answer a hover, each with the process id it says.
fn hover(client: &mut StdioDaemon) -> Vec<(String, String)> {
    let Response::Buffer { revision, .. } = client.request(Request::BufferOpen {
        path: "main.py".into(),
    }) else {
        panic!("expected a buffer");
    };
    let reply = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision,
        feature: LspFeature::Hover,
        position: Some(LspPosition { line: 0, character: 0 }),
    });
    let Response::LspResult { servers, .. } = reply else {
        panic!("expected a hover, got {reply:?}");
    };
    servers
        .into_iter()
        .map(|server| {
            let result = server.result.unwrap_or_default();
            (server.name, result["contents"].as_str().unwrap_or("").to_owned())
        })
        .collect()
}

#[test]
fn a_projects_server_runs_once_it_is_allowed_and_keeps_running() {
    let temp = tempfile::tempdir().unwrap();
    let usual = temp.path().join("usual-server");
    program(&usual);
    let daemon = Daemon::start_with_config(
        temp,
        json!({"lsp": {"servers": [
            {"name": "usual", "command": usual, "languages": ["python"], "features": ["hover"], "timeout_ms": 30_000}
        ]}}),
    );
    let root = daemon.workspace().canonicalize().unwrap();
    fs::write(root.join("main.py"), "x = 1\n").unwrap();
    program(&root.join(".venv/bin/pylsp"));
    let settings = root.join(".outpost/settings.json");
    fs::create_dir_all(settings.parent().unwrap()).unwrap();
    let pick = |name: &str| {
        let text = json!({"lsp": {"select": {"python": name}}}).to_string();
        fs::write(&settings, text).unwrap();
    };
    pick("environment");
    let names = |servers: Vec<(String, String)>| -> Vec<String> {
        servers.into_iter().map(|(name, _)| name).collect()
    };

    let mut client = daemon.stdio();
    client.open(&root);
    // Nothing is asked about a workspace that may run no tools at all.
    assert_eq!(selection(&mut client, None).state, LspSelectionState::None);
    client.trust();
    let asked = selection(&mut client, None);
    assert_eq!(asked.state, LspSelectionState::Asking);
    assert_eq!(asked.choices[0].language, "python");
    assert_eq!(asked.problems, Vec::<String>::new());
    assert_eq!(names(hover(&mut client)), ["usual"]);

    assert_eq!(selection(&mut client, Some(true)).state, LspSelectionState::Allowed);
    let first = hover(&mut client);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].0, "pylsp");
    // The supervisor knows the choice too, so the server is not started anew.
    thread::sleep(Duration::from_millis(1500));
    assert_eq!(hover(&mut client), first);

    // Another choice is another question, and a refusal keeps the usual ones.
    pick("pylsp");
    assert_eq!(selection(&mut client, None).state, LspSelectionState::Asking);
    assert_eq!(selection(&mut client, Some(false)).state, LspSelectionState::Refused);
    assert_eq!(names(hover(&mut client)), ["usual"]);
}

#[test]
fn language_servers_turned_off_do_not_run_until_they_are_on_again() {
    let temp = tempfile::tempdir().unwrap();
    let usual = temp.path().join("usual-server");
    program(&usual);
    let config = |on: bool| {
        json!({"modules": {"lsp": on}, "lsp": {"servers": [
            {"name": "usual", "command": usual, "languages": ["python"], "features": ["hover"], "timeout_ms": 30_000}
        ]}})
    };
    let daemon = Daemon::start_with_config(temp, config(false));
    let root = daemon.workspace().canonicalize().unwrap();
    fs::write(root.join("main.py"), "x = 1\n").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    client.trust();
    assert_eq!(hover(&mut client), []);
    for (on, servers) in [(true, 1), (false, 0)] {
        let json = config(on).to_string();
        let reply = client.request(Request::DaemonConfigUpdate { json });
        assert!(matches!(reply, Response::DaemonConfig { .. }), "{reply:?}");
        assert_eq!(hover(&mut client).len(), servers);
    }
}
