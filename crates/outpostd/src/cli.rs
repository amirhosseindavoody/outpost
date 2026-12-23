//! `outpostd open | run | show | block | api | layout | events`: the window and block commands of `outpost`, for hosts that
//! have only the daemon (a host the Windows client or an SSH connection set up).
//! Terminals the daemon starts find them as `outpost` on PATH.

use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{
    ClientCommand, Request, Response, VERSION, local, read_frame, window, write_frame,
};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};

/// Runs `outpostd <subcommand> <args>` when it is a window command.
pub fn run(subcommand: &str, args: &[String]) -> Option<Result<()>> {
    Some(match subcommand {
        "open" => open(args),
        "run" => run_action(args),
        "show" => show(args),
        "block" | "api" | "layout" => blocks(subcommand, args),
        "events" => events(args),
        "__skill" | "__session-start" => {
            print!(
                "{}",
                outpost_protocol::agentguide::internal(subcommand).unwrap_or_default()
            );
            Ok(())
        }
        _ => return None,
    })
}

fn open(args: &[String]) -> Result<()> {
    if let Some(url) = window::parse_open_url(args) {
        Daemon::connect()?.post(ClientCommand::OpenUrl { url })?;
        return Ok(());
    }
    let request = window::parse_open(args).map_err(|usage| anyhow!(usage))?;
    let path = absolute_path(Path::new(&request.path))?;
    let path = path.to_str().context("path must be UTF-8")?.to_owned();
    let mut daemon = Daemon::connect()?;
    let id = daemon.post(request.command(path))?;
    if request.wait {
        daemon.wait_until_done(id)?;
    }
    Ok(())
}

fn run_action(args: &[String]) -> Result<()> {
    let action = window::parse_run(args).map_err(|usage| anyhow!(usage))?;
    Daemon::connect()?.post(ClientCommand::RunAction { action })?;
    Ok(())
}

fn show(args: &[String]) -> Result<()> {
    let title = window::parse_show_title(args).map_err(|usage| anyhow!(usage))?;
    let mut text = String::new();
    io::stdin().read_to_string(&mut text)?;
    ensure!(
        text.len() <= outpost_protocol::MAX_CLIENT_SHOW_TEXT,
        "buffer text must be at most 1 MiB"
    );
    Daemon::connect()?.post(ClientCommand::ShowBuffer { title, text })?;
    Ok(())
}

/// `outpost block | api | layout` in the workspace a terminal runs in
/// (`OUTPOST_ROOT`), or the current folder.
fn blocks(command: &str, args: &[String]) -> Result<()> {
    let root = match std::env::var("OUTPOST_ROOT") {
        Ok(root) if !root.is_empty() => PathBuf::from(root),
        _ => std::env::current_dir()?,
    };
    let mut daemon = Daemon::connect()?;
    let path = absolute_path(&root)?
        .to_str()
        .context("path must be UTF-8")?
        .to_owned();
    daemon.request(Request::Open { path })?;
    let output = outpost_protocol::blockcli::run(command, args, &mut |request| {
        daemon
            .request(request)
            .map_err(|error| format!("{error:#}"))
    })
    .map_err(|message| anyhow!(message))?;
    println!("{output}");
    Ok(())
}

/// `outpost events`: the workspace's daemon events as JSON lines, one per
/// event, so a script can react to terminals, agent sessions and language
/// servers without polling. `--pty <id>` also follows that terminal's
/// output, as `pty_output` lines with the text in `text`. `--topic` follows
/// the workspace's bus instead (file.saved, agent.status, ...).
fn events(args: &[String]) -> Result<()> {
    if args.iter().any(|arg| arg == "-h" || arg == "--help") {
        println!("{}", outpost_protocol::blockcli::EVENTS_USAGE);
        return Ok(());
    }
    let parsed = outpost_protocol::blockcli::parse_events_args(args).map_err(|usage| anyhow!(usage))?;
    let root = match std::env::var("OUTPOST_ROOT") {
        Ok(root) if !root.is_empty() => PathBuf::from(root),
        _ => std::env::current_dir()?,
    };
    let mut daemon = Daemon::connect()?;
    let path = absolute_path(&root)?
        .to_str()
        .context("path must be UTF-8")?
        .to_owned();
    daemon.request(Request::Open { path })?;
    let stdout = io::stdout();
    if !parsed.topics.is_empty() {
        return outpost_protocol::blockcli::follow_topics(
            parsed.topics,
            parsed.after,
            &mut |request| daemon.request(request).map_err(|error| format!("{error:#}")),
            &mut |line| {
                use std::io::Write;
                let mut out = stdout.lock();
                writeln!(out, "{line}").and_then(|()| out.flush()).is_ok()
            },
        )
        .map_err(|message| anyhow!(message));
    }
    let Response::StreamSubscribed = daemon.request(Request::StreamSubscribe)? else {
        bail!("unexpected subscribe response");
    };
    for id in parsed.ptys {
        write_frame(&mut daemon.0, &Request::StreamPtyAttach { id, offset: 0 })?;
    }
    loop {
        let Some(response) = read_frame::<Response>(&mut daemon.0)? else {
            return Ok(());
        };
        let Response::StreamEvent { event } = response else {
            continue;
        };
        let line = outpost_protocol::blockcli::event_line(&event)?;
        use std::io::Write;
        let mut out = stdout.lock();
        if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
            // The reader went away (`outpost events | head`).
            return Ok(());
        }
    }
}

fn absolute_path(path: &Path) -> Result<PathBuf> {
    if let Ok(canonical) = fs::canonicalize(path) {
        return Ok(canonical);
    }
    std::path::absolute(path).with_context(|| format!("resolve {}", path.display()))
}

pub(crate) struct Daemon(UnixStream);

impl Daemon {
    /// The running daemon of this user. It does not start one: a window needs one already.
    pub(crate) fn connect() -> Result<Self> {
        let socket = local::runtime_dir()
            .context("resolve outpostd runtime directory")?
            .join("outpostd.sock");
        let stream = UnixStream::connect(&socket)
            .context("outpostd is not running: open this host in outpost first")?;
        let mut daemon = Self(stream);
        let Response::Hello { version } = daemon.request(Request::Hello { version: VERSION })?
        else {
            bail!("unexpected handshake response");
        };
        ensure!(
            version == VERSION,
            "outpostd protocol version {version} does not match client version {VERSION}"
        );
        Ok(daemon)
    }

    pub(crate) fn request(&mut self, request: Request) -> Result<Response> {
        write_frame(&mut self.0, &request)?;
        match read_frame(&mut self.0)?.context("outpostd closed the connection")? {
            Response::Error { message } => bail!(message),
            response => Ok(response),
        }
    }

    fn post(&mut self, command: ClientCommand) -> Result<u64> {
        match self.request(Request::ClientCommandPost {
            root: None,
            command,
        })? {
            Response::ClientCommandQueued { id } => Ok(id),
            _ => bail!("unexpected client command response"),
        }
    }

    /// `open --wait`: until the window closes the tab. Gives up when no window claims it.
    fn wait_until_done(&mut self, id: u64) -> Result<()> {
        let started = Instant::now();
        loop {
            let Response::ClientCommandState { done, claimed, .. } =
                self.request(Request::ClientCommandStatus { id })?
            else {
                bail!("unexpected client command response");
            };
            if done {
                return Ok(());
            }
            if !claimed && started.elapsed() >= Duration::from_secs(10) {
                bail!("No outpost window claimed the file");
            }
            thread::sleep(Duration::from_millis(200));
        }
    }
}

static SHIM_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Writes `<runtime>/cli/outpost`, a script that runs this daemon's window commands, and
/// remembers its folder for `terminal_path`. Called once when the daemon starts listening.
pub fn install_shim(runtime: &Path) -> Result<()> {
    let exe = std::env::current_exe().context("locate outpostd")?;
    let dir = runtime.join("cli");
    match fs::create_dir(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error).with_context(|| format!("create {}", dir.display())),
    }
    let meta = fs::symlink_metadata(&dir)?;
    ensure!(meta.is_dir(), "{} must be a directory", dir.display());
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    let exe = shell_quote(&exe.to_string_lossy());
    write_script(&dir, "outpost", &format!("#!/bin/sh\nexec {exe} \"$@\"\n"))?;
    // `$BROWSER` for terminals: a program that opens a web link (an OAuth
    // sign-in, docs) asks the window to open it in the computer's browser.
    write_script(
        &dir,
        "outpost-browser",
        &format!("#!/bin/sh\nexec {exe} open \"$1\"\n"),
    )?;
    let _ = SHIM_DIR.set(dir);
    Ok(())
}

fn write_script(dir: &Path, name: &str, script: &str) -> Result<()> {
    use std::io::Write;
    let temp = dir.join(format!(".{name}.{}", std::process::id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o700)
        .open(&temp)
        .with_context(|| format!("create {}", temp.display()))?;
    file.write_all(script.as_bytes())?;
    drop(file);
    fs::rename(&temp, dir.join(name))?;
    Ok(())
}

/// `$BROWSER` for a terminal that has none: the script that hands a link to the window.
pub fn terminal_browser() -> Option<PathBuf> {
    SHIM_DIR.get().map(|dir| dir.join("outpost-browser"))
}

/// PATH for a terminal: `base` with the `outpost` script's folder last, so an installed
/// `outpost` still comes first.
pub fn terminal_path(base: Option<OsString>) -> Option<OsString> {
    let dir = SHIM_DIR.get()?;
    let mut path = base.unwrap_or_default();
    if !path.is_empty() {
        path.push(":");
    }
    path.push(dir.as_os_str());
    Some(path)
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_a_path_for_sh() {
        assert_eq!(shell_quote("/a b/outpostd"), "'/a b/outpostd'");
        assert_eq!(shell_quote("/it's/outpostd"), "'/it'\\''s/outpostd'");
    }
}
