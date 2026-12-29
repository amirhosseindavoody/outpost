//! Code actions that run before a save: edits of the saved file alone, and a
//! server's commands only where the daemon's configuration names them.

#![cfg(unix)]

mod support;

use outpost_protocol::{Request, Response, WorkspaceEditBufferUpdate};
use serde_json::{Value, json};
use std::fs;
use support::Daemon;

/// `source.organizeImports` is an edit, `source.fixAll` the command its first
/// argument names, and the command edits the file its second argument names.
const SERVER: &str = r#"
import json, sys
command, target = sys.argv[1:3]
def send(message):
    data = json.dumps(message).encode()
    sys.stdout.buffer.write(b'Content-Length: %d\r\n\r\n' % len(data) + data)
    sys.stdout.buffer.flush()
def edit(uri, text):
    top = {'line': 0, 'character': 0}
    return {'changes': {uri: [{'range': {'start': top, 'end': top}, 'newText': text}]}}
while True:
    size = 0
    while (line := sys.stdin.buffer.readline().strip()):
        if line.lower().startswith(b'content-length:'):
            size = int(line.split(b':')[1])
    if not size:
        break
    message = json.loads(sys.stdin.buffer.read(size))
    method, params = message.get('method'), message.get('params', {})
    result = None
    if method == 'initialize':
        result = {'capabilities': {'textDocumentSync': 1}}
    elif method == 'textDocument/codeAction':
        uri = params['textDocument']['uri']
        kind, = params['context']['only']
        if kind == 'source.organizeImports':
            result = [{'title': 'other', 'kind': 'quickfix'}, {'title': 'sort', 'kind': kind + '.fake', 'data': uri}]
        else:
            result = [{'title': 'fix', 'kind': kind, 'command': {'title': 'fix', 'command': command, 'arguments': [uri]}}]
    elif method == 'codeAction/resolve':
        result = {**params, 'edit': edit(params['data'], '# sorted\n')}
    elif method == 'workspace/executeCommand':
        uri = params['arguments'][0].rsplit('/', 1)[0] + '/' + target
        send({'jsonrpc': '2.0', 'id': 'edit', 'method': 'workspace/applyEdit', 'params': {'edit': edit(uri, '# fixed\n')}})
    if 'id' in message and method:
        send({'jsonrpc': '2.0', 'id': message['id'], 'result': result})
"#;

fn save_actions(target: &str, allowed: &[&str]) -> (Vec<WorkspaceEditBufferUpdate>, Value, String) {
    let temp = tempfile::tempdir().unwrap();
    let script = temp.path().join("server.py");
    fs::write(&script, SERVER).unwrap();
    let daemon = Daemon::start_with_config(
        temp,
        json!({"lsp": {"servers": [{
            "name": "fake", "command": "python3", "args": [script, "fake.fix", target],
            "languages": ["python"], "features": ["code_actions"], "timeout_ms": 30_000,
            "commandsOnSave": allowed,
        }]}}),
    );
    let root = daemon.workspace().canonicalize().unwrap();
    fs::write(root.join("main.py"), "x = 1\n").unwrap();
    fs::write(root.join("other.py"), "y = 1\n").unwrap();
    let mut client = daemon.stdio();
    client.open(&root);
    client.trust();
    let opened = client.request(Request::BufferOpen {
        path: "main.py".into(),
    });
    assert!(matches!(opened, Response::Buffer { .. }), "{opened:?}");
    let reply = client.request(Request::LspSaveActions {
        path: "main.py".into(),
        language: "python".into(),
        kinds: vec!["source.organizeImports".into(), "source.fixAll".into()],
    });
    let Response::LspCommandExecuted { result, buffers, .. } = reply else {
        panic!("expected save actions, got {reply:?}");
    };
    let other = fs::read_to_string(root.join("other.py")).unwrap();
    (buffers, result, other)
}

#[test]
fn a_command_runs_on_save_only_when_the_configuration_names_it() {
    let (buffers, result, _) = save_actions("main.py", &[]);
    assert_eq!(buffers.len(), 1);
    assert_eq!(buffers[0].text, "# sorted\nx = 1\n");
    let skipped = result["skipped"][0].as_str().unwrap();
    assert!(skipped.contains("fake.fix"), "{skipped}");

    let (buffers, result, _) = save_actions("main.py", &["fake.fix"]);
    assert_eq!(buffers[0].text, "# fixed\n# sorted\nx = 1\n");
    assert_eq!(result["skipped"], json!([]));
}

#[test]
fn an_allowed_command_still_changes_the_saved_file_alone() {
    let (buffers, _, other) = save_actions("other.py", &["fake.fix"]);
    assert_eq!(buffers[0].text, "# sorted\nx = 1\n");
    assert_eq!(other, "y = 1\n");
}
