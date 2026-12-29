//! The workspace's file list: what Quick Open, search and replace look
//! through. One walk, by one set of ignore rules, on several threads.
//!
//! While the workspace is watched ([`crate::watch`]) the list is kept, and
//! walked again only after an entry appeared, moved or went away. Quick Open
//! then answers each keystroke from memory.

use crate::exclude::Exclude;
use ignore::{WalkBuilder, WalkState};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex, mpsc};
use std::thread;

/// Files listed at most.
const FILES: usize = 1_000_000;
const PATH_LIMIT: usize = 4096;
/// More threads than this wait for the disk rather than do work.
const THREADS: usize = 8;

/// Folders no search, file list or watch goes into, whatever the ignore rules.
const SKIPPED: [&str; 6] = [".git", "node_modules", "vendor", "target", "build", "dist"];

pub struct FileList {
    /// Relative to the root, in byte order.
    pub paths: Vec<String>,
    /// There are more files than the list holds.
    pub truncated: bool,
}

/// What counts as a workspace's files, in one place: the file list and the
/// watcher both walk by these rules.
pub fn rules(builder: &mut WalkBuilder, respect_ignore: bool) {
    excluding(builder, respect_ignore, None);
}

/// The same, without the entries of the root that `files.exclude` names.
fn excluding(
    builder: &mut WalkBuilder,
    respect_ignore: bool,
    exclude: Option<(PathBuf, Arc<Exclude>)>,
) {
    builder
        .hidden(false)
        .parents(false)
        .require_git(false)
        .follow_links(false)
        .ignore(respect_ignore)
        .git_ignore(respect_ignore)
        .git_global(respect_ignore)
        .git_exclude(respect_ignore)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let skipped = entry.file_type().is_some_and(|kind| kind.is_dir())
                && SKIPPED.iter().any(|name| entry.file_name() == *name);
            let excluded = || {
                exclude.as_ref().is_some_and(|(root, exclude)| {
                    let path = entry.path().strip_prefix(root).ok();
                    path.and_then(|path| crate::host::text(path).ok())
                        .is_some_and(|path| exclude.leaves_out(&path))
                })
            };
            !skipped && !excluded()
        });
}

/// Whether the rules leave out `path`, relative to `root`.
pub fn ignored(root: &Path, path: &Path, is_dir: bool) -> bool {
    if is_dir
        && path
            .iter()
            .any(|part| SKIPPED.iter().any(|name| part == *name))
    {
        return true;
    }
    let folder = path.parent().unwrap_or(Path::new(""));
    crate::workspace::ignore_matcher(root, folder)
        .is_ok_and(|rules| rules.matched_path_or_any_parents(path, is_dir).is_ignore())
}

pub fn threads() -> usize {
    thread::available_parallelism().map_or(2, |count| count.get().min(THREADS))
}

struct Kept {
    /// The watch generation the list is good for.
    generation: u64,
    /// The `files.exclude` patterns the list was made with.
    excluded: String,
    list: Arc<FileList>,
}

static KEPT: LazyLock<Mutex<HashMap<PathBuf, Kept>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// The files of `root`. Without the ignore rules, which `files.exclude` counts
/// as one of, the list is walked each time.
pub fn list(root: &Path, respect_ignore: bool) -> Arc<FileList> {
    let exclude = respect_ignore
        .then(|| Exclude::of(root))
        .flatten()
        .map(Arc::new);
    let excluded = exclude
        .as_ref()
        .map_or_else(String::new, |exclude| exclude.key.clone());
    let watched = respect_ignore
        .then(|| crate::watch::current(root))
        .flatten()
        .filter(|watched| watched.coverage() == crate::watch::Coverage::Complete);
    let Some(watched) = watched else {
        KEPT.lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .remove(root);
        return Arc::new(walk(root, respect_ignore, exclude));
    };
    // Taken before the walk: a change during it makes the list stale, not lost.
    let generation = watched.generation();
    {
        let mut kept = KEPT.lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(entry) = kept.get_mut(root).filter(|kept| kept.excluded == excluded) {
            let (change, now) = watched.since(entry.generation);
            if !change.rescan && change.folders.is_empty() && now >= entry.generation {
                entry.generation = now;
                return Arc::clone(&entry.list);
            }
        }
    }
    let list = Arc::new(walk(root, true, exclude));
    KEPT.lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .insert(
            root.to_owned(),
            Kept {
                generation,
                excluded,
                list: Arc::clone(&list),
            },
        );
    list
}

/// Forgets the kept list of a root nothing watches any more.
pub fn forget(root: &Path) {
    KEPT.lock()
        .unwrap_or_else(|poison| poison.into_inner())
        .remove(root);
}

fn walk(root: &Path, respect_ignore: bool, exclude: Option<Arc<Exclude>>) -> FileList {
    let mut builder = WalkBuilder::new(root);
    let exclude = exclude.map(|exclude| (root.to_owned(), exclude));
    excluding(&mut builder, respect_ignore, exclude);
    let (sender, receiver) = mpsc::channel();
    let found = AtomicUsize::new(0);
    builder.threads(threads()).build_parallel().run(|| {
        let mut batch = Batch {
            sender: sender.clone(),
            paths: Vec::new(),
        };
        let found = &found;
        Box::new(move |entry| {
            // An entry that can't be read is left out, not an error.
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return WalkState::Continue;
            }
            let relative = entry.path().strip_prefix(root).ok();
            let relative = relative.and_then(|path| crate::host::text(path).ok());
            if let Some(path) = relative.filter(|path| path.len() <= PATH_LIMIT) {
                if found.fetch_add(1, Ordering::Relaxed) >= FILES {
                    return WalkState::Quit;
                }
                batch.paths.push(path);
            }
            WalkState::Continue
        })
    });
    drop(sender);
    let mut paths: Vec<String> = receiver.iter().flatten().collect();
    paths.sort_unstable();
    FileList {
        paths,
        truncated: found.into_inner() > FILES,
    }
}

/// One walking thread's paths, handed over when the thread ends.
struct Batch {
    sender: mpsc::Sender<Vec<String>>,
    paths: Vec<String>,
}

impl Drop for Batch {
    fn drop(&mut self) {
        let _ = self.sender.send(std::mem::take(&mut self.paths));
    }
}

/// Runs `work` on every item, on several threads, and returns the results in
/// the items' order. It stops once the results of the first items hold
/// `enough`, as `weight` counts them, so a search for a common word ends
/// early and still gives the same results every time. The flag says whether
/// every item was worked on.
pub fn in_order<T: Sync, R: Send>(
    items: &[T],
    canceled: &AtomicBool,
    enough: usize,
    work: impl Fn(&T) -> R + Sync,
    weight: impl Fn(&R) -> usize + Sync,
) -> (Vec<R>, bool) {
    const CLAIM: usize = 16;
    struct Done<R> {
        blocks: HashMap<usize, Vec<R>>,
        /// Blocks before this one are all in, and hold `weight`.
        next: usize,
        weight: usize,
    }
    let blocks = items.len().div_ceil(CLAIM);
    let claimed = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let done = Mutex::new(Done {
        blocks: HashMap::new(),
        next: 0,
        weight: 0,
    });
    thread::scope(|scope| {
        for _ in 0..threads().min(blocks) {
            scope.spawn(|| {
                while !stop.load(Ordering::Relaxed) && !canceled.load(Ordering::Relaxed) {
                    let block = claimed.fetch_add(1, Ordering::Relaxed);
                    if block >= blocks {
                        return;
                    }
                    let end = ((block + 1) * CLAIM).min(items.len());
                    let mut results = Vec::new();
                    for item in &items[block * CLAIM..end] {
                        if canceled.load(Ordering::Relaxed) {
                            return;
                        }
                        results.push(work(item));
                    }
                    let mut done = done.lock().unwrap_or_else(|poison| poison.into_inner());
                    done.blocks.insert(block, results);
                    while let Some(results) = done.blocks.get(&done.next) {
                        let found: usize = results.iter().map(&weight).sum();
                        done.weight += found;
                        done.next += 1;
                    }
                    if done.weight >= enough {
                        stop.store(true, Ordering::Relaxed);
                    }
                }
            });
        }
    });
    let mut done = done
        .into_inner()
        .unwrap_or_else(|poison| poison.into_inner());
    let complete = done.next == blocks;
    let results = (0..done.next)
        .filter_map(|block| done.blocks.remove(&block))
        .flatten()
        .collect();
    (results, complete)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Duration, Instant};

    #[test]
    fn a_watched_list_is_kept_until_an_entry_appears_or_goes() {
        let temp = tempfile::tempdir().unwrap();
        let root = crate::host::canonicalize(temp.path()).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("target")).unwrap();
        fs::write(root.join("target/out"), "").unwrap();
        fs::write(root.join("src/b.rs"), "").unwrap();
        fs::write(root.join("a.rs"), "").unwrap();
        assert_eq!(list(&root, true).paths, ["a.rs", "src/b.rs"]);
        assert!(!Arc::ptr_eq(&list(&root, true), &list(&root, true)));

        let watched = crate::watch::attach(&root);
        let deadline = Instant::now() + Duration::from_secs(5);
        while watched.coverage() != crate::watch::Coverage::Complete {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
        let first = list(&root, true);
        fs::write(root.join("a.rs"), "written").unwrap();
        thread::sleep(Duration::from_millis(200));
        assert!(
            Arc::ptr_eq(&first, &list(&root, true)),
            "a write adds no file"
        );
        fs::write(root.join("src/c.rs"), "").unwrap();
        while list(&root, true).paths != ["a.rs", "src/b.rs", "src/c.rs"] {
            assert!(Instant::now() < deadline, "the new file never showed");
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn work_comes_back_in_order_and_stops_when_there_is_enough() {
        let items: Vec<usize> = (0..10_000).collect();
        let never = AtomicBool::new(false);
        let worked = AtomicUsize::new(0);
        let work = |item: &usize| {
            worked.fetch_add(1, Ordering::Relaxed);
            *item
        };
        let (all, complete) = in_order(&items, &never, usize::MAX, work, |_| 1);
        assert!(complete);
        assert_eq!(all, items);
        worked.store(0, Ordering::Relaxed);
        let (some, complete) = in_order(&items, &never, 50, work, |_| 1);
        assert!(!complete && some.len() >= 50 && some == items[..some.len()]);
        assert!(worked.load(Ordering::Relaxed) < 5_000);
        let canceled = AtomicBool::new(true);
        let (none, complete) = in_order(&items, &canceled, 50, work, |_| 1);
        assert!(none.is_empty() && !complete);
        assert_eq!(in_order(&[0; 0], &never, 1, |_| 0, |_| 0), (vec![], true));
    }
}
