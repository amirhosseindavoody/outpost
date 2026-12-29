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

#[cfg(target_os = "macos")]
fn rss_kib() -> Option<u64> {
    let size = size_of::<libc::proc_taskinfo>();
    // SAFETY: the call writes at most `size` bytes to `info`, which may hold
    // any bytes.
    let info = unsafe {
        let mut info: libc::proc_taskinfo = std::mem::zeroed();
        let wrote = libc::proc_pidinfo(
            libc::getpid(),
            libc::PROC_PIDTASKINFO,
            0,
            (&raw mut info).cast(),
            size as i32,
        );
        (wrote == size as i32).then_some(info)?
    };
    Some(info.pti_resident_size / 1024)
}

#[cfg(windows)]
fn rss_kib() -> Option<u64> {
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut counters = PROCESS_MEMORY_COUNTERS::default();
    let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    // SAFETY: `counters` is `size` bytes long, and the handle always counts.
    let told = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, size) };
    (told != 0).then_some(counters.WorkingSetSize as u64 / 1024)
}

#[cfg(not(any(target_os = "macos", windows)))]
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

#[cfg(test)]
mod tests {
    #[test]
    fn this_program_uses_memory() {
        assert!(super::rss_kib().unwrap() > 100);
    }
}
