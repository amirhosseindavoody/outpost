#![allow(clippy::disallowed_methods, reason = "writes the group that limits memory")]

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

pub struct MemoryMonitor {
    peak_kib: AtomicU64,
    sum_kib: AtomicU64,
    samples: AtomicU64,
    path: PathBuf,
}

impl MemoryMonitor {
    pub fn start(path: PathBuf) -> Arc<Self> {
        let monitor = Arc::new(Self {
            peak_kib: AtomicU64::new(0),
            sum_kib: AtomicU64::new(0),
            samples: AtomicU64::new(0),
            path,
        });
        monitor.sample();
        let background = Arc::clone(&monitor);
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_secs(2));
                background.sample();
            }
        });
        monitor
    }

    pub fn write_summary(&self) {
        self.sample();
        let samples = self.samples.load(Ordering::Relaxed).max(1);
        let peak = self.peak_kib.load(Ordering::Relaxed);
        let average = self.sum_kib.load(Ordering::Relaxed) / samples;
        let line = format!(
            "outpostd memory peak_mib={:.1} average_mib={:.1} samples={samples}\n",
            peak as f64 / 1024.0,
            average as f64 / 1024.0,
        );
        let _ = fs::write(&self.path, &line);
        eprint!("{line}");
    }

    fn sample(&self) {
        let Some(kib) = rss_kib() else {
            return;
        };
        self.peak_kib.fetch_max(kib, Ordering::Relaxed);
        self.sum_kib.fetch_add(kib, Ordering::Relaxed);
        self.samples.fetch_add(1, Ordering::Relaxed);
    }
}

fn rss_kib() -> Option<u64> {
    let text = fs::read_to_string("/proc/self/status").ok()?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let number = rest.split_whitespace().next()?;
            return number.parse().ok();
        }
    }
    None
}
