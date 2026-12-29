use crate::workspace::Workspace;
use anyhow::{Context, Result, ensure};
use outpost_protocol::{PtyStatus, Response};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use rustix::fs::OFlags;
use serde::Deserialize;
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::{env, fs, mem, thread};

const OUTPUT_LIMIT: usize = 1024 * 1024;
const READ_LIMIT: usize = 64 * 1024;
const CONFIG_LIMIT: usize = 1024 * 1024;
static NEXT_CONFIG_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Deserialize)]
pub struct Config {
    #[serde(default)]
    terminal: TerminalConfig,
    #[serde(default)]
    lsp: crate::lsp::Config,
    #[serde(default = "default_agents")]
    pub agents: Vec<AgentConfig>,
    #[serde(default)]
    pub modules: Modules,
}

impl Config {
    /// The language servers, or none while they are turned off.
    pub fn servers(&self) -> crate::lsp::Config {
        if self.modules.lsp {
            self.lsp.clone()
        } else {
            crate::lsp::Config::off()
        }
    }
}

/// The parts of the daemon that can be turned off, as `modules` in its
/// configuration. The window turns its own parts off in `client.json`.
#[derive(Clone, Copy, Deserialize)]
#[serde(default)]
pub struct Modules {
    pub lsp: bool,
    pub packages: bool,
}

impl Default for Modules {
    fn default() -> Self {
        Self {
            lsp: true,
            packages: true,
        }
    }
}

#[derive(Clone, Deserialize)]
pub struct AgentConfig {
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Structured-session backend. Omitted and the command name picks one.
    #[serde(default)]
    pub backend: Option<outpost_protocol::AgentBackend>,
    /// Models the new-session form can offer for this agent.
    #[serde(default)]
    pub models: Vec<String>,
}

fn default_agents() -> Vec<AgentConfig> {
    // Empty args stay empty so a terminal session can start the CLI interactively.
    // Structured sessions add ACP / JSON flags when they spawn the process.
    [
        (
            "Codex",
            "codex",
            Some(outpost_protocol::AgentBackend::Codex),
        ),
        (
            "Claude Code",
            "claude",
            Some(outpost_protocol::AgentBackend::Claude),
        ),
        (
            "Claude Code ACP",
            "claude-code-acp",
            Some(outpost_protocol::AgentBackend::Acp),
        ),
        ("Cursor", "agent", Some(outpost_protocol::AgentBackend::Acp)),
        (
            "Cursor Agent",
            "cursor-agent",
            Some(outpost_protocol::AgentBackend::Acp),
        ),
        (
            "Gemini",
            "gemini",
            Some(outpost_protocol::AgentBackend::Acp),
        ),
        (
            "GitHub Copilot",
            "copilot",
            Some(outpost_protocol::AgentBackend::Acp),
        ),
    ]
    .into_iter()
    .map(|(name, command, backend)| AgentConfig {
        name: name.into(),
        command: command.into(),
        args: Vec::new(),
        backend,
        models: Vec::new(),
    })
    .collect()
}

#[derive(Clone, Default, Deserialize)]
struct TerminalConfig {
    shell: Option<String>,
    #[serde(default)]
    args: Vec<String>,
}

pub struct ConfigState {
    path: Option<PathBuf>,
    required: bool,
    json: String,
    config: Config,
}

/// Directory that holds daemon configuration, workspace trust, and user extensions.
///
/// When `OUTPOST_CONFIG` is set this is the directory that contains that file.
/// Otherwise it is `$XDG_CONFIG_HOME/outpost` or `$HOME/.config/outpost`.
pub fn config_dir() -> Option<PathBuf> {
    if let Some(config) = env::var_os("OUTPOST_CONFIG") {
        return Path::new(&config).parent().map(Path::to_path_buf);
    }
    env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| {
            env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|home| home.is_absolute())
                .map(|home| home.join(".config"))
        })
        .map(|dir| dir.join("outpost"))
}

impl ConfigState {
    pub fn load() -> Result<Self> {
        let override_path = env::var_os("OUTPOST_CONFIG");
        let required = override_path.is_some();
        let path = override_path
            .map(PathBuf::from)
            .or_else(|| config_dir().map(|dir| dir.join("config.json")));
        let Some(path) = path.as_ref() else {
            let json = "{}".to_owned();
            let config = Self::parse(&json)?;
            return Ok(Self {
                path,
                required,
                json,
                config,
            });
        };
        let (json, config) = Self::read_file(path, required)?;
        crate::packages::set_on(config.modules.packages);
        Ok(Self {
            path: Some(path.to_owned()),
            required,
            json,
            config,
        })
    }

    pub fn path(&self) -> Option<String> {
        self.path
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned())
    }

    /// The file and what it holds, as clients ask for it.
    pub fn reply(&self) -> outpost_protocol::Response {
        outpost_protocol::Response::DaemonConfig { path: self.path(), json: self.json.clone() }
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn reload(&mut self) -> Result<()> {
        let Some(path) = self.path.as_ref() else {
            self.json = "{}".to_owned();
            self.config = Self::parse(&self.json)?;
            crate::packages::set_on(self.config.modules.packages);
            return Ok(());
        };
        let (json, config) = Self::read_file(path, self.required)?;
        self.json = json;
        self.config = config;
        crate::packages::set_on(self.config.modules.packages);
        Ok(())
    }

    pub fn update(&mut self, json: String) -> Result<()> {
        let config = Self::parse(&json)?;
        let path = self
            .path
            .as_ref()
            .context("daemon configuration path is unavailable")?;
        match fs::symlink_metadata(path) {
            Ok(meta) => ensure!(
                !meta.file_type().is_symlink() && meta.is_file(),
                "configuration path must be a regular file"
            ),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).with_context(|| format!("inspect {}", path.display())),
        }
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .context("configuration path must have a parent directory")?;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)
            .with_context(|| format!("create {}", parent.display()))?;
        let temp = parent.join(format!(
            ".outpost-config-{}-{}.tmp",
            std::process::id(),
            NEXT_CONFIG_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(OFlags::NOFOLLOW.bits() as i32)
            .open(&temp)
            .with_context(|| format!("create {}", temp.display()))?;
        let result = (|| -> Result<()> {
            file.write_all(json.as_bytes())?;
            file.sync_all()?;
            fs::rename(&temp, path)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result.with_context(|| format!("write {}", path.display()))?;
        self.json = json;
        self.config = config;
        crate::packages::set_on(self.config.modules.packages);
        Ok(())
    }

    fn read_file(path: &Path, required: bool) -> Result<(String, Config)> {
        match fs::symlink_metadata(path) {
            Ok(meta) => {
                ensure!(
                    !meta.file_type().is_symlink() && meta.is_file(),
                    "configuration path {} must be a regular file",
                    path.display()
                );
                ensure!(
                    meta.len() <= CONFIG_LIMIT as u64,
                    "configuration {} exceeds 1 MiB",
                    path.display()
                );
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound && !required => {
                return Ok(("{}".to_owned(), Self::parse("{}")?));
            }
            Err(error) => return Err(error).with_context(|| format!("read {}", path.display())),
        }
        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::NOFOLLOW).bits() as i32)
            .open(path)
            .with_context(|| format!("read {}", path.display()))?;
        let mut bytes = Vec::new();
        file.take(CONFIG_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() <= CONFIG_LIMIT,
            "configuration {} exceeds 1 MiB",
            path.display()
        );
        let text =
            String::from_utf8(bytes).with_context(|| format!("{} is not UTF-8", path.display()))?;
        let config = Self::parse(&text).with_context(|| format!("parse {}", path.display()))?;
        Ok((text, config))
    }

    pub(crate) fn parse(json: &str) -> Result<Config> {
        ensure!(json.len() <= CONFIG_LIMIT, "configuration exceeds 1 MiB");
        ensure!(
            !json.contains('\0'),
            "configuration must not contain NUL bytes"
        );
        let value: serde_json::Value =
            serde_json::from_str(json).context("invalid configuration JSON")?;
        ensure!(value.is_object(), "configuration must be a JSON object");
        let config: Config = serde_json::from_value(value).context("parse configuration")?;
        if let Some(shell) = &config.terminal.shell {
            ensure!(!shell.is_empty(), "terminal shell cannot be empty");
            ensure!(!shell.contains('\0'), "terminal shell must not contain NUL");
        }
        ensure!(
            config.terminal.args.iter().all(|arg| !arg.contains('\0')),
            "terminal shell args must not contain NUL"
        );
        config.lsp.validate()?;
        ensure!(
            config.agents.len() <= 32,
            "at most 32 agents may be configured"
        );
        let mut names = std::collections::HashSet::new();
        for agent in &config.agents {
            ensure!(
                !agent.name.trim().is_empty()
                    && !agent.name.contains('\0')
                    && names.insert(&agent.name),
                "agent names must be nonempty and unique"
            );
            ensure!(
                !agent.command.trim().is_empty()
                    && !agent.command.contains('\0')
                    && agent.args.iter().all(|arg| !arg.contains('\0')),
                "invalid command or arguments for agent {}",
                agent.name
            );
            ensure!(
                agent.models.len() <= 32,
                "at most 32 models may be listed for agent {}",
                agent.name
            );
            ensure!(
                agent
                    .models
                    .iter()
                    .all(|model| !model.trim().is_empty() && !model.contains('\0')),
                "invalid model name for agent {}",
                agent.name
            );
        }
        Ok(config)
    }
}

pub struct Shell {
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    output: Arc<Mutex<Output>>,
    cwd: PathBuf,
}

/// A slice of PTY output for an event stream.
pub struct OutputChunk {
    pub data: Vec<u8>,
    /// The byte offset after `data`.
    pub offset: u64,
    /// Bytes between the requested offset and `data` that left history.
    pub dropped: u64,
    pub eof: bool,
    /// More output follows `data` already.
    pub more: bool,
}

#[derive(Default)]
struct Output {
    bytes: VecDeque<u8>,
    dropped: u64,
    start: u64,
    eof: bool,
    /// The last state a program reported with OSC 7501, and its message.
    activity: Option<(String, Option<String>)>,
    /// The end of the output when it holds the start of an OSC 7501 sequence
    /// that the next read finishes.
    osc_carry: Vec<u8>,
}

/// The longest OSC 7501 sequence kept across reads; a longer one is dropped.
const OSC_CARRY_LIMIT: usize = 1024;

/// Reads OSC 7501 (`ESC ] 7501 ; <state> [; <message>] BEL|ST`, or
/// `state=<state>;message=<text>`) from `chunk`, with the unfinished sequence
/// the last chunk ended in, and returns the last report in them. Keeps an
/// unfinished sequence at the end in `carry`. `clear` and `reset` read as
/// `idle`; an unknown state is ignored, as the client does.
pub fn scan_activity(carry: &mut Vec<u8>, chunk: &[u8]) -> Option<(String, Option<String>)> {
    const START: &[u8] = b"\x1b]7501;";
    let mut text = std::mem::take(carry);
    text.extend_from_slice(chunk);
    let mut found = None;
    let mut index = 0;
    while let Some(at) = find(&text[index..], START) {
        let begin = index + at + START.len();
        let Some((end, after)) = text[begin..].iter().enumerate().find_map(|(offset, byte)| {
            if *byte == 0x07 {
                Some((begin + offset, begin + offset + 1))
            } else if *byte == 0x1b && text.get(begin + offset + 1) == Some(&b'\\') {
                Some((begin + offset, begin + offset + 2))
            } else {
                None
            }
        }) else {
            let rest = &text[index + at..];
            if rest.len() <= OSC_CARRY_LIMIT {
                *carry = rest.to_vec();
            }
            return found;
        };
        if let Some(report) = parse_activity(&String::from_utf8_lossy(&text[begin..end])) {
            found = Some(report);
        }
        index = after;
    }
    // A sequence may start in the last few bytes: keep them.
    let tail_from = text.len().saturating_sub(START.len() - 1).max(index);
    let tail = &text[tail_from..];
    if let Some(at) = tail.iter().position(|byte| *byte == 0x1b)
        && START.starts_with(&tail[at..])
    {
        *carry = tail[at..].to_vec();
    }
    found
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn parse_activity(payload: &str) -> Option<(String, Option<String>)> {
    let mut parts = payload.splitn(2, ';');
    let first = parts.next()?.trim();
    let rest = parts.next();
    let (state, message) = match first.strip_prefix("state=") {
        Some(state) => (
            state,
            rest.and_then(|rest| {
                rest.split(';')
                    .find_map(|field| field.strip_prefix("message="))
                    .map(str::to_owned)
            }),
        ),
        None => (first, rest.map(str::to_owned)),
    };
    let state = match state.to_ascii_lowercase().as_str() {
        "clear" | "reset" | "idle" => "idle",
        "working" => "working",
        "blocked" => "blocked",
        "error" => "error",
        "done" => "done",
        _ => return None,
    };
    let message = message.filter(|text| !text.is_empty());
    Some((state.to_owned(), message))
}

impl Shell {
    pub fn spawn(
        workspace: &Workspace,
        config: &Config,
        rows: u16,
        cols: u16,
        extra_env: &[(String, String)],
    ) -> Result<(Self, String)> {
        let mut programs = Vec::new();
        if let Some(program) = &config.terminal.shell {
            programs.push((program.clone(), config.terminal.args.as_slice()));
        }
        if let Ok(program) = env::var("SHELL") {
            programs.push((program, &[]));
        }
        programs.push(("/bin/sh".to_owned(), &[]));
        Self::spawn_programs(workspace, programs, rows, cols, extra_env)
    }

    pub fn spawn_agent(
        workspace: &Workspace,
        agent: &AgentConfig,
        rows: u16,
        cols: u16,
        extra_env: &[(String, String)],
    ) -> Result<(Self, String)> {
        Self::spawn_programs(
            workspace,
            vec![(agent.command.clone(), &agent.args)],
            rows,
            cols,
            extra_env,
        )
        .with_context(|| format!("launch {}", agent.name))
    }

    fn spawn_programs(
        workspace: &Workspace,
        programs: Vec<(String, &[String])>,
        rows: u16,
        cols: u16,
        extra_env: &[(String, String)],
    ) -> Result<(Self, String)> {
        let pair = native_pty_system().openpty(size(rows, cols)?)?;
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let mut child = None;
        let mut programs = programs.into_iter().peekable();
        while let Some((program, args)) = programs.next() {
            let mut command = CommandBuilder::new(&program);
            command.args(args);
            command.cwd(workspace.path());
            command.env("TERM", "xterm-256color");
            for (key, value) in extra_env {
                command.env(key, value);
            }
            // `outpost open`, `run` and `show` reach the window from this terminal.
            let base = extra_env
                .iter()
                .rev()
                .find(|(key, _)| key == "PATH")
                .map(|(_, value)| value.into())
                .or_else(|| env::var_os("PATH"));
            if let Some(path) = crate::cli::terminal_path(base) {
                command.env("PATH", path);
            }
            let has_browser = extra_env.iter().any(|(key, _)| key == "BROWSER")
                || env::var_os("BROWSER").is_some_and(|value| !value.is_empty());
            if !has_browser && let Some(browser) = crate::cli::terminal_browser() {
                command.env("BROWSER", browser);
            }
            match pair.slave.spawn_command(command) {
                Ok(process) => {
                    child = Some((process, program));
                    break;
                }
                Err(error) if programs.peek().is_some() => {
                    eprintln!("cannot start shell {program}: {error:#}")
                }
                Err(error) => return Err(error).with_context(|| format!("start {program}")),
            }
        }
        let (child, program) = child.context("no shell could be started")?;
        drop(pair.slave);

        let output = Arc::new(Mutex::new(Output::default()));
        let buffer = Arc::clone(&output);
        // Extension event handlers hear about this terminal's state and exit.
        let root = workspace.path().to_owned();
        let block = extra_env
            .iter()
            .find(|(key, _)| key == "OUTPOST_BLOCK")
            .map(|(_, value)| value.clone());
        let shell = Self {
            child,
            master: pair.master,
            writer,
            output,
            cwd: workspace.path().to_owned(),
        };
        thread::Builder::new()
            .name("outpost-pty".into())
            .spawn(move || {
                let mut chunk = [0; 8192];
                loop {
                    match reader.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(count) => {
                            let mut output = buffer.lock().unwrap();
                            let excess = (output.bytes.len() + count).saturating_sub(OUTPUT_LIMIT);
                            output.bytes.drain(..excess);
                            output.dropped += excess as u64;
                            output.start += excess as u64;
                            output.bytes.extend(&chunk[..count]);
                            let mut carry = std::mem::take(&mut output.osc_carry);
                            let mut changed = None;
                            if let Some(report) = scan_activity(&mut carry, &chunk[..count]) {
                                if output.activity.as_ref() != Some(&report) {
                                    changed = Some(report.clone());
                                }
                                output.activity = Some(report);
                            }
                            output.osc_carry = carry;
                            drop(output);
                            crate::events::pulse();
                            if let (Some((state, message)), Some(block)) = (changed, &block) {
                                crate::bus::publish(
                                    &root,
                                    "terminal.activity",
                                    serde_json::json!({ "block": block, "state": state, "message": message }),
                                );
                            }
                        }
                        Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                buffer.lock().unwrap().eof = true;
                crate::events::pulse();
                if let Some(block) = &block {
                    crate::bus::publish(&root, "terminal.exit", serde_json::json!({ "block": block }));
                }
            })?;
        Ok((shell, program))
    }

    pub fn write(&mut self, data: &[u8]) -> Result<()> {
        self.writer.write_all(data)?;
        self.writer.flush()?;
        Ok(())
    }

    pub fn read(&mut self) -> Result<Response> {
        // Reap an exited shell even when its terminal remains open.
        self.update_cwd()?;
        let mut output = self.output.lock().unwrap();
        let count = output.bytes.len().min(READ_LIMIT);
        let data = output.bytes.drain(..count).collect();
        output.start += count as u64;
        Ok(Response::TerminalOutput {
            data,
            dropped: mem::take(&mut output.dropped),
            eof: output.eof && output.bytes.is_empty(),
        })
    }

    pub fn read_from(&mut self, offset: u64) -> Result<Response> {
        let cwd = self
            .cwd()?
            .to_str()
            .context("terminal cwd must be UTF-8")?
            .to_owned();
        let output = self.output.lock().unwrap();
        let end = output.start + output.bytes.len() as u64;
        ensure!(offset <= end, "terminal output offset exceeds transcript");
        let start = offset.max(output.start);
        let offset_in_buffer = (start - output.start) as usize;
        let data: Vec<_> = output
            .bytes
            .iter()
            .skip(offset_in_buffer)
            .take(READ_LIMIT)
            .copied()
            .collect();
        let next = start + data.len() as u64;
        Ok(Response::PtyUpdate {
            data,
            offset: next,
            dropped: start - offset,
            eof: output.eof && next == end,
            cwd,
        })
    }

    /// Output from byte `offset` for a stream, without consuming it. `None`
    /// means nothing new: no bytes past `offset`, and no end of file that
    /// the caller has not seen (`eof_seen`).
    pub fn output_since(&self, offset: u64, eof_seen: bool) -> Option<OutputChunk> {
        let output = self.output.lock().unwrap();
        let end = output.start + output.bytes.len() as u64;
        let start = offset.clamp(output.start, end);
        if start == end && (eof_seen || !output.eof) && start == offset {
            return None;
        }
        let data: Vec<u8> = output
            .bytes
            .iter()
            .skip((start - output.start) as usize)
            .take(READ_LIMIT)
            .copied()
            .collect();
        let next = start + data.len() as u64;
        Some(OutputChunk {
            data,
            offset: next,
            dropped: start.saturating_sub(offset),
            eof: output.eof && next == end,
            more: next < end,
        })
    }

    /// The last state the program reported with OSC 7501, and its message.
    pub fn activity(&self) -> Option<(String, Option<String>)> {
        self.output.lock().unwrap().activity.clone()
    }

    /// Whether the PTY closed. Output may still be unread.
    pub fn output_eof(&self) -> bool {
        self.output.lock().unwrap().eof
    }

    /// The byte offset after the newest output.
    pub fn output_end(&self) -> u64 {
        let output = self.output.lock().unwrap();
        output.start + output.bytes.len() as u64
    }

    pub fn resize(&self, rows: u16, cols: u16) -> Result<()> {
        self.master.resize(size(rows, cols)?)
    }

    pub fn process_status(&mut self) -> Result<(PtyStatus, Option<i32>)> {
        let eof = self.output.lock().unwrap().eof;
        let mut status = self.child.try_wait()?;
        // The terminal reaches end of output a moment before the child can be
        // reaped: wait briefly for the exit code instead of reporting none.
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(100);
        while status.is_none() && eof && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(2));
            status = self.child.try_wait()?;
        }
        match status {
            Some(status) => {
                let code = i32::try_from(status.exit_code()).unwrap_or(i32::MAX);
                Ok((PtyStatus::Exited, Some(code)))
            }
            None if eof => Ok((PtyStatus::Exited, None)),
            None => Ok((PtyStatus::Running, None)),
        }
    }

    /// The shell's process id while it runs.
    pub fn pid(&mut self) -> Option<u32> {
        match self.child.try_wait() {
            Ok(None) => self.child.process_id(),
            _ => None,
        }
    }

    pub fn cwd(&mut self) -> Result<&std::path::Path> {
        self.update_cwd()?;
        Ok(&self.cwd)
    }

    fn update_cwd(&mut self) -> Result<()> {
        if self.child.try_wait()?.is_none() {
            #[cfg(target_os = "linux")]
            if let Some(pid) = self.child.process_id()
                && let Ok(path) = fs::read_link(format!("/proc/{pid}/cwd"))
            {
                self.cwd = path;
            }
            #[cfg(target_os = "macos")]
            if let Some(pid) = self.child.process_id()
                && let Ok(told) = std::process::Command::new("lsof").args(["-a", "-d", "cwd", "-Fn", "-p", &pid.to_string()]).output()
                && let Some(path) = String::from_utf8_lossy(&told.stdout).lines().find_map(|line| line.strip_prefix('n'))
            {
                self.cwd = path.into();
            }
        }
        Ok(())
    }
}

impl Drop for Shell {
    fn drop(&mut self) {
        // portable-pty signals a raw PID on Unix, so skip an already reaped child.
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn size(rows: u16, cols: u16) -> Result<PtySize> {
    ensure!(rows > 0 && cols > 0, "terminal dimensions must be nonzero");
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

#[cfg(test)]
mod activity_tests {
    use super::scan_activity;

    #[test]
    fn reads_the_last_report_and_carries_a_split_one() {
        let mut carry = Vec::new();
        let found = scan_activity(
            &mut carry,
            b"a\x1b]7501;working\x07b\x1b]7501;blocked;Allow rm?\x1b\\c\x1b]7501;sleepy\x07",
        );
        assert_eq!(found, Some(("blocked".into(), Some("Allow rm?".into()))));
        assert!(carry.is_empty());
        assert_eq!(scan_activity(&mut carry, b"out\x1b]75"), None);
        assert_eq!(carry, b"\x1b]75");
        assert_eq!(
            scan_activity(&mut carry, b"01;state=done;message=All pass\x07"),
            Some(("done".into(), Some("All pass".into())))
        );
        assert_eq!(
            scan_activity(&mut carry, b"x\x1b]7501;clear\x07"),
            Some(("idle".into(), None))
        );
        assert_eq!(scan_activity(&mut carry, b"\x1b]7501;working"), None);
        assert_eq!(
            scan_activity(&mut carry, b"\x07"),
            Some(("working".into(), None))
        );
    }
}
