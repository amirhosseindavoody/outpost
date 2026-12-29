//! Watches a workspace's folders on the host that has them.
//!
//! One thread per workspace root reads inotify and gathers what happened for
//! a moment before it hands it on, so a burst (a checkout, a build) becomes a
//! few batches. Every event stream of the workspace shares that thread. The
//! windows then list, read and ask Git again only for what changed, instead of
//! on a timer or a Refresh button.
//!
//! Only folders the ignore rules leave in are watched, so `node_modules` and
//! `target` cost nothing. When notices are lost, or a batch names too many
//! paths, the batch says `rescan`: look at everything again.

use ignore::WalkBuilder;
use rustix::event::{EventfdFlags, PollFd, PollFlags, Timespec, eventfd, poll};
use rustix::fs::inotify::{self, CreateFlags, ReadFlags, WatchFlags};
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::ffi::OsStr;
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, Weak};
use std::thread;
use std::time::{Duration, Instant};

/// How long a batch gathers after its first change.
const GATHER: Duration = Duration::from_millis(60);
/// Batches kept for streams that are behind. One further behind rescans.
const KEEP: usize = 64;
/// Paths a batch names before it says `rescan` instead.
const NAMES: usize = 400;
/// Folders watched per workspace at most. The kernel's own limit is per user.
const FOLDERS: usize = 30_000;

/// What changed since some generation.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Change {
    /// Files written, created, moved or deleted, relative to the root.
    pub files: BTreeSet<String>,
    /// Folders whose entries changed; the root is an empty string.
    pub folders: BTreeSet<String>,
    /// The repository's HEAD, index or refs changed.
    pub git: bool,
    /// More changed than the lists say, or notices were lost.
    pub rescan: bool,
}

impl Change {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    fn add(&mut self, other: &Change) {
        self.files.extend(other.files.iter().cloned());
        self.folders.extend(other.folders.iter().cloned());
        self.git |= other.git;
        self.rescan |= other.rescan;
        self.bound();
    }

    fn bound(&mut self) {
        if self.files.len() + self.folders.len() > NAMES {
            self.rescan = true;
        }
        if self.rescan {
            self.files.clear();
            self.folders.clear();
        }
    }
}

/// Whether every folder of a workspace is watched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Coverage {
    /// The first walk is still running.
    Starting,
    Complete,
    /// Some folders are not watched: too many, or the host refused.
    Partial,
}

struct State {
    generation: u64,
    batches: VecDeque<(u64, Change)>,
    coverage: Coverage,
}

/// A watched root. Its thread stops when the last holder drops it.
pub struct Watched {
    state: Mutex<State>,
    stop: Option<OwnedFd>,
}

impl Drop for Watched {
    fn drop(&mut self) {
        if let Some(stop) = &self.stop {
            let _ = rustix::io::write(stop, &1u64.to_ne_bytes());
        }
    }
}

static ROOTS: LazyLock<Mutex<HashMap<PathBuf, Weak<Watched>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The watch on `root`, started if nothing holds one yet.
pub fn attach(root: &Path) -> Arc<Watched> {
    let mut roots = ROOTS.lock().unwrap_or_else(|poison| poison.into_inner());
    if let Some(watched) = roots.get(root).and_then(Weak::upgrade) {
        return watched;
    }
    roots.retain(|_, watched| watched.strong_count() > 0);
    let watched = start(root);
    roots.insert(root.to_owned(), Arc::downgrade(&watched));
    watched
}

/// The watch on `root`, if something holds one.
pub fn current(root: &Path) -> Option<Arc<Watched>> {
    let roots = ROOTS.lock().unwrap_or_else(|poison| poison.into_inner());
    roots.get(root).and_then(Weak::upgrade)
}

fn start(root: &Path) -> Arc<Watched> {
    let state = |coverage| {
        Mutex::new(State {
            generation: 0,
            batches: VecDeque::new(),
            coverage,
        })
    };
    let opened = (|| -> rustix::io::Result<_> {
        let events = inotify::init(CreateFlags::CLOEXEC | CreateFlags::NONBLOCK)?;
        let stop = eventfd(0, EventfdFlags::CLOEXEC | EventfdFlags::NONBLOCK)?;
        let stopped = rustix::io::fcntl_dupfd_cloexec(&stop, 0)?;
        Ok((events, stop, stopped))
    })();
    let (events, stop, stopped) = match opened {
        Ok(opened) => opened,
        Err(error) => {
            eprintln!("cannot watch {}: {error}", root.display());
            return Arc::new(Watched {
                state: state(Coverage::Partial),
                stop: None,
            });
        }
    };
    let watched = Arc::new(Watched {
        state: state(Coverage::Starting),
        stop: Some(stop),
    });
    let weak = Arc::downgrade(&watched);
    let folders = Folders::new(root.to_owned(), events);
    let spawned = thread::Builder::new()
        .name("watch".into())
        .spawn(move || run(folders, &stopped, &weak));
    if let Err(error) = spawned {
        eprintln!("cannot watch {}: {error}", root.display());
        watched.state().coverage = Coverage::Partial;
    }
    watched
}

impl Watched {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    pub fn generation(&self) -> u64 {
        self.state().generation
    }

    pub fn coverage(&self) -> Coverage {
        self.state().coverage
    }

    /// What changed after `seen`, and the generation that covers it.
    pub fn since(&self, seen: u64) -> (Change, u64) {
        let state = self.state();
        let mut change = Change::default();
        if state.generation > seen {
            // The oldest batch `seen` needs may be gone.
            let oldest = state.batches.front().map_or(0, |(at, _)| *at);
            change.rescan = oldest > seen + 1;
            for (_, batch) in state.batches.iter().filter(|(at, _)| *at > seen) {
                change.add(batch);
            }
        }
        (change, state.generation)
    }

    fn publish(&self, change: Change) {
        let mut state = self.state();
        state.generation += 1;
        let at = state.generation;
        if state.batches.len() == KEEP {
            state.batches.pop_front();
        }
        state.batches.push_back((at, change));
    }

    fn cover(&self, coverage: Coverage) -> bool {
        let mut state = self.state();
        let changed = state.coverage != coverage;
        state.coverage = coverage;
        changed
    }
}

/// Waits for `fds` to be readable, or for `timeout` to pass.
fn readable(events: &OwnedFd, stop: &OwnedFd, timeout: Option<Duration>) -> (bool, bool) {
    let mut fds = [
        PollFd::new(events, PollFlags::IN),
        PollFd::new(stop, PollFlags::IN),
    ];
    let timeout = timeout.map(|left| Timespec {
        tv_sec: left.as_secs() as i64,
        tv_nsec: left.subsec_nanos().into(),
    });
    match poll(&mut fds, timeout.as_ref()) {
        Ok(_) => (!fds[0].revents().is_empty(), !fds[1].revents().is_empty()),
        Err(rustix::io::Errno::INTR) => (false, false),
        // Without poll the thread cannot wait, so it ends.
        Err(_) => (false, true),
    }
}

fn run(mut folders: Folders, stop: &OwnedFd, watched: &Weak<Watched>) {
    folders.watch_repository();
    folders.watch_tree("", None);
    loop {
        let coverage = if folders.partial {
            Coverage::Partial
        } else {
            Coverage::Complete
        };
        match watched.upgrade() {
            Some(watched) if watched.cover(coverage) => crate::events::pulse(),
            Some(_) => {}
            None => return,
        }
        let (ready, stopped) = readable(&folders.events, stop, None);
        if stopped {
            crate::files::forget(&folders.root);
            return;
        }
        if !ready {
            continue;
        }
        let deadline = Instant::now() + GATHER;
        let mut change = Change::default();
        loop {
            folders.read(&mut change);
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            if readable(&folders.events, stop, Some(left)).1 {
                return;
            }
        }
        change.bound();
        if change.is_empty() {
            continue;
        }
        let Some(watched) = watched.upgrade() else {
            return;
        };
        crate::bus::publish(
            &folders.root,
            "files.changed",
            serde_json::json!({
                "files": change.files, "folders": change.folders,
                "git": change.git, "rescan": change.rescan,
            }),
        );
        watched.publish(change);
        crate::events::pulse();
    }
}

enum Place {
    /// A workspace folder, relative to the root.
    Folder(String),
    /// A folder of the repository's `.git`.
    Git(PathBuf),
}

/// The watched folders and the inotify descriptor that reports on them.
struct Folders {
    root: PathBuf,
    events: OwnedFd,
    places: HashMap<i32, Place>,
    watches: HashMap<String, i32>,
    partial: bool,
}

fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

impl Folders {
    fn new(root: PathBuf, events: OwnedFd) -> Self {
        Self {
            root,
            events,
            places: HashMap::new(),
            watches: HashMap::new(),
            partial: false,
        }
    }

    fn add(&mut self, path: &Path) -> Option<i32> {
        let flags = WatchFlags::CREATE
            | WatchFlags::DELETE
            | WatchFlags::MOVED_FROM
            | WatchFlags::MOVED_TO
            | WatchFlags::CLOSE_WRITE
            | WatchFlags::ONLYDIR
            | WatchFlags::DONT_FOLLOW
            | WatchFlags::EXCL_UNLINK;
        if self.places.len() >= FOLDERS {
            self.partial = true;
            return None;
        }
        match inotify::add_watch(&self.events, path, flags) {
            Ok(watch) => Some(watch),
            // Gone again, or not a folder: nothing to watch.
            Err(rustix::io::Errno::NOENT | rustix::io::Errno::NOTDIR) => None,
            Err(_) => {
                self.partial = true;
                None
            }
        }
    }

    /// Watches `folder` and the folders under it that aren't ignored. A folder
    /// that appeared after the watch began may already hold entries, which
    /// `change` gets.
    fn watch_tree(&mut self, folder: &str, mut change: Option<&mut Change>) {
        let start = self.root.join(folder);
        let mut walk = WalkBuilder::new(&start);
        crate::files::rules(&mut walk, true);
        // Under the root, the rules of the folders above count as well.
        walk.parents(!folder.is_empty());
        for entry in walk.build().flatten() {
            let Some(relative) = entry
                .path()
                .strip_prefix(&self.root)
                .ok()
                .and_then(Path::to_str)
            else {
                continue;
            };
            let relative = relative.to_owned();
            if entry.file_type().is_some_and(|kind| kind.is_dir()) {
                if !self.watches.contains_key(&relative)
                    && let Some(watch) = self.add(entry.path())
                {
                    self.places.insert(watch, Place::Folder(relative.clone()));
                    self.watches.insert(relative.clone(), watch);
                }
                if let Some(change) = change.as_deref_mut() {
                    change.folders.insert(relative);
                }
            } else if let Some(change) = change.as_deref_mut() {
                change.files.insert(relative);
            }
        }
    }

    /// Forgets `folder` and everything under it after it moved or went away.
    fn forget(&mut self, folder: &str) {
        let under = format!("{folder}/");
        let gone: Vec<String> = self
            .watches
            .keys()
            .filter(|path| *path == folder || path.starts_with(&under))
            .cloned()
            .collect();
        for path in gone {
            if let Some(watch) = self.watches.remove(&path) {
                self.places.remove(&watch);
                let _ = inotify::remove_watch(&self.events, watch);
            }
        }
    }

    /// Watches the files Git changes when it commits, stages or switches.
    fn watch_repository(&mut self) {
        let nested = crate::git::nested_repositories(&self.root);
        let mut repositories = git_folders(&self.root);
        for folder in nested {
            repositories.extend(git_folders(&self.root.join(folder)));
        }
        for git in repositories {
            let mut pending = vec![git.join("refs"), git];
            while let Some(path) = pending.pop() {
                if let Some(watch) = self.add(&path) {
                    self.places.insert(watch, Place::Git(path.clone()));
                }
                if path.components().any(|part| part.as_os_str() == "refs") {
                    pending.extend(subfolders(&path));
                }
            }
        }
    }

    /// Reads every waiting event into `change`.
    fn read(&mut self, change: &mut Change) {
        let mut raw = Vec::new();
        let mut lost = false;
        {
            let mut buffer = [MaybeUninit::uninit(); 16 * 1024];
            let mut reader = inotify::Reader::new(self.events.as_fd(), &mut buffer);
            while let Ok(event) = reader.next() {
                if event.events().contains(ReadFlags::QUEUE_OVERFLOW) {
                    lost = true;
                    continue;
                }
                let name = event
                    .file_name()
                    .map(|name| OsStr::from_bytes(name.to_bytes()).to_owned());
                raw.push((event.wd(), event.events(), name));
            }
        }
        if lost {
            change.rescan = true;
            self.watch_tree("", None);
        }
        for (watch, events, name) in raw {
            if events.contains(ReadFlags::IGNORED) {
                if let Some(Place::Folder(folder)) = self.places.remove(&watch)
                    && self.watches.get(&folder) == Some(&watch)
                {
                    self.watches.remove(&folder);
                }
                continue;
            }
            let Some(name) = name else { continue };
            match self.places.get(&watch) {
                Some(Place::Git(folder)) => {
                    let folder = folder.clone();
                    self.git_event(&folder, events, &name, change);
                }
                Some(Place::Folder(folder)) => {
                    // The protocol carries only UTF-8 names.
                    let Some(name) = name.to_str() else { continue };
                    let folder = folder.clone();
                    self.folder_event(&folder, events, name, change);
                }
                None => {}
            }
        }
    }

    fn git_event(&mut self, folder: &Path, events: ReadFlags, name: &OsStr, change: &mut Change) {
        let text = name.to_string_lossy();
        if text.ends_with(".lock") {
            return;
        }
        let refs = folder.components().any(|part| part.as_os_str() == "refs");
        if refs && events.contains(ReadFlags::ISDIR) {
            // A branch such as `feature/x` makes a folder.
            self.watch_repository();
        }
        let head = [
            "HEAD",
            "index",
            "packed-refs",
            "MERGE_HEAD",
            "FETCH_HEAD",
            "ORIG_HEAD",
        ];
        change.git |= refs || head.contains(&text.as_ref());
    }

    fn folder_event(&mut self, folder: &str, events: ReadFlags, name: &str, change: &mut Change) {
        if name == ".git" {
            if events.intersects(ReadFlags::CREATE | ReadFlags::MOVED_TO) {
                self.watch_repository();
            }
            change.git = true;
            return;
        }
        let path = join(folder, name);
        let arrived = events.intersects(ReadFlags::CREATE | ReadFlags::MOVED_TO);
        let left = events.intersects(ReadFlags::DELETE | ReadFlags::MOVED_FROM);
        if arrived || left {
            change.folders.insert(folder.to_owned());
        }
        if events.contains(ReadFlags::ISDIR) {
            if left {
                self.forget(&path);
                change.folders.insert(path);
            } else if arrived && !crate::files::ignored(&self.root, Path::new(&path), true) {
                self.watch_tree(&path, Some(change));
            }
            return;
        }
        if name == ".gitignore" || name == ".ignore" {
            // A folder that was ignored may count now.
            self.watch_tree("", None);
            change.folders.insert(folder.to_owned());
        }
        change.files.insert(path);
    }
}

fn subfolders(path: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect()
}

/// The `.git` folders whose files say what the workspace's repository is at:
/// its own and, in a worktree, the main checkout's.
fn git_folders(root: &Path) -> Vec<PathBuf> {
    let Some(dot_git) = root
        .ancestors()
        .map(|folder| folder.join(".git"))
        .find(|path| path.exists())
    else {
        return Vec::new();
    };
    if dot_git.is_dir() {
        return vec![dot_git];
    }
    let Ok(link) = std::fs::read_to_string(&dot_git) else {
        return Vec::new();
    };
    let Some(target) = link.trim().strip_prefix("gitdir: ") else {
        return Vec::new();
    };
    let own = dot_git.parent().unwrap_or(root).join(target);
    let mut folders = vec![own.clone()];
    if let Ok(common) = std::fs::read_to_string(own.join("commondir")) {
        folders.push(own.join(common.trim()));
    }
    folders
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn wait_for(
        watched: &Watched,
        seen: &mut u64,
        mut done: impl FnMut(&Change) -> bool,
    ) -> Change {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut all = Change::default();
        while Instant::now() < deadline {
            let (change, now) = watched.since(*seen);
            *seen = now;
            all.add(&change);
            if done(&all) {
                return all;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("no such change; got {all:?}");
    }

    fn ready(watched: &Watched) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while watched.coverage() == Coverage::Starting {
            assert!(Instant::now() < deadline, "the first walk did not end");
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(watched.coverage(), Coverage::Complete);
    }

    #[test]
    fn reports_files_folders_and_git_and_skips_ignored_folders() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::create_dir_all(root.join(".git/refs/heads")).unwrap();
        fs::create_dir_all(root.join("logs")).unwrap();
        fs::write(root.join(".gitignore"), "logs/\n").unwrap();
        fs::write(root.join("src/a.rs"), "one").unwrap();

        let watched = attach(&root);
        assert!(Arc::ptr_eq(&watched, &attach(&root)), "one watch per root");
        ready(&watched);
        let mut seen = watched.generation();

        fs::write(root.join("logs/x.log"), "noise").unwrap();
        fs::write(root.join("src/a.rs"), "two").unwrap();
        let change = wait_for(&watched, &mut seen, |c| c.files.contains("src/a.rs"));
        assert!(
            change.folders.is_empty(),
            "a write lists no folder: {change:?}"
        );
        assert!(!change.files.iter().any(|path| path.starts_with("logs")));

        // A new folder is watched, with what it already held.
        fs::create_dir_all(root.join("src/new/inner")).unwrap();
        fs::write(root.join("src/new/inner/b.rs"), "b").unwrap();
        let change = wait_for(&watched, &mut seen, |c| {
            c.files.contains("src/new/inner/b.rs") && c.folders.contains("src")
        });
        assert!(!change.rescan);
        thread::sleep(Duration::from_millis(100));
        seen = watched.generation();
        fs::write(root.join("src/new/inner/c.rs"), "c").unwrap();
        wait_for(&watched, &mut seen, |c| c.folders.contains("src/new/inner"));

        // A moved folder reports under its new name only.
        fs::rename(root.join("src/new"), root.join("moved")).unwrap();
        wait_for(&watched, &mut seen, |c| c.folders.contains("moved/inner"));
        thread::sleep(Duration::from_millis(100));
        seen = watched.generation();
        fs::write(root.join("moved/inner/c.rs"), "d").unwrap();
        let change = wait_for(&watched, &mut seen, |c| {
            c.files.contains("moved/inner/c.rs")
        });
        assert_eq!(change.files.len(), 1, "{change:?}");

        fs::write(root.join(".git/index.lock"), "x").unwrap();
        fs::rename(root.join(".git/index.lock"), root.join(".git/index")).unwrap();
        let change = wait_for(&watched, &mut seen, |c| c.git);
        assert!(change.files.is_empty() && change.folders.is_empty());

        // An ignored folder counts once the rules let it in.
        fs::write(root.join(".gitignore"), "\n").unwrap();
        wait_for(&watched, &mut seen, |c| c.files.contains(".gitignore"));
        thread::sleep(Duration::from_millis(100));
        fs::write(root.join("logs/y.log"), "now").unwrap();
        wait_for(&watched, &mut seen, |c| c.files.contains("logs/y.log"));
    }

    #[test]
    fn a_reader_that_fell_behind_rescans() {
        let watched = Watched {
            state: Mutex::new(State {
                generation: 0,
                batches: VecDeque::new(),
                coverage: Coverage::Complete,
            }),
            stop: None,
        };
        let file = |name: String| Change {
            files: [name].into(),
            ..Change::default()
        };
        for at in 0..KEEP + 5 {
            watched.publish(file(format!("f{at}")));
        }
        assert!(watched.since(0).0.rescan);
        let (change, now) = watched.since(watched.generation() - 2);
        assert_eq!((change.files.len(), change.rescan), (2, false));
        assert_eq!(watched.since(now), (Change::default(), now));
        let mut many = Change::default();
        for at in 0..=NAMES {
            many.add(&file(format!("f{at}")));
        }
        assert!(many.rescan && many.files.is_empty());
    }

    #[test]
    fn a_worktree_watches_its_own_and_the_main_repository() {
        let temp = tempfile::tempdir().unwrap();
        let main = temp.path().join("main/.git");
        let own = main.join("worktrees/side");
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("commondir"), "../..\n").unwrap();
        let side = temp.path().join("side");
        fs::create_dir_all(side.join("sub")).unwrap();
        fs::write(side.join(".git"), format!("gitdir: {}\n", own.display())).unwrap();
        let folders: Vec<PathBuf> = git_folders(&side.join("sub"))
            .iter()
            .map(|path| path.canonicalize().unwrap())
            .collect();
        assert_eq!(
            folders,
            [own.canonicalize().unwrap(), main.canonicalize().unwrap()]
        );
        assert!(git_folders(Path::new("/")).is_empty());
    }
}
