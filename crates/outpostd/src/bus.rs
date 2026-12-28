//! The workspace's event bus: what happens in a workspace, as topics that
//! package blocks subscribe to and `outpost events --topic` follows.
//!
//! Topics:
//!   file.saved          {path}                       written through fs_write or buffer_save
//!   files.changed       {files, folders, git, rescan} anything changed on disk, by anyone
//!   selection.changed   {paths}                      a window's explorer selection
//!   agent.status        {block, session, agent, title, status}
//!   agent.touched       {block, session, paths}      files a session read or edited
//!   terminal.activity   {block, state, message}
//!   terminal.exit       {block}
//!   block.opened        {block, kind}                a package block started
//!   block.closed        {block}                      a package block stopped
//!   layout.changed      {}                           a window saved the dock layout
//!
//! The daemon keeps the last 1000 events of each workspace in memory, so a
//! poller that falls behind misses the oldest.

use serde::Serialize;
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const TOPICS: [&str; 10] = [
    "file.saved",
    "files.changed",
    "selection.changed",
    "agent.status",
    "agent.touched",
    "terminal.activity",
    "terminal.exit",
    "block.opened",
    "block.closed",
    "layout.changed",
];

const KEEP: usize = 1000;
/// Of those, changes on disk: a build must not push out everything else.
const KEEP_FILES: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Event {
    pub seq: u64,
    pub topic: String,
    pub data: Value,
    pub at_ms: u64,
}

struct Kept {
    root: PathBuf,
    event: Event,
}

static SEQ: AtomicU64 = AtomicU64::new(0);
static EVENTS: Mutex<VecDeque<Kept>> = Mutex::new(VecDeque::new());

fn events() -> std::sync::MutexGuard<'static, VecDeque<Kept>> {
    EVENTS.lock().unwrap_or_else(|poison| poison.into_inner())
}

/// Whether `topic` is one of [`TOPICS`], or `*` for all of them.
pub fn valid_topic(topic: &str) -> bool {
    topic == "*" || TOPICS.contains(&topic)
}

/// Whether `topic` is one a subscriber asked for.
pub fn wants(subscribed: &[String], topic: &str) -> bool {
    subscribed.iter().any(|item| item == "*" || item == topic)
}

/// Records an event of `root` and hands it to the blocks that subscribe.
pub fn publish(root: &Path, topic: &'static str, data: Value) {
    debug_assert!(TOPICS.contains(&topic));
    let event = Event {
        seq: SEQ.fetch_add(1, Ordering::SeqCst) + 1,
        topic: topic.to_owned(),
        data,
        at_ms: crate::agent::now_ms(),
    };
    {
        let mut kept = events();
        let files = topic == "files.changed";
        let limit = if files { KEEP_FILES } else { KEEP };
        let counts = |item: &Kept| {
            item.root == root && (!files || item.event.topic == topic)
        };
        if kept.iter().filter(|item| counts(item)).count() >= limit
            && let Some(at) = kept.iter().position(counts)
        {
            kept.remove(at);
        }
        kept.push_back(Kept {
            root: root.to_path_buf(),
            event: event.clone(),
        });
    }
    crate::runtime::deliver(root, &event);
    crate::events::pulse();
}

/// The events of `root` after `after` on `topics`, and the last sequence
/// number there is, so the next poll starts after it.
pub fn since(root: &Path, after: u64, topics: &[String]) -> (Vec<Event>, u64) {
    let kept = events();
    let events = kept
        .iter()
        .filter(|item| item.root == root && item.event.seq > after && wants(topics, &item.event.topic))
        .map(|item| item.event.clone())
        .collect();
    (events, SEQ.load(Ordering::SeqCst))
}

/// [`since`], waiting up to `wait` for the first new event.
pub fn wait(root: &Path, after: u64, topics: &[String], wait: Duration) -> (Vec<Event>, u64) {
    let deadline = Instant::now() + wait;
    loop {
        let seen = crate::events::current();
        let (found, last) = since(root, after, topics);
        let now = Instant::now();
        if !found.is_empty() || now >= deadline {
            return (found, last);
        }
        crate::events::wait(seen, deadline - now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn events_are_kept_per_workspace_and_filtered_by_topic() {
        let root = Path::new("/ws/bus-test");
        let other = Path::new("/ws/bus-other");
        let (_, start) = since(root, 0, &["*".to_owned()]);
        publish(root, "file.saved", json!({ "path": "a.rs" }));
        publish(other, "file.saved", json!({ "path": "b.rs" }));
        publish(root, "terminal.exit", json!({ "block": "terminal:1" }));
        let (all, last) = since(root, start, &["*".to_owned()]);
        assert_eq!(all.iter().map(|e| e.topic.as_str()).collect::<Vec<_>>(), ["file.saved", "terminal.exit"]);
        assert!(last >= all[1].seq);
        let (saved, _) = since(root, start, &["file.saved".to_owned()]);
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].data["path"], "a.rs");
        let (none, _) = since(root, last, &["*".to_owned()]);
        assert!(none.is_empty());
        assert!(valid_topic("agent.status") && valid_topic("*") && !valid_topic("agent"));
        assert!(wants(&["agent.status".to_owned()], "agent.status"));
        assert!(!wants(&["agent.status".to_owned()], "file.saved"));
        let started = Instant::now();
        let (waited, _) = wait(root, last, &["*".to_owned()], Duration::from_millis(50));
        assert!(waited.is_empty() && started.elapsed() >= Duration::from_millis(40));
    }
}
