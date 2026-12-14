//! Wake-ups for event streams.
//!
//! PTY reader threads, language server readers, and the client command queue
//! call [`pulse`] when something changed. Each subscribed stream waits for the
//! next pulse, then checks its own sources. One daemon-wide counter keeps the
//! producers free of any knowledge of who is listening.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::Duration;

struct Pulse {
    generation: Mutex<u64>,
    changed: Condvar,
}

static PULSE: Pulse = Pulse {
    generation: Mutex::new(0),
    changed: Condvar::new(),
};

static LSP_ACTIVITY: LazyLock<Mutex<HashMap<PathBuf, u64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Wakes every stream that waits in [`wait`].
pub fn pulse() {
    if let Ok(mut generation) = PULSE.generation.lock() {
        *generation = generation.wrapping_add(1);
        PULSE.changed.notify_all();
    }
}

/// The current pulse generation. Read it before checking sources, then pass
/// it to [`wait`], so a change between the check and the wait is not lost.
pub fn current() -> u64 {
    PULSE.generation.lock().map(|value| *value).unwrap_or(0)
}

/// Blocks until the pulse generation differs from `seen` or `timeout` ends.
pub fn wait(seen: u64, timeout: Duration) -> u64 {
    let Ok(generation) = PULSE.generation.lock() else {
        return seen;
    };
    match PULSE
        .changed
        .wait_timeout_while(generation, timeout, |value| *value == seen)
    {
        Ok((generation, _)) => *generation,
        Err(_) => seen,
    }
}

/// Records that a language server for `root` sent a message or stopped.
pub fn lsp_activity(root: &Path) {
    if let Ok(mut activity) = LSP_ACTIVITY.lock() {
        let entry = activity.entry(root.to_owned()).or_default();
        *entry = entry.wrapping_add(1);
    }
    pulse();
}

/// The language server activity count for `root`.
pub fn lsp_generation(root: &Path) -> u64 {
    LSP_ACTIVITY
        .lock()
        .ok()
        .and_then(|activity| activity.get(root).copied())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Instant;

    #[test]
    fn wait_returns_after_a_pulse_or_the_timeout() {
        let seen = current();
        let waiter = thread::spawn(move || wait(seen, Duration::from_secs(10)));
        thread::sleep(Duration::from_millis(20));
        pulse();
        assert_ne!(waiter.join().unwrap(), seen);

        let started = Instant::now();
        let seen = current();
        // Other tests may pulse; a quiet daemon returns at the timeout.
        let _ = wait(seen, Duration::from_millis(30));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn lsp_activity_counts_per_root() {
        let root = Path::new("/nonexistent/outpost-events-test");
        let other = Path::new("/nonexistent/outpost-events-other");
        let before = lsp_generation(root);
        let seen = current();
        lsp_activity(root);
        assert_eq!(lsp_generation(root), before + 1);
        assert_eq!(lsp_generation(other), 0);
        assert_ne!(current(), seen);
    }
}
