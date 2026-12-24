//! Findings a language server only has after a save, such as `cargo check` errors
//! from rust-analyzer.

#![cfg(unix)]

mod support;

use outpost_protocol::{LspFeature, Request, Response};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, StdioDaemon};

const SERVER: &str = include_str!("support/check_on_save_lsp.py");

struct Editor {
    root: PathBuf,
    client: StdioDaemon,
    _daemon: Daemon,
}

impl Editor {
    /// Opens a workspace whose server has the given `textDocumentSync.save`.
    fn new(save: Value, files: &[(&str, &str)]) -> Self {
        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("server.py");
        fs::write(&script, SERVER).unwrap();
        let daemon = Daemon::start_with_config(
            temp,
            json!({"lsp": {"servers": [{
                "name": "checker", "command": "python3", "args": [script, save.to_string()],
                "languages": ["python"], "features": ["diagnostics"], "timeout_ms": 30_000,
            }]}}),
        );
        let root = daemon.workspace().canonicalize().unwrap();
        for (path, text) in files {
            fs::write(root.join(path), text).unwrap();
        }
        let mut client = daemon.stdio();
        client.open(&root);
        client.trust();
        Self {
            root,
            client,
            _daemon: daemon,
        }
    }

    fn open(&mut self, path: &str) -> u64 {
        let reply = self
            .client
            .request(Request::BufferOpen { path: path.into() });
        let Response::Buffer { revision, .. } = reply else {
            panic!("expected buffer for {path}: {reply:?}");
        };
        revision
    }

    fn edit(&mut self, path: &str, revision: u64, text: &str) -> u64 {
        let reply = self.client.request(Request::BufferEdit {
            path: path.into(),
            revision,
            text: text.into(),
        });
        let Response::Buffer { revision, .. } = reply else {
            panic!("expected edited buffer: {reply:?}");
        };
        revision
    }

    fn save(&mut self, path: &str, revision: u64) {
        let reply = self.client.request(Request::BufferSave {
            path: path.into(),
            revision,
        });
        assert!(matches!(reply, Response::Buffer { .. }), "{reply:?}");
    }

    /// What the editor shows for the open file: `source: message` for each finding.
    fn findings(&mut self, path: &str, revision: u64) -> Vec<String> {
        let reply = self.client.request(Request::LspRequest {
            path: path.into(),
            language: "python".into(),
            revision,
            feature: LspFeature::Diagnostics,
            position: None,
        });
        let Response::LspResult { servers, .. } = reply else {
            panic!("expected diagnostics: {reply:?}");
        };
        let [server] = servers.as_slice() else {
            panic!("expected one server: {servers:?}");
        };
        assert_eq!(server.error, None);
        labels(server.result.as_ref().unwrap())
    }

    /// What Problems lists for a file, with the revision it was reported for.
    fn problems(&mut self, path: &str) -> Option<(Option<u64>, Vec<String>)> {
        let reply = self.client.request(Request::LspWorkspaceDiagnostics);
        let Response::LspWorkspaceDiagnostics { reports } = reply else {
            panic!("expected workspace diagnostics: {reply:?}");
        };
        reports
            .iter()
            .find(|report| report.path == path)
            .map(|report| (report.revision, labels(&report.items)))
    }

    /// Waits until the editor and Problems both show exactly `expected`.
    fn wait_for(&mut self, path: &str, revision: u64, expected: &[&str]) {
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            let shown = self.findings(path, revision);
            let listed = self.problems(path);
            if shown == expected
                && listed
                    .as_ref()
                    .is_some_and(|(at, items)| *at == Some(revision) && items == expected)
            {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "wanted {expected:?}, the editor has {shown:?}, Problems has {listed:?}"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn saves(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("saves"))
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

fn labels(items: &Value) -> Vec<String> {
    items
        .as_array()
        .unwrap()
        .iter()
        .map(|item| {
            format!(
                "{}: {}",
                item["source"].as_str().unwrap(),
                item["message"].as_str().unwrap()
            )
        })
        .collect()
}

#[test]
fn checker_errors_show_after_a_save_and_clear_after_the_fix() {
    let mut editor = Editor::new(json!({}), &[("main.py", "fine\n")]);
    let revision = editor.open("main.py");
    editor.wait_for("main.py", revision, &[]);

    // The save alone tells the server the new text: nothing asks for it first.
    let revision = editor.edit("main.py", revision, "native broken\n");
    editor.save("main.py", revision);
    let both = [
        "server: native: native broken",
        "checker: broken: native broken",
    ];
    editor.wait_for("main.py", revision, &both);
    // Asking the server again must not push the checker's finding out.
    assert_eq!(editor.findings("main.py", revision), both);
    assert_eq!(editor.problems("main.py").unwrap().1, both);
    assert_eq!(
        editor.saves(),
        [json!({"document": "native broken\n", "text": null})]
    );

    let revision = editor.edit("main.py", revision, "fine again\n");
    editor.save("main.py", revision);
    editor.wait_for("main.py", revision, &[]);
}

#[test]
fn a_save_is_announced_once_the_server_has_the_saved_text() {
    let mut editor = Editor::new(json!({"includeText": true}), &[("main.py", "one\n")]);
    let revision = editor.open("main.py");
    editor.wait_for("main.py", revision, &[]);
    let mut revision = revision;
    for text in ["two\n", "three broken\n"] {
        revision = editor.edit("main.py", revision, text);
        editor.save("main.py", revision);
        let deadline = Instant::now() + Duration::from_secs(8);
        while editor.saves().last() != Some(&json!({"document": text, "text": text})) {
            assert!(Instant::now() < deadline, "{:?}", editor.saves());
            thread::sleep(Duration::from_millis(20));
        }
    }
    editor.wait_for("main.py", revision, &["checker: broken: three broken"]);
    assert_eq!(editor.saves().len(), 2);
}

#[test]
fn a_server_that_did_not_ask_hears_nothing_about_saves() {
    for save in [json!(null), json!(false)] {
        let mut editor = Editor::new(save, &[("main.py", "one\n")]);
        let revision = editor.open("main.py");
        editor.wait_for("main.py", revision, &[]);
        let revision = editor.edit("main.py", revision, "native broken\n");
        editor.save("main.py", revision);
        thread::sleep(Duration::from_millis(300));
        editor.wait_for("main.py", revision, &["server: native: native broken"]);
        assert_eq!(editor.saves(), Vec::<Value>::new());
    }
}

#[test]
fn an_error_in_a_closed_file_stays_when_the_file_opens() {
    let mut editor = Editor::new(
        json!({}),
        &[("main.py", "fine\n"), ("other.py", "broken\n")],
    );
    let revision = editor.open("main.py");
    editor.wait_for("main.py", revision, &[]);
    let deadline = Instant::now() + Duration::from_secs(8);
    while editor.problems("other.py") != Some((None, vec!["checker: broken: broken".into()])) {
        assert!(Instant::now() < deadline, "no problem for the closed file");
        thread::sleep(Duration::from_millis(20));
    }

    let other = editor.open("other.py");
    assert_eq!(
        editor.findings("other.py", other),
        ["checker: broken: broken"]
    );
    editor.wait_for("other.py", other, &["checker: broken: broken"]);

    // An edit makes the finding's position doubtful, so it goes until the save.
    let other = editor.edit("other.py", other, "\nbroken\n");
    assert_eq!(editor.findings("other.py", other), Vec::<String>::new());
    editor.save("other.py", other);
    editor.wait_for("other.py", other, &["checker: broken: broken"]);
}
