//! Shared launcher arguments and synchronous daemon client.

pub mod devcontainer;
pub mod remote;
pub mod remotes;
pub mod update;

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{ClientCommand, Entry, Request, Response, VERSION, read_frame, write_frame};
use std::env;
use std::fmt;
use std::io::{BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug)]
pub enum RequestError {
    Daemon(String),
    Transport(anyhow::Error),
}

impl fmt::Display for RequestError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Daemon(message) => f.write_str(message),
            Self::Transport(error) => write!(f, "{error:#}"),
        }
    }
}

impl std::error::Error for RequestError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Daemon(_) => None,
            Self::Transport(error) => Some(error.as_ref()),
        }
    }
}

pub fn is_transport_error(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref::<RequestError>(),
        Some(RequestError::Transport(_))
    )
}

pub fn describe_request_error(error: anyhow::Error) -> (bool, String) {
    (is_transport_error(&error), format!("{error:#}"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DaemonStatusInfo {
    pub pid: u32,
    pub version: String,
    pub protocol_version: u32,
    pub uptime_secs: u64,
    pub active_sessions: u32,
    pub config_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientCommandState {
    pub done: bool,
    pub claimed: bool,
    pub result: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Local(PathBuf),
    Ssh { host: String, path: String },
}

impl Target {
    pub fn parse(value: &str) -> Result<Self> {
        // Explicit relative paths also let Unix users open names containing colons.
        let drive_path = value.as_bytes().get(1) == Some(&b':')
            && value
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
            && (cfg!(windows) || value.as_bytes().get(2) == Some(&b'\\'));
        if drive_path || value.starts_with(['/', '.', '~', '\\']) {
            return Ok(Self::Local(PathBuf::from(value)));
        }
        match remote_parts(value) {
            Some((host, path)) => Self::ssh(host, path.to_owned()),
            None => Ok(Self::Local(PathBuf::from(value))),
        }
    }

    fn ssh(host: &str, path: String) -> Result<Self> {
        ensure!(
            !host.is_empty()
                && !host.starts_with('-')
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"@._-[]:%".contains(&b)),
            "invalid SSH destination"
        );
        Ok(Self::Ssh {
            host: host.into(),
            path: if path.is_empty() { ".".into() } else { path },
        })
    }

    pub fn from_env_explicit() -> Result<Option<Self>> {
        let root = env::var("OUTPOST_ROOT").ok().filter(|v| !v.is_empty());
        let host = env::var("OUTPOST_HOST").ok().filter(|v| !v.is_empty());
        if root.is_none() && host.is_none() {
            return Ok(None);
        }
        let path = root.unwrap_or_else(|| ".".into());
        match host {
            Some(host) => Self::ssh(&host, path).map(Some),
            None => Ok(Some(Self::Local(PathBuf::from(path)))),
        }
    }

    pub fn from_env() -> Result<Self> {
        let path = env::var("OUTPOST_ROOT").unwrap_or_else(|_| ".".into());
        match env::var("OUTPOST_HOST") {
            Ok(host) if !host.is_empty() => Self::ssh(&host, path),
            _ => Ok(Self::Local(PathBuf::from(path))),
        }
    }

    pub fn from_arguments(args: &[String]) -> Result<Self> {
        let target = match args {
            [] => Self::Local(PathBuf::from(".")),
            [path] if path != "ssh" && !path.starts_with('-') => Self::parse(path)?,
            [command, remote] if command == "ssh" => {
                if let Some((host, path)) = remote_parts(remote) {
                    Self::ssh(host, path.to_owned())?
                } else {
                    remotes::lookup(&remotes::load()?, remote)?
                }
            }
            _ => bail!(
                "usage: outpost [--list] [[user@host:]path] or outpost [--list] ssh <[user@]host:path | name>"
            ),
        };
        target.absolute()
    }

    pub fn daemon_target_from_arguments(args: &[String]) -> Result<Option<String>> {
        Self::daemon_target_from_arguments_for("reload", args)
    }

    pub fn daemon_target_from_arguments_for(
        command: &str,
        args: &[String],
    ) -> Result<Option<String>> {
        match args {
            [] => Ok(None),
            [sub, remote] if sub == "ssh" => {
                if let Some((host, _)) = remote_parts(remote) {
                    Ok(Some(Self::ssh(host, ".".into())?.into_host()?))
                } else if let Ok(Target::Ssh { host, .. }) =
                    remotes::lookup(&remotes::load()?, remote)
                {
                    Ok(Some(host))
                } else {
                    Ok(Some(Self::ssh(remote, ".".into())?.into_host()?))
                }
            }
            [target] if !target.starts_with('-') => {
                if let Some((host, _)) = remote_parts(target) {
                    Ok(Some(Self::ssh(host, ".".into())?.into_host()?))
                } else {
                    Ok(Some(Self::ssh(target, ".".into())?.into_host()?))
                }
            }
            _ => bail!("usage: outpost {command} [ssh <[user@]host[:path] | name> | [user@]host]"),
        }
    }

    fn into_host(self) -> Result<String> {
        match self {
            Self::Ssh { host, .. } => Ok(host),
            Self::Local(_) => bail!("expected an SSH host"),
        }
    }

    pub fn absolute(self) -> Result<Self> {
        let Self::Local(path) = self else {
            return Ok(self);
        };
        let path = if let Ok(suffix) = path.strip_prefix("~") {
            let home = env::var_os("HOME").context("HOME is required to expand ~")?;
            PathBuf::from(home).join(suffix)
        } else if path.is_absolute() {
            path
        } else {
            env::current_dir()?.join(path)
        };
        Ok(Self::Local(path))
    }
}

fn remote_parts(value: &str) -> Option<(&str, &str)> {
    let first_colon = value.find(':')?;
    let delimiter = match value[..first_colon].find('[') {
        Some(open) => value[open..].find("]:")? + open + 1,
        None => first_colon,
    };
    let (host, path) = value.split_at(delimiter);
    (!host.contains(['/', '\\'])).then_some((host, &path[1..]))
}

fn ssh_destination(host: &str) -> String {
    let (prefix, address) = host
        .rsplit_once('@')
        .map_or(("", host), |(user, addr)| (&host[..user.len() + 1], addr));
    let address = address
        .strip_prefix('[')
        .and_then(|addr| addr.strip_suffix(']'))
        .unwrap_or(address);
    format!("{prefix}{address}")
}

pub struct Client {
    input: BufReader<Box<dyn Read + Send>>,
    output: Box<dyn Write + Send>,
    ssh: Option<Child>,
    root: String,
}

impl Client {
    pub fn connect(target: Target) -> Result<Self> {
        let target = target.absolute()?;
        let (mut client, path) = match &target {
            Target::Local(path) => (
                Self::local()?,
                path.to_str().context("workspace path must be UTF-8")?,
            ),
            Target::Ssh { host, path } => (Self::ssh(host)?, path.as_str()),
        };
        client.handshake(&target)?;
        let Response::Opened { root } = client.request(Request::Open { path: path.into() })? else {
            bail!("unexpected workspace response")
        };
        client.root = root;
        Ok(client)
    }

    #[cfg(unix)]
    pub fn try_connect_existing_local() -> Result<Option<Self>> {
        let socket = outpost_protocol::local::runtime_dir()
            .context("resolve outpostd runtime directory")?
            .join("outpostd.sock");
        Self::try_connect_existing_socket(&socket)
    }

    #[cfg(unix)]
    pub fn connect_existing_local() -> Result<Self> {
        Self::try_connect_existing_local()?.context("outpostd is not running")
    }

    #[cfg(unix)]
    fn try_connect_existing_socket(socket: &std::path::Path) -> Result<Option<Self>> {
        let stream = match std::os::unix::net::UnixStream::connect(socket) {
            Ok(stream) => stream,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(error).context("connect to running outpostd"),
        };
        let mut client = Self::new(stream.try_clone()?, stream, None);
        client.handshake(&Target::Local(PathBuf::from(".")))?;
        Ok(Some(client))
    }

    #[cfg(all(unix, test))]
    fn connect_existing_socket(socket: &std::path::Path) -> Result<Self> {
        Self::try_connect_existing_socket(socket)?.context("outpostd is not running")
    }

    #[cfg(not(unix))]
    pub fn try_connect_existing_local() -> Result<Option<Self>> {
        bail!("local daemons require a Unix host; pass ssh <[user@]host | name>")
    }

    #[cfg(not(unix))]
    pub fn connect_existing_local() -> Result<Self> {
        bail!("local daemons require a Unix host; pass ssh <[user@]host | name>")
    }

    pub fn connect_daemon_local() -> Result<Self> {
        let mut client = Self::local()?;
        client.handshake(&Target::Local(PathBuf::from(".")))?;
        Ok(client)
    }

    pub fn connect_daemon_ssh(host: &str) -> Result<Self> {
        let mut client = Self::ssh(host)?;
        client.handshake(&Target::Ssh {
            host: host.into(),
            path: ".".into(),
        })?;
        Ok(client)
    }

    fn handshake(&mut self, target: &Target) -> Result<()> {
        let hello = self
            .request(Request::Hello { version: VERSION })
            .with_context(|| match target {
                Target::Local(_) => "handshake with local outpostd".to_owned(),
                Target::Ssh { host, .. } => {
                    format!("handshake with outpostd over SSH to {host}")
                }
            })?;
        let Response::Hello { version } = hello else {
            bail!("unexpected handshake response")
        };
        ensure!(
            version == VERSION,
            "outpostd protocol version {version} does not match client version {VERSION}"
        );
        Ok(())
    }

    fn new(
        input: impl Read + Send + 'static,
        output: impl Write + Send + 'static,
        ssh: Option<Child>,
    ) -> Self {
        Self {
            input: BufReader::new(Box::new(input)),
            output: Box::new(output),
            ssh,
            root: String::new(),
        }
    }

    #[cfg(unix)]
    fn local() -> Result<Self> {
        let daemon = env::var_os("OUTPOST_DAEMON")
            .or_else(|| {
                let sibling = env::current_exe().ok()?.with_file_name("outpostd");
                sibling.is_file().then(|| sibling.into_os_string())
            })
            .unwrap_or_else(|| "outpostd".into());
        let stream = outpost_protocol::local::connect_or_start(&daemon).context(
            "connect to or start outpostd (build it alongside outpost or set OUTPOST_DAEMON)",
        )?;
        Ok(Self::new(stream.try_clone()?, stream, None))
    }

    #[cfg(not(unix))]
    fn local() -> Result<Self> {
        bail!(
            "local workspaces require a Unix daemon; use outpost ssh [user@]host:path from Windows"
        )
    }

    fn ssh(host: &str) -> Result<Self> {
        let mut command = Command::new("ssh");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let destination = ssh_destination(host);
        let mut child = command
            .args([
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "--",
                &destination,
                r#"sh -c 'if [ -x "$HOME/.local/share/outpost/bin/outpostd" ]; then exec "$HOME/.local/share/outpost/bin/outpostd" --stdio; else exec outpostd --stdio; fi'"#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context("launch OpenSSH client")?;
        let input = child.stdout.take().unwrap();
        let output = child.stdin.take().unwrap();
        Ok(Self::new(input, output, Some(child)))
    }

    pub fn root(&self) -> &str {
        &self.root
    }

    pub fn list(&mut self, path: &str) -> Result<Vec<Entry>> {
        match self.request(Request::List { path: path.into() })? {
            Response::Listed { entries } => Ok(entries),
            _ => bail!("unexpected directory response"),
        }
    }

    pub fn read(&mut self, path: &str) -> Result<String> {
        match self.request(Request::Read { path: path.into() })? {
            Response::File { text } => Ok(text),
            _ => bail!("unexpected file response"),
        }
    }

    pub fn reload_daemon(&mut self) -> Result<Option<String>> {
        match self.request(Request::DaemonReload)? {
            Response::DaemonConfig { path, .. } => Ok(path),
            _ => bail!("unexpected daemon configuration response"),
        }
    }

    pub fn daemon_status(&mut self) -> Result<DaemonStatusInfo> {
        match self.request(Request::DaemonStatus)? {
            Response::DaemonStatus {
                pid,
                version,
                protocol_version,
                uptime_secs,
                active_sessions,
                config_path,
            } => Ok(DaemonStatusInfo {
                pid,
                version,
                protocol_version,
                uptime_secs,
                active_sessions,
                config_path,
            }),
            _ => bail!("unexpected daemon status response"),
        }
    }

    pub fn stop_daemon(&mut self) -> Result<()> {
        match self.request(Request::DaemonStop)? {
            Response::Ok => Ok(()),
            _ => bail!("unexpected daemon stop response"),
        }
    }

    pub fn post_client_command(
        &mut self,
        root: Option<String>,
        command: ClientCommand,
    ) -> Result<u64> {
        match self.request(Request::ClientCommandPost { root, command })? {
            Response::ClientCommandQueued { id } => Ok(id),
            _ => bail!("unexpected client command response"),
        }
    }

    pub fn client_command_status(&mut self, id: u64) -> Result<ClientCommandState> {
        match self.request(Request::ClientCommandStatus { id })? {
            Response::ClientCommandState {
                done,
                claimed,
                result,
            } => Ok(ClientCommandState {
                done,
                claimed,
                result,
            }),
            _ => bail!("unexpected client command response"),
        }
    }

    pub fn request(&mut self, request: Request) -> Result<Response> {
        write_frame(&mut self.output, &request)
            .map_err(|error| RequestError::Transport(error.into()))?;
        let response = read_frame(&mut self.input)
            .map_err(|error| RequestError::Transport(error.into()))?
            .ok_or_else(|| {
                RequestError::Transport(anyhow::anyhow!("outpostd closed the connection"))
            })?;
        match response {
            Response::Error { message } => Err(RequestError::Daemon(message).into()),
            response => Ok(response),
        }
    }
}

#[cfg(unix)]
pub fn stop_local_daemon() -> Result<bool> {
    let Some(mut client) = Client::try_connect_existing_local()? else {
        return Ok(false);
    };
    client.stop_daemon()?;
    drop(client);
    outpost_protocol::local::wait_until_stopped().context("wait for outpostd to stop")?;
    Ok(true)
}

#[cfg(not(unix))]
pub fn stop_local_daemon() -> Result<bool> {
    bail!("local daemons require a Unix host; pass ssh <[user@]host | name>")
}

#[cfg(unix)]
pub fn restart_local_daemon() -> Result<DaemonStatusInfo> {
    let _ = stop_local_daemon()?;
    let mut client = Client::connect_daemon_local()?;
    client.daemon_status()
}

#[cfg(not(unix))]
pub fn restart_local_daemon() -> Result<DaemonStatusInfo> {
    bail!("local daemons require a Unix host; pass ssh <[user@]host | name>")
}

pub fn stop_ssh_daemon(host: &str) -> Result<bool> {
    if remote::running(host)
        .with_context(|| format!("inspect outpostd on {host}"))?
        .is_none()
    {
        return Ok(false);
    }
    let mut client = Client::connect_daemon_ssh(host)?;
    client.stop_daemon()?;
    drop(client);
    let deadline = Instant::now() + Duration::from_secs(5);
    while remote::running(host)
        .with_context(|| format!("inspect outpostd on {host}"))?
        .is_some()
    {
        ensure!(
            Instant::now() < deadline,
            "timed out waiting for outpostd on {host} to stop"
        );
        thread::sleep(Duration::from_millis(50));
    }
    Ok(true)
}

pub fn restart_ssh_daemon(host: &str) -> Result<DaemonStatusInfo> {
    let _ = stop_ssh_daemon(host)?;
    let mut client = Client::connect_daemon_ssh(host)?;
    client.daemon_status()
}

impl Drop for Client {
    fn drop(&mut self) {
        if let Some(child) = &mut self.ssh {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_paths_without_touching_the_remote_path() {
        assert_eq!(
            Target::parse("dev@lab:~/my project").unwrap(),
            Target::Ssh {
                host: "dev@lab".into(),
                path: "~/my project".into()
            }
        );
        assert_eq!(
            Target::parse("dev@[::1]:/src").unwrap(),
            Target::Ssh {
                host: "dev@[::1]".into(),
                path: "/src".into()
            }
        );
        assert_eq!(
            Target::parse("lab:").unwrap(),
            Target::Ssh {
                host: "lab".into(),
                path: ".".into()
            }
        );
        assert_eq!(
            Target::parse("./notes:today").unwrap(),
            Target::Local("./notes:today".into())
        );
        assert_eq!(
            Target::parse("C:\\project").unwrap(),
            Target::Local("C:\\project".into())
        );
        assert_eq!(
            Target::parse("lab:src/[dir]:file").unwrap(),
            Target::Ssh {
                host: "lab".into(),
                path: "src/[dir]:file".into()
            }
        );
        assert_eq!(ssh_destination("dev@[::1]"), "dev@::1");
        assert_eq!(
            Target::from_arguments(&["ssh".into(), "a:/src".into()]).unwrap(),
            Target::Ssh {
                host: "a".into(),
                path: "/src".into()
            }
        );
        assert!(Target::parse("-oProxyCommand:foo").is_err());
        assert!(Target::from_arguments(&["ssh".into(), "./local".into()]).is_err());
        assert_eq!(Target::daemon_target_from_arguments(&[]).unwrap(), None);
        assert_eq!(
            Target::daemon_target_from_arguments(&["ssh".into(), "dev@lab:/src".into()]).unwrap(),
            Some("dev@lab".into())
        );
        assert_eq!(
            Target::daemon_target_from_arguments(&["ssh".into(), "dev@lab".into()]).unwrap(),
            Some("dev@lab".into())
        );
        assert!(Target::daemon_target_from_arguments(&["ssh".into(), "-bad".into()]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn connect_existing_socket_errors_when_absent_and_reloads_when_listening() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("outpost-cli-test-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("outpostd.sock");
        assert!(
            Client::connect_existing_socket(&socket)
                .err()
                .unwrap()
                .to_string()
                .contains("not running")
        );

        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(Request::Hello { version: VERSION })
            );
            write_frame(&mut stream, &Response::Hello { version: VERSION }).unwrap();
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(Request::DaemonReload)
            );
            write_frame(
                &mut stream,
                &Response::DaemonConfig {
                    path: Some("/tmp/config.json".into()),
                    json: "{}".into(),
                },
            )
            .unwrap();
        });

        let mut client = Client::connect_existing_socket(&socket).unwrap();
        assert_eq!(
            client.reload_daemon().unwrap().as_deref(),
            Some("/tmp/config.json")
        );
        handle.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn distinguishes_daemon_errors_from_transport_drops() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("outpost-err-test-{}-{unique}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let socket = dir.join("outpostd.sock");

        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(Request::Hello { version: VERSION })
            );
            write_frame(&mut stream, &Response::Hello { version: VERSION }).unwrap();
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(Request::DaemonStatus)
            );
            write_frame(
                &mut stream,
                &Response::Error {
                    message: "daemon application error".into(),
                },
            )
            .unwrap();
            assert_eq!(
                read_frame(&mut stream).unwrap(),
                Some(Request::DaemonStatus)
            );
            // Drop socket without replying to simulate transport drop / EOF.
            drop(stream);
        });

        let mut client = Client::connect_existing_socket(&socket).unwrap();
        let daemon_err = client.request(Request::DaemonStatus).unwrap_err();
        assert!(!is_transport_error(&daemon_err));
        assert_eq!(daemon_err.to_string(), "daemon application error");

        let transport_err = client.request(Request::DaemonStatus).unwrap_err();
        assert!(is_transport_error(&transport_err));

        handle.join().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
