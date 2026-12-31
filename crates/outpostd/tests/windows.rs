//! The daemon on Windows: its socket, its files, a terminal and Git.

#![cfg(windows)]

use outpost_protocol::{Request, Response, VERSION, local, read_frame, write_frame};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

struct Daemon {
    stream: local::Stream,
    _folder: tempfile::TempDir,
    project: PathBuf,
}

impl Daemon {
    fn start() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let project = folder.path().join("a project");
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(project.join("src/main.rs"), "fn main() {}\r\n").unwrap();
        // One test alone starts a daemon in this process, so these are its own.
        // SAFETY: nothing else reads or writes the environment meanwhile.
        unsafe {
            std::env::set_var("OUTPOST_RUNTIME_DIR", folder.path().join("run"));
            for name in ["USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
                std::env::set_var(name, folder.path());
            }
        }
        let stream = local::connect_or_start(env!("CARGO_BIN_EXE_outpostd").as_ref()).unwrap();
        let mut daemon = Self { stream, _folder: folder, project };
        assert_eq!(daemon.ask(Request::Hello { version: VERSION }), Response::Hello { version: VERSION });
        daemon
    }

    fn ask(&mut self, request: Request) -> Response {
        write_frame(&mut self.stream, &request).unwrap();
        read_frame(&mut self.stream).unwrap().unwrap()
    }

    fn json(&mut self, request: Request) -> serde_json::Value {
        let response = self.ask(request);
        assert!(!matches!(response, Response::Error { .. }), "{response:?}");
        serde_json::to_value(response).unwrap()
    }
}

impl Drop for Daemon {
    /// A test that fails leaves no daemon behind either.
    fn drop(&mut self) {
        let _ = write_frame(&mut self.stream, &Request::DaemonStop);
        let _ = read_frame::<Response>(&mut self.stream);
    }
}

fn git(folder: &Path, args: &[&str]) {
    let output = Command::new("git").current_dir(folder).args(args).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

#[test]
fn serves_a_folder_a_terminal_and_git() {
    let mut daemon = Daemon::start();
    let project = daemon.project.clone();
    git(&project, &["init", "-q"]);
    let opened = daemon.json(Request::Open { path: project.to_str().unwrap().into() });
    let root = opened["root"].as_str().unwrap();
    assert!(root.ends_with("/a project") && !root.contains('\\') && !root.contains('?'), "{root}");

    let listed = daemon.json(Request::List { path: "src".into() }).to_string();
    assert!(listed.contains("main.rs"), "{listed}");
    let found = daemon.json(Request::QuickOpen { query: "main".into(), limit: 10 }).to_string();
    assert!(found.contains("src/main.rs"), "{found}");

    daemon.json(Request::ExplorerCreate { path: "new/notes.txt".into(), directory: false });
    let taken = daemon.ask(Request::ExplorerRename { from: "new/notes.txt".into(), to: "src/main.rs".into(), overwrite: false });
    assert!(matches!(taken, Response::Error { .. }), "{taken:?}");
    daemon.json(Request::ExplorerRename { from: "new/notes.txt".into(), to: "src/notes.txt".into(), overwrite: false });
    assert!(project.join("src/notes.txt").is_file());

    let status = daemon.json(Request::GitStatus).to_string();
    assert!(status.contains("src/"), "{status}");

    let opened = daemon.json(Request::BufferOpen { path: "src/main.rs".into() }).to_string();
    assert!(opened.contains("fn main() {}") && opened.contains("crlf"), "{opened}");

    let Response::TerminalSpawned { id, shell } = daemon.ask(Request::TerminalSpawn { rows: 24, cols: 80 }) else {
        panic!("no terminal");
    };
    let mut say_and_wait = |line: &[u8], answer: &str| {
        daemon.json(Request::TerminalWrite { id, data: line.to_vec() });
        let started = Instant::now();
        let mut text = String::new();
        while !text.contains(answer) {
            assert!(started.elapsed() < Duration::from_secs(40), "{shell} said {text:?}");
            let Response::TerminalOutput { data, .. } = daemon.ask(Request::TerminalRead { id }) else {
                panic!("no output");
            };
            // A console asks where the cursor is before it says anything.
            if data.windows(4).any(|bytes| bytes == b"\x1b[6n") {
                daemon.json(Request::TerminalWrite { id, data: b"\x1b[1;1R".to_vec() });
            }
            text.push_str(&String::from_utf8_lossy(&data));
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    say_and_wait(b"echo outpost-$(6 * 7)\r\n", "outpost-42");
    // Ctrl+C stops a program that would run for good.
    say_and_wait(b"ping -t 127.0.0.1\r\n", "TTL=");
    // Until the shell asks for a line again, it may drop what is typed.
    say_and_wait(b"\x03", "a project>");
    say_and_wait(b"echo again-$(6 * 7)\r\n", "again-42");
    daemon.json(Request::TerminalClose { id });
}
