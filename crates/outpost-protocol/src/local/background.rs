//! Starting a program that works in the background, without a window of its own.

use std::ffi::OsStr;
use std::process::Command;

/// Runs `program` without opening a window. On Windows a command line program
/// that starts from a program with no console, as outpost's window is, gets a
/// new console, which shows as a terminal that comes, takes the keyboard and
/// goes. So nothing here calls `Command::new` but this function;
/// `tests/background.rs` looks for others.
pub fn background(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut, reason = "Windows changes it")]
    let mut command = Command::new(program);
    #[cfg(windows)]
    if !has_console() {
        use std::os::windows::process::CommandExt as _;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    command
}

/// Whether this program has a console, seen or not, as the daemon does. What it
/// starts shares that one, which is quicker than making another for each.
#[cfg(windows)]
fn has_console() -> bool {
    // SAFETY: it takes nothing, and answers 0 where there is no console.
    unsafe { windows_sys::Win32::System::Console::GetConsoleCP() != 0 }
}
