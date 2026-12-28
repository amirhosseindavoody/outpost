use crate::{
    buffer::Buffers,
    shell::{ConfigState, Shell},
    workspace::Workspace,
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{Listing, Request, Response, VERSION, local, read_frame, write_frame};
use rustix::fs::{FlockOperation, OFlags};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Once};
use std::time::Instant;
use std::{env, thread};

struct ServerState {
    started_at: Instant,
    active_sessions: AtomicUsize,
    next_connection: AtomicU64,
    shutdown: Once,
    socket_path: PathBuf,
    commands: Mutex<crate::commands::CommandQueue>,
    ptys: Mutex<crate::pty::Sessions>,
    agents: crate::agent::Agents,
    searches: crate::search::SearchRegistry,
    memory: Arc<crate::memory::MemoryMonitor>,
    lsp: crate::lsp::Pool,
    /// Each workspace's dock layout as a client last saved it, by root.
    layouts: Mutex<HashMap<String, serde_json::Value>>,
}

impl ServerState {
    fn shutdown(&self) {
        self.shutdown.call_once(|| {
            self.lsp.shutdown();
            crate::runtime::shutdown();
            let _ = fs::remove_file(&self.socket_path);
            self.memory.write_summary();
        });
    }

    fn ptys(&self) -> Result<std::sync::MutexGuard<'_, crate::pty::Sessions>> {
        self.ptys
            .lock()
            .map_err(|_| anyhow!("workspace PTY state unavailable"))
    }

    fn commands(&self) -> Result<std::sync::MutexGuard<'_, crate::commands::CommandQueue>> {
        self.commands
            .lock()
            .map_err(|_| anyhow!("client command queue unavailable"))
    }
}

/// Forgets the blocks a window reported when its connection closes.
struct WindowGuard(u64);

impl Drop for WindowGuard {
    fn drop(&mut self) {
        crate::blocks::drop_window(self.0);
    }
}

struct SessionGuard<'a>(&'a AtomicUsize);

impl Drop for SessionGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

pub fn listen() -> Result<()> {
    let dir = local::runtime_dir()?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(dir.join("outpostd.lock"))?;
    match rustix::fs::flock(&lock, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => {}
        Err(rustix::io::Errno::WOULDBLOCK) => return Ok(()),
        Err(error) => return Err(error.into()),
    }

    let config = Arc::new(Mutex::new(ConfigState::load()?));
    let buffers = Arc::new(Mutex::new(Buffers::new()?));
    if let Err(error) = crate::cli::install_shim(&dir) {
        eprintln!("outpost command for terminals unavailable: {error:#}");
    }
    let path = dir.join("outpostd.sock");
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(&path)?,
        Ok(_) => bail!("refusing to replace {}", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let mut signals = signal_hook::iterator::Signals::new([
        signal_hook::consts::SIGINT,
        signal_hook::consts::SIGTERM,
    ])?;
    let listener = UnixListener::bind(&path).with_context(|| format!("bind {}", path.display()))?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let state = Arc::new(ServerState {
        started_at: Instant::now(),
        active_sessions: AtomicUsize::new(0),
        next_connection: AtomicU64::new(1),
        shutdown: Once::new(),
        socket_path: path,
        commands: Mutex::new(crate::commands::CommandQueue::new()),
        ptys: Mutex::new(crate::pty::Sessions::new()),
        agents: crate::agent::Agents::open()?,
        searches: crate::search::SearchRegistry::default(),
        memory: crate::memory::MemoryMonitor::start(dir.join("memory.log")),
        lsp: crate::lsp::Pool::default(),
        layouts: Mutex::new(HashMap::new()),
    });
    let signal_state = Arc::clone(&state);
    thread::spawn(move || {
        if signals.forever().next().is_some() {
            signal_state.shutdown();
            std::process::exit(0);
        }
    });
    for connection in listener.incoming() {
        let stream = match connection {
            Ok(stream) => stream,
            Err(error) => {
                state.shutdown();
                return Err(error.into());
            }
        };
        let config = Arc::clone(&config);
        let buffers = Arc::clone(&buffers);
        let state = Arc::clone(&state);
        thread::spawn(move || {
            if let Err(error) = serve(&stream, &stream, &config, &buffers, &state) {
                eprintln!("client disconnected: {error:#}");
            }
        });
    }
    Ok(())
}

pub fn stdio() -> Result<()> {
    let mut socket = local::connect_or_start(env::current_exe()?.as_os_str())?;
    let mut writer = socket.try_clone()?;
    thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut writer);
        let _ = writer.shutdown(Shutdown::Write);
    });

    // Binary frames may contain no newlines, so flush each copy to stdout.
    let mut stdout = io::stdout().lock();
    let mut buffer = [0; 16384];
    loop {
        let size = socket.read(&mut buffer)?;
        if size == 0 {
            return Ok(());
        }
        stdout.write_all(&buffer[..size])?;
        stdout.flush()?;
    }
}

fn serve(
    mut input: impl Read,
    mut output: impl Write + Send,
    config: &Arc<Mutex<ConfigState>>,
    buffers: &Mutex<Buffers>,
    state: &ServerState,
) -> Result<()> {
    let Some(hello) = read_frame(&mut input)? else {
        return Ok(());
    };
    if let Request::Hello { version } = hello {
        write_frame(&mut output, &Response::Hello { version: VERSION })?;
        if version != VERSION {
            return Ok(());
        }
    } else {
        write_frame(
            &mut output,
            &Response::Error {
                message: "hello is required".into(),
            },
        )?;
        return Ok(());
    }

    state.active_sessions.fetch_add(1, Ordering::Relaxed);
    let _guard = SessionGuard(&state.active_sessions);
    let mut session = Session {
        connection_id: state.next_connection.fetch_add(1, Ordering::Relaxed),
        ..Session::default()
    };
    let _window = WindowGuard(session.connection_id);
    while let Some(request) = read_frame(&mut input)? {
        if matches!(request, Request::StreamSubscribe) {
            let Some(workspace) = session.workspace.as_ref() else {
                write_frame(
                    &mut output,
                    &Response::Error {
                        message: "open a workspace before subscribing to events".into(),
                    },
                )?;
                continue;
            };
            let installs = session.workspace_servers()?.installs();
            let watched = crate::watch::attach(workspace.path());
            return crate::stream::run(
                input,
                output,
                crate::stream::Shared {
                    workspace,
                    ptys: &state.ptys,
                    commands: &state.commands,
                    agents: &state.agents,
                    connection_id: session.connection_id,
                    installs,
                    watched,
                },
            );
        }
        let stop = matches!(request, Request::DaemonStop);
        let response = match session.request(request, config, buffers, state) {
            Ok(response) => response,
            Err(error) => Response::Error {
                message: format!("{error:#}"),
            },
        };
        if stop && matches!(response, Response::Ok) {
            let _ = write_frame(&mut output, &response);
            let _ = output.flush();
            state.shutdown();
            std::process::exit(0);
        }
        write_frame(&mut output, &response)?;
    }
    Ok(())
}

#[derive(Default)]
struct Session {
    connection_id: u64,
    workspace: Option<Workspace>,
    shells: HashMap<u32, Shell>,
    next_id: u32,
    lsp: Option<crate::lsp::WorkspaceServers>,
    proposals: crate::workspace_edit::Proposals,
    large: crate::large::LargeDocs,
    watched: Option<Arc<crate::watch::Watched>>,
}

fn read_lsp_config(config: &Mutex<ConfigState>) -> Result<crate::lsp::Config> {
    Ok(config
        .lock()
        .map_err(|_| anyhow!("daemon configuration unavailable"))?
        .config()
        .lsp
        .clone())
}

fn checked_lsp_document(
    workspace: &Workspace,
    buffers: &Mutex<Buffers>,
    config: &Mutex<ConfigState>,
    path: &str,
    revision: u64,
) -> Result<(String, String, crate::lsp::Config)> {
    ensure!(
        !crate::buffer::is_untitled(path),
        "language features require a saved workspace path"
    );
    let snapshot = buffers
        .lock()
        .map_err(|_| anyhow!("buffer state unavailable"))?
        .open(workspace, path)?;
    let Response::Buffer {
        path,
        text,
        revision: current,
        ..
    } = snapshot
    else {
        unreachable!("buffer open always returns a snapshot")
    };
    ensure!(current == revision, "stale language request revision");
    let lsp_config = read_lsp_config(config)?
        .with_package_servers(crate::packages::language_servers(workspace.path()));
    Ok((path, text, lsp_config))
}

fn workspace_trust_response(workspace: &crate::workspace::Workspace) -> Result<Response> {
    let choice = crate::trust::choice_for(workspace.path());
    let report = crate::trust::detect(workspace.path());
    Ok(Response::WorkspaceTrust {
        choice,
        environment: report.kind.to_owned(),
        environment_path: report.path.as_ref().map(|path| path.display().to_string()),
        applied: choice == outpost_protocol::TrustChoice::Trusted && report.applicable,
    })
}

fn terminal_environment(workspace: &crate::workspace::Workspace) -> Result<Vec<(String, String)>> {
    let choice = crate::trust::choice_for(workspace.path());
    if choice == outpost_protocol::TrustChoice::Blocked {
        bail!("workspace is blocked");
    }
    Ok(crate::trust::terminal_env(workspace.path(), choice))
}

fn agent_command_visible(
    command: &str,
    path_env: Option<&std::ffi::OsStr>,
    cwd: &std::path::Path,
) -> bool {
    if command.is_empty() || command.contains('\0') {
        return false;
    }
    let executable = |path: &std::path::Path| {
        let path = cwd.join(path);
        path.is_file() && rustix::fs::access(&path, rustix::fs::Access::EXEC_OK).is_ok()
    };
    if command.contains('/') {
        return executable(std::path::Path::new(command));
    }
    path_env
        .is_some_and(|path| std::env::split_paths(path).any(|dir| executable(&dir.join(command))))
}

impl Session {
    fn root(&self) -> Result<String> {
        Ok(self
            .workspace()?
            .path()
            .to_str()
            .context("workspace path must be UTF-8")?
            .to_owned())
    }

    /// The open workspace's block instances (see blocks.rs).
    fn block_list(
        &mut self,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<Vec<outpost_protocol::BlockInstance>> {
        use outpost_protocol::{BlockInstance, PtyStatus};
        let mut blocks = vec![
            BlockInstance {
                id: "workspace".into(),
                kind: "workspace".into(),
                title: self.root()?,
                activity: None,
            },
            BlockInstance {
                id: "files".into(),
                kind: "files".into(),
                title: "Files".into(),
                activity: None,
            },
            BlockInstance {
                id: "lsp".into(),
                kind: "lsp".into(),
                title: "Language servers".into(),
                activity: None,
            },
        ];
        if let Response::PtyList { sessions } =
            self.request(Request::PtyList, config, buffers, state)?
        {
            for session in sessions {
                let name = session
                    .command
                    .rsplit('/')
                    .next()
                    .unwrap_or(&session.command)
                    .to_owned();
                blocks.push(BlockInstance {
                    id: format!("terminal:{}", session.id),
                    kind: "terminal".into(),
                    title: match &session.agent {
                        Some(agent) => format!("{agent} {}", session.id),
                        None => format!("{name} {}", session.id),
                    },
                    // Exited is done; else what its program last reported.
                    activity: if session.status == PtyStatus::Exited {
                        Some("done".to_owned())
                    } else {
                        session.activity.clone()
                    },
                });
            }
        }
        for session in state.agents.list(self.workspace()?)? {
            blocks.push(BlockInstance {
                id: format!("agent:{}", session.id),
                kind: "agent".into(),
                title: if session.title.is_empty() {
                    session.agent.clone()
                } else {
                    session.title.clone()
                },
                activity: Some(crate::blocks::agent_activity(session.status).to_owned()),
            });
        }
        blocks.extend(crate::runtime::list(self.workspace()?.path()));
        // What the workspace's windows show: files in the editor, viewers,
        // diffs, settings.
        for block in crate::blocks::window_blocks(&self.root()?) {
            if !blocks.iter().any(|known| known.id == block.id) {
                blocks.push(block);
            }
        }
        Ok(blocks)
    }

    /// Sends a call on a window's block to the window that shows the
    /// workspace, and waits for its answer.
    fn window_call(
        &mut self,
        id: &str,
        method: &str,
        args: serde_json::Value,
        state: &ServerState,
    ) -> Result<serde_json::Value> {
        const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(15);
        let command = state.commands()?.post(
            Some(self.root()?),
            outpost_protocol::ClientCommand::BlockCall {
                id: id.to_owned(),
                method: method.to_owned(),
                args,
            },
        )?;
        crate::events::pulse();
        let deadline = Instant::now() + ANSWER_WITHIN;
        loop {
            let status = state.commands()?.status(command)?;
            if status.done {
                return crate::blocks::window_result(status.result.as_deref().unwrap_or(""));
            }
            if Instant::now() >= deadline {
                // Finished, so no window runs it later.
                let _ = state.commands()?.done(command, Some("timed out".into()));
                if status.claimed {
                    bail!("the window didn't answer {id} {method} in time");
                }
                bail!("no window is showing this workspace, so {id} can't be called");
            }
            thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    fn block_new(
        &mut self,
        kind: &str,
        args: serde_json::Value,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<serde_json::Value> {
        if crate::packages::is_package_kind(kind) {
            let root = self.workspace()?.path().to_path_buf();
            let found = crate::packages::kind(&root, kind)
                .with_context(|| format!("no package block kind {kind} can run here"))?;
            crate::blocks::check_args_in(
                &crate::packages::kind_info(&found).methods,
                kind,
                "new",
                &args,
            )?;
        } else {
            crate::blocks::check_args(kind, "new", &args)?;
        }
        let text = |name: &str| {
            args.get(name)
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        };
        let created = self.block_create(kind, &args, config, buffers, state)?;
        // `--show` or `--beside`: the window of this workspace opens it.
        let beside = text("beside").filter(|beside| !beside.is_empty());
        let show = args.get("show").and_then(serde_json::Value::as_bool) == Some(true);
        if (show || beside.is_some())
            && let Some(id) = created.get("id").and_then(serde_json::Value::as_str)
        {
            let root = self.root()?;
            self.request(
                Request::ClientCommandPost {
                    root: Some(root),
                    command: outpost_protocol::ClientCommand::ShowBlock {
                        id: id.to_owned(),
                        beside,
                    },
                },
                config,
                buffers,
                state,
            )?;
        }
        Ok(created)
    }

    fn block_create(
        &mut self,
        kind: &str,
        args: &serde_json::Value,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<serde_json::Value> {
        let text = |name: &str| {
            args.get(name)
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        };
        let number = |name: &str, default: u16| {
            args.get(name)
                .and_then(serde_json::Value::as_u64)
                .map_or(default, |value| value.min(1000) as u16)
        };
        Ok(match kind {
            "terminal" => {
                let size = outpost_protocol::TerminalSize {
                    rows: number("rows", 24),
                    cols: number("cols", 80),
                };
                match self.request(
                    Request::PtySpawn { agent: None, size },
                    config,
                    buffers,
                    state,
                )? {
                    Response::PtySpawned { session } => {
                        serde_json::json!({ "id": format!("terminal:{}", session.id) })
                    }
                    _ => bail!("unexpected terminal response"),
                }
            }
            "agent" => {
                let request = Request::AgentStart {
                    agent: text("agent").unwrap_or_default(),
                    model: text("model"),
                    cwd: text("cwd"),
                    prompt: text("prompt").unwrap_or_default(),
                    backend: None,
                };
                match self.request(request, config, buffers, state)? {
                    Response::AgentStarted { session } => {
                        serde_json::json!({ "id": format!("agent:{}", session.id) })
                    }
                    _ => bail!("unexpected agent response"),
                }
            }
            kind if crate::packages::is_package_kind(kind) => {
                let root = self.workspace()?.path().to_path_buf();
                let found = crate::packages::kind(&root, kind)
                    .with_context(|| format!("no package block kind {kind} can run here"))?;
                let params = args
                    .get("params")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                if found.manifest.show == outpost_protocol::PackageShow::Terminal {
                    // A terminal block is a terminal that runs the kind's program.
                    ensure!(
                        crate::trust::is_trusted(&root),
                        "package blocks run only in trusted workspaces"
                    );
                    let config = config
                        .lock()
                        .map_err(|_| anyhow!("daemon configuration unavailable"))?
                        .config()
                        .clone();
                    let workspace = self.workspace()?;
                    let mut extra = terminal_environment(workspace)?;
                    extra.extend(crate::packages::environment(&found));
                    extra.push(("OUTPOST_BLOCK_KIND".into(), found.kind.clone()));
                    if let Some(path) = params.get("path").and_then(serde_json::Value::as_str) {
                        extra.push(("OUTPOST_BLOCK_PATH".into(), path.to_owned()));
                    }
                    let size = outpost_protocol::TerminalSize {
                        rows: number("rows", 24),
                        cols: number("cols", 80),
                    };
                    let session = state.ptys()?.spawn_program(
                        workspace,
                        &config,
                        &found.manifest.title,
                        &crate::packages::argv(&found),
                        size,
                        &extra,
                    )?;
                    crate::events::pulse();
                    serde_json::json!({ "id": format!("terminal:{}", session.id) })
                } else {
                    serde_json::json!({ "id": crate::runtime::start(&root, &found, params)? })
                }
            }
            other => bail!("{other} blocks are not created with block_new"),
        })
    }

    fn block_call(
        &mut self,
        id: &str,
        method: &str,
        args: serde_json::Value,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<serde_json::Value> {
        use serde_json::{Value, json};
        let (kind, key) = crate::blocks::split_id(id)?;
        ensure!(method != "new", "use block_new to create a block");
        if let Some(methods) = crate::blocks::window_methods(&self.root()?, kind) {
            crate::blocks::check_args_in(&methods, kind, method, &args)?;
            return self.window_call(id, method, args, state);
        }
        if crate::packages::is_package_kind(kind) {
            let root = self.workspace()?.path().to_path_buf();
            if let Some(found) = crate::packages::kind(&root, kind) {
                crate::blocks::check_args_in(
                    &crate::packages::kind_info(&found).methods,
                    kind,
                    method,
                    &args,
                )?;
            } else {
                // Its package went away; it can still be viewed and closed.
                ensure!(
                    crate::packages::BUILT_IN_METHODS.contains(&method),
                    "the package of {id} is gone, so it only takes view and close"
                );
            }
            return crate::runtime::call(&root, id, method, args);
        }
        crate::blocks::check_args(kind, method, &args)?;
        let text = |name: &str| {
            args.get(name)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let number = |name: &str| args.get(name).and_then(Value::as_u64);
        let call =
            |session: &mut Self, request: Request| session.request(request, config, buffers, state);
        Ok(match (kind, method) {
            ("terminal", "snapshot" | "read") => {
                let offset = if method == "read" {
                    number("offset").unwrap_or(0)
                } else {
                    0
                };
                match call(
                    self,
                    Request::PtyExchange {
                        id: key.to_owned(),
                        offset,
                        data: Vec::new(),
                        size: None,
                    },
                )? {
                    Response::PtyUpdate {
                        data, offset, eof, ..
                    } => {
                        let raw = String::from_utf8_lossy(&data);
                        if method == "read" {
                            json!({ "text": raw, "offset": offset, "eof": eof })
                        } else {
                            let lines = number("lines").unwrap_or(50) as usize;
                            json!({ "text": crate::blocks::last_lines(&crate::blocks::plain_text(&raw), lines), "offset": offset })
                        }
                    }
                    _ => bail!("unexpected terminal response"),
                }
            }
            ("terminal", "send") => {
                call(
                    self,
                    Request::PtyExchange {
                        id: key.to_owned(),
                        offset: 0,
                        data: text("text").into_bytes(),
                        size: None,
                    },
                )?;
                json!({})
            }
            ("terminal", "format") => json!({ "text": crate::blocks::plain_text(&text("text")) }),
            ("terminal", "close") => {
                call(self, Request::PtyClose { id: key.to_owned() })?;
                json!({})
            }
            ("agent", "status") => {
                let session = state
                    .agents
                    .list(self.workspace()?)?
                    .into_iter()
                    .find(|session| session.id == key)
                    .with_context(|| format!("unknown agent session {key}"))?;
                serde_json::to_value(session)?
            }
            ("agent", "prompt") => match call(
                self,
                Request::AgentPrompt {
                    id: key.to_owned(),
                    text: text("text"),
                },
            )? {
                Response::AgentUpdated { session } => serde_json::to_value(session)?,
                _ => bail!("unexpected agent response"),
            },
            ("agent", "cancel") => match call(self, Request::AgentCancel { id: key.to_owned() })? {
                Response::AgentUpdated { session } => serde_json::to_value(session)?,
                _ => bail!("unexpected agent response"),
            },
            ("agent", "answer") => {
                let option = text("option");
                match call(
                    self,
                    Request::AgentPermission {
                        id: key.to_owned(),
                        request_id: text("request"),
                        option_id: (!option.is_empty()).then_some(option),
                    },
                )? {
                    Response::AgentUpdated { session } => serde_json::to_value(session)?,
                    _ => bail!("unexpected agent response"),
                }
            }
            ("lsp", "status") => match call(self, Request::LspServerStatus)? {
                Response::LspServerStatuses { servers } => json!({ "servers": servers }),
                _ => bail!("unexpected language server response"),
            },
            ("lsp", "control") => {
                let action = serde_json::from_value(json!(text("action")))
                    .context("action is start, stop or restart")?;
                match call(self, Request::LspServerControl { server: text("server"), action })? {
                    Response::LspServerStatuses { servers } => json!({ "servers": servers }),
                    _ => bail!("unexpected language server response"),
                }
            }
            ("lsp", "logs") => match call(
                self,
                Request::LspServerLogs {
                    server: text("server"),
                    tail: number("tail").map(|tail| tail.min(200) as usize),
                },
            )? {
                Response::LspServerLogEntries { entries, .. } => json!({ "entries": entries }),
                _ => bail!("unexpected language server response"),
            },
            ("workspace", "prompts") => match call(self, Request::PromptList)? {
                Response::Prompts { prompts } => json!({ "prompts": prompts }),
                _ => bail!("unexpected prompts response"),
            },
            ("agent", "transcript") => match call(
                self,
                Request::AgentAttach {
                    id: key.to_owned(),
                    after: number("after").unwrap_or(0),
                },
            )? {
                Response::AgentAttached { session, events } => {
                    json!({ "session": session, "events": events })
                }
                _ => bail!("unexpected agent response"),
            },
            ("agent", "close") => {
                call(self, Request::AgentClose { id: key.to_owned() })?;
                json!({})
            }
            ("files", "list") => {
                let path = match text("path").as_str() {
                    "" => ".".to_owned(),
                    other => other.to_owned(),
                };
                match call(self, Request::List { path })? {
                    Response::Listed { entries } => json!({ "entries": entries }),
                    _ => bail!("unexpected list response"),
                }
            }
            ("files", "selection") => {
                let root = self.root()?;
                match crate::blocks::selection(&root) {
                    Some((paths, at_ms)) => json!({ "paths": paths, "at_ms": at_ms }),
                    None => json!({ "paths": [] }),
                }
            }
            ("files", "touched") => match call(self, Request::AgentTouches)? {
                Response::AgentTouches { touches, .. } => json!({ "touches": touches }),
                _ => bail!("unexpected touches response"),
            },
            ("files", "stat") => match call(self, Request::FsStat { path: text("path") })? {
                Response::FsStat(stat) => serde_json::to_value(stat)?,
                _ => bail!("unexpected stat response"),
            },
            ("files", "read") => {
                let len = number("len")
                    .unwrap_or(outpost_protocol::FS_RANGE_LIMIT)
                    .min(outpost_protocol::FS_RANGE_LIMIT);
                match call(
                    self,
                    Request::FsReadRange {
                        path: text("path"),
                        offset: number("offset").unwrap_or(0),
                        len,
                    },
                )? {
                    Response::FsRange {
                        data, size, eof, ..
                    } => match String::from_utf8(data) {
                        Ok(text) => json!({ "text": text, "size": size, "eof": eof }),
                        Err(error) => {
                            json!({ "base64": crate::blocks::base64(error.as_bytes()), "size": size, "eof": eof })
                        }
                    },
                    _ => bail!("unexpected read response"),
                }
            }
            ("workspace", "open" | "run" | "show") => {
                let root = self.root()?;
                let command = match method {
                    "open" => {
                        let path = text("path");
                        let absolute = if path.starts_with('/') {
                            path
                        } else {
                            format!("{}/{}", root.trim_end_matches('/'), path)
                        };
                        outpost_protocol::ClientCommand::Open {
                            path: absolute,
                            line: number("line").map(|value| value as u32),
                            column: number("column").map(|value| value as u32),
                            wait: false,
                        }
                    }
                    "run" => outpost_protocol::ClientCommand::RunAction {
                        action: text("action"),
                    },
                    _ => outpost_protocol::ClientCommand::ShowBuffer {
                        title: text("title"),
                        text: text("text"),
                    },
                };
                match call(
                    self,
                    Request::ClientCommandPost {
                        root: Some(root),
                        command,
                    },
                )? {
                    Response::ClientCommandQueued { id } => json!({ "queued": id }),
                    _ => bail!("unexpected client command response"),
                }
            }
            _ => bail!("{kind} blocks have no method {method}"),
        })
    }

    fn workspace(&self) -> Result<&Workspace> {
        self.workspace.as_ref().context("open a workspace first")
    }

    /// The language servers this connection's workspace shares with every
    /// other connection that has the same workspace open.
    fn workspace_servers(&self) -> Result<&crate::lsp::WorkspaceServers> {
        self.lsp.as_ref().context("open a workspace first")
    }

    /// The language servers to use: the configured ones, and those the
    /// workspace's packages run.
    fn lsp_config(&self, config: &Mutex<ConfigState>) -> Result<crate::lsp::Config> {
        let base = read_lsp_config(config)?;
        Ok(match &self.workspace {
            Some(workspace) => base.with_package_servers(crate::packages::language_servers(workspace.path())),
            None => base,
        })
    }

    fn lsp(&self) -> Result<std::sync::MutexGuard<'_, crate::lsp::Servers>> {
        self.workspace_servers()?.lock()
    }

    fn shell(&mut self, id: u32) -> Result<&mut Shell> {
        self.shells
            .get_mut(&id)
            .with_context(|| format!("unknown terminal {id}"))
    }

    fn request(
        &mut self,
        request: Request,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<Response> {
        Ok(match request {
            Request::Hello { .. } => bail!("hello is only allowed at connection start"),
            Request::Open { path } => {
                ensure!(
                    self.shells.is_empty(),
                    "close the terminals before changing workspace"
                );
                let workspace = Workspace::open(&path)?;
                let root = workspace
                    .path()
                    .to_str()
                    .context("workspace path must be UTF-8")?
                    .to_owned();
                self.lsp = Some(state.lsp.open(workspace.path(), config)?);
                crate::runtime::sync_packages(workspace.path());
                self.workspace = Some(workspace);
                Response::Opened { root }
            }
            Request::List { path } => Response::Listed {
                entries: self.workspace()?.list(&path)?,
            },
            Request::ListMany { paths } => {
                let workspace = self.workspace()?;
                Response::ListedMany {
                    listings: paths
                        .into_iter()
                        .map(|path| match workspace.list(&path) {
                            Ok(entries) => Listing {
                                path,
                                entries: Some(entries),
                                error: None,
                            },
                            Err(error) => Listing {
                                path,
                                entries: None,
                                error: Some(format!("{error:#}")),
                            },
                        })
                        .collect(),
                }
            }
            Request::Read { path } => Response::File {
                text: self.workspace()?.read(&path)?,
            },
            Request::FsStat { path } => Response::FsStat(self.workspace()?.stat(&path)?),
            Request::FsReadRange { path, offset, len } => {
                let (data, size, eof) = self.workspace()?.read_range(&path, offset, len)?;
                Response::FsRange {
                    offset,
                    data,
                    size,
                    eof,
                }
            }
            Request::ListeningPorts => {
                let shells = state.ptys()?.pids(self.workspace()?)?;
                let roots: Vec<u32> = shells.iter().map(|(_, pid)| *pid).collect();
                let ports = crate::ports::find(&roots)
                    .into_iter()
                    .map(|found| outpost_protocol::ListeningPort {
                        port: found.port,
                        address: found.address,
                        pid: found.pid,
                        command: found.command,
                        pty: shells
                            .iter()
                            .find(|(_, pid)| *pid == found.root_pid)
                            .map(|(id, _)| id.clone())
                            .unwrap_or_default(),
                    })
                    .collect();
                Response::Ports { ports }
            }
            Request::PromptList => Response::Prompts {
                prompts: state.agents.prompts(self.workspace()?),
            },
            Request::AgentTouches => {
                let now_ms = crate::agent::now_ms();
                let (touches, sessions) = state.agents.touches(self.workspace()?, now_ms);
                Response::AgentTouches {
                    now_ms,
                    touches,
                    sessions,
                }
            }
            Request::WindowBlocks { kinds, blocks } => {
                let root = self.root()?;
                crate::blocks::set_window(&root, self.connection_id, kinds, blocks)?;
                Response::Ok
            }
            Request::SelectionSet { paths } => {
                let root = self.root()?;
                crate::blocks::set_selection(&root, paths.clone(), crate::agent::now_ms())?;
                crate::bus::publish(
                    std::path::Path::new(&root),
                    "selection.changed",
                    serde_json::json!({ "paths": paths }),
                );
                Response::Ok
            }
            Request::ArchiveList { path } => {
                let workspace = self.workspace()?;
                let format = crate::archive::format_of(&path)
                    .with_context(|| format!("{path} is not a zip or tar archive"))?;
                let (entries, truncated) =
                    crate::archive::list(workspace.open_regular(&path)?, format)?;
                Response::ArchiveEntries { entries, truncated }
            }
            Request::ArchiveRead {
                path,
                member,
                offset,
                len,
            } => {
                let workspace = self.workspace()?;
                let format = crate::archive::format_of(&path)
                    .with_context(|| format!("{path} is not a zip or tar archive"))?;
                let (data, size, eof) = crate::archive::read(
                    workspace.open_regular(&path)?,
                    format,
                    &member,
                    offset,
                    len,
                )?;
                Response::FsRange {
                    offset,
                    data,
                    size,
                    eof,
                }
            }
            Request::ArchiveExtract { path, member, dest } => {
                let workspace = self.workspace()?;
                let format = crate::archive::format_of(&path)
                    .with_context(|| format!("{path} is not a zip or tar archive"))?;
                buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?
                    .ensure_no_drafts_under(workspace, &dest)?;
                let mut offset = 0;
                loop {
                    let (data, _, eof) = crate::archive::read(
                        workspace.open_regular(&path)?,
                        format,
                        &member,
                        offset,
                        outpost_protocol::FS_RANGE_LIMIT,
                    )?;
                    let len = data.len() as u64;
                    if offset == 0 || len > 0 {
                        workspace.write_range(&dest, offset, &data, offset == 0)?;
                    }
                    offset += len;
                    if eof || len == 0 {
                        break;
                    }
                }
                Response::Ok
            }
            Request::FsWrite {
                path,
                offset,
                data,
                create,
            } => {
                let workspace = self.workspace()?;
                if create {
                    buffers
                        .lock()
                        .map_err(|_| anyhow!("buffer state unavailable"))?
                        .ensure_no_drafts_under(workspace, &path)?;
                }
                workspace.write_range(&path, offset, &data, create)?;
                crate::bus::publish(
                    workspace.path(),
                    "file.saved",
                    serde_json::json!({ "path": path }),
                );
                Response::Ok
            }
            Request::BlockKinds => {
                let mut kinds = crate::blocks::kinds();
                if let Ok(workspace) = self.workspace() {
                    kinds.extend(
                        crate::packages::kinds(workspace.path())
                            .iter()
                            .map(crate::packages::kind_info),
                    );
                    kinds.extend(crate::blocks::window_kinds(&self.root()?));
                }
                Response::BlockKinds { kinds }
            }
            Request::PackageList => Response::Packages {
                packages: crate::packages::infos(self.workspace()?.path()),
            },
            Request::BlockList => Response::Blocks {
                blocks: self.block_list(config, buffers, state)?,
            },
            Request::BlockDescribe { id } => {
                let block = self
                    .block_list(config, buffers, state)?
                    .into_iter()
                    .find(|block| block.id == id)
                    .with_context(|| format!("no block {id} in this workspace"))?;
                let methods = if let Some(methods) =
                    crate::blocks::window_methods(&self.root()?, &block.kind)
                {
                    methods
                } else if crate::packages::is_package_kind(&block.kind) {
                    crate::packages::kind(self.workspace()?.path(), &block.kind)
                        .map(|kind| crate::packages::kind_info(&kind).methods)
                        .unwrap_or_default()
                } else {
                    crate::blocks::methods_of(&block.kind)?
                };
                let methods = methods
                    .into_iter()
                    .filter(|method| method.name != "new")
                    .collect();
                Response::BlockDescription { block, methods }
            }
            Request::BlockNew { kind, args } => Response::BlockResult {
                value: self.block_new(&kind, args, config, buffers, state)?,
            },
            Request::BlockCall { id, method, args } => Response::BlockResult {
                value: self.block_call(&id, &method, args, config, buffers, state)?,
            },
            Request::BlockBatch { calls } => {
                ensure!(calls.len() <= 64, "a batch holds at most 64 calls");
                let mut results = Vec::with_capacity(calls.len());
                for call in calls {
                    results.push(
                        match self.block_call(&call.id, &call.method, call.args, config, buffers, state) {
                            Ok(value) => outpost_protocol::BlockBatchResult {
                                value: Some(value),
                                error: None,
                            },
                            Err(error) => outpost_protocol::BlockBatchResult {
                                value: None,
                                error: Some(format!("{error:#}")),
                            },
                        },
                    );
                }
                Response::BlockResults { results }
            }
            Request::EventsPoll {
                after,
                topics,
                wait_ms,
            } => {
                ensure!(
                    !topics.is_empty() && topics.len() <= 32,
                    "name 1 to 32 topics, or *"
                );
                for topic in &topics {
                    ensure!(
                        crate::bus::valid_topic(topic),
                        "{topic} isn't a topic; topics are {}",
                        crate::bus::TOPICS.join(", ")
                    );
                }
                let root = self.workspace()?.path().to_owned();
                if crate::bus::wants(&topics, "files.changed") && self.watched.is_none() {
                    // Kept until the connection closes, so a follower that
                    // polls again hears what happened in between.
                    self.watched = Some(crate::watch::attach(&root));
                }
                let (events, last) = crate::bus::wait(
                    &root,
                    after,
                    &topics,
                    std::time::Duration::from_millis(u64::from(wait_ms.min(60_000))),
                );
                Response::BusEvents {
                    events: events
                        .into_iter()
                        .map(|event| outpost_protocol::BusEvent {
                            seq: event.seq,
                            topic: event.topic,
                            data: event.data,
                            at_ms: event.at_ms,
                        })
                        .collect(),
                    last,
                }
            }
            Request::LayoutGet => {
                let root = self.root()?;
                let layouts = state
                    .layouts
                    .lock()
                    .map_err(|_| anyhow!("layout state unavailable"))?;
                Response::Layout {
                    layout: layouts.get(&root).cloned(),
                }
            }
            Request::LayoutSet { layout } => {
                ensure!(
                    serde_json::to_vec(&layout)?.len() <= 1 << 20,
                    "a layout must fit in 1 MiB"
                );
                let root = self.root()?;
                state
                    .layouts
                    .lock()
                    .map_err(|_| anyhow!("layout state unavailable"))?
                    .insert(root.clone(), layout);
                crate::bus::publish(
                    std::path::Path::new(&root),
                    "layout.changed",
                    serde_json::json!({}),
                );
                Response::Ok
            }
            Request::ExplorerRename {
                from,
                to,
                overwrite,
            } => {
                let workspace = self.workspace()?;
                let mut buffers = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                if overwrite {
                    buffers.discard_under(workspace, &to)?;
                } else {
                    buffers.ensure_no_drafts_under(workspace, &to)?;
                }
                if workspace.rename_entry_overwrite(&from, &to, overwrite)? {
                    buffers.relocate(workspace, &from, &to)?;
                }
                Response::Ok
            }
            Request::ExplorerDelete { path } => {
                let workspace = self.workspace()?;
                let mut buffers = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                buffers.ensure_no_drafts_under(workspace, &path)?;
                workspace.delete_entry(&path)?;
                buffers.forget_under(workspace, &path)?;
                Response::Ok
            }
            Request::ExplorerCreate { path, directory } => {
                self.workspace()?.create_entry(&path, directory)?;
                Response::Ok
            }
            Request::DaemonStatus => Response::DaemonStatus {
                pid: std::process::id(),
                version: env!("CARGO_PKG_VERSION").into(),
                protocol_version: VERSION,
                uptime_secs: state.started_at.elapsed().as_secs(),
                active_sessions: state.active_sessions.load(Ordering::Relaxed) as u32,
                config_path: config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .path(),
            },
            Request::DaemonStop => Response::Ok,
            Request::AgentSetup { action } => {
                use outpost_protocol::AgentSetupAction;
                let home = crate::agent_setup::home()
                    .context("the daemon has no HOME to find agents' settings in")?;
                let changed = match action {
                    AgentSetupAction::Status => Vec::new(),
                    AgentSetupAction::Install => {
                        crate::agent_setup::install(&home).map_err(|error| anyhow!(error))?
                    }
                    AgentSetupAction::Remove => {
                        crate::agent_setup::remove(&home).map_err(|error| anyhow!(error))?
                    }
                };
                Response::AgentSetup {
                    agents: crate::agent_setup::status(&home),
                    changed,
                }
            }
            Request::DaemonConfig => {
                let config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::DaemonConfigUpdate { json } => {
                let mut config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                config.update(json)?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::DaemonReload => {
                let mut config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                config.reload()?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::WorkspaceConfig => {
                let workspace = self.workspace()?;
                Response::WorkspaceConfig {
                    path: workspace.workspace_config_path(),
                    json: workspace.read_workspace_config()?,
                }
            }
            Request::WorkspaceTrust => workspace_trust_response(self.workspace()?)?,
            Request::WorkspaceTrustSet { choice } => {
                let root = self.workspace()?.path().to_owned();
                crate::trust::set_choice(&root, choice)?;
                if choice != outpost_protocol::TrustChoice::Trusted {
                    self.lsp()?.clear();
                }
                crate::runtime::sync_packages(&root);
                workspace_trust_response(self.workspace()?)?
            }
            Request::WorkspaceConfigUpdate { json } => {
                let workspace = self.workspace()?;
                Response::WorkspaceConfig {
                    path: workspace.workspace_config_path(),
                    json: workspace.write_workspace_config(&json)?,
                }
            }
            Request::GitStatus => {
                let status = crate::git::status(self.workspace()?)?;
                Response::GitStatus {
                    repo: status.repo,
                    branch: status.branch,
                    entries: status.entries,
                }
            }
            Request::GitDiff { path } => {
                let diff = crate::git::diff(self.workspace()?, &path)?;
                Response::GitDiff {
                    path: diff.path,
                    old_text: diff.old_text,
                    new_text: diff.new_text,
                    old_exists: diff.old_exists,
                    new_exists: diff.new_exists,
                    binary: diff.binary,
                    truncated: diff.truncated,
                }
            }
            Request::GitStage { path } => {
                crate::git::stage(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitUnstage { path } => {
                crate::git::unstage(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitRevert { path } => {
                crate::git::revert(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitRemoveUntracked { path } => {
                crate::git::remove_untracked(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitCommit { message } => {
                crate::git::commit(self.workspace()?, &message)?;
                Response::Ok
            }
            Request::GitPull => Response::GitOp {
                summary: crate::git::pull(self.workspace()?)?,
            },
            Request::GitPush => Response::GitOp {
                summary: crate::git::push(self.workspace()?)?,
            },
            Request::GitWorktreeList => Response::GitWorktrees {
                worktrees: crate::worktree::list(self.workspace()?)?,
            },
            Request::GitWorktreeAdd {
                path,
                branch,
                create_branch,
                base,
            } => Response::GitWorktrees {
                worktrees: crate::worktree::add(
                    self.workspace()?,
                    &path,
                    &branch,
                    create_branch,
                    base.as_deref(),
                )?,
            },
            Request::GitWorktreeRemove { path } => Response::GitWorktrees {
                worktrees: crate::worktree::remove(self.workspace()?, &path)?,
            },
            Request::GitLog { path, limit } => {
                let (entries, has_more) =
                    crate::git::log(self.workspace()?, path.as_deref(), limit)?;
                Response::GitLog { entries, has_more }
            }
            Request::GitGraph { limit, skip } => {
                let limit = usize::from(limit.unwrap_or(200).clamp(1, 500));
                let skip = usize::try_from(skip.unwrap_or(0)).unwrap_or(usize::MAX);
                let (rows, has_more) = crate::git::graph(self.workspace()?.path(), limit, skip)?;
                Response::GitGraph { rows, has_more }
            }
            Request::GitCommitShow { rev } => {
                let (commit, message, files) = crate::git::commit_show(self.workspace()?, &rev)?;
                Response::GitCommitDetails {
                    commit,
                    message,
                    files,
                }
            }
            Request::GitDiffBetween {
                path,
                base,
                target,
                context_path,
            } => {
                let diff = crate::git::diff_between(
                    self.workspace()?,
                    &path,
                    base,
                    target,
                    context_path.as_deref(),
                )?;
                Response::GitDiff {
                    path: diff.path,
                    old_text: diff.old_text,
                    new_text: diff.new_text,
                    old_exists: diff.old_exists,
                    new_exists: diff.new_exists,
                    binary: diff.binary,
                    truncated: diff.truncated,
                }
            }
            Request::GitApplyHunk {
                path,
                patch,
                action,
            } => {
                crate::git::apply_hunk(self.workspace()?, &path, &patch, action)?;
                Response::Ok
            }
            Request::GitConflictStages { path } => {
                let stages = crate::git::conflict_stages(self.workspace()?, &path)?;
                Response::GitConflictContents {
                    path: stages.path,
                    conflicted: stages.conflicted,
                    base: stages.base,
                    current: stages.current,
                    incoming: stages.incoming,
                    binary: stages.binary,
                    truncated: stages.truncated,
                }
            }
            Request::QuickOpen { query, limit } => {
                crate::search::quick_open(self.workspace()?, &query, limit)?
            }
            Request::WorkspaceSearch { query, limit } => {
                crate::search::workspace_search(self.workspace()?, &query, limit)?
            }
            Request::WorkspaceSearchQuery {
                search_id,
                query,
                limit,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
            } => {
                let workspace = self.workspace()?;
                let snapshot = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?
                    .snapshot_workspace(workspace)?;
                crate::search::workspace_search_query(
                    workspace,
                    &state.searches,
                    &snapshot,
                    search_id,
                    crate::search::SearchOptions {
                        query: &query,
                        case_sensitive,
                        whole_word,
                        regex,
                        include: &include,
                        exclude: &exclude,
                        respect_ignore,
                    },
                    limit,
                )?
            }
            Request::WorkspaceSearchCancel { search_id } => {
                state.searches.cancel(&search_id)?;
                Response::Ok
            }
            Request::WorkspaceReplacePreview {
                query,
                replacement,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
                files,
                known_revisions,
            } => {
                let workspace = self.workspace()?;
                let guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let prepared = crate::workspace_edit::prepare_workspace_replace(
                    workspace,
                    &guard,
                    &query,
                    &replacement,
                    case_sensitive,
                    whole_word,
                    regex,
                    &include,
                    &exclude,
                    respect_ignore,
                    files.as_deref(),
                    &known_revisions,
                )?;
                let proposal_id = self.proposals.store(prepared.pending)?;
                Response::WorkspaceReplacePreviewed {
                    proposal_id,
                    files: prepared.previews,
                    total_matches: prepared.total_matches,
                    truncated: prepared.truncated,
                }
            }
            Request::WorkspaceReplaceApply {
                proposal_id,
                known_revisions,
                files,
            } => {
                let mut proposal = self.proposals.take(&proposal_id)?;
                let workspace = self.workspace()?;
                if let Some(files) = files {
                    proposal.filter_paths(workspace, &files)?;
                }
                let mut guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let (applied_files, updates) =
                    proposal.execute(workspace, &mut guard, &known_revisions)?;
                Response::WorkspaceReplaceApplied {
                    proposal_id,
                    applied_files,
                    buffers: updates,
                }
            }
            Request::WorkspaceReplaceCancel { proposal_id } => {
                self.proposals.cancel(&proposal_id);
                Response::Ok
            }
            Request::LspWorkspaceDiagnostics => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                if !crate::trust::is_trusted(workspace.path()) {
                    self.lsp()?.clear();
                    Response::LspWorkspaceDiagnostics {
                        reports: Vec::new(),
                    }
                } else {
                    self.lsp()?.workspace_diagnostics(workspace)?
                }
            }
            Request::LspResolve { uri } => Response::LspResolved {
                path: crate::lsp::resolve_uri(self.workspace()?, &uri)?,
            },
            Request::LspResolveMany { uris } => Response::LspResolvedMany {
                paths: crate::lsp::resolve_uris(self.workspace()?, &uris)?,
            },
            Request::LspWorkspaceSymbols { query, language } => {
                let lsp_config = self.lsp_config(config)?;
                self.lsp()?
                    .workspace_symbols(&lsp_config, &query, language.as_deref())?
            }
            Request::LspRequest {
                path,
                language,
                revision,
                feature,
                position,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.request(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    feature,
                    position,
                )?
            }
            Request::LspPrepareRename {
                path,
                language,
                revision,
                position,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.prepare_rename(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    position,
                )?
            }
            Request::LspRename {
                path,
                language,
                revision,
                position,
                new_name,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.rename(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    position,
                    new_name,
                )?
            }
            Request::LspCodeActions {
                path,
                language,
                revision,
                start,
                end,
                diagnostics,
                only,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.code_actions(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    start,
                    end,
                    diagnostics,
                    only,
                )?
            }
            Request::LspCodeActionResolve { server, action } => {
                let lsp_config = self.lsp_config(config)?;
                self.lsp()?
                    .code_action_resolve(&lsp_config, server, action)?
            }
            Request::LspExecuteCommand {
                server,
                command,
                arguments,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = self.lsp_config(config)?;
                self.lsp()?.execute_command(
                    workspace,
                    &lsp_config,
                    buffers,
                    server,
                    command,
                    arguments,
                    known_revisions,
                )?
            }
            Request::LspWorkspaceEditPreview {
                title,
                edit,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_docs = self.lsp()?.document_versions();
                let guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let prepared = crate::workspace_edit::prepare_workspace_edit(
                    workspace,
                    &guard,
                    &lsp_docs,
                    &edit,
                    &known_revisions,
                )?;
                let proposal_id = self.proposals.store(prepared.pending)?;
                Response::LspWorkspaceEditPreviewed {
                    proposal_id,
                    title: title.unwrap_or_else(|| "Workspace edit".into()),
                    files: prepared.previews,
                }
            }
            Request::LspWorkspaceEditApply {
                proposal_id,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let proposal = self.proposals.take(&proposal_id)?;
                let mut guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let (applied_files, updates) =
                    proposal.execute(workspace, &mut guard, &known_revisions)?;
                Response::LspWorkspaceEditApplied {
                    proposal_id,
                    applied_files,
                    buffers: updates,
                }
            }
            Request::LspWorkspaceEditCancel { proposal_id } => {
                self.proposals.cancel(&proposal_id);
                Response::Ok
            }
            Request::LspServerStatus => {
                let _ = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = self.lsp_config(config)?;
                Response::LspServerStatuses {
                    servers: self.lsp()?.statuses(&lsp_config)?,
                }
            }
            Request::LspServerLogs { server, tail } => {
                let _ = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = self.lsp_config(config)?;
                Response::LspServerLogEntries {
                    entries: self.lsp()?.logs(&lsp_config, &server, tail)?,
                    server,
                }
            }
            Request::LspServerControl { server, action } => {
                let lsp_config = self.lsp_config(config)?;
                Response::LspServerStatuses {
                    servers: self.lsp()?.control(&lsp_config, &server, action)?,
                }
            }
            Request::Large { doc, op } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let journals = crate::large::journal_dir()?;
                let (doc, info) = self.large.handle(workspace, &journals, doc, op)?;
                Response::Large { doc, info }
            }
            Request::BufferOpen { path } => {
                let workspace = self.workspace()?;
                let response = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?
                    .open(workspace, &path)?;
                if crate::trust::is_trusted(workspace.path()) {
                    self.workspace_servers()?.prefetch(&path);
                }
                response
            }
            Request::BufferDrafts => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .drafts(self.workspace()?)?,
            Request::BufferEdit {
                path,
                revision,
                text,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .edit(self.workspace()?, &path, revision, text)?,
            Request::BufferPatch {
                path,
                revision,
                start,
                end,
                text,
                digest,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .patch(
                    self.workspace()?,
                    &path,
                    revision,
                    (start, end),
                    &text,
                    digest,
                )?,
            Request::BufferSave { path, revision } => {
                let saved = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?
                    .save(self.workspace()?, &path, revision)?;
                crate::bus::publish(
                    self.workspace()?.path(),
                    "file.saved",
                    serde_json::json!({ "path": path }),
                );
                if let Response::Buffer {
                    path,
                    text,
                    revision,
                    ..
                } = &saved
                {
                    self.workspace_servers()?
                        .saved(path, text.clone(), *revision);
                }
                saved
            }
            Request::BufferReloadAs {
                path,
                revision,
                encoding,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .reload_as(self.workspace()?, &path, revision, &encoding)?,
            Request::BufferSetFormat {
                path,
                revision,
                encoding,
                bom,
                eol,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .set_format(self.workspace()?, &path, revision, encoding, bom, eol)?,
            Request::BufferRefresh {
                path,
                action,
                revision,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .refresh(self.workspace()?, &path, action, revision)?,
            Request::TerminalSpawn { rows, cols } => {
                ensure!(self.shells.len() < 16, "terminal limit reached");
                let id = self.next_id;
                let next_id = id.checked_add(1).context("terminal IDs exhausted")?;
                let spawn_config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .config()
                    .clone();
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let (shell, program) = Shell::spawn(workspace, &spawn_config, rows, cols, &extra)?;
                self.shells.insert(id, shell);
                self.next_id = next_id;
                Response::TerminalSpawned { id, shell: program }
            }
            Request::TerminalWrite { id, data } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                self.shell(id)?.write(&data)?;
                Response::Ok
            }
            Request::TerminalRead { id } => self.shell(id)?.read()?,
            Request::TerminalExchange { id, data, size } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                let shell = self.shell(id)?;
                if let Some(size) = size {
                    shell.resize(size.rows, size.cols)?;
                }
                if !data.is_empty() {
                    shell.write(&data)?;
                }
                let Response::TerminalOutput { data, dropped, eof } = shell.read()? else {
                    unreachable!("shell read always returns terminal output")
                };
                Response::TerminalUpdate {
                    data,
                    dropped,
                    eof,
                    cwd: shell
                        .cwd()?
                        .to_str()
                        .context("terminal cwd must be UTF-8")?
                        .to_owned(),
                }
            }
            Request::TerminalCwd { id } => Response::TerminalCwd {
                path: self
                    .shell(id)?
                    .cwd()?
                    .to_str()
                    .context("terminal cwd must be UTF-8")?
                    .to_owned(),
            },
            Request::TerminalResolve { id, path } => {
                let cwd = self.shell(id)?.cwd()?.to_owned();
                Response::TerminalResolved {
                    path: self.workspace()?.resolve_terminal_path(&cwd, &path)?,
                }
            }
            Request::TerminalResize { id, rows, cols } => {
                self.shell(id)?.resize(rows, cols)?;
                Response::Ok
            }
            Request::TerminalClose { id } => {
                self.shells
                    .remove(&id)
                    .ok_or_else(|| anyhow!("unknown terminal {id}"))?;
                Response::Ok
            }
            Request::PtyList => Response::PtyList {
                sessions: state.ptys()?.list(self.workspace()?)?,
            },
            Request::PtySpawn { agent, size } => {
                let config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .config()
                    .clone();
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let session = state
                    .ptys()?
                    .spawn(workspace, &config, agent, size, &extra)?;
                crate::events::pulse();
                Response::PtySpawned { session }
            }
            Request::PtyExchange {
                id,
                offset,
                data,
                size,
            } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                let shell = state.ptys()?.get(self.workspace()?, &id)?;
                let mut shell = shell
                    .lock()
                    .map_err(|_| anyhow!("workspace PTY unavailable"))?;
                if let Some(size) = size {
                    shell.resize(size.rows, size.cols)?;
                }
                if !data.is_empty() {
                    shell.write(&data)?;
                }
                shell.read_from(offset)?
            }
            Request::PtyResolve { id, path } => {
                let workspace = self.workspace()?;
                let shell = state.ptys()?.get(workspace, &id)?;
                let mut shell = shell
                    .lock()
                    .map_err(|_| anyhow!("workspace PTY unavailable"))?;
                Response::TerminalResolved {
                    path: workspace.resolve_terminal_path(shell.cwd()?, &path)?,
                }
            }
            Request::PtyClose { id } => {
                let shell = state.ptys()?.remove(self.workspace()?, &id)?;
                drop(shell);
                crate::events::pulse();
                Response::Ok
            }
            Request::AgentList => Response::AgentList {
                sessions: state.agents.list(self.workspace()?)?,
            },
            Request::AgentListAll => {
                // Like every agent request, this needs an open workspace, but
                // it lists the sessions of every workspace on this daemon.
                self.workspace()?;
                Response::AgentListAll {
                    workspaces: state.agents.list_all(),
                }
            }
            Request::AgentCommands { commands } => {
                let workspace = self.workspace()?;
                ensure!(commands.len() <= 256, "too many agent commands");
                let environment = terminal_environment(workspace)?;
                let path = environment
                    .iter()
                    .rev()
                    .find(|(name, _)| name == "PATH")
                    .map(|(_, value)| std::ffi::OsString::from(value))
                    .or_else(|| std::env::var_os("PATH"));
                Response::AgentCommands {
                    found: commands
                        .into_iter()
                        .filter(|command| {
                            agent_command_visible(command, path.as_deref(), workspace.path())
                        })
                        .collect(),
                }
            }
            Request::AgentStart {
                agent,
                model,
                cwd,
                prompt,
                backend,
            } => {
                let agents = {
                    let config = config
                        .lock()
                        .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                    config.config().clone()
                };
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let session = state.agents.start(
                    workspace,
                    &agents,
                    crate::agent::StartRequest {
                        agent,
                        model,
                        cwd,
                        prompt,
                        backend,
                    },
                    &extra,
                )?;
                Response::AgentStarted { session }
            }
            Request::AgentAttach { id, after } => {
                let (session, events) = state.agents.attach(self.workspace()?, &id, after)?;
                Response::AgentAttached { session, events }
            }
            Request::AgentPrompt { id, text } => {
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let session = state.agents.prompt(workspace, &id, text, &extra)?;
                Response::AgentUpdated { session }
            }
            Request::AgentPermission {
                id,
                request_id,
                option_id,
            } => {
                let session =
                    state
                        .agents
                        .permission(self.workspace()?, &id, &request_id, option_id)?;
                Response::AgentUpdated { session }
            }
            Request::AgentCancel { id } => {
                let session = state.agents.cancel(self.workspace()?, &id)?;
                Response::AgentUpdated { session }
            }
            Request::AgentClose { id } => {
                state.agents.close(self.workspace()?, &id)?;
                Response::Ok
            }
            Request::AgentFork { id, before_seq } => {
                let session = state.agents.fork(self.workspace()?, &id, before_seq)?;
                Response::AgentStarted { session }
            }
            Request::AgentSideQuestion { id, text } => {
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let session = state.agents.side_question(workspace, &id, text, &extra)?;
                Response::AgentStarted { session }
            }
            Request::ClientCommandPost { root, command } => {
                let id = state.commands()?.post(root, command)?;
                crate::events::pulse();
                Response::ClientCommandQueued { id }
            }
            Request::ClientCommandPoll { after } => {
                let root = self
                    .workspace()?
                    .path()
                    .to_str()
                    .context("workspace path must be UTF-8")?;
                Response::ClientCommands {
                    commands: state.commands()?.poll(after, self.connection_id, root),
                }
            }
            Request::ClientCommandDone { id, result } => {
                state.commands()?.done(id, result)?;
                Response::Ok
            }
            Request::ClientCommandStatus { id } => {
                let status = state.commands()?.status(id)?;
                Response::ClientCommandState {
                    done: status.done,
                    claimed: status.claimed,
                    result: status.result,
                }
            }
            Request::SetPackageEnabled { id, enabled } => {
                let workspace = self.workspace()?;
                crate::packages::set_enabled(workspace.path(), &id, enabled)?;
                crate::runtime::sync_packages(workspace.path());
                Response::Packages {
                    packages: crate::packages::infos(workspace.path()),
                }
            }
            Request::InstallPackage {
                url,
                git_ref,
                update,
            } => {
                let workspace = self.workspace()?;
                let id = crate::packages::install(workspace.path(), &url, git_ref.as_deref(), update)?;
                // An update replaces the program: its running blocks stop.
                crate::runtime::stop_package(&id);
                crate::runtime::sync_packages(workspace.path());
                Response::Packages {
                    packages: crate::packages::infos(workspace.path()),
                }
            }
            Request::UninstallPackage { id } => {
                let workspace = self.workspace()?;
                crate::runtime::stop_package(&id);
                crate::packages::uninstall(&id)?;
                Response::Packages {
                    packages: crate::packages::infos(workspace.path()),
                }
            }
            Request::PackageSettings { id } => {
                let (values, secrets_set) = crate::packages::settings(self.workspace()?.path(), &id)?;
                Response::PackageSettings {
                    id,
                    values,
                    secrets_set,
                }
            }
            Request::SetPackageSettings { id, values } => {
                let (values, secrets_set) =
                    crate::packages::set_settings(self.workspace()?.path(), &id, values)?;
                Response::PackageSettings {
                    id,
                    values,
                    secrets_set,
                }
            }
            Request::StreamSubscribe
            | Request::StreamPtyAttach { .. }
            | Request::StreamPtyDetach { .. }
            | Request::StreamPtyInput { .. }
            | Request::StreamWatchCommands { .. } => {
                bail!("stream requests need a connection subscribed with stream_subscribe")
            }
        })
    }
}
