use super::{Document, SavedDocument, Servers, WorkspaceInstalls, file_uri, language_for_path};
use crate::shell::ConfigState;
use anyhow::{Result, anyhow, ensure};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

const RESTART_DELAY: Duration = Duration::from_millis(250);
const RESTART_WINDOW: Duration = Duration::from_secs(60);
const RESTART_LIMIT: usize = 3;
const HEALTH_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Default)]
pub(super) struct Restarts {
    attempts: VecDeque<Instant>,
    next: Option<Instant>,
    pub(super) documents: HashMap<String, Document>,
}

impl Restarts {
    pub(super) fn schedule(&mut self, now: Instant) -> Option<Duration> {
        while self
            .attempts
            .front()
            .is_some_and(|attempt| now.duration_since(*attempt) >= RESTART_WINDOW)
        {
            self.attempts.pop_front();
        }
        let delay = (self.attempts.len() < RESTART_LIMIT)
            .then(|| RESTART_DELAY * (1 << self.attempts.len()));
        self.next = delay.map(|delay| now + delay);
        delay
    }

    pub(super) fn progress(&self) -> Option<String> {
        self.next.map(|_| {
            format!(
                "Automatic restart {} of {RESTART_LIMIT}",
                self.attempts.len() + 1
            )
        })
    }

    pub(super) fn scheduled(&self) -> bool {
        self.next.is_some()
    }

    pub(super) fn is_due(&self, now: Instant) -> bool {
        self.next.is_some_and(|next| now >= next)
    }

    pub(super) fn begin(&mut self, now: Instant) {
        self.next = None;
        self.attempts.push_back(now);
    }
}

#[derive(Clone, Default)]
pub struct Pool(Arc<PoolInner>);

#[derive(Default)]
struct PoolInner {
    state: Mutex<PoolState>,
    closed: Condvar,
}

#[derive(Default)]
struct PoolState {
    stopping: bool,
    roots: HashMap<PathBuf, Entry>,
}

struct Entry {
    clients: usize,
    workspace: Arc<WorkspaceState>,
}

struct WorkspaceState {
    closing: Arc<AtomicBool>,
    installs: WorkspaceInstalls,
    prefetch: Mutex<HashSet<&'static str>>,
    /// Saves the servers have not heard about yet, oldest first.
    saved: Mutex<VecDeque<SavedDocument>>,
    servers: Mutex<Servers>,
}

/// A connection's lease on the servers for its canonical workspace root.
pub struct WorkspaceServers {
    pool: Pool,
    root: PathBuf,
    workspace: Arc<WorkspaceState>,
}

impl Pool {
    pub fn open(&self, root: &Path, config: &Arc<Mutex<ConfigState>>) -> Result<WorkspaceServers> {
        let mut pool = self.0.state.lock().unwrap();
        while !pool.stopping && pool.roots.get(root).is_some_and(|entry| entry.clients == 0) {
            pool = self.0.closed.wait(pool).unwrap();
        }
        ensure!(!pool.stopping, "daemon is stopping");
        let entry = pool.roots.entry(root.to_owned()).or_insert_with(|| {
            let closing = Arc::new(AtomicBool::new(false));
            let installs = WorkspaceInstalls::default();
            let workspace = Arc::new(WorkspaceState {
                closing: Arc::clone(&closing),
                installs: installs.clone(),
                prefetch: Mutex::default(),
                saved: Mutex::default(),
                servers: Mutex::new(Servers {
                    root: root.to_owned(),
                    closing,
                    installs,
                    ..Servers::default()
                }),
            });
            let worker = Arc::clone(&workspace);
            let config = Arc::clone(config);
            thread::spawn(move || worker.supervise(&config));
            Entry {
                clients: 0,
                workspace,
            }
        });
        entry.clients += 1;
        Ok(WorkspaceServers {
            pool: self.clone(),
            root: root.to_owned(),
            workspace: Arc::clone(&entry.workspace),
        })
    }

    pub fn shutdown(&self) {
        let roots = {
            let mut pool = self.0.state.lock().unwrap();
            pool.stopping = true;
            self.0.closed.notify_all();
            std::mem::take(&mut pool.roots)
        };
        for entry in roots.values() {
            entry.workspace.closing.store(true, Ordering::Release);
        }
        thread::scope(|scope| {
            for entry in roots.values() {
                scope.spawn(|| entry.workspace.shutdown());
            }
        });
    }
}

impl WorkspaceServers {
    pub fn installs(&self) -> WorkspaceInstalls {
        self.workspace.installs.clone()
    }

    pub fn prefetch(&self, path: &str) {
        if let Some(language) = language_for_path(path) {
            self.workspace.prefetch.lock().unwrap().insert(language);
        }
    }

    /// Queues a save for the servers that have the document open. The supervisor
    /// passes it on, so saving never waits for a server that is busy.
    pub fn saved(&self, path: &str, text: String, revision: u64) {
        let Ok(uri) = file_uri(&self.root.join(path)) else {
            return;
        };
        let mut queue = self.workspace.saved.lock().unwrap();
        queue.retain(|document| document.uri != uri);
        queue.push_back(SavedDocument {
            uri,
            text,
            revision,
        });
    }

    pub fn lock(&self) -> Result<MutexGuard<'_, Servers>> {
        let servers = self
            .workspace
            .servers
            .lock()
            .map_err(|_| anyhow!("language server state unavailable"))?;
        ensure!(
            !self.workspace.closing.load(Ordering::Acquire),
            "workspace is closing"
        );
        Ok(servers)
    }
}

impl Drop for WorkspaceServers {
    fn drop(&mut self) {
        let mut pool = self.pool.0.state.lock().unwrap();
        let Some(entry) = pool.roots.get_mut(&self.root) else {
            return;
        };
        entry.clients -= 1;
        if entry.clients == 0 {
            // A new connection to this root must wait until its old children are gone.
            entry.workspace.closing.store(true, Ordering::Release);
            drop(pool);
            self.workspace.shutdown();
            self.pool.0.state.lock().unwrap().roots.remove(&self.root);
            self.pool.0.closed.notify_all();
        }
    }
}

impl WorkspaceState {
    fn shutdown(&self) {
        self.servers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clear();
    }

    fn supervise(&self, config: &Mutex<ConfigState>) {
        while !self.closing.load(Ordering::Acquire) {
            if let Ok(mut servers) = self.servers.try_lock() {
                let languages = std::mem::take(&mut *self.prefetch.lock().unwrap());
                if (!languages.is_empty() || servers.has_work())
                    && let Ok(config) = config.lock().map(|state| state.config().lsp.clone())
                {
                    let config = config.for_workspace_lately(&servers.root);
                    if !languages.is_empty() && crate::trust::is_trusted(&servers.root) {
                        servers.prefetch(&config, &languages);
                    }
                    servers.maintain(&config);
                }
                let saved = std::mem::take(&mut *self.saved.lock().unwrap());
                for document in &saved {
                    servers.document_saved(document);
                }
            }
            thread::sleep(HEALTH_INTERVAL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_delays_double_and_attempts_age_out() {
        let mut restarts = Restarts::default();
        let now = Instant::now();
        for (attempt, delay) in [250, 500, 1000].into_iter().enumerate() {
            let time = now + Duration::from_secs(attempt as u64);
            assert_eq!(restarts.schedule(time), Some(Duration::from_millis(delay)));
            assert!(!restarts.is_due(time));
            let due = time + Duration::from_millis(delay);
            assert!(restarts.is_due(due));
            restarts.begin(due);
        }
        assert_eq!(restarts.schedule(now + Duration::from_secs(4)), None);
        assert_eq!(
            restarts.schedule(now + RESTART_WINDOW + Duration::from_secs(4)),
            Some(RESTART_DELAY)
        );
    }
}
