//! What macOS says: FSEvents reports on whole trees, so a folder is watched by
//! being on the list of folders whose events count.

use super::{Added, Event, Read, What, Woke};
use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::Duration;

enum Message {
    Told(notify::Result<notify::Event>),
    Stop,
}

pub struct Source {
    watcher: RecommendedWatcher,
    told: Receiver<Message>,
    waiting: VecDeque<notify::Result<notify::Event>>,
    /// Trees the system reports on.
    trees: Vec<PathBuf>,
    folders: HashMap<PathBuf, i32>,
    last: i32,
}

pub struct Stopper(Sender<Message>);

impl Stopper {
    pub fn stop(&self) {
        let _ = self.0.send(Message::Stop);
    }
}

pub fn open(root: &Path) -> notify::Result<(Source, Stopper)> {
    let (tell, told) = channel();
    let teller = tell.clone();
    let mut watcher = notify::recommended_watcher(move |event| {
        let _ = teller.send(Message::Told(event));
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    let source = Source {
        watcher,
        told,
        waiting: VecDeque::new(),
        trees: vec![root.to_owned()],
        folders: HashMap::new(),
        last: 0,
    };
    Ok((source, Stopper(tell)))
}

impl Source {
    pub fn add(&mut self, path: &Path) -> Added {
        if !path.symlink_metadata().is_ok_and(|found| found.is_dir()) {
            return Added::Nothing;
        }
        // A worktree's repository is outside the workspace.
        if !self.trees.iter().any(|tree| path.starts_with(tree)) {
            if self.watcher.watch(path, RecursiveMode::Recursive).is_err() {
                return Added::Refused;
            }
            self.trees.push(path.to_owned());
        }
        if let Some(known) = self.folders.get(path) {
            return Added::Watched(*known);
        }
        self.last += 1;
        self.folders.insert(path.to_owned(), self.last);
        Added::Watched(self.last)
    }

    pub fn remove(&mut self, place: i32) {
        self.folders.retain(|_, known| *known != place);
    }

    /// Waits for something to read, for the stop, or for `timeout` to pass.
    pub fn wait(&mut self, timeout: Option<Duration>) -> Woke {
        let message = match timeout {
            Some(left) => self.told.recv_timeout(left),
            None => self.told.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match message {
            Ok(Message::Told(event)) => {
                self.waiting.push_back(event);
                Woke { ready: true, stopped: false }
            }
            Err(RecvTimeoutError::Timeout) => Woke::default(),
            Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => Woke { ready: false, stopped: true },
        }
    }

    pub fn read(&mut self) -> Read {
        let mut read = Read::default();
        while let Some(told) = self.waiting.pop_front() {
            let Ok(told) = told else {
                read.lost = true;
                continue;
            };
            read.lost |= told.need_rescan();
            for path in &told.paths {
                if let Some(event) = self.event(path, &told.kind) {
                    read.events.push(event);
                }
            }
        }
        read
    }

    /// What a report about `path` means. Reports are merged and come late, so
    /// what is on the disk now decides whether an entry came or left.
    fn event(&self, path: &Path, kind: &EventKind) -> Option<Event> {
        let place = *self.folders.get(path.parent()?)?;
        let name = path.file_name()?.to_owned();
        let known = self.folders.contains_key(path);
        let event = |what, folder| Some(Event { place, name, what, folder });
        let Ok(found) = path.symlink_metadata() else {
            return event(What::Left, known);
        };
        let came = matches!(kind, EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_)));
        match kind {
            EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)) => None,
            _ if found.is_dir() => (came && !known).then(|| event(What::Came, true)).flatten(),
            _ => event(if came { What::Came } else { What::Written }, false),
        }
    }
}
