//! Blocks the daemon serves, in Rex's shape: every kind lists its methods
//! with a description and JSON schemas for their input and output, every
//! instance has an id (`<kind>:<key>`) and an activity, and a call names an
//! instance, a method and its arguments. Terminals and agent sessions are the
//! daemon's own resources; `files` and `workspace` are one instance per
//! workspace. The calls map onto the requests the daemon already serves (see
//! `Session::block_call` in server.rs), so a block method can do nothing a
//! client could not.

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{AgentStatus, BlockKindInfo, BlockMethod};
use serde_json::{Value, json};

/// The latest explorer selection a window reported, per workspace root.
static SELECTIONS: std::sync::Mutex<std::collections::BTreeMap<String, (Vec<String>, u64)>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());
const MAX_SELECTION: usize = 1000;

/// Keeps a window's explorer selection for the files block's `selection`.
pub(crate) fn set_selection(root: &str, paths: Vec<String>, at_ms: u64) -> Result<()> {
    ensure!(
        paths.len() <= MAX_SELECTION,
        "select at most {MAX_SELECTION} paths"
    );
    ensure!(
        paths.iter().all(|path| path.len() <= 4096
            && !std::path::Path::new(path).has_root()
            && !path.split('/').any(|part| part == "..")),
        "selection paths are workspace-relative"
    );
    SELECTIONS
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .insert(root.to_owned(), (paths, at_ms));
    Ok(())
}

/// The workspace's latest explorer selection and when it was made, if any.
pub(crate) fn selection(root: &str) -> Option<(Vec<String>, u64)> {
    SELECTIONS
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .get(root)
        .cloned()
}

/// Kinds the daemon serves itself; a window can't report a kind by one of
/// these names.
const DAEMON_KINDS: [&str; 5] = ["terminal", "agent", "files", "workspace", "lsp"];
const MAX_WINDOW_KINDS: usize = 64;
const MAX_WINDOW_METHODS: usize = 64;
const MAX_WINDOW_BLOCKS: usize = 2000;

/// What one window connection last reported: the kinds it serves and the
/// instances it shows, by workspace root and connection id.
type WindowReport = (Vec<BlockKindInfo>, Vec<outpost_protocol::BlockInstance>);
static WINDOWS: std::sync::Mutex<std::collections::BTreeMap<(String, u64), WindowReport>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

fn windows()
-> std::sync::MutexGuard<'static, std::collections::BTreeMap<(String, u64), WindowReport>> {
    WINDOWS.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn valid_name(name: &str, max: usize, extra: char) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|first| first.is_ascii_lowercase())
        && name.len() <= max
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == extra)
}

/// Keeps a window's kinds and instances (`window_blocks`), replacing what the
/// same connection reported before.
pub(crate) fn set_window(
    root: &str,
    connection: u64,
    mut kinds: Vec<BlockKindInfo>,
    blocks: Vec<outpost_protocol::BlockInstance>,
) -> Result<()> {
    ensure!(
        kinds.len() <= MAX_WINDOW_KINDS,
        "a window serves at most {MAX_WINDOW_KINDS} kinds"
    );
    ensure!(
        blocks.len() <= MAX_WINDOW_BLOCKS,
        "a window reports at most {MAX_WINDOW_BLOCKS} blocks"
    );
    for kind in &mut kinds {
        ensure!(
            valid_name(&kind.kind, 32, '-') && !DAEMON_KINDS.contains(&kind.kind.as_str()),
            "a window can't serve a kind named {:?}",
            kind.kind
        );
        ensure!(
            kind.methods.len() <= MAX_WINDOW_METHODS,
            "{} has too many methods",
            kind.kind
        );
        ensure!(
            kind.title.len() <= 200 && kind.description.len() <= 2000,
            "{}'s title or description is too long",
            kind.kind
        );
        for method in &kind.methods {
            ensure!(
                valid_name(&method.name, 32, '_') && method.name != "new",
                "{} has a method named {:?}",
                kind.kind,
                method.name
            );
            ensure!(
                method.description.len() <= 2000,
                "{}.{}'s description is too long",
                kind.kind,
                method.name
            );
        }
        kind.window = true;
        kind.creatable = false;
    }
    for block in &blocks {
        ensure!(
            kinds.iter().any(|kind| kind.kind == block.kind),
            "block {} has a kind the window doesn't serve",
            block.id
        );
        ensure!(
            block.id == block.kind || block.id.starts_with(&format!("{}:", block.kind)),
            "block {} doesn't start with its kind",
            block.id
        );
        ensure!(
            block.id.len() <= 4200 && block.title.len() <= 1000,
            "block {} is too long",
            block.id
        );
    }
    windows().insert((root.to_owned(), connection), (kinds, blocks));
    Ok(())
}

/// Forgets what a connection reported, when it closes.
pub(crate) fn drop_window(connection: u64) {
    windows().retain(|(_, owner), _| *owner != connection);
}

/// The kinds the workspace's windows serve, one of each name.
pub(crate) fn window_kinds(root: &str) -> Vec<BlockKindInfo> {
    let mut kinds: Vec<BlockKindInfo> = Vec::new();
    for ((owner, _), (reported, _)) in windows().iter() {
        if owner != root {
            continue;
        }
        for kind in reported {
            if !kinds.iter().any(|known| known.kind == kind.kind) {
                kinds.push(kind.clone());
            }
        }
    }
    kinds
}

/// The instances the workspace's windows show, one of each id.
pub(crate) fn window_blocks(root: &str) -> Vec<outpost_protocol::BlockInstance> {
    let mut blocks: Vec<outpost_protocol::BlockInstance> = Vec::new();
    for ((owner, _), (_, reported)) in windows().iter() {
        if owner != root {
            continue;
        }
        for block in reported {
            if !blocks.iter().any(|known| known.id == block.id) {
                blocks.push(block.clone());
            }
        }
    }
    blocks
}

/// A window kind's methods, or None when no window serves `kind`.
pub(crate) fn window_methods(root: &str, kind: &str) -> Option<Vec<BlockMethod>> {
    if DAEMON_KINDS.contains(&kind) {
        return None;
    }
    window_kinds(root)
        .into_iter()
        .find(|info| info.kind == kind)
        .map(|info| info.methods)
}

/// A window's answer to a `block_call` client command: the value of
/// `{"ok":true,"value":…}`, or the message of `{"ok":false,"error":"…"}`.
pub(crate) fn window_result(raw: &str) -> Result<Value> {
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        anyhow::anyhow!(
            "the window answered: {}",
            raw.chars().take(200).collect::<String>()
        )
    })?;
    if parsed["ok"].as_bool() == Some(true) {
        return Ok(parsed.get("value").cloned().unwrap_or(Value::Null));
    }
    bail!(
        "{}",
        parsed["error"]
            .as_str()
            .unwrap_or("the window couldn't run the call")
    )
}

fn method(name: &str, description: &str, input: Value, output: Value) -> BlockMethod {
    BlockMethod {
        name: name.to_owned(),
        description: description.to_owned(),
        input_schema: input,
        output_schema: output,
    }
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": properties, "required": required, "additionalProperties": false })
}

fn empty() -> Value {
    object(json!({}), &[])
}

fn session_schema() -> Value {
    json!({ "type": "object", "description": "An agent session: id, agent, title, status and times." })
}

pub fn kinds() -> Vec<BlockKindInfo> {
    vec![
        BlockKindInfo {
            roles: vec!["terminal".into()],
            kind: "terminal".into(),
            title: "Terminal".into(),
            description: "A shell the daemon runs in the workspace.".into(),
            creatable: true,
            window: false,
            methods: vec![
                method(
                    "new",
                    "Starts a shell in the workspace root.",
                    object(
                        json!({
                            "rows": { "type": "integer", "minimum": 2 },
                            "cols": { "type": "integer", "minimum": 2 },
                            "show": { "type": "boolean", "description": "Show it in the window's dock." },
                            "beside": { "type": "string", "description": "Show it in the window beside this block, such as your own OUTPOST_BLOCK." }
                        }),
                        &[],
                    ),
                    object(json!({ "id": { "type": "string" } }), &["id"]),
                ),
                method(
                    "snapshot",
                    "What the terminal shows now: the end of its output as plain text, without escape sequences.",
                    object(
                        json!({ "lines": { "type": "integer", "minimum": 1, "maximum": 2000, "description": "How many lines from the end (default 50)." } }),
                        &[],
                    ),
                    object(
                        json!({ "text": { "type": "string" }, "offset": { "type": "integer" } }),
                        &["text", "offset"],
                    ),
                ),
                method(
                    "read",
                    "Raw output from byte `offset` (0 for all the daemon kept), and the offset to read from next.",
                    object(
                        json!({ "offset": { "type": "integer", "minimum": 0 } }),
                        &[],
                    ),
                    object(
                        json!({ "text": { "type": "string" }, "offset": { "type": "integer" }, "eof": { "type": "boolean" } }),
                        &["text", "offset", "eof"],
                    ),
                ),
                method(
                    "send",
                    "Types `text` into the shell. End it with \\r to run a line.",
                    object(
                        json!({ "text": { "type": "string", "maxLength": 65536 } }),
                        &["text"],
                    ),
                    empty(),
                ),
                method(
                    "format",
                    "Turns raw terminal output into plain text: escape sequences out, carriage returns applied.",
                    object(json!({ "text": { "type": "string" } }), &["text"]),
                    object(json!({ "text": { "type": "string" } }), &["text"]),
                ),
                method("close", "Ends the shell.", empty(), empty()),
            ],
        },
        BlockKindInfo {
            roles: vec!["agent".into()],
            kind: "agent".into(),
            title: "Agent session".into(),
            description: "A structured agent session (ACP or Cursor) in the workspace.".into(),
            creatable: true,
            window: false,
            methods: vec![
                method(
                    "new",
                    "Starts a session of a configured agent with a first prompt.",
                    object(
                        json!({
                            "agent": { "type": "string", "description": "The agent's name in the daemon configuration." },
                            "prompt": { "type": "string" },
                            "model": { "type": "string" },
                            "cwd": { "type": "string", "description": "A folder inside the workspace." },
                            "show": { "type": "boolean", "description": "Show it in the window's dock." },
                            "beside": { "type": "string", "description": "Show it in the window beside this block, such as your own OUTPOST_BLOCK." }
                        }),
                        &["agent", "prompt"],
                    ),
                    object(json!({ "id": { "type": "string" } }), &["id"]),
                ),
                method("status", "The session's state.", empty(), session_schema()),
                method(
                    "prompt",
                    "Sends a follow-up message.",
                    object(json!({ "text": { "type": "string" } }), &["text"]),
                    session_schema(),
                ),
                method(
                    "transcript",
                    "The session's events after sequence number `after` (0 for all).",
                    object(json!({ "after": { "type": "integer", "minimum": 0 } }), &[]),
                    object(
                        json!({ "session": session_schema(), "events": { "type": "array" } }),
                        &["session", "events"],
                    ),
                ),
                method(
                    "cancel",
                    "Stops the turn under way.",
                    empty(),
                    session_schema(),
                ),
                method(
                    "answer",
                    "Answers a permission request the session waits on with one of its options (see `outpost block call workspace prompts`). No option declines it. The first answer from any window or the CLI wins.",
                    object(
                        json!({ "request": { "type": "string" }, "option": { "type": "string" } }),
                        &["request"],
                    ),
                    session_schema(),
                ),
                method("close", "Ends the session.", empty(), empty()),
            ],
        },
        BlockKindInfo {
            roles: Vec::new(),
            kind: "files".into(),
            title: "Files".into(),
            description: "The workspace's files: list, inspect and read them.".into(),
            creatable: false,
            window: false,
            methods: vec![
                method(
                    "list",
                    "The entries of a folder (\"\" or \".\" for the root).",
                    object(json!({ "path": { "type": "string" } }), &[]),
                    object(json!({ "entries": { "type": "array" } }), &["entries"]),
                ),
                method(
                    "stat",
                    "What a path is: kind, size, modified time, symlink target and sniffed content kind.",
                    object(json!({ "path": { "type": "string" } }), &["path"]),
                    json!({ "type": "object" }),
                ),
                method(
                    "selection",
                    "What the user selected in an outpost window's explorer, workspace-relative, and when (ms since 1970). Empty when nothing is selected.",
                    empty(),
                    object(
                        json!({ "paths": { "type": "array", "items": { "type": "string" } }, "at_ms": { "type": "integer" } }),
                        &["paths"],
                    ),
                ),
                method(
                    "touched",
                    "The files agent sessions read or edited in the last 15 minutes: each `path`, `session`, `kind` (`read` or `edited`) and `at_ms`, newest first.",
                    empty(),
                    object(json!({ "touches": { "type": "array" } }), &["touches"]),
                ),
                method(
                    "read",
                    "Up to 1 MiB from `offset`. Text comes as `text`; anything else as base64 in `base64`.",
                    object(
                        json!({ "path": { "type": "string" }, "offset": { "type": "integer", "minimum": 0 }, "len": { "type": "integer", "minimum": 1 } }),
                        &["path"],
                    ),
                    object(
                        json!({ "text": { "type": "string" }, "base64": { "type": "string" }, "size": { "type": "integer" }, "eof": { "type": "boolean" } }),
                        &["size", "eof"],
                    ),
                ),
            ],
        },
        BlockKindInfo {
            roles: vec!["language".into()],
            kind: "lsp".into(),
            title: "Language servers".into(),
            description: "The workspace's language servers: the configured ones and those packages add.".into(),
            creatable: false,
            window: false,
            methods: vec![
                method(
                    "status",
                    "Each language server: its languages, state, process and last error.",
                    empty(),
                    object(json!({ "servers": { "type": "array" } }), &["servers"]),
                ),
                method(
                    "control",
                    "Starts, stops or restarts one language server by name.",
                    object(
                        json!({ "server": { "type": "string" }, "action": { "enum": ["start", "stop", "restart"] } }),
                        &["server", "action"],
                    ),
                    object(json!({ "servers": { "type": "array" } }), &["servers"]),
                ),
                method(
                    "logs",
                    "The last lines a language server wrote to its log.",
                    object(
                        json!({ "server": { "type": "string" }, "tail": { "type": "integer", "minimum": 1, "maximum": 200 } }),
                        &["server"],
                    ),
                    object(json!({ "entries": { "type": "array" } }), &["entries"]),
                ),
            ],
        },
        BlockKindInfo {
            roles: Vec::new(),
            kind: "workspace".into(),
            title: "Workspace window".into(),
            description: "The outpost windows showing this workspace.".into(),
            creatable: false,
            window: false,
            methods: vec![
                method(
                    "open",
                    "Opens a file at an optional line and column in the window.",
                    object(
                        json!({ "path": { "type": "string" }, "line": { "type": "integer", "minimum": 1 }, "column": { "type": "integer", "minimum": 1 } }),
                        &["path"],
                    ),
                    object(json!({ "queued": { "type": "integer" } }), &["queued"]),
                ),
                method(
                    "run",
                    "Runs a command from the window's palette by its id (see `outpost api list`).",
                    object(json!({ "action": { "type": "string" } }), &["action"]),
                    object(json!({ "queued": { "type": "integer" } }), &["queued"]),
                ),
                method(
                    "prompts",
                    "The permission requests the workspace's agent sessions wait on, with their options.",
                    empty(),
                    object(json!({ "prompts": { "type": "array" } }), &["prompts"]),
                ),
                method(
                    "show",
                    "Shows text in a read-only tab.",
                    object(
                        json!({ "title": { "type": "string" }, "text": { "type": "string" } }),
                        &["title", "text"],
                    ),
                    object(json!({ "queued": { "type": "integer" } }), &["queued"]),
                ),
            ],
        },
    ]
}

pub fn methods_of(kind: &str) -> Result<Vec<BlockMethod>> {
    kinds()
        .into_iter()
        .find(|info| info.kind == kind)
        .map(|info| info.methods)
        .with_context(|| format!("unknown block kind {kind}"))
}

/// Splits `<kind>:<key>`; `files` and `workspace` have no key.
pub fn split_id(id: &str) -> Result<(&str, &str)> {
    match id.split_once(':') {
        Some((kind, key)) if !kind.is_empty() && !key.is_empty() => Ok((kind, key)),
        // A kind with one instance per workspace: files, workspace, or a
        // window's settings and history.
        None if !id.is_empty() => Ok((id, "")),
        _ => bail!(
            "block ids look like terminal:<id>, agent:<id>, editor:<path>, files or workspace"
        ),
    }
}

/// Checks `args` against the method's input schema's required fields and
/// property types, so a bad call fails with a message and not halfway.
pub fn check_args(kind: &str, method: &str, args: &Value) -> Result<()> {
    check_args_in(&methods_of(kind)?, kind, method, args)
}

/// [`check_args`] against a list of methods, such as a window kind's.
pub fn check_args_in(
    methods: &[BlockMethod],
    kind: &str,
    method: &str,
    args: &Value,
) -> Result<()> {
    let found = methods
        .iter()
        .find(|item| item.name == method)
        .with_context(|| format!("{kind} blocks have no method {method}"))?;
    let schema = &found.input_schema;
    let empty = serde_json::Map::new();
    let given = match args {
        Value::Null => &empty,
        Value::Object(map) => map,
        _ => bail!("arguments must be a JSON object"),
    };
    for name in schema["required"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if !given.contains_key(name) {
            bail!("{kind}.{method} needs {name}");
        }
    }
    let properties = schema["properties"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    for (name, value) in given {
        let Some(property) = properties.get(name) else {
            // A schema that doesn't close its object (a package's own) takes
            // more arguments than it names, such as a view's `inputs`.
            if schema["additionalProperties"] == Value::Bool(false) {
                bail!("{kind}.{method} takes no argument {name}");
            }
            continue;
        };
        let ok = match property["type"].as_str() {
            Some("string") => value.is_string(),
            Some("integer") => value.as_u64().is_some(),
            Some("boolean") => value.is_boolean(),
            _ => true,
        };
        if !ok {
            bail!(
                "{kind}.{method}: {name} must be {}",
                property["type"].as_str().unwrap_or("valid")
            );
        }
    }
    Ok(())
}

/// An agent session's status as a block activity.
pub fn agent_activity(status: AgentStatus) -> &'static str {
    match status {
        AgentStatus::Starting | AgentStatus::Resuming | AgentStatus::Running => "working",
        AgentStatus::WaitingApproval => "blocked",
        AgentStatus::Error => "error",
        AgentStatus::Done | AgentStatus::Canceled => "done",
        AgentStatus::Idle => "idle",
    }
}

/// Plain text from raw terminal output: CSI, OSC and other escape sequences
/// are dropped, a carriage return goes back to the start of the line, a
/// backspace removes a character.
pub fn plain_text(raw: &str) -> String {
    let mut lines: Vec<String> = vec![String::new()];
    let mut column = 0usize;
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\x1b' => match chars.next() {
                Some('[') => {
                    for next in chars.by_ref() {
                        if ('\x40'..='\x7e').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') | Some('P') | Some('_') | Some('^') => {
                    while let Some(next) = chars.next() {
                        if next == '\x07' {
                            break;
                        }
                        if next == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' => column = 0,
            '\n' => {
                lines.push(String::new());
                column = 0;
            }
            '\x08' => column = column.saturating_sub(1),
            c if c.is_control() && c != '\t' => {}
            c => {
                let line = lines.last_mut().expect("at least one line");
                let mut cells: Vec<char> = line.chars().collect();
                if column < cells.len() {
                    cells[column] = c;
                } else {
                    cells.resize(column, ' ');
                    cells.push(c);
                }
                *line = cells.into_iter().collect();
                column += 1;
            }
        }
    }
    lines
        .iter()
        .map(|line| line.trim_end())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Standard base64, for file bytes that are not text.
pub fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let group = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(TABLE[((group >> (18 - 6 * index)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The last `count` lines of `text`, without trailing empty lines.
pub fn last_lines(text: &str, count: usize) -> String {
    let trimmed = text.trim_end_matches('\n');
    let lines: Vec<&str> = trimmed.lines().collect();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_text_drops_escapes_and_applies_carriage_returns() {
        let raw =
            "\x1b]0;title\x07\x1b[1;32mok\x1b[0m done\r\nprogress 10%\rprogress 100%\nab\x08c";
        assert_eq!(plain_text(raw), "ok done\nprogress 100%\nac");
        assert_eq!(last_lines("a\nb\nc\n\n", 2), "b\nc");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man!"), "TWFuIQ==");
    }

    #[test]
    fn ids_and_arguments_are_checked_against_the_schemas() {
        assert_eq!(split_id("terminal:3").unwrap(), ("terminal", "3"));
        assert_eq!(split_id("files").unwrap(), ("files", ""));
        assert!(split_id("terminal:").is_err());
        assert!(check_args("terminal", "send", &json!({ "text": "ls\r" })).is_ok());
        assert!(
            check_args("terminal", "send", &json!({}))
                .unwrap_err()
                .to_string()
                .contains("needs text")
        );
        assert!(check_args("terminal", "snapshot", &json!({ "lines": "x" })).is_err());
        assert!(check_args("terminal", "snapshot", &json!({ "rows": 2 })).is_err());
        assert!(check_args("terminal", "dance", &Value::Null).is_err());
        for kind in kinds() {
            for method in kind.methods {
                assert_eq!(
                    method.input_schema["type"], "object",
                    "{}.{}",
                    kind.kind, method.name
                );
            }
        }
    }

    fn editor_kind() -> BlockKindInfo {
        BlockKindInfo {
            roles: vec!["viewer".into()],
            kind: "editor".into(),
            title: "Editor".into(),
            description: "A text buffer.".into(),
            creatable: true,
            methods: vec![method(
                "goto",
                "Moves the caret.",
                object(json!({ "line": { "type": "integer" } }), &["line"]),
                empty(),
            )],
            window: false,
        }
    }

    fn instance(id: &str, kind: &str) -> outpost_protocol::BlockInstance {
        outpost_protocol::BlockInstance {
            id: id.into(),
            kind: kind.into(),
            title: id.into(),
            activity: None,
        }
    }

    #[test]
    fn windows_report_their_kinds_and_blocks_until_they_close() {
        let root = "/ws/window-report-test";
        set_window(
            root,
            9001,
            vec![editor_kind()],
            vec![instance("editor:src/a.rs", "editor")],
        )
        .unwrap();
        set_window(
            root,
            9002,
            vec![editor_kind()],
            vec![
                instance("editor:src/a.rs", "editor"),
                instance("editor:b.md", "editor"),
            ],
        )
        .unwrap();
        let kinds = window_kinds(root);
        assert_eq!(kinds.len(), 1);
        assert!(kinds[0].window && !kinds[0].creatable);
        assert_eq!(window_blocks(root).len(), 2);
        assert!(
            window_methods(root, "editor")
                .unwrap()
                .iter()
                .any(|m| m.name == "goto")
        );
        assert!(window_methods(root, "terminal").is_none());
        assert!(window_methods("/elsewhere", "editor").is_none());
        let methods = window_methods(root, "editor").unwrap();
        assert!(check_args_in(&methods, "editor", "goto", &json!({ "line": 3 })).is_ok());
        // An open schema takes arguments it doesn't name; a closed one doesn't.
        let open = [method("add", "", json!({ "type": "object" }), empty())];
        assert!(check_args_in(&open, "pkg/kind", "add", &json!({ "inputs": {} })).is_ok());
        assert!(check_args("terminal", "snapshot", &json!({ "inputs": {} })).is_err());
        assert!(check_args_in(&methods, "editor", "goto", &json!({})).is_err());
        drop_window(9002);
        assert_eq!(window_blocks(root).len(), 1);
        drop_window(9001);
        assert!(window_kinds(root).is_empty());
        assert_eq!(split_id("settings").unwrap(), ("settings", ""));
        assert_eq!(
            split_id("editor:src/a:b.rs").unwrap(),
            ("editor", "src/a:b.rs")
        );
    }

    #[test]
    fn a_window_cant_take_a_daemon_kind_or_report_strangers() {
        let root = "/ws/window-reject-test";
        let mut terminal = editor_kind();
        terminal.kind = "terminal".into();
        assert!(set_window(root, 1, vec![terminal], Vec::new()).is_err());
        let mut bad = editor_kind();
        bad.methods[0].name = "new".into();
        assert!(set_window(root, 1, vec![bad], Vec::new()).is_err());
        assert!(
            set_window(
                root,
                1,
                vec![editor_kind()],
                vec![instance("diff:x", "diff")]
            )
            .is_err()
        );
        assert!(
            set_window(
                root,
                1,
                vec![editor_kind()],
                vec![instance("table:x", "editor")]
            )
            .is_err()
        );
        assert!(window_kinds(root).is_empty());
    }

    #[test]
    fn window_results_carry_a_value_or_an_error() {
        assert_eq!(
            window_result(r#"{"ok":true,"value":{"text":"hi"}}"#).unwrap(),
            json!({ "text": "hi" })
        );
        assert_eq!(
            window_result(r#"{"ok":false,"error":"no such tab"}"#)
                .unwrap_err()
                .to_string(),
            "no such tab"
        );
        assert!(
            window_result("closed")
                .unwrap_err()
                .to_string()
                .contains("closed")
        );
    }
}
