//! `outpostd --multiplex`: the far end of the one connection that a window
//! keeps to this computer. It joins each of the connection's channels to the
//! daemon's socket, and starts the daemon when none runs.

use anyhow::{Context, Result, bail};
use outpost_protocol::local::{self, Stream};
use outpost_protocol::mux::{Channel, GREETING, Greeting, Mux};
use outpost_protocol::{Request, Response, VERSION, read_frame, write_frame};
use std::env;
use std::fs::File;
use std::io::{self, Write};
use std::net::Shutdown;
use std::thread;

/// What `outpostd --version` prints.
pub fn version(release: &str, protocol: u32) -> String {
    format!("outpostd {release} (protocol {protocol})")
}

pub fn main() -> Result<()> {
    let greeting = Greeting { installed: version(env!("CARGO_PKG_VERSION"), VERSION), running: running()? };
    let mut output = output()?;
    output.write_all(format!("{GREETING}{}\n", serde_json::to_string(&greeting)?).as_bytes())?;
    output.flush()?;
    Mux::serve(io::stdin().lock(), output, |channel| {
        if let Err(error) = join(channel.clone()) {
            let _ = write_frame(channel, &Response::Error { message: format!("{error:#}") });
        }
    })
    .context("the window's connection")
}

/// Standard output without Rust's own buffer, which waits for line ends.
fn output() -> Result<File> {
    #[cfg(unix)]
    let output = std::os::fd::AsFd::as_fd(&io::stdout()).try_clone_to_owned()?;
    #[cfg(windows)]
    let output = std::os::windows::io::AsHandle::as_handle(&io::stdout()).try_clone_to_owned()?;
    Ok(File::from(output))
}

fn daemon() -> Result<Stream> {
    local::connect_or_start(env::current_exe()?.as_os_str()).context("start outpostd")
}

/// The version of the daemon that runs, or that this starts.
fn running() -> Result<String> {
    let mut daemon = daemon()?;
    let Some(Response::Hello { version: protocol }) = ({
        write_frame(&mut daemon, &Request::Hello { version: VERSION })?;
        read_frame(&mut daemon)?
    }) else {
        bail!("outpostd did not greet")
    };
    if protocol != VERSION {
        return Ok(version("of another version", protocol));
    }
    write_frame(&mut daemon, &Request::DaemonStatus)?;
    match read_frame(&mut daemon)? {
        Some(Response::DaemonStatus { version: release, protocol_version, .. }) => Ok(version(&release, protocol_version)),
        _ => bail!("outpostd did not say which version it is"),
    }
}

/// Carries the bytes of `channel` until either side closes.
fn join(mut channel: Channel) -> Result<()> {
    let daemon = daemon()?;
    let (mut from, mut input) = (daemon.try_clone()?, channel.clone());
    let mut to = daemon.try_clone()?;
    thread::Builder::new().name("channel-input".into()).spawn(move || {
        let _ = io::copy(&mut input, &mut to);
        // The window is done with it, and reads no answer any more.
        let _ = to.shutdown(Shutdown::Both);
    })?;
    let _ = io::copy(&mut from, &mut channel);
    channel.close();
    let _ = daemon.shutdown(Shutdown::Both);
    Ok(())
}
