//! Automatic installation of the Linux daemon over OpenSSH.

use anyhow::{Context, Result, bail, ensure};
use std::env;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

fn expected_version() -> String {
    format!(
        "outpostd {} (protocol {})",
        env!("CARGO_PKG_VERSION"),
        outpost_protocol::VERSION
    )
}

// The lock owner is verified against its open descriptor as inode numbers can
// overlap between filesystems. Only the owner of outpostd.lock is considered.
const PROBE: &str = r#"
set -eu
os=$(uname -s)
[ "$os" = Linux ] || { echo "unsupported remote operating system $os" >&2; exit 1; }
arch=$(uname -m)
bin="$HOME/.local/share/outpost/bin/outpostd"
if [ ! -x "$bin" ]; then bin=$(command -v outpostd || true); fi
version=missing
if [ -n "$bin" ] && [ -x "$bin" ]; then version=$("$bin" --version 2>/dev/null || true); fi
runtime=${OUTPOST_RUNTIME_DIR:-${XDG_RUNTIME_DIR:+$XDG_RUNTIME_DIR/outpost}}
if [ -z "$runtime" ]; then runtime=/tmp/outpost-$(id -u); fi
lock=$runtime/outpostd.lock
case "$runtime" in /*) ;; *) echo "runtime directory must be absolute" >&2; exit 1;; esac
if [ -e "$runtime" ] || [ -L "$runtime" ]; then
  [ ! -L "$runtime" ] && [ -d "$runtime" ] || { echo "runtime directory must be a directory, not a symlink" >&2; exit 1; }
  owner=$(stat -c %u "$runtime")
  mode=$(stat -c %a "$runtime")
  [ "$owner" = "$(id -u)" ] && [ $((0$mode & 077)) -eq 0 ] || { echo "runtime directory must be private and owned by the daemon user" >&2; exit 1; }
fi
[ ! -L "$lock" ] || { echo "daemon lock must not be a symlink" >&2; exit 1; }
pid=
running=missing
start=
[ -r /proc/locks ] || { echo "Cannot inspect Linux daemon locks" >&2; exit 1; }
if [ -f "$lock" ]; then
  inode=$(stat -c %i "$lock")
  for candidate in $(awk -v inode="$inode" '{split($6, a, ":"); if (a[3] == inode && $5 > 0) print $5}' /proc/locks); do
    for fd in /proc/$candidate/fd/*; do
      if [ "$fd" -ef "$lock" ]; then
        pid=$candidate
        running=$(/proc/$pid/exe --version 2>/dev/null || true)
        start=$(sed 's/^.*) //' "/proc/$pid/stat" | awk '{print $20}')
        break 2
      fi
    done
  done
fi
printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n' "$os" "$arch" "$bin" "$version" "$pid" "$running" "$start"
"#;

const CREATE_TEMP: &str = r#"
set -eu
umask 077
mkdir -p "$HOME/.local/share/outpost/bin"
mktemp "$HOME/.local/share/outpost/bin/.outpostd.XXXXXXXX"
"#;

const INSTALL: &str = r#"
set -eu
tmp=$1
expected=$2
approved_pid=$3
approved_version=$4
approved_start=$5
case "$tmp" in "$HOME"/.local/share/outpost/bin/.outpostd.*) ;; *) exit 2;; esac
trap 'rm -f -- "$tmp"' EXIT HUP INT TERM
chmod 700 "$tmp"
actual=$("$tmp" --version)
[ "$actual" = "$expected" ] || { echo "Uploaded daemon version is $actual, expected $expected" >&2; exit 1; }
runtime=${OUTPOST_RUNTIME_DIR:-${XDG_RUNTIME_DIR:+$XDG_RUNTIME_DIR/outpost}}
if [ -z "$runtime" ]; then runtime=/tmp/outpost-$(id -u); fi
lock=$runtime/outpostd.lock
umask 077
case "$runtime" in /*) ;; *) echo "runtime directory must be absolute" >&2; exit 1;; esac
if [ ! -e "$runtime" ] && [ ! -L "$runtime" ]; then mkdir -m 700 -- "$runtime" || [ -d "$runtime" ]; fi
if [ -e "$runtime" ] || [ -L "$runtime" ]; then
  [ ! -L "$runtime" ] && [ -d "$runtime" ] || { echo "runtime directory must be a directory, not a symlink" >&2; exit 1; }
  owner=$(stat -c %u "$runtime")
  mode=$(stat -c %a "$runtime")
  [ "$owner" = "$(id -u)" ] && [ $((0$mode & 077)) -eq 0 ] || { echo "runtime directory must be private and owned by the daemon user" >&2; exit 1; }
fi
[ ! -L "$lock" ] || { echo "daemon lock must not be a symlink" >&2; exit 1; }
[ -r /proc/locks ] || { echo "Cannot inspect Linux daemon locks" >&2; exit 1; }
if [ -f "$lock" ]; then
  inode=$(stat -c %i "$lock")
  for candidate in $(awk -v inode="$inode" '{split($6, a, ":"); if (a[3] == inode && $5 > 0) print $5}' /proc/locks); do
    for fd in /proc/$candidate/fd/*; do
      if [ "$fd" -ef "$lock" ]; then
        version=$(/proc/$candidate/exe --version 2>/dev/null || true)
        start=$(sed 's/^.*) //' "/proc/$candidate/stat" | awk '{print $20}')
        [ "$candidate" = "$approved_pid" ] && [ "$version" = "$approved_version" ] && [ "$start" = "$approved_start" ] || { echo "Running daemon changed; confirmation required" >&2; exit 1; }
        kill "$candidate"
        for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
          if ! awk -v inode="$inode" -v pid="$candidate" 'BEGIN {found=0} {split($6, a, ":"); if (a[3] == inode && $5 == pid) found=1} END {exit !found}' /proc/locks; then break; fi
          sleep 0.1
        done
        break 2
      fi
    done
  done
fi
"$tmp" --install-into "$lock" "$tmp" "$HOME/.local/share/outpost/bin/outpostd"
"#;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunningDaemon {
    pub pid: u32,
    pub version: String,
    pub start_time: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Preparation {
    Ready,
    ConfirmationRequired(RunningDaemon),
}

struct Probe {
    architecture: Architecture,
    installed_version: String,
    running: Option<RunningDaemon>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Architecture {
    X86_64,
    Aarch64,
}

impl Architecture {
    fn from_uname(value: &str) -> Result<Self> {
        match value {
            "x86_64" | "amd64" => Ok(Self::X86_64),
            "aarch64" | "arm64" => Ok(Self::Aarch64),
            _ => bail!("unsupported Linux architecture {value}"),
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::X86_64 => "x86_64",
            Self::Aarch64 => "aarch64",
        }
    }
    fn machine(self) -> u16 {
        match self {
            Self::X86_64 => 62,
            Self::Aarch64 => 183,
        }
    }
}

fn parse_probe(output: &str) -> Result<Probe> {
    let lines: Vec<_> = output.lines().collect();
    ensure!(lines.len() == 7, "invalid remote daemon probe response");
    ensure!(
        lines[0] == "Linux",
        "unsupported remote operating system {}",
        lines[0]
    );
    let architecture = Architecture::from_uname(lines[1])?;
    let running = if lines[4].is_empty() {
        None
    } else {
        Some(RunningDaemon {
            pid: lines[4].parse().context("invalid running daemon PID")?,
            version: lines[5].into(),
            start_time: lines[6]
                .parse()
                .context("invalid running daemon start time")?,
        })
    };
    Ok(Probe {
        architecture,
        installed_version: lines[3].into(),
        running,
    })
}

fn command(host: &str, script: &str) -> Command {
    let mut command = Command::new("ssh");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command.args([
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "--",
        &super::ssh_destination(host),
        &format!(
            "sh -c \"{}\"",
            script
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('$', "\\$")
                .replace('`', "\\`")
        ),
    ]);
    command
}

fn run(host: &str, script: &str) -> Result<String> {
    let output = command(host, script)
        .output()
        .context("launch OpenSSH client")?;
    ensure!(
        output.status.success(),
        "SSH command failed: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    String::from_utf8(output.stdout).context("remote output is not UTF-8")
}

/// The daemon to install on a Linux computer: one that came with this program,
/// was put in the cache, or belongs to this version's release.
fn artifact(architecture: Architecture) -> Result<PathBuf> {
    let mut kept = None;
    let mut candidates = Vec::new();
    if let Some(path) = env::var_os("OUTPOST_DAEMON_ARTIFACT") {
        candidates.push(PathBuf::from(path));
    }
    if let Some(path) = env::var_os("OUTPOST_DAEMON") {
        candidates.push(PathBuf::from(path));
    }
    if let Some(cache) = env::var_os("XDG_CACHE_HOME").or_else(|| {
        env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache").into_os_string())
    }) {
        let path = PathBuf::from(cache).join("outpost").join(daemon_cache_name(architecture));
        kept = Some(path.clone());
        candidates.push(path);
    }
    if let Ok(exe) = env::current_exe() {
        candidates.push(exe.with_file_name("outpostd"));
    }
    candidates.extend(crate::desktop::companion(&format!("outpostd-linux-{}", architecture.name())));
    for path in candidates {
        if valid_elf(&path, architecture) {
            return Ok(path);
        }
    }
    let missing = match kept.map(|path| download(architecture, path)) {
        Some(Ok(path)) => return Ok(path),
        Some(Err(error)) => format!(" ({error:#})"),
        None => String::new(),
    };
    bail!(
        "no compatible Linux {} daemon found{missing}; set OUTPOST_DAEMON_ARTIFACT to a matching outpostd binary or place it in the outpost cache",
        architecture.name()
    )
}

/// Fetches this version's daemon for `architecture` to `path`.
fn download(architecture: Architecture, path: PathBuf) -> Result<PathBuf> {
    let folder = path.parent().context("the cache has no folder")?.join(format!("daemon-{}", std::process::id()));
    std::fs::create_dir_all(&folder)?;
    let result = crate::update::download_daemon(architecture.name(), &folder)
        .and_then(|daemon| Ok(std::fs::rename(daemon, &path)?));
    let _ = std::fs::remove_dir_all(&folder);
    result.map(|()| path)
}

/// The Linux daemon for containers on this computer.
pub(crate) fn container_artifact() -> Result<PathBuf> {
    artifact(if cfg!(target_arch = "aarch64") { Architecture::Aarch64 } else { Architecture::X86_64 })
}

fn daemon_cache_name(architecture: Architecture) -> String {
    format!(
        "outpostd-{}-linux-{}",
        env!("CARGO_PKG_VERSION"),
        architecture.name()
    )
}

fn valid_elf(path: &Path, architecture: Architecture) -> bool {
    let mut header = [0; 20];
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    if file.read_exact(&mut header).is_err() {
        return false;
    }
    header[..6] == [0x7f, b'E', b'L', b'F', 2, 1]
        && u16::from_le_bytes([header[18], header[19]]) == architecture.machine()
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Return the currently running remote daemon if any.
pub fn running(host: &str) -> Result<Option<RunningDaemon>> {
    super::Target::ssh(host, ".".into())?;
    let probe = parse_probe(&run(host, PROBE)?)?;
    Ok(probe.running)
}

/// Check, install and upgrade a remote daemon. Call again with the exact
/// returned running daemon to authorize replacing it. The remote rechecks the
/// lock owner immediately before stopping it.
pub fn prepare(host: &str, approved: Option<&RunningDaemon>) -> Result<Preparation> {
    // Use the same validation as user-provided SSH targets.
    super::Target::ssh(host, ".".into())?;
    let probe = parse_probe(&run(host, PROBE)?)?;
    if probe.installed_version == expected_version()
        && probe
            .running
            .as_ref()
            .is_none_or(|running| running.version == expected_version())
    {
        return Ok(Preparation::Ready);
    }
    if let Some(running) = &probe.running
        && approved != Some(running)
    {
        return Ok(Preparation::ConfirmationRequired(running.clone()));
    }
    let binary = artifact(probe.architecture)?;
    upload_and_install(host, &binary, &expected_version(), approved)?;
    Ok(Preparation::Ready)
}

/// Install `binary` on `host`. `expected_version` must match `outpostd --version` on that host.
/// Call again with the running daemon to allow the install to stop it.
pub fn install_daemon(
    host: &str,
    binary: &Path,
    expected_version: &str,
    approved: Option<&RunningDaemon>,
) -> Result<Preparation> {
    super::Target::ssh(host, ".".into())?;
    ensure!(binary.is_file(), "daemon binary is missing");
    ensure!(
        valid_remote_version(expected_version),
        "invalid daemon version"
    );
    let probe = parse_probe(&run(host, PROBE)?)?;
    if probe.installed_version == expected_version
        && probe
            .running
            .as_ref()
            .is_none_or(|running| running.version == expected_version)
    {
        return Ok(Preparation::Ready);
    }
    if let Some(running) = &probe.running
        && approved != Some(running)
    {
        return Ok(Preparation::ConfirmationRequired(running.clone()));
    }
    upload_and_install(host, binary, expected_version, approved)?;
    Ok(Preparation::Ready)
}

/// CPU name of the remote Linux host: `x86_64` or `aarch64`.
pub fn remote_arch(host: &str) -> Result<String> {
    super::Target::ssh(host, ".".into())?;
    Ok(parse_probe(&run(host, PROBE)?)?
        .architecture
        .name()
        .to_owned())
}

fn valid_remote_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.chars().all(|c| c.is_ascii() && !c.is_control())
}

fn upload_and_install(
    host: &str,
    binary: &Path,
    expected_version: &str,
    approved: Option<&RunningDaemon>,
) -> Result<()> {
    let temp = run(host, CREATE_TEMP)?.trim().to_owned();
    ensure!(temp.starts_with('/'), "invalid remote temporary file path");
    let upload = format!("umask 077; cat > {}", quote(&temp));
    let mut child = command(host, &upload)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .context("start daemon upload")?;
    let result = (|| -> Result<()> {
        let mut input = child.stdin.take().context("open SSH upload input")?;
        std::io::copy(&mut File::open(binary)?, &mut input)?;
        input.flush()?;
        drop(input);
        ensure!(child.wait()?.success(), "daemon upload failed");
        Ok(())
    })();
    if let Err(error) = result {
        let _ = child.kill();
        let _ = child.wait();
        let _ = run(host, &format!("rm -f -- {}", quote(&temp)));
        return Err(error);
    }
    let pid = approved
        .map(|running| running.pid.to_string())
        .unwrap_or_default();
    let version = approved
        .map(|running| running.version.as_str())
        .unwrap_or("");
    let start = approved
        .map(|running| running.start_time.to_string())
        .unwrap_or_default();
    let install = format!(
        "sh -c {} sh {} {} {} {} {}",
        quote(INSTALL),
        quote(&temp),
        quote(expected_version),
        quote(&pid),
        quote(version),
        quote(&start)
    );
    run(host, &install)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stands in for the uploaded daemon. Its `--install-into` step uses
    /// flock(1) in place of the real binary's own lock-then-rename, which
    /// outpostd's `install` tests cover.
    #[cfg(target_os = "linux")]
    const INSTALL_STUB: &str = "#!/bin/sh\nif [ \"$1\" = --install-into ]; then [ ! -L \"$2\" ] || exit 1; exec flock -n \"$2\" mv -- \"$3\" \"$4\"; fi\n";
    #[test]
    fn parses_remote_platform_and_running_daemon() {
        let probe = parse_probe(
            "Linux\nx86_64\n/usr/bin/outpostd\noutpostd 0.0.1\n123\noutpostd 0.0.1\n456\n",
        )
        .unwrap();
        assert_eq!(probe.architecture, Architecture::X86_64);
        assert_eq!(probe.running.unwrap().pid, 123);
        assert!(
            parse_probe("Linux\nx86_64\n\nmissing\n\nmissing\n\n")
                .unwrap()
                .running
                .is_none()
        );
        assert!(parse_probe("Darwin\narm64\n\nmissing\n\nmissing\n\n").is_err());
        assert!(parse_probe("Linux\nriscv64\n\nmissing\n\nmissing\n\n").is_err());
    }
    #[test]
    fn shell_quotes_host_output_safely() {
        assert_eq!(quote("a'b"), "'a'\\''b'");
    }
    #[test]
    fn accepts_only_matching_linux_elf() {
        let path = env::temp_dir().join(format!("outpost-elf-{}", std::process::id()));
        let mut header = [0; 20];
        header[..6].copy_from_slice(&[0x7f, b'E', b'L', b'F', 2, 1]);
        header[18..20].copy_from_slice(&62u16.to_le_bytes());
        std::fs::write(&path, header).unwrap();
        assert!(valid_elf(&path, Architecture::X86_64));
        assert!(!valid_elf(&path, Architecture::Aarch64));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn daemon_cache_name_matches_linux_arch() {
        assert_eq!(
            daemon_cache_name(Architecture::Aarch64),
            format!("outpostd-{}-linux-aarch64", env!("CARGO_PKG_VERSION"))
        );
        assert_eq!(
            daemon_cache_name(Architecture::X86_64),
            format!("outpostd-{}-linux-x86_64", env!("CARGO_PKG_VERSION"))
        );
    }
    #[cfg(target_os = "linux")]
    #[test]
    fn installation_checks_uploaded_version_before_replacing() {
        use std::os::unix::fs::PermissionsExt;
        let home = env::temp_dir().join(format!("outpost-install-test-{}", std::process::id()));
        let bin = home.join(".local/share/outpost/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let installed = bin.join("outpostd");
        std::fs::write(&installed, "old binary").unwrap();
        let uploaded = bin.join(".outpostd.test");
        let write_upload = |version: &str| {
            std::fs::write(
                &uploaded,
                format!("{INSTALL_STUB}printf '%s\\n' '{}'\n", version),
            )
            .unwrap();
            std::fs::set_permissions(&uploaded, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        let install = || {
            Command::new("sh")
                .args([
                    "-c",
                    INSTALL,
                    "sh",
                    uploaded.to_str().unwrap(),
                    &expected_version(),
                    "",
                    "",
                    "",
                ])
                .env("HOME", &home)
                .env("OUTPOST_RUNTIME_DIR", home.join("run"))
                .output()
                .unwrap()
        };
        write_upload("outpostd 0.0.0");
        assert!(!install().status.success());
        assert_eq!(std::fs::read_to_string(&installed).unwrap(), "old binary");
        assert!(!uploaded.exists());
        write_upload(&expected_version());
        let result = install();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert!(
            std::fs::read_to_string(&installed)
                .unwrap()
                .contains(&expected_version())
        );
        std::fs::remove_dir_all(home).unwrap();
    }
    #[cfg(target_os = "linux")]
    #[test]
    fn running_daemon_requires_explicit_matching_consent() {
        use std::os::unix::fs::PermissionsExt;
        use std::time::Duration;

        let home = env::temp_dir().join(format!("outpost-running-test-{}", std::process::id()));
        let bin = home.join(".local/share/outpost/bin");
        let runtime = home.join("runtime");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        let lock = runtime.join("outpostd.lock");
        let mut holder = Command::new("flock")
            .args(["-F", "-n"])
            .arg(&lock)
            .args(["sleep", "30"])
            .spawn()
            .unwrap();
        let pid = holder.id().to_string();
        let probe = || {
            Command::new("sh")
                .args(["-c", PROBE])
                .env("HOME", &home)
                .env("OUTPOST_RUNTIME_DIR", &runtime)
                .output()
                .unwrap()
        };
        let mut found = false;
        for _ in 0..100 {
            let output = probe();
            if String::from_utf8_lossy(&output.stdout).lines().nth(4) == Some(pid.as_str()) {
                found = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(found, "could not observe lock owner");
        let version = Command::new(format!("/proc/{pid}/exe"))
            .arg("--version")
            .output()
            .unwrap();
        let version = String::from_utf8(version.stdout).unwrap().trim().to_owned();
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
        let start = stat
            .rsplit_once(") ")
            .unwrap()
            .1
            .split_whitespace()
            .nth(19)
            .unwrap()
            .to_owned();
        let installed = bin.join("outpostd");
        let uploaded = bin.join(".outpostd.test");
        std::fs::write(&installed, "old binary").unwrap();
        let write_upload = || {
            std::fs::write(
                &uploaded,
                format!("{INSTALL_STUB}printf '%s\\n' '{}'\n", expected_version()),
            )
            .unwrap();
            std::fs::set_permissions(&uploaded, std::fs::Permissions::from_mode(0o700)).unwrap();
        };
        let install = |approved_pid: &str, approved_version: &str, approved_start: &str| {
            Command::new("sh")
                .args([
                    "-c",
                    INSTALL,
                    "sh",
                    uploaded.to_str().unwrap(),
                    &expected_version(),
                    approved_pid,
                    approved_version,
                    approved_start,
                ])
                .env("HOME", &home)
                .env("OUTPOST_RUNTIME_DIR", &runtime)
                .output()
                .unwrap()
        };
        write_upload();
        let denied = install("", "", "");
        assert!(!denied.status.success());
        assert!(holder.try_wait().unwrap().is_none());
        assert_eq!(std::fs::read_to_string(&installed).unwrap(), "old binary");
        write_upload();
        assert!(!install(&pid, &version, "0").status.success());
        assert!(holder.try_wait().unwrap().is_none());
        write_upload();
        let accepted = install(&pid, &version, &start);
        let _ = holder.wait();
        assert!(
            accepted.status.success(),
            "{}",
            String::from_utf8_lossy(&accepted.stderr)
        );
        assert!(
            std::fs::read_to_string(&installed)
                .unwrap()
                .contains(&expected_version())
        );
        std::fs::remove_dir_all(home).unwrap();
    }
    #[cfg(target_os = "linux")]
    #[test]
    fn rejects_insecure_runtime_and_symlink_lock() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let home = env::temp_dir().join(format!("outpost-security-test-{}", std::process::id()));
        let runtime = home.join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        let probe = || {
            Command::new("sh")
                .args(["-c", PROBE])
                .env("HOME", &home)
                .env("OUTPOST_RUNTIME_DIR", &runtime)
                .output()
                .unwrap()
        };
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!probe().status.success());
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        let unrelated = home.join("unrelated");
        std::fs::write(&unrelated, "untouched").unwrap();
        symlink(&unrelated, runtime.join("outpostd.lock")).unwrap();
        assert!(!probe().status.success());
        let bin = home.join(".local/share/outpost/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let uploaded = bin.join(".outpostd.test");
        std::fs::write(
            &uploaded,
            format!("{INSTALL_STUB}printf '%s\\n' '{}'\n", expected_version()),
        )
        .unwrap();
        std::fs::set_permissions(&uploaded, std::fs::Permissions::from_mode(0o700)).unwrap();
        let install = Command::new("sh")
            .args([
                "-c",
                INSTALL,
                "sh",
                uploaded.to_str().unwrap(),
                &expected_version(),
                "",
                "",
                "",
            ])
            .env("HOME", &home)
            .env("OUTPOST_RUNTIME_DIR", &runtime)
            .output()
            .unwrap();
        assert!(!install.status.success());
        assert_eq!(std::fs::read_to_string(&unrelated).unwrap(), "untouched");
        std::fs::remove_dir_all(home).unwrap();
    }
}
