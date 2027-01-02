//! Shared launcher arguments and synchronous daemon client.

pub mod ask;
pub mod desktop;
pub mod devcontainer;
pub mod hosts;
pub mod machine;
pub mod pipeline;
#[cfg(all(test, unix))]
#[path = "../../outpostd/tests/support/program.rs"]
mod program;
pub mod portable;
pub mod release;
pub mod remote;
pub mod remotes;
pub mod update;
mod windows_host;

/// The release version shared by the client, the daemon and the Windows app.
pub const RELEASE: &str = env!("CARGO_PKG_VERSION");

use anyhow::{Context, Result, bail, ensure};
use machine::Place;
use outpost_protocol::mux::Channel;
use outpost_protocol::{
    ClientCommand, Entry, PackageInfo, Request, Response, StreamEvent, VERSION, read_frame,
    write_frame,
};
use std::env;
use std::fmt;
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::path::PathBuf;
use std::process::{Command, ExitStatus};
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

/// A daemon of another version, whose protocol is not this program's. It tells
/// its protocol and answers nothing else, so it can't be asked to stop either.
#[derive(Debug)]
pub struct OtherProtocol(u32);

impl fmt::Display for OtherProtocol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "outpostd protocol version {} does not match client version {VERSION}", self.0)
    }
}

impl std::error::Error for OtherProtocol {}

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

/// The folder of a host that was named without one.
const HOME: &str = "~";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Local(PathBuf),
    Ssh {
        host: String,
        path: String,
    },
    /// `path` is the workspace folder inside the container.
    Container {
        container: String,
        path: String,
    },
}

impl Target {
    pub fn parse(value: &str) -> Result<Self> {
        if let Some(rest) = value.strip_prefix("container:") {
            let Some((name, path)) = rest.split_once(':') else {
                bail!("container target must use container:<name>:<path>");
            };
            return Self::container(name, path);
        }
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
            // `user@host` alone, unless a file has that name.
            None if value.contains('@') && !Path::new(value).exists() => {
                Ok(Self::ssh(value, HOME.into()).unwrap_or_else(|_| Self::Local(PathBuf::from(value))))
            }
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

    fn container(name: &str, path: &str) -> Result<Self> {
        validate_container_name(name)?;
        ensure!(!path.contains('\0'), "container path contains a NUL byte");
        Ok(Self::Container {
            container: name.to_owned(),
            path: if path.is_empty() {
                ".".into()
            } else {
                path.to_owned()
            },
        })
    }

    pub fn from_env_explicit() -> Result<Option<Self>> {
        let root = env::var("OUTPOST_ROOT").ok().filter(|v| !v.is_empty());
        let host = env::var("OUTPOST_HOST").ok().filter(|v| !v.is_empty());
        let container = env::var("OUTPOST_CONTAINER")
            .ok()
            .filter(|value| !value.is_empty());
        if root.is_none() && host.is_none() && container.is_none() {
            return Ok(None);
        }
        let path = root.unwrap_or_else(|| ".".into());
        if let Some(container) = container {
            return Self::container(&container, &path).map(Some);
        }
        match host {
            Some(host) => Self::ssh(&host, path).map(Some),
            None => Ok(Some(Self::Local(PathBuf::from(path)))),
        }
    }

    pub fn from_env() -> Result<Self> {
        let path = env::var("OUTPOST_ROOT").unwrap_or_else(|_| ".".into());
        if let Ok(container) = env::var("OUTPOST_CONTAINER")
            && !container.is_empty()
        {
            return Self::container(&container, &path);
        }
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
                    let remotes = remotes::load()?;
                    if remotes.contains_key(remote) {
                        remotes::lookup(&remotes, remote)?
                    } else {
                        Self::ssh(remote, HOME.into())?
                    }
                }
            }
            _ => bail!(
                "usage: outpost [--list] [[user@host:]path] or outpost [--list] ssh <[user@]host[:path] | name>"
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
            Self::Local(_) | Self::Container { .. } => bail!("expected an SSH host"),
        }
    }

    /// Status-bar label. Container workspaces use `container <name>`.
    pub fn host_label(&self) -> Option<String> {
        match self {
            Self::Local(_) => None,
            Self::Ssh { host, .. } => Some(host.clone()),
            Self::Container { container, .. } => Some(format!("container {container}")),
        }
    }

    /// SSH destination for daemon install and upgrade. Container targets have none.
    pub fn ssh_host(&self) -> Option<&str> {
        match self {
            Self::Ssh { host, .. } => Some(host.as_str()),
            Self::Local(_) | Self::Container { .. } => None,
        }
    }

    pub fn absolute(self) -> Result<Self> {
        let path = match self {
            Self::Ssh { .. } | Self::Container { .. } => return Ok(self),
            Self::Local(path) => path,
        };
        let path = if let Ok(suffix) = path.strip_prefix("~") {
            let home = env::home_dir().context("the home folder is needed to expand ~")?;
            home.join(suffix)
        } else if path.is_absolute() {
            path
        } else {
            env::current_dir()?.join(path)
        };
        Ok(Self::Local(path))
    }
}

fn remote_parts(value: &str) -> Option<(&str, &str)> {
    // `wsl:<distribution>:<path>`, unless what follows is a path already.
    if let Some(rest) = value.strip_prefix("wsl:")
        && let Some(colon) = rest.find(':')
        && colon > 0
        && !rest[..colon].contains(['/', '\\', '~'])
    {
        let (host, path) = value.split_at("wsl:".len() + colon);
        return Some((host, &path[1..]));
    }
    let first_colon = value.find(':')?;
    let delimiter = match value[..first_colon].find('[') {
        Some(open) => value[open..].find("]:")? + open + 1,
        None => first_colon,
    };
    let (host, path) = value.split_at(delimiter);
    (!host.contains(['/', '\\'])).then_some((host, &path[1..]))
}

pub fn ssh_destination(host: &str) -> String {
    let (prefix, address) = host
        .rsplit_once('@')
        .map_or(("", host), |(user, addr)| (&host[..user.len() + 1], addr));
    let address = address
        .strip_prefix('[')
        .and_then(|addr| addr.strip_suffix(']'))
        .unwrap_or(address);
    format!("{prefix}{address}")
}

const CONTAINER_DAEMON_DIR: &str = "/tmp/.outpost/bin";
const CONTAINER_DAEMON_PATH: &str = "/tmp/.outpost/bin/outpostd";
const CONTAINER_DAEMON_VERSION_PATH: &str = "/tmp/.outpost/bin/version";

pub fn container_remote_user() -> Option<String> {
    env::var("OUTPOST_CONTAINER_USER")
        .ok()
        .filter(|value| !value.is_empty())
}

pub struct Client {
    input: BufReader<Box<dyn Read + Send>>,
    output: Box<dyn Write + Send>,
    /// Ends the connection, whose halves are separate handles.
    shutdown: Option<Box<dyn FnOnce() + Send>>,
    root: String,
}

impl Client {
    pub fn connect(target: Target) -> Result<Self> {
        Self::open(target, false)
    }

    /// A connection for the window of a person, who may also read and edit
    /// files outside the workspace by their full path.
    pub fn connect_window(target: Target) -> Result<Self> {
        Self::open(target, true)
    }

    fn open(target: Target, outside: bool) -> Result<Self> {
        let target = target.absolute()?;
        let path = match &target {
            Target::Local(path) => path.to_str().context("workspace path must be UTF-8")?,
            Target::Ssh { path, .. } | Target::Container { path, .. } => path,
        };
        let mut first = vec![Request::Open { path: path.into() }];
        if outside {
            first.push(Request::AllowOutside);
        }
        let mut client = Self::daemon(&target, container_remote_user().as_deref(), &first)?;
        let Response::Opened { root } = client.answer()? else {
            bail!("unexpected workspace response")
        };
        client.root = root;
        if outside {
            client.answer()?;
        }
        Ok(client)
    }

    /// A connection to the daemon that has `target`. With `open` it asks for
    /// that workspace in the same breath, and the answer to it is still to read.
    fn daemon(target: &Target, user: Option<&str>, first: &[Request]) -> Result<Self> {
        let place = Self::place(target, user)?;
        let mut client = match &place {
            None => Self::local()?,
            Some(place) => Self::channel(machine::channel(place)?),
        };
        let greeted = client.handshake(target, first);
        if greeted.is_err()
            && let Some(place) = &place
        {
            // The next try finds out what runs there now.
            machine::forget(place);
        }
        greeted.map(|()| client)
    }

    /// The machine of `target`, or `None` for this computer.
    fn place(target: &Target, user: Option<&str>) -> Result<Option<Place>> {
        Ok(match target {
            Target::Local(_) => None,
            Target::Ssh { host, .. } => Some(Place::Host(host.clone())),
            Target::Container { container, .. } => {
                validate_container_name(container)?;
                let user = user.filter(|user| !user.is_empty());
                user.map(validate_container_user).transpose()?;
                Some(Place::Container { name: container.clone(), user: user.map(str::to_owned) })
            }
        })
    }

    /// A connection without a workspace to the machine of `target`, over what
    /// leads there already. `None` when nothing does: it starts no daemon, asks
    /// no password and waits for nobody who connects.
    pub fn connect_if_there(target: &Target) -> Result<Option<Self>> {
        let user = container_remote_user();
        match Self::place(target, user.as_deref())? {
            None => Self::try_connect_existing_local(),
            Some(place) if machine::is_connected(&place) => Self::daemon(target, user.as_deref(), &[]).map(Some),
            Some(_) => Ok(None),
        }
    }

    pub fn try_connect_existing_local() -> Result<Option<Self>> {
        let socket = outpost_protocol::local::runtime_dir()
            .context("resolve outpostd runtime directory")?
            .join("outpostd.sock");
        Self::try_connect_existing_socket(&socket)
    }

    pub fn connect_existing_local() -> Result<Self> {
        Self::try_connect_existing_local()?.context("outpostd is not running")
    }

    fn try_connect_existing_socket(socket: &std::path::Path) -> Result<Option<Self>> {
        let stream = match outpost_protocol::local::Stream::connect(socket) {
            Ok(stream) => stream,
            Err(error) if outpost_protocol::local::nobody(&error) => return Ok(None),
            Err(error) => return Err(error).context("connect to running outpostd"),
        };
        let mut client = Self::socket(stream)?;
        client.handshake(&Target::Local(PathBuf::from(".")), &[])?;
        Ok(Some(client))
    }

    #[cfg(all(test, unix))]
    fn connect_existing_socket(socket: &std::path::Path) -> Result<Self> {
        Self::try_connect_existing_socket(socket)?.context("outpostd is not running")
    }

    pub fn connect_daemon_local() -> Result<Self> {
        Self::daemon(&Target::Local(PathBuf::from(".")), None, &[])
    }

    pub fn connect_daemon_ssh(host: &str) -> Result<Self> {
        Self::daemon(&Target::Ssh { host: host.into(), path: ".".into() }, None, &[])
    }

    pub fn connect_daemon_container(container: &str, user: Option<&str>) -> Result<Self> {
        Self::daemon(&Target::Container { container: container.to_owned(), path: ".".into() }, user, &[])
    }

    /// Greets the daemon and, with `first`, asks for a workspace without waiting
    /// for its answer, which saves a round trip to another computer.
    fn handshake(&mut self, target: &Target, first: &[Request]) -> Result<()> {
        // On this computer the daemon from before an update may still run. It
        // hangs up after its answer, and Windows throws that answer away when
        // requests are left unread. There is no round trip to save here either.
        let ahead = if matches!(target, Target::Local(_)) { 0 } else { first.len() };
        let (ahead, after) = first.split_at(ahead);
        let mut greet = || -> Result<Response> {
            self.send(&Request::Hello { version: VERSION })?;
            for request in ahead {
                // A daemon of another version hangs up after its answer.
                let _ = self.send(request);
            }
            self.answer()
        };
        let hello = greet().with_context(|| match target {
            Target::Local(_) => "handshake with local outpostd".to_owned(),
            Target::Ssh { host, .. } => {
                format!("handshake with outpostd over SSH to {host}")
            }
            Target::Container { container, .. } => {
                format!("handshake with outpostd in container {container}")
            }
        })?;
        let Response::Hello { version } = hello else {
            bail!("unexpected handshake response")
        };
        if version != VERSION {
            return Err(OtherProtocol(version).into());
        }
        after.iter().try_for_each(|request| self.send(request))
    }

    fn new(
        input: impl Read + Send + 'static,
        output: impl Write + Send + 'static,
        shutdown: impl FnOnce() + Send + 'static,
    ) -> Self {
        Self {
            input: BufReader::new(Box::new(input)),
            output: Box::new(output),
            shutdown: Some(Box::new(shutdown)),
            root: String::new(),
        }
    }

    fn socket(stream: outpost_protocol::local::Stream) -> Result<Self> {
        let closer = stream.try_clone()?;
        Ok(Self::new(stream.try_clone()?, stream, move || {
            let _ = closer.shutdown(std::net::Shutdown::Both);
        }))
    }

    fn channel(channel: Channel) -> Self {
        let closer = channel.clone();
        Self::new(channel.clone(), channel, move || closer.close())
    }

    fn local() -> Result<Self> {
        let daemon = env::var_os("OUTPOST_DAEMON")
            .or_else(|| desktop::own_daemon().map(PathBuf::into_os_string))
            .unwrap_or_else(|| "outpostd".into());
        let stream = outpost_protocol::local::connect_or_start(&daemon).context(
            "connect to or start outpostd (build it alongside outpost or set OUTPOST_DAEMON)",
        )?;
        Self::socket(stream)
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

    pub fn list_packages(&mut self) -> Result<Vec<PackageInfo>> {
        self.packages(Request::PackageList)
    }

    pub fn set_package_enabled(&mut self, id: &str, enabled: bool) -> Result<Vec<PackageInfo>> {
        self.packages(Request::SetPackageEnabled {
            id: id.into(),
            enabled,
        })
    }

    fn packages(&mut self, request: Request) -> Result<Vec<PackageInfo>> {
        match self.request(request)? {
            Response::Packages { packages } => Ok(packages),
            _ => bail!("unexpected packages response"),
        }
    }

    /// Turns this connection into an event stream for its open workspace.
    ///
    /// The returned halves are independent: the sender writes stream frames
    /// and closes the connection when dropped, which ends the receiver too.
    pub fn subscribe(mut self) -> Result<(EventSender, EventReceiver)> {
        match self.request(Request::StreamSubscribe)? {
            Response::StreamSubscribed => {}
            _ => bail!("unexpected event stream response"),
        }
        let input = std::mem::replace(&mut self.input, BufReader::new(Box::new(std::io::empty())));
        let output = std::mem::replace(&mut self.output, Box::new(std::io::sink()));
        let closer = Closer(self.shutdown.take());
        Ok((
            EventSender {
                output,
                _closer: closer,
            },
            EventReceiver { input },
        ))
    }

    /// Sends a frame that gets no reply: a stream frame after `stream_subscribe`.
    pub fn send(&mut self, request: &Request) -> Result<()> {
        write_frame(&mut self.output, request)
            .map_err(|error| RequestError::Transport(error.into()).into())
    }

    /// The next frame the daemon pushes on a subscribed stream; `None` at its end.
    pub fn next_response(&mut self) -> Result<Option<Response>> {
        read_frame(&mut self.input).map_err(|error| RequestError::Transport(error.into()).into())
    }

    pub fn request(&mut self, request: Request) -> Result<Response> {
        self.send(&request)?;
        self.answer()
    }

    /// The daemon's answer to the oldest request without one.
    fn answer(&mut self) -> Result<Response> {
        let response = self.next_response()?.ok_or_else(|| {
            RequestError::Transport(anyhow::anyhow!("outpostd closed the connection"))
        })?;
        match response {
            Response::Error { message } => Err(RequestError::Daemon(message).into()),
            response => Ok(response),
        }
    }
}

pub fn stop_local_daemon() -> Result<bool> {
    let mut client = match Client::try_connect_existing_local() {
        Ok(Some(client)) => client,
        Ok(None) => return Ok(false),
        // Left running by an update.
        Err(error) if error.is::<OtherProtocol>() => {
            let running = remote::running_here()?.ok_or(error)?;
            return remote::stop_here(&running).map(|()| true);
        }
        Err(error) => return Err(error),
    };
    client.stop_daemon()?;
    drop(client);
    outpost_protocol::local::wait_until_stopped().context("wait for outpostd to stop")?;
    Ok(true)
}

pub fn restart_local_daemon() -> Result<DaemonStatusInfo> {
    let _ = stop_local_daemon()?;
    let mut client = Client::connect_daemon_local()?;
    client.daemon_status()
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
        drop(Closer(self.shutdown.take()));
    }
}

/// Ends a connection when it goes away.
struct Closer(Option<Box<dyn FnOnce() + Send>>);

impl Drop for Closer {
    fn drop(&mut self) {
        if let Some(shutdown) = self.0.take() {
            shutdown();
        }
    }
}

/// Writes frames to an event stream; dropping it closes the connection.
pub struct EventSender {
    output: Box<dyn Write + Send>,
    _closer: Closer,
}

impl EventSender {
    /// Sends one fire-and-forget stream frame. Failures are transport errors.
    pub fn send(&mut self, request: Request) -> Result<()> {
        write_frame(&mut self.output, &request)
            .map_err(|error| RequestError::Transport(error.into()).into())
    }
}

/// Reads events pushed by the daemon.
pub struct EventReceiver {
    input: BufReader<Box<dyn Read + Send>>,
}

impl EventReceiver {
    /// Blocks until the next event. `None` means the daemon closed the stream.
    pub fn recv(&mut self) -> Result<Option<StreamEvent>> {
        loop {
            let response = read_frame(&mut self.input)
                .map_err(|error| RequestError::Transport(error.into()))?;
            match response {
                None => return Ok(None),
                Some(Response::StreamEvent { event }) => return Ok(Some(event)),
                Some(Response::Error { message }) => {
                    return Err(RequestError::Daemon(message).into());
                }
                Some(_) => {}
            }
        }
    }
}

pub fn stop_container_daemon(container: &str, user: Option<&str>) -> Result<bool> {
    let mut client = Client::connect_daemon_container(container, user)?;
    client.stop_daemon()?;
    Ok(true)
}

pub fn restart_container_daemon(container: &str, user: Option<&str>) -> Result<DaemonStatusInfo> {
    let _ = stop_container_daemon(container, user)?;
    let mut client = Client::connect_daemon_container(container, user)?;
    client.daemon_status()
}

fn validate_container_name(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && !name.starts_with('-')
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte)),
        "invalid container name"
    );
    Ok(())
}

fn validate_container_user(user: &str) -> Result<()> {
    ensure!(
        !user.is_empty()
            && !user.starts_with('-')
            && user
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-:".contains(&byte)),
        "invalid container user"
    );
    Ok(())
}

fn container_stdio_args(container: &str, user: Option<&str>) -> Vec<String> {
    let mut args = vec!["exec".to_owned(), "-i".to_owned()];
    if let Some(user) = user {
        args.push("-u".to_owned());
        args.push(user.to_owned());
    }
    args.push(container.to_owned());
    args.push(CONTAINER_DAEMON_PATH.to_owned());
    args.push("--multiplex".to_owned());
    args
}

/// `docker exec` of the daemon in `container`, which gets it first if it has none.
fn container_command(container: &str, user: Option<&str>) -> Result<Command> {
    install_container_daemon(container, &container_daemon_binary()?)?;
    let mut command = outpost_protocol::local::command(devcontainer::docker_program());
    command.args(container_stdio_args(container, user));
    Ok(command)
}

fn container_mkdir_args(container: &str) -> Vec<String> {
    vec![
        "exec".to_owned(),
        container.to_owned(),
        "mkdir".to_owned(),
        "-p".to_owned(),
        CONTAINER_DAEMON_DIR.to_owned(),
    ]
}

fn container_cp_args(binary: &str, container: &str) -> Vec<String> {
    vec![
        "cp".to_owned(),
        binary.to_owned(),
        format!("{container}:{CONTAINER_DAEMON_PATH}"),
    ]
}

fn container_probe_args(container: &str) -> Vec<String> {
    vec![
        "exec".to_owned(),
        container.to_owned(),
        "test".to_owned(),
        "-x".to_owned(),
        CONTAINER_DAEMON_PATH.to_owned(),
    ]
}

fn container_version_probe_args(container: &str) -> Vec<String> {
    vec![
        "exec".to_owned(),
        container.to_owned(),
        "cat".to_owned(),
        CONTAINER_DAEMON_VERSION_PATH.to_owned(),
    ]
}

fn container_version_write_args(container: &str, version: &str) -> Vec<String> {
    vec![
        "exec".to_owned(),
        container.to_owned(),
        "sh".to_owned(),
        "-c".to_owned(),
        format!("printf '%s\\n' '{version}' > {CONTAINER_DAEMON_VERSION_PATH}"),
    ]
}

fn container_daemon_binary() -> Result<PathBuf> {
    if let Some(value) = env::var_os("OUTPOST_DAEMON").filter(|value| !value.is_empty()) {
        let path = PathBuf::from(value);
        ensure!(
            path.is_file(),
            "OUTPOST_DAEMON must point at the outpostd binary"
        );
        return Ok(path);
    }
    // Containers run Linux, whatever this computer runs.
    if !cfg!(target_os = "linux") {
        return remote::container_artifact();
    }
    let sibling = env::current_exe()
        .context("find the current executable")?
        .with_file_name("outpostd");
    ensure!(
        sibling.is_file(),
        "outpostd was not found next to outpost (set OUTPOST_DAEMON)"
    );
    Ok(sibling)
}

struct DockerOutput {
    status: ExitStatus,
    stdout: String,
    stderr: String,
}

fn run_docker(args: &[String]) -> Result<DockerOutput> {
    let output = outpost_protocol::local::command(devcontainer::docker_program())
        .args(args)
        .output()
        .with_context(|| {
            format!(
                "run docker {}",
                args.first().map(String::as_str).unwrap_or("command")
            )
        })?;
    Ok(DockerOutput {
        status: output.status,
        stdout: String::from_utf8(output.stdout).context("docker stdout is not UTF-8")?,
        stderr: String::from_utf8(output.stderr).context("docker stderr is not UTF-8")?,
    })
}

fn docker_ok(args: &[String]) -> Result<()> {
    let output = run_docker(args)?;
    if output.status.success() {
        return Ok(());
    }
    let name = args.first().map(String::as_str).unwrap_or("docker");
    let detail = output.stderr.trim();
    if detail.is_empty() {
        bail!("docker {name} failed with {}", output.status);
    }
    bail!("docker {name} failed with {}: {detail}", output.status)
}

fn probe_ok(container: &str, what: &str, output: &DockerOutput) -> Result<bool> {
    if output.status.success() {
        return Ok(true);
    }
    if output.status.code() == Some(1) {
        return Ok(false);
    }
    let detail = output.stderr.trim();
    if detail.is_empty() {
        bail!("failed to {what} in {container} ({})", output.status);
    }
    bail!(
        "failed to {what} in {container} ({}): {detail}",
        output.status
    )
}

fn install_container_daemon(container: &str, binary: &Path) -> Result<()> {
    let binary = binary.to_str().context("outpostd path must be UTF-8")?;
    let present = probe_ok(
        container,
        "check outpostd",
        &run_docker(&container_probe_args(container))?,
    )?;
    let version = env!("CARGO_PKG_VERSION");
    let current = if present {
        let marker = run_docker(&container_version_probe_args(container))?;
        let readable = probe_ok(container, "read the outpostd version", &marker)?;
        readable && marker.stdout.trim() == version
    } else {
        false
    };
    if current {
        return Ok(());
    }
    docker_ok(&container_mkdir_args(container))?;
    docker_ok(&container_cp_args(binary, container))?;
    docker_ok(&container_version_write_args(container, version))?;
    Ok(())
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
        // Without a folder it is the home folder.
        let home = |host: &str| Target::Ssh { host: host.into(), path: "~".into() };
        for host in ["dev@lab", "lab", "dev@[::1]", "dev@10.0.0.7"] {
            assert_eq!(Target::from_arguments(&["ssh".into(), host.into()]).unwrap(), home(host));
        }
        assert_eq!(Target::parse("dev@lab").unwrap(), home("dev@lab"));
        assert_eq!(Target::parse("notes/dev@lab").unwrap(), Target::Local("notes/dev@lab".into()));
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

    #[cfg(windows)]
    #[test]
    fn a_drive_is_no_host() {
        for path in [r"C:\work", "C:/work", "D:"] {
            assert_eq!(Target::parse(path).unwrap(), Target::Local(path.into()));
        }
        assert_eq!(Target::parse("lab:C:/work").unwrap(), Target::Ssh { host: "lab".into(), path: "C:/work".into() });
    }

    #[test]
    fn parses_container_targets_without_changing_ssh_or_local_forms() {
        assert_eq!(
            Target::parse("container:devbox:/workspaces/app").unwrap(),
            Target::Container {
                container: "devbox".into(),
                path: "/workspaces/app".into()
            }
        );
        assert_eq!(
            Target::parse("container:abc123:").unwrap(),
            Target::Container {
                container: "abc123".into(),
                path: ".".into()
            }
        );
        assert_eq!(
            Target::parse("container:name:src/a:b").unwrap(),
            Target::Container {
                container: "name".into(),
                path: "src/a:b".into()
            }
        );
        let container = Target::parse("container:devbox:workspaces/app").unwrap();
        assert_eq!(container.host_label().as_deref(), Some("container devbox"));
        assert_eq!(container.ssh_host(), None);
        assert_eq!(container.clone().absolute().unwrap(), container);
        assert_eq!(
            Target::parse("dev@lab:/src")
                .unwrap()
                .host_label()
                .as_deref(),
            Some("dev@lab")
        );
        assert_eq!(Target::Local(PathBuf::from(".")).host_label(), None);
        assert_eq!(
            Target::parse("lab:src/[dir]:file").unwrap(),
            Target::Ssh {
                host: "lab".into(),
                path: "src/[dir]:file".into()
            }
        );
        assert_eq!(
            Target::parse("./container:name:path").unwrap(),
            Target::Local("./container:name:path".into())
        );
        assert!(Target::parse("container:").is_err());
        assert!(Target::parse("container:name").is_err());
        assert!(Target::parse("container:-bad:/tmp").is_err());
        assert!(Target::parse("container:/tmp").is_err());
    }

    #[test]
    fn builds_container_exec_and_copy_args() {
        assert_eq!(
            container_stdio_args("app", Some("dev")),
            vec![
                "exec".to_owned(),
                "-i".to_owned(),
                "-u".to_owned(),
                "dev".to_owned(),
                "app".to_owned(),
                "/tmp/.outpost/bin/outpostd".to_owned(),
                "--multiplex".to_owned(),
            ]
        );
        assert_eq!(
            container_stdio_args("app", None),
            vec![
                "exec".to_owned(),
                "-i".to_owned(),
                "app".to_owned(),
                "/tmp/.outpost/bin/outpostd".to_owned(),
                "--multiplex".to_owned(),
            ]
        );
        assert_eq!(
            container_mkdir_args("app"),
            vec![
                "exec".to_owned(),
                "app".to_owned(),
                "mkdir".to_owned(),
                "-p".to_owned(),
                "/tmp/.outpost/bin".to_owned(),
            ]
        );
        assert_eq!(
            container_cp_args("/usr/local/bin/outpostd", "app"),
            vec![
                "cp".to_owned(),
                "/usr/local/bin/outpostd".to_owned(),
                "app:/tmp/.outpost/bin/outpostd".to_owned(),
            ]
        );
        assert_eq!(
            container_probe_args("app"),
            vec![
                "exec".to_owned(),
                "app".to_owned(),
                "test".to_owned(),
                "-x".to_owned(),
                "/tmp/.outpost/bin/outpostd".to_owned(),
            ]
        );
        assert_eq!(
            container_version_write_args("app", "0.5.0"),
            vec![
                "exec".to_owned(),
                "app".to_owned(),
                "sh".to_owned(),
                "-c".to_owned(),
                "printf '%s\\n' '0.5.0' > /tmp/.outpost/bin/version".to_owned(),
            ]
        );
    }

    #[test]
    fn reads_container_target_from_the_environment() {
        let _guard = devcontainer::lock_process_env();
        let previous = EnvRestore::capture(&["OUTPOST_CONTAINER", "OUTPOST_ROOT", "OUTPOST_HOST"]);
        unsafe {
            env::set_var("OUTPOST_CONTAINER", "devbox");
            env::set_var("OUTPOST_ROOT", "/workspaces/app");
            env::remove_var("OUTPOST_HOST");
        }
        let target = Target::from_env().unwrap();
        assert_eq!(
            target,
            Target::Container {
                container: "devbox".into(),
                path: "/workspaces/app".into()
            }
        );
        assert_eq!(Target::from_env_explicit().unwrap(), Some(target));
        unsafe {
            env::remove_var("OUTPOST_CONTAINER");
            env::remove_var("OUTPOST_ROOT");
            env::remove_var("OUTPOST_HOST");
        }
        assert_eq!(Target::from_env_explicit().unwrap(), None);
        drop(previous);
    }

    #[cfg(unix)]
    #[test]
    fn connect_existing_socket_errors_when_absent_and_reloads_when_listening() {
        // A socket's path has room for about a hundred bytes, and macOS's
        // temporary folder takes half of them.
        let dir = std::env::temp_dir().join(format!("op-cli{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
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
    fn subscribe_splits_the_connection_and_closes_it_with_the_sender() {
        use outpost_protocol::StreamEvent;
        let (near, mut far) = std::os::unix::net::UnixStream::pair().unwrap();
        let handle = std::thread::spawn(move || {
            assert_eq!(
                read_frame(&mut far).unwrap(),
                Some(Request::StreamSubscribe)
            );
            write_frame(&mut far, &Response::StreamSubscribed).unwrap();
            write_frame(
                &mut far,
                &Response::StreamEvent {
                    event: StreamEvent::LspActivity { generation: 3 },
                },
            )
            .unwrap();
            assert_eq!(
                read_frame(&mut far).unwrap(),
                Some(Request::StreamPtyDetach { id: "pty-1".into() })
            );
            // Dropping the sender shuts the socket down.
            assert_eq!(read_frame::<Request>(&mut far).unwrap(), None);
        });
        let client = Client::socket(near).unwrap();
        let (mut sender, mut receiver) = client.subscribe().unwrap();
        assert_eq!(
            receiver.recv().unwrap(),
            Some(StreamEvent::LspActivity { generation: 3 })
        );
        sender
            .send(Request::StreamPtyDetach { id: "pty-1".into() })
            .unwrap();
        drop(sender);
        assert_eq!(receiver.recv().unwrap(), None);
        handle.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn distinguishes_daemon_errors_from_transport_drops() {
        // A socket's path has room for about a hundred bytes, and macOS's
        // temporary folder takes half of them.
        let dir = std::env::temp_dir().join(format!("op-err{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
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

    struct EnvRestore(Vec<(&'static str, Option<std::ffi::OsString>)>);

    impl EnvRestore {
        fn capture(keys: &[&'static str]) -> Self {
            Self(keys.iter().map(|key| (*key, env::var_os(key))).collect())
        }
    }

    impl Drop for EnvRestore {
        fn drop(&mut self) {
            for (key, value) in &self.0 {
                unsafe {
                    match value {
                        Some(value) => env::set_var(key, value),
                        None => env::remove_var(key),
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn installs_container_daemon_only_when_missing_or_stale() {

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("outpost-dc-install-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log_path = dir.join("argv.log");
        let mode_path = dir.join("mode");
        let binary = dir.join("outpostd");
        std::fs::write(&binary, b"bin").unwrap();
        let version = env!("CARGO_PKG_VERSION");
        let script = dir.join("fake-docker");
        let body = FAKE_DOCKER
            .replace("__LOG__", log_path.to_str().unwrap())
            .replace("__MODE__", mode_path.to_str().unwrap())
            .replace("__VERSION__", version);
        crate::program::write_program(&script, &body);

        devcontainer::with_docker_program(&script, || {
            let run = |mode: &str| {
                std::fs::write(&mode_path, mode).unwrap();
                let _ = std::fs::write(&log_path, "");
                install_container_daemon("cid", &binary)
            };
            run("missing").unwrap();
            let missing = recorded_commands(&std::fs::read_to_string(&log_path).unwrap());
            assert_eq!(names(&missing), vec!["exec", "exec", "cp", "exec"]);
            assert_eq!(missing[0], container_probe_args("cid"));
            assert_eq!(missing[1], container_mkdir_args("cid"));
            assert_eq!(
                missing[2],
                container_cp_args(binary.to_str().unwrap(), "cid")
            );
            assert_eq!(missing[3], container_version_write_args("cid", version));

            run("current").unwrap();
            let current = recorded_commands(&std::fs::read_to_string(&log_path).unwrap());
            assert_eq!(names(&current), vec!["exec", "exec"]);
            assert_eq!(current[0], container_probe_args("cid"));
            assert_eq!(current[1], container_version_probe_args("cid"));

            run("stale").unwrap();
            let stale = recorded_commands(&std::fs::read_to_string(&log_path).unwrap());
            assert_eq!(names(&stale), vec!["exec", "exec", "exec", "cp", "exec"]);
            assert_eq!(stale[1], container_version_probe_args("cid"));
            assert_eq!(stale[3], container_cp_args(binary.to_str().unwrap(), "cid"));
            assert!(stale.iter().any(|command| command[0] == "cp"));

            let error = run("boom").unwrap_err();
            assert!(error.to_string().contains("failed to check outpostd"));
            let boom = recorded_commands(&std::fs::read_to_string(&log_path).unwrap());
            assert_eq!(names(&boom), vec!["exec"]);
        });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    fn names(commands: &[Vec<String>]) -> Vec<&str> {
        commands.iter().map(|command| command[0].as_str()).collect()
    }

    #[cfg(unix)]
    fn recorded_commands(log: &str) -> Vec<Vec<String>> {
        let mut commands = Vec::new();
        let mut current = Vec::new();
        for line in log.lines() {
            if line == "---" {
                if !current.is_empty() {
                    commands.push(std::mem::take(&mut current));
                }
            } else {
                current.push(line.to_owned());
            }
        }
        if !current.is_empty() {
            commands.push(current);
        }
        commands
    }

    #[cfg(unix)]
    const FAKE_DOCKER: &str = r#"#!/bin/sh
LOG='__LOG__'
MODE_FILE='__MODE__'
VERSION='__VERSION__'
MODE=$(cat "$MODE_FILE")
{
  printf '%s\n' '---'
  for arg in "$@"
  do
    printf '%s\n' "$arg"
  done
} >> "$LOG"
cmd=${1:-}
if [ "$cmd" = "exec" ]; then
  action=${3:-}
  if [ "$action" = "test" ]; then
    if [ "$MODE" = "boom" ]; then
      exit 2
    fi
    if [ "$MODE" = "missing" ]; then
      exit 1
    fi
    exit 0
  fi
  if [ "$action" = "cat" ]; then
    if [ "$MODE" = "stale" ]; then
      printf '%s\n' '0.0.0'
      exit 0
    fi
    if [ "$MODE" = "current" ]; then
      printf '%s\n' "$VERSION"
      exit 0
    fi
    exit 1
  fi
fi
exit 0
"#;
}
