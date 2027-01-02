//! The machines that folders can be opened on, and a look at the folders of one
//! before any is open.

use crate::connection::prepare;
use outpost::{Client, Target, describe_request_error, remotes};
use outpost_protocol::{Folders, Request, Response};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};

/// One connection to each machine that was looked at. It has no workspace.
static LOOKING: Mutex<BTreeMap<String, Arc<Mutex<Option<Client>>>>> = Mutex::new(BTreeMap::new());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn connect(machine: &str) -> Result<Client, String> {
    let connected = if machine.is_empty() {
        Client::connect_daemon_local()
    } else if let Some(container) = machine.strip_prefix("container:") {
        Client::connect_daemon_container(container, outpost::container_remote_user().as_deref())
    } else {
        Client::connect_daemon_ssh(machine)
    };
    connected.map_err(|error| format!("{error:#}"))
}

/// What the window calls a machine: "" for this computer, `user@host`,
/// `wsl:<distribution>` or `container:<id>`.
fn check(machine: &str) -> Result<(), String> {
    if machine.is_empty() {
        return Ok(());
    }
    match Target::parse(&format!("{machine}:/")) {
        Ok(Target::Local(_)) | Err(_) => Err(format!("{machine} is no host that SSH takes")),
        Ok(_) => Ok(()),
    }
}

/// The folders in `path` on `machine` as JSON, or the question whether to
/// replace the daemon that runs there.
pub fn browse(machine: &str, path: &str, approve_upgrade: bool) -> Result<String, String> {
    check(machine)?;
    if !machine.is_empty()
        && !machine.starts_with("container:")
        && let Some(prompt) = prepare(machine, approve_upgrade)?
    {
        return Ok(prompt);
    }
    let slot = lock(&LOOKING).entry(machine.to_owned()).or_default().clone();
    let mut client = lock(&slot);
    let ask = |client: &mut Client| client.request(Request::Browse { path: path.to_owned() });
    let mut told = match client.as_mut() {
        Some(known) => ask(known),
        None => ask(client.insert(connect(machine)?)),
    };
    if told.as_ref().is_err_and(outpost::is_transport_error) {
        // It ended while nobody looked.
        *client = None;
        told = ask(client.insert(connect(machine)?));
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

/// The hosts that the user's SSH settings and `remotes.json` name.
pub fn known_hosts() -> Vec<String> {
    remotes::hosts()
}
