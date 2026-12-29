//! Opening a port that a terminal's program listens on: for a local workspace
//! it is `localhost` already; for an SSH workspace an `ssh -N -L` tunnel
//! brings it to a port on this computer, kept until the window stops it or
//! closes.

use crate::connection::{active_target, with_client_request};
use outpost::Target;
use outpost_protocol::{Request, Response};
use serde::Serialize;
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

static FORWARDS: Mutex<Option<HashMap<u16, (u16, Child)>>> = Mutex::new(None);

#[derive(Serialize)]
pub(crate) struct Forwarded {
    pub(crate) port: u16,
    pub(crate) local_port: u16,
    pub(crate) url: String,
    /// True when an SSH tunnel carries it.
    pub(crate) tunnel: bool,
}

pub(crate) fn listening_ports() -> Result<String, String> {
    with_client_request(Request::ListeningPorts, |response| match response {
        Response::Ports { ports } => {
            serde_json::to_string(&ports).map_err(|error| error.to_string())
        }
        _ => Err("Unexpected ports response".into()),
    })
}

/// A port on this computer for `port`: the same one when it is free, else any.
fn local_port_for(port: u16) -> Result<u16, String> {
    if TcpListener::bind(("127.0.0.1", port)).is_ok() {
        return Ok(port);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    Ok(listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port())
}

/// Makes `port` of the workspace's host reachable from this computer and
/// returns the address to open.
pub(crate) fn forward(port: u16) -> Result<String, String> {
    let target = active_target()?;
    let forwarded = match target {
        Target::Local(_) => Forwarded {
            port,
            local_port: port,
            url: format!("http://localhost:{port}/"),
            tunnel: false,
        },
        Target::Container { .. } => {
            return Err(
                "Ports of a dev container are forwarded by forwardPorts in devcontainer.json"
                    .into(),
            );
        }
        // WSL shares this computer's localhost.
        Target::Ssh { ref host, .. } if outpost::hosts::distribution(host).is_some() => Forwarded {
            port,
            local_port: port,
            url: format!("http://localhost:{port}/"),
            tunnel: false,
        },
        Target::Ssh { host, .. } => {
            let mut forwards = FORWARDS.lock().map_err(|_| "Port forwards lock failed")?;
            let map = forwards.get_or_insert_with(HashMap::new);
            if let Some((local, child)) = map.get_mut(&port)
                && matches!(child.try_wait(), Ok(None))
            {
                let local = *local;
                return serde_json::to_string(&Forwarded {
                    port,
                    local_port: local,
                    url: format!("http://localhost:{local}/"),
                    tunnel: true,
                })
                .map_err(|error| error.to_string());
            }
            let local = local_port_for(port)?;
            let mut command = Command::new("ssh");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            }
            let mut child = command
                .args([
                    "-N",
                    "-T",
                    "-o",
                    "BatchMode=yes",
                    "-o",
                    "ConnectTimeout=10",
                    "-o",
                    "ExitOnForwardFailure=yes",
                    "-L",
                    &format!("127.0.0.1:{local}:localhost:{port}"),
                    "--",
                    &outpost::ssh_destination(&host),
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|error| format!("launch OpenSSH client: {error}"))?;
            // Wait until the tunnel takes connections, or ssh gives up.
            let started = Instant::now();
            loop {
                if let Ok(Some(status)) = child.try_wait() {
                    let mut message = String::new();
                    if let Some(mut stderr) = child.stderr.take() {
                        use std::io::Read;
                        let _ = stderr.read_to_string(&mut message);
                    }
                    return Err(format!(
                        "ssh could not forward port {port} ({status}): {}",
                        message.trim()
                    ));
                }
                if TcpStream::connect_timeout(
                    &([127, 0, 0, 1], local).into(),
                    Duration::from_millis(200),
                )
                .is_ok()
                {
                    break;
                }
                if started.elapsed() > Duration::from_secs(15) {
                    let _ = child.kill();
                    return Err(format!("ssh did not forward port {port} in 15 seconds"));
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            map.insert(port, (local, child));
            Forwarded {
                port,
                local_port: local,
                url: format!("http://localhost:{local}/"),
                tunnel: true,
            }
        }
    };
    serde_json::to_string(&forwarded).map_err(|error| error.to_string())
}

/// Stops the tunnel for `port`, if there is one.
pub(crate) fn stop(port: u16) -> Result<(), String> {
    let mut forwards = FORWARDS.lock().map_err(|_| "Port forwards lock failed")?;
    if let Some((_, mut child)) = forwards.as_mut().and_then(|map| map.remove(&port)) {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// The ports with a running tunnel, as `[port, local port]` pairs.
pub(crate) fn tunnels() -> Result<String, String> {
    let mut forwards = FORWARDS.lock().map_err(|_| "Port forwards lock failed")?;
    let map = forwards.get_or_insert_with(HashMap::new);
    map.retain(|_, (_, child)| matches!(child.try_wait(), Ok(None)));
    let mut pairs: Vec<(u16, u16)> = map
        .iter()
        .map(|(port, (local, _))| (*port, *local))
        .collect();
    pairs.sort();
    serde_json::to_string(&pairs).map_err(|error| error.to_string())
}
