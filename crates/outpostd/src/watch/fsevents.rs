//! What macOS says: FSEvents reports on whole trees, so a folder is watched by
//! being on the list of folders whose events count.

use super::{Added, Event, Read, What, Woke};
use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, SystemTime};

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
    folders: HashMap<PathBuf, Watched>,
    last: i32,
    /// When the watch began. Reports of what happened just before still come.
    began: SystemTime,
}

struct Watched {
    place: i32,
    /// The entries it has. A report on a write often repeats that the file was
    /// created, so only a name that isn't here has come.
    names: HashSet<OsString>,
}

pub struct Stopper(Sender<Message>);

impl Stopper {
    pub fn stop(&self) {
        let _ = self.0.send(Message::Stop);
    }
}

pub fn open(root: &Path) -> notify::Result<(Source, Stopper)> {
    let began = SystemTime::now();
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
        began,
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
            return Added::Watched(known.place);
        }
        self.last += 1;
        let place = self.last;
        self.folders.insert(path.to_owned(), Watched { place, names: names(path) });
        Added::Watched(self.last)
    }

    pub fn remove(&mut self, place: i32) {
        self.folders.retain(|_, known| known.place != place);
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
        if read.lost {
            // Entries came and left unseen.
            for (path, folder) in &mut self.folders {
                folder.names = names(path);
            }
        }
        read
    }

    /// What a report about `path` means. Reports are merged and come late, so
    /// what is on the disk now decides whether an entry came or left.
    fn event(&mut self, path: &Path, kind: &EventKind) -> Option<Event> {
        let watched = self.folders.contains_key(path);
        let folder = self.folders.get_mut(path.parent()?)?;
        let place = folder.place;
        let name = path.file_name()?.to_owned();
        let Ok(found) = path.symlink_metadata() else {
            // One that nobody knew of came and left in between.
            let left = folder.names.remove(&name);
            return left.then_some(Event { place, name, what: What::Left, folder: watched });
        };
        let came = folder.names.insert(name.clone());
        if !came && changed(&found).is_some_and(|at| at < self.began) {
            return None;
        }
        let written = !matches!(kind, EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)));
        let what = if came { What::Came } else { What::Written };
        let folder = found.is_dir();
        let counts = if folder { came && !watched } else { came || written };
        counts.then_some(Event { place, name, what, folder })
    }
}

fn names(folder: &Path) -> HashSet<OsString> {
    std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.file_name()).collect()
}

/// When the entry or its details last changed, which no program can set back.
#[cfg(unix)]
fn changed(found: &std::fs::Metadata) -> Option<SystemTime> {
    use std::os::unix::fs::MetadataExt;
    if found.ctime_nsec() == 0 {
        // This disk counts in whole seconds, so it can't tell before from after.
        return None;
    }
    let since = Duration::new(found.ctime().try_into().ok()?, found.ctime_nsec().try_into().ok()?);
    Some(SystemTime::UNIX_EPOCH + since)
}

#[cfg(not(unix))]
fn changed(_: &std::fs::Metadata) -> Option<SystemTime> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, RenameMode};
    use std::fs;

    #[test]
    fn a_report_counts_by_what_changed_since_the_watch_began() {
        let temp = tempfile::tempdir().unwrap();
        let root = crate::host::canonicalize(temp.path()).unwrap();
        fs::write(root.join("HEAD.lock"), "old").unwrap();
        fs::rename(root.join("HEAD.lock"), root.join("HEAD")).unwrap();
        std::thread::sleep(Duration::from_millis(30));
        let (mut source, _stop) = open(&root).unwrap();
        assert!(matches!(source.add(&root), Added::Watched(_)));
        let mut told = |name: &str, kind| {
            let event = source.event(&root.join(name), &kind)?;
            Some(event.what)
        };
        let renamed = EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        let created = EventKind::Create(CreateKind::File);

        // Late reports from before the watch.
        #[cfg(unix)]
        assert!(told("HEAD", renamed).is_none());
        assert!(told("HEAD.lock", renamed).is_none());

        std::thread::sleep(Duration::from_millis(30));
        fs::write(root.join("HEAD"), "new").unwrap();
        assert!(told("HEAD", created) == Some(What::Written));
        fs::write(root.join("a.rs"), "").unwrap();
        assert!(told("a.rs", created) == Some(What::Came));
        assert!(told("a.rs", created) == Some(What::Written));
        fs::remove_file(root.join("a.rs")).unwrap();
        assert!(told("a.rs", renamed) == Some(What::Left));
        assert!(told("a.rs", renamed).is_none());
    }
}
