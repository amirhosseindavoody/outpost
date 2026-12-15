#![cfg(unix)]

mod support;

use outpost_protocol::{
    BufferRevision, LspFeature, LspPosition, LspServerAction, LspServerInfo, LspServerState,
    Request, Response, StreamEvent,
};
use serde_json::{Value, json};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, StdioDaemon};

const FAKE: &str = include_str!("support/fake_lsp.py");

fn fake_daemon() -> Daemon {
    let temp = tempfile::tempdir().unwrap();
    let script = temp.path().join("fake-lsp.py");
    fs::write(&script, FAKE).unwrap();
    Daemon::start_with_config(
        temp,
        json!({"lsp":{"servers":[
            {"name":"fake", "command":"python3", "args":[script], "languages":["python"],
             "features":["hover", "diagnostics", "definition", "code_actions"], "timeout_ms":30_000}
        ]}}),
    )
}

fn open_trusted(daemon: &Daemon, root: &Path) -> StdioDaemon {
    let mut client = daemon.stdio();
    client.open(root);
    client.trust();
    client
}

fn open_buffer(client: &mut StdioDaemon, path: &str) -> u64 {
    let Response::Buffer { revision, .. } =
        client.request(Request::BufferOpen { path: path.into() })
    else {
        panic!("expected buffer for {path}");
    };
    revision
}

fn hover(client: &mut StdioDaemon, path: &str, language: &str, revision: u64) -> Response {
    client.request(Request::LspRequest {
        path: path.into(),
        language: language.into(),
        revision,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    })
}

fn status(client: &mut StdioDaemon, name: &str) -> LspServerInfo {
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("expected language server statuses");
    };
    servers
        .into_iter()
        .find(|entry| entry.name == name)
        .unwrap()
}

fn until<T>(description: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {description}"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

fn events(root: &Path, event: &str) -> Vec<Value> {
    fs::read_to_string(root.join("lsp-events"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|entry| entry["event"] == event)
        .collect()
}

fn pid_event(root: &Path, event: &str, pid: u32) -> Option<Value> {
    events(root, event)
        .into_iter()
        .find(|entry| entry["pid"] == pid)
}

fn signal(pid: u32, flag: &str) -> bool {
    Command::new("/bin/kill")
        .args([flag, &pid.to_string()])
        .stderr(Stdio::null())
        .status()
        .unwrap()
        .success()
}

#[test]
fn organize_imports_filters_and_resolves_source_action() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    let path = "imports.py";
    let original = "import sys\nimport os\n\nprint(os, sys)\n";
    let sorted = "import os\nimport sys\n\nprint(os, sys)\n";
    fs::write(root.join(path), original).unwrap();
    let mut client = open_trusted(&daemon, &root);
    let revision = open_buffer(&mut client, path);
    let request = |revision| {
        let start = LspPosition {
            line: 0,
            character: 0,
        };
        Request::LspCodeActions {
            path: path.into(),
            language: "python".into(),
            revision,
            start,
            end: start,
            diagnostics: vec![],
            only: vec!["source.organizeImports".into()],
        }
    };
    let Response::LspResult { servers, .. } = client.request(request(revision)) else {
        panic!("expected code actions");
    };
    let [server] = servers.as_slice() else {
        panic!("expected one server: {servers:?}");
    };
    assert_eq!(server.error, None);
    let actions = server.result.as_ref().unwrap().as_array().unwrap();
    assert_eq!(actions.len(), 1);
    let action = &actions[0];
    assert_eq!(action["kind"], "source.organizeImports");
    assert!(action.get("edit").is_none());

    let Response::LspCodeActionResolved { action, .. } =
        client.request(Request::LspCodeActionResolve {
            server: server.name.clone(),
            action: action.clone(),
        })
    else {
        panic!("expected resolved organize imports action");
    };
    let Response::LspWorkspaceEditPreviewed {
        files, proposal_id, ..
    } = client.request(Request::LspWorkspaceEditPreview {
        title: None,
        edit: action["edit"].clone(),
        known_revisions: vec![BufferRevision {
            path: path.into(),
            revision,
        }],
    })
    else {
        panic!("expected organize imports edit preview");
    };
    let [file] = files.as_slice() else {
        panic!("expected one file: {files:?}");
    };
    assert_eq!(file.path, path);
    assert!(file.open_buffer);
    assert_eq!(file.old_text, original);
    assert_eq!(file.new_text, sorted);
    assert_eq!(
        client.request(Request::LspWorkspaceEditCancel { proposal_id }),
        Response::Ok
    );
    let Response::Buffer { revision, .. } = client.request(Request::BufferEdit {
        path: path.into(),
        revision,
        text: file.new_text.clone(),
    }) else {
        panic!("expected edited buffer");
    };
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), original);
    let Response::LspResult { servers, .. } = client.request(request(revision)) else {
        panic!("expected code actions after editing");
    };
    assert_eq!(servers[0].result, Some(json!([])));
}

#[test]
fn buffers_start_one_server_per_canonical_root_and_last_close_shuts_it_down() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    let other = daemon.temp.path().join("another root");
    fs::create_dir(&other).unwrap();
    for path in [&root, &other] {
        fs::write(path.join("file.py"), "value = 1\n").unwrap();
    }

    let mut first = open_trusted(&daemon, &root);
    let mut shared = daemon.stdio();
    let alias = daemon.temp.path().join("root-alias");
    std::os::unix::fs::symlink(&root, &alias).unwrap();
    let version = outpost_protocol::VERSION;
    assert_eq!(
        shared.request(Request::Hello { version }),
        Response::Hello { version }
    );
    assert_eq!(
        shared.request(Request::Open {
            path: alias.to_str().unwrap().into()
        }),
        Response::Opened {
            root: root.to_str().unwrap().into()
        }
    );
    let mut separate = open_trusted(&daemon, &other);
    open_buffer(&mut first, "file.py");
    open_buffer(&mut shared, "file.py");
    open_buffer(&mut separate, "file.py");

    let first_pid = until("first root to start", || status(&mut first, "fake").pid);
    let second_pid = until("second root to start", || status(&mut separate, "fake").pid);
    assert_eq!(status(&mut shared, "fake").pid, Some(first_pid));
    assert_ne!(first_pid, second_pid);
    for (path, pid) in [(&root, first_pid), (&other, second_pid)] {
        let starts = events(path, "start");
        assert_eq!(starts.len(), 1, "{starts:?}");
        let init = pid_event(path, "initialize", pid).unwrap();
        let uri = init["uri"].as_str().unwrap();
        assert!(
            uri.starts_with("file://")
                && uri.ends_with(
                    &path
                        .file_name()
                        .unwrap()
                        .to_str()
                        .unwrap()
                        .replace(' ', "%20")
                ),
            "{uri}"
        );
        assert_eq!(init["folders"][0]["uri"], uri);
    }

    drop(first);
    assert_eq!(status(&mut shared, "fake").pid, Some(first_pid));
    assert!(events(&root, "shutdown").is_empty());
    drop(shared);
    until("shutdown, exit, and reaping after last close", || {
        (pid_event(&root, "shutdown", first_pid).is_some()
            && pid_event(&root, "exit", first_pid).is_some()
            && !signal(first_pid, "-0"))
        .then_some(())
    });
    assert_eq!(status(&mut separate, "fake").pid, Some(second_pid));
    let mut reopened = open_trusted(&daemon, &root);
    open_buffer(&mut reopened, "file.py");
    let new_pid = until("reopened workspace to start", || {
        status(&mut reopened, "fake").pid
    });
    assert_ne!(new_pid, first_pid);
}

#[test]
fn crash_pushes_activity_and_restarts_without_a_client_request_replaying_documents() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    fs::write(root.join("file.py"), "value = 1\n").unwrap();
    let mut client = open_trusted(&daemon, &root);
    let revision = open_buffer(&mut client, "file.py");
    let text = "value = 'λ'\n";
    let Response::Buffer { revision, .. } = client.request(Request::BufferEdit {
        path: "file.py".into(),
        revision,
        text: text.into(),
    }) else {
        panic!("expected edited buffer");
    };

    let Response::LspResult { servers, .. } = hover(&mut client, "file.py", "python", revision)
    else {
        panic!("expected hover reply");
    };
    assert_eq!(servers[0].result, Some(json!({"contents":text})));
    let pid = status(&mut client, "fake").pid.unwrap();
    until("server-initiated configuration reply", || {
        pid_event(&root, "configuration", pid)
    });
    let mut stream = daemon.stdio();
    stream.subscribe(&root);
    let started = Instant::now();
    assert!(signal(pid, "-KILL"));
    assert!(
        stream
            .event_where(Duration::from_secs(3), |event| {
                matches!(event, StreamEvent::LspActivity { .. }).then_some(())
            })
            .is_some()
    );

    let replayed = until("autonomous restart and document replay", || {
        events(&root, "open")
            .into_iter()
            .find(|entry| entry["pid"] != pid)
    });
    assert!(started.elapsed() >= Duration::from_millis(250));
    assert_eq!(replayed["language"], "python");
    assert_eq!(replayed["text"], text);
    let restarted = status(&mut client, "fake");
    assert_eq!(restarted.state, LspServerState::Running);
    assert_eq!(json!(restarted.pid), replayed["pid"]);
    assert_eq!(restarted.last_error, None);
    assert!(!signal(pid, "-0"));

    let reports = until("pushed diagnostic from restarted server", || {
        let Response::LspWorkspaceDiagnostics { reports } =
            client.request(Request::LspWorkspaceDiagnostics)
        else {
            panic!("expected diagnostics");
        };
        (!reports.is_empty()).then_some(reports)
    });
    assert_eq!(reports[0].revision, Some(revision));
    assert_eq!(reports[0].items[0]["message"], "fake diagnostic λ");
}

#[test]
fn early_crashes_back_off_until_the_restart_budget_is_exhausted() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    fs::write(root.join("file.py"), "").unwrap();
    fs::write(root.join("crash-on-initialize"), "").unwrap();
    let mut client = open_trusted(&daemon, &root);
    let revision = open_buffer(&mut client, "file.py");

    let backing_off = until("restarting status", || {
        let info = status(&mut client, "fake");
        (info.state == LspServerState::Restarting).then_some(info)
    });
    assert_eq!(backing_off.pid, None);
    assert!(backing_off.last_error.is_some());
    assert!(backing_off.progress.unwrap().contains("of 3"));
    let exhausted = until("restart limit", || {
        let info = status(&mut client, "fake");
        (info.state == LspServerState::Error).then_some(info)
    });
    assert!(
        exhausted
            .last_error
            .unwrap()
            .contains("automatic restart limit reached")
    );
    let starts = events(&root, "start");
    assert_eq!(starts.len(), 4, "{starts:?}");
    for (pair, minimum_ms) in starts.windows(2).zip([250, 500, 1000]) {
        let ns = pair[1]["time"].as_u64().unwrap() - pair[0]["time"].as_u64().unwrap();
        assert!(ns >= minimum_ms * 1_000_000, "{pair:?}");
    }
    open_buffer(&mut client, "file.py");
    let Response::LspResult { servers, .. } = hover(&mut client, "file.py", "python", revision)
    else {
        panic!("expected per-server failure");
    };
    assert!(
        servers[0]
            .error
            .as_deref()
            .unwrap()
            .contains("restart limit")
    );
    assert_eq!(events(&root, "start").len(), 4);

    fs::remove_file(root.join("crash-on-initialize")).unwrap();
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "fake".into(),
        action: LspServerAction::Restart,
    }) else {
        panic!("expected manual restart to reset the limit");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
}

#[test]
fn stopping_a_server_cancels_its_queued_restart() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    fs::write(root.join("file.py"), "").unwrap();
    fs::write(root.join("crash-on-initialize"), "").unwrap();
    let mut client = open_trusted(&daemon, &root);
    open_buffer(&mut client, "file.py");
    until("restart to be scheduled", || {
        (status(&mut client, "fake").state == LspServerState::Restarting).then_some(())
    });
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "fake".into(),
        action: LspServerAction::Stop,
    }) else {
        panic!("expected stopped status");
    };
    assert_eq!(servers[0].state, LspServerState::Stopped);
    let starts = events(&root, "start").len();
    open_buffer(&mut client, "file.py");
    thread::sleep(Duration::from_millis(550));
    assert_eq!(status(&mut client, "fake").state, LspServerState::Stopped);
    assert_eq!(events(&root, "start").len(), starts);
}

#[test]
fn daemon_stop_gracefully_shuts_down_responsive_servers_and_kills_stuck_servers() {
    let mut daemon = fake_daemon();
    let root = daemon.workspace();
    let stuck_root = daemon.temp.path().join("stuck");
    fs::create_dir(&stuck_root).unwrap();
    fs::write(stuck_root.join("ignore-shutdown"), "").unwrap();

    let mut responsive = open_trusted(&daemon, &root);
    let mut stuck = open_trusted(&daemon, &stuck_root);
    let start = |client: &mut StdioDaemon| {
        let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
            server: "fake".into(),
            action: LspServerAction::Start,
        }) else {
            panic!("expected server to start");
        };
        servers[0].pid.unwrap()
    };
    let responsive_pid = start(&mut responsive);
    let stuck_pid = start(&mut stuck);
    let mut stopping = daemon.stdio();
    stopping.request(Request::Hello {
        version: outpost_protocol::VERSION,
    });
    assert_eq!(stopping.request(Request::DaemonStop), Response::Ok);
    assert!(until("daemon shutdown", || daemon.process.try_wait().unwrap()).success());
    assert!(!daemon.socket().exists());
    for (path, pid) in [(&root, responsive_pid), (&stuck_root, stuck_pid)] {
        assert!(pid_event(path, "shutdown", pid).is_some());
        assert!(pid_event(path, "exit", pid).is_some());
        assert!(!signal(pid, "-0"), "child {pid} survived daemon stop");
    }
}

#[test]
fn sigterm_cancels_an_inflight_initialize() {
    let mut daemon = fake_daemon();
    let root = daemon.workspace();
    fs::write(root.join("hang-on-initialize"), "").unwrap();
    fs::write(root.join("file.py"), "").unwrap();
    let mut client = open_trusted(&daemon, &root);
    open_buffer(&mut client, "file.py");
    let init = until("hung initialization", || events(&root, "initialize").pop());
    let pid = init["pid"].as_u64().unwrap() as u32;
    fs::write(root.join("another.py"), "").unwrap();
    open_buffer(&mut client, "another.py");
    assert!(signal(daemon.process.id(), "-TERM"));
    assert!(
        until("daemon shutdown with a pending request", || daemon
            .process
            .try_wait()
            .unwrap())
        .success()
    );
    assert!(!signal(pid, "-0"));
}

#[test]
fn diagnostics_drive_quick_fixes_and_definitions_resolve_workspace_locations() {
    let daemon = fake_daemon();
    let root = daemon.workspace();
    let path = "file.py";
    fs::write(root.join(path), "value = 1\n").unwrap();
    fs::write(root.join("helper #.py"), "defined = 1\n").unwrap();
    let mut client = open_trusted(&daemon, &root);
    let revision = open_buffer(&mut client, path);
    let position = |character| LspPosition { line: 0, character };
    let request = |feature, at: Option<u32>| Request::LspRequest {
        path: path.into(),
        language: "python".into(),
        revision,
        feature,
        position: at.map(position),
    };
    let diagnostic = until("a diagnostic for the open buffer", || {
        let Response::LspResult {
            revision: reply_revision,
            servers,
        } = client.request(request(LspFeature::Diagnostics, None))
        else {
            panic!("expected a diagnostic reply");
        };
        assert_eq!(reply_revision, revision);
        servers[0].result.as_ref()?.as_array()?.first().cloned()
    });
    assert_eq!(diagnostic["severity"], 2);
    assert_eq!(diagnostic["range"]["end"]["character"], 1);
    assert_eq!(diagnostic["data"], json!({"fix": true}));
    let Response::LspWorkspaceDiagnostics { reports } =
        client.request(Request::LspWorkspaceDiagnostics)
    else {
        panic!("expected workspace diagnostics");
    };
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].path, path);
    assert_eq!(reports[0].revision, Some(revision));
    assert_eq!(reports[0].items[0], diagnostic);

    for (at, target, field) in [(0, path, "uri"), (1, "helper #.py", "targetUri")] {
        let Response::LspResult { servers, .. } =
            client.request(request(LspFeature::Definition, Some(at)))
        else {
            panic!("expected a definition reply");
        };
        let result = servers[0].result.as_ref().unwrap();
        let location = result.get(0).unwrap_or(result);
        let uri = location[field].as_str().unwrap().to_owned();
        assert_eq!(
            client.request(Request::LspResolve { uri }),
            Response::LspResolved {
                path: target.into(),
            }
        );
    }

    let Response::LspResult { servers, .. } = client.request(Request::LspCodeActions {
        path: path.into(),
        language: "python".into(),
        revision,
        start: position(0),
        end: position(1),
        diagnostics: vec![diagnostic],
        only: vec![],
    }) else {
        panic!("expected a code action reply");
    };
    let action = &servers[0].result.as_ref().unwrap()[0];
    assert_eq!(action["kind"], "quickfix");
    let known_revisions = vec![BufferRevision {
        path: path.into(),
        revision,
    }];
    let Response::LspWorkspaceEditPreviewed {
        proposal_id, files, ..
    } = client.request(Request::LspWorkspaceEditPreview {
        title: Some("Fix F001".into()),
        edit: action["edit"].clone(),
        known_revisions: known_revisions.clone(),
    })
    else {
        panic!("expected a preview for the fix");
    };
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, path);
    let Response::LspWorkspaceEditApplied { buffers, .. } =
        client.request(Request::LspWorkspaceEditApply {
            proposal_id,
            known_revisions,
        })
    else {
        panic!("expected the fix to apply to the buffer");
    };
    assert_eq!(buffers.len(), 1);
    assert_eq!(buffers[0].text, "Value = 1\n");
    assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "value = 1\n");
}

#[test]
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn managed_servers_route_hover_and_formatting_from_the_cache() {
    let temp = tempfile::tempdir().unwrap();
    let cache = temp.path().join("cache/outpost/lsp");
    let clangd = if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "clangd/23.1.0/LLVM-23.1.0-Linux-ARM64/bin/clangd"
    } else {
        "clangd/23.1.0/clangd_23.1.0/bin/clangd"
    };
    let triple = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "x86_64-unknown-linux-musl",
        ("linux", "aarch64") => "aarch64-unknown-linux-musl",
        ("macos", "x86_64") => "x86_64-apple-darwin",
        ("macos", "aarch64") => "aarch64-apple-darwin",
        _ => return,
    };
    for executable in [
        clangd.to_owned(),
        "rust-analyzer/2026-12-14/rust-analyzer".into(),
        "rust-analyzer/2026-12-14-gnu/rust-analyzer".into(),
        "json/0.1.0/light-json-lsp".into(),
        format!("ruff/0.17.7/ruff-{triple}/ruff"),
        format!("ty/1.4.0/ty-{triple}/ty"),
        format!("tombi/1.12.0/tombi-cli-1.12.0-{triple}/tombi"),
    ] {
        let path = cache.join(executable);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, FAKE).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let daemon = Daemon::start_with_config(temp, json!({}));
    let root = daemon.workspace();
    let mut client = open_trusted(&daemon, &root);
    for (path, language, navigation_server, formatter) in [
        ("file.c", "c", "clangd", "clangd"),
        ("file.C", "cpp", "clangd", "clangd"),
        ("file.rs", "rust", "rust-analyzer", "rust-analyzer"),
        ("file.json", "json", "json", "json"),
        ("file.jsonc", "jsonc", "json", "json"),
        ("file.py", "python", "ty", "ruff"),
        ("file.toml", "toml", "tombi", "tombi"),
    ] {
        fs::write(root.join(path), path).unwrap();
        let revision = open_buffer(&mut client, path);
        until("matching managed server starts on buffer open", || {
            status(&mut client, navigation_server).pid
        });
        let Response::LspResult { servers, .. } = hover(&mut client, path, language, revision)
        else {
            panic!("expected hover reply for {path}");
        };
        assert_eq!(servers.len(), 1, "{servers:?}");
        assert_eq!(servers[0].name, navigation_server);
        assert_eq!(servers[0].result, Some(json!({"contents":path})));
        let Response::LspResult { servers, .. } = client.request(Request::LspRequest {
            path: path.into(),
            language: language.into(),
            revision,
            feature: LspFeature::Formatting,
            position: None,
        }) else {
            panic!("expected formatting reply for {path}");
        };
        assert_eq!(servers.len(), 1, "{servers:?}");
        assert_eq!(servers[0].name, formatter);
        let edits = servers[0].result.as_ref().unwrap().as_array().unwrap();
        assert_eq!(edits[0]["range"]["start"]["character"], 0);
        assert_eq!(
            edits[0]["newText"],
            if formatter == "json" {
                "light-json-lsp"
            } else {
                formatter
            }
        );
    }
    assert_eq!(events(&root, "start").len(), 6);
}
