//! Shared launcher arguments and synchronous daemon client.

pub mod remote;
pub mod remotes;

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{Entry, Request, Response, VERSION, read_frame, write_frame};
use std::env;
use std::io::{BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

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
        match args {
            [] => Ok(None),
            [command, remote] if command == "ssh" => {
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
            _ => bail!("usage: outpost reload [ssh <[user@]host[:path] | name> | [user@]host]"),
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
    pub fn connect_existing_local() -> Result<Self> {
        let socket = outpost_protocol::local::runtime_dir()
            .context("resolve outpostd runtime directory")?
            .join("outpostd.sock");
        Self::connect_existing_socket(&socket)
    }

    #[cfg(unix)]
    fn connect_existing_socket(socket: &std::path::Path) -> Result<Self> {
        let stream = match std::os::unix::net::UnixStream::connect(socket) {
            Ok(stream) => stream,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
                ) =>
            {
                bail!("outpostd is not running");
            }
            Err(error) => return Err(error).context("connect to running outpostd"),
        };
        let mut client = Self::new(stream.try_clone()?, stream, None);
        client.handshake(&Target::Local(PathBuf::from(".")))?;
        Ok(client)
    }

    #[cfg(not(unix))]
    pub fn connect_existing_local() -> Result<Self> {
        bail!("local daemons require a Unix host; pass ssh <[user@]host | name>")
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

    pub fn request(&mut self, request: Request) -> Result<Response> {
        write_frame(&mut self.output, &request)?;
        match read_frame(&mut self.input)?.context("outpostd closed the connection")? {
            Response::Error { message } => bail!("{message}"),
            response => Ok(response),
        }
    }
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
        let dir = std::env::temp_dir().join(format!("outpost-cli-test-{}-{unique}", std::process::id()));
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
            assert_eq!(read_frame(&mut stream).unwrap(), Some(Request::DaemonReload));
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
}
