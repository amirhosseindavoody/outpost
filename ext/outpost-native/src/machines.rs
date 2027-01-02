//! The machines that folders can be opened on, and a look at the folders of one
//! before any is open.

use crate::connection::prepare;
use outpost::{Client, Target, describe_request_error, remotes};
use outpost_protocol::{Folders, Request, Response};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};

type Clients = Mutex<BTreeMap<String, Arc<Mutex<Option<Client>>>>>;

/// One connection to each machine whose folders were looked at, and one to each
/// whose agents are listed. None has a workspace.
static LOOKING: Clients = Mutex::new(BTreeMap::new());
static WATCHING: Clients = Mutex::new(BTreeMap::new());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What the window calls a machine: "" for this computer, `user@host`,
/// `wsl:<distribution>` or `container:<id>`.
fn target(machine: &str) -> Result<Target, String> {
    if machine.is_empty() {
        return Ok(Target::Local(".".into()));
    }
    match Target::parse(&format!("{machine}:/")) {
        Ok(Target::Local(_)) | Err(_) => Err(format!("{machine} is no host that SSH takes")),
        Ok(target) => Ok(target),
    }
}

fn connect(target: &Target) -> Result<Client, String> {
    let connected = match target {
        Target::Local(_) => Client::connect_daemon_local(),
        Target::Ssh { host, .. } => Client::connect_daemon_ssh(host),
        Target::Container { container, .. } => Client::connect_daemon_container(container, outpost::container_remote_user().as_deref()),
    };
    connected.map_err(|error| format!("{error:#}"))
}

/// The folders in `path` on `machine` as JSON, or the question whether to
/// replace the daemon that runs there.
pub fn browse(machine: &str, path: &str, files: bool, approve_upgrade: bool) -> Result<String, String> {
    let target = target(machine)?;
    if let Target::Ssh { .. } = target
        && let Some(prompt) = prepare(machine, approve_upgrade)?
    {
        return Ok(prompt);
    }
    let slot = lock(&LOOKING).entry(machine.to_owned()).or_default().clone();
    let mut client = lock(&slot);
    let ask = |client: &mut Client| client.request(Request::Browse { path: path.to_owned(), files });
    let mut told = match client.as_mut() {
        Some(known) => ask(known),
        None => ask(client.insert(connect(&target)?)),
    };
    if told.as_ref().is_err_and(outpost::is_transport_error) {
        // It ended while nobody looked.
        *client = None;
        told = ask(client.insert(connect(&target)?));
    }
    match told {
        Ok(Response::Folders(folders)) => serde_json::to_string::<Folders>(&folders).map_err(|error| error.to_string()),
        Ok(_) => Err("Unexpected answer about folders".into()),
        Err(error) => {
            let (transport, message) = describe_request_error(error);
            if transport {
                *client = None;
            }
            Err(message)
        }
    }
}

/// The agent sessions of every workspace on `machine` as JSON, or `None` when
/// the window has no connection to it.
pub fn agents(machine: &str) -> Result<Option<String>, String> {
    let target = target(machine)?;
    let slot = lock(&WATCHING).entry(machine.to_owned()).or_default().clone();
    let mut client = lock(&slot);
    if client.is_none() {
        *client = Client::connect_if_there(&target).map_err(|error| format!("{error:#}"))?;
    }
    let Some(known) = client.as_mut() else {
        return Ok(None);
    };
    match known.request(Request::AgentListAll) {
        Ok(Response::AgentListAll { workspaces }) => serde_json::to_string(&workspaces).map(Some).map_err(|error| error.to_string()),
        Ok(_) => Err("Unexpected answer about agents".into()),
        Err(error) => {
            let (transport, message) = describe_request_error(error);
            if !transport {
                return Err(message);
            }
            *client = None;
            Ok(None)
        }
    }
}

/// The hosts that the user's SSH settings and `remotes.json` name.
pub fn known_hosts() -> Vec<String> {
    remotes::hosts()
}
