//! Starting a program that outlives the one that started it, and that keeps
//! nothing of it open.

use std::ffi::OsStr;
use std::io;

#[cfg(unix)]
pub(crate) use std::process::Child;
#[cfg(windows)]
pub(crate) use on_windows::start;

/// Starts `program` with `argument`, in a process group of its own.
#[cfg(unix)]
pub(crate) fn start(program: &OsStr, argument: &str) -> io::Result<Child> {
    use std::process::{Command, Stdio};
    let mut command = Command::new(program);
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command
        .arg(argument)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

#[cfg(windows)]
mod on_windows {
    use super::{OsStr, io};
    use std::os::windows::ffi::OsStrExt as _;
    use std::os::windows::io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle};
    use std::process::ExitStatus;
    use windows_sys::Win32::Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CreateProcessW, GetExitCodeProcess, INFINITE,
        PROCESS_INFORMATION, STARTUPINFOW, TerminateProcess, WaitForSingleObject,
    };

    pub(crate) struct Child(OwnedHandle);

    fn wide(text: &OsStr) -> Vec<u16> {
        text.encode_wide().chain([0]).collect()
    }

    /// Starts `program` with `argument`. The standard library's `Command` hands
    /// down every handle this process was itself given, such as the output of an
    /// SSH session, which then stays open for as long as the program runs.
    pub(crate) fn start(program: &OsStr, argument: &str) -> io::Result<Child> {
        let mut line = std::ffi::OsString::from("\"");
        line.push(program);
        line.push(format!("\" {argument}"));
        let mut line = wide(&line);
        // The folder it starts in can't be removed while it runs.
        let home = std::env::home_dir().map(|home| wide(home.as_os_str()));
        // SAFETY: all of these are plain data, for which zero is a value.
        let (mut startup, mut made): (STARTUPINFOW, PROCESS_INFORMATION) = unsafe { std::mem::zeroed() };
        startup.cb = size_of::<STARTUPINFOW>() as u32;
        let mut create = |flags| {
            // SAFETY: the strings end in a zero and outlive the call.
            let started = unsafe {
                CreateProcessW(
                    std::ptr::null(),
                    line.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    0,
                    CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | flags,
                    std::ptr::null(),
                    home.as_ref().map_or(std::ptr::null(), |home| home.as_ptr()),
                    &startup,
                    &mut made,
                )
            };
            if started == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
        };
        // What an SSH session starts ends with it, unless it leaves the
        // session's job. A job that lets none leave refuses the first try.
        create(CREATE_BREAKAWAY_FROM_JOB).or_else(|_| create(0))?;
        // SAFETY: both handles are new and no one else's.
        unsafe {
            drop(OwnedHandle::from_raw_handle(made.hThread));
            Ok(Child(OwnedHandle::from_raw_handle(made.hProcess)))
        }
    }

    impl Child {
        fn wait_for(&self, milliseconds: u32) -> io::Result<Option<ExitStatus>> {
            // SAFETY: the handle is open for as long as `self` lives.
            match unsafe { WaitForSingleObject(self.0.as_raw_handle(), milliseconds) } {
                WAIT_TIMEOUT => return Ok(None),
                WAIT_OBJECT_0 => {}
                _ => return Err(io::Error::last_os_error()),
            }
            let mut code = 0;
            // SAFETY: as above, and `code` is a place for the answer.
            if unsafe { GetExitCodeProcess(self.0.as_raw_handle(), &mut code) } == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Some(std::os::windows::process::ExitStatusExt::from_raw(code)))
        }

        pub(crate) fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
            self.wait_for(0)
        }

        pub(crate) fn wait(&mut self) -> io::Result<Option<ExitStatus>> {
            self.wait_for(INFINITE)
        }

        pub(crate) fn kill(&mut self) -> io::Result<()> {
            // SAFETY: the handle is open for as long as `self` lives.
            match unsafe { TerminateProcess(self.0.as_raw_handle(), 1) } {
                0 => Err(io::Error::last_os_error()),
                _ => Ok(()),
            }
        }
    }
}
