//! The programs of a login shell. macOS starts an app from the Finder, and a
//! program over SSH, with the system's own folders on `PATH` alone, so Homebrew's
//! Git, language servers and agents would be missing.

use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{LazyLock, mpsc};
use std::thread;
use std::time::Duration;

/// What marks the line, among what a shell's start files print.
const MARK: &str = "outpost-path=";
/// The daemon's starter waits for five seconds.
const PATIENCE: Duration = Duration::from_secs(3);

/// The `PATH` of the user's login shell, where this program was started without
/// it; asked once.
pub fn login_path() -> Option<&'static OsStr> {
    static PATH: LazyLock<Option<OsString>> = LazyLock::new(|| {
        if !cfg!(target_os = "macos") || !is_bare(&std::env::var_os("PATH")?) {
            return None;
        }
        let shell = std::env::var_os("SHELL").filter(|shell| !shell.is_empty());
        ask(&shell.unwrap_or_else(|| "/bin/zsh".into()), PATIENCE)
    });
    PATH.as_deref()
}

/// Runs `program`, found as the user's login shell would find it.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    if let Some(path) = login_path() {
        command.env("PATH", path);
    }
    command
}

fn is_bare(path: &OsStr) -> bool {
    let system = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(OsStr::new);
    std::env::split_paths(path).all(|folder| system.contains(&folder.as_os_str()))
}

fn ask(shell: &OsStr, patience: Duration) -> Option<OsString> {
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", &format!("printf '\\n{MARK}%s\\n' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut output = child.stdout.take()?;
    let (tell, told) = mpsc::channel();
    thread::spawn(move || {
        let mut text = Vec::new();
        let _ = output.read_to_end(&mut text);
        let _ = tell.send(text);
    });
    let text = told.recv_timeout(patience);
    if text.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    let text = String::from_utf8(text.ok()?).ok()?;
    let path = text.lines().rev().find_map(|line| line.strip_prefix(MARK))?;
    (!path.is_empty()).then(|| path.into())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn knows_the_path_that_macos_gives() {
        assert!(is_bare(OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin")));
        assert!(!is_bare(OsStr::new("/opt/homebrew/bin:/usr/bin:/bin")));
    }

    #[test]
    fn finds_the_path_among_what_a_shell_prints_and_gives_up_on_a_slow_one() {
        let shell = std::env::temp_dir().join(format!("op-login-{}", std::process::id()));
        let write = |line: &str| {
            let text = format!("#!/bin/sh\n{line}\nexport PATH=/opt/tools:/usr/bin\neval \"$4\"\n");
            std::fs::write(&shell, text).unwrap();
            std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        write("echo Welcome");
        let found = ask(shell.as_os_str(), Duration::from_secs(10));
        assert_eq!(found.as_deref(), Some(OsStr::new("/opt/tools:/usr/bin")));
        write("exec sleep 30");
        assert_eq!(ask(shell.as_os_str(), Duration::from_millis(100)), None);
        std::fs::remove_file(&shell).unwrap();
    }
}
