//! What a client asks for with an [`AgentRequest`].

use super::*;
use outpost_protocol::{AgentOptionRole, AgentReply, AgentRequest, AgentSignIn};

/// What the daemon's server does for a request, as it has the terminals.
pub(crate) enum Handled {
    Reply(AgentReply),
    /// Run a program in a terminal and answer with that terminal.
    Terminal {
        name: String,
        command: Vec<String>,
        /// The session that goes on once the program ended.
        sign_in: Option<String>,
    },
}

impl Agents {
    /// `free` refuses a file with unsaved edits.
    pub(crate) fn request(
        &self,
        workspace: &Workspace,
        config: &Config,
        env: &[(String, String)],
        request: AgentRequest,
        free: impl Fn(&str) -> Result<()>,
    ) -> Result<Handled> {
        let session = |info| {
            Ok(Handled::Reply(AgentReply::Session {
                session: Box::new(info),
            }))
        };
        let done = Ok(Handled::Reply(AgentReply::Done));
        match request {
            AgentRequest::Catalog => Ok(Handled::Reply(AgentReply::Catalog {
                agents: catalog::entries(config, env, workspace.path()),
            })),
            AgentRequest::Install { agent } => {
                catalog::install(config, &agent)?;
                done
            }
            AgentRequest::Remove { agent } => {
                catalog::remove(config, &agent)?;
                done
            }
            AgentRequest::InstallInTerminal { agent } => Ok(Handled::Terminal {
                command: catalog::terminal_install(config, &agent)?,
                name: format!("Install {agent}"),
                sign_in: None,
            }),
            AgentRequest::Prepare { agent, cwd } => {
                session(self.prepare(workspace, config, env, &agent, cwd.as_deref())?)
            }
            AgentRequest::Start {
                agent,
                prepared,
                model,
                cwd,
                message,
            } => {
                let message = message::checked(workspace, &self.pictures(), message)?;
                if let Some(ready) =
                    prepared.and_then(|id| self.adopt(workspace, &id, &agent, cwd.as_deref()))
                {
                    return session(self.begin(&ready, env, message)?);
                }
                let new =
                    self.new_session(workspace, config, &agent, None, model, cwd.as_deref())?;
                session(self.begin(&new, env, message)?)
            }
            AgentRequest::Send { id, message, now } => {
                let message = message::checked(workspace, &self.pictures(), message)?;
                let to = self.get(workspace, &id)?;
                resolve_cwd(workspace, to.launch.cwd.to_str())?;
                to.set_env(env);
                let _action = lock(&to.actions);
                if now {
                    stop_turn(&to);
                }
                if to.busy.load(Ordering::SeqCst) {
                    {
                        let mut state = lock(&to.state);
                        ensure!(
                            state.info.live.queue.len() < MAX_QUEUE,
                            "too many messages are waiting"
                        );
                        state.info.live.queue.push(message);
                    }
                    to.changed();
                } else {
                    to.deliver(message, false)?;
                }
                session(to.info())
            }
            AgentRequest::Unqueue { id, index } => {
                let of = self.get(workspace, &id)?;
                let message = {
                    let mut state = lock(&of.state);
                    let queue = &mut state.info.live.queue;
                    ensure!((index as usize) < queue.len(), "that message was sent");
                    queue.remove(index as usize)
                };
                of.changed();
                Ok(Handled::Reply(AgentReply::Message { message }))
            }
            AgentRequest::Retry { id } => {
                let of = self.get(workspace, &id)?;
                of.set_env(env);
                let _action = lock(&of.actions);
                ensure!(
                    !of.busy.load(Ordering::SeqCst),
                    "agent is still working on the current prompt"
                );
                let message = of.last_message().context("there is no message to send again")?;
                of.deliver(message, true)?;
                session(of.info())
            }
            AgentRequest::Choose { id, option, value } => {
                let of = self.get(workspace, &id)?;
                let _action = lock(&of.actions);
                choose(&of, &option, &value)?;
                session(of.info())
            }
            AgentRequest::SignIn { id, method } => self.sign_in(workspace, env, &id, &method),
            AgentRequest::SignOut { id } => {
                let of = self.get(workspace, &id)?;
                let _action = lock(&of.actions);
                acp::sign_out(&of)?;
                done
            }
            AgentRequest::Answer {
                id,
                request_id,
                action,
                content,
            } => {
                let of = self.get(workspace, &id)?;
                let _action = lock(&of.actions);
                answer(&of, &request_id, action, &content)?;
                session(of.info())
            }
            AgentRequest::HandOver { id, agent } => {
                let source = self.get(workspace, &id)?;
                ensure!(
                    source.side_of.is_none(),
                    "a side question cannot be handed over"
                );
                let cwd = source.launch.cwd.to_str();
                let (history, title) = source.history(
                    source
                        .busy
                        .load(Ordering::SeqCst)
                        .then(|| source.last_user_seq())
                        .flatten(),
                );
                let new = self.new_session(workspace, config, &agent, None, None, cwd)?;
                new.copy_history(history, title, Some(source.id.clone()));
                new.set_status(AgentStatus::Done);
                self.bump();
                session(new.info())
            }
            AgentRequest::Rename { id, title } => {
                let title = title.trim();
                ensure!(!title.is_empty(), "a session needs a name");
                let of = self.get(workspace, &id)?;
                {
                    let mut state = lock(&of.state);
                    state.info.title = clip(title, 80);
                    state.renamed = true;
                }
                of.changed();
                session(of.info())
            }
            AgentRequest::Review { id } => {
                let of = self.get(workspace, &id)?;
                let files = lock(&of.state).review.files(workspace.path());
                Ok(Handled::Reply(AgentReply::Review { files }))
            }
            AgentRequest::Settle {
                id,
                keep,
                path,
                hunk,
            } => {
                let of = self.get(workspace, &id)?;
                let files = {
                    let mut state = lock(&of.state);
                    let settled = state.review.settle(
                        workspace,
                        keep,
                        path.as_deref(),
                        hunk.as_deref(),
                        &free,
                    );
                    state.review.save(&of.dir);
                    settled?;
                    state.review.files(workspace.path())
                };
                Ok(Handled::Reply(AgentReply::Review { files }))
            }
            AgentRequest::Restore { id, seq, check } => {
                let of = self.get(workspace, &id)?;
                let _action = lock(&of.actions);
                ensure!(
                    check || !of.busy.load(Ordering::SeqCst),
                    "stop the running turn first"
                );
                let mut state = lock(&of.state);
                let (files, skipped) = state.review.restore(workspace, seq, check, &free)?;
                state.review.save(&of.dir);
                Ok(Handled::Reply(AgentReply::Restored { files, skipped }))
            }
        }
    }

    /// Connects the agent so that its choices are there before its first
    /// message. Asking again returns the same session, as it is by then.
    fn prepare(
        &self,
        workspace: &Workspace,
        config: &Config,
        env: &[(String, String)],
        agent: &str,
        cwd: Option<&str>,
    ) -> Result<AgentSessionInfo> {
        ensure!(
            crate::trust::is_trusted(workspace.path()),
            "trust the workspace to connect an agent ahead of its first message"
        );
        let folder = crate::host::text(&resolve_cwd(workspace, cwd)?)?;
        let mut drafts: Vec<_> = lock(&self.inner)
            .sessions
            .values()
            .filter(|session| session.root == workspace.path() && session.is_draft())
            .cloned()
            .collect();
        for draft in &drafts {
            let info = draft.info();
            if info.agent == agent && info.cwd == folder {
                draft.used_ms.store(now_ms(), Ordering::Relaxed);
                return Ok(info);
            }
        }
        drafts.sort_by_key(|draft| draft.used_ms.load(Ordering::Relaxed));
        for old in drafts.iter().rev().skip(MAX_DRAFTS - 1) {
            self.drop_session(&old.id);
        }
        let session = self.new_session(workspace, config, agent, None, None, cwd)?;
        lock(&session.state).info.live.draft = true;
        session.persist_meta();
        session.set_env(env);
        if session.launch.backend != AgentBackend::Acp {
            // It starts with each message and has nothing to tell before.
            session.set_status(AgentStatus::Idle);
            return Ok(session.info());
        }
        let connected = {
            let _action = lock(&session.actions);
            acp::connect(&session, None, false)
        };
        if let Err(error) = connected {
            self.drop_session(&session.id);
            return Err(error);
        }
        Ok(session.info())
    }

    /// Makes a prepared session a listed one. None when it is gone, or is for
    /// something else.
    fn adopt(
        &self,
        workspace: &Workspace,
        id: &str,
        agent: &str,
        cwd: Option<&str>,
    ) -> Option<Arc<Session>> {
        let session = self.get(workspace, id).ok()?;
        let folder = crate::host::text(&resolve_cwd(workspace, cwd).ok()?).ok()?;
        let inner = lock(&self.inner);
        if inner.of(workspace.path()).iter().filter(|session| session.side_of.is_none()).count()
            >= MAX_PER_WORKSPACE
        {
            return None;
        }
        let mut state = lock(&session.state);
        let info = &mut state.info;
        if !info.live.draft || info.agent != agent || info.cwd != folder {
            return None;
        }
        info.live.draft = false;
        info.created_ms = now_ms();
        drop(state);
        Some(session)
    }

    fn sign_in(
        &self,
        workspace: &Workspace,
        env: &[(String, String)],
        id: &str,
        method: &str,
    ) -> Result<Handled> {
        let session = self.get(workspace, id)?;
        session.set_env(env);
        let _action = lock(&session.actions);
        let (method, agent) = {
            let state = lock(&session.state);
            let sign_in = state.info.live.sign_in.as_ref();
            let sign_in = sign_in.context("the agent does not ask for a sign-in")?;
            let method = sign_in
                .methods
                .iter()
                .find(|known| known.id == method)
                .context("the agent has no such way to sign in")?;
            (method.clone(), state.info.agent.clone())
        };
        if !method.command.is_empty() {
            return Ok(Handled::Terminal {
                name: format!("Sign in to {agent}"),
                command: method.command,
                sign_in: Some(id.to_owned()),
            });
        }
        acp::sign_in(&session, method.id, unanswered(&session))?;
        Ok(Handled::Reply(AgentReply::Session {
            session: Box::new(session.info()),
        }))
    }

    /// Waits for the terminal of a sign-in, then lets the session go on.
    pub(crate) fn watch_sign_in(
        &self,
        workspace: &Workspace,
        id: &str,
        terminal: &str,
        shell: &Arc<Mutex<crate::shell::Shell>>,
    ) -> Result<()> {
        let session = self.get(workspace, id)?;
        session.set_sign_in(|sign_in| {
            sign_in.terminal = Some(terminal.to_owned());
            sign_in.error = None;
        });
        let (shell, session) = (Arc::downgrade(shell), Arc::downgrade(&session));
        std::thread::Builder::new()
            .name("outpost-agent-sign-in".into())
            .spawn(move || {
                let code = loop {
                    std::thread::sleep(Duration::from_millis(300));
                    // Its terminal was closed.
                    let Some(shell) = shell.upgrade() else {
                        break None;
                    };
                    let status = lock(&shell).process_status();
                    match status {
                        Ok((outpost_protocol::PtyStatus::Running, _)) => {}
                        Ok((_, code)) => break code,
                        Err(_) => break None,
                    }
                };
                if let Some(session) = session.upgrade() {
                    signed_in(&session, code == Some(0));
                }
            })
            .context("wait for the sign-in")?;
        Ok(())
    }
}

/// The message that the agent did not take before its user signed in.
fn unanswered(session: &Session) -> Option<session::Turn> {
    let message = session.last_message()?;
    let before = session.last_user_seq();
    Some(session::Turn {
        replay: Some(session.prompt_with_replay(&message.text, before)),
        message,
    })
}

fn signed_in(session: &Arc<Session>, well: bool) {
    let _action = lock(&session.actions);
    if session.busy.load(Ordering::SeqCst) || lock(&session.state).info.live.sign_in.is_none() {
        return;
    }
    session.set_sign_in(|sign_in| {
        sign_in.terminal = None;
        sign_in.error = (!well).then(|| "The sign-in did not finish.".to_owned());
    });
    if !well || !session.dir.is_dir() {
        return;
    }
    let result = match session.launch.backend {
        AgentBackend::Acp => acp::connect(session, unanswered(session), true),
        _ => {
            session.signed_in();
            match session.last_message() {
                Some(message) => session.deliver(message, true),
                None => Ok(()),
            }
        }
    };
    if let Err(error) = result {
        session.fail(format!("{error:#}"));
    }
}

fn choose(session: &Arc<Session>, id: &str, value: &str) -> Result<()> {
    let (was, role, agent) = {
        let mut state = lock(&session.state);
        let option = state.info.live.options.iter().find(|option| option.id == id);
        let option = option.context("the agent has no such option now")?;
        ensure!(
            option.choices.iter().any(|choice| choice.value == value),
            "{} can't be {value}",
            option.name
        );
        let (was, role) = (option.value.clone(), option.role);
        state.chosen.insert(id.to_owned(), value.to_owned());
        (was, role, state.info.agent.clone())
    };
    session.used_ms.store(now_ms(), Ordering::Relaxed);
    session.set_option(id, value);
    if matches!(role, AgentOptionRole::Model | AgentOptionRole::Effort)
        && session.launch.backend == AgentBackend::Acp
        && let Some(dir) = session.dir.parent()
    {
        catalog::remember(dir, &agent, role, value);
    }
    if session.launch.backend == AgentBackend::Acp && was != value {
        acp::choose(session, id, value, was)?;
    }
    Ok(())
}

fn answer(session: &Session, request: &str, action: AgentAnswer, given: &Value) -> Result<()> {
    let checked = {
        let state = lock(&session.state);
        let pending = state
            .pending
            .iter()
            .find(|pending| pending.request_id == request)
            .with_context(|| format!("no pending permission request {request}"))?;
        let question = pending.question.as_ref();
        let question = question.context("that request is no question")?;
        match action {
            AgentAnswer::Accept if question.url.is_none() => {
                let (content, answers) = questions::content(&question.fields, given)?;
                (Some(content), answers)
            }
            _ => (None, Vec::new()),
        }
    };
    let (content, answers) = checked;
    let pending = session.take_permission(request, None)?;
    let answer = Answer::Question(action, answers);
    session.answer_permission(&pending, Some(&answer), content)?;
    session.resolve(&pending, Some(answer));
    Ok(())
}

impl Session {
    fn set_sign_in(&self, change: impl FnOnce(&mut AgentSignIn)) {
        if let Some(sign_in) = &mut lock(&self.state).info.live.sign_in {
            change(sign_in);
        }
        self.changed();
    }
}
