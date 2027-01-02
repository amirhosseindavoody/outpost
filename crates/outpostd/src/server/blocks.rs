//! The requests about block instances (see ../blocks.rs).

use super::*;

impl Session {
    /// The open workspace's block instances (see blocks.rs).
    pub(super) fn block_list(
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
    pub(super) fn window_call(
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

    pub(super) fn block_new(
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

    pub(super) fn block_create(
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
                    let mut extra = crate::trust::workspace_env(workspace)?;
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

    pub(super) fn block_call(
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
                        let absolute = if std::path::Path::new(&path).is_absolute() {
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

    /// Runs `work` with only the files of the workspace in reach.
    pub(super) fn inside<T>(&mut self, work: impl FnOnce(&mut Self) -> T) -> T {
        let outside = self.workspace.as_mut().is_some_and(|workspace| workspace.allow_outside(false));
        let done = work(self);
        if let Some(workspace) = self.workspace.as_mut() {
            workspace.allow_outside(outside);
        }
        done
    }
}
