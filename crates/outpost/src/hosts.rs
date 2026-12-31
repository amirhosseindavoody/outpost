//! Running a command on the computer that has the folder: over SSH, or with
//! `wsl.exe` in a WSL distribution of this computer (`wsl:<distribution>`).

use crate::ask::openssh;
use outpost_protocol::{base64, local::background};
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

/// `sh` running `script` on `host`, in the home folder.
pub(crate) fn shell(host: &str, script: &str) -> Command {
    let mut command;
    if let Some(name) = distribution(host) {
        // wsl.exe takes quotes, dollars and line ends apart, so it gets none
        // of the script's own.
        let script = base64::encode(format!("cd\n{script}").as_bytes());
        command = background(wsl());
        command.args(["--distribution", name, "--exec", "sh", "-c"]);
        command.arg(format!("eval \"$(echo {script} | base64 -d)\""));
    } else {
        return remote(host, &for_any_shell(script));
    }
    command
}

/// The longest word in a line for a host. The C shell of old had no room for more than 1024.
const WORD_LIMIT: usize = 500;

/// `script` as one line that the user's login shell on the host hands to `sh`
/// unchanged, whatever that shell is. csh ends a quoted text at a line end and
/// takes no `\\` in it, and `!` stands for its history even there, so all but
/// plain characters go as numbers that `printf` turns back.
fn for_any_shell(script: &str) -> String {
    let mut line = String::from("sh -c 'eval \"$(printf %b \"$@\")\"' sh '");
    let mut word = 0;
    for byte in script.bytes() {
        let plain = byte.is_ascii_alphanumeric() || b" _-./,:=+".contains(&byte);
        let text = if plain { char::from(byte).to_string() } else { format!("\\0{byte:03o}") };
        if word + text.len() > WORD_LIMIT {
            line.push_str("' '");
            word = 0;
        }
        word += text.len();
        line.push_str(&text);
    }
    line + "'"
}

/// `line` for the shell of `host`'s SSH server.
pub(crate) fn remote(host: &str, line: &str) -> Command {
    let mut command = openssh("ssh", host);
    command.args(["-T", "--"]).arg(crate::ssh_destination(host)).arg(line);
    command
}

/// An `ssh` that runs nothing on `host` and does what `options` say.
pub fn tunnel(host: &str, options: &[&str]) -> Command {
    let mut command = openssh("ssh", host);
    command.args(["-N", "-T"]).args(options).arg("--").arg(crate::ssh_destination(host));
    command
}

/// Copies `file` to `place` on `host`.
pub(crate) fn copy(host: &str, file: &Path, place: &str) -> io::Result<Command> {
    // From its folder, since `scp` takes what is before a colon for a host.
    let file = std::path::absolute(file)?;
    let mut command = openssh("scp", host);
    command.args(["-q", "--"]);
    command.current_dir(file.parent().unwrap_or(&file));
    command.arg(file.file_name().unwrap_or_default()).arg(format!("{host}:{place}"));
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
    let mut command = background(wsl());
    command.args(["--list", "--quiet"]);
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

    /// Runs `script` as an SSH server does for a user with the login shell `shell`.
    #[cfg(unix)]
    fn through(shell: &str, script: &str) -> Option<std::process::Output> {
        let output = Command::new(shell).args(["-c", &for_any_shell(script)]).env("HOME", "/").output();
        output.inspect_err(|error| eprintln!("{shell} is not here, so it is not tested: {error}")).ok()
    }

    #[cfg(unix)]
    #[test]
    fn a_script_survives_every_login_shell() {
        let script = "set -eu\nsay() { printf '%s\\n' \"$1\"; }\n# isn't \"closed\nsay \"$HOME\"\ncase x in\nx) say 'a  b!c `d` \\\\ é %b';;\nesac\ncat\n";
        let long = format!("{script}say {}\n", "word.".repeat(1000));
        for shell in ["sh", "bash", "dash", "zsh", "ksh", "csh", "bsd-csh", "tcsh", "fish"] {
            for (script, end) in [(script, String::new()), (&long, "word.".repeat(1000) + "\n")] {
                let Some(output) = through(shell, script) else { continue };
                let told = String::from_utf8_lossy(&output.stdout);
                let error = String::from_utf8_lossy(&output.stderr);
                assert_eq!(told, format!("/\na  b!c `d` \\\\ é %b\n{end}"), "{shell}: {error}");
            }
        }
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
