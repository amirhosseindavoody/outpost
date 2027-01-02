#![cfg(unix)]

use outpost_protocol::{
    BufferRefreshAction, BufferRevision, ClientCommand, EntryKind, Folder, GitDiffRef,
    GitHunkAction, LargeOp, LspFeature, LspPosition, LspServerAction, LspServerState, PtyStatus,
    Request, Response, TerminalSize, TrustChoice, VERSION, WorkspaceEditKind, read_frame,
    write_frame,
};
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

mod support;

use support::{Daemon, StdioDaemon};

#[test]
fn configured_agent_sessions_survive_disconnect_and_replay_in_the_same_workspace() {
    let project = support::folder();
    let daemon = Daemon::start_with_config(
        project,
        serde_json::json!({
            "agents": [{
                "name": "Test Agent", "command": "/bin/sh",
                "args": ["-c", "printf 'agent:%s:%s\\n' \"$PWD\" \"$1\"; read line; printf 'reply:%s\\n' \"$line\"", "agent", "argument with spaces"]
            }]
        }),
    );
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let size = || TerminalSize { rows: 24, cols: 80 };
    assert!(matches!(
        client.request(Request::PtySpawn {
            agent: Some("missing".into()),
            size: size()
        }),
        Response::Error { .. }
    ));
    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: Some("Test Agent".into()),
        size: size(),
    }) else {
        panic!("expected agent PTY");
    };
    let id = session.id.clone();
    let exchange = |client: &mut StdioDaemon, offset, data: &[u8]| {
        client.request(Request::PtyExchange {
            id: id.clone(),
            offset,
            data: data.to_vec(),
            size: None,
        })
    };
    let mut initial = Vec::new();
    let mut cursor = 0;
    let deadline = Instant::now() + Duration::from_secs(3);
    while !initial.ends_with(b"\n") {
        assert!(
            Instant::now() < deadline,
            "agent did not print its startup output"
        );
        let Response::PtyUpdate {
            data,
            offset,
            dropped: 0,
            eof: false,
            ..
        } = exchange(&mut client, cursor, b"")
        else {
            panic!("expected live output");
        };
        initial.extend(data);
        cursor = offset;
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        String::from_utf8(initial.clone()).unwrap(),
        format!("agent:{}:argument with spaces\r\n", workspace.display())
    );
    drop(client);

    let other_root = daemon.temp.path().join("other");
    fs::create_dir(&other_root).unwrap();
    let mut other = daemon.stdio();
    other.open(&other_root);
    assert_eq!(
        other.request(Request::PtyList),
        Response::PtyList { sessions: vec![] }
    );
    assert!(matches!(
        exchange(&mut other, 0, b""),
        Response::Error { .. }
    ));

    let mut resumed = daemon.stdio();
    resumed.open(&workspace);
    assert_eq!(
        resumed.request(Request::PtyList),
        Response::PtyList {
            sessions: vec![session]
        }
    );
    let Response::PtyUpdate { data, offset, .. } = exchange(&mut resumed, 0, b"") else {
        panic!("expected replay");
    };
    assert_eq!(data, initial);
    assert_eq!(offset, cursor);
    let mut output = Vec::new();
    let mut input = b"hello again\n".as_slice();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        assert!(Instant::now() < deadline, "agent did not exit");
        let Response::PtyUpdate {
            data, offset, eof, ..
        } = exchange(&mut resumed, cursor, input)
        else {
            panic!("expected agent output");
        };
        input = b"";
        cursor = offset;
        output.extend(data);
        if eof {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(
        String::from_utf8(output)
            .unwrap()
            .contains("reply:hello again")
    );
    assert_eq!(resumed.request(Request::PtyClose { id }), Response::Ok);
    assert_eq!(
        resumed.request(Request::PtyList),
        Response::PtyList { sessions: vec![] }
    );
}

#[test]
fn agent_exit_status_stays_visible_until_the_session_closes() {
    let project = support::folder();
    let daemon = Daemon::start_with_config(
        project,
        serde_json::json!({
            "agents": [{
                "name": "Quick",
                "command": "/bin/sh",
                "args": ["-c", "printf 'done\\n'; exit 7"]
            }]
        }),
    );
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);
    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: Some("Quick".into()),
        size: TerminalSize { rows: 24, cols: 80 },
    }) else {
        panic!("expected agent PTY");
    };
    assert_eq!(session.status, PtyStatus::Running);
    assert_eq!(session.exit_code, None);
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut listed = None;
    while Instant::now() < deadline {
        let Response::PtyList { sessions } = client.request(Request::PtyList) else {
            panic!("expected PTY list");
        };
        let current = sessions.into_iter().find(|item| item.id == session.id);
        if current
            .as_ref()
            .is_some_and(|item| item.status == PtyStatus::Exited)
        {
            listed = current;
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let listed = listed.expect("agent did not report an exit");
    assert_eq!(listed.exit_code, Some(7));
    assert_eq!(listed.agent.as_deref(), Some("Quick"));
    let mut output = Vec::new();
    let mut cursor = 0u64;
    let mut saw_eof = false;
    let output_deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < output_deadline {
        let Response::PtyUpdate {
            data, offset, eof, ..
        } = client.request(Request::PtyExchange {
            id: session.id.clone(),
            offset: cursor,
            data: vec![],
            size: None,
        })
        else {
            panic!("expected retained output");
        };
        output.extend(data);
        cursor = offset;
        if eof {
            saw_eof = true;
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert!(saw_eof, "exited agent output did not reach eof");
    assert!(String::from_utf8_lossy(&output).contains("done"));
    assert_eq!(
        client.request(Request::PtyClose { id: session.id }),
        Response::Ok
    );
}

#[test]
fn terminals_reach_the_window_with_the_outpost_command() {
    let project = support::folder();
    let daemon = Daemon::start_with_config(
        project,
        serde_json::json!({
            "agents": [{
                "name": "Path",
                "command": "/bin/sh",
                "args": ["-c", "command -v outpost; echo \"block=$OUTPOST_BLOCK\""]
            }]
        }),
    );
    let root = daemon.workspace();
    fs::write(root.join("notes.txt"), "notes\n").unwrap();
    let mut window = daemon.stdio();
    window.open(&root);

    // A terminal the daemon starts finds `outpost` on PATH.
    let Response::PtySpawned { session } = window.request(Request::PtySpawn {
        agent: Some("Path".into()),
        size: TerminalSize {
            rows: 24,
            cols: 120,
        },
    }) else {
        panic!("expected agent PTY");
    };
    let shim = daemon.temp.path().join("run/cli/outpost");
    let mut output = Vec::new();
    let mut cursor = 0u64;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        let Response::PtyUpdate {
            data, offset, eof, ..
        } = window.request(Request::PtyExchange {
            id: session.id.clone(),
            offset: cursor,
            data: vec![],
            size: None,
        })
        else {
            panic!("expected PTY output");
        };
        output.extend(data);
        cursor = offset;
        if eof {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert!(
        String::from_utf8_lossy(&output).contains(shim.to_str().unwrap()),
        "{}",
        String::from_utf8_lossy(&output)
    );
    // It knows the block it runs in, for an agent's session hook.
    assert!(
        String::from_utf8_lossy(&output).contains(&format!("block=terminal:{}", session.id)),
        "{}",
        String::from_utf8_lossy(&output)
    );
    let start = Command::new(&shim)
        .arg("__session-start")
        .env("OUTPOST_BLOCK", format!("terminal:{}", session.id))
        .env("OUTPOST_ROOT", &root)
        .output()
        .unwrap();
    assert!(
        String::from_utf8_lossy(&start.stdout).contains("You're running in an outpost workspace")
    );
    let quiet = Command::new(&shim)
        .arg("__session-start")
        .env_remove("OUTPOST_BLOCK")
        .output()
        .unwrap();
    assert!(quiet.status.success() && quiet.stdout.is_empty());
    let guide = Command::new(&shim).arg("__skill").output().unwrap();
    assert!(String::from_utf8_lossy(&guide.stdout).contains("outpost block list"));

    // `outpost open` there opens the file in the window of this workspace.
    let opened = Command::new(&shim)
        .args(["open", "notes.txt:3:2"])
        .current_dir(&root)
        .env("OUTPOST_RUNTIME_DIR", daemon.temp.path().join("run"))
        .output()
        .unwrap();
    assert!(
        opened.status.success(),
        "{}",
        String::from_utf8_lossy(&opened.stderr)
    );
    let shown = Command::new(&shim)
        .args(["show", "--title", "Log"])
        .env("OUTPOST_RUNTIME_DIR", daemon.temp.path().join("run"))
        .stdin(std::process::Stdio::piped())
        .spawn()
        .and_then(|mut child| {
            use std::io::Write;
            child.stdin.take().unwrap().write_all(b"line one\n")?;
            child.wait_with_output()
        })
        .unwrap();
    assert!(shown.status.success());
    let Response::ClientCommands { commands } =
        window.request(Request::ClientCommandPoll { after: 0 })
    else {
        panic!("expected client commands");
    };
    let commands = commands
        .into_iter()
        .map(|queued| queued.command)
        .collect::<Vec<_>>();
    assert!(
        commands.contains(&ClientCommand::Open {
            path: fs::canonicalize(root.join("notes.txt"))
                .unwrap()
                .to_str()
                .unwrap()
                .into(),
            line: Some(3),
            column: Some(2),
            wait: false,
        })
    );
    assert!(commands.contains(&ClientCommand::ShowBuffer {
        title: "Log".into(),
        text: "line one\n".into(),
    }));

    // A mistake prints the usage.
    let wrong = Command::new(&shim)
        .args(["open"])
        .env("OUTPOST_RUNTIME_DIR", daemon.temp.path().join("run"))
        .output()
        .unwrap();
    assert!(!wrong.status.success());
    assert!(String::from_utf8_lossy(&wrong.stderr).contains("outpost open"));
}

#[test]
fn folders_are_browsed_before_a_workspace_is_open() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    fs::create_dir_all(workspace.join("boats/.git")).unwrap();
    fs::write(workspace.join("secret.txt"), "").unwrap();
    let mut client = daemon.stdio();
    client.request(Request::Hello { version: VERSION });
    let found = match client.request(Request::Browse { path: workspace.to_str().unwrap().into(), files: false }) {
        Response::Folders(found) => found,
        other => panic!("expected folders, not {other:?}"),
    };
    assert_eq!(found.folders, [Folder { name: "boats".into(), repository: true }]);
    let missing = client.request(Request::Browse { path: workspace.join("none").to_str().unwrap().into(), files: false });
    assert!(matches!(missing, Response::Error { .. }));
    // It opened nothing.
    assert!(matches!(client.request(Request::List { path: ".".into() }), Response::Error { .. }));
}

#[test]
fn stdio_lists_and_reads_workspace_files() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    fs::create_dir(workspace.join("nested")).unwrap();
    fs::write(workspace.join("hello.txt"), "Hello, 世界\n").unwrap();
    fs::write(workspace.join("binary"), [0, 255]).unwrap();
    let outside = daemon.temp.path().join("outside");
    fs::write(&outside, "outside the project").unwrap();
    symlink(outside, workspace.join("link")).unwrap();

    let mut client = daemon.stdio();
    client.open(&workspace);
    let Response::Listed { entries } = client.request(Request::List { path: ".".into() }) else {
        panic!("expected a directory listing");
    };
    assert_eq!(
        entries
            .iter()
            .map(|entry| (&*entry.name, &entry.kind))
            .collect::<Vec<_>>(),
        [
            ("nested", &EntryKind::Directory),
            ("binary", &EntryKind::File),
            ("hello.txt", &EntryKind::File),
            ("link", &EntryKind::Other),
        ]
    );
    assert_eq!(
        client.request(Request::Read {
            path: "hello.txt".into()
        }),
        Response::File {
            text: "Hello, 世界\n".into()
        }
    );
    for path in ["link", "../outside", "/etc/passwd", "binary", "nested"] {
        assert!(
            matches!(
                client.request(Request::Read { path: path.into() }),
                Response::Error { .. }
            ),
            "unexpectedly read {path}"
        );
    }
}

#[test]
fn stdio_runs_the_configured_shell_and_relays_pty_io_and_resize() {
    let script = tempfile::NamedTempFile::new().unwrap().into_temp_path();
    let script: &Path = script.as_ref();
    fs::write(
        script,
        "#!/bin/sh\nprintf 'ARG=%s\\n' \"$1\"\nexec /bin/sh\n",
    )
    .unwrap();
    fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
    let daemon = Daemon::start(Some(script));
    let root = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&root);
    let Response::TerminalSpawned { id, shell } =
        client.request(Request::TerminalSpawn { rows: 24, cols: 80 })
    else {
        panic!("expected a terminal");
    };
    assert_eq!(shell, script.to_str().unwrap());
    assert_eq!(
        client.request(Request::TerminalResize {
            id,
            rows: 31,
            cols: 97
        }),
        Response::Ok
    );
    let command = b"printf 'OUTPOST_%s\\n' PTY_OK; stty size; pwd; exit\n";
    assert_eq!(
        client.request(Request::TerminalWrite {
            id,
            data: command.to_vec()
        }),
        Response::Ok
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut received = Vec::new();
    loop {
        let Response::TerminalOutput { data, dropped, eof } =
            client.request(Request::TerminalRead { id })
        else {
            panic!("expected terminal output");
        };
        assert_eq!(dropped, 0);
        received.extend(data);
        if eof {
            break;
        }
        assert!(Instant::now() < deadline, "terminal did not exit");
        thread::sleep(Duration::from_millis(10));
    }
    let output = String::from_utf8(received).unwrap();
    assert!(output.contains("ARG=configured"), "{output:?}");
    assert!(output.contains("OUTPOST_PTY_OK"), "{output:?}");
    assert!(output.contains("31 97"), "{output:?}");
    assert!(output.contains(root.to_str().unwrap()), "{output:?}");
    assert_eq!(client.request(Request::TerminalClose { id }), Response::Ok);
}

#[cfg(target_os = "linux")]
#[test]
fn terminal_tracks_cwd_and_resolves_workspace_file_links() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::create_dir(root.join("nested")).unwrap();
    fs::write(root.join("nested/file.rs"), "fn main() {}\n").unwrap();
    fs::write(root.join("top.txt"), "top\n").unwrap();
    fs::write(daemon.temp.path().join("outside"), "outside\n").unwrap();
    symlink(daemon.temp.path().join("outside"), root.join("nested/link")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    let Response::TerminalSpawned { id, .. } =
        client.request(Request::TerminalSpawn { rows: 24, cols: 80 })
    else {
        panic!("expected a terminal");
    };
    assert!(matches!(
        client.request(Request::TerminalExchange {
            id,
            data: b"cd nested; stty size; printf OUTPOST_EXCHANGE\\n\n".to_vec(),
            size: Some(TerminalSize { rows: 31, cols: 97 }),
        }),
        Response::TerminalUpdate { .. }
    ));
    let nested = root.join("nested").to_str().unwrap().to_owned();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut output = Vec::new();
    loop {
        let Response::TerminalUpdate {
            data,
            cwd,
            dropped,
            eof,
        } = client.request(Request::TerminalExchange {
            id,
            data: Vec::new(),
            size: None,
        })
        else {
            panic!("expected a terminal update");
        };
        assert_eq!(dropped, 0);
        assert!(!eof);
        output.extend(data);
        if cwd == nested && String::from_utf8_lossy(&output).contains("31 97") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "terminal exchange did not complete"
        );
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        client.request(Request::TerminalCwd { id }),
        Response::TerminalCwd { path: nested }
    );
    for (path, expected) in [
        ("file.rs".to_owned(), "nested/file.rs"),
        ("../top.txt".to_owned(), "top.txt"),
        (root.join("top.txt").to_str().unwrap().to_owned(), "top.txt"),
    ] {
        assert_eq!(
            client.request(Request::TerminalResolve { id, path }),
            Response::TerminalResolved {
                path: expected.into()
            }
        );
    }
    for path in ["link", "../../outside", "/etc/passwd", "missing", "."] {
        assert!(
            matches!(
                client.request(Request::TerminalResolve {
                    id,
                    path: path.into()
                }),
                Response::Error { .. }
            ),
            "resolved invalid path {path}"
        );
    }
    assert_eq!(client.request(Request::TerminalClose { id }), Response::Ok);
}

#[test]
fn singleton_keeps_existing_connections_and_rejects_mismatched_versions() {
    let daemon = Daemon::start(None);
    let mut original = UnixStream::connect(daemon.socket()).unwrap();
    original
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    write_frame(&mut original, &Request::Hello { version: VERSION }).unwrap();
    assert_eq!(
        read_frame(&mut original).unwrap(),
        Some(Response::Hello { version: VERSION })
    );
    assert!(
        Daemon::command(daemon.temp.path())
            .arg("--socket")
            .status()
            .unwrap()
            .success()
    );

    let mut wrong_version = daemon.stdio();
    assert_eq!(
        wrong_version.request(Request::Hello {
            version: VERSION + 1
        }),
        Response::Hello { version: VERSION }
    );
    assert!(matches!(
        wrong_version.replies.recv_timeout(Duration::from_secs(5)),
        Err(mpsc::RecvTimeoutError::Disconnected)
    ));

    write_frame(
        &mut original,
        &Request::Open {
            path: daemon.workspace().to_str().unwrap().into(),
        },
    )
    .unwrap();
    assert!(matches!(
        read_frame(&mut original).unwrap(),
        Some(Response::Opened { .. })
    ));
}

#[test]
fn shared_revisioned_buffers_detect_external_changes_and_save_drafts() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let file = root.join("file.txt");
    fs::write(&file, "original").unwrap();
    let mut first = daemon.stdio();
    let mut second = daemon.stdio();
    first.open(&root);
    second.open(&root);
    let open = || Request::BufferOpen {
        path: "file.txt".into(),
    };
    assert!(matches!(
        first.request(open()),
        Response::Buffer {
            revision: 0,
            dirty: false,
            conflict: false,
            ..
        }
    ));
    assert!(matches!(
        first.request(Request::BufferEdit {
            path: "file.txt".into(),
            revision: 0,
            text: "draft".into()
        }),
        Response::Buffer {
            revision: 1,
            dirty: true,
            ..
        }
    ));
    assert!(
        matches!(second.request(open()), Response::Buffer { revision: 1, ref text, dirty: true, .. } if text == "draft")
    );
    assert!(matches!(
        second.request(Request::BufferEdit {
            path: "file.txt".into(),
            revision: 0,
            text: "stale".into()
        }),
        Response::Error { .. }
    ));
    fs::write(&file, "external").unwrap();
    assert!(
        matches!(second.request(open()), Response::Buffer { revision: 1, conflict: true, ref text, .. } if text == "draft")
    );
    assert!(matches!(
        first.request(Request::BufferSave {
            path: "file.txt".into(),
            revision: 1
        }),
        Response::Error { .. }
    ));
    assert_eq!(fs::read_to_string(&file).unwrap(), "external");
    assert!(matches!(
        second.request(Request::BufferRefresh {
            path: "file.txt".into(),
            action: BufferRefreshAction::Keep,
            revision: Some(1)
        }),
        Response::Buffer {
            revision: 1,
            conflict: false,
            dirty: true,
            ..
        }
    ));
    assert!(matches!(
        first.request(Request::BufferSave {
            path: "file.txt".into(),
            revision: 1
        }),
        Response::Buffer {
            revision: 1,
            dirty: false,
            ..
        }
    ));
    assert_eq!(fs::read_to_string(&file).unwrap(), "draft");
    fs::write(&file, "updated").unwrap();
    assert!(
        matches!(second.request(open()), Response::Buffer { revision: 2, dirty: false, ref text, .. } if text == "updated")
    );
    assert!(matches!(
        first.request(Request::BufferEdit {
            path: "file.txt".into(),
            revision: 2,
            text: "draft again".into()
        }),
        Response::Buffer {
            revision: 3,
            dirty: true,
            ..
        }
    ));
    assert!(
        matches!(second.request(Request::BufferRefresh { path: "file.txt".into(), action: BufferRefreshAction::Reload, revision: Some(3) }), Response::Buffer { revision: 4, dirty: false, ref text, .. } if text == "updated")
    );
}

#[test]
fn buffers_create_files_and_reject_escaping_paths() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let outside = daemon.temp.path().join("outside");
    fs::write(&outside, "protected").unwrap();
    symlink(&outside, root.join("link")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "new.txt".into()
        }),
        Response::Buffer {
            revision: 0,
            dirty: true,
            exists: false,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "new.txt".into(),
            revision: 0,
            text: "new file".into()
        }),
        Response::Buffer {
            revision: 1,
            dirty: true,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::BufferSave {
            path: "new.txt".into(),
            revision: 1
        }),
        Response::Buffer { dirty: false, .. }
    ));
    assert_eq!(
        fs::read_to_string(root.join("new.txt")).unwrap(),
        "new file"
    );
    for path in ["../outside", "/etc/passwd", "link", "missing/file.txt", "."] {
        assert!(
            matches!(
                client.request(Request::BufferOpen { path: path.into() }),
                Response::Error { .. }
            ),
            "opened invalid path {path}"
        );
    }
    assert_eq!(fs::read_to_string(outside).unwrap(), "protected");
}

/// A person may open any file in the window. Everything else stays in the workspace.
#[test]
fn a_window_edits_files_outside_the_workspace_by_their_full_path() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let elsewhere = daemon.temp.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    let file = fs::canonicalize(&elsewhere).unwrap().join("hosts");
    fs::write(&file, "one\n").unwrap();
    fs::write(root.join("inside"), "in\n").unwrap();
    symlink(&file, root.join("link")).unwrap();
    let full = file.to_str().unwrap().to_owned();
    let open = |path: &str| Request::BufferOpen { path: path.into() };
    let refused = |response: Response| assert!(matches!(response, Response::Error { .. }), "{response:?}");

    let mut agent = daemon.stdio();
    agent.open(&root);
    for request in [open(&full), open("link"), Request::FsStat { path: full.clone() }] {
        refused(agent.request(request));
    }

    let mut window = daemon.stdio();
    window.open(&root);
    assert_eq!(window.request(Request::AllowOutside), Response::Ok);
    let Response::Buffer { path, text, revision, .. } = window.request(open(&full)) else { panic!("expected the file") };
    assert_eq!((path.as_str(), text.as_str()), (full.as_str(), "one\n"));
    // A link out of the workspace is that file, and a full path into it the file of the workspace.
    for (given, name) in [("link", full.as_str()), (root.join("inside").to_str().unwrap(), "inside")] {
        let Response::Buffer { path, .. } = window.request(open(given)) else { panic!("expected {given}") };
        assert_eq!(path, name);
    }
    let edited = window.request(Request::BufferEdit { path: full.clone(), revision, text: "two\n".into() });
    let Response::Buffer { dirty: true, revision, .. } = edited else { panic!("expected an edit") };
    let Response::Buffer { dirty: false, .. } = window.request(Request::BufferSave { path: full.clone(), revision }) else {
        panic!("expected a saved file")
    };
    assert_eq!(fs::read_to_string(&file).unwrap(), "two\n");
    let Response::FsStat(stat) = window.request(Request::FsStat { path: full.clone() }) else { panic!("expected a stat") };
    assert_eq!((stat.path.as_str(), stat.size), (full.as_str(), 4));
    let uri = format!("file://{full}");
    assert_eq!(window.request(Request::LspResolve { uri }), Response::LspResolved { path: full.clone() });

    // Neither `..` nor what a package asks through the window gets there.
    refused(window.request(open("../elsewhere/hosts")));
    let call = |method: &str| Request::BlockCall { id: "files".into(), method: method.into(), args: serde_json::json!({ "path": full }) };
    for method in ["stat", "read"] {
        refused(window.request(call(method)));
    }
    refused(window.request(Request::ExplorerDelete { path: full.clone() }));
    assert!(file.exists());
}

#[test]
fn draft_checkpoints_survive_restart_and_are_removed_on_save_or_reload() {
    let mut daemon = Daemon::start(None);
    let root = daemon.workspace();
    let file = root.join("file.txt");
    fs::write(&file, "original").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "file.txt".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "file.txt".into(),
            revision: 0,
            text: "recovered draft".into()
        }),
        Response::Buffer {
            revision: 1,
            dirty: true,
            ..
        }
    ));
    let checkpoint_dir = daemon.temp.path().join("state/outpost");
    assert_eq!(
        fs::metadata(&checkpoint_dir).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let checkpoint = fs::read_dir(&checkpoint_dir)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(
        fs::metadata(checkpoint).unwrap().permissions().mode() & 0o777,
        0o600
    );
    drop(client);
    daemon.restart();
    fs::write(&file, "external change").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(
        matches!(client.request(Request::BufferOpen { path: "file.txt".into() }), Response::Buffer { revision: 1, ref text, dirty: true, conflict: true, .. } if text == "recovered draft")
    );
    assert!(matches!(
        client.request(Request::BufferRefresh {
            path: "file.txt".into(),
            action: BufferRefreshAction::Keep,
            revision: Some(1)
        }),
        Response::Buffer {
            conflict: false,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::BufferSave {
            path: "file.txt".into(),
            revision: 1
        }),
        Response::Buffer { dirty: false, .. }
    ));
    assert_eq!(fs::read_dir(&checkpoint_dir).unwrap().count(), 0);
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "file.txt".into(),
            revision: 1,
            text: "discard me".into()
        }),
        Response::Buffer {
            revision: 2,
            dirty: true,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::BufferRefresh {
            path: "file.txt".into(),
            action: BufferRefreshAction::Reload,
            revision: Some(2)
        }),
        Response::Buffer {
            revision: 3,
            dirty: false,
            ..
        }
    ));
    assert_eq!(fs::read_dir(&checkpoint_dir).unwrap().count(), 0);
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "unsaved.txt".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "unsaved.txt".into(),
            revision: 0,
            text: "new draft".into()
        }),
        Response::Buffer { revision: 1, .. }
    ));
    assert_eq!(fs::read_dir(&checkpoint_dir).unwrap().count(), 1);
    assert!(matches!(
        client.request(Request::BufferRefresh {
            path: "unsaved.txt".into(),
            action: BufferRefreshAction::Reload,
            revision: Some(1)
        }),
        Response::Buffer { revision: 2, .. }
    ));
    assert_eq!(fs::read_dir(&checkpoint_dir).unwrap().count(), 0);
    drop(client);
    daemon.restart();
    fs::write(&file, "clean external change").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(
        matches!(client.request(Request::BufferOpen { path: "file.txt".into() }), Response::Buffer { ref text, dirty: false, conflict: false, .. } if text == "clean external change")
    );
}

#[test]
fn special_files_cannot_block_buffer_open() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    assert!(
        Command::new("mkfifo")
            .arg(root.join("fifo"))
            .status()
            .unwrap()
            .success()
    );
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "fifo".into()
        }),
        Response::Error { .. }
    ));
}

#[test]
fn draft_discovery_is_scoped_to_workspace_and_choices_check_revision() {
    let daemon = Daemon::start(None);
    let first_root = daemon.workspace();
    let second_root = daemon.temp.path().join("second");
    fs::create_dir(&second_root).unwrap();
    let mut first = daemon.stdio();
    let mut second = daemon.stdio();
    first.open(&first_root);
    second.open(&second_root);
    assert!(matches!(
        first.request(Request::BufferOpen {
            path: "first.txt".into()
        }),
        Response::Buffer { exists: false, .. }
    ));
    assert!(matches!(
        first.request(Request::BufferEdit {
            path: "first.txt".into(),
            revision: 0,
            text: "first draft".into()
        }),
        Response::Buffer { revision: 1, .. }
    ));
    assert!(matches!(
        second.request(Request::BufferOpen {
            path: "second.txt".into()
        }),
        Response::Buffer { exists: false, .. }
    ));
    assert!(matches!(
        second.request(Request::BufferEdit {
            path: "second.txt".into(),
            revision: 0,
            text: "second draft".into()
        }),
        Response::Buffer { revision: 1, .. }
    ));
    assert_eq!(
        first.request(Request::BufferDrafts),
        Response::BufferDrafts {
            paths: vec!["first.txt".into()]
        }
    );
    assert_eq!(
        second.request(Request::BufferDrafts),
        Response::BufferDrafts {
            paths: vec!["second.txt".into()]
        }
    );
    let mut other_client = daemon.stdio();
    other_client.open(&first_root);
    assert!(matches!(
        other_client.request(Request::BufferEdit {
            path: "first.txt".into(),
            revision: 1,
            text: "newer draft".into()
        }),
        Response::Buffer { revision: 2, .. }
    ));
    for action in [BufferRefreshAction::Keep, BufferRefreshAction::Reload] {
        assert!(matches!(
            first.request(Request::BufferRefresh {
                path: "first.txt".into(),
                action,
                revision: Some(1)
            }),
            Response::Error { .. }
        ));
    }
    assert!(
        matches!(first.request(Request::BufferOpen { path: "first.txt".into() }), Response::Buffer { revision: 2, ref text, .. } if text == "newer draft")
    );
    assert!(matches!(
        first.request(Request::BufferRefresh {
            path: "first.txt".into(),
            action: BufferRefreshAction::Reload,
            revision: Some(2)
        }),
        Response::Buffer { .. }
    ));
    assert_eq!(
        first.request(Request::BufferDrafts),
        Response::BufferDrafts { paths: vec![] }
    );
    assert_eq!(
        second.request(Request::BufferDrafts),
        Response::BufferDrafts {
            paths: vec!["second.txt".into()]
        }
    );
}

#[test]
fn language_servers_route_requests_and_synchronize_revisions() {
    let temp = support::folder();
    let script = temp.path().join("fake server.py");
    let starts = temp.path().join("starts");
    fs::write(&script, r#"
import json, sys

with open(sys.argv[1], 'a') as f:
    f.write('start\n')

def send(data):
    data = json.dumps(data).encode()
    sys.stdout.buffer.write(b'Content-Length: %d\r\n\r\n' % len(data) + data)
    sys.stdout.buffer.flush()

version = None
uri = None
text = None
while True:
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            sys.exit()
        if line in (b'\r\n', b'\n'):
            break
        key, value = line.decode().split(':', 1)
        headers[key.lower()] = value.strip()
    msg = json.loads(sys.stdin.buffer.read(int(headers['content-length'])))
    method = msg.get('method')
    params = msg.get('params', {})
    if method == 'initialize':
        assert params['capabilities']['general']['positionEncodings'] == ['utf-16']
        td_caps = params['capabilities']['textDocument']
        assert td_caps['completion']['completionItem']['snippetSupport'] is True
        assert td_caps['completion']['completionItem']['insertReplaceSupport'] is True
        assert 'signatureHelp' in td_caps
        assert td_caps['synchronization']['didSave'] is True
        send({'jsonrpc':'2.0','id':msg['id'],'result':{'capabilities':{'positionEncoding':'utf-16','textDocumentSync':1,'inlayHintProvider':True}}})
    elif method == 'textDocument/didOpen':
        doc = params['textDocument']
        version, uri, text = doc['version'], doc['uri'], doc['text']
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':uri,'version':version,'diagnostics':[{'message':text}]}})
        other = uri.rsplit('/', 1)[0] + '/other.py'
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':other,'version':2,'diagnostics':[{'message':'other finding'}]}})
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':other,'version':1,'diagnostics':[{'message':'stale other'}]}})
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':'file:///etc/passwd','diagnostics':[{'message':'outside'}]}})
    elif method == 'textDocument/didChange':
        version = params['textDocument']['version']
        text = params['contentChanges'][0]['text']
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':uri,'version':version-1,'diagnostics':[{'message':'stale'}]}})
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':uri,'version':version,'diagnostics':[{'message':text}]}})
    elif method in ('textDocument/hover','textDocument/definition','textDocument/formatting'):
        send({'jsonrpc':'2.0','id':msg['id'],'result':{'method':method,'uri':uri,'version':version,'text':text,'position':params.get('position')}})
    elif method == 'textDocument/references':
        assert params.get('context') == {'includeDeclaration': True}
        send({'jsonrpc':'2.0','id':msg['id'],'result':[{'uri':uri,'range':{'start':{'line':0,'character':0},'end':{'line':0,'character':3}}},{'uri':'file:///etc/passwd','range':{'start':{'line':0,'character':0},'end':{'line':0,'character':1}}}]})
    elif method == 'textDocument/implementation':
        send({'jsonrpc':'2.0','id':msg['id'],'result':[{'targetUri':uri,'targetRange':{'start':{'line':1,'character':2},'end':{'line':1,'character':6}},'targetSelectionRange':{'start':{'line':1,'character':2},'end':{'line':1,'character':6}}}]})
    elif method == 'textDocument/inlayHint':
        assert params['range']['start'] == {'line':0,'character':0}
        send({'jsonrpc':'2.0','id':msg['id'],'result':[{'position':params['range']['end'],'label':': int'}]})
    elif method == 'textDocument/documentSymbol':
        send({'jsonrpc':'2.0','id':msg['id'],'result':[{'name':'greet','kind':12,'range':{'start':{'line':0,'character':0},'end':{'line':1,'character':0}},'selectionRange':{'start':{'line':0,'character':4},'end':{'line':0,'character':9}},'children':[{'name':'inner','kind':13,'range':{'start':{'line':0,'character':10},'end':{'line':0,'character':15}},'selectionRange':{'start':{'line':0,'character':10},'end':{'line':0,'character':15}}}]}]})
    elif method == 'workspace/symbol':
        send({'jsonrpc':'2.0','id':msg['id'],'result':[{'name':'greet_' + params.get('query',''),'kind':12,'containerName':'helpers','location':{'uri':uri.rsplit('/', 1)[0] + '/other.py','range':{'start':{'line':0,'character':0},'end':{'line':0,'character':4}}}}]})
    elif method == 'textDocument/completion':
        send({'jsonrpc':'2.0','id':msg['id'],'result':{
            'isIncomplete':False,
            'items':[{
                'label':'greet',
                'kind':15,
                'insertText':'greet(${1:name}, ${2:age})',
                'insertTextFormat':2,
                'additionalTextEdits':[{'range':{'start':{'line':0,'character':0},'end':{'line':0,'character':0}},'newText':'import helpers\n'}],
                'version':version
            }]
        }})
    elif method == 'textDocument/signatureHelp':
        send({'jsonrpc':'2.0','id':msg['id'],'result':{
            'signatures':[{'label':'greet(name: str, age: int = 0)','activeParameter':1,'parameters':[{'label':[6,15]},{'label':[17,29]}]}],
            'activeSignature':0,
            'activeParameter':1,
            'position':params.get('position'),
            'version':version
        }})
"#).unwrap();
    let config = serde_json::json!({"lsp":{"servers":[
        {"name":"fake","command":"python3","args":[script,starts],"languages":["python"],"features":["diagnostics","hover","completion","signature_help","definition","references","implementation","document_symbols","workspace_symbols","formatting"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();
    fs::write(workspace.join("space #.py"), "original").unwrap();
    fs::write(workspace.join("other.py"), "other").unwrap();
    let mut client = daemon.stdio();
    client.open(&workspace);
    client.trust();
    let request = |revision, feature| Request::LspRequest {
        path: "space #.py".into(),
        language: "python".into(),
        revision,
        feature,
        position: Some(LspPosition {
            line: 2,
            character: 4,
        }),
    };
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "space #.py".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "space #.py".into(),
            revision: 0,
            text: "first".into()
        }),
        Response::Buffer { revision: 1, .. }
    ));
    let Response::LspResult { revision, servers } = client.request(request(1, LspFeature::Hover))
    else {
        panic!("LSP result expected")
    };
    assert_eq!(revision, 1);
    let Response::LspWorkspaceDiagnostics { reports } =
        client.request(Request::LspWorkspaceDiagnostics)
    else {
        panic!("workspace diagnostics expected")
    };
    assert!(reports.iter().any(|report| {
        report.path == "other.py"
            && report.revision.is_none()
            && report.items.as_array().map(|a| a.len()) == Some(1)
            && report.items[0]["message"] == "other finding"
    }));
    assert!(
        !reports
            .iter()
            .any(|report| report.items[0]["message"] == "outside")
    );
    assert!(
        !reports
            .iter()
            .any(|report| report.items[0]["message"] == "stale other")
    );
    assert_eq!(servers.len(), 1);
    let result = servers[0].result.as_ref().unwrap();
    assert_eq!(result["method"], "textDocument/hover");
    assert_eq!(result["text"], "first");
    assert_eq!(result["position"]["character"], 4);
    assert!(result["uri"].as_str().unwrap().ends_with("/space%20%23.py"));
    let uri = result["uri"].as_str().unwrap().to_owned();
    assert_eq!(
        client.request(Request::LspResolve { uri }),
        Response::LspResolved {
            path: "space #.py".into()
        }
    );
    for uri in [
        "https://example.com/test.py",
        "file://remote/etc/passwd",
        "file:///etc/passwd",
        "file:///tmp/%ZZ",
        "file:///tmp/%00",
    ] {
        assert!(matches!(
            client.request(Request::LspResolve { uri: uri.into() }),
            Response::Error { .. }
        ));
    }

    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "space #.py".into(),
            revision: 1,
            text: "second".into()
        }),
        Response::Buffer { revision: 2, .. }
    ));
    let Response::LspResult { servers, .. } = client.request(request(2, LspFeature::Completion))
    else {
        panic!("LSP result expected")
    };
    let completion_item = &servers[0].result.as_ref().unwrap()["items"][0];
    assert_eq!(completion_item["version"], 2);
    assert_eq!(completion_item["insertTextFormat"], 2);
    assert_eq!(
        completion_item["additionalTextEdits"][0]["newText"],
        "import helpers\n"
    );
    let Response::LspResult { servers, .. } = client.request(request(2, LspFeature::SignatureHelp))
    else {
        panic!("LSP result expected")
    };
    let sig_help = servers[0].result.as_ref().unwrap();
    assert_eq!(sig_help["version"], 2);
    assert_eq!(sig_help["position"]["character"], 4);
    assert_eq!(
        sig_help["signatures"][0]["label"],
        "greet(name: str, age: int = 0)"
    );
    assert!(matches!(
        client.request(Request::LspRequest {
            path: "space #.py".into(),
            language: "python".into(),
            revision: 2,
            feature: LspFeature::SignatureHelp,
            position: None,
        }),
        Response::Error { message } if message.contains("position")
    ));
    let Response::LspResult { servers, .. } = client.request(request(2, LspFeature::Diagnostics))
    else {
        panic!("LSP result expected")
    };
    assert_eq!(servers[0].result.as_ref().unwrap()[0]["message"], "second");
    let Response::LspResult { servers, .. } = client.request(request(2, LspFeature::References))
    else {
        panic!("references result expected")
    };
    let refs = servers[0].result.as_ref().unwrap().as_array().unwrap();
    assert_eq!(refs.len(), 2);
    let Response::LspResolvedMany { paths } = client.request(Request::LspResolveMany {
        uris: vec![
            refs[0]["uri"].as_str().unwrap().into(),
            "file:///etc/passwd".into(),
            "file:///tmp/%ZZ".into(),
        ],
    }) else {
        panic!("resolved batch expected")
    };
    assert_eq!(paths, vec![Some("space #.py".into()), None, None]);
    let Response::LspResult { servers, .. } =
        client.request(request(2, LspFeature::Implementation))
    else {
        panic!("implementation result expected")
    };
    assert_eq!(
        servers[0].result.as_ref().unwrap()[0]["targetSelectionRange"]["start"]["character"],
        2
    );
    let Response::LspResult { servers, .. } = client.request(Request::LspRequest {
        path: "space #.py".into(),
        language: "python".into(),
        revision: 2,
        feature: LspFeature::DocumentSymbols,
        position: None,
    }) else {
        panic!("document symbols expected")
    };
    assert_eq!(
        servers[0].result.as_ref().unwrap()[0]["children"][0]["name"],
        "inner"
    );
    // The hints of the whole file, from a server whose config lists only hover.
    let Response::LspResult { servers, .. } = client.request(request(2, LspFeature::InlayHints))
    else {
        panic!("inlay hints expected")
    };
    let hint = &servers[0].result.as_ref().unwrap()[0];
    assert_eq!(hint["label"], ": int");
    assert!(hint["position"]["character"].as_u64().unwrap() > 0);
    let Response::LspWorkspaceSymbolResults { servers } =
        client.request(Request::LspWorkspaceSymbols {
            query: "helper".into(),
            language: Some("python".into()),
        })
    else {
        panic!("workspace symbols expected")
    };
    assert_eq!(
        servers[0].result.as_ref().unwrap()[0]["name"],
        "greet_helper"
    );
    assert_eq!(
        client.request(Request::LspResolve {
            uri: servers[0].result.as_ref().unwrap()[0]["location"]["uri"]
                .as_str()
                .unwrap()
                .into()
        }),
        Response::LspResolved {
            path: "other.py".into()
        }
    );
    assert!(matches!(
        client.request(Request::LspRequest {
            path: "space #.py".into(),
            language: "python".into(),
            revision: 2,
            feature: LspFeature::References,
            position: None,
        }),
        Response::Error { message } if message.contains("position")
    ));
    assert!(matches!(
        client.request(Request::LspRequest {
            path: "space #.py".into(),
            language: "python".into(),
            revision: 2,
            feature: LspFeature::WorkspaceSymbols,
            position: None,
        }),
        Response::Error { message } if message.contains("workspace")
    ));
    assert_eq!(fs::read_to_string(starts).unwrap(), "start\n");
    assert!(
        matches!(client.request(request(1, LspFeature::Definition)), Response::Error { message } if message.contains("stale"))
    );
    let response = client.request(Request::LspRequest {
        path: "../outside.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Diagnostics,
        position: None,
    });
    assert!(matches!(response, Response::Error { .. }));
}

#[test]
fn rename_code_actions_and_transactional_workspace_edits() {
    let temp = support::folder();
    let script = temp.path().join("fake-lsp-edits.py");
    let apply_log = temp.path().join("apply.log");
    fs::write(
        &script,
        r#"import json, sys, urllib.parse
log_path = sys.argv[1]
docs = {}
next_id = 100
def send(msg):
    body = json.dumps(msg).encode('utf-8')
    sys.stdout.buffer.write(f'Content-Length: {len(body)}\r\n\r\n'.encode('ascii') + body)
    sys.stdout.buffer.flush()
def read():
    headers = b''
    while not headers.endswith(b'\r\n\r\n'):
        b = sys.stdin.buffer.read(1)
        if not b:
            return None
        headers += b
    length = 0
    for line in headers.decode('ascii').split('\r\n'):
        if line.lower().startswith('content-length:'):
            length = int(line.split(':', 1)[1].strip())
    return json.loads(sys.stdin.buffer.read(length))
def root_uri_from(doc_uri):
    return doc_uri.rsplit('/', 1)[0]
while True:
    msg = read()
    if msg is None:
        break
    method = msg.get('method')
    params = msg.get('params', {})
    if method == 'initialize':
        caps = params['capabilities']
        assert caps['textDocument']['rename']['prepareSupport'] is True
        assert 'edit' in caps['textDocument']['codeAction']['resolveSupport']['properties']
        assert caps['workspace']['applyEdit'] is True
        assert caps['workspace']['workspaceEdit']['documentChanges'] is True
        assert caps['workspace']['workspaceEdit']['resourceOperations'] == ['create', 'rename', 'delete']
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {
            'capabilities': {
                'positionEncoding': 'utf-16',
                'textDocumentSync': 1,
                'renameProvider': {'prepareProvider': True},
                'codeActionProvider': {'resolveProvider': True},
                'executeCommandProvider': {'commands': ['fake.applyEdit']},
            }
        }})
    elif method == 'textDocument/didOpen':
        doc = params['textDocument']
        docs[doc['uri']] = {'version': doc['version'], 'text': doc['text']}
    elif method == 'textDocument/didChange':
        doc = params['textDocument']
        docs[doc['uri']] = {'version': doc['version'], 'text': params['contentChanges'][0]['text']}
    elif method == 'textDocument/prepareRename':
        pos = params['position']
        if pos['line'] == 0 and pos['character'] == 0:
            send({'jsonrpc': '2.0', 'id': msg['id'], 'result': None})
        else:
            send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {
                'range': {'start': {'line': 0, 'character': 4}, 'end': {'line': 0, 'character': 9}},
                'placeholder': 'greet'
            }})
    elif method == 'textDocument/rename':
        uri = params['textDocument']['uri']
        base = root_uri_from(uri)
        new_name = params['newName']
        ver = docs[uri]['version']
        other_uri = base + '/other.py'
        created_uri = base + '/sub/added.py'
        legacy_uri = base + '/legacy.py'
        moved_uri = base + '/moved.py'
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {
            'documentChanges': [
                {
                    'textDocument': {'uri': uri, 'version': ver},
                    'edits': [{'range': {'start': {'line': 0, 'character': 4}, 'end': {'line': 0, 'character': 9}}, 'newText': new_name}],
                },
                {
                    'textDocument': {'uri': other_uri, 'version': None},
                    'edits': [{'range': {'start': {'line': 0, 'character': 0}, 'end': {'line': 0, 'character': 5}}, 'newText': new_name}],
                },
                {'kind': 'create', 'uri': created_uri},
                {
                    'textDocument': {'uri': created_uri, 'version': None},
                    'edits': [{'range': {'start': {'line': 0, 'character': 0}, 'end': {'line': 0, 'character': 0}}, 'newText': f'def {new_name}():\n    return 1\n'}],
                },
                {'kind': 'rename', 'oldUri': legacy_uri, 'newUri': moved_uri},
            ]
        }})
    elif method == 'textDocument/codeAction':
        uri = params['textDocument']['uri']
        assert len(params['context']['diagnostics']) == 1
        assert params['context']['diagnostics'][0]['message'] == 'use hello'
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': [
            {
                'title': 'Fix greet',
                'kind': 'quickfix',
                'isPreferred': True,
                'data': {'uri': uri},
            },
            {
                'title': 'Server command edit',
                'kind': 'source.organizeImports',
                'command': {'title': 'Server command edit', 'command': 'fake.applyEdit', 'arguments': [uri]},
            }
        ]})
    elif method == 'codeAction/resolve':
        uri = params['data']['uri']
        ver = docs[uri]['version']
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {
            'title': params['title'],
            'kind': 'quickfix',
            'edit': {
                'documentChanges': [{
                    'textDocument': {'uri': uri, 'version': ver},
                    'edits': [{'range': {'start': {'line': 0, 'character': 0}, 'end': {'line': 0, 'character': 0}}, 'newText': '# fixed\n'}],
                }]
            }
        }})
    elif method == 'workspace/executeCommand':
        target_uri = params['arguments'][0]
        ver = docs[target_uri]['version']
        req_id = next_id
        next_id += 1
        send({'jsonrpc': '2.0', 'id': req_id, 'method': 'workspace/applyEdit', 'params': {
            'label': 'Command cleanup',
            'edit': {
                'documentChanges': [{
                    'textDocument': {'uri': target_uri, 'version': ver},
                    'edits': [{'range': {'start': {'line': 0, 'character': 0}, 'end': {'line': 0, 'character': 0}}, 'newText': '# organized\n'}],
                }]
            }
        }})
        reply = read()
        with open(log_path, 'a', encoding='utf-8') as f:
            f.write(json.dumps(reply['result']) + '\n')
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'ok': True}})
"#,
    )
    .unwrap();
    let config = serde_json::json!({"lsp": {"servers": [
        {"name": "fake", "command": "python3", "args": [script, apply_log], "languages": ["python"], "features": ["diagnostics", "rename", "code_actions"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();
    fs::write(workspace.join("main.py"), "def greet():\n    pass\n").unwrap();
    fs::write(workspace.join("other.py"), "greet()\n").unwrap();
    fs::set_permissions(
        workspace.join("other.py"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    fs::write(workspace.join("legacy.py"), "old_helper = 1\n").unwrap();

    let mut client = daemon.stdio();
    client.open(&workspace);
    client.trust();

    // Open main.py and make a dirty uncommitted buffer edit so main.py is dirty in Buffers.
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "main.py".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    let dirty_main = "def greet():\n    return 42\n";
    let Response::Buffer {
        revision: 1,
        dirty: true,
        ..
    } = client.request(Request::BufferEdit {
        path: "main.py".into(),
        revision: 0,
        text: dirty_main.into(),
    })
    else {
        panic!("expected dirty revision 1");
    };

    // prepareRename rejects keyword position (line 0 col 0) and succeeds on identifier (line 0 col 4).
    let Response::LspPrepareRenameResult { can_rename, .. } =
        client.request(Request::LspPrepareRename {
            path: "main.py".into(),
            language: "python".into(),
            revision: 1,
            position: LspPosition {
                line: 0,
                character: 0,
            },
        })
    else {
        panic!("prepareRename result expected");
    };
    assert!(!can_rename);
    let Response::LspPrepareRenameResult {
        can_rename: true,
        placeholder,
        fallback: false,
        ..
    } = client.request(Request::LspPrepareRename {
        path: "main.py".into(),
        language: "python".into(),
        revision: 1,
        position: LspPosition {
            line: 0,
            character: 4,
        },
    })
    else {
        panic!("valid prepareRename expected");
    };
    assert_eq!(placeholder.as_deref(), Some("greet"));

    // Rename produces multi-file WorkspaceEdit across dirty buffer, closed disk file, new file, and renamed file.
    let Response::LspResult { servers, .. } = client.request(Request::LspRename {
        path: "main.py".into(),
        language: "python".into(),
        revision: 1,
        position: LspPosition {
            line: 0,
            character: 4,
        },
        new_name: "hello".into(),
    }) else {
        panic!("rename result expected");
    };
    let rename_edit = servers[0].result.clone().unwrap();
    let known_rev1 = vec![BufferRevision {
        path: "main.py".into(),
        revision: 1,
    }];
    let Response::LspWorkspaceEditPreviewed {
        proposal_id, files, ..
    } = client.request(Request::LspWorkspaceEditPreview {
        title: Some("Rename greet to hello".into()),
        edit: rename_edit.clone(),
        known_revisions: known_rev1.clone(),
    })
    else {
        panic!("preview expected");
    };
    assert_eq!(files.len(), 4);
    assert_eq!(files[0].kind, WorkspaceEditKind::Edit);
    assert!(files[0].open_buffer);
    assert!(files[0].dirty_before);
    assert_eq!(files[0].new_text, "def hello():\n    return 42\n");
    assert_eq!(files[1].kind, WorkspaceEditKind::Edit);
    assert!(!files[1].open_buffer);
    assert_eq!(files[1].new_text, "hello()\n");
    assert_eq!(files[2].kind, WorkspaceEditKind::Create);
    assert_eq!(files[2].path, "sub/added.py");
    assert_eq!(files[3].kind, WorkspaceEditKind::Rename);
    assert_eq!(files[3].path, "legacy.py");
    assert_eq!(files[3].new_path.as_deref(), Some("moved.py"));

    // Stale revision at Apply fails BEFORE modifying any buffer or disk file.
    let Response::Error { message } = client.request(Request::LspWorkspaceEditApply {
        proposal_id: proposal_id.clone(),
        known_revisions: vec![BufferRevision {
            path: "main.py".into(),
            revision: 99,
        }],
    }) else {
        panic!("stale revision apply must fail");
    };
    assert!(message.contains("revision"));
    assert_eq!(
        fs::read_to_string(workspace.join("other.py")).unwrap(),
        "greet()\n"
    );
    assert!(!workspace.join("sub/added.py").exists());

    // Re-preview and Apply succeeds: updates open buffer in memory, updates closed disk files, preserves 0o755 mode.
    let Response::LspWorkspaceEditPreviewed { proposal_id, .. } =
        client.request(Request::LspWorkspaceEditPreview {
            title: Some("Rename greet to hello".into()),
            edit: rename_edit,
            known_revisions: known_rev1.clone(),
        })
    else {
        panic!("re-preview expected");
    };
    let Response::LspWorkspaceEditApplied {
        applied_files,
        buffers,
        ..
    } = client.request(Request::LspWorkspaceEditApply {
        proposal_id,
        known_revisions: known_rev1,
    })
    else {
        panic!("apply expected");
    };
    assert_eq!(applied_files.len(), 4);
    assert_eq!(buffers.len(), 1);
    assert_eq!(buffers[0].path, "main.py");
    assert_eq!(buffers[0].revision, 2);
    assert!(buffers[0].dirty);
    assert_eq!(buffers[0].text, "def hello():\n    return 42\n");
    // Open dirty buffer stays unsaved on disk; closed files are updated on disk atomically.
    assert_eq!(
        fs::read_to_string(workspace.join("main.py")).unwrap(),
        "def greet():\n    pass\n"
    );
    assert_eq!(
        fs::read_to_string(workspace.join("other.py")).unwrap(),
        "hello()\n"
    );
    assert_eq!(
        fs::metadata(workspace.join("other.py"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    assert_eq!(
        fs::read_to_string(workspace.join("sub/added.py")).unwrap(),
        "def hello():\n    return 1\n"
    );
    assert!(!workspace.join("legacy.py").exists());
    assert_eq!(
        fs::read_to_string(workspace.join("moved.py")).unwrap(),
        "old_helper = 1\n"
    );

    // Code actions + resolve + executeCommand with incoming workspace/applyEdit.
    let Response::LspResult { servers, .. } = client.request(Request::LspCodeActions {
        path: "main.py".into(),
        language: "python".into(),
        revision: 2,
        start: LspPosition {
            line: 0,
            character: 4,
        },
        end: LspPosition {
            line: 0,
            character: 9,
        },
        diagnostics: vec![serde_json::json!({
            "range": {"start": {"line": 0, "character": 4}, "end": {"line": 0, "character": 9}},
            "message": "use hello"
        })],
        only: vec![],
    }) else {
        panic!("code actions expected");
    };
    let actions = servers[0].result.as_ref().unwrap().as_array().unwrap();
    assert_eq!(actions.len(), 2);
    let Response::LspCodeActionResolved {
        action: resolved, ..
    } = client.request(Request::LspCodeActionResolve {
        server: "fake".into(),
        action: actions[0].clone(),
    })
    else {
        panic!("codeAction/resolve expected");
    };
    assert!(resolved["edit"]["documentChanges"][0]["edits"][0]["newText"] == "# fixed\n");

    let cmd = &actions[1]["command"];
    let Response::LspCommandExecuted {
        buffers: cmd_bufs, ..
    } = client.request(Request::LspExecuteCommand {
        server: "fake".into(),
        command: cmd["command"].as_str().unwrap().into(),
        arguments: cmd["arguments"].as_array().unwrap().clone(),
        known_revisions: vec![BufferRevision {
            path: "main.py".into(),
            revision: 2,
        }],
    })
    else {
        panic!("executeCommand expected");
    };
    assert_eq!(cmd_bufs.len(), 1);
    assert_eq!(cmd_bufs[0].revision, 3);
    assert!(cmd_bufs[0].text.starts_with("# organized\ndef hello():"));
    assert_eq!(
        fs::read_to_string(&apply_log).unwrap().trim(),
        r#"{"applied": true}"#
    );

    // Reject external URI escape and reject external disk modification between preview and apply.
    let escape_uri = "file:///etc/passwd";
    assert!(matches!(
        client.request(Request::LspWorkspaceEditPreview {
            title: Some("Escape".into()),
            edit: serde_json::json!({
                "changes": { escape_uri: [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "newText": "x"}] }
            }),
            known_revisions: vec![],
        }),
        Response::Error { .. }
    ));

    let other_uri = format!("file://{}/other.py", workspace.display());
    let ro_dir = workspace.join("ro_dir");
    fs::create_dir(&ro_dir).unwrap();
    fs::write(ro_dir.join("target.py"), "target\n").unwrap();
    let ro_uri = format!("file://{}/ro_dir/target.py", workspace.display());

    // Simulate external disk edit after preview -> Apply rejects safely without touching files or buffers.
    let Response::LspWorkspaceEditPreviewed { proposal_id: stale_disk_id, .. } =
        client.request(Request::LspWorkspaceEditPreview {
            title: Some("Stale disk check".into()),
            edit: serde_json::json!({
                "changes": {
                    other_uri.clone(): [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 5}}, "newText": "world"}]
                }
            }),
            known_revisions: vec![BufferRevision { path: "main.py".into(), revision: 3 }],
        })
    else {
        panic!("preview expected");
    };
    fs::write(workspace.join("other.py"), "external change\n").unwrap();
    let Response::Error { message } = client.request(Request::LspWorkspaceEditApply {
        proposal_id: stale_disk_id,
        known_revisions: vec![BufferRevision {
            path: "main.py".into(),
            revision: 3,
        }],
    }) else {
        panic!("stale disk change must fail");
    };
    assert!(message.contains("disk"));
    assert_eq!(
        fs::read_to_string(workspace.join("other.py")).unwrap(),
        "external change\n"
    );

    // Mid-apply permission failure rolls back ALL prior disk changes AND leaves open buffers intact.
    let main_uri = format!("file://{}/main.py", workspace.display());
    let Response::LspWorkspaceEditPreviewed { proposal_id: rollback_id, .. } =
        client.request(Request::LspWorkspaceEditPreview {
            title: Some("Multi-file rollback".into()),
            edit: serde_json::json!({
                "changes": {
                    other_uri: [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 8}}, "newText": "mutated"}],
                    ro_uri: [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 6}}, "newText": "changed"}],
                    main_uri: [{"range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}}, "newText": "# bump\n"}]
                }
            }),
            known_revisions: vec![BufferRevision { path: "main.py".into(), revision: 3 }],
        })
    else {
        panic!("rollback preview expected");
    };
    fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
    // Root ignores directory permissions, so the failure cannot be staged.
    let probe = ro_dir.join(".write-probe");
    if fs::write(&probe, "").is_ok() {
        fs::remove_file(&probe).unwrap();
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();
        eprintln!("skipping rollback check: read-only directories are writable here");
        return;
    }
    let rollback_apply = client.request(Request::LspWorkspaceEditApply {
        proposal_id: rollback_id,
        known_revisions: vec![BufferRevision {
            path: "main.py".into(),
            revision: 3,
        }],
    });
    fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(rollback_apply, Response::Error { .. }));
    assert_eq!(
        fs::read_to_string(workspace.join("other.py")).unwrap(),
        "external change\n"
    );
    let Response::Buffer {
        revision: final_rev,
        text: final_text,
        ..
    } = client.request(Request::BufferOpen {
        path: "main.py".into(),
    })
    else {
        panic!("buffer open expected");
    };
    assert_eq!(final_rev, 3);
    assert!(final_text.starts_with("# organized\ndef hello():"));
}

#[test]
fn language_server_status_logs_and_lifecycle_controls() {
    let temp = support::folder();
    let script = temp.path().join("fake-lsp-lifecycle.py");
    let events = temp.path().join("events.log");
    fs::write(
        &script,
        r#"import json, os, sys
events_path = sys.argv[1]
def log_event(text):
    with open(events_path, 'a', encoding='utf-8') as f:
        f.write(text + '\n')
def send(msg):
    body = json.dumps(msg).encode('utf-8')
    sys.stdout.buffer.write(f'Content-Length: {len(body)}\r\n\r\n'.encode('ascii') + body)
    sys.stdout.buffer.flush()
def read():
    headers = b''
    while not headers.endswith(b'\r\n\r\n'):
        b = sys.stdin.buffer.read(1)
        if not b:
            return None
        headers += b
    length = 0
    for line in headers.decode('ascii').split('\r\n'):
        if line.lower().startswith('content-length:'):
            length = int(line.split(':', 1)[1].strip())
    return json.loads(sys.stdin.buffer.read(length))
log_event(f'start:{os.getpid()}')
print('fake-lsp stderr boot line', file=sys.stderr, flush=True)
while True:
    msg = read()
    if msg is None:
        break
    method = msg.get('method')
    if method == 'initialize':
        assert msg['params']['capabilities']['window']['workDoneProgress'] is True
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'capabilities': {'positionEncoding': 'utf-16', 'textDocumentSync': 1}}})
        send({'jsonrpc': '2.0', 'method': 'window/logMessage', 'params': {'type': 3, 'message': 'alpha initialized log'}})
        send({'jsonrpc': '2.0', 'method': 'window/showMessage', 'params': {'type': 2, 'message': 'alpha advisory notice'}})
    elif method == 'textDocument/didOpen':
        uri = msg['params']['textDocument']['uri']
        send({'jsonrpc': '2.0', 'method': 'textDocument/publishDiagnostics', 'params': {'uri': uri, 'version': 1, 'diagnostics': [{'message': 'active diagnostic'}]}})
    elif method == 'textDocument/hover':
        send({'jsonrpc': '2.0', 'id': 900, 'method': 'window/workDoneProgress/create', 'params': {'token': 'idx-1'}})
        _ = read()
        send({'jsonrpc': '2.0', 'method': '$/progress', 'params': {'token': 'idx-1', 'value': {'kind': 'begin', 'title': 'Indexing', 'message': 'scanning workspace'}}})
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'contents': 'hover info'}})
    elif method == 'shutdown':
        log_event(f'shutdown:{os.getpid()}')
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': None})
    elif method == 'exit':
        log_event(f'exit:{os.getpid()}')
        break
"#,
    )
    .unwrap();
    let config = serde_json::json!({"lsp": {"servers": [
        {"name": "alpha", "command": "python3", "args": [script, events], "languages": ["python"], "features": ["diagnostics", "hover"]},
        {"name": "broken", "command": "/nonexistent-outpost-lsp-bin", "args": [], "languages": ["rust"], "features": ["diagnostics"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();
    fs::write(workspace.join("main.py"), "x = 1\n").unwrap();

    let mut client = daemon.stdio();
    client.open(&workspace);
    client.trust();

    // Initially both configured servers are stopped.
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("statuses expected");
    };
    assert_eq!(servers.len(), 2);
    assert_eq!(servers[0].name, "alpha");
    assert_eq!(servers[0].state, LspServerState::Stopped);
    assert_eq!(servers[0].pid, None);
    assert_eq!(servers[1].name, "broken");
    assert_eq!(servers[1].state, LspServerState::Stopped);

    // Explicit Start spawns alpha and retains stderr/logMessage/showMessage + progress.
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "alpha".into(),
        action: LspServerAction::Start,
    }) else {
        panic!("start status expected");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
    let pid1 = servers[0].pid.expect("pid expected");

    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "main.py".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    let _ = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    });
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("statuses expected");
    };
    assert_eq!(
        servers[0].progress.as_deref(),
        Some("Indexing: scanning workspace")
    );

    let Response::LspServerLogEntries { entries, .. } = client.request(Request::LspServerLogs {
        server: "alpha".into(),
        tail: Some(50),
    }) else {
        panic!("logs expected");
    };
    let joined: Vec<String> = entries
        .iter()
        .map(|e| format!("{}:{}:{}", e.source, e.level, e.message))
        .collect();
    assert!(
        joined
            .iter()
            .any(|l| l.contains("stderr:stderr:fake-lsp stderr boot line"))
    );
    assert!(
        joined
            .iter()
            .any(|l| l.contains("logMessage:info:alpha initialized log"))
    );
    assert!(
        joined
            .iter()
            .any(|l| l.contains("showMessage:warning:alpha advisory notice"))
    );

    // Stopping alpha gracefully sends shutdown/exit, clears diagnostics, and prevents poller respawn.
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "alpha".into(),
        action: LspServerAction::Stop,
    }) else {
        panic!("stop status expected");
    };
    assert_eq!(servers[0].state, LspServerState::Stopped);
    assert_eq!(servers[0].pid, None);

    let Response::LspResult {
        servers: diag_servers,
        ..
    } = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Diagnostics,
        position: None,
    })
    else {
        panic!("diagnostics poll expected");
    };
    assert!(diag_servers.is_empty());
    let Response::LspWorkspaceDiagnostics { reports } =
        client.request(Request::LspWorkspaceDiagnostics)
    else {
        panic!("workspace diagnostics expected");
    };
    assert!(reports.is_empty());
    let Response::LspResult {
        servers: hover_stopped,
        ..
    } = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    })
    else {
        panic!("hover result expected");
    };
    assert!(
        hover_stopped[0]
            .error
            .as_deref()
            .unwrap()
            .contains("stopped")
    );

    // Logs remain available after Stop, and Restart launches a fresh PID.
    let Response::LspServerLogEntries {
        entries: stopped_logs,
        ..
    } = client.request(Request::LspServerLogs {
        server: "alpha".into(),
        tail: None,
    })
    else {
        panic!("logs after stop expected");
    };
    assert!(!stopped_logs.is_empty());

    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "alpha".into(),
        action: LspServerAction::Restart,
    }) else {
        panic!("restart expected");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
    let pid2 = servers[0].pid.expect("new pid expected");
    assert_ne!(pid1, pid2);

    // Restart while already running spawns pid3 and gracefully shuts down pid2.
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerControl {
        server: "alpha".into(),
        action: LspServerAction::Restart,
    }) else {
        panic!("second restart expected");
    };
    let pid3 = servers[0].pid.expect("pid3 expected");
    assert_ne!(pid2, pid3);

    let recorded = fs::read_to_string(&events).unwrap();
    assert!(recorded.contains(&format!("shutdown:{pid1}")));
    assert!(recorded.contains(&format!("exit:{pid1}")));
    assert!(recorded.contains(&format!("shutdown:{pid2}")));
    assert!(recorded.contains(&format!("exit:{pid2}")));

    // Starting broken server fails cleanly and persists Error state in LspServerStatus.
    let failed_start = client.request(Request::LspServerControl {
        server: "broken".into(),
        action: LspServerAction::Start,
    });
    assert!(matches!(failed_start, Response::Error { .. }));
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("statuses after broken start expected");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
    assert_eq!(servers[1].state, LspServerState::Error);
    assert!(servers[1].last_error.is_some());
}

#[test]
fn workspace_search_and_quick_open_respect_ignore_and_boundaries() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("vendor")).unwrap();
    fs::create_dir(root.join("target")).unwrap();
    fs::create_dir(root.join(".git")).unwrap();
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    fs::write(root.join("src/alpha.rs"), "hello\nλ needle needle\n").unwrap();
    fs::write(root.join("src/another.rs"), "ordinary\n").unwrap();
    fs::write(root.join("ignored.txt"), "needle\n").unwrap();
    fs::write(root.join("vendor/ignored.rs"), "needle\n").unwrap();
    fs::write(root.join("target/ignored.rs"), "needle\n").unwrap();
    fs::write(root.join(".git/ignored"), "needle\n").unwrap();
    fs::write(root.join("binary"), b"needle\0hidden").unwrap();
    let outside = daemon.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("secret.rs"), "needle\n").unwrap();
    symlink(outside.join("secret.rs"), root.join("external.rs")).unwrap();
    symlink(&outside, root.join("external")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    let Response::QuickOpenResults { paths, truncated } = client.request(Request::QuickOpen {
        query: "ar".into(),
        limit: 20,
    }) else {
        panic!("expected quick open results");
    };
    assert!(paths.contains(&"src/alpha.rs".to_owned()));
    assert!(paths.contains(&"src/another.rs".to_owned()));
    assert!(!truncated);
    let Response::QuickOpenResults { paths, truncated } = client.request(Request::QuickOpen {
        query: "".into(),
        limit: 200,
    }) else {
        panic!("expected quick open results");
    };
    assert!(!truncated);
    assert!(
        !paths
            .iter()
            .any(|path| path.contains("ignored") || path.starts_with("external"))
    );
    assert!(
        matches!(client.request(Request::QuickOpen { query: root.join("src/alpha.rs").to_str().unwrap().into(), limit: 1 }), Response::QuickOpenResults { ref paths, truncated: false } if paths == &["src/alpha.rs"])
    );
    let Response::WorkspaceSearchResults { matches, truncated } =
        client.request(Request::WorkspaceSearch {
            query: "needle".into(),
            limit: 2,
        })
    else {
        panic!("expected search results");
    };
    assert!(!truncated);
    assert_eq!(matches.len(), 2);
    assert_eq!(
        (
            &*matches[0].path,
            matches[0].line,
            matches[0].column,
            &*matches[0].snippet
        ),
        ("src/alpha.rs", 2, 3, "λ needle needle")
    );
    assert_eq!((matches[1].line, matches[1].column), (2, 10));
    assert!(
        matches!(client.request(Request::WorkspaceSearch { query: "needle".into(), limit: 1 }), Response::WorkspaceSearchResults { ref matches, truncated: true } if matches.len() == 1)
    );
    assert!(matches!(
        client.request(Request::WorkspaceSearch {
            query: "".into(),
            limit: 1
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::QuickOpen {
            query: "".into(),
            limit: 0
        }),
        Response::Error { .. }
    ));
}

#[test]
fn workspace_search_query_filters_cancellation_and_replace() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("vendor")).unwrap();
    fs::create_dir(root.join("docs")).unwrap();
    fs::write(root.join(".gitignore"), "ignored.rs\n").unwrap();
    fs::write(root.join("src/alpha.rs"), "λ foo_1 Foo foo_12 foobar\n").unwrap();
    fs::write(root.join("src/beta.rs"), "foo_2 Foo\n").unwrap();
    fs::write(root.join("src/ignored.rs"), "foo_9 Foo\n").unwrap();
    fs::write(root.join("vendor/third.rs"), "foo_3 Foo\n").unwrap();
    fs::write(root.join("docs/guide.md"), "foo_4 Foo\n").unwrap();

    let mut client = daemon.stdio();
    client.open(&root);

    // 1. Open and dirty src/alpha.rs; search sees unsaved buffer content.
    let Response::Buffer { revision, .. } = client.request(Request::BufferOpen {
        path: "src/alpha.rs".into(),
    }) else {
        panic!("expected buffer open");
    };
    let Response::Buffer {
        revision: alpha_rev,
        ..
    } = client.request(Request::BufferEdit {
        path: "src/alpha.rs".into(),
        revision,
        text: "λ foo_1 Foo foo_12 foo_buffer\n".into(),
    })
    else {
        panic!("expected buffer edit");
    };

    // Case-insensitive whole-word search scoped with include/exclude globs.
    let Response::WorkspaceSearchQueryResults {
        matches,
        truncated,
        canceled,
        ..
    } = client.request(Request::WorkspaceSearchQuery {
        search_id: Some("q1".into()),
        query: "foo".into(),
        limit: 50,
        case_sensitive: false,
        whole_word: true,
        regex: false,
        include: vec!["src/**/*.rs".into()],
        exclude: vec!["**/beta.rs".into()],
        respect_ignore: true,
    })
    else {
        panic!("expected workspace search query results");
    };
    assert!(!truncated);
    assert!(!canceled);
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].path, "src/alpha.rs");
    assert_eq!(
        (matches[0].line, matches[0].column, matches[0].match_len),
        (1, 9, 3)
    );
    assert!(matches[0].open_buffer);
    assert!(matches[0].dirty);

    // Regex search with respect_ignore = false finds ignored.rs but respects explicit exclude.
    let Response::WorkspaceSearchQueryResults { matches, .. } =
        client.request(Request::WorkspaceSearchQuery {
            search_id: Some("q2".into()),
            query: r"foo_(\d+)".into(),
            limit: 50,
            case_sensitive: true,
            whole_word: false,
            regex: true,
            include: vec!["*.rs".into()],
            exclude: vec!["vendor/**".into()],
            respect_ignore: false,
        })
    else {
        panic!("expected regex results");
    };
    let paths: Vec<&str> = matches.iter().map(|m| m.path.as_str()).collect();
    assert_eq!(
        paths,
        vec![
            "src/alpha.rs",
            "src/alpha.rs",
            "src/beta.rs",
            "src/ignored.rs"
        ]
    );

    // Invalid regex errors safely.
    assert!(matches!(
        client.request(Request::WorkspaceSearchQuery {
            search_id: None,
            query: "[unclosed".into(),
            limit: 10,
            case_sensitive: true,
            whole_word: false,
            regex: true,
            include: vec![],
            exclude: vec![],
            respect_ignore: true,
        }),
        Response::Error { .. }
    ));

    // Daemon-side cancellation (cancel queued before search executes).
    assert_eq!(
        client.request(Request::WorkspaceSearchCancel {
            search_id: "cancel-me".into(),
        }),
        Response::Ok
    );
    let Response::WorkspaceSearchQueryResults {
        search_id,
        matches,
        truncated,
        canceled,
    } = client.request(Request::WorkspaceSearchQuery {
        search_id: Some("cancel-me".into()),
        query: "foo".into(),
        limit: 50,
        case_sensitive: true,
        whole_word: false,
        regex: false,
        include: vec![],
        exclude: vec![],
        respect_ignore: true,
    })
    else {
        panic!("expected canceled query response");
    };
    assert_eq!(search_id.as_deref(), Some("cancel-me"));
    assert!(canceled);
    assert!(!truncated);
    assert!(matches.is_empty());

    // 2. Replace preview with regex capture groups, partial apply, and conflict checks.
    let Response::WorkspaceReplacePreviewed {
        proposal_id,
        files,
        total_matches,
        truncated,
    } = client.request(Request::WorkspaceReplacePreview {
        query: r"foo_(\d+)".into(),
        replacement: "bar_$1".into(),
        case_sensitive: true,
        whole_word: false,
        regex: true,
        include: vec!["src/*.rs".into()],
        exclude: vec![],
        respect_ignore: true,
        files: None,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
    })
    else {
        panic!("expected replace preview");
    };
    assert!(!truncated);
    assert_eq!(total_matches, 3);
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].path, "src/alpha.rs");
    assert_eq!(files[0].kind, WorkspaceEditKind::Edit);
    assert!(files[0].open_buffer);
    assert!(files[0].dirty_before);
    assert_eq!(files[0].edit_count, 2);
    assert_eq!(files[0].new_text, "λ bar_1 Foo bar_12 foo_buffer\n");
    assert_eq!(files[1].path, "src/beta.rs");
    assert!(!files[1].open_buffer);
    assert_eq!(files[1].new_text, "bar_2 Foo\n");

    // Stale client known revision rejects apply without writing disk files.
    assert!(matches!(
        client.request(Request::WorkspaceReplaceApply {
            proposal_id: proposal_id.clone(),
            known_revisions: vec![BufferRevision {
                path: "src/alpha.rs".into(),
                revision: alpha_rev.saturating_sub(1),
            }],
            files: None,
        }),
        Response::Error { .. }
    ));
    assert_eq!(
        fs::read_to_string(root.join("src/beta.rs")).unwrap(),
        "foo_2 Foo\n"
    );
    assert!(matches!(
        client.request(Request::WorkspaceReplaceApply {
            proposal_id,
            known_revisions: vec![BufferRevision {
                path: "src/alpha.rs".into(),
                revision: alpha_rev,
            }],
            files: None,
        }),
        Response::Error { .. }
    ));

    // Partial selection on a fresh preview applies only src/beta.rs cleanly.
    let Response::WorkspaceReplacePreviewed {
        proposal_id: partial_proposal,
        ..
    } = client.request(Request::WorkspaceReplacePreview {
        query: r"foo_(\d+)".into(),
        replacement: "bar_$1".into(),
        case_sensitive: true,
        whole_word: false,
        regex: true,
        include: vec!["src/*.rs".into()],
        exclude: vec![],
        respect_ignore: true,
        files: None,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
    })
    else {
        panic!("expected partial preview");
    };
    let Response::WorkspaceReplaceApplied {
        applied_files,
        buffers,
        ..
    } = client.request(Request::WorkspaceReplaceApply {
        proposal_id: partial_proposal,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
        files: Some(vec!["src/beta.rs".into()]),
    })
    else {
        panic!("expected partial replace apply");
    };
    assert_eq!(applied_files, vec!["src/beta.rs"]);
    assert!(buffers.is_empty());
    assert_eq!(
        fs::read_to_string(root.join("src/beta.rs")).unwrap(),
        "bar_2 Foo\n"
    );

    // External disk drift prevents apply and keeps open buffer intact.
    let Response::WorkspaceReplacePreviewed {
        proposal_id: drift_proposal,
        files: drift_files,
        ..
    } = client.request(Request::WorkspaceReplacePreview {
        query: "Foo".into(),
        replacement: "Baz".into(),
        case_sensitive: true,
        whole_word: true,
        regex: false,
        include: vec!["src/*.rs".into()],
        exclude: vec![],
        respect_ignore: true,
        files: None,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
    })
    else {
        panic!("expected drift replace preview");
    };
    assert_eq!(drift_files.len(), 2);
    fs::write(root.join("src/beta.rs"), "bar_2 Foo external\n").unwrap();
    assert!(matches!(
        client.request(Request::WorkspaceReplaceApply {
            proposal_id: drift_proposal,
            known_revisions: vec![BufferRevision {
                path: "src/alpha.rs".into(),
                revision: alpha_rev,
            }],
            files: None,
        }),
        Response::Error { .. }
    ));

    // Preview remaining open buffer change + updated beta.rs and apply atomically.
    let Response::WorkspaceReplacePreviewed {
        proposal_id: cancel_id,
        ..
    } = client.request(Request::WorkspaceReplacePreview {
        query: "Foo".into(),
        replacement: "Quux".into(),
        case_sensitive: true,
        whole_word: true,
        regex: false,
        include: vec!["src/*.rs".into()],
        exclude: vec![],
        respect_ignore: true,
        files: None,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
    })
    else {
        panic!("expected cancelable preview");
    };
    assert_eq!(
        client.request(Request::WorkspaceReplaceCancel {
            proposal_id: cancel_id.clone(),
        }),
        Response::Ok
    );
    assert!(matches!(
        client.request(Request::WorkspaceReplaceApply {
            proposal_id: cancel_id,
            known_revisions: vec![],
            files: None,
        }),
        Response::Error { .. }
    ));

    let Response::WorkspaceReplacePreviewed {
        proposal_id: final_id,
        ..
    } = client.request(Request::WorkspaceReplacePreview {
        query: "Foo".into(),
        replacement: "Quux".into(),
        case_sensitive: true,
        whole_word: true,
        regex: false,
        include: vec!["src/*.rs".into()],
        exclude: vec![],
        respect_ignore: true,
        files: None,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
    })
    else {
        panic!("expected final preview");
    };
    let Response::WorkspaceReplaceApplied {
        applied_files,
        buffers,
        ..
    } = client.request(Request::WorkspaceReplaceApply {
        proposal_id: final_id,
        known_revisions: vec![BufferRevision {
            path: "src/alpha.rs".into(),
            revision: alpha_rev,
        }],
        files: None,
    })
    else {
        panic!("expected final apply");
    };
    assert_eq!(applied_files, vec!["src/alpha.rs", "src/beta.rs"]);
    assert_eq!(buffers.len(), 1);
    assert_eq!(buffers[0].path, "src/alpha.rs");
    assert_eq!(buffers[0].text, "λ foo_1 Quux foo_12 foo_buffer\n");
    assert!(buffers[0].dirty);
    assert!(buffers[0].revision > alpha_rev);
    assert_eq!(
        fs::read_to_string(root.join("src/beta.rs")).unwrap(),
        "bar_2 Quux external\n"
    );
}

fn run_git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .current_dir(dir)
        .args(args)
        .status()
        .unwrap();
    assert!(status.success(), "git {:?} failed", args);
}

fn init_git_repo(dir: &Path) {
    run_git(dir, &["init", "-b", "main"]);
    run_git(dir, &["config", "user.name", "Test"]);
    run_git(dir, &["config", "user.email", "test@example.com"]);
}

#[test]
fn git_reports_non_repositories_and_unborn_branches() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&root);

    assert_eq!(
        client.request(Request::GitStatus),
        Response::GitStatus {
            repo: false,
            branch: String::new(),
            entries: vec![],
        }
    );
    assert!(matches!(
        client.request(Request::GitDiff {
            path: "a.txt".into()
        }),
        Response::Error { .. }
    ));

    init_git_repo(&root);
    fs::write(root.join("staged.txt"), "hello\n").unwrap();
    run_git(&root, &["add", "staged.txt"]);

    let Response::GitStatus {
        repo,
        branch,
        entries,
    } = client.request(Request::GitStatus)
    else {
        panic!("expected git status");
    };
    assert!(repo);
    assert_eq!(branch, "main");
    assert_eq!(entries.len(), 1);
    assert_eq!(
        (&*entries[0].path, entries[0].staged, entries[0].unstaged),
        ("staged.txt", 'A', ' ')
    );

    assert_eq!(
        client.request(Request::GitDiff {
            path: "staged.txt".into()
        }),
        Response::GitDiff {
            path: "staged.txt".into(),
            old_text: String::new(),
            new_text: "hello\n".into(),
            old_exists: false,
            new_exists: true,
            binary: false,
            truncated: false,
        }
    );

    assert_eq!(
        client.request(Request::GitRevert {
            path: "staged.txt".into()
        }),
        Response::Ok
    );
    assert!(!root.join("staged.txt").exists());
    assert_eq!(
        client.request(Request::GitStatus),
        Response::GitStatus {
            repo: true,
            branch: "main".into(),
            entries: vec![],
        }
    );
}

#[test]
fn git_status_diff_revert_and_remove_untracked() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    init_git_repo(&root);
    fs::create_dir(root.join("nested")).unwrap();
    fs::write(root.join("tracked.txt"), "base\n").unwrap();
    fs::write(root.join("deleted.txt"), "gone\n").unwrap();
    fs::write(root.join("renamed.txt"), "before\n").unwrap();
    fs::write(root.join("nested/sub.txt"), "sub\n").unwrap();
    fs::write(root.join("binary.bin"), [0, 1, 2]).unwrap();
    fs::write(root.join(":(glob)lit.txt"), "literal\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial"]);

    fs::write(root.join("tracked.txt"), "staged\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    fs::write(root.join("tracked.txt"), "unstaged\n").unwrap();
    fs::remove_file(root.join("deleted.txt")).unwrap();
    run_git(&root, &["mv", "renamed.txt", "moved.txt"]);
    fs::write(root.join("moved.txt"), "after\n").unwrap();
    fs::write(root.join("nested/sub.txt"), "sub changed\n").unwrap();
    fs::write(root.join("binary.bin"), [0, 9, 8]).unwrap();
    fs::write(root.join(":(glob)lit.txt"), "literal edited\n").unwrap();
    fs::write(root.join("added.txt"), "new tracked\n").unwrap();
    run_git(&root, &["add", "added.txt"]);
    fs::write(root.join("untracked.txt"), "fresh\n").unwrap();

    let outside = daemon.temp.path().join("outside");
    fs::write(&outside, "secret outside").unwrap();
    symlink(&outside, root.join("link")).unwrap();

    let mut client = daemon.stdio();
    client.open(&root);

    let Response::GitStatus {
        repo,
        branch,
        entries,
    } = client.request(Request::GitStatus)
    else {
        panic!("expected git status");
    };
    assert!(repo);
    assert_eq!(branch, "main");
    let find = |path: &str| entries.iter().find(|entry| entry.path == path).unwrap();
    assert_eq!(
        (find("tracked.txt").staged, find("tracked.txt").unstaged),
        ('M', 'M')
    );
    assert_eq!(
        (find("deleted.txt").staged, find("deleted.txt").unstaged),
        (' ', 'D')
    );
    assert_eq!(
        (
            find("moved.txt").staged,
            find("moved.txt").unstaged,
            find("moved.txt").original_path.as_deref()
        ),
        ('R', 'M', Some("renamed.txt"))
    );
    assert_eq!(
        (find("added.txt").staged, find("added.txt").unstaged),
        ('A', ' ')
    );
    assert_eq!(
        (find("untracked.txt").staged, find("untracked.txt").unstaged),
        ('?', '?')
    );

    assert_eq!(
        client.request(Request::GitDiff {
            path: "tracked.txt".into()
        }),
        Response::GitDiff {
            path: "tracked.txt".into(),
            old_text: "base\n".into(),
            new_text: "unstaged\n".into(),
            old_exists: true,
            new_exists: true,
            binary: false,
            truncated: false,
        }
    );
    assert_eq!(
        client.request(Request::GitDiff {
            path: "deleted.txt".into()
        }),
        Response::GitDiff {
            path: "deleted.txt".into(),
            old_text: "gone\n".into(),
            new_text: String::new(),
            old_exists: true,
            new_exists: false,
            binary: false,
            truncated: false,
        }
    );
    assert_eq!(
        client.request(Request::GitDiff {
            path: "moved.txt".into()
        }),
        Response::GitDiff {
            path: "moved.txt".into(),
            old_text: "before\n".into(),
            new_text: "after\n".into(),
            old_exists: true,
            new_exists: true,
            binary: false,
            truncated: false,
        }
    );
    assert_eq!(
        client.request(Request::GitDiff {
            path: "untracked.txt".into()
        }),
        Response::GitDiff {
            path: "untracked.txt".into(),
            old_text: String::new(),
            new_text: "fresh\n".into(),
            old_exists: false,
            new_exists: true,
            binary: false,
            truncated: false,
        }
    );
    assert_eq!(
        client.request(Request::GitDiff {
            path: "binary.bin".into()
        }),
        Response::GitDiff {
            path: "binary.bin".into(),
            old_text: String::new(),
            new_text: String::new(),
            old_exists: true,
            new_exists: true,
            binary: true,
            truncated: false,
        }
    );
    assert!(matches!(
        client.request(Request::GitDiff {
            path: ":(glob)lit.txt".into()
        }),
        Response::GitDiff { ref old_text, ref new_text, .. } if old_text == "literal\n" && new_text == "literal edited\n"
    ));
    let Response::GitDiff { new_text, .. } = client.request(Request::GitDiff {
        path: "link".into(),
    }) else {
        panic!("expected link diff");
    };
    assert!(!new_text.contains("secret outside"));

    for bad in ["untracked.txt", "../outside", "/etc/passwd", "."] {
        assert!(matches!(
            client.request(Request::GitRevert { path: bad.into() }),
            Response::Error { .. }
        ));
    }
    for path in [
        "tracked.txt",
        "deleted.txt",
        "moved.txt",
        "added.txt",
        ":(glob)lit.txt",
    ] {
        assert_eq!(
            client.request(Request::GitRevert { path: path.into() }),
            Response::Ok,
            "failed to revert {path}"
        );
    }
    assert_eq!(
        fs::read_to_string(root.join("tracked.txt")).unwrap(),
        "base\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("deleted.txt")).unwrap(),
        "gone\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("renamed.txt")).unwrap(),
        "before\n"
    );
    assert!(!root.join("moved.txt").exists());
    assert!(!root.join("added.txt").exists());
    assert_eq!(
        fs::read_to_string(root.join(":(glob)lit.txt")).unwrap(),
        "literal\n"
    );

    for bad in ["nested/sub.txt", "nested", "../outside", "."] {
        assert!(matches!(
            client.request(Request::GitRemoveUntracked { path: bad.into() }),
            Response::Error { .. }
        ));
    }
    assert_eq!(
        client.request(Request::GitRemoveUntracked {
            path: "untracked.txt".into()
        }),
        Response::Ok
    );
    assert!(!root.join("untracked.txt").exists());
    assert_eq!(
        client.request(Request::GitRemoveUntracked {
            path: "link".into()
        }),
        Response::Ok
    );
    assert!(!root.join("link").exists());
    assert_eq!(fs::read_to_string(&outside).unwrap(), "secret outside");
}

#[test]
fn git_stage_unstage_commit_and_subdirectory_scoping() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    init_git_repo(&root);
    fs::create_dir(root.join("sub")).unwrap();
    fs::write(root.join("outside.txt"), "one\n").unwrap();
    fs::write(root.join("sub/inside.txt"), "two\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "init"]);

    fs::write(root.join("outside.txt"), "one edited\n").unwrap();
    fs::write(root.join("sub/inside.txt"), "two edited\n").unwrap();
    run_git(&root, &["mv", "outside.txt", "outside-moved.txt"]);

    let mut root_client = daemon.stdio();
    root_client.open(&root);
    assert_eq!(
        root_client.request(Request::GitUnstage {
            path: "outside-moved.txt".into()
        }),
        Response::Ok
    );
    let Response::GitStatus { entries, .. } = root_client.request(Request::GitStatus) else {
        panic!("expected status");
    };
    assert!(
        entries
            .iter()
            .any(|entry| entry.path == "outside.txt" && entry.unstaged == 'D')
    );
    assert!(
        entries
            .iter()
            .any(|entry| entry.path == "outside-moved.txt" && entry.staged == '?')
    );

    assert_eq!(
        root_client.request(Request::GitStage {
            path: "sub/inside.txt".into()
        }),
        Response::Ok
    );
    assert_eq!(
        root_client.request(Request::GitCommit {
            message: "update inside".into()
        }),
        Response::Ok
    );

    fs::write(root.join("sub/inside.txt"), "two again\n").unwrap();
    let mut sub_client = daemon.stdio();
    sub_client.open(&root.join("sub"));
    let Response::GitStatus { entries, .. } = sub_client.request(Request::GitStatus) else {
        panic!("expected sub status");
    };
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].path, "inside.txt");
    assert_eq!(
        sub_client.request(Request::GitDiff {
            path: "inside.txt".into()
        }),
        Response::GitDiff {
            path: "inside.txt".into(),
            old_text: "two edited\n".into(),
            new_text: "two again\n".into(),
            old_exists: true,
            new_exists: true,
            binary: false,
            truncated: false,
        }
    );
    assert!(matches!(
        sub_client.request(Request::GitCommit {
            message: "blocked".into()
        }),
        Response::Error { .. }
    ));
    assert_eq!(
        sub_client.request(Request::GitRevert {
            path: "inside.txt".into()
        }),
        Response::Ok
    );
    assert_eq!(
        fs::read_to_string(root.join("sub/inside.txt")).unwrap(),
        "two edited\n"
    );
}

#[test]
fn git_pull_and_push_sync_with_remote_repository() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let bare = daemon.temp.path().join("origin.git");
    let peer = daemon.temp.path().join("peer");

    let run_git = |cwd: &Path, args: &[&str]| {
        let output = Command::new("git")
            .current_dir(cwd)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        output
    };

    // Non-repo fails cleanly for both pull and push.
    let mut non_repo = daemon.stdio();
    non_repo.open(&root);
    assert!(matches!(
        non_repo.request(Request::GitPull),
        Response::Error { .. }
    ));
    assert!(matches!(
        non_repo.request(Request::GitPush),
        Response::Error { .. }
    ));

    run_git(
        daemon.temp.path(),
        &["init", "--bare", "-b", "main", bare.to_str().unwrap()],
    );
    run_git(&root, &["init", "-b", "main"]);
    run_git(&root, &["config", "user.name", "Outpost"]);
    run_git(&root, &["config", "user.email", "outpost@example.com"]);
    fs::create_dir(root.join("sub")).unwrap();
    fs::write(root.join("sub/base.txt"), "base\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial"]);
    run_git(&root, &["remote", "add", "origin", bare.to_str().unwrap()]);
    run_git(&root, &["push", "-u", "origin", "main"]);

    // Peer pushes a new commit upstream, and daemon GitPull fetches and merges it non-interactively.
    run_git(
        daemon.temp.path(),
        &[
            "clone",
            "-b",
            "main",
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    run_git(&peer, &["config", "user.name", "Peer"]);
    run_git(&peer, &["config", "user.email", "peer@example.com"]);
    fs::write(peer.join("from_remote.txt"), "hello remote\n").unwrap();
    run_git(&peer, &["add", "from_remote.txt"]);
    run_git(&peer, &["commit", "-m", "remote commit"]);
    run_git(&peer, &["push", "origin", "main"]);

    let mut client = daemon.stdio();
    client.open(&root);
    let Response::GitOp { summary } = client.request(Request::GitPull) else {
        panic!("expected git pull summary");
    };
    assert!(!summary.is_empty());
    assert_eq!(
        fs::read_to_string(root.join("from_remote.txt")).unwrap(),
        "hello remote\n"
    );

    // Stage, commit, and push a new local commit back to origin via daemon GitPush.
    fs::write(root.join("local.txt"), "hello local\n").unwrap();
    assert_eq!(
        client.request(Request::GitStage {
            path: "local.txt".into()
        }),
        Response::Ok
    );
    assert_eq!(
        client.request(Request::GitCommit {
            message: "local commit".into()
        }),
        Response::Ok
    );
    assert!(matches!(
        client.request(Request::GitPush),
        Response::GitOp { .. }
    ));
    let bare_log = run_git(&bare, &["log", "-n", "1", "--format=%s", "main"]);
    assert_eq!(
        String::from_utf8_lossy(&bare_log.stdout).trim(),
        "local commit"
    );

    // Subdirectory workspaces reject repository-wide pull/push cleanly.
    let mut sub = daemon.stdio();
    sub.open(&root.join("sub"));
    assert!(matches!(
        sub.request(Request::GitPull),
        Response::Error { .. }
    ));
    assert!(matches!(
        sub.request(Request::GitPush),
        Response::Error { .. }
    ));
}

#[test]
fn git_history_diff_between_and_hunk_actions() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    init_git_repo(&root);
    fs::create_dir(root.join("sub")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);

    // Unborn repository returns empty log cleanly and rejects invalid commit ref.
    assert_eq!(
        client.request(Request::GitLog {
            path: None,
            limit: Some(10),
        }),
        Response::GitLog {
            entries: vec![],
            has_more: false,
        }
    );
    assert!(matches!(
        client.request(Request::GitCommitShow { rev: "HEAD".into() }),
        Response::Error { .. }
    ));

    // Commit 1 (root commit): add alpha.txt & sub/nested.txt.
    let base_text: String = (1..=20).map(|i| format!("line {i}\n")).collect();
    fs::write(root.join("alpha.txt"), &base_text).unwrap();
    fs::write(root.join("sub/nested.txt"), "one\ntwo\nthree\nfour\nfive\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial commit"]);

    // Commit 2: rename alpha.txt -> beta.txt and append.
    run_git(&root, &["mv", "alpha.txt", "beta.txt"]);
    let mut c2_text = base_text.clone();
    c2_text.push_str("line 21\n");
    fs::write(root.join("beta.txt"), &c2_text).unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "rename to beta"]);

    // Repo log pagination and per-file rename-following history.
    let Response::GitLog { entries, has_more } = client.request(Request::GitLog {
        path: None,
        limit: Some(1),
    }) else {
        panic!("expected paged git log");
    };
    assert_eq!(entries.len(), 1);
    assert!(has_more);
    assert_eq!(entries[0].summary, "rename to beta");
    let head_sha = entries[0].sha.clone();

    let Response::GitLog {
        entries: file_log,
        has_more: file_more,
    } = client.request(Request::GitLog {
        path: Some("beta.txt".into()),
        limit: None,
    })
    else {
        panic!("expected file log");
    };
    assert!(!file_more);
    assert_eq!(file_log.len(), 2);
    assert_eq!(file_log[0].summary, "rename to beta");
    assert_eq!(file_log[1].summary, "initial commit");
    let root_sha = file_log[1].sha.clone();

    // Commit show and root-parent diff work cleanly.
    let Response::GitCommitDetails { commit, files, .. } = client.request(Request::GitCommitShow {
        rev: head_sha.clone(),
    }) else {
        panic!("expected commit details");
    };
    assert_eq!(commit.sha, head_sha);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].status, "R");
    assert_eq!(files[0].path, "beta.txt");
    assert_eq!(files[0].original_path.as_deref(), Some("alpha.txt"));

    let Response::GitDiff {
        old_exists,
        new_exists,
        old_text,
        new_text,
        ..
    } = client.request(Request::GitDiffBetween {
        path: "beta.txt".into(),
        base: Some(GitDiffRef::Commit {
            rev: format!("{head_sha}^"),
        }),
        target: Some(GitDiffRef::Commit {
            rev: head_sha.clone(),
        }),
        context_path: files[0].original_path.clone(),
    })
    else {
        panic!("expected rename commit diff");
    };
    assert!(old_exists && new_exists);
    assert_eq!(old_text, base_text);
    assert_eq!(new_text, c2_text);

    // Root commit parent resolves as absent cleanly.
    let Response::GitDiff {
        old_exists,
        new_exists,
        ..
    } = client.request(Request::GitDiffBetween {
        path: "alpha.txt".into(),
        base: Some(GitDiffRef::Commit {
            rev: format!("{root_sha}^"),
        }),
        target: Some(GitDiffRef::Commit { rev: root_sha }),
        context_path: None,
    })
    else {
        panic!("expected root commit diff");
    };
    assert!(!old_exists && new_exists);

    // Create two separated hunks in beta.txt (line 2 and line 19).
    let mut modified_lines: Vec<String> = c2_text.lines().map(str::to_owned).collect();
    modified_lines[1] = "line 2 edited".into();
    modified_lines[18] = "line 19 edited".into();
    let modified = modified_lines.join("\n") + "\n";
    fs::write(root.join("beta.txt"), &modified).unwrap();

    // Stage ONLY hunk 1 (zero-context patch supported too).
    let hunk1_patch = "--- a/beta.txt\n+++ b/beta.txt\n@@ -2,1 +2,1 @@\n-line 2\n+line 2 edited\n";
    let hunk2_patch =
        "--- a/beta.txt\n+++ b/beta.txt\n@@ -19,1 +19,1 @@\n-line 19\n+line 19 edited\n";
    assert_eq!(
        client.request(Request::GitApplyHunk {
            path: "beta.txt".into(),
            patch: hunk1_patch.into(),
            action: GitHunkAction::Stage,
        }),
        Response::Ok
    );

    // HEAD -> Index contains ONLY hunk 1; Index -> Worktree contains ONLY hunk 2.
    let Response::GitDiff {
        old_text: head_side,
        new_text: idx_side,
        ..
    } = client.request(Request::GitDiffBetween {
        path: "beta.txt".into(),
        base: Some(GitDiffRef::Commit { rev: "HEAD".into() }),
        target: Some(GitDiffRef::Index),
        context_path: None,
    })
    else {
        panic!("expected staged diff");
    };
    assert!(head_side.contains("\nline 2\n"));
    assert!(idx_side.contains("\nline 2 edited\n"));
    assert!(idx_side.contains("\nline 19\n"));

    let Response::GitDiff {
        old_text: idx_side2,
        new_text: wt_side,
        ..
    } = client.request(Request::GitDiffBetween {
        path: "beta.txt".into(),
        base: Some(GitDiffRef::Index),
        target: Some(GitDiffRef::Worktree),
        context_path: None,
    })
    else {
        panic!("expected unstaged diff");
    };
    assert!(idx_side2.contains("\nline 2 edited\n"));
    assert!(wt_side.contains("\nline 19 edited\n"));

    // Reject mismatching or multi-file patch injection.
    assert!(matches!(
        client.request(Request::GitApplyHunk {
            path: "beta.txt".into(),
            patch: "--- a/other.txt\n+++ b/other.txt\n@@ -1 +1 @@\n-a\n+b\n".into(),
            action: GitHunkAction::Stage,
        }),
        Response::Error { .. }
    ));

    // Unstage hunk 1, then revert ONLY hunk 2 in worktree while keeping hunk 1 unstaged.
    assert_eq!(
        client.request(Request::GitApplyHunk {
            path: "beta.txt".into(),
            patch: hunk1_patch.into(),
            action: GitHunkAction::Unstage,
        }),
        Response::Ok
    );
    assert_eq!(
        client.request(Request::GitApplyHunk {
            path: "beta.txt".into(),
            patch: hunk2_patch.into(),
            action: GitHunkAction::Revert,
        }),
        Response::Ok
    );
    let after_revert = fs::read_to_string(root.join("beta.txt")).unwrap();
    assert!(after_revert.contains("\nline 2 edited\n"));
    assert!(after_revert.contains("\nline 19\n"));
    assert!(!after_revert.contains("line 19 edited"));

    // Subdirectory workspace handles history, commit show, and hunk apply with ws-relative path.
    fs::write(
        root.join("sub/nested.txt"),
        "one changed\ntwo\nthree\nfour\nfive\n",
    )
    .unwrap();
    let mut sub = daemon.stdio();
    sub.open(&root.join("sub"));
    let Response::GitLog {
        entries: sub_log, ..
    } = sub.request(Request::GitLog {
        path: Some("nested.txt".into()),
        limit: Some(10),
    })
    else {
        panic!("expected sub log");
    };
    assert_eq!(sub_log.len(), 1);
    let sub_patch = "--- a/nested.txt\n+++ b/nested.txt\n@@ -1,1 +1,1 @@\n-one\n+one changed\n";
    assert_eq!(
        sub.request(Request::GitApplyHunk {
            path: "nested.txt".into(),
            patch: sub_patch.into(),
            action: GitHunkAction::Stage,
        }),
        Response::Ok
    );
    let Response::GitStatus {
        entries: sub_status,
        ..
    } = sub.request(Request::GitStatus)
    else {
        panic!("expected sub status");
    };
    assert_eq!(
        sub_status
            .iter()
            .find(|e| e.path == "nested.txt")
            .unwrap()
            .staged,
        'M'
    );
}

#[test]
fn git_conflict_stages_exposes_base_current_and_incoming() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    init_git_repo(&root);
    fs::write(root.join("conflict.txt"), "line 1\nbase\nline 3\n").unwrap();
    fs::write(root.join("clean.txt"), "clean\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "base commit"]);

    run_git(&root, &["checkout", "-b", "feature"]);
    fs::write(root.join("conflict.txt"), "line 1\nincoming\nline 3\n").unwrap();
    run_git(&root, &["commit", "-am", "incoming change"]);

    run_git(&root, &["checkout", "main"]);
    fs::write(root.join("conflict.txt"), "line 1\ncurrent\nline 3\n").unwrap();
    run_git(&root, &["commit", "-am", "current change"]);

    // Intentionally trigger merge conflict.
    let merge = Command::new("git")
        .current_dir(&root)
        .args(["merge", "feature"])
        .output()
        .unwrap();
    assert!(!merge.status.success());

    let mut client = daemon.stdio();
    client.open(&root);

    let Response::GitConflictContents {
        path,
        conflicted,
        base,
        current,
        incoming,
        binary,
        truncated,
    } = client.request(Request::GitConflictStages {
        path: "conflict.txt".into(),
    })
    else {
        panic!("expected conflict contents");
    };
    assert_eq!(path, "conflict.txt");
    assert!(conflicted);
    assert!(!binary);
    assert!(!truncated);
    assert_eq!(base.as_deref(), Some("line 1\nbase\nline 3\n"));
    assert_eq!(current.as_deref(), Some("line 1\ncurrent\nline 3\n"));
    assert_eq!(incoming.as_deref(), Some("line 1\nincoming\nline 3\n"));

    let Response::GitConflictContents {
        conflicted: clean_conflicted,
        base: clean_base,
        ..
    } = client.request(Request::GitConflictStages {
        path: "clean.txt".into(),
    })
    else {
        panic!("expected non-conflict contents");
    };
    assert!(!clean_conflicted);
    assert_eq!(clean_base, None);
}

#[test]
fn daemon_configuration_update_and_reload_without_restart() {
    let temp = support::folder();
    let shell_one = temp.path().join("shell-one.sh");
    let shell_two = temp.path().join("shell-two.sh");
    fs::write(&shell_one, "#!/bin/sh\nprintf 'SHELL_ONE:%s\\n' \"$1\"\n").unwrap();
    fs::write(&shell_two, "#!/bin/sh\nprintf 'SHELL_TWO:%s\\n' \"$1\"\n").unwrap();
    fs::set_permissions(&shell_one, fs::Permissions::from_mode(0o700)).unwrap();
    fs::set_permissions(&shell_two, fs::Permissions::from_mode(0o700)).unwrap();

    let daemon = Daemon::start_with_config(temp, serde_json::json!({}));
    let config_path = daemon.temp.path().join("config.json");
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    assert_eq!(
        client.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );

    let Response::DaemonConfig { path, json } = client.request(Request::DaemonConfig) else {
        panic!("expected daemon config");
    };
    assert_eq!(path.as_deref(), config_path.to_str());
    assert_eq!(json, "{}");

    // Invalid config is rejected without altering the live configuration.
    assert!(matches!(
        client.request(Request::DaemonConfigUpdate { json: "[]".into() }),
        Response::Error { .. }
    ));

    let first_cfg = serde_json::json!({
        "terminal": { "shell": shell_one, "args": ["arg1"] }
    })
    .to_string();
    let Response::DaemonConfig { json, .. } = client.request(Request::DaemonConfigUpdate {
        json: first_cfg.clone(),
    }) else {
        panic!("expected updated daemon config");
    };
    assert_eq!(json, first_cfg);
    assert_eq!(fs::read_to_string(&config_path).unwrap(), first_cfg);

    assert_eq!(
        client.request(Request::Open {
            path: workspace.to_str().unwrap().into()
        }),
        Response::Opened {
            root: workspace.to_str().unwrap().into()
        }
    );
    let Response::TerminalSpawned { id: first_id, .. } =
        client.request(Request::TerminalSpawn { rows: 24, cols: 80 })
    else {
        panic!("expected first terminal");
    };
    let mut first_out = String::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let Response::TerminalOutput { data, eof, .. } =
            client.request(Request::TerminalRead { id: first_id })
        else {
            panic!("expected terminal output");
        };
        first_out.push_str(&String::from_utf8_lossy(&data));
        if first_out.contains("SHELL_ONE:arg1") && eof {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(
        first_out.contains("SHELL_ONE:arg1"),
        "expected SHELL_ONE output, got {first_out:?}"
    );

    // Edit config on disk directly and reload without restarting outpostd.
    let second_cfg = serde_json::json!({
        "terminal": { "shell": shell_two, "args": ["arg2"] }
    })
    .to_string();
    fs::write(&config_path, &second_cfg).unwrap();
    let Response::DaemonConfig { json, .. } = client.request(Request::DaemonReload) else {
        panic!("expected reloaded daemon config");
    };
    assert_eq!(json, second_cfg);

    // Invalid config on disk causes reload to fail while keeping the previous config active.
    fs::write(&config_path, "{not-valid-json").unwrap();
    assert!(matches!(
        client.request(Request::DaemonReload),
        Response::Error { .. }
    ));
    let Response::DaemonConfig { json, .. } = client.request(Request::DaemonConfig) else {
        panic!("expected daemon config after failed reload");
    };
    assert_eq!(json, second_cfg);

    let Response::TerminalSpawned { id: second_id, .. } =
        client.request(Request::TerminalSpawn { rows: 24, cols: 80 })
    else {
        panic!("expected second terminal");
    };
    let mut second_out = String::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let Response::TerminalOutput { data, eof, .. } =
            client.request(Request::TerminalRead { id: second_id })
        else {
            panic!("expected terminal output");
        };
        second_out.push_str(&String::from_utf8_lossy(&data));
        if second_out.contains("SHELL_TWO:arg2") && eof {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(
        second_out.contains("SHELL_TWO:arg2"),
        "expected SHELL_TWO output, got {second_out:?}"
    );
}

#[test]
fn daemon_reload_restarts_changed_language_servers() {
    let temp = support::folder();
    let script = temp.path().join("lsp.py");
    fs::write(
        &script,
        r#"import json, sys
tag = sys.argv[1]
def read():
    length = None
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b'\r\n', b'\n'):
            break
        name, _, value = line.decode().partition(':')
        if name.lower() == 'content-length':
            length = int(value.strip())
    return json.loads(sys.stdin.buffer.read(length))
def send(msg):
    body = json.dumps(msg).encode()
    sys.stdout.buffer.write(f'Content-Length: {len(body)}\r\n\r\n'.encode() + body)
    sys.stdout.buffer.flush()
while True:
    msg = read()
    if msg is None:
        break
    method = msg.get('method')
    if method == 'initialize':
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'capabilities': {'textDocumentSync': 1}}})
    elif method == 'textDocument/hover':
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': {'tag': tag}})
"#,
    )
    .unwrap();

    let cfg_v1 = serde_json::json!({"lsp": {"servers": [
        {"name": "fake", "command": "python3", "args": [&script, "v1"], "languages": ["python"], "features": ["hover"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, cfg_v1);
    let workspace = daemon.workspace();
    fs::write(workspace.join("main.py"), "x = 1\n").unwrap();

    let mut client = daemon.stdio();
    client.open(&workspace);
    client.trust();
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "main.py".into()
        }),
        Response::Buffer { revision: 0, .. }
    ));
    let Response::LspResult { servers, .. } = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    }) else {
        panic!("expected LSP v1 result");
    };
    assert_eq!(servers[0].result.as_ref().unwrap()["tag"], "v1");

    let cfg_v2 = serde_json::json!({"lsp": {"servers": [
        {"name": "fake", "command": "python3", "args": [&script, "v2"], "languages": ["python"], "features": ["hover"]}
    ]}})
    .to_string();
    assert!(matches!(
        client.request(Request::DaemonConfigUpdate { json: cfg_v2 }),
        Response::DaemonConfig { .. }
    ));
    let Response::LspResult { servers, .. } = client.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision: 0,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    }) else {
        panic!("expected LSP v2 result");
    };
    assert_eq!(servers[0].result.as_ref().unwrap()["tag"], "v2");
}

#[test]
fn workspace_configuration_roundtrip_and_safety() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    let mut client = daemon.stdio();
    assert_eq!(
        client.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );

    assert!(matches!(
        client.request(Request::WorkspaceConfig),
        Response::Error { .. }
    ));
    assert_eq!(
        client.request(Request::Open {
            path: root.to_str().unwrap().into()
        }),
        Response::Opened {
            root: root.to_str().unwrap().into()
        }
    );

    let Response::WorkspaceConfig { path, json } = client.request(Request::WorkspaceConfig) else {
        panic!("expected empty workspace config");
    };
    assert!(path.ends_with(".outpost/settings.json"));
    assert_eq!(json, "{}");

    for unsafe_json in [
        r#"{"lsp":{"servers":[]}}"#,
        r#"{"terminal":{"shell":"/bin/sh"}}"#,
        r#"{"terminal":{"args":["-c"]}}"#,
        r#"{"editor":{"fontSize":100}}"#,
    ] {
        assert!(matches!(
            client.request(Request::WorkspaceConfigUpdate {
                json: unsafe_json.into()
            }),
            Response::Error { .. }
        ));
    }

    let valid = r#"{"editor":{"fontSize":15,"wordWrap":true},"explorer":{"hiddenPatterns":[".git","target"]}}"#;
    let Response::WorkspaceConfig { json, .. } =
        client.request(Request::WorkspaceConfigUpdate { json: valid.into() })
    else {
        panic!("expected saved workspace config");
    };
    assert_eq!(json, valid);
    assert_eq!(
        fs::read_to_string(root.join(".outpost/settings.json")).unwrap(),
        valid
    );

    let outside = daemon.temp.path().join("outside.json");
    fs::write(&outside, r#"{"editor":{"fontSize":12}}"#).unwrap();
    fs::remove_file(root.join(".outpost/settings.json")).unwrap();
    symlink(&outside, root.join(".outpost/settings.json")).unwrap();
    assert!(matches!(
        client.request(Request::WorkspaceConfig),
        Response::Error { .. }
    ));
}

#[test]
fn the_folder_that_the_window_made_first_is_closed_to_others() {
    let temp = support::folder();
    let state = temp.path().join("state/outpost");
    fs::create_dir_all(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o755)).unwrap();
    let _daemon = Daemon::start_with_config(temp, serde_json::json!({}));
    let mode = fs::metadata(&state).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
}

#[test]
fn daemon_status_reports_metadata_and_stop_shuts_down_cleanly() {
    let mut daemon = Daemon::start(None);
    let expected_pid = daemon.process.id();
    let expected_config = daemon.temp.path().join("config.json");

    let mut client1 = daemon.stdio();
    assert_eq!(
        client1.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );
    let mut client2 = daemon.stdio();
    assert_eq!(
        client2.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );

    let Response::DaemonStatus {
        pid,
        version,
        protocol_version,
        active_sessions,
        config_path,
        ..
    } = client1.request(Request::DaemonStatus)
    else {
        panic!("expected daemon status");
    };
    assert_eq!(pid, expected_pid);
    assert_eq!(version, env!("CARGO_PKG_VERSION"));
    assert_eq!(protocol_version, VERSION);
    assert_eq!(active_sessions, 2);
    assert_eq!(config_path.as_deref(), expected_config.to_str());

    drop(client2);
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if let Response::DaemonStatus {
            active_sessions: 1, ..
        } = client1.request(Request::DaemonStatus)
        {
            break;
        }
        assert!(Instant::now() < deadline, "session count did not drop to 1");
        thread::sleep(Duration::from_millis(10));
    }

    assert_eq!(client1.request(Request::DaemonStop), Response::Ok);
    let status = daemon.process.wait().unwrap();
    assert!(status.success(), "daemon did not exit cleanly: {status}");
    assert!(
        !daemon.socket().exists(),
        "socket should be unlinked on stop"
    );
    let memory = fs::read_to_string(daemon.temp.path().join("run/memory.log")).unwrap();
    let peak = memory_mib(&memory, "peak_mib");
    let average = memory_mib(&memory, "average_mib");
    let samples = memory_mib(&memory, "samples");
    assert!(peak > 0.0, "{memory}");
    assert!(average > 0.0 && average <= peak, "{memory}");
    assert!(samples >= 1.0, "{memory}");
}

fn memory_mib(line: &str, key: &str) -> f64 {
    let prefix = format!("{key}=");
    line.split_whitespace()
        .find_map(|item| item.strip_prefix(&prefix))
        .unwrap_or_else(|| panic!("missing {key} in {line}"))
        .parse()
        .unwrap()
}

#[test]
fn socket_daemon_stop_waits_for_lock_release_and_allows_clean_restart() {
    let mut daemon = Daemon::start(None);
    let first_pid = daemon.process.id();
    let runtime_dir = daemon.temp.path().join("run");

    let mut sock = UnixStream::connect(daemon.socket()).unwrap();
    write_frame(&mut sock, &Request::Hello { version: VERSION }).unwrap();
    assert_eq!(
        read_frame::<Response>(&mut sock).unwrap(),
        Some(Response::Hello { version: VERSION })
    );

    write_frame(&mut sock, &Request::DaemonStatus).unwrap();
    let Some(Response::DaemonStatus { pid, .. }) = read_frame(&mut sock).unwrap() else {
        panic!("expected daemon status over unix socket");
    };
    assert_eq!(pid, first_pid);

    write_frame(&mut sock, &Request::DaemonStop).unwrap();
    assert_eq!(read_frame(&mut sock).unwrap(), Some(Response::Ok));
    drop(sock);

    outpost_protocol::local::wait_until_stopped_in(&runtime_dir).unwrap();
    let status = daemon.process.wait().unwrap();
    assert!(status.success());

    // Restarting immediately after wait_until_stopped_in binds cleanly with a new PID.
    daemon.process = Daemon::command(daemon.temp.path())
        .arg("--socket")
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut restarted = loop {
        match UnixStream::connect(daemon.socket()) {
            Ok(stream) => break stream,
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Err(error) => panic!("restarted daemon did not bind socket: {error}"),
        }
    };
    write_frame(&mut restarted, &Request::Hello { version: VERSION }).unwrap();
    assert_eq!(
        read_frame::<Response>(&mut restarted).unwrap(),
        Some(Response::Hello { version: VERSION })
    );
    write_frame(&mut restarted, &Request::DaemonStatus).unwrap();
    let Some(Response::DaemonStatus {
        pid: restarted_pid,
        active_sessions,
        ..
    }) = read_frame(&mut restarted).unwrap()
    else {
        panic!("expected status after restart");
    };
    assert_ne!(restarted_pid, first_pid);
    assert_eq!(active_sessions, 1);

    write_frame(&mut restarted, &Request::DaemonStop).unwrap();
    assert_eq!(read_frame(&mut restarted).unwrap(), Some(Response::Ok));
    let _ = daemon.process.wait();
}

#[test]
fn explorer_rename_and_delete_respect_workspace_and_drafts() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::create_dir(root.join("dir")).unwrap();
    fs::write(root.join("dir/file.txt"), "old").unwrap();
    fs::write(root.join("occupied.txt"), "keep").unwrap();
    let outside = daemon.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("safe.txt"), "safe").unwrap();
    symlink(&outside, root.join("link")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    assert!(matches!(
        client.request(Request::ExplorerRename {
            from: "dir/file.txt".into(),
            to: "occupied.txt".into(),
            overwrite: false,
        }),
        Response::Error { .. }
    ));
    assert_eq!(
        fs::read_to_string(root.join("occupied.txt")).unwrap(),
        "keep"
    );
    fs::write(root.join("source.txt"), "new").unwrap();
    assert_eq!(
        client.request(Request::ExplorerRename {
            from: "source.txt".into(),
            to: "occupied.txt".into(),
            overwrite: true,
        }),
        Response::Ok
    );
    assert_eq!(
        fs::read_to_string(root.join("occupied.txt")).unwrap(),
        "new"
    );
    assert!(matches!(
        client.request(Request::ExplorerDelete {
            path: "../outside/safe.txt".into()
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::ExplorerDelete {
            path: "link/safe.txt".into()
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "dir/file.txt".into()
        }),
        Response::Buffer { .. }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "dir/file.txt".into(),
            revision: 0,
            text: "draft".into()
        }),
        Response::Buffer { .. }
    ));
    assert!(matches!(
        client.request(Request::ExplorerDelete { path: "dir".into() }),
        Response::Error { .. }
    ));
    assert_eq!(
        client.request(Request::ExplorerRename {
            from: "dir".into(),
            to: "moved".into(),
            overwrite: false,
        }),
        Response::Ok
    );
    match client.request(Request::BufferOpen {
        path: "moved/file.txt".into(),
    }) {
        Response::Buffer {
            path, text, dirty, ..
        } => {
            assert_eq!(path, "moved/file.txt");
            assert_eq!(text, "draft");
            assert!(dirty);
        }
        other => panic!("expected moved draft, got {other:?}"),
    }
    assert!(matches!(
        client.request(Request::BufferSave {
            path: "moved/file.txt".into(),
            revision: 1,
        }),
        Response::Buffer { .. }
    ));
    assert_eq!(
        client.request(Request::ExplorerDelete {
            path: "moved".into()
        }),
        Response::Ok
    );
    assert!(!root.join("moved").exists());
    fs::create_dir(root.join("box")).unwrap();
    symlink(outside.join("safe.txt"), root.join("box/escape")).unwrap();
    assert_eq!(
        client.request(Request::ExplorerDelete { path: "box".into() }),
        Response::Ok
    );
    assert!(!root.join("box").exists());
    assert_eq!(
        client.request(Request::ExplorerDelete {
            path: "link".into()
        }),
        Response::Ok
    );
    assert!(!root.join("link").exists());
    assert_eq!(
        fs::read_to_string(outside.join("safe.txt")).unwrap(),
        "safe"
    );
}

#[test]
fn large_files_read_edit_count_search_and_save_over_the_socket() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    // 3 MiB of lines: past the 1 MiB buffer limit.
    let text: String = (0..300_000).map(|n| format!("row {n:06}\n")).collect();
    fs::write(root.join("big.log"), &text).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    let buffer = client.request(Request::BufferOpen {
        path: "big.log".into(),
    });
    assert!(
        matches!(&buffer, Response::Error { message } if message.contains("larger than")),
        "{buffer:?}"
    );

    let mut large = |doc: u64, op: LargeOp| match client.request(Request::Large { doc, op }) {
        Response::Large { doc, info } => (doc, info),
        other => panic!("expected large: {other:?}"),
    };
    let (doc, info) = large(
        0,
        LargeOp::Open {
            path: "big.log".into(),
        },
    );
    assert_eq!(info.size, text.len() as u64);
    assert_eq!(info.lines, None);

    let (_, read) = large(
        doc,
        LargeOp::Read {
            offset: 0,
            limit: 25,
            backward: false,
        },
    );
    let read = read.text.unwrap();
    assert_eq!(
        (read.text.as_str(), read.end),
        ("row 000000\nrow 000001\n", 22)
    );

    let (_, edited) = large(
        doc,
        LargeOp::Edit {
            offset: 0,
            end: 3,
            text: "ROW".into(),
        },
    );
    assert!(edited.dirty);
    let mut indexed = edited;
    while indexed.lines.is_none() {
        indexed = large(doc, LargeOp::Index).1;
    }
    assert_eq!(indexed.lines, Some(300_001));
    let (_, start) = large(doc, LargeOp::LineStart { line: 250_000 });
    assert_eq!(start.offset, Some(2_750_000));
    let (_, found) = large(
        doc,
        LargeOp::Search {
            query: "row 299999".into(),
            from: 0,
            ignore_case: false,
            back: false,
        },
    );
    assert_eq!(found.offset, Some(299_999 * 11));

    let (_, saved) = large(doc, LargeOp::Save);
    assert!(!saved.dirty);
    let disk = fs::read_to_string(root.join("big.log")).unwrap();
    assert!(disk.starts_with("ROW 000000\nrow 000001\n"));
    assert_eq!(disk.len(), text.len());
    large(doc, LargeOp::Close);
    let gone = client.request(Request::Large {
        doc,
        op: LargeOp::Index,
    });
    assert!(matches!(gone, Response::Error { .. }), "{gone:?}");
}

#[test]
fn list_many_lists_each_folder_and_reports_the_ones_it_cannot() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::create_dir_all(root.join("src/deep")).unwrap();
    fs::write(root.join("src/main.rs"), "").unwrap();
    fs::write(root.join("src/deep/a.rs"), "").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);

    let Response::ListedMany { listings } = client.request(Request::ListMany {
        paths: vec![
            ".".into(),
            "src".into(),
            "src/deep".into(),
            "gone".into(),
            "../outside".into(),
        ],
    }) else {
        panic!("expected listed_many");
    };
    let paths: Vec<&str> = listings.iter().map(|item| item.path.as_str()).collect();
    assert_eq!(paths, [".", "src", "src/deep", "gone", "../outside"]);
    let names = |index: usize| -> Vec<String> {
        let mut names: Vec<String> = listings[index]
            .entries
            .as_ref()
            .unwrap()
            .iter()
            .map(|entry| entry.name.clone())
            .collect();
        names.sort();
        names
    };
    assert!(names(0).contains(&"src".to_string()));
    assert_eq!(names(1), ["deep", "main.rs"]);
    assert_eq!(names(2), ["a.rs"]);
    // A missing folder and a path outside the workspace fail on their own.
    for index in [3, 4] {
        assert!(listings[index].entries.is_none());
        assert!(listings[index].error.is_some());
    }
    // The connection stays usable.
    let Response::Listed { entries } = client.request(Request::List { path: "src".into() }) else {
        panic!("expected listed");
    };
    assert_eq!(entries.len(), 2);
}

#[test]
fn explorer_create_makes_files_and_folders_inside_the_workspace() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::write(root.join("taken.txt"), "keep").unwrap();
    let outside = daemon.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, root.join("link")).unwrap();
    let mut client = daemon.stdio();
    client.open(&root);

    // A file, with the folders above it.
    assert_eq!(
        client.request(Request::ExplorerCreate {
            path: "src/deep/new.rs".into(),
            directory: false,
        }),
        Response::Ok
    );
    assert_eq!(
        fs::read_to_string(root.join("src/deep/new.rs")).unwrap(),
        ""
    );
    // A folder.
    assert_eq!(
        client.request(Request::ExplorerCreate {
            path: "docs/notes".into(),
            directory: true,
        }),
        Response::Ok
    );
    assert!(root.join("docs/notes").is_dir());
    // An existing entry stays as it is.
    assert!(matches!(
        client.request(Request::ExplorerCreate {
            path: "taken.txt".into(),
            directory: false,
        }),
        Response::Error { .. }
    ));
    assert_eq!(fs::read_to_string(root.join("taken.txt")).unwrap(), "keep");
    assert!(matches!(
        client.request(Request::ExplorerCreate {
            path: "docs/notes".into(),
            directory: true,
        }),
        Response::Error { .. }
    ));
    // Nothing is created outside the workspace.
    for path in [
        "../escape.txt",
        "/tmp/outpost-create-escape.txt",
        "link/escape.txt",
    ] {
        assert!(
            matches!(
                client.request(Request::ExplorerCreate {
                    path: path.into(),
                    directory: false,
                }),
                Response::Error { .. }
            ),
            "{path}"
        );
    }
    assert!(!daemon.temp.path().join("escape.txt").exists());
    assert!(!outside.join("escape.txt").exists());
}

#[test]
fn list_marks_gitignored_entries() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::write(root.join(".gitignore"), "secret.txt\nbuild/\n").unwrap();
    fs::write(root.join("secret.txt"), "x").unwrap();
    fs::write(root.join("keep.txt"), "y").unwrap();
    fs::create_dir(root.join("build")).unwrap();
    fs::write(root.join("build/out.txt"), "z").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    let Response::Listed { entries } = client.request(Request::List { path: ".".into() }) else {
        panic!("expected a directory listing");
    };
    assert!(
        entries
            .iter()
            .any(|entry| entry.name == "build" && entry.ignored)
    );
    assert!(
        entries
            .iter()
            .any(|entry| entry.name == "secret.txt" && entry.ignored)
    );
    assert!(
        entries
            .iter()
            .any(|entry| entry.name == "keep.txt" && !entry.ignored)
    );
    let Response::Listed { entries } = client.request(Request::List {
        path: "build".into(),
    }) else {
        panic!("expected the ignored directory");
    };
    assert!(
        entries
            .iter()
            .any(|entry| entry.name == "out.txt" && entry.ignored)
    );
}

#[test]
fn untitled_drafts_persist_across_restart_and_never_collide_with_files() {
    let mut daemon = Daemon::start(None);
    let root = daemon.workspace();
    // Creating a real file literally named "untitled:1" must not collide with untitled buffer "untitled:1".
    fs::write(root.join("untitled:1"), "disk file content").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);

    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "untitled:1".into()
        }),
        Response::Buffer { path, text, revision: 0, dirty: false, conflict: false, exists: false, .. }
            if path == "untitled:1" && text.is_empty()
    ));
    assert!(matches!(
        client.request(Request::BufferOpen {
            path: "untitled:../escape".into()
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "untitled:1".into(),
            revision: 0,
            text: "scratch note".into(),
        }),
        Response::Buffer {
            revision: 1,
            dirty: true,
            conflict: false,
            exists: false,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::BufferSave {
            path: "untitled:1".into(),
            revision: 1,
        }),
        Response::Error { .. }
    ));
    assert_eq!(
        client.request(Request::BufferDrafts),
        Response::BufferDrafts {
            paths: vec!["untitled:1".into()]
        }
    );

    drop(client);
    daemon.restart();

    let mut resumed = daemon.stdio();
    resumed.open(&root);
    assert_eq!(
        resumed.request(Request::BufferDrafts),
        Response::BufferDrafts {
            paths: vec!["untitled:1".into()]
        }
    );
    assert!(matches!(
        resumed.request(Request::BufferOpen {
            path: "untitled:1".into()
        }),
        Response::Buffer { ref text, revision: 1, dirty: true, conflict: false, exists: false, .. }
            if text == "scratch note"
    ));
    assert_eq!(
        fs::read_to_string(root.join("untitled:1")).unwrap(),
        "disk file content"
    );

    // Promote content to a real workspace path, then discard the untitled draft checkpoint.
    assert!(matches!(
        resumed.request(Request::BufferOpen {
            path: "notes.txt".into()
        }),
        Response::Buffer {
            revision: 0,
            exists: false,
            ..
        }
    ));
    assert!(matches!(
        resumed.request(Request::BufferEdit {
            path: "notes.txt".into(),
            revision: 0,
            text: "scratch note".into(),
        }),
        Response::Buffer { revision: 1, .. }
    ));
    assert!(matches!(
        resumed.request(Request::BufferSave {
            path: "notes.txt".into(),
            revision: 1,
        }),
        Response::Buffer {
            dirty: false,
            exists: true,
            ..
        }
    ));
    assert!(matches!(
        resumed.request(Request::BufferRefresh {
            path: "untitled:1".into(),
            action: BufferRefreshAction::Reload,
            revision: Some(1),
        }),
        Response::Buffer { text, dirty: false, .. } if text.is_empty()
    ));
    assert_eq!(
        resumed.request(Request::BufferDrafts),
        Response::BufferDrafts { paths: vec![] }
    );
    assert_eq!(
        fs::read_to_string(root.join("notes.txt")).unwrap(),
        "scratch note"
    );
}

#[test]
fn stdio_replays_large_pty_scrollback_and_persists_across_reconnect() {
    let daemon = Daemon::start_with_config(
        support::folder(),
        serde_json::json!({
            "terminal": { "shell": "/bin/sh", "args": [] }
        }),
    );
    let workspace = daemon.workspace();
    let mut client = daemon.stdio();
    client.open(&workspace);

    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: None,
        size: TerminalSize { rows: 24, cols: 80 },
    }) else {
        panic!("expected shell PTY");
    };
    let id = session.id.clone();

    let command = b"awk 'BEGIN { for (i=1; i<=4500; i++) printf \"line-%04d: \xe7\x95\x8c\\n\", i }' && echo END_SCROLLBACK\n";
    let mut cursor = 0;
    let mut live = Vec::new();
    let mut pending = command.as_slice();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        assert!(
            Instant::now() < deadline,
            "shell did not finish scrollback output"
        );
        let Response::PtyUpdate {
            data,
            offset,
            dropped,
            eof,
            ..
        } = client.request(Request::PtyExchange {
            id: id.clone(),
            offset: cursor,
            data: pending.to_vec(),
            size: None,
        })
        else {
            panic!("expected PTY update");
        };
        pending = b"";
        assert_eq!(dropped, 0);
        assert!(!eof, "shell exited unexpectedly before disconnect");
        cursor = offset;
        live.extend(data);
        // The terminal echoes the command line, which also holds END_SCROLLBACK,
        // so wait for the marker on its own line after the last awk line.
        if String::from_utf8_lossy(&live).contains("line-4500: \u{754c}\r\nEND_SCROLLBACK\r\n") {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    // The shell prints its prompt after the marker. Wait until the PTY goes quiet,
    // so the transcript the replay must match is complete.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        assert!(
            Instant::now() < deadline,
            "shell kept writing after scrollback"
        );
        thread::sleep(Duration::from_millis(100));
        let Response::PtyUpdate {
            data, offset, eof, ..
        } = client.request(Request::PtyExchange {
            id: id.clone(),
            offset: cursor,
            data: vec![],
            size: None,
        })
        else {
            panic!("expected PTY update");
        };
        assert!(!eof, "shell exited unexpectedly before disconnect");
        cursor = offset;
        if data.is_empty() {
            break;
        }
        live.extend(data);
    }
    let live_text = String::from_utf8(live.clone()).unwrap();
    assert!(
        live.len() > 65_536,
        "expected multi-chunk transcript, got {} bytes",
        live.len()
    );
    assert!(live_text.contains("line-0001: 界"));
    assert!(live_text.contains("line-4500: 界"));
    drop(client);

    // Reconnect from a fresh client and verify bounded replay recovers the full transcript.
    let mut resumed = daemon.stdio();
    resumed.open(&workspace);
    assert_eq!(
        resumed.request(Request::PtyList),
        Response::PtyList {
            sessions: vec![session]
        }
    );
    let mut replayed = Vec::new();
    let mut replay_cursor = 0;
    while replay_cursor < cursor {
        let Response::PtyUpdate {
            data,
            offset,
            dropped,
            eof,
            ..
        } = resumed.request(Request::PtyExchange {
            id: id.clone(),
            offset: replay_cursor,
            data: vec![],
            size: None,
        })
        else {
            panic!("expected PTY replay");
        };
        assert_eq!(dropped, 0);
        assert!(!eof);
        assert!(
            offset > replay_cursor,
            "replay did not advance toward cursor"
        );
        replay_cursor = offset;
        replayed.extend(data);
    }
    assert_eq!(replayed, live);
    assert_eq!(replay_cursor, cursor);

    // Confirm the restored shell still accepts input and exits cleanly.
    let mut closing = Vec::new();
    let mut tail_input = b"echo STILL_ALIVE; exit\n".as_slice();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        assert!(Instant::now() < deadline, "resumed shell did not exit");
        let Response::PtyUpdate {
            data, offset, eof, ..
        } = resumed.request(Request::PtyExchange {
            id: id.clone(),
            offset: replay_cursor,
            data: tail_input.to_vec(),
            size: None,
        })
        else {
            panic!("expected resumed output");
        };
        tail_input = b"";
        replay_cursor = offset;
        closing.extend(data);
        if eof {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(String::from_utf8_lossy(&closing).contains("STILL_ALIVE"));
    assert_eq!(resumed.request(Request::PtyClose { id }), Response::Ok);
}

#[test]
fn buffer_encoding_line_endings_reload_and_read_only() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::write(root.join("crlf.txt"), "a\r\nb\r\n").unwrap();
    fs::write(root.join("bom.txt"), b"\xEF\xBB\xBFhello\n").unwrap();
    fs::write(root.join("latin.txt"), [b'c', b'a', 0xE9, b'\n']).unwrap();
    let mut utf16 = vec![0xFF, 0xFE];
    for unit in "Hi".encode_utf16() {
        utf16.extend(unit.to_le_bytes());
    }
    fs::write(root.join("utf16.txt"), utf16).unwrap();
    fs::write(root.join("lossy.txt"), [0xEF, 0xBB, 0xBF, b'a', 0xFF]).unwrap();
    let locked = root.join("locked.txt");
    fs::write(&locked, "secret\n").unwrap();
    let mut permissions = fs::metadata(&locked).unwrap().permissions();
    permissions.set_mode(0o444);
    fs::set_permissions(&locked, permissions).unwrap();

    let mut client = daemon.stdio();
    client.open(&root);

    let Response::Buffer {
        text,
        encoding,
        bom,
        eol,
        lossy,
        read_only,
        revision,
        ..
    } = client.request(Request::BufferOpen {
        path: "crlf.txt".into(),
    })
    else {
        panic!("expected crlf buffer");
    };
    assert_eq!(text, "a\nb\n");
    assert_eq!(encoding, "utf-8");
    assert!(!bom);
    assert_eq!(eol, "crlf");
    assert!(!lossy);
    assert!(!read_only);
    let Response::Buffer {
        revision: edited, ..
    } = client.request(Request::BufferEdit {
        path: "crlf.txt".into(),
        revision,
        text: "a\nB\n".into(),
    })
    else {
        panic!("expected edit");
    };
    assert!(matches!(
        client.request(Request::BufferSave { path: "crlf.txt".into(), revision: edited }),
        Response::Buffer { dirty: false, eol, .. } if eol == "crlf"
    ));
    assert_eq!(fs::read(root.join("crlf.txt")).unwrap(), b"a\r\nB\r\n");

    assert!(matches!(
        client.request(Request::BufferSetFormat {
            path: "crlf.txt".into(),
            revision: edited,
            encoding: None,
            bom: None,
            eol: Some("lf".into()),
        }),
        Response::Buffer { dirty: true, eol, .. } if eol == "lf"
    ));
    assert!(matches!(
        client.request(Request::BufferSave { path: "crlf.txt".into(), revision: edited }),
        Response::Buffer { dirty: false, eol, .. } if eol == "lf"
    ));
    assert_eq!(fs::read(root.join("crlf.txt")).unwrap(), b"a\nB\n");

    assert!(matches!(
        client.request(Request::BufferOpen { path: "bom.txt".into() }),
        Response::Buffer { text, bom: true, encoding, .. } if text == "hello\n" && encoding == "utf-8"
    ));
    assert!(matches!(
        client.request(Request::BufferOpen { path: "latin.txt".into() }),
        Response::Buffer { text, encoding, lossy: false, .. } if text == "ca\u{00E9}\n" && encoding == "latin1"
    ));
    assert!(matches!(
        client.request(Request::BufferOpen { path: "utf16.txt".into() }),
        Response::Buffer { text, encoding, bom: true, .. } if text == "Hi" && encoding == "utf-16le"
    ));
    assert!(matches!(
        client.request(Request::BufferOpen { path: "lossy.txt".into() }),
        Response::Buffer { lossy: true, encoding, bom: true, .. } if encoding == "utf-8"
    ));
    let Response::Buffer {
        revision: latin_rev,
        ..
    } = client.request(Request::BufferOpen {
        path: "bom.txt".into(),
    })
    else {
        panic!("expected bom buffer");
    };
    assert!(matches!(
        client.request(Request::BufferReloadAs {
            path: "bom.txt".into(),
            revision: latin_rev,
            encoding: "latin1".into(),
        }),
        Response::Buffer { encoding, bom: false, .. } if encoding == "latin1"
    ));

    let Response::Buffer {
        revision: locked_rev,
        read_only: true,
        ..
    } = client.request(Request::BufferOpen {
        path: "locked.txt".into(),
    })
    else {
        panic!("expected a read-only buffer");
    };
    assert!(matches!(
        client.request(Request::BufferEdit {
            path: "locked.txt".into(),
            revision: locked_rev,
            text: "changed\n".into(),
        }),
        Response::Error { .. }
    ));
    assert!(matches!(
        client.request(Request::BufferSave {
            path: "locked.txt".into(),
            revision: locked_rev
        }),
        Response::Error { .. }
    ));
}

#[test]
fn workspace_trust_gates_language_servers_and_activates_a_venv() {
    let temp = support::folder();
    let config = serde_json::json!({"lsp": {"servers": [
        {"name": "fake", "command": "/bin/true", "args": [], "languages": ["python"], "features": ["diagnostics"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let root = daemon.workspace();
    fs::write(root.join("Pipfile"), "").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    match client.request(Request::WorkspaceTrust) {
        Response::WorkspaceTrust {
            choice,
            environment,
            applied,
            ..
        } => {
            assert_eq!(choice, TrustChoice::Restricted);
            assert_eq!(environment, "pipenv");
            assert!(!applied);
        }
        other => panic!("expected trust status, got {other:?}"),
    }
    match client.request(Request::LspServerControl {
        server: "fake".into(),
        action: LspServerAction::Start,
    }) {
        Response::Error { message } => assert!(message.contains("not trusted"), "{message}"),
        other => panic!("expected a trust error, got {other:?}"),
    }

    fs::create_dir_all(root.join(".venv/bin")).unwrap();
    match client.request(Request::WorkspaceTrust) {
        Response::WorkspaceTrust {
            environment,
            applied,
            environment_path,
            ..
        } => {
            assert_eq!(environment, "venv");
            assert!(!applied);
            assert!(environment_path.unwrap_or_default().ends_with(".venv/bin"));
        }
        other => panic!("expected venv status, got {other:?}"),
    }
    client.trust();
    match client.request(Request::WorkspaceTrust) {
        Response::WorkspaceTrust {
            choice, applied, ..
        } => {
            assert_eq!(choice, TrustChoice::Trusted);
            assert!(applied);
        }
        other => panic!("expected trusted status, got {other:?}"),
    }

    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: None,
        size: TerminalSize { rows: 24, cols: 80 },
    }) else {
        panic!("expected a terminal");
    };
    let mut output = Vec::new();
    let mut offset = 0;
    let deadline = Instant::now() + Duration::from_secs(5);
    let command = "printf '%s\\n' \"$VIRTUAL_ENV\"\n";
    let mut sent = false;
    while Instant::now() < deadline {
        let Response::PtyUpdate {
            data,
            offset: next,
            eof,
            ..
        } = client.request(Request::PtyExchange {
            id: session.id.clone(),
            offset,
            data: if sent {
                Vec::new()
            } else {
                command.as_bytes().to_vec()
            },
            size: None,
        })
        else {
            panic!("expected terminal output");
        };
        sent = true;
        output.extend(data);
        offset = next;
        if eof || String::from_utf8_lossy(&output).contains(".venv") {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let text = String::from_utf8_lossy(&output);
    assert!(text.contains(".venv"), "{text:?}");

    assert!(matches!(
        client.request(Request::WorkspaceTrustSet {
            choice: TrustChoice::Blocked
        }),
        Response::WorkspaceTrust {
            choice: TrustChoice::Blocked,
            applied: false,
            ..
        }
    ));
    assert!(matches!(
        client.request(Request::PtySpawn {
            agent: None,
            size: TerminalSize { rows: 24, cols: 80 },
        }),
        Response::Error { message } if message.contains("blocked")
    ));

    let mut other = daemon.stdio();
    other.open(&root);
    assert!(matches!(
        other.request(Request::WorkspaceTrust),
        Response::WorkspaceTrust {
            choice: TrustChoice::Blocked,
            ..
        }
    ));
    let other_root = daemon.temp.path().join("other-root");
    fs::create_dir(&other_root).unwrap();
    let mut separate = daemon.stdio();
    separate.open(&other_root);
    assert!(matches!(
        separate.request(Request::WorkspaceTrust),
        Response::WorkspaceTrust { choice: TrustChoice::Restricted, environment, .. } if environment == "none"
    ));
}

#[test]
fn client_commands_reach_only_the_matching_workspace() {
    let daemon = Daemon::start(None);
    let root_a = daemon.workspace();
    let root_b = daemon.temp.path().join("other project");
    fs::create_dir(&root_b).unwrap();
    let mut window_a = daemon.stdio();
    window_a.open(&root_a);
    let mut window_b = daemon.stdio();
    window_b.open(&root_b);
    let mut poster = daemon.stdio();
    assert_eq!(
        poster.request(Request::Hello { version: VERSION }),
        Response::Hello { version: VERSION }
    );
    assert!(matches!(
        poster.request(Request::ClientCommandPoll { after: 0 }),
        Response::Error { .. }
    ));

    let Response::ClientCommandQueued { id: open_id } =
        poster.request(Request::ClientCommandPost {
            root: None,
            command: ClientCommand::Open {
                path: root_a.join("src/main.rs").to_str().unwrap().into(),
                line: Some(10),
                column: Some(2),
                wait: true,
            },
        })
    else {
        panic!("expected queued open");
    };
    let Response::ClientCommandQueued { id: action_id } =
        poster.request(Request::ClientCommandPost {
            root: Some(root_a.to_str().unwrap().into()),
            command: ClientCommand::RunAction {
                action: "workbench.action.files.save".into(),
            },
        })
    else {
        panic!("expected queued action");
    };
    let Response::ClientCommandQueued { id: show_id } =
        poster.request(Request::ClientCommandPost {
            root: Some(root_b.to_str().unwrap().into()),
            command: ClientCommand::ShowBuffer {
                title: "Note".into(),
                text: "hello".into(),
            },
        })
    else {
        panic!("expected queued buffer");
    };
    assert!(matches!(
        poster.request(Request::ClientCommandStatus { id: open_id }),
        Response::ClientCommandState {
            done: false,
            claimed: false,
            result: None
        }
    ));

    let Response::ClientCommands { commands } =
        window_a.request(Request::ClientCommandPoll { after: 0 })
    else {
        panic!("expected commands for workspace A");
    };
    assert_eq!(
        commands
            .iter()
            .map(|command| command.id)
            .collect::<Vec<_>>(),
        vec![open_id, action_id]
    );

    let Response::ClientCommands { commands } =
        window_b.request(Request::ClientCommandPoll { after: 0 })
    else {
        panic!("expected commands for workspace B");
    };
    assert_eq!(
        commands
            .iter()
            .map(|command| command.id)
            .collect::<Vec<_>>(),
        vec![show_id]
    );

    let Response::ClientCommands { commands } =
        window_a.request(Request::ClientCommandPoll { after: action_id })
    else {
        panic!("expected an empty poll");
    };
    assert!(commands.is_empty());

    assert_eq!(
        window_a.request(Request::ClientCommandDone {
            id: open_id,
            result: Some("closed".into())
        }),
        Response::Ok
    );
    assert!(matches!(
        poster.request(Request::ClientCommandStatus { id: open_id }),
        Response::ClientCommandState { done: true, claimed: true, result: Some(text) } if text == "closed"
    ));
    assert!(matches!(
        poster.request(Request::ClientCommandPost {
            root: None,
            command: ClientCommand::ShowBuffer {
                title: "Big".into(),
                text: "x".repeat(1024 * 1024 + 1),
            },
        }),
        Response::Error { message } if message.contains("1 MiB")
    ));
}

#[test]
fn packages_list_trust_enablement_services_and_terminals() {
    let mut daemon = Daemon::start(None);
    let root = daemon.workspace();
    let user = daemon.temp.path().join("packages/user.tools");
    fs::create_dir_all(&user).unwrap();
    // Answers every call with {"pong": true}, and names itself after its
    // greeting setting when it starts.
    fs::write(
        user.join("block.sh"),
        r#"while IFS= read -r line; do
  case "$line" in
    *'"type":"start"'*) printf '{"type":"title","title":"hi %s"}\n' "$OUTPOST_SETTING_GREETING" ;;
    *'"type":"call"'*) req=$(printf '%s' "$line" | sed -n 's/.*"req":\([0-9]*\).*/\1/p')
      printf '{"type":"result","req":%s,"value":{"pong":true}}\n' "$req" ;;
  esac
done
"#,
    )
    .unwrap();
    fs::write(
        user.join("outpost.json"),
        r#"{
            "outpost": 2, "id": "user.tools", "name": "User Tools", "version": "1.0.0",
            "settings": [{ "key": "greeting", "title": "Greeting", "type": "text", "default": "there" },
                         { "key": "token", "title": "Token", "type": "secret" }],
            "blocks": [
                { "kind": "board", "title": "Board", "show": "view", "run": ["sh", "${package}/block.sh"],
                  "methods": [{ "name": "ping", "palette": "Ping the board", "key": "mod+shift+p" }],
                  "opens": { "extensions": ["note"], "priority": 80 } },
                { "kind": "svc", "title": "Service", "show": "none", "autostart": true,
                  "run": ["sh", "${package}/block.sh"], "subscribe": ["file.saved"] },
                { "kind": "clock", "title": "Clock", "show": "terminal", "run": ["sh", "-c", "echo clock; sleep 30"] }
            ]
        }"#,
    )
    .unwrap();
    let workspace = root.join(".outpost/packages/ws.tools");
    fs::create_dir_all(&workspace).unwrap();
    fs::write(
        workspace.join("outpost.json"),
        r#"{ "outpost": 2, "id": "ws.tools", "name": "Workspace Tools", "version": "0.1.0",
             "blocks": [{ "kind": "panel", "title": "Panel", "show": "view", "place": "sidebar",
                          "run": ["sh", "-c", "cat > /dev/null"] }] }"#,
    )
    .unwrap();
    // The old extension format is refused, not half-read.
    let old = daemon.temp.path().join("packages/old.ext");
    fs::create_dir_all(&old).unwrap();
    fs::write(
        old.join("outpost.json"),
        r#"{ "outpost": 1, "id": "old.ext", "name": "Old", "version": "1", "description": "", "contributes": {} }"#,
    )
    .unwrap();

    let mut client = daemon.stdio();
    client.open(&root);
    let Response::Packages { packages } = client.request(Request::PackageList) else {
        panic!("expected packages");
    };
    let tools = packages.iter().find(|item| item.id == "user.tools").unwrap();
    assert!(tools.enabled && tools.error.is_none(), "{tools:?}");
    assert_eq!(tools.kinds.len(), 3);
    assert_eq!(tools.kinds[0].methods[0].palette.as_deref(), Some("Ping the board"));
    assert_eq!(tools.settings.len(), 2);
    // Workspace packages are left out until the workspace is trusted.
    assert!(packages.iter().all(|item| item.id != "ws.tools"));
    assert!(packages.iter().find(|item| item.id == "old.ext").unwrap().error.is_some());
    match client.request(Request::BlockNew {
        kind: "user.tools/board".into(),
        args: serde_json::json!({}),
    }) {
        Response::Error { message } => assert!(message.contains("trusted"), "{message}"),
        other => panic!("expected a trust error, got {other:?}"),
    }

    client.trust();
    // Trusting starts the service and the sidebar block.
    let Response::Blocks { blocks } = client.request(Request::BlockList) else {
        panic!("expected blocks");
    };
    let service = blocks
        .iter()
        .find(|block| block.kind == "user.tools/svc")
        .expect("the service started with the workspace");
    assert!(blocks.iter().any(|block| block.kind == "ws.tools/panel"));
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let Response::Blocks { blocks } = client.request(Request::BlockList) else {
            panic!("expected blocks");
        };
        if blocks.iter().any(|block| block.id == service.id && block.title == "hi there") {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "the service never read its setting");
        thread::sleep(Duration::from_millis(50));
    }
    let Response::BlockResult { value } = client.request(Request::BlockNew {
        kind: "user.tools/board".into(),
        args: serde_json::json!({ "params": { "path": "a.note" } }),
    }) else {
        panic!("expected a block");
    };
    let board = value["id"].as_str().unwrap().to_owned();
    assert_eq!(
        client.request(Request::BlockCall {
            id: board.clone(),
            method: "ping".into(),
            args: serde_json::json!({}),
        }),
        Response::BlockResult {
            value: serde_json::json!({ "pong": true })
        }
    );
    // A terminal kind's block is a terminal that runs its program.
    let Response::BlockResult { value } = client.request(Request::BlockNew {
        kind: "user.tools/clock".into(),
        args: serde_json::json!({}),
    }) else {
        panic!("expected a terminal");
    };
    assert!(value["id"].as_str().unwrap().starts_with("terminal:"), "{value}");

    // Settings: secrets are never read back, only whether they are set.
    let Response::PackageSettings { values, secrets_set, .. } =
        client.request(Request::SetPackageSettings {
            id: "user.tools".into(),
            values: [
                ("greeting".to_owned(), serde_json::json!("you")),
                ("token".to_owned(), serde_json::json!("s3cret")),
            ]
            .into(),
        })
    else {
        panic!("expected settings");
    };
    assert_eq!(values["greeting"], "you");
    assert!(!values.contains_key("token"));
    assert_eq!(secrets_set, ["token"]);
    assert!(matches!(
        client.request(Request::SetPackageSettings {
            id: "user.tools".into(),
            values: [("greeting".to_owned(), serde_json::json!(true))].into(),
        }),
        Response::Error { .. }
    ));

    // Turning a package off stops its blocks and refuses new ones.
    let Response::Packages { packages } = client.request(Request::SetPackageEnabled {
        id: "user.tools".into(),
        enabled: false,
    }) else {
        panic!("expected packages");
    };
    assert!(!packages.iter().find(|item| item.id == "user.tools").unwrap().enabled);
    let Response::Blocks { blocks } = client.request(Request::BlockList) else {
        panic!("expected blocks");
    };
    assert!(blocks.iter().all(|block| !block.kind.starts_with("user.tools/")));
    assert!(matches!(
        client.request(Request::BlockNew {
            kind: "user.tools/board".into(),
            args: serde_json::json!({}),
        }),
        Response::Error { .. }
    ));

    drop(client);
    daemon.restart();
    let mut client = daemon.stdio();
    client.open(&root);
    let Response::Packages { packages } = client.request(Request::PackageList) else {
        panic!("expected packages");
    };
    assert!(!packages.iter().find(|item| item.id == "user.tools").unwrap().enabled);
    assert!(packages.iter().find(|item| item.id == "ws.tools").unwrap().enabled);
}

#[test]
fn connections_on_the_same_workspace_share_language_servers() {
    let temp = support::folder();
    let script = temp.path().join("server.py");
    fs::write(
        &script,
        r#"
import json, sys
def send(data):
    data = json.dumps(data).encode()
    sys.stdout.buffer.write(b'Content-Length: %d\r\n\r\n' % len(data) + data)
    sys.stdout.buffer.flush()
while True:
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            sys.exit()
        if line in (b'\r\n', b'\n'):
            break
        key, value = line.decode().split(':', 1)
        headers[key.lower()] = value.strip()
    msg = json.loads(sys.stdin.buffer.read(int(headers['content-length'])))
    if msg.get('method') == 'exit':
        sys.exit()
    if 'id' in msg:
        result = {'capabilities': {'textDocumentSync': 1}} if msg.get('method') == 'initialize' else None
        send({'jsonrpc': '2.0', 'id': msg['id'], 'result': result})
"#,
    )
    .unwrap();
    let config = serde_json::json!({"lsp": {"servers": [
        {"name": "shared", "command": "python3", "args": [script], "languages": ["python"], "features": ["hover"], "timeout_ms": 10000}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();

    let mut first = daemon.stdio();
    first.open(&workspace);
    first.trust();
    let Response::LspServerStatuses { servers } = first.request(Request::LspServerControl {
        server: "shared".into(),
        action: LspServerAction::Start,
    }) else {
        panic!("start status expected");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
    let pid = servers[0].pid.expect("pid expected");

    let mut second = daemon.stdio();
    second.open(&workspace);
    let Response::LspServerStatuses { servers } = second.request(Request::LspServerStatus) else {
        panic!("statuses expected");
    };
    assert_eq!(servers[0].state, LspServerState::Running);
    assert_eq!(
        servers[0].pid,
        Some(pid),
        "the second window reuses the server"
    );

    drop(first);
    thread::sleep(Duration::from_millis(200));
    let Response::LspServerStatuses { servers } = second.request(Request::LspServerStatus) else {
        panic!("statuses expected");
    };
    assert_eq!(
        servers[0].pid,
        Some(pid),
        "the server outlives one of the connections"
    );
}

#[test]
fn buffer_patches_send_only_the_changed_spans() {
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::write(root.join("file.txt"), "hello world").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    let open = || Request::BufferOpen {
        path: "file.txt".into(),
    };
    let Response::Buffer { text, revision, .. } = client.request(open()) else {
        panic!("expected a buffer");
    };
    let at = |start, end, text: &str| outpost_protocol::patch::TextPatch { start, end, text: text.into() };
    let patch = outpost_protocol::patch::diff(&text, "hello brave world");
    let response = client.request(Request::BufferPatch {
        path: "file.txt".into(),
        revision,
        patches: vec![patch],
        digest: outpost_protocol::patch::digest(&text),
    });
    assert!(
        matches!(
            response,
            Response::BufferPatched {
                revision: 1,
                dirty: true,
                ..
            }
        ),
        "{response:?}"
    );
    assert!(
        matches!(client.request(open()), Response::Buffer { ref text, revision: 1, .. } if text == "hello brave world")
    );
    // A patch made against other text is refused; the client then sends the
    // whole text.
    assert!(matches!(
        client.request(Request::BufferPatch {
            path: "file.txt".into(),
            revision: 1,
            patches: vec![at(0, 0, "x")],
            digest: outpost_protocol::patch::digest("something else"),
        }),
        Response::Error { .. }
    ));
    // Several carets, and spans that overlap.
    let digest = outpost_protocol::patch::digest("hello brave world");
    let mut send = |patches| {
        client.request(Request::BufferPatch { path: "file.txt".into(), revision: 1, patches, digest })
    };
    assert!(matches!(send(vec![at(0, 5, "x"), at(3, 6, "y")]), Response::Error { .. }));
    assert!(matches!(
        send(vec![at(0, 1, "H"), at(6, 7, "B"), at(17, 17, "!")]),
        Response::BufferPatched { revision: 2, .. }
    ));
    assert!(
        matches!(client.request(open()), Response::Buffer { ref text, revision: 2, .. } if text == "Hello Brave world!")
    );
}

#[test]
fn blame_reads_the_text_of_the_open_buffer() {
    use outpost_protocol::{GitReply, GitRequest};
    let daemon = Daemon::start(None);
    let root = daemon.workspace();
    fs::write(root.join("file.txt"), "one\ntwo\n").unwrap();
    init_git_repo(&root);
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial"]);
    let mut client = daemon.stdio();
    client.open(&root);
    client.request(Request::BufferOpen { path: "file.txt".into() });
    client.request(Request::BufferEdit { path: "file.txt".into(), revision: 0, text: "one\nnew\ntwo\n".into() });
    let mut blame = |revision| {
        let request = GitRequest::Blame { path: "file.txt".into(), text: None, revision };
        client.request(Request::Git { request })
    };
    let runs = |response| match response {
        Response::Git { reply: GitReply::Blame { lines, .. } } => lines.iter().map(|run| run.count).collect::<Vec<_>>(),
        other => panic!("{other:?}"),
    };
    assert_eq!(runs(blame(None)), [2]);
    assert_eq!(runs(blame(Some(1))), [1, 1, 1]);
    // The window asks again once it knows the newer text.
    assert!(matches!(blame(Some(0)), Response::Error { .. }));
}

#[test]
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn managed_lsp_prefetches_on_open_and_reports_install_failure() {
    use outpost_protocol::{LspInstallStage, StreamEvent};

    let temp = support::folder();
    let bin = temp.path().join("bin");
    fs::create_dir(&bin).unwrap();
    let curl = bin.join("curl");
    support::write_program(&curl, r#"#!/bin/sh
marker="${0%/*}/../finish-download"
while [ -d "${0%/*}" ] && [ ! -f "$marker" ]; do
  sleep 0.05
done
echo 'fake download error' >&2
exit 7
"#);
    let daemon = Daemon::start_with_config(
        temp,
        serde_json::json!({
            "lsp": {"servers": [{"name": "json"}, {"name": "ty", "enabled": false}]}
        }),
    );
    let workspace = daemon.workspace();
    fs::write(workspace.join("test.json"), "{}").unwrap();
    fs::write(workspace.join("test.py"), "pass").unwrap();
    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let mut client = daemon.stdio();
    client.open(&workspace);
    let open = |client: &mut StdioDaemon, path: &str| {
        assert!(matches!(
            client.request(Request::BufferOpen { path: path.into() }),
            Response::Buffer { .. }
        ));
    };
    // The folder watch reports its first walk; nothing else may come.
    let quiet = |stream: &mut StdioDaemon| {
        let event = stream.event_where(Duration::from_millis(100), |event| {
            (!matches!(event, StreamEvent::FilesWatched { .. })).then_some(event)
        });
        assert_eq!(event, None);
    };
    open(&mut client, "test.json");
    quiet(&mut stream);

    client.trust();
    open(&mut client, "test.py");
    quiet(&mut stream);
    open(&mut client, "test.json");
    let downloading = stream
        .event_where(Duration::from_secs(2), |event| match event {
            StreamEvent::LspInstall { status } if status.stage == LspInstallStage::Downloading => {
                Some(status)
            }
            _ => None,
        })
        .expect("download begins when a trusted JSON buffer opens");
    assert_eq!(downloading.server, "json");
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("expected live installation status");
    };
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].install.as_ref(), Some(&downloading));
    assert_eq!(
        servers[0].progress.as_deref(),
        Some("Downloading json 0.1.0")
    );

    fs::write(daemon.temp.path().join("finish-download"), "").unwrap();
    let failed = stream
        .event_where(Duration::from_secs(3), |event| match event {
            StreamEvent::LspInstall { status } if status.stage == LspInstallStage::Failed => {
                status.error
            }
            _ => None,
        })
        .expect("failed install is pushed");
    assert!(failed.contains("fake download error"), "{failed}");
    let Response::LspServerStatuses { servers } = client.request(Request::LspServerStatus) else {
        panic!("expected failed installation status");
    };
    assert_eq!(servers[0].state, LspServerState::Error);
    assert_eq!(
        servers[0].install.as_ref().unwrap().stage,
        LspInstallStage::Failed
    );
    assert_eq!(servers[0].last_error.as_deref(), Some(failed.as_str()));
}

#[test]
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn managed_lsp_starts_the_cached_executable() {
    let temp = support::folder();
    let install = temp.path().join("cache/outpost/lsp/json/0.1.0");
    fs::create_dir_all(&install).unwrap();
    let binary = install.join("light-json-lsp");
    support::write_program(&binary, r#"#!/usr/bin/env python3
import json, sys
while True:
    header = sys.stdin.buffer.readline()
    if not header:
        break
    length = int(header.split(b':', 1)[1])
    assert sys.stdin.buffer.readline() == b'\r\n'
    request = json.loads(sys.stdin.buffer.read(length))
    if 'id' not in request:
        continue
    replies = {
        'initialize': {'capabilities': {'textDocumentSync': 1, 'hoverProvider': True}},
        'textDocument/hover': {'contents': 'cached fake server'},
    }
    payload = json.dumps({'jsonrpc': '2.0', 'id': request['id'], 'result': replies.get(request['method'])}).encode()
    sys.stdout.buffer.write(b'Content-Length: %d\r\n\r\n' % len(payload) + payload)
    sys.stdout.buffer.flush()
"#);
    let daemon = Daemon::start_with_config(
        temp,
        serde_json::json!({
            "lsp": {"servers": [{"name": "json"}]}
        }),
    );
    let workspace = daemon.workspace();
    fs::write(workspace.join("test.json"), "{}").unwrap();
    let mut client = daemon.stdio();
    client.open(&workspace);
    client.trust();
    let Response::Buffer { revision, .. } = client.request(Request::BufferOpen {
        path: "test.json".into(),
    }) else {
        panic!("expected JSON buffer");
    };
    let Response::LspResult { servers, .. } = client.request(Request::LspRequest {
        path: "test.json".into(),
        language: "json".into(),
        revision,
        feature: LspFeature::Hover,
        position: Some(LspPosition {
            line: 0,
            character: 0,
        }),
    }) else {
        panic!("expected managed server reply");
    };
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].name, "json");
    assert_eq!(servers[0].error, None);
    assert_eq!(
        servers[0].result,
        Some(serde_json::json!({ "contents": "cached fake server" }))
    );
}
