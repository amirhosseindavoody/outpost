//! `outpostd open | run | show | block | api | layout`: the window and block commands of `outpost`, for hosts that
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
        _ => return None,
    })
}

fn open(args: &[String]) -> Result<()> {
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

fn absolute_path(path: &Path) -> Result<PathBuf> {
    if let Ok(canonical) = fs::canonicalize(path) {
        return Ok(canonical);
    }
    std::path::absolute(path).with_context(|| format!("resolve {}", path.display()))
}

struct Daemon(UnixStream);

impl Daemon {
    /// The running daemon of this user. It does not start one: a window needs one already.
    fn connect() -> Result<Self> {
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

    fn request(&mut self, request: Request) -> Result<Response> {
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
    let script = format!(
        "#!/bin/sh\nexec {} \"$@\"\n",
        shell_quote(&exe.to_string_lossy())
    );
    let temp = dir.join(format!(".outpost.{}", std::process::id()));
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o700)
            .open(&temp)
            .with_context(|| format!("create {}", temp.display()))?;
        file.write_all(script.as_bytes())?;
    }
    fs::rename(&temp, dir.join("outpost"))?;
    let _ = SHIM_DIR.set(dir);
    Ok(())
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
