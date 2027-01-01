//! Agent Client Protocol client (JSON-RPC 2.0, one message per line).
//!
//! Speaks the protocol used by Gemini, Cursor, GitHub Copilot and the bridges
//! for Claude Code and Codex. One connection is one session: [`deliver`] sends
//! a message and starts the agent first when it has to, and [`connect`] starts
//! it with no message, so that its modes, models and commands are there to
//! choose. Cursor's `cursor/create_plan` and `cursor/ask_question` requests
//! become permission prompts so the turn does not stall.
//!
//! The protocol lets a client read files and run terminals for the agent.
//! Outpost offers neither: the agent runs on the host that has the files.

mod launch;
mod title;
mod updates;

pub(crate) use launch::command_args;
pub(super) use title::ToolTitle;
use updates::{map_update, plan_entries, tool_patch};

use super::message::{self, Takes, wants_sign_in};
use super::process::{Process, lock, read_line};
use super::session::{Answer, Session, Turn};
use super::{PendingPermission, PermissionReply, catalog, clip, file_name, options, questions};
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{
    AgentAnswer, AgentEventBody, AgentOptionRole, AgentPermissionOption, AgentPlanEntry,
    AgentSignInMethod, AgentStatus,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::BufReader;
use std::process::ChildStdout;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const RPC_TIMEOUT: Duration = Duration::from_secs(20);
/// Copilot's first start on a slow disk takes longer than a plain request.
const START_TIMEOUT: Duration = Duration::from_secs(60);
/// A sign-in in the browser, which its user may take their time for.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(600);
/// How long a stopped turn may take to end before the agent is restarted.
const STOP_GRACE: Duration = Duration::from_secs(4);

pub(crate) struct AcpState {
    pub process: Arc<Process>,
    pending: Mutex<HashMap<i64, Sender<std::result::Result<Value, String>>>>,
    /// The session is there and can take a message.
    ready: AtomicBool,
    /// From the answer to `initialize`.
    offers: Mutex<Offers>,
    next_id: AtomicI64,
    prompt_id: AtomicI64,
    replaying: AtomicBool,
    disconnected: AtomicBool,
}

#[derive(Clone, Default)]
struct Offers {
    takes: Takes,
    sign_in: Vec<AgentSignInMethod>,
    restores: bool,
}

impl AcpState {
    /// The agent can open this conversation again after it was stopped.
    pub(super) fn restores(&self) -> bool {
        lock(&self.offers).restores
    }
}

/// Sends the turn, or keeps it until the agent is ready. The caller holds
/// `actions`.
pub(super) fn deliver(session: &Arc<Session>, turn: Turn, again: bool) -> Result<()> {
    let untrusted =
        catalog::needs_trust(&session.launch.program) && !crate::trust::is_trusted(&session.root);
    let live = session.acp_state().filter(|_| !untrusted);
    let Some(acp) = live.filter(|acp| session.holds(&acp.process)) else {
        return connect(session, Some(turn), again);
    };
    if acp.ready.load(Ordering::SeqCst) && acp.prompt_id.load(Ordering::SeqCst) == -1 {
        let Some(remote) = session.remote_id() else {
            return connect(session, Some(turn), again);
        };
        session.prepare_turn(AgentStatus::Running);
        if !again {
            session.record_user(&turn.message);
        }
        if send_prompt(session, &acp, &remote, &turn.message, None).is_err() {
            session.stop_process();
            return connect(session, Some(turn), true);
        }
        return Ok(());
    }
    // It still starts, or it has not ended the turn that was stopped.
    let ending = acp.ready.load(Ordering::SeqCst);
    session.prepare_turn(AgentStatus::Resuming);
    if !again {
        session.record_user(&turn.message);
    }
    lock(&session.state).waiting = Some(turn);
    if ending {
        let session = Arc::clone(session);
        thread::Builder::new()
            .name("outpost-agent-stop".into())
            .spawn(move || {
                thread::sleep(STOP_GRACE);
                let _action = lock(&session.actions);
                if !session.holds(&acp.process) {
                    return;
                }
                let Some(turn) = lock(&session.state).waiting.take() else {
                    return;
                };
                session.stop_process();
                if let Err(error) = connect(&session, Some(turn), true) {
                    session.fail(format!("{error:#}"));
                }
            })
            .context("wait for the agent to stop")?;
    }
    Ok(())
}

/// Starts the agent and its session, then sends `turn` when there is one. The
/// caller holds `actions`.
pub(super) fn connect(session: &Arc<Session>, turn: Option<Turn>, again: bool) -> Result<()> {
    let mut env = lock(&session.env).clone();
    let program = catalog::program(&session.launch.program, &env, &session.launch.cwd);
    env.extend(crate::pty::outpost_environment(
        &format!("agent:{}", session.id),
        &session.root,
    ));
    if catalog::is_own(&program) {
        env.push(("COPILOT_AUTO_UPDATE".into(), "false".into()));
    }
    let mut launch = session.launch.clone();
    launch.trust_workspace = crate::trust::is_trusted(&session.root);
    launch.model = session.model();
    // Copilot loads repository instructions in ACP mode without a trust prompt.
    // Its --trust-folder flag works only in prompt mode and conflicts with --acp.
    let args = command_args(&launch);
    let child = if catalog::needs_trust(&launch.program) && !launch.trust_workspace {
        None
    } else {
        Some(Process::spawn(&program, &args, &launch.cwd, &env)?)
    };
    let known = session.resume_id().is_some() || turn.as_ref().is_some_and(|turn| turn.replay.is_some());
    session.prepare_turn(if known {
        AgentStatus::Resuming
    } else {
        AgentStatus::Starting
    });
    // The prompt is part of the session even when `session/new` is rejected.
    match &turn {
        Some(turn) if !again => session.record_user(&turn.message),
        Some(_) => {}
        None => session.busy.store(false, Ordering::SeqCst),
    }
    let Some((process, stdout)) = child else {
        session.fail("GitHub Copilot requires workspace trust.");
        return Ok(());
    };
    lock(&session.state).waiting = turn;
    let acp = Arc::new(AcpState {
        process: Arc::clone(&process),
        pending: Mutex::new(HashMap::new()),
        ready: AtomicBool::new(false),
        offers: Mutex::default(),
        next_id: AtomicI64::new(1),
        prompt_id: AtomicI64::new(-1),
        replaying: AtomicBool::new(false),
        disconnected: AtomicBool::new(false),
    });
    session.set_process(Arc::clone(&process));
    session.set_acp(Arc::clone(&acp));
    let reader_session = Arc::clone(session);
    let reader_acp = Arc::clone(&acp);
    if let Err(error) = thread::Builder::new()
        .name("outpost-agent".into())
        .spawn(move || {
            let read_error = read_loop(&reader_session, &reader_acp, stdout).err();
            let _action = lock(&reader_session.actions);
            {
                let mut pending = lock(&reader_acp.pending);
                reader_acp.disconnected.store(true, Ordering::SeqCst);
                pending.clear();
            }
            if !reader_session.holds(&process) || !reader_acp.ready.load(Ordering::SeqCst) {
                // An in-flight handshake reports its own failure.
                return;
            }
            if let Some(error) = read_error {
                reader_session.fail(format!("{error:#}"));
            }
            reader_session.note_exit(&process, &process.stderr_tail());
        })
    {
        session.fail(format!("start agent reader: {error}"));
        return Err(error).context("start agent reader");
    }
    let handshake_session = Arc::clone(session);
    if let Err(error) = thread::Builder::new()
        .name("outpost-agent-rpc".into())
        .spawn(move || {
            let Err(error) = handshake(&handshake_session, &acp, &program, &args) else {
                return;
            };
            let _action = lock(&handshake_session.actions);
            if !handshake_session.holds(&acp.process) {
                return;
            }
            let stderr = acp.process.stderr_tail();
            let message = if stderr.is_empty() {
                format!("{error:#}")
            } else {
                format!("{error:#}: {stderr}")
            };
            if wants_sign_in(&message) && ask_to_sign_in(&handshake_session, &acp, None) {
                return;
            }
            handshake_session.fail(message);
        })
    {
        session.fail(format!("start agent handshake: {error}"));
        return Err(error).context("start agent handshake");
    }
    Ok(())
}

/// Shows the ways to sign in. False when there are none to show.
fn ask_to_sign_in(session: &Session, acp: &AcpState, error: Option<String>) -> bool {
    let mut methods = lock(&acp.offers).sign_in.clone();
    if methods.is_empty() {
        let program = catalog::program(
            &session.launch.program,
            &lock(&session.env),
            &session.launch.cwd,
        );
        methods = options::known_sign_in(&program);
    }
    if methods.is_empty() {
        return false;
    }
    session.ask_to_sign_in(methods, error);
    true
}

/// Signs in with a method the agent runs by itself, then goes on with the
/// message that waits. The caller holds `actions`.
pub(super) fn sign_in(session: &Arc<Session>, method: String, turn: Option<Turn>) -> Result<()> {
    lock(&session.state).authenticate = Some(method);
    session.stop_process();
    connect(session, turn, true)
}

pub(super) fn sign_out(session: &Arc<Session>) -> Result<()> {
    let acp = session
        .acp_state()
        .filter(|acp| acp.ready.load(Ordering::SeqCst))
        .context("the agent is not running; send it a message first")?;
    ensure!(
        !session.busy.load(Ordering::SeqCst),
        "stop the running turn first"
    );
    let session = Arc::clone(session);
    thread::Builder::new()
        .name("outpost-agent-rpc".into())
        .spawn(move || {
            let result = rpc(&acp, "logout", json!({}), RPC_TIMEOUT);
            let _action = lock(&session.actions);
            if !session.holds(&acp.process) {
                return;
            }
            match result {
                Ok(_) => {
                    ask_to_sign_in(&session, &acp, None);
                }
                Err(error) => session.append(AgentEventBody::Notice {
                    text: format!("{error:#}"),
                    warning: true,
                }),
            }
        })
        .context("sign out")?;
    Ok(())
}

/// Sets one of the session's options. The window shows the new value at once;
/// it goes back when the agent refuses it.
pub(super) fn choose(session: &Arc<Session>, id: &str, value: &str, was: String) -> Result<()> {
    let live = session
        .acp_state()
        .filter(|acp| acp.ready.load(Ordering::SeqCst));
    let (Some(acp), Some(remote)) = (live, session.remote_id()) else {
        // The next connection sets it.
        return Ok(());
    };
    let (session, id, value) = (Arc::clone(session), id.to_owned(), value.to_owned());
    thread::Builder::new()
        .name("outpost-agent-rpc".into())
        .spawn(move || {
            if let Err(error) = set_option(&session, &acp, &remote, &id, &value) {
                lock(&session.state).chosen.remove(&id);
                session.set_option(&id, &was);
                session.append(AgentEventBody::Notice {
                    text: format!("{error:#}"),
                    warning: true,
                });
            }
        })
        .context("set the option")?;
    Ok(())
}

fn set_option(session: &Session, acp: &AcpState, remote: &str, id: &str, value: &str) -> Result<()> {
    let (method, params) = {
        let state = lock(&session.state);
        let option = state
            .info
            .live
            .options
            .iter()
            .find(|option| option.id == id)
            .context("the agent has no such option now")?;
        options::choose(remote, option, value, state.older_options)
    };
    let result = rpc(acp, method, params, RPC_TIMEOUT)?;
    // Another mode can come with other models.
    if let Some(options) = options::from_list(&result["configOptions"]) {
        session.set_options(options, false);
    }
    Ok(())
}

pub(crate) fn notify_cancel(session: &Session) -> Result<()> {
    let Some(acp) = session.acp_state() else {
        return Ok(());
    };
    let Some(remote) = session.remote_id() else {
        return Ok(());
    };
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {"sessionId": remote}
    }))
}

pub(crate) fn answer(
    session: &Session,
    pending: &PendingPermission,
    answer: Option<&Answer>,
    content: Option<Value>,
) -> Result<()> {
    let acp = session
        .acp_state()
        .context("agent process is not running")?;
    let id = pending
        .acp_id
        .clone()
        .context("permission request has no JSON-RPC id")?;
    let result = match answer {
        _ if pending.question.is_some() => {
            let action = match answer {
                Some(Answer::Question(action, _)) => *action,
                _ => AgentAnswer::Cancel,
            };
            questions::reply(action, content)
        }
        Some(Answer::Option(id)) => permission_result(pending, Some(id.clone())),
        _ => permission_result(pending, None),
    };
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    }))
}

fn handshake(
    session: &Arc<Session>,
    acp: &AcpState,
    program: &str,
    args: &[String],
) -> Result<()> {
    let name = file_name(program);
    let copilot = name == "copilot";
    let mut capabilities = json!({
        "fs": {"readTextFile": false, "writeTextFile": false},
        "terminal": false,
        "auth": {"terminal": true},
        "elicitation": {"form": {}, "url": {}},
        "session": {"notices": {}},
        "_meta": {"terminal-auth": true}
    });
    if copilot {
        capabilities["_meta"]["github.com/copilot"] = json!({"interactive": true});
    }
    let initialized = rpc(
        acp,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": capabilities,
            "clientInfo": {
                "name": "outpost",
                "title": "Outpost",
                "version": env!("CARGO_PKG_VERSION")
            }
        }),
        START_TIMEOUT,
    )?;
    let caps = &initialized["agentCapabilities"];
    let can = |pointer: &str| caps.pointer(pointer).is_some_and(|value| *value != false && !value.is_null());
    let offers = Offers {
        takes: Takes {
            images: can("/promptCapabilities/image"),
            embedded: can("/promptCapabilities/embeddedContext"),
        },
        sign_in: options::sign_in(&initialized, program, args),
        restores: can("/loadSession") || can("/sessionCapabilities/resume"),
    };
    let images = offers.takes.images;
    *lock(&acp.offers) = offers;
    let authenticate = lock(&session.state).authenticate.take();
    if let Some(method) = authenticate {
        let params = json!({"methodId": method});
        if let Err(error) = rpc(acp, "authenticate", params, SIGN_IN_TIMEOUT) {
            let _action = lock(&session.actions);
            if session.holds(&acp.process) {
                ask_to_sign_in(session, acp, Some(format!("{error:#}")));
            }
            return Ok(());
        }
    }
    let cwd = session
        .launch
        .cwd
        .to_str()
        .context("working folder must be UTF-8")?;
    let restored = session
        .resume_id()
        .and_then(|id| restore(acp, &initialized, cwd, &id).map(|result| (id, result)));
    let remembers = restored.is_some();
    let (remote, settings) = match restored {
        Some(restored) => restored,
        None => {
            let params = json!({"cwd": cwd, "mcpServers": []});
            let created = rpc(acp, "session/new", params, START_TIMEOUT)?;
            let id = created
                .get("sessionId")
                .and_then(Value::as_str)
                .context("agent did not return a session id")?
                .to_owned();
            (id, created)
        }
    };
    {
        let _action = lock(&session.actions);
        if !session.holds(&acp.process) {
            return Ok(());
        }
        session.set_remote_id(&remote);
        {
            let mut state = lock(&session.state);
            state.info.live.images = images;
            state.info.live.sign_out = can("/auth/logout");
        }
        session.signed_in();
        let (options, older) = options::from_session(&settings);
        session.set_options(options, older);
    }
    set_choices(session, acp, &remote, &name);
    let _action = lock(&session.actions);
    if !session.holds(&acp.process) {
        return Ok(());
    }
    acp.ready.store(true, Ordering::SeqCst);
    let waiting = lock(&session.state).waiting.take();
    let Some(turn) = waiting else {
        session.busy.store(false, Ordering::SeqCst);
        session.set_status(AgentStatus::Idle);
        return Ok(());
    };
    session.set_status(AgentStatus::Running);
    let replay = turn.replay.as_deref().filter(|_| !remembers);
    send_prompt(session, acp, &remote, &turn.message, replay)
}

/// Gives a new connection what its user chose before: in this session, or for
/// the model and effort in the agent's last one. Best effort, as an agent may
/// offer other things by now.
fn set_choices(session: &Session, acp: &AcpState, remote: &str, program: &str) {
    let (mut options, chosen, agent) = {
        let state = lock(&session.state);
        (
            state.info.live.options.clone(),
            state.chosen.clone(),
            state.info.agent.clone(),
        )
    };
    // A mode or a model can bring other options, so these come first.
    options.sort_by_key(|option| match option.role {
        AgentOptionRole::Model => 0,
        AgentOptionRole::Mode => 1,
        _ => 2,
    });
    let asked = session.launch.model.as_deref();
    let mut has_model = false;
    for option in &options {
        let model = option.role == AgentOptionRole::Model;
        has_model |= model;
        let wanted = chosen
            .get(&option.id)
            .cloned()
            .or_else(|| asked.filter(|_| model).map(str::to_owned))
            .or_else(|| {
                let dir = session.dir.parent()?;
                catalog::remembered(dir, &agent, option.role)
            });
        let Some(choice) = wanted.and_then(|wanted| options::find(option, &wanted)) else {
            continue;
        };
        if choice.value != option.value
            && set_option(session, acp, remote, &option.id, &choice.value).is_ok()
        {
            session.set_option(&option.id, &choice.value);
        }
    }
    if !has_model
        && let Some(model) = asked
        && program != "gemini"
        && program != "copilot"
    {
        // Agents that have no `session/set_model` keep their default.
        let params = json!({"sessionId": remote, "modelId": model});
        let _ = rpc(acp, "session/set_model", params, RPC_TIMEOUT);
    }
}

fn restore(acp: &AcpState, initialized: &Value, cwd: &str, id: &str) -> Option<Value> {
    let caps = initialized.get("agentCapabilities")?;
    let params = json!({"sessionId": id, "cwd": cwd, "mcpServers": []});
    if caps
        .pointer("/sessionCapabilities/resume")
        .is_some_and(Value::is_object)
        && let Ok(result) = rpc(acp, "session/resume", params.clone(), START_TIMEOUT)
    {
        return Some(result);
    }
    if caps.get("loadSession").and_then(Value::as_bool) == Some(true) {
        // Outpost already has this history. ACP sends it again during load.
        acp.replaying.store(true, Ordering::SeqCst);
        let result = rpc(acp, "session/load", params, START_TIMEOUT).ok();
        acp.replaying.store(false, Ordering::SeqCst);
        return result;
    }
    None
}

fn send_prompt(
    session: &Session,
    acp: &AcpState,
    remote: &str,
    message: &outpost_protocol::AgentMessage,
    replay: Option<&str>,
) -> Result<()> {
    let text = replay.unwrap_or(&message.text);
    let blocks = message::blocks(&session.root, message, text, lock(&acp.offers).takes);
    let id = acp.next_id.fetch_add(1, Ordering::Relaxed);
    acp.prompt_id.store(id, Ordering::SeqCst);
    acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "session/prompt",
        "params": {"sessionId": remote, "prompt": blocks}
    }))
}

fn rpc(acp: &AcpState, method: &str, params: Value, timeout: Duration) -> Result<Value> {
    let id = acp.next_id.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = mpsc::channel();
    {
        let mut pending = lock(&acp.pending);
        anyhow::ensure!(
            !acp.disconnected.load(Ordering::SeqCst),
            "{method}: agent process exited"
        );
        pending.insert(id, sender);
    }
    if let Err(error) = acp.process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    })) {
        lock(&acp.pending).remove(&id);
        return Err(error);
    }
    match receiver.recv_timeout(timeout) {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => bail!("{method} failed: {error}"),
        Err(mpsc::RecvTimeoutError::Disconnected) => bail!("{method}: agent process exited"),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            lock(&acp.pending).remove(&id);
            bail!("{method} timed out");
        }
    }
}

fn read_loop(session: &Session, acp: &AcpState, stdout: ChildStdout) -> Result<()> {
    let mut reader = BufReader::new(stdout);
    let mut buf = Vec::new();
    loop {
        if read_line(&mut reader, &mut buf)?.is_none() {
            return Ok(());
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim();
        if line.is_empty() || !line.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        dispatch(session, acp, &value);
    }
}

fn dispatch(session: &Session, acp: &AcpState, value: &Value) {
    let _action = lock(&session.actions);
    if !session.holds(&acp.process) {
        return;
    }
    let method = value.get("method").and_then(|method| method.as_str());
    let id = value.get("id").filter(|id| !id.is_null());
    let params = value.get("params").cloned().unwrap_or(Value::Null);
    match (method, id) {
        (Some(method), Some(id)) => handle_request(session, acp, method, id, &params),
        (Some(method), None) => {
            handle_notification(session, acp, method, &params);
        }
        (None, Some(id)) => handle_response(session, acp, id, value),
        _ => {}
    }
}

fn handle_response(session: &Session, acp: &AcpState, id: &Value, value: &Value) {
    let Some(id) = id.as_i64() else {
        return;
    };
    if let Some(sender) = lock(&acp.pending).remove(&id) {
        let result = if let Some(error) = value.get("error") {
            Err(json_error(error))
        } else {
            Ok(value.get("result").cloned().unwrap_or(Value::Null))
        };
        let _ = sender.send(result);
        return;
    }
    if acp
        .prompt_id
        .compare_exchange(id, -1, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    // The next message waited for the stopped turn to end.
    let waiting = lock(&session.state).waiting.take();
    if let Some(turn) = waiting {
        session.set_status(AgentStatus::Running);
        let sent = session
            .remote_id()
            .context("the agent has no session")
            .and_then(|remote| send_prompt(session, acp, &remote, &turn.message, None));
        if let Err(error) = sent {
            session.fail(format!("{error:#}"));
        }
        return;
    }
    if let Some(error) = value.get("error") {
        let message = json_error(error);
        if !(wants_sign_in(&message) && ask_to_sign_in(session, acp, None)) {
            session.fail_turn(message);
        }
        return;
    }
    let stop = value
        .pointer("/result/stopReason")
        .and_then(|reason| reason.as_str())
        .map(str::to_owned);
    session.finish_turn(stop);
}

fn handle_notification(session: &Session, acp: &AcpState, method: &str, params: &Value) {
    let replaying = acp.replaying.load(Ordering::SeqCst);
    match method {
        "session/update" => {
            let update = params.get("update").unwrap_or(params);
            if !about_session(session, update) && !replaying {
                apply_update(session, update);
            }
        }
        "cursor/update_todos" if !replaying => {
            if let Some(entries) =
                plan_entries(params.get("todos").or_else(|| params.get("entries")))
            {
                session.append(AgentEventBody::Plan { entries });
            }
        }
        // The page that a question opened did its work.
        "elicitation/complete" => {
            let id = &params["elicitationId"];
            let done = session.withdraw(|pending| {
                pending.elicitation.as_ref() == Some(id) && !id.is_null()
            });
            for pending in done {
                let answer = Answer::Question(AgentAnswer::Accept, Vec::new());
                let _ = answer_request(session, &pending, &answer);
                session.resolve(&pending, Some(answer));
            }
        }
        "$/cancel_request" => {
            let id = params.get("requestId").or_else(|| params.get("id"));
            for pending in session.withdraw(|pending| id.is_some() && pending.acp_id.as_ref() == id) {
                session.resolve(&pending, None);
            }
        }
        _ => {}
    }
}

fn answer_request(session: &Session, pending: &PendingPermission, given: &Answer) -> Result<()> {
    answer(session, pending, Some(given), None)
}

/// Updates about the session and not its conversation. False for the others.
fn about_session(session: &Session, update: &Value) -> bool {
    match update["sessionUpdate"].as_str().unwrap_or("") {
        "config_option_update" => {
            if let Some(options) = options::from_list(&update["configOptions"]) {
                session.set_options(options, false);
            }
        }
        "current_mode_update" => {
            let mode = lock(&session.state)
                .info
                .live
                .options
                .iter()
                .find(|option| option.role == AgentOptionRole::Mode)
                .map(|option| option.id.clone());
            if let (Some(id), Some(mode)) = (mode, update["currentModeId"].as_str()) {
                session.set_option(&id, mode);
            }
        }
        "available_commands_update" => {
            session.set_commands(options::commands(&update["availableCommands"]));
        }
        "usage_update" => {
            if let Some(usage) = options::usage(update) {
                session.set_usage(usage);
            }
        }
        "session_info_update" => {
            if let Some(title) = update["title"].as_str() {
                session.set_agent_title(title);
            }
        }
        _ => return false,
    }
    true
}

fn handle_request(session: &Session, acp: &AcpState, method: &str, id: &Value, params: &Value) {
    match method {
        "session/request_permission" => {
            if let Some(update) = params.get("toolCall")
                && let Some(tool) = tool_patch(update)
            {
                session.emit_tool(tool, Some(update));
            }
            session.begin_permission(acp_permission(id, params));
        }
        "cursor/create_plan" => {
            let text = params
                .get("plan")
                .and_then(|plan| plan.as_str())
                .or_else(|| params.get("overview").and_then(|plan| plan.as_str()))
                .unwrap_or("");
            if !text.is_empty() {
                session.append(AgentEventBody::Plan {
                    entries: vec![AgentPlanEntry {
                        content: clip(text, 8_000),
                        status: "pending".into(),
                        priority: None,
                    }],
                });
            }
            if let Some(entries) = plan_entries(params.get("todos")) {
                session.append(AgentEventBody::Plan { entries });
            }
            session.begin_permission(PendingPermission {
                request_id: id_string(id),
                title: params
                    .get("name")
                    .and_then(|name| name.as_str())
                    .unwrap_or("Approve this plan?")
                    .to_owned(),
                options: allow_reject(),
                tool_call_id: None,
                acp_id: Some(id.clone()),
                reply: PermissionReply::CursorPlan,
                ..Default::default()
            });
        }
        "elicitation/create" => match questions::read(params) {
            Ok(question) => session.begin_permission(PendingPermission {
                request_id: id_string(id),
                title: question.message.clone(),
                options: questions::as_options(&question),
                tool_call_id: params["toolCallId"].as_str().map(str::to_owned),
                acp_id: Some(id.clone()),
                elicitation: params.get("elicitationId").cloned(),
                question: Some(question),
                ..Default::default()
            }),
            Err(error) => {
                let _ = acp.process.write_json(&json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {"code": -32602, "message": format!("{error:#}")}
                }));
            }
        },
        "cursor/ask_question" => session.begin_permission(question_permission(id, params)),
        _ => {
            let _ = method_not_found(&acp.process, id, method);
        }
    }
}

fn apply_update(session: &Session, update: &Value) {
    let mut mapped = map_update(update);
    // Copilot logs the files it makes as messages that belong to no reply.
    if update["messageId"].is_null()
        && let Some(path) = mapped.assistant.first().and_then(|text| text.strip_prefix("Info: "))
        && std::path::Path::new(path.trim()).is_absolute()
    {
        return;
    }
    if let Some(text) = mapped.assistant.first_mut() {
        // Two messages in a row are two paragraphs.
        let id = update["messageId"].as_str();
        let mut state = lock(&session.state);
        let another = id.is_some() && state.message_id.is_some() && state.message_id.as_deref() != id;
        if another
            && matches!(
                state.events.last().map(|event| &event.body),
                Some(AgentEventBody::AssistantText { .. })
            )
        {
            text.insert_str(0, "\n\n");
        }
        if id.is_some() {
            state.message_id = id.map(str::to_owned);
        }
    }
    if let Some((text, warning)) = mapped.notice {
        session.append(AgentEventBody::Notice { text, warning });
    }
    for text in mapped.assistant {
        if !text.is_empty() {
            session.append(AgentEventBody::AssistantText { text });
        }
    }
    for text in mapped.thought {
        if !text.is_empty() {
            session.append(AgentEventBody::Thought { text });
        }
    }
    for tool in mapped.tools {
        session.emit_tool(tool, Some(update));
    }
    if !mapped.plan.is_empty() {
        session.append(AgentEventBody::Plan {
            entries: mapped.plan,
        });
    }
}

fn acp_permission(id: &Value, params: &Value) -> PendingPermission {
    let mut options = params
        .get("options")
        .and_then(|options| options.as_array())
        .map(|options| {
            options
                .iter()
                .filter_map(|option| {
                    Some(AgentPermissionOption {
                        id: option.get("optionId")?.as_str()?.to_owned(),
                        name: option
                            .get("name")
                            .and_then(|name| name.as_str())
                            .unwrap_or("Choose")
                            .to_owned(),
                        kind: option
                            .get("kind")
                            .and_then(|kind| kind.as_str())
                            .unwrap_or("allow_once")
                            .to_owned(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if options.is_empty() {
        options = allow_reject();
    }
    let title = params
        .get("title")
        .and_then(|title| title.as_str())
        .or_else(|| {
            params
                .pointer("/toolCall/title")
                .and_then(|title| title.as_str())
        })
        .unwrap_or("Permission requested");
    let tool_call_id = params
        .pointer("/toolCall/toolCallId")
        .or_else(|| params.pointer("/subject/toolCall/toolCallId"))
        .and_then(|id| id.as_str())
        .map(str::to_owned);
    PendingPermission {
        request_id: id_string(id),
        title: title.to_owned(),
        options,
        tool_call_id,
        acp_id: Some(id.clone()),
        ..Default::default()
    }
}

fn question_permission(id: &Value, params: &Value) -> PendingPermission {
    let question = params.pointer("/questions/0");
    let question_id = question
        .and_then(|question| question.get("id"))
        .and_then(|id| id.as_str())
        .unwrap_or("question")
        .to_owned();
    let title = question
        .and_then(|question| question.get("prompt"))
        .and_then(|prompt| prompt.as_str())
        .or_else(|| params.get("title").and_then(|title| title.as_str()))
        .unwrap_or("Question");
    let options = question
        .and_then(|question| question.get("options"))
        .and_then(|options| options.as_array())
        .map(|options| {
            options
                .iter()
                .filter_map(|option| {
                    let id = option.get("id").and_then(|id| id.as_str())?;
                    let name = option
                        .get("label")
                        .or_else(|| option.get("name"))
                        .and_then(|name| name.as_str())
                        .unwrap_or(id);
                    Some(AgentPermissionOption {
                        id: id.to_owned(),
                        name: name.to_owned(),
                        kind: "allow_once".into(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .filter(|options| !options.is_empty())
        .unwrap_or_else(allow_reject);
    PendingPermission {
        request_id: id_string(id),
        title: title.to_owned(),
        options,
        tool_call_id: None,
        acp_id: Some(id.clone()),
        reply: PermissionReply::CursorQuestion,
        question_id: Some(question_id),
        ..Default::default()
    }
}

fn permission_result(pending: &PendingPermission, option_id: Option<String>) -> Value {
    match pending.reply {
        PermissionReply::Acp => {
            if let Some(option_id) = option_id {
                json!({"outcome": {"outcome": "selected", "optionId": option_id}})
            } else {
                json!({"outcome": {"outcome": "cancelled"}})
            }
        }
        PermissionReply::CursorPlan => {
            json!({"approved": super::option_allows(option_id.as_deref(), &pending.options)})
        }
        PermissionReply::CursorQuestion => {
            let mut answers = serde_json::Map::new();
            if let (Some(question), Some(option)) = (&pending.question_id, option_id) {
                answers.insert(question.clone(), Value::String(option));
            }
            json!({"answers": answers})
        }
        PermissionReply::Claude => Value::Null,
    }
}

fn method_not_found(process: &Process, id: &Value, method: &str) -> Result<()> {
    process.write_json(&json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {"code": -32601, "message": format!("{method} is not supported by Outpost")}
    }))
}

fn json_error(error: &Value) -> String {
    let message = error
        .get("message")
        .and_then(|message| message.as_str())
        .unwrap_or("agent request failed");
    let code = error
        .get("code")
        .and_then(|code| code.as_i64())
        .unwrap_or(-1);
    format!("{message} ({code})")
}

fn id_string(id: &Value) -> String {
    match id {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        other => other.to_string(),
    }
}

pub(crate) fn allow_reject() -> Vec<AgentPermissionOption> {
    vec![
        AgentPermissionOption {
            id: "allow-once".into(),
            name: "Allow once".into(),
            kind: "allow_once".into(),
        },
        AgentPermissionOption {
            id: "reject-once".into(),
            name: "Reject".into(),
            kind: "reject_once".into(),
        },
    ]
}

