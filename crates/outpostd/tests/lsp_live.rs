//! Runs against the upstream releases and keeps them in ~/.cache/outpost/lsp.
//! cargo test --locked -p outpostd --test lsp_live -- --ignored --nocapture

#![cfg(target_os = "linux")]

mod support;

use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use outpost_protocol::{
    BufferRevision, LspFeature, LspInstallStage, LspPosition, LspServerInfo, LspServerState,
    Request, Response,
};
use serde_json::{Value, json};
use support::{Daemon, StdioDaemon};

fn start(server: &str) -> (Daemon, PathBuf, StdioDaemon) {
    let daemon = Daemon::start_live(json!({"lsp": {"servers": [{"name": server}]}}));
    let root = daemon.workspace().canonicalize().unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    client.trust();
    (daemon, root, client)
}

fn open(client: &mut StdioDaemon, root: &Path, path: &str, text: &str) -> u64 {
    fs::write(root.join(path), text).unwrap();
    let reply = client.request(Request::BufferOpen { path: path.into() });
    let Response::Buffer { revision, .. } = reply else {
        panic!("expected buffer for {path}: {reply:?}");
    };
    revision
}

fn status(client: &mut StdioDaemon, name: &str) -> LspServerInfo {
    let reply = client.request(Request::LspServerStatus);
    let Response::LspServerStatuses { servers } = reply else {
        panic!("expected server statuses: {reply:?}");
    };
    servers
        .into_iter()
        .find(|server| server.name == name)
        .unwrap()
}

fn wait_for_server(client: &mut StdioDaemon, name: &str) {
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        let server = status(client, name);
        if let Some(pid) = server.pid {
            assert_eq!(server.state, LspServerState::Running);
            let exe = fs::read_link(format!("/proc/{pid}/exe")).unwrap();
            let cache = PathBuf::from(std::env::var_os("HOME").unwrap())
                .join(".cache/outpost/lsp")
                .join(name)
                .canonicalize()
                .unwrap();
            assert!(exe.starts_with(&cache), "{name} ran from {exe:?}");
            let source = if let Some(install) = server.install {
                assert_eq!(install.stage, LspInstallStage::Ready);
                "installed"
            } else {
                "cached"
            };
            eprintln!("{name} {source} and running from {}", exe.display());
            return;
        }
        assert!(
            server.state != LspServerState::Error && Instant::now() < deadline,
            "failed to start {name}: {server:?}"
        );
        thread::sleep(Duration::from_millis(100));
    }
}

fn feature(
    client: &mut StdioDaemon,
    name: &str,
    path: &str,
    language: &str,
    revision: u64,
    feature: LspFeature,
) -> Value {
    let reply = client.request(Request::LspRequest {
        path: path.into(),
        language: language.into(),
        revision,
        feature,
        position: None,
    });
    let Response::LspResult {
        revision: returned,
        servers,
    } = reply
    else {
        panic!("expected {feature:?} for {path}: {reply:?}");
    };
    assert_eq!(returned, revision);
    let [server] = servers.as_slice() else {
        panic!("expected one {feature:?} result: {servers:?}");
    };
    assert_eq!(server.name, name);
    assert_eq!(server.error, None, "{feature:?} for {path} from {name}");
    server.result.clone().expect("language server result")
}

fn assert_diagnostic(
    client: &mut StdioDaemon,
    name: &str,
    path: &str,
    language: &str,
    revision: u64,
    matches: impl Fn(&Value) -> bool,
) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let items = feature(
            client,
            name,
            path,
            language,
            revision,
            LspFeature::Diagnostics,
        );
        if items.as_array().unwrap().iter().any(&matches) {
            let reply = client.request(Request::LspWorkspaceDiagnostics);
            let Response::LspWorkspaceDiagnostics { reports } = reply else {
                panic!("expected workspace diagnostics: {reply:?}");
            };
            assert!(
                reports.iter().any(|report| report.server == name
                    && report.path == path
                    && report.revision == Some(revision)
                    && report.items.as_array().unwrap().iter().any(&matches)),
                "{reports:?}"
            );
            return;
        }
        assert!(
            Instant::now() < deadline,
            "{name} diagnostics for {path}: {items}"
        );
        thread::sleep(Duration::from_millis(100));
    }
}

fn assert_format(
    client: &mut StdioDaemon,
    root: &Path,
    name: &str,
    path: &str,
    language: &str,
    revision: u64,
    expected: &str,
) {
    let edits = feature(
        client,
        name,
        path,
        language,
        revision,
        LspFeature::Formatting,
    );
    assert!(
        edits.as_array().is_some_and(|edits| !edits.is_empty()),
        "{edits}"
    );
    let uri = format!("file://{}", root.join(path).display())
        .replace('%', "%25")
        .replace(' ', "%20");
    assert_workspace_edit(
        client,
        path,
        revision,
        json!({"changes": {uri: edits}}),
        expected,
    );
}

fn assert_workspace_edit(
    client: &mut StdioDaemon,
    path: &str,
    revision: u64,
    edit: Value,
    expected: &str,
) {
    let reply = client.request(Request::LspWorkspaceEditPreview {
        title: None,
        edit,
        known_revisions: vec![BufferRevision {
            path: path.into(),
            revision,
        }],
    });
    let Response::LspWorkspaceEditPreviewed { files, .. } = reply else {
        panic!("expected edit preview for {path}: {reply:?}");
    };
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, path);
    assert_eq!(files[0].new_text, expected);
}

#[test]
#[ignore = "downloads Ruff into the real daemon cache"]
fn ruff_diagnostics_formatting_and_organize_imports() {
    let (_daemon, root, mut client) = start("ruff");
    let syntax = open(&mut client, &root, "bad.py", "import os\nx = = 1\n");
    let lint = open(&mut client, &root, "unused.py", "import os\n");
    let messy = open(&mut client, &root, "messy.py", "x=[1,2]\n");
    let imports = open(
        &mut client,
        &root,
        "imports.py",
        "import sys\nimport os\n\nprint(os, sys)\n",
    );
    wait_for_server(&mut client, "ruff");
    assert_diagnostic(&mut client, "ruff", "bad.py", "python", syntax, |item| {
        item["severity"] == 1 && item["range"]["start"]["line"] == 1
    });
    assert_diagnostic(&mut client, "ruff", "unused.py", "python", lint, |item| {
        item["code"] == "F401"
    });
    assert_format(
        &mut client,
        &root,
        "ruff",
        "messy.py",
        "python",
        messy,
        "x = [1, 2]\n",
    );
    let start = LspPosition {
        line: 0,
        character: 0,
    };
    let reply = client.request(Request::LspCodeActions {
        path: "imports.py".into(),
        language: "python".into(),
        revision: imports,
        start,
        end: start,
        diagnostics: vec![],
        only: vec!["source.organizeImports".into()],
    });
    let Response::LspResult { servers, .. } = reply else {
        panic!("expected Ruff code actions: {reply:?}");
    };
    let [ruff] = servers.as_slice() else {
        panic!("expected Ruff: {servers:?}");
    };
    assert_eq!(ruff.name, "ruff");
    assert_eq!(ruff.error, None);
    let mut action = ruff
        .result
        .as_ref()
        .and_then(Value::as_array)
        .and_then(|actions| {
            actions.iter().find(|action| {
                action["kind"].as_str().is_some_and(|kind| {
                    kind == "source.organizeImports" || kind.starts_with("source.organizeImports.")
                })
            })
        })
        .cloned()
        .unwrap_or_else(|| panic!("expected Ruff organize imports action: {ruff:?}"));
    if action["edit"].is_null() {
        let reply = client.request(Request::LspCodeActionResolve {
            server: "ruff".into(),
            action,
        });
        let Response::LspCodeActionResolved {
            action: resolved, ..
        } = reply
        else {
            panic!("expected resolved Ruff action: {reply:?}");
        };
        action = resolved;
    }
    assert_workspace_edit(
        &mut client,
        "imports.py",
        imports,
        action["edit"].clone(),
        "import os\nimport sys\n\nprint(os, sys)\n",
    );
}

#[test]
#[ignore = "downloads ty into the real daemon cache"]
fn ty_diagnostics() {
    let (_daemon, root, mut client) = start("ty");
    let revision = open(&mut client, &root, "bad.py", "x: int = \"text\"\n");
    wait_for_server(&mut client, "ty");
    assert_diagnostic(&mut client, "ty", "bad.py", "python", revision, |item| {
        item["code"] == "invalid-assignment"
    });
}

#[test]
#[ignore = "downloads Tombi into the real daemon cache"]
fn tombi_formatting() {
    let (_daemon, root, mut client) = start("tombi");
    let revision = open(&mut client, &root, "data.toml", "key=[1,2]\n");
    wait_for_server(&mut client, "tombi");
    assert_format(
        &mut client,
        &root,
        "tombi",
        "data.toml",
        "toml",
        revision,
        "key = [1, 2]\n",
    );
}

#[test]
#[ignore = "downloads clangd into the real daemon cache"]
fn clangd_diagnostics() {
    let (_daemon, root, mut client) = start("clangd");
    let revision = open(
        &mut client,
        &root,
        "bad.c",
        "int main(void) { return missing; }\n",
    );
    wait_for_server(&mut client, "clangd");
    assert_diagnostic(&mut client, "clangd", "bad.c", "c", revision, |item| {
        item["severity"] == 1
            && item["message"]
                .as_str()
                .is_some_and(|msg| msg.contains("missing"))
    });
}

#[test]
#[ignore = "downloads the JSON language server into the real daemon cache"]
fn json_diagnostics() {
    let (_daemon, root, mut client) = start("json");
    let revision = open(&mut client, &root, "bad.json", "{\"key\": }\n");
    wait_for_server(&mut client, "json");
    assert_diagnostic(&mut client, "json", "bad.json", "json", revision, |item| {
        item["severity"] == 1
    });
}

#[test]
#[ignore = "downloads rust-analyzer into the real daemon cache and uses rustfmt"]
fn rust_analyzer_formatting() {
    let (_daemon, root, mut client) = start("rust-analyzer");
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname = \"lsp-live\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    )
    .unwrap();
    fs::create_dir(root.join("src")).unwrap();
    let path = "src/main.rs";
    let revision = open(&mut client, &root, path, "fn main(){let _value=1;}\n");
    wait_for_server(&mut client, "rust-analyzer");
    assert_format(
        &mut client,
        &root,
        "rust-analyzer",
        path,
        "rust",
        revision,
        "fn main() {\n    let _value = 1;\n}\n",
    );
}
