use crate::{
    shell::{AgentConfig, Config, Shell},
    workspace::Workspace,
};
use anyhow::{Context, Result, anyhow, ensure};
use outpost_protocol::{PtySession, PtyStatus, TerminalSize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

struct Session {
    root: PathBuf,
    info: PtySession,
    shell: Arc<Mutex<Shell>>,
}

pub struct Sessions {
    epoch: u128,
    next: u64,
    /// Counts spawns and removals, so a stream can tell the list changed.
    generation: u64,
    sessions: BTreeMap<u64, Session>,
}

impl Sessions {
    pub fn new() -> Self {
        Self {
            epoch: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            next: 0,
            generation: 0,
            sessions: BTreeMap::new(),
        }
    }

    pub fn list(&mut self, workspace: &Workspace) -> Result<Vec<PtySession>> {
        let mut sessions = Vec::new();
        for session in self.sessions.values_mut() {
            if session.root != workspace.path() {
                continue;
            }
            let mut shell = session
                .shell
                .lock()
                .map_err(|_| anyhow!("workspace PTY unavailable"))?;
            let (status, exit_code) = shell.process_status()?;
            let activity = shell.activity();
            drop(shell);
            session.info.status = status;
            session.info.exit_code = exit_code;
            session.info.activity = activity.as_ref().map(|(state, _)| state.clone());
            session.info.activity_message = activity.and_then(|(_, message)| message);
            sessions.push(session.info.clone());
        }
        Ok(sessions)
    }

    /// The running shells of this workspace: their PTY id and process id.
    pub fn pids(&mut self, workspace: &Workspace) -> Result<Vec<(String, u32)>> {
        let mut out = Vec::new();
        for session in self.sessions.values_mut() {
            if session.root != workspace.path() {
                continue;
            }
            let mut shell = session
                .shell
                .lock()
                .map_err(|_| anyhow!("workspace PTY unavailable"))?;
            if let Some(pid) = shell.pid() {
                out.push((session.info.id.clone(), pid));
            }
        }
        Ok(out)
    }

    pub fn spawn(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        agent: Option<String>,
        size: TerminalSize,
        extra_env: &[(String, String)],
    ) -> Result<PtySession> {
        self.spawn_launch(workspace, config, agent, None, size, extra_env)
    }

    /// A terminal that runs `argv` (a package's terminal block) instead of
    /// the shell.
    pub fn spawn_program(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        name: &str,
        argv: &[String],
        size: TerminalSize,
        extra_env: &[(String, String)],
    ) -> Result<PtySession> {
        ensure!(!argv.is_empty(), "a terminal program needs a command");
        let program = AgentConfig {
            name: name.to_owned(),
            command: argv[0].clone(),
            args: argv[1..].to_vec(),
            backend: None,
            models: Vec::new(),
        };
        self.spawn_launch(workspace, config, None, Some(program), size, extra_env)
    }

    fn spawn_launch(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        agent: Option<String>,
        program: Option<AgentConfig>,
        size: TerminalSize,
        extra_env: &[(String, String)],
    ) -> Result<PtySession> {
        ensure!(
            self.sessions.len() < 64,
            "daemon PTY limit reached; close an existing session"
        );
        ensure!(
            self.sessions
                .values()
                .filter(|session| session.root == workspace.path())
                .count()
                < 16,
            "workspace PTY limit reached; close an existing session"
        );
        let serial = self.next;
        self.next = serial.checked_add(1).context("PTY IDs exhausted")?;
        let id = format!("{:x}-{serial}", self.epoch);
        // Programs in the terminal (an agent's session hook, `outpost`) find
        // the block they run in and its workspace.
        let mut env = extra_env.to_vec();
        env.extend(outpost_environment(
            &format!("terminal:{id}"),
            workspace.path(),
        ));
        let extra_env = env.as_slice();
        let (shell, command) = if let Some(program) = program.as_ref() {
            // A package's terminal block goes by its kind's title.
            let (shell, _) = Shell::spawn_agent(workspace, program, size.rows, size.cols, extra_env)?;
            (shell, program.name.clone())
        } else if let Some(name) = agent.as_ref() {
            let agent = config
                .agents
                .iter()
                .find(|entry| &entry.name == name)
                .with_context(|| format!("unknown configured agent {name}"))?;
            Shell::spawn_agent(workspace, agent, size.rows, size.cols, extra_env)?
        } else {
            Shell::spawn(workspace, config, size.rows, size.cols, extra_env)?
        };
        let info = PtySession {
            id,
            command,
            agent,
            status: PtyStatus::Running,
            exit_code: None,
            activity: None,
            activity_message: None,
        };
        self.generation += 1;
        self.sessions.insert(
            serial,
            Session {
                root: workspace.path().to_owned(),
                info: info.clone(),
                shell: Arc::new(Mutex::new(shell)),
            },
        );
        Ok(info)
    }

    fn serial(&self, workspace: &Workspace, id: &str) -> Result<u64> {
        let serial = id
            .rsplit_once('-')
            .and_then(|(_, number)| number.parse::<u64>().ok());
        if let Some(serial) = serial
            && let Some(session) = self.sessions.get(&serial)
            && session.info.id == id
            && session.root == workspace.path()
        {
            return Ok(serial);
        }
        Err(anyhow!("unknown workspace PTY {id}"))
    }

    pub fn get(&self, workspace: &Workspace, id: &str) -> Result<Arc<Mutex<Shell>>> {
        Ok(Arc::clone(
            &self.sessions[&self.serial(workspace, id)?].shell,
        ))
    }

    /// A cheap fingerprint of the workspace's PTYs: the spawn and removal
    /// count, and which PTYs have reached the end of their output.
    pub fn roster(&self, root: &Path) -> (u64, Vec<bool>) {
        let ended = self
            .sessions
            .values()
            .filter(|session| session.root == root)
            .map(|session| session.shell.lock().is_ok_and(|shell| shell.output_eof()))
            .collect();
        (self.generation, ended)
    }

    pub fn remove(&mut self, workspace: &Workspace, id: &str) -> Result<Arc<Mutex<Shell>>> {
        let serial = self.serial(workspace, id)?;
        self.generation += 1;
        Ok(self
            .sessions
            .remove(&serial)
            .expect("checked session")
            .shell)
    }
}

/// `OUTPOST=1`, `OUTPOST_BLOCK` and `OUTPOST_ROOT` for a program the daemon
/// starts in a workspace: a terminal's shell or an agent session.
pub fn outpost_environment(block: &str, root: &std::path::Path) -> Vec<(String, String)> {
    vec![
        ("OUTPOST".into(), "1".into()),
        ("OUTPOST_BLOCK".into(), block.into()),
        ("OUTPOST_ROOT".into(), root.to_string_lossy().into_owned()),
    ]
}
