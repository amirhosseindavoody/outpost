//! Opening a port that a terminal's program listens on: for a local workspace
//! it is `localhost` already; for an SSH workspace an `ssh -N -L` tunnel
//! brings it to a port on this computer, kept until the window stops it or
//! closes.

use crate::connection::{at, with_client_request};
use outpost::Target;
use outpost_protocol::{Request, Response};
use serde::Serialize;
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The port here and the `ssh` of each tunnel, by its host and the port there.
type Forwards = HashMap<(String, u16), (u16, Child)>;

static FORWARDS: Mutex<Option<Forwards>> = Mutex::new(None);

#[derive(Serialize)]
pub(crate) struct Forwarded {
    pub(crate) port: u16,
    pub(crate) local_port: u16,
    pub(crate) url: String,
    /// True when an SSH tunnel carries it.
    pub(crate) tunnel: bool,
}

pub(crate) fn listening_ports(workspace: u32) -> Result<String, String> {
    with_client_request(workspace, Request::ListeningPorts, |response| match response {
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
pub(crate) fn forward(workspace: u32, port: u16) -> Result<String, String> {
    let target = at(workspace).target()?;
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
            if let Some((local, child)) = map.get_mut(&(host.clone(), port))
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
            let way = format!("127.0.0.1:{local}:localhost:{port}");
            let mut child = outpost::hosts::tunnel(&host, &["-o", "ExitOnForwardFailure=yes", "-L", &way])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|error| format!("launch OpenSSH client: {error}"))?;
            // Wait until the tunnel takes connections, or ssh gives up.
            let mut started = Instant::now();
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
                if outpost::ask::waiting() {
                    started = Instant::now();
                }
                if started.elapsed() > Duration::from_secs(15) {
                    let _ = child.kill();
                    return Err(format!("ssh did not forward port {port} in 15 seconds"));
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            map.insert((host, port), (local, child));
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

fn ssh_host(workspace: u32) -> Option<String> {
    Some(at(workspace).target().ok()?.ssh_host()?.to_owned())
}

/// Stops the tunnel for `port`, if there is one.
pub(crate) fn stop(workspace: u32, port: u16) -> Result<(), String> {
    let Some(host) = ssh_host(workspace) else { return Ok(()) };
    let mut forwards = FORWARDS.lock().map_err(|_| "Port forwards lock failed")?;
    if let Some((_, mut child)) = forwards.as_mut().and_then(|map| map.remove(&(host, port))) {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// The ports with a running tunnel, as `[port, local port]` pairs.
pub(crate) fn tunnels(workspace: u32) -> Result<String, String> {
    let host = ssh_host(workspace);
    let mut forwards = FORWARDS.lock().map_err(|_| "Port forwards lock failed")?;
    let map = forwards.get_or_insert_with(HashMap::new);
    map.retain(|_, (_, child)| matches!(child.try_wait(), Ok(None)));
    let mut pairs: Vec<(u16, u16)> = map
        .iter()
        .filter(|((of, _), _)| Some(of) == host.as_ref())
        .map(|((_, port), (local, _))| (*port, *local))
        .collect();
    pairs.sort();
    serde_json::to_string(&pairs).map_err(|error| error.to_string())
}
