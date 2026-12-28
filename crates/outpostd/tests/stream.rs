#![cfg(unix)]

//! Event streams: pushed PTY output, stream input, language server activity,
//! PTY list changes, and client commands.

mod support;

use outpost_protocol::{
    ClientCommand, LspFeature, PtyStatus, Request, Response, StreamEvent, TerminalSize,
};
use std::fs;
use std::time::Duration;
use support::{Daemon, StdioDaemon};

const WAIT: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_millis(400);

fn spawn_shell(client: &mut StdioDaemon) -> String {
    let Response::PtySpawned { session } = client.request(Request::PtySpawn {
        agent: None,
        size: TerminalSize { rows: 24, cols: 80 },
    }) else {
        panic!("expected a workspace PTY");
    };
    assert_eq!(session.status, PtyStatus::Running);
    session.id
}

struct Pushed {
    output: Vec<u8>,
    offset: u64,
    eof: bool,
    cwd: String,
}

/// Collects pushed output of `id` until `done` accepts what arrived.
fn read_until(
    stream: &mut StdioDaemon,
    id: &str,
    start: u64,
    mut done: impl FnMut(&Pushed) -> bool,
) -> Pushed {
    let mut pushed = Pushed {
        output: Vec::new(),
        offset: start,
        eof: false,
        cwd: String::new(),
    };
    while !done(&pushed) {
        let Some((data, offset, dropped, eof, cwd)) =
            stream.event_where(WAIT, |event| match event {
                StreamEvent::PtyOutput {
                    id: from,
                    data,
                    offset,
                    dropped,
                    eof,
                    cwd,
                } if from == id => Some((data, offset, dropped, eof, cwd)),
                StreamEvent::PtyError { id: from, message } if from == id => {
                    panic!("PTY error: {message}")
                }
                _ => None,
            })
        else {
            panic!(
                "no output for {id}; so far {:?}",
                String::from_utf8_lossy(&pushed.output)
            );
        };
        assert_eq!(dropped, 0);
        assert_eq!(
            offset,
            pushed.offset + data.len() as u64,
            "pushes are contiguous"
        );
        assert!(!pushed.eof, "nothing follows eof");
        pushed.output.extend(data);
        pushed.offset = offset;
        pushed.eof = eof;
        pushed.cwd = cwd;
    }
    pushed
}

fn contains(pushed: &Pushed, text: &str) -> bool {
    String::from_utf8_lossy(&pushed.output).contains(text)
}

#[test]
fn stream_pushes_pty_output_and_takes_input_without_requests() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    let mut requests = daemon.stdio();
    requests.open(&workspace);
    let id = spawn_shell(&mut requests);

    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    stream.send(Request::StreamPtyAttach {
        id: id.clone(),
        offset: 0,
    });
    stream.send(Request::StreamPtyInput {
        id: id.clone(),
        data: b"stty -echo; printf 'size:'; stty size; printf 'bytes:\\303\\251\\n'\n".to_vec(),
        size: Some(TerminalSize {
            rows: 33,
            cols: 101,
        }),
    });
    let mut first = read_until(&mut stream, &id, 0, |pushed| contains(pushed, "bytes:é"));
    // The shell's next prompt can come as a push of its own. Take it now, so
    // that it isn't mistaken for output pushed after the detach below.
    while let Some((data, offset)) = stream.event_where(QUIET, |event| match event {
        StreamEvent::PtyOutput {
            id: from,
            data,
            offset,
            ..
        } if from == id => Some((data, offset)),
        _ => None,
    }) {
        first.output.extend(data);
        first.offset = offset;
    }
    assert!(contains(&first, "size:33 101"));
    assert_eq!(first.cwd, workspace.to_str().unwrap());
    // Non-ASCII bytes survive the base64 frames unchanged.
    assert!(first.output.windows(2).any(|pair| pair == [0xc3, 0xa9]));

    // The request connection still serves requests while the stream is live,
    // and a pull from offset zero replays the same transcript.
    let Response::PtyUpdate { data, .. } = requests.request(Request::PtyExchange {
        id: id.clone(),
        offset: 0,
        data: Vec::new(),
        size: None,
    }) else {
        panic!("expected a PTY update");
    };
    assert!(data.starts_with(&first.output));

    // Detach stops pushes; attaching again replays from the given offset.
    stream.send(Request::StreamPtyDetach { id: id.clone() });
    stream.send(Request::StreamPtyInput {
        id: id.clone(),
        data: b"printf 'after:%s\\n' detach\n".to_vec(),
        size: None,
    });
    assert!(
        stream
            .event_where(QUIET, |event| match event {
                StreamEvent::PtyOutput { id: from, .. } if from == id => Some(()),
                _ => None,
            })
            .is_none(),
        "a detached PTY must not push output"
    );
    stream.send(Request::StreamPtyAttach {
        id: id.clone(),
        offset: first.offset,
    });
    let second = read_until(&mut stream, &id, first.offset, |pushed| {
        contains(pushed, "after:detach")
    });
    assert!(!contains(&second, "bytes:"));

    // Exit reports the end of output once, after the last bytes.
    stream.send(Request::StreamPtyInput {
        id: id.clone(),
        data: b"exit\n".to_vec(),
        size: None,
    });
    let last = read_until(&mut stream, &id, second.offset, |pushed| pushed.eof);
    assert!(last.eof);
    assert!(
        stream
            .event_where(QUIET, |event| match event {
                StreamEvent::PtyOutput { id: from, .. } if from == id => Some(()),
                _ => None,
            })
            .is_none(),
        "eof is pushed once"
    );
}

#[test]
fn stream_reports_bad_frames_as_events_and_keeps_running() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();

    // Subscribing needs an open workspace, and stream frames need a stream.
    let mut plain = daemon.stdio();
    assert!(matches!(
        plain.request(Request::Hello {
            version: outpost_protocol::VERSION
        }),
        Response::Hello { .. }
    ));
    assert!(matches!(
        plain.request(Request::StreamSubscribe),
        Response::Error { message } if message.contains("open a workspace")
    ));
    assert!(matches!(
        plain.request(Request::Open {
            path: workspace.to_str().unwrap().into()
        }),
        Response::Opened { .. }
    ));
    assert!(matches!(
        plain.request(Request::StreamPtyDetach { id: "x".into() }),
        Response::Error { message } if message.contains("stream_subscribe")
    ));
    let id = spawn_shell(&mut plain);

    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    stream.send(Request::StreamPtyAttach {
        id: "missing-1".into(),
        offset: 0,
    });
    assert_eq!(
        stream.event_where(WAIT, |event| match event {
            StreamEvent::PtyError { id, message } => Some((id, message.contains("unknown"))),
            _ => None,
        }),
        Some(("missing-1".into(), true))
    );
    stream.send(Request::StreamPtyAttach {
        id: id.clone(),
        offset: u64::MAX,
    });
    assert_eq!(
        stream.event_where(WAIT, |event| match event {
            StreamEvent::PtyError { id, message } => Some((id, message.contains("offset"))),
            _ => None,
        }),
        Some((id.clone(), true))
    );
    stream.send(Request::StreamPtyInput {
        id: id.clone(),
        data: vec![b'x'; 64 * 1024 + 1],
        size: None,
    });
    assert_eq!(
        stream.event_where(WAIT, |event| match event {
            StreamEvent::PtyError { message, .. } => Some(message.contains("64 KiB")),
            _ => None,
        }),
        Some(true)
    );
    stream.send(Request::GitStatus);
    assert_eq!(
        stream.event_where(WAIT, |event| match event {
            StreamEvent::Error { message } => Some(message),
            _ => None,
        }),
        Some("git_status is not a stream request".into())
    );

    // The stream still works after the errors.
    stream.send(Request::StreamPtyAttach {
        id: id.clone(),
        offset: 0,
    });
    stream.send(Request::StreamPtyInput {
        id: id.clone(),
        data: b"printf 'still:%s\\n' alive\n".to_vec(),
        size: None,
    });
    read_until(&mut stream, &id, 0, |pushed| {
        contains(pushed, "still:alive")
    });
}

#[test]
fn stream_announces_pty_list_changes_from_other_connections() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let mut requests = daemon.stdio();
    requests.open(&workspace);

    let changed = |stream: &mut StdioDaemon| {
        stream.event_where(WAIT, |event| match event {
            StreamEvent::PtysChanged { generation } => Some(generation),
            _ => None,
        })
    };
    let id = spawn_shell(&mut requests);
    let first = changed(&mut stream).expect("spawn is announced");
    let Response::Ok = requests.request(Request::PtyClose { id }) else {
        panic!("expected close");
    };
    let second = changed(&mut stream).expect("close is announced");
    assert!(second > first);

    // A shell that exits by itself is announced too.
    let id = spawn_shell(&mut requests);
    changed(&mut stream).expect("second spawn is announced");
    stream.send(Request::StreamPtyInput {
        id,
        data: b"exit\n".to_vec(),
        size: None,
    });
    changed(&mut stream).expect("exit is announced");
}

#[test]
fn stream_claims_and_pushes_client_commands_for_its_workspace() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    let other = daemon.temp.path().join("other");
    fs::create_dir(&other).unwrap();
    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let mut poster = daemon.stdio();
    poster.open(&workspace);

    let post = |poster: &mut StdioDaemon, root: Option<String>, action: &str| {
        let Response::ClientCommandQueued { id } = poster.request(Request::ClientCommandPost {
            root,
            command: ClientCommand::RunAction {
                action: action.into(),
            },
        }) else {
            panic!("expected a queued command");
        };
        id
    };
    let early = post(&mut poster, None, "early");
    // Nothing is pushed before the client asks for commands.
    assert!(
        stream
            .event_where(QUIET, |event| match event {
                StreamEvent::ClientCommands { .. } => Some(()),
                _ => None,
            })
            .is_none()
    );
    stream.send(Request::StreamWatchCommands { after: 0 });
    let commands = |stream: &mut StdioDaemon| {
        stream
            .event_where(WAIT, |event| match event {
                StreamEvent::ClientCommands { commands } => Some(
                    commands
                        .into_iter()
                        .map(|command| command.id)
                        .collect::<Vec<_>>(),
                ),
                _ => None,
            })
            .expect("commands are pushed")
    };
    assert_eq!(commands(&mut stream), vec![early]);

    let _elsewhere = post(&mut poster, Some(other.to_str().unwrap().into()), "other");
    let here = post(
        &mut poster,
        Some(workspace.to_str().unwrap().into()),
        "here",
    );
    assert_eq!(commands(&mut stream), vec![here]);
    assert!(matches!(
        poster.request(Request::ClientCommandStatus { id: here }),
        Response::ClientCommandState {
            claimed: true,
            done: false,
            ..
        }
    ));
    // The window finishes a command on its request connection.
    assert_eq!(
        poster.request(Request::ClientCommandDone {
            id: here,
            result: Some("ok".into()),
        }),
        Response::Ok
    );
}

#[test]
fn stream_reports_files_that_change_outside_the_daemon() {
    let daemon = Daemon::start(None);
    let workspace = daemon.workspace();
    fs::create_dir_all(workspace.join("src")).unwrap();
    fs::create_dir_all(workspace.join("node_modules/dep")).unwrap();
    let git = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(&workspace)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
    };
    git(&["init", "-q"]);
    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let watched = |stream: &mut StdioDaemon| {
        stream.event_where(WAIT, |event| match event {
            StreamEvent::FilesWatched { complete } => Some(complete),
            _ => None,
        })
    };
    assert_eq!(watched(&mut stream), Some(true));

    fs::write(workspace.join("node_modules/dep/a.js"), "ignored").unwrap();
    fs::write(workspace.join("src/new.rs"), "fn new() {}").unwrap();
    let changed = |stream: &mut StdioDaemon| {
        stream.event_where(WAIT, |event| match event {
            StreamEvent::FilesChanged {
                files,
                folders,
                git,
                rescan,
            } => Some((files, folders, git, rescan)),
            _ => None,
        })
    };
    assert_eq!(
        changed(&mut stream),
        Some((vec!["src/new.rs".into()], vec!["src".into()], false, false))
    );

    // Asking Git for the status must not wake the watch again.
    let mut client = daemon.stdio();
    client.open(&workspace);
    git(&["add", "."]);
    let (files, _, git_changed, _) = changed(&mut stream).expect("the index changed");
    assert!(git_changed && files.is_empty(), "{files:?}");
    let _ = stream.event_where(QUIET, |_| None::<()>);
    assert!(matches!(
        client.request(Request::GitStatus),
        Response::GitStatus { .. }
    ));
    let quiet = stream.event_where(QUIET, |event| {
        matches!(event, StreamEvent::FilesChanged { .. }).then_some(event)
    });
    assert_eq!(quiet, None);
}

#[test]
fn stream_signals_language_server_activity_for_its_workspace() {
    let temp = tempfile::tempdir().unwrap();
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
    method = msg.get('method')
    if method == 'initialize':
        send({'jsonrpc':'2.0','id':msg['id'],'result':{'capabilities':{'textDocumentSync':1}}})
    elif method == 'textDocument/didOpen':
        doc = msg['params']['textDocument']
        send({'jsonrpc':'2.0','method':'textDocument/publishDiagnostics','params':{'uri':doc['uri'],'version':doc['version'],'diagnostics':[{'message':'pushed','range':{'start':{'line':0,'character':0},'end':{'line':0,'character':1}}}]}})
    elif 'id' in msg:
        send({'jsonrpc':'2.0','id':msg['id'],'result':None})
"#,
    )
    .unwrap();
    let config = serde_json::json!({"lsp": {"servers": [
        {"name": "fake", "command": "python3", "args": [script], "languages": ["python"], "features": ["diagnostics", "hover"]}
    ]}});
    let daemon = Daemon::start_with_config(temp, config);
    let workspace = daemon.workspace();
    fs::write(workspace.join("main.py"), "x").unwrap();

    let mut stream = daemon.stdio();
    stream.subscribe(&workspace);
    let mut language = daemon.stdio();
    language.open(&workspace);
    language.trust();
    let Response::Buffer { revision, .. } = language.request(Request::BufferOpen {
        path: "main.py".into(),
    }) else {
        panic!("expected a buffer");
    };
    let Response::LspResult { .. } = language.request(Request::LspRequest {
        path: "main.py".into(),
        language: "python".into(),
        revision,
        feature: LspFeature::Hover,
        position: Some(outpost_protocol::LspPosition {
            line: 0,
            character: 0,
        }),
    }) else {
        panic!("expected a language result");
    };
    assert!(
        stream
            .event_where(WAIT, |event| match event {
                StreamEvent::LspActivity { generation } => Some(generation),
                _ => None,
            })
            .is_some(),
        "the pushed diagnostics are announced"
    );
    let Response::LspWorkspaceDiagnostics { reports } =
        language.request(Request::LspWorkspaceDiagnostics)
    else {
        panic!("expected diagnostics");
    };
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].items[0]["message"], "pushed");
}
