//! Runs package blocks (see packages.rs) as long-lived programs.
//!
//! A block's program speaks JSON lines with the daemon on stdin and stdout.
//!
//! Daemon to block:
//!   {"type":"start","id","kind","params","root"}
//!   {"type":"call","req":n,"method","args"}   a call on the block
//!   {"type":"result","req":n,"value"|"error"} the answer to a call the block made
//!
//! Block to daemon:
//!   {"type":"result","req":n,"value"|"error"} the answer to a call on it
//!   {"type":"view","tree":{…}}                what to show, any time
//!   {"type":"title","title"} {"type":"activity","activity"}
//!   {"type":"call","req":n,"target","method","args"}  call any block
//!   {"type":"new","req":n,"kind","args"}      start a block
//!   {"type":"list","req":n}                   the workspace's blocks
//!   {"type":"batch","req":n,"calls":[{target,method,args}…]}  several calls, one answer
//!   {"type":"subscribe","topics":[…]}         event topics to get (see bus.rs)
//!
//! A block also gets {"type":"event","topic","data","seq"} for each event on
//! a topic it subscribes to, from its manifest's `subscribe` or a message.
//!
//! A block's own calls go through the daemon's socket like any client's, so
//! a block can do nothing that `outpost block` can't. What it writes to
//! stderr is kept as its log (the last 200 lines).

use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{BlockInstance, Request, Response};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, mpsc};
use std::thread;
use std::time::Duration;

const MAX_LINE: usize = 1024 * 1024;
const MAX_INSTANCES: usize = 32;
const LOG_LINES: usize = 200;
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const ACTIVITIES: [&str; 5] = ["idle", "working", "blocked", "error", "done"];

type Answer = Result<Value, String>;

struct State {
    view: Value,
    title: String,
    activity: Option<String>,
    log: VecDeque<String>,
    exited: bool,
}

struct Instance {
    id: String,
    kind: String,
    root: PathBuf,
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    next_req: AtomicU64,
    state: Mutex<State>,
    subscribed: Mutex<Vec<String>>,
}

struct Runtime {
    instances: Mutex<BTreeMap<String, Arc<Instance>>>,
    next: AtomicU64,
    generation: AtomicU64,
}

static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| Runtime {
    instances: Mutex::new(BTreeMap::new()),
    next: AtomicU64::new(1),
    generation: AtomicU64::new(0),
});

fn instances() -> std::sync::MutexGuard<'static, BTreeMap<String, Arc<Instance>>> {
    RUNTIME
        .instances
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Changes whenever a package block starts, stops, or pushes a view, title
/// or activity; streams send it as `blocks_changed`.
pub fn generation() -> u64 {
    RUNTIME.generation.load(Ordering::SeqCst)
}

fn changed() {
    RUNTIME.generation.fetch_add(1, Ordering::SeqCst);
    crate::events::pulse();
}

/// Starts a block of `kind` in `root` and returns its id, `<kind>:<n>`.
pub fn start(root: &Path, kind: &crate::packages::Kind, params: Value) -> Result<String> {
    ensure!(
        crate::trust::is_trusted(root),
        "package blocks run only in trusted workspaces"
    );
    ensure!(
        kind.manifest.show != outpost_protocol::PackageShow::Terminal,
        "{} runs in a terminal",
        kind.kind
    );
    ensure!(
        !kind.manifest.roles.iter().any(|role| role == "language"),
        "{} is a language server, which the lsp block runs",
        kind.kind
    );
    spawn(root, kind, params)
}

/// [`sync_packages`] of `open` and of every workspace whose packages run.
pub fn sync_all(open: Option<&Path>) {
    let mut roots: Vec<_> = instances().values().map(|item| item.root.clone()).collect();
    roots.extend(open.map(Path::to_owned));
    roots.sort();
    roots.dedup();
    for root in roots {
        sync_packages(&root);
    }
}

/// Brings `root`'s package blocks in line with its packages: stops blocks
/// whose kind can't run any more (turned off, removed, workspace not
/// trusted) and starts one block of each kind that starts with the
/// workspace (`autostart`, or a sidebar view) and has none.
pub fn sync_packages(root: &Path) {
    let kinds = if crate::trust::is_trusted(root) {
        crate::packages::kinds(root)
    } else {
        Vec::new()
    };
    let stale: Vec<_> = instances()
        .values()
        .filter(|item| item.root == root && !kinds.iter().any(|kind| kind.kind == item.kind))
        .cloned()
        .collect();
    for instance in stale {
        close(&instance);
    }
    for kind in kinds {
        let starts = kind.manifest.autostart
            || kind.manifest.place == outpost_protocol::PackagePlace::Sidebar;
        let running = instances()
            .values()
            .any(|item| item.root == root && item.kind == kind.kind);
        if starts
            && !running
            && let Err(error) = spawn(root, &kind, Value::Null)
        {
            eprintln!("outpostd: start {}: {error:#}", kind.kind);
        }
    }
}

/// Stops every block of package `id`, in every workspace.
pub fn stop_package(id: &str) {
    let prefix = format!("{id}/");
    let found: Vec<_> = instances()
        .values()
        .filter(|item| item.kind.starts_with(&prefix))
        .cloned()
        .collect();
    for instance in found {
        close(&instance);
    }
}

fn spawn(root: &Path, kind: &crate::packages::Kind, params: Value) -> Result<String> {
    ensure!(
        instances()
            .values()
            .filter(|item| item.root == root)
            .count()
            < MAX_INSTANCES,
        "at most {MAX_INSTANCES} package blocks run in one workspace"
    );
    let argv = crate::packages::argv(kind);
    let program = crate::packages::command_program(root, &argv[0])?;
    let id = format!(
        "{}:{}",
        kind.kind,
        RUNTIME.next.fetch_add(1, Ordering::SeqCst)
    );
    let mut child = crate::host::command(&program)
        .args(&argv[1..])
        .current_dir(root)
        .env("OUTPOST_BLOCK", &id)
        .env("OUTPOST_ROOT", root)
        .envs(crate::packages::environment(kind))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("start {}", argv[0]))?;
    let stdout = child.stdout.take().context("block stdout")?;
    let stderr = child.stderr.take().context("block stderr")?;
    let stdin = child.stdin.take();
    let instance = Arc::new(Instance {
        id: id.clone(),
        kind: kind.kind.clone(),
        root: root.to_path_buf(),
        stdin: Mutex::new(stdin),
        child: Mutex::new(child),
        pending: Mutex::new(HashMap::new()),
        next_req: AtomicU64::new(1),
        state: Mutex::new(State {
            view: Value::Null,
            title: kind.manifest.title.clone(),
            activity: None,
            log: VecDeque::new(),
            exited: false,
        }),
        subscribed: Mutex::new(kind.manifest.subscribe.clone()),
    });
    instances().insert(id.clone(), instance.clone());
    send(
        &instance,
        &json!({
            "type": "start",
            "id": id,
            "kind": kind.kind,
            "params": params,
            "root": root,
            "settings": crate::packages::setting_values(kind, false),
        }),
    )?;
    {
        let instance = instance.clone();
        thread::spawn(move || read_stdout(instance, stdout));
    }
    {
        let instance = instance.clone();
        thread::spawn(move || read_stderr(instance, stderr));
    }
    changed();
    crate::bus::publish(
        root,
        "block.opened",
        json!({ "block": id, "kind": kind.kind }),
    );
    Ok(id)
}

fn send(instance: &Instance, message: &Value) -> Result<()> {
    let mut stdin = lock(&instance.stdin);
    let pipe = stdin
        .as_mut()
        .ok_or_else(|| anyhow!("{} has stopped", instance.id))?;
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    if pipe.write_all(&line).and_then(|()| pipe.flush()).is_err() {
        *stdin = None;
        bail!("{} has stopped", instance.id);
    }
    Ok(())
}

/// Reads one line of at most `MAX_LINE` bytes; None at the end.
fn read_line(reader: &mut impl BufRead) -> Option<Result<String, String>> {
    let mut line = Vec::new();
    let read = reader
        .by_ref()
        .take(MAX_LINE as u64 + 1)
        .read_until(b'\n', &mut line)
        .ok()?;
    if read == 0 {
        return None;
    }
    if line.len() > MAX_LINE {
        // Skip the rest of the long line.
        let mut rest = Vec::new();
        let _ = reader.read_until(b'\n', &mut rest);
        return Some(Err("a line over 1 MiB was dropped".into()));
    }
    Some(String::from_utf8(line).map_err(|_| "a line that isn't UTF-8 was dropped".to_owned()))
}

fn log(instance: &Instance, text: String) {
    let mut state = lock(&instance.state);
    if state.log.len() == LOG_LINES {
        state.log.pop_front();
    }
    state.log.push_back(text.chars().take(2000).collect());
}

fn read_stdout(instance: Arc<Instance>, stdout: impl Read) {
    let mut reader = BufReader::new(stdout);
    while let Some(line) = read_line(&mut reader) {
        match line {
            Ok(line) if line.trim().is_empty() => {}
            Ok(line) => match serde_json::from_str::<Value>(&line) {
                Ok(message) => handle(&instance, message),
                Err(_) => log(&instance, format!("not JSON: {}", line.trim_end())),
            },
            Err(problem) => log(&instance, problem),
        }
    }
    let status = lock(&instance.child).wait().ok();
    {
        let mut state = lock(&instance.state);
        state.exited = true;
        state.activity = Some(
            if status.is_some_and(|status| status.success()) {
                "done"
            } else {
                "error"
            }
            .into(),
        );
    }
    *lock(&instance.stdin) = None;
    for (_, waiter) in lock(&instance.pending).drain() {
        let _ = waiter.send(Err(format!("{} stopped", instance.id)));
    }
    changed();
}

fn read_stderr(instance: Arc<Instance>, stderr: impl Read) {
    let mut reader = BufReader::new(stderr);
    while let Some(line) = read_line(&mut reader) {
        match line {
            Ok(line) => log(&instance, line.trim_end().to_owned()),
            Err(problem) => log(&instance, problem),
        }
    }
}

fn handle(instance: &Arc<Instance>, message: Value) {
    let text = |name: &str| message.get(name).and_then(Value::as_str).map(str::to_owned);
    match message.get("type").and_then(Value::as_str) {
        Some("result") => {
            let Some(req) = message.get("req").and_then(Value::as_u64) else {
                return log(instance, "a result without req was dropped".into());
            };
            let answer = match text("error") {
                Some(error) => Err(error),
                None => Ok(message.get("value").cloned().unwrap_or(Value::Null)),
            };
            if let Some(waiter) = lock(&instance.pending).remove(&req) {
                let _ = waiter.send(answer);
            }
        }
        Some("view") => {
            lock(&instance.state).view = message.get("tree").cloned().unwrap_or(Value::Null);
            changed();
        }
        Some("title") => {
            if let Some(title) = text("title") {
                lock(&instance.state).title = title.chars().take(200).collect();
                changed();
            }
        }
        Some("activity") => {
            let activity = text("activity").filter(|value| ACTIVITIES.contains(&value.as_str()));
            lock(&instance.state).activity = activity;
            changed();
        }
        Some("subscribe") => {
            let topics: Vec<String> = message
                .get("topics")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|topic| crate::bus::valid_topic(topic))
                .map(str::to_owned)
                .take(32)
                .collect();
            *lock(&instance.subscribed) = topics;
        }
        Some("batch") => {
            let Some(req) = message.get("req").and_then(Value::as_u64) else {
                return log(instance, "a batch without req was dropped".into());
            };
            let calls = match message
                .get("calls")
                .map(|calls| serde_json::from_value(calls.clone()))
            {
                Some(Ok(calls)) => calls,
                _ => {
                    return reply(
                        instance,
                        req,
                        Err("batch needs calls: [{id, method, args}]".into()),
                    );
                }
            };
            let instance = instance.clone();
            thread::spawn(move || {
                let answer = loopback(&instance.root, Request::BlockBatch { calls })
                    .map_err(|error| format!("{error:#}"));
                reply(&instance, req, answer);
            });
        }
        Some(kind @ ("call" | "new" | "list")) => {
            let Some(req) = message.get("req").and_then(Value::as_u64) else {
                return log(instance, format!("a {kind} without req was dropped"));
            };
            let request = match kind {
                "call" => match (text("target"), text("method")) {
                    (Some(id), Some(method)) => Request::BlockCall {
                        id,
                        method,
                        args: message.get("args").cloned().unwrap_or(Value::Null),
                    },
                    _ => return reply(instance, req, Err("call needs target and method".into())),
                },
                "new" => match text("kind") {
                    Some(kind) => Request::BlockNew {
                        kind,
                        args: message.get("args").cloned().unwrap_or(Value::Null),
                    },
                    None => return reply(instance, req, Err("new needs kind".into())),
                },
                _ => Request::BlockList,
            };
            let instance = instance.clone();
            thread::spawn(move || {
                let answer =
                    loopback(&instance.root, request).map_err(|error| format!("{error:#}"));
                reply(&instance, req, answer);
            });
        }
        _ => log(
            instance,
            format!(
                "unknown message: {}",
                message.to_string().chars().take(200).collect::<String>()
            ),
        ),
    }
}

fn reply(instance: &Instance, req: u64, answer: Answer) {
    let message = match answer {
        Ok(value) => json!({ "type": "result", "req": req, "value": value }),
        Err(error) => json!({ "type": "result", "req": req, "error": error }),
    };
    if let Err(error) = send(instance, &message) {
        log(instance, format!("{error:#}"));
    }
}

/// A request through the daemon's own socket, in the block's workspace.
fn loopback(root: &Path, request: Request) -> Result<Value> {
    let mut daemon = crate::cli::Daemon::connect()?;
    let path = root
        .to_str()
        .context("workspace path must be UTF-8")?
        .to_owned();
    daemon.request(Request::Open { path })?;
    Ok(match daemon.request(request)? {
        Response::BlockResult { value } => value,
        Response::Blocks { blocks } => serde_json::to_value(blocks)?,
        Response::BlockResults { results } => serde_json::to_value(results)?,
        other => serde_json::to_value(other)?,
    })
}

fn find(id: &str) -> Result<Arc<Instance>> {
    instances()
        .get(id)
        .cloned()
        .with_context(|| format!("no block {id}"))
}

/// The running package blocks of `root`.
pub fn list(root: &Path) -> Vec<BlockInstance> {
    instances()
        .values()
        .filter(|item| item.root == root)
        .map(|item| {
            let state = lock(&item.state);
            BlockInstance {
                id: item.id.clone(),
                kind: item.kind.clone(),
                title: state.title.clone(),
                activity: state.activity.clone(),
            }
        })
        .collect()
}

/// Calls `method` on a package block: `view` and `close` the daemon answers;
/// the rest go to its program.
pub fn call(root: &Path, id: &str, method: &str, args: Value) -> Result<Value> {
    let instance = find(id)?;
    ensure!(instance.root == root, "no block {id} in this workspace");
    match method {
        "view" => {
            let state = lock(&instance.state);
            return Ok(json!({
                "tree": state.view,
                "title": state.title,
                "activity": state.activity,
                "exited": state.exited,
                "log": state.log.iter().rev().take(20).rev().collect::<Vec<_>>(),
            }));
        }
        "close" => {
            close(&instance);
            return Ok(json!({ "closed": true }));
        }
        _ => {}
    }
    let req = instance.next_req.fetch_add(1, Ordering::SeqCst);
    let (sender, receiver) = mpsc::channel();
    lock(&instance.pending).insert(req, sender);
    if let Err(error) = send(
        &instance,
        &json!({ "type": "call", "req": req, "method": method, "args": args }),
    ) {
        lock(&instance.pending).remove(&req);
        return Err(error);
    }
    match receiver.recv_timeout(CALL_TIMEOUT) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => bail!(error),
        Err(_) => {
            lock(&instance.pending).remove(&req);
            bail!("{id} didn't answer {method} in 30 seconds")
        }
    }
}

fn close(instance: &Instance) {
    *lock(&instance.stdin) = None;
    let _ = crate::host::stop(&mut lock(&instance.child));
    let removed = instances().remove(&instance.id).is_some();
    changed();
    if removed {
        crate::bus::publish(
            &instance.root,
            "block.closed",
            json!({ "block": instance.id }),
        );
    }
}

/// Hands an event to the running blocks of `root` that subscribe to its topic.
pub fn deliver(root: &Path, event: &crate::bus::Event) {
    let targets: Vec<_> = instances()
        .values()
        .filter(|item| {
            item.root == root && crate::bus::wants(&lock(&item.subscribed), &event.topic)
        })
        .cloned()
        .collect();
    for instance in targets {
        let message = json!({
            "type": "event",
            "topic": event.topic,
            "data": event.data,
            "seq": event.seq,
        });
        if let Err(error) = send(&instance, &message) {
            log(&instance, format!("{error:#}"));
        }
    }
}

/// Stops every package block, when the daemon exits.
pub fn shutdown() {
    let all: Vec<_> = instances().values().cloned().collect();
    for instance in all {
        close(&instance);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn lines_are_capped_and_must_be_utf8() {
        let mut reader = Cursor::new(b"{\"a\":1}\nlast".to_vec());
        assert_eq!(read_line(&mut reader).unwrap().unwrap(), "{\"a\":1}\n");
        assert_eq!(read_line(&mut reader).unwrap().unwrap(), "last");
        assert!(read_line(&mut reader).is_none());
        let mut long = vec![b'x'; MAX_LINE + 10];
        long.extend_from_slice(b"\nok\n");
        let mut reader = Cursor::new(long);
        assert!(read_line(&mut reader).unwrap().is_err());
        assert_eq!(read_line(&mut reader).unwrap().unwrap(), "ok\n");
        let mut reader = Cursor::new(vec![0xff, b'\n']);
        assert!(read_line(&mut reader).unwrap().is_err());
    }

    fn echo_kind(dir: &Path) -> crate::packages::Kind {
        let script = dir.join("echo");
        std::fs::write(
            &script,
            "#!/bin/sh\nread start\necho '{\"type\":\"view\",\"tree\":{\"items\":[{\"type\":\"text\",\"text\":\"hi\"}]}}'\necho '{\"type\":\"activity\",\"activity\":\"working\"}'\necho 'oops' >&2\nwhile read line; do\n  req=$(echo \"$line\" | sed -n 's/.*\"req\":\\([0-9]*\\).*/\\1/p')\n  echo \"{\\\"type\\\":\\\"result\\\",\\\"req\\\":$req,\\\"value\\\":{\\\"echo\\\":true}}\"\ndone\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::packages::Kind {
            kind: "dev.test.echo/echo".into(),
            package: "dev.test.echo".into(),
            dir: dir.to_path_buf(),
            manifest: serde_json::from_value(json!({
                "kind": "echo", "title": "Echo", "show": "view", "run": ["${package}/echo"]
            }))
            .unwrap(),
        }
    }

    #[test]
    fn a_block_runs_pushes_a_view_answers_calls_and_closes() {
        let dir = std::env::temp_dir().join(format!("outpost-runtime-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let kind = echo_kind(&dir);
        let id = spawn(&dir, &kind, json!({})).unwrap();
        assert!(id.starts_with("dev.test.echo/echo:"));
        let mut view = Value::Null;
        for _ in 0..100 {
            view = call(&dir, &id, "view", Value::Null).unwrap();
            if view["activity"] == "working" && !view["log"].as_array().unwrap().is_empty() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(view["tree"]["items"][0]["text"], "hi");
        assert_eq!(view["activity"], "working");
        assert_eq!(view["log"][0], "oops");
        assert_eq!(
            call(&dir, &id, "ping", json!({})).unwrap(),
            json!({ "echo": true })
        );
        assert!(
            list(&dir)
                .iter()
                .any(|block| block.id == id && block.title == "Echo")
        );
        assert!(call(Path::new("/elsewhere"), &id, "view", Value::Null).is_err());
        assert_eq!(
            call(&dir, &id, "close", Value::Null).unwrap(),
            json!({ "closed": true })
        );
        assert!(list(&dir).is_empty());
        assert!(call(&dir, &id, "view", Value::Null).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
