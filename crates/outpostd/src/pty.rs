use crate::{
    shell::{Config, Shell},
    workspace::Workspace,
};
use anyhow::{Context, Result, anyhow, ensure};
use outpost_protocol::{PtySession, TerminalSize};
use std::collections::BTreeMap;
use std::path::PathBuf;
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
            sessions: BTreeMap::new(),
        }
    }

    pub fn list(&self, workspace: &Workspace) -> Vec<PtySession> {
        self.sessions
            .values()
            .filter(|session| session.root == workspace.path())
            .map(|session| session.info.clone())
            .collect()
    }

    pub fn spawn(
        &mut self,
        workspace: &Workspace,
        config: &Config,
        agent: Option<String>,
        size: TerminalSize,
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
        let (shell, command) = if let Some(name) = agent.as_ref() {
            let agent = config
                .agents
                .iter()
                .find(|entry| &entry.name == name)
                .with_context(|| format!("unknown configured agent {name}"))?;
            Shell::spawn_agent(workspace, agent, size.rows, size.cols)?
        } else {
            Shell::spawn(workspace, config, size.rows, size.cols)?
        };
        let info = PtySession {
            id: format!("{:x}-{serial}", self.epoch),
            command,
            agent,
        };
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

    pub fn remove(&mut self, workspace: &Workspace, id: &str) -> Result<Arc<Mutex<Shell>>> {
        let serial = self.serial(workspace, id)?;
        Ok(self
            .sessions
            .remove(&serial)
            .expect("checked session")
            .shell)
    }
}
