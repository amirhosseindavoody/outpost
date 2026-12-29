//! Finding this computer's daemon, and starting it. It listens on a Unix socket,
//! which Windows has too.

use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(unix)]
pub use std::os::unix::net::{UnixListener as Listener, UnixStream as Stream};
#[cfg(windows)]
pub use uds_windows::{UnixListener as Listener, UnixStream as Stream};

/// The private folder of the daemon's socket and lock.
pub fn runtime_dir() -> io::Result<PathBuf> {
    let named = |name| env::var_os(name).filter(|dir| !dir.is_empty()).map(PathBuf::from);
    let path = named("OUTPOST_RUNTIME_DIR")
        .or_else(|| Some(named("XDG_RUNTIME_DIR")?.join("outpost")))
        .map_or_else(own_folder, Ok)?;
    if !path.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "runtime directory must be absolute",
        ));
    }
    make_private(&path)?;
    Ok(path)
}

#[cfg(unix)]
fn own_folder() -> io::Result<PathBuf> {
    Ok(PathBuf::from(format!("/tmp/outpost-{}", rustix::process::geteuid().as_raw())))
}

#[cfg(unix)]
fn make_private(path: &std::path::Path) -> io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    let meta = fs::symlink_metadata(path)?;
    let own = meta.uid() == rustix::process::geteuid().as_raw();
    if !meta.is_dir() || !own || meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{} must be a private directory owned by the daemon user",
                path.display()
            ),
        ));
    }
    Ok(())
}

/// Windows keeps a user's own folders closed to others.
#[cfg(windows)]
fn own_folder() -> io::Result<PathBuf> {
    let local = env::var_os("LOCALAPPDATA")
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "LOCALAPPDATA is not set"))?;
    Ok(PathBuf::from(local).join("outpost").join("run"))
}

#[cfg(windows)]
fn make_private(path: &std::path::Path) -> io::Result<()> {
    fs::create_dir_all(path)
}

/// Whether an error from connecting means that no daemon listens there.
pub fn nobody(error: &io::Error) -> bool {
    use io::ErrorKind::{ConnectionRefused, InvalidInput, NotFound};
    matches!(error.kind(), NotFound | ConnectionRefused)
        || (cfg!(windows) && error.kind() == InvalidInput)
}

/// Keeps this program's own input and output from the programs it starts. A
/// daemon that held them would keep the SSH session open that started it.
#[cfg(windows)]
fn keep_own_handles() {
    use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
    use windows_sys::Win32::System::Console::{
        GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
    };
    for name in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: both calls take any handle, and fail on none or a closed one.
        unsafe { SetHandleInformation(GetStdHandle(name), HANDLE_FLAG_INHERIT, 0) };
    }
}

/// Starts a program that outlives the one that started it.
fn detached(program: &OsStr) -> Command {
    let mut command = Command::new(program);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    {
        keep_own_handles();
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x200;
        const CREATE_NO_WINDOW: u32 = 0x800_0000;
        std::os::windows::process::CommandExt::creation_flags(
            &mut command,
            CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW,
        );
        // The folder it starts in can't be removed while it runs.
        if let Some(home) = env::home_dir() {
            command.current_dir(home);
        }
    }
    command
}

pub fn connect_existing() -> io::Result<Stream> {
    let socket = runtime_dir()?.join("outpostd.sock");
    Stream::connect(&socket)
}

pub fn wait_until_stopped() -> io::Result<()> {
    wait_until_stopped_in(&runtime_dir()?)
}

pub fn wait_until_stopped_in(dir: &std::path::Path) -> io::Result<()> {
    let socket = dir.join("outpostd.sock");
    let lock_path = dir.join("outpostd.lock");
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match Stream::connect(&socket) {
            Ok(_) => {}
            Err(error) if nobody(&error) =>
            {
                match fs::OpenOptions::new().write(true).open(&lock_path) {
                    Ok(lock) => {
                        match lock.try_lock() {
                            Ok(()) => return Ok(()),
                            Err(fs::TryLockError::WouldBlock) => {}
                            Err(fs::TryLockError::Error(error)) => return Err(error),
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

pub fn connect_or_start(daemon: &OsStr) -> io::Result<Stream> {
    let socket = runtime_dir()?.join("outpostd.sock");
    match Stream::connect(&socket) {
        Ok(stream) => return Ok(stream),
        Err(error) if nobody(&error) => {}
        Err(error) => return Err(error),
    }
    let mut child = detached(daemon)
        .arg("--socket")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match Stream::connect(&socket) {
            Ok(stream) => {
                // A concurrent launch can leave a short-lived child to reap.
                thread::spawn(move || {
                    let _ = child.wait();
                });
                return Ok(stream);
            }
            Err(error) if !nobody(&error) => return Err(error),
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
