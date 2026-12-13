//! Shared Unix socket discovery and attach-or-start behavior.

use std::env;
use std::ffi::OsStr;
use std::fs::{self, DirBuilder};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

pub fn runtime_dir() -> io::Result<PathBuf> {
    let uid = rustix::process::geteuid().as_raw();
    let path = if let Some(dir) = env::var_os("OUTPOST_RUNTIME_DIR").filter(|d| !d.is_empty()) {
        PathBuf::from(dir)
    } else if let Some(dir) = env::var_os("XDG_RUNTIME_DIR").filter(|d| !d.is_empty()) {
        PathBuf::from(dir).join("outpost")
    } else {
        PathBuf::from(format!("/tmp/outpost-{uid}"))
    };
    if !path.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "runtime directory must be absolute",
        ));
    }
    match DirBuilder::new().mode(0o700).create(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{} must be a private directory owned by the daemon user",
                path.display()
            ),
        ));
    }
    Ok(path)
}

pub fn connect_existing() -> io::Result<UnixStream> {
    let socket = runtime_dir()?.join("outpostd.sock");
    UnixStream::connect(&socket)
}

pub fn wait_until_stopped() -> io::Result<()> {
    wait_until_stopped_in(&runtime_dir()?)
}

pub fn wait_until_stopped_in(dir: &std::path::Path) -> io::Result<()> {
    let socket = dir.join("outpostd.sock");
    let lock_path = dir.join("outpostd.lock");
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match UnixStream::connect(&socket) {
            Ok(_) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                match fs::OpenOptions::new().write(true).open(&lock_path) {
                    Ok(lock) => {
                        match rustix::fs::flock(
                            &lock,
                            rustix::fs::FlockOperation::NonBlockingLockExclusive,
                        ) {
                            Ok(()) => return Ok(()),
                            Err(rustix::io::Errno::WOULDBLOCK) => {}
                            Err(error) => return Err(error.into()),
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                    Err(error) => return Err(error),
                }
            }
            Err(error) => return Err(error),
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "timed out waiting for outpostd to stop",
            ));
        }
        thread::sleep(Duration::from_millis(15));
    }
}

pub fn connect_or_start(daemon: &OsStr) -> io::Result<UnixStream> {
    let socket = runtime_dir()?.join("outpostd.sock");
    match UnixStream::connect(&socket) {
        Ok(stream) => return Ok(stream),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) => {}
        Err(error) => return Err(error),
    }
    let mut child = Command::new(daemon)
        .arg("--socket")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match UnixStream::connect(&socket) {
            Ok(stream) => {
                // A concurrent launch can leave a short-lived child to reap.
                thread::spawn(move || {
                    let _ = child.wait();
                });
                return Ok(stream);
            }
            Err(error)
                if !matches!(
                    error.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) =>
            {
                return Err(error);
            }
            Err(_) => {}
        }
        if let Some(status) = child.try_wait()?
            && !status.success()
        {
            return Err(io::Error::other(format!(
                "outpostd exited with {status}; run outpostd --socket to see its startup error"
            )));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("waiting for {}", socket.display()),
            ));
        }
        thread::sleep(Duration::from_millis(25));
    }
}
