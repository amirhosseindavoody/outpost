//! Running a command on the computer that has the folder: over SSH, or with
//! `wsl.exe` in a WSL distribution of this computer (`wsl:<distribution>`).

use outpost_protocol::base64;
use std::collections::BTreeSet;
use std::ffi::OsString;
use std::io;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;

const WSL: &str = "wsl:";

/// The WSL distribution that `host` names.
pub fn distribution(host: &str) -> Option<&str> {
    host.strip_prefix(WSL).filter(|name| !name.is_empty())
}

/// What an error calls the way to `host`.
pub(crate) fn way(host: &str) -> &'static str {
    if distribution(host).is_some() { "WSL" } else { "SSH" }
}

fn wsl() -> OsString {
    std::env::var_os("OUTPOST_WSL").unwrap_or_else(|| "wsl.exe".into())
}

/// No console window for a program that a window starts.
pub(crate) fn quiet(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let _ = command;
}

/// `sh` running `script` on `host`, in the home folder.
pub(crate) fn shell(host: &str, script: &str) -> Command {
    let mut command;
    if let Some(name) = distribution(host) {
        // wsl.exe takes quotes, dollars and line ends apart, so it gets none
        // of the script's own.
        let script = base64::encode(format!("cd\n{script}").as_bytes());
        command = Command::new(wsl());
        command.args(["--distribution", name, "--exec", "sh", "-c"]);
        command.arg(format!("eval \"$(echo {script} | base64 -d)\""));
    } else {
        return remote(host, &format!(
            "sh -c \"{}\"",
            script.replace('\\', "\\\\").replace('"', "\\\"").replace('$', "\\$").replace('`', "\\`")
        ));
    }
    quiet(&mut command);
    command
}

/// `line` for the shell of `host`'s SSH server.
pub(crate) fn remote(host: &str, line: &str) -> Command {
    let mut command = Command::new("ssh");
    command.args(["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--"]);
    command.arg(crate::ssh_destination(host)).arg(line);
    quiet(&mut command);
    command
}

/// Copies `file` to `place` on `host`.
pub(crate) fn copy(host: &str, file: &Path, place: &str) -> io::Result<Command> {
    // From its folder, since `scp` takes what is before a colon for a host.
    let file = std::path::absolute(file)?;
    let mut command = Command::new("scp");
    command.args(["-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--"]);
    command.current_dir(file.parent().unwrap_or(&file));
    command.arg(file.file_name().unwrap_or_default()).arg(format!("{host}:{place}"));
    quiet(&mut command);
    Ok(command)
}

/// The hosts that said they run Windows.
static WINDOWS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub(crate) fn known_windows(host: &str) -> bool {
    WINDOWS.lock().unwrap_or_else(|error| error.into_inner()).contains(host)
}

/// Asks `host` whether it runs Windows, once something for Linux failed there.
pub(crate) fn is_windows(host: &str) -> bool {
    if known_windows(host) || distribution(host).is_some() {
        return known_windows(host);
    }
    let told = remote(host, crate::windows_host::NAME).output();
    let windows = told.is_ok_and(|told| String::from_utf8_lossy(&told.stdout).contains("Windows_NT"));
    if windows {
        WINDOWS.lock().unwrap_or_else(|error| error.into_inner()).insert(host.to_owned());
    }
    windows
}

/// The WSL distributions of this computer, the default one first.
pub fn distributions() -> Vec<String> {
    if !cfg!(windows) && std::env::var_os("OUTPOST_WSL").is_none() {
        return Vec::new();
    }
    let mut command = Command::new(wsl());
    command.args(["--list", "--quiet"]);
    quiet(&mut command);
    match command.output() {
        Ok(output) if output.status.success() => names(&output.stdout),
        _ => Vec::new(),
    }
}

/// `wsl --list --quiet` prints UTF-16. Docker's own distributions hold no work.
fn names(output: &[u8]) -> Vec<String> {
    let wide = output.iter().skip(1).step_by(2).filter(|byte| **byte == 0).count() * 2 > output.len() / 2;
    let text = if wide {
        let units: Vec<u16> = output.as_chunks::<2>().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(output).into_owned()
    };
    text.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && !name.starts_with("docker-desktop"))
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Target;

    #[test]
    fn reads_the_list_in_utf_16() {
        let wide = |text: &str| text.encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>();
        assert_eq!(names(&wide("Ubuntu-24.04\r\ndocker-desktop\r\nAlpine\r\n")), ["Ubuntu-24.04", "Alpine"]);
        assert_eq!(names(b"Ubuntu\n"), ["Ubuntu"]);
        assert!(names(b"").is_empty());
    }

    #[test]
    fn a_distribution_is_a_host() {
        let target = Target::parse("wsl:Ubuntu-24.04:~/project").unwrap();
        assert_eq!(target, Target::Ssh { host: "wsl:Ubuntu-24.04".into(), path: "~/project".into() });
        assert_eq!(distribution("wsl:Ubuntu-24.04"), Some("Ubuntu-24.04"));
        assert_eq!(distribution("wsl"), None);
        // Without a name it is a host called wsl.
        assert_eq!(Target::parse("wsl:/srv").unwrap(), Target::Ssh { host: "wsl".into(), path: "/srv".into() });
    }

    #[test]
    fn a_script_reaches_the_distribution_whole() {
        let command = shell("wsl:Ubuntu", "echo \"$HOME\" 'a b'");
        let args: Vec<_> = command.get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        assert_eq!(args[..5], ["--distribution", "Ubuntu", "--exec", "sh", "-c"]);
        let output = Command::new("sh").arg("-c").arg(&args[5]).env("HOME", "/").output();
        if let Ok(output) = output {
            assert_eq!(String::from_utf8_lossy(&output.stdout), "/ a b\n");
        }
    }
}
