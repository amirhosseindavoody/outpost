//! The requests about agent sessions.

use super::{Buffers, ConfigState, ServerState, Session};
use crate::agent::{Handled, StartRequest};
use anyhow::{Result, anyhow, bail, ensure};
use outpost_protocol::{AgentReply, Request, Response, TerminalSize};
use std::sync::{Arc, Mutex};

fn agent_command_visible(
    command: &str,
    path_env: Option<&std::ffi::OsStr>,
    cwd: &std::path::Path,
) -> bool {
    if command.is_empty() || command.contains('\0') {
        return false;
    }
    let executable = |path: &std::path::Path| crate::host::program(&cwd.join(path)).is_some();
    if command.contains(std::path::is_separator) {
        return executable(std::path::Path::new(command));
    }
    path_env
        .is_some_and(|path| std::env::split_paths(path).any(|dir| executable(&dir.join(command))))
}

impl Session {
    pub(super) fn agent(
        &mut self,
        request: Request,
        config: &Arc<Mutex<ConfigState>>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<Response> {
        let workspace = self.workspace()?;
        let agents = &state.agents;
        let config = || -> Result<_> {
            let config = config
                .lock()
                .map_err(|_| anyhow!("daemon configuration unavailable"))?;
            Ok(config.config().clone())
        };
        Ok(match request {
            Request::AgentList => Response::AgentList {
                sessions: agents.list(workspace)?,
            },
            // Like every agent request, this needs an open workspace, but
            // it lists the sessions of every workspace on this daemon.
            Request::AgentListAll => Response::AgentListAll {
                workspaces: agents.list_all(),
            },
            Request::AgentCommands { commands } => {
                ensure!(commands.len() <= 256, "too many agent commands");
                let environment = crate::trust::workspace_env(workspace)?;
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
                let start = StartRequest {
                    agent,
                    model,
                    cwd,
                    prompt,
                    backend,
                };
                let extra = crate::trust::workspace_env(workspace)?;
                Response::AgentStarted {
                    session: agents.start(workspace, &config()?, start, &extra)?,
                }
            }
            Request::AgentAttach { id, after } => {
                let (session, events) = agents.attach(workspace, &id, after)?;
                Response::AgentAttached { session, events }
            }
            Request::AgentPrompt { id, text } => {
                let extra = crate::trust::workspace_env(workspace)?;
                Response::AgentUpdated {
                    session: agents.prompt(workspace, &id, text, &extra)?,
                }
            }
            Request::AgentPermission {
                id,
                request_id,
                option_id,
            } => Response::AgentUpdated {
                session: agents.permission(workspace, &id, &request_id, option_id)?,
            },
            Request::AgentCancel { id } => Response::AgentUpdated {
                session: agents.cancel(workspace, &id)?,
            },
            Request::AgentClose { id } => {
                agents.close(workspace, &id)?;
                Response::Ok
            }
            Request::AgentFork { id, before_seq } => Response::AgentStarted {
                session: agents.fork(workspace, &id, before_seq)?,
            },
            Request::AgentSideQuestion { id, text } => {
                let extra = crate::trust::workspace_env(workspace)?;
                Response::AgentStarted {
                    session: agents.side_question(workspace, &id, text, &extra)?,
                }
            }
            Request::Agent { request } => {
                let config = config()?;
                let extra = crate::trust::workspace_env(workspace)?;
                let free = |path: &str| {
                    buffers
                        .lock()
                        .map_err(|_| anyhow!("workspace buffers unavailable"))?
                        .ensure_no_drafts_under(workspace, path)
                };
                let reply = match agents.request(workspace, &config, &extra, request, free)? {
                    Handled::Reply(reply) => reply,
                    Handled::Terminal {
                        name,
                        command,
                        sign_in,
                    } => {
                        let size = TerminalSize { rows: 24, cols: 80 };
                        let mut ptys = state.ptys()?;
                        let terminal =
                            ptys.spawn_program(workspace, &config, &name, &command, size, &extra)?;
                        let shell = ptys.get(workspace, &terminal.id)?;
                        drop(ptys);
                        crate::events::pulse();
                        if let Some(id) = sign_in {
                            agents.watch_sign_in(workspace, &id, &terminal.id, &shell)?;
                        }
                        AgentReply::Terminal { id: terminal.id }
                    }
                };
                Response::Agent { reply }
            }
            _ => bail!("not a request about agents"),
        })
    }
}
