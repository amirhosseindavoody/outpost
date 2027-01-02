//! The other computers that this program is connected to. There is one program
//! that leads to each (`ssh`, `wsl.exe` or `docker exec`), which stays until
//! this program ends and carries every connection to the daemon there, as
//! [`outpost_protocol::mux`] describes. So a further connection costs one round
//! trip, and neither another login nor another question to the user.

use crate::{hosts, remote, windows_host};
use anyhow::{Context, Result, anyhow};
use outpost_protocol::mux::{Channel, GREETING, Greeting, Mux};
use std::collections::BTreeMap;
use std::fmt;
use std::io::{self, BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

/// Runs the daemon that `outpost` installed, or one on the host's `PATH`.
const BRIDGE: &str = r#"if [ -x "$HOME/.local/share/outpost/bin/outpostd" ]; then exec "$HOME/.local/share/outpost/bin/outpostd" --multiplex; else exec outpostd --multiplex; fi"#;
/// What a login shell may print before the daemon's first line.
const CHATTER: u64 = 256 * 1024;
/// How much of what the program says about a failure is kept.
const TOLD: usize = 8 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Place {
    /// An SSH destination or `wsl:<distribution>`.
    Host(String),
    Container { name: String, user: Option<String> },
}

struct Machine {
    mux: Mux,
    greeting: Greeting,
}

/// Held while the machine is being connected, so that others wait for that.
type Slot = Arc<Mutex<Option<Machine>>>;

static MACHINES: Mutex<BTreeMap<Place, Slot>> = Mutex::new(BTreeMap::new());

/// The computer was reached, and there is no daemon that speaks to this program.
#[derive(Debug)]
pub(crate) struct NoDaemon(String);

impl fmt::Display for NoDaemon {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for NoDaemon {}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn slot(place: &Place) -> Slot {
    lock(&MACHINES).entry(place.clone()).or_default().clone()
}

/// Runs `use_it` on the connection to `place`, which it makes if there is none.
fn with<T>(place: &Place, use_it: impl Fn(&Machine) -> io::Result<T>) -> Result<T> {
    let slot = slot(place);
    let mut held = lock(&slot);
    if let Some(machine) = held.as_ref()
        && machine.mux.is_open()
        && let Ok(value) = use_it(machine)
    {
        return Ok(value);
    }
    *held = None;
    let machine = held.insert(connect(place)?);
    Ok(use_it(machine)?)
}

/// A new connection to the daemon at `place`.
pub(crate) fn channel(place: &Place) -> Result<Channel> {
    with(place, |machine| machine.mux.channel())
}

/// What the daemon at `place` said about itself when it was connected.
pub(crate) fn greeting(place: &Place) -> Result<Greeting> {
    with(place, |machine| Ok(machine.greeting.clone()))
}

/// Ends the connection to `place`, and with it every connection that it carries.
pub(crate) fn forget(place: &Place) {
    let slot = lock(&MACHINES).get(place).cloned();
    if let Some(slot) = slot
        && let Some(machine) = lock(&slot).take()
    {
        machine.mux.close();
    }
}

/// Ends the connection to an SSH host or a WSL distribution.
pub fn disconnect(host: &str) {
    forget(&Place::Host(host.to_owned()));
}

/// Whether there is a live connection to `place`. One that is being made does
/// not count, and isn't waited for.
pub(crate) fn is_connected(place: &Place) -> bool {
    let slot = lock(&MACHINES).get(place).cloned();
    slot.is_some_and(|slot| slot.try_lock().is_ok_and(|held| held.as_ref().is_some_and(|machine| machine.mux.is_open())))
}

fn connect(place: &Place) -> Result<Machine> {
    match place {
        Place::Host(host) => {
            let windows = hosts::known_windows(host);
            match start(place, bridge(host)) {
                // The host may run Windows, which nothing asked it about yet.
                Err(error) if error.is::<NoDaemon>() && !windows && hosts::is_windows(host) => start(place, bridge(host)),
                told => told,
            }
        }
        Place::Container { name, user } => start(place, crate::container_command(name, user.as_deref())?),
    }
}

fn bridge(host: &str) -> Command {
    if hosts::known_windows(host) { hosts::remote(host, windows_host::MULTIPLEX) } else { hosts::shell(host, BRIDGE) }
}

/// Starts `command`, which leads to the daemon at `place`, and waits until the
/// daemon greets.
fn start(place: &Place, mut command: Command) -> Result<Machine> {
    let program = command.get_program().to_string_lossy().into_owned();
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("start {program}"))?;
    let output = child.stdin.take().context("open the way to the machine")?;
    let mut input = BufReader::new(child.stdout.take().context("open the way from the machine")?);
    let told = listen(child.stderr.take());
    let Some(greeting) = greeted(&mut input)? else {
        drop(output);
        return Err(failed(place, child, told));
    };
    let mux = Mux::open(input, output, move || {
        let _ = child.kill();
        let _ = child.wait();
    })?;
    Ok(Machine { mux, greeting })
}

/// Skips what a login shell prints, up to the daemon's line. `None` at the end.
fn greeted(input: &mut impl BufRead) -> Result<Option<Greeting>> {
    let mut lines = input.take(CHATTER);
    loop {
        let mut line = Vec::new();
        if lines.read_until(b'\n', &mut line)? == 0 {
            return Ok(None);
        }
        if let Some(at) = line.windows(GREETING.len()).position(|part| part == GREETING.as_bytes()) {
            return serde_json::from_slice(&line[at + GREETING.len()..]).map(Some).context("outpostd's greeting is not readable");
        }
    }
}

type Told = Arc<Mutex<Vec<u8>>>;

/// Keeps the end of what the program says, which goes on to this program's own.
fn listen(from: Option<impl Read + Send + 'static>) -> (Told, Option<thread::JoinHandle<()>>) {
    let told = Told::default();
    let keep = told.clone();
    let thread = from.map(|mut from| {
        thread::spawn(move || {
            let mut part = [0; 1024];
            while let Ok(size @ 1..) = from.read(&mut part) {
                let mut told = lock(&keep);
                told.extend(&part[..size]);
                let extra = told.len().saturating_sub(TOLD);
                told.drain(..extra);
            }
        })
    });
    (told, thread)
}

/// Why no daemon greeted.
fn failed(place: &Place, mut child: Child, (told, thread): (Told, Option<thread::JoinHandle<()>>)) -> anyhow::Error {
    let status = child.wait();
    if let Some(thread) = thread {
        let _ = thread.join();
    }
    let told = String::from_utf8_lossy(&lock(&told)).trim().to_owned();
    match place {
        Place::Host(host) if hosts::distribution(host).is_none() && status.as_ref().is_ok_and(|status| status.code() == Some(255)) => {
            remote::unreachable(host, &told).into()
        }
        Place::Host(host) => NoDaemon(format!("no outpostd of this version answered on {host}: {told}")).into(),
        Place::Container { name, .. } => anyhow!("no outpostd answered in container {name}: {told}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_greeting_behind_a_login_message() {
        let line = format!("Welcome!\nno newline here{GREETING}{{\"installed\":\"a\",\"running\":\"b\"}}\nrest");
        let mut input = line.as_bytes();
        let greeting = greeted(&mut input).unwrap().unwrap();
        assert_eq!((greeting.installed.as_str(), greeting.running.as_str()), ("a", "b"));
        assert_eq!(input, b"rest");
        assert!(greeted(&mut &b"bye\n"[..]).unwrap().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn says_why_there_is_no_daemon() {
        let sh = |script: &str| {
            let mut command = Command::new("sh");
            command.args(["-c", script]);
            command
        };
        let lab = Place::Host("lab".into());
        let error = start(&lab, sh("echo not found >&2; exit 127")).err().unwrap();
        assert!(error.is::<NoDaemon>() && error.to_string().ends_with("not found"), "{error}");
        let error = start(&lab, sh("echo Connection refused >&2; exit 255")).err().unwrap();
        assert!(!error.is::<NoDaemon>() && error.to_string().contains("Connection refused"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn asks_a_daemon_of_this_computer_for_nothing_before_it_answers() {
        use crate::{Client, OtherProtocol, Target};
        use outpost_protocol::{Request, Response, VERSION, read_frame, write_frame};
        use std::time::Duration;

        let other = Target::Ssh { host: "lab".into(), path: "/w".into() };
        for (target, ahead) in [(Target::Local("/w".into()), false), (other, true)] {
            let (near, mut far) = std::os::unix::net::UnixStream::pair().unwrap();
            let open = || Request::Open { path: "/w".into() };
            let daemon = std::thread::spawn(move || {
                assert_eq!(read_frame(&mut far).unwrap(), Some(Request::Hello { version: VERSION }));
                far.set_read_timeout(Some(Duration::from_millis(if ahead { 10_000 } else { 200 }))).unwrap();
                assert_eq!(read_frame(&mut far).ok().flatten(), ahead.then(open));
                write_frame(&mut far, &Response::Hello { version: VERSION - 1 }).unwrap();
            });
            let error = Client::socket(near).unwrap().handshake(&target, &[open()]).unwrap_err();
            assert!(error.is::<OtherProtocol>(), "{error:#}");
            daemon.join().unwrap();
        }
    }
}
