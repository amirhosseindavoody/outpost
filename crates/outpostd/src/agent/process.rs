//! A piped agent process in its own session, so cancel can signal the whole group.

use anyhow::{Context, Result};
use rustix::process::{Pid, Signal, kill_process_group, setsid};
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

const STDERR_LIMIT: usize = 8 * 1024;
pub(crate) const LINE_LIMIT: usize = 1024 * 1024;

pub(crate) struct Process {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    stderr: Arc<Mutex<String>>,
}

impl Process {
    pub(crate) fn spawn(
        program: &str,
        args: &[String],
        cwd: &Path,
        env: &[(String, String)],
    ) -> Result<(Arc<Self>, ChildStdout)> {
        let mut command = Command::new(program);
        command
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .envs(
                env.iter()
                    .map(|(key, value)| (key.as_str(), value.as_str())),
            );
        // The agent finds `outpost` on PATH, as a terminal's shell does.
        let base = env
            .iter()
            .rev()
            .find(|(key, _)| key == "PATH")
            .map(|(_, value)| value.into())
            .or_else(|| std::env::var_os("PATH"));
        if let Some(path) = crate::cli::terminal_path(base) {
            command.env("PATH", path);
        }
        // SAFETY: runs in the forked child before exec. `setsid` is async-signal-safe
        // and makes this process a group leader so cancel can signal descendants.
        unsafe {
            command.pre_exec(|| {
                setsid().map(|_| ())?;
                Ok(())
            });
        }
        let mut child = command
            .spawn()
            .with_context(|| format!("start {program}"))?;
        let stdin = child.stdin.take().context("agent stdin")?;
        let stdout = child.stdout.take().context("agent stdout")?;
        let stderr = child.stderr.take().context("agent stderr")?;
        let stderr_text = Arc::new(Mutex::new(String::new()));
        let slot = Arc::clone(&stderr_text);
        thread::Builder::new()
            .name("outpost-agent-err".into())
            .spawn(move || collect_stderr(stderr, slot))
            .context("start agent stderr reader")?;
        let process = Arc::new(Self {
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            stderr: stderr_text,
        });
        Ok((process, stdout))
    }

    pub(crate) fn write_json(&self, value: &Value) -> Result<()> {
        let mut stdin = lock(&self.stdin);
        let stdin = stdin.as_mut().context("agent input is closed")?;
        serde_json::to_writer(&mut *stdin, value).context("encode agent message")?;
        stdin.write_all(b"\n").context("write agent message")?;
        stdin.flush().context("flush agent message")?;
        Ok(())
    }

    pub(crate) fn close_input(&self) {
        lock(&self.stdin).take();
    }

    pub(crate) fn stderr_tail(&self) -> String {
        let text = lock(&self.stderr);
        text.trim().to_owned()
    }

    /// Wait after stdout closes. Keep the child available to cancel while it exits.
    pub(crate) fn wait_for_exit(&self) -> std::io::Result<Option<ExitStatus>> {
        loop {
            {
                let mut slot = lock(&self.child);
                let Some(child) = slot.as_mut() else {
                    return Ok(None);
                };
                if let Some(status) = child.try_wait()? {
                    slot.take();
                    return Ok(Some(status));
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// Kills the process group created at spawn. Safe to call more than once.
    pub(crate) fn stop(&self) {
        let Some(mut child) = lock(&self.child).take() else {
            return;
        };
        if let Ok(raw) = i32::try_from(child.id())
            && let Some(pid) = Pid::from_raw(raw)
        {
            let _ = kill_process_group(pid, Signal::KILL);
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.stop();
    }
}

fn collect_stderr(stderr: impl Read, slot: Arc<Mutex<String>>) {
    let mut reader = BufReader::new(stderr);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let mut text = lock(&slot);
                if text.len() < STDERR_LIMIT {
                    let room = STDERR_LIMIT - text.len();
                    text.push_str(&line[..line.len().min(room)]);
                }
            }
        }
    }
}

/// Reads one newline-terminated line, or `Ok(None)` at EOF.
/// A line with no trailing newline at EOF is still returned.
pub(crate) fn read_line(reader: &mut impl BufReadExt, buf: &mut Vec<u8>) -> Result<Option<()>> {
    buf.clear();
    loop {
        let available = reader.fill_buf().context("read agent output")?;
        if available.is_empty() {
            return if buf.is_empty() {
                Ok(None)
            } else {
                Ok(Some(()))
            };
        }
        if let Some(pos) = available.iter().position(|byte| *byte == b'\n') {
            let end = pos + 1;
            anyhow::ensure!(
                buf.len() + end <= LINE_LIMIT,
                "agent output line exceeds {LINE_LIMIT} bytes"
            );
            buf.extend_from_slice(&available[..end]);
            reader.consume(end);
            return Ok(Some(()));
        }
        anyhow::ensure!(
            buf.len() + available.len() <= LINE_LIMIT,
            "agent output line exceeds {LINE_LIMIT} bytes"
        );
        let count = available.len();
        buf.extend_from_slice(available);
        reader.consume(count);
    }
}

/// `BufReader` and any other buffered reader.
pub(crate) trait BufReadExt {
    fn fill_buf(&mut self) -> std::io::Result<&[u8]>;
    fn consume(&mut self, amount: usize);
}

impl<T: Read> BufReadExt for BufReader<T> {
    fn fill_buf(&mut self) -> std::io::Result<&[u8]> {
        std::io::BufRead::fill_buf(self)
    }

    fn consume(&mut self, amount: usize) {
        std::io::BufRead::consume(self, amount);
    }
}

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

/// Opens an append-only event log private to the daemon user.
pub(crate) fn create_private_file(path: &std::path::Path) -> Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(path)
        .with_context(|| format!("open {}", path.display()))
}
