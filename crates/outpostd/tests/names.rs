//! Definitions and usages by name where no language server answers.

#![cfg(unix)]

mod support;

use support::Daemon;
use outpost_protocol::{LspFeature, LspPosition, LspServerResult, Request, Response};
use std::fs;

#[test]
fn definitions_and_usages_come_by_name_without_a_server_and_from_the_open_text() {
    let daemon = Daemon::start_with_config(
        tempfile::tempdir().unwrap(),
        serde_json::json!({"lsp": {"servers": []}}),
    );
    let root = daemon.workspace().canonicalize().unwrap();
    fs::write(root.join("lib.zig"), "const x = 1;\nfn shape(a: u8) u8 {\n").unwrap();
    fs::write(root.join("main.zig"), "const y = shape(2);\n").unwrap();
    let mut client = daemon.stdio();
    // The workspace isn't trusted: this runs no program.
    client.open(&root);
    let Response::Buffer { revision, .. } = client.request(Request::BufferOpen { path: "main.zig".into() }) else {
        panic!("no buffer");
    };
    let mut ask = |feature| -> Vec<LspServerResult> {
        let reply = client.request(Request::LspRequest {
            path: "main.zig".into(),
            language: "zig".into(),
            revision,
            feature,
            position: Some(LspPosition { line: 0, character: 12 }),
        });
        let Response::LspResult { servers, .. } = reply else {
            panic!("{reply:?}");
        };
        servers
    };
    let definition = ask(LspFeature::Definition);
    let places = definition[0].result.as_ref().unwrap().as_array().unwrap();
    assert_eq!(definition[0].name, "search by name");
    assert_eq!(places.len(), 1);
    assert!(places[0]["uri"].as_str().unwrap().ends_with("/lib.zig"));
    assert_eq!(places[0]["range"]["start"], serde_json::json!({"line": 1, "character": 3}));
    let usages = ask(LspFeature::References);
    assert_eq!(usages[0].result.as_ref().unwrap().as_array().unwrap().len(), 2);
    assert_eq!(ask(LspFeature::Hover), []);
}
