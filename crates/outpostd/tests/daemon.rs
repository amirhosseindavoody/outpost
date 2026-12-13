#![cfg(unix)]

use outpost_protocol::{
    EntryKind, Request, Response, TerminalSize, VERSION, read_frame, write_frame,
};
use std::fs;
use std::io::{self, BufReader};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::TempDir;

struct Daemon {
    temp: TempDir,
    process: Child,
}

impl Daemon {
    fn start(shell: Option<&Path>) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let config = match shell {
            Some(shell) => {
                serde_json::json!({ "terminal": { "shell": shell, "args": ["configured"] } })
            }
            None => serde_json::json!({}),
        };
        fs::write(temp.path().join("config.json"), config.to_string()).unwrap();
        let process = Self::command(temp.path()).arg("--socket").spawn().unwrap();
        let daemon = Self { temp, process };
        let deadline = Instant::now() + Duration::from_secs(5);
        while UnixStream::connect(daemon.socket()).is_err() {
            assert!(Instant::now() < deadline, "daemon did not start");
            thread::sleep(Duration::from_millis(10));
        }
        daemon
    }

    fn command(temp: &Path) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_outpostd"));
        command
            .env("OUTPOST_RUNTIME_DIR", temp.join("run"))
            .env("OUTPOST_CONFIG", temp.join("config.json"))
            .env("SHELL", "/bin/sh");
        command
    }

    fn socket(&self) -> PathBuf {
        self.temp.path().join("run/outpostd.sock")
    }

    fn workspace(&self) -> PathBuf {
        let root = self.temp.path().join("project files");
        fs::create_dir(&root).unwrap();
        root
    }

    fn stdio(&self) -> StdioDaemon {
        let mut process = Self::command(self.temp.path())
            .arg("--stdio")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = process.stdin.take().unwrap();
        let mut output = BufReader::new(process.stdout.take().unwrap());
        let (sender, replies) = mpsc::channel();
        thread::spawn(move || {
            loop {
                match read_frame(&mut output) {
                    Ok(Some(response)) => {
                        if sender.send(Ok(response)).is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        let _ = sender.send(Err(error));
                        break;
                    }
                }
            }
        });
        StdioDaemon {
            process,
            input,
            replies,
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

struct StdioDaemon {
    process: Child,
    input: ChildStdin,
    replies: Receiver<io::Result<Response>>,
}

impl StdioDaemon {
    fn request(&mut self, request: Request) -> Response {
        write_frame(&mut self.input, &request).unwrap();
        self.replies
            .recv_timeout(Duration::from_secs(5))
            .expect("daemon reply")
            .expect("valid response frame")
    }

    fn open(&mut self, workspace: &Path) {
        assert_eq!(
            self.request(Request::Hello { version: VERSION }),
            Response::Hello { version: VERSION }
        );
        assert_eq!(
            self.request(Request::Open {
                path: workspace.to_str().unwrap().into()
            }),
            Response::Opened {
                root: workspace.to_str().unwrap().into()
            }
        );
    }
}

impl Drop for StdioDaemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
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
