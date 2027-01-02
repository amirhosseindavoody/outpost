//! Automatic installation of the daemon on a Linux, macOS or Windows computer.

use crate::machine::Place;
use crate::windows_host;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::local::background;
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

// What the scripts below say differently on Linux and macOS.
// The lock owner is verified against its open descriptor as inode numbers can
// overlap between filesystems. Only the owner of outpostd.lock is considered.
macro_rules! host_words {
    () => {
        r#"
set -eu
os=$(uname -s)
case "$os" in
Linux)
  [ -r /proc/locks ] || { echo "Cannot inspect Linux daemon locks" >&2; exit 1; }
  owner_of() { stat -c %u "$1"; }
  mode_of() { stat -c %a "$1"; }
  holder_of() {
    inode=$(stat -c %i "$1")
    for candidate in $(awk -v inode="$inode" '{split($6, a, ":"); if (a[3] == inode && $5 > 0) print $5}' /proc/locks); do
      for fd in /proc/$candidate/fd/*; do
        if [ "$fd" -ef "$1" ]; then echo "$candidate"; return; fi
      done
    done
  }
  version_of() { "/proc/$1/exe" --version 2>/dev/null || true; }
  start_of() { sed 's/^.*) //' "/proc/$1/stat" | awk '{print $20}'; }
  ;;
Darwin)
  owner_of() { stat -f %u "$1"; }
  mode_of() { stat -f %Lp "$1"; }
  holder_of() { lsof -t "$1" 2>/dev/null | head -n 1; }
  version_of() { "$(ps -o comm= -p "$1")" --version 2>/dev/null || true; }
  start_of() { date -j -f '%a %b %e %T %Y' "$(LC_ALL=C ps -o lstart= -p "$1")" +%s; }
  ;;
*) echo "unsupported remote operating system $os" >&2; exit 1;;
esac
runtime=${OUTPOST_RUNTIME_DIR:-${XDG_RUNTIME_DIR:+$XDG_RUNTIME_DIR/outpost}}
if [ -z "$runtime" ]; then runtime=/tmp/outpost-$(id -u); fi
lock=$runtime/outpostd.lock
case "$runtime" in /*) ;; *) echo "runtime directory must be absolute" >&2; exit 1;; esac
check_runtime() {
  if [ -e "$runtime" ] || [ -L "$runtime" ]; then
    [ ! -L "$runtime" ] && [ -d "$runtime" ] || { echo "runtime directory must be a directory, not a symlink" >&2; exit 1; }
    [ "$(owner_of "$runtime")" = "$(id -u)" ] && [ $((0$(mode_of "$runtime") & 077)) -eq 0 ] || { echo "runtime directory must be private and owned by the daemon user" >&2; exit 1; }
  fi
  [ ! -L "$lock" ] || { echo "daemon lock must not be a symlink" >&2; exit 1; }
}
"#
    };
}

// Stops the daemon that `approved_…` describes, and no other.
macro_rules! stop_approved {
    () => {
        r#"
if [ -f "$lock" ]; then
  running=$(holder_of "$lock")
  if [ -n "$running" ]; then
    [ "$running" = "$approved_pid" ] && [ "$(version_of "$running")" = "$approved_version" ] && [ "$(start_of "$running")" = "$approved_start" ] || { echo "Running daemon changed; confirmation required" >&2; exit 1; }
    kill "$running"
    for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      [ "$(holder_of "$lock")" = "$running" ] || break
      sleep 0.1
    done
  fi
fi
"#
    };
}

/// Stops the daemon of this computer.
const STOP: &str = concat!(
    host_words!(),
    r#"
approved_pid=$1
approved_version=$2
approved_start=$3
check_runtime
"#,
    stop_approved!()
);

const PROBE: &str = concat!(
    host_words!(),
    r#"
arch=$(uname -m)
bin="$HOME/.local/share/outpost/bin/outpostd"
if [ ! -x "$bin" ]; then bin=$(command -v outpostd || true); fi
version=missing
if [ -n "$bin" ] && [ -x "$bin" ]; then version=$("$bin" --version 2>/dev/null || true); fi
check_runtime
pid=
running=missing
start=
if [ -f "$lock" ]; then
  pid=$(holder_of "$lock")
  if [ -n "$pid" ]; then
    running=$(version_of "$pid")
    start=$(start_of "$pid")
  fi
fi
printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n' "$os" "$arch" "$bin" "$version" "$pid" "$running" "$start"
"#
);

const CREATE_TEMP: &str = r#"
set -eu
umask 077
mkdir -p "$HOME/.local/share/outpost/bin"
mktemp "$HOME/.local/share/outpost/bin/.outpostd.XXXXXXXX"
"#;

const INSTALL: &str = concat!(
    host_words!(),
    r#"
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
umask 077
if [ ! -e "$runtime" ] && [ ! -L "$runtime" ]; then mkdir -m 700 -- "$runtime" || [ -d "$runtime" ]; fi
check_runtime
"#,
    stop_approved!(),
    r#"
"$tmp" --install-into "$lock" "$tmp" "$HOME/.local/share/outpost/bin/outpostd"
"#
);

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
    platform: Platform,
    installed_version: String,
    running: Option<RunningDaemon>,
}

/// What a daemon has to be built for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Platform {
    system: System,
    arm: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum System {
    Linux,
    Mac,
    Windows,
}

impl Platform {
    fn from_uname(system: &str, machine: &str) -> Result<Self> {
        Ok(Self {
            system: match system {
                "Linux" => System::Linux,
                "Darwin" => System::Mac,
                "Windows" => System::Windows,
                _ => bail!("unsupported remote operating system {system}"),
            },
            arm: match machine {
                "x86_64" | "amd64" | "AMD64" => false,
                "aarch64" | "arm64" | "ARM64" => true,
                _ => bail!("unsupported processor {machine}"),
            },
        })
    }

    fn arch(self) -> &'static str {
        if self.arm { "aarch64" } else { "x86_64" }
    }

    /// Its part of a file's name.
    fn name(self) -> String {
        format!("{}-{}", match self.system {
            System::Linux => "linux",
            System::Mac => "macos",
            System::Windows => "windows",
        }, self.arch())
    }

    /// The Rust target of its daemon in a release.
    fn triple(self) -> String {
        format!("{}-{}", self.arch(), match self.system {
            System::Linux => "unknown-linux-musl",
            System::Mac => "apple-darwin",
            System::Windows => "pc-windows-msvc",
        })
    }

    /// Whether `path` is a 64-bit program for it, by the start of the file.
    fn runs(self, path: &Path) -> bool {
        if self.system == System::Windows {
            return windows_program(path).is_some_and(|machine| machine == if self.arm { 0xaa64 } else { 0x8664 });
        }
        let mut header = [0; 20];
        if File::open(path).and_then(|mut file| file.read_exact(&mut header)).is_err() {
            return false;
        }
        let word = |at: usize| u16::from_le_bytes([header[at], header[at + 1]]);
        if self.system == System::Mac {
            header[..4] == [0xcf, 0xfa, 0xed, 0xfe] && (word(4), word(6)) == (if self.arm { 12 } else { 7 }, 0x100)
        } else {
            header[..6] == [0x7f, b'E', b'L', b'F', 2, 1] && word(18) == if self.arm { 183 } else { 62 }
        }
    }
}

/// The processor a Windows program is for, by its header.
fn windows_program(path: &Path) -> Option<u16> {
    let mut start = [0; 4096];
    let size = File::open(path).and_then(|mut file| file.read(&mut start)).ok()?;
    let start = &start[..size];
    let at = u32::from_le_bytes(start.get(0x3c..0x40)?.try_into().ok()?) as usize;
    let machine = start.starts_with(b"MZ").then(|| start.get(at..at + 6))??;
    machine.starts_with(b"PE\0\0").then(|| u16::from_le_bytes([machine[4], machine[5]]))
}

fn parse_probe(output: &str) -> Result<Probe> {
    let lines: Vec<_> = output.lines().collect();
    ensure!(lines.len() == 7, "invalid remote daemon probe response");
    let platform = Platform::from_uname(lines[0], lines[1])?;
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
        platform,
        installed_version: lines[3].into(),
        running,
    })
}

fn run(host: &str, script: &str) -> Result<String> {
    finish(host, crate::hosts::shell(host, script))
}

fn run_on_windows(host: &str, command: &str) -> Result<String> {
    finish(host, crate::hosts::remote(host, command))
}

/// Asks the computer about itself and its daemon.
fn look(host: &str) -> Result<Probe> {
    if crate::hosts::known_windows(host) {
        return parse_probe(&run_on_windows(host, &windows_host::probe())?);
    }
    match run(host, PROBE).and_then(|told| parse_probe(&told)) {
        // A Windows computer has no `sh`, or Git's, which tells of no system we know.
        Err(error) if !error.is::<Unreachable>() && crate::hosts::is_windows(host) => look(host),
        told => told,
    }
}

fn finish(host: &str, mut command: Command) -> Result<String> {
    let output = command
        .output()
        .context("launch OpenSSH client")?;
    if !output.status.success() {
        let told = String::from_utf8_lossy(&output.stderr);
        if output.status.code() == Some(255) && crate::hosts::distribution(host).is_none() {
            return Err(unreachable(host, told.trim()).into());
        }
        bail!("{} command failed: {}", crate::hosts::way(host), told.trim());
    }
    String::from_utf8(output.stdout).context("remote output is not UTF-8")
}

/// OpenSSH did not get to the host, or the host did not let it in.
#[derive(Debug)]
pub(crate) struct Unreachable(String);

impl std::fmt::Display for Unreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Unreachable {}

/// What an error says after the user gave a connection up. The window's app
/// looks for it.
const CANCELED: &str = "the connection was canceled";

/// Why OpenSSH, which `told` this, did not connect to `host`.
pub(crate) fn unreachable(host: &str, told: &str) -> Unreachable {
    if crate::ask::canceled(host) {
        return Unreachable(CANCELED.into());
    }
    if told.contains("Permission denied") {
        crate::ask::forget(host);
    }
    if told.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        let place = told
            .lines()
            .find_map(|line| line.split_once("Offending ")?.1.split_once(" key in "))
            // OpenSSH doubles the backslashes of a Windows path.
            .map_or_else(|| "your known_hosts file".to_owned(), |(_, place)| place.trim().replace("\\\\", "\\"));
        return Unreachable(format!(
            "its SSH key is not the one it had before, so outpost did not connect. \
             Someone may be between the two computers, or the host was set up again. \
             Ask who runs it. If the new key is right, remove the old one, which is in {place}"
        ));
    }
    Unreachable(format!("SSH command failed: {told}"))
}

/// The daemon to install on a computer: one that came with this program,
/// was put in the cache, or belongs to this version's release.
fn artifact(platform: Platform) -> Result<PathBuf> {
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
        let path = PathBuf::from(cache).join("outpost").join(daemon_cache_name(platform));
        kept = Some(path.clone());
        candidates.push(path);
    }
    if let Ok(exe) = env::current_exe() {
        candidates.extend([exe.with_file_name("outpostd"), exe.with_file_name("outpostd.exe")]);
    }
    candidates.extend(crate::desktop::companion(&format!("outpostd-{}", platform.name())));
    for path in candidates {
        if platform.runs(&path) {
            return Ok(path);
        }
    }
    let missing = match kept.map(|path| download(platform, path)) {
        Some(Ok(path)) => return Ok(path),
        Some(Err(error)) => format!(" ({error:#})"),
        None => String::new(),
    };
    bail!(
        "no compatible {} daemon found{missing}; set OUTPOST_DAEMON_ARTIFACT to a matching outpostd binary or place it in the outpost cache",
        platform.name()
    )
}

/// Fetches this version's daemon for `platform` to `path`.
fn download(platform: Platform, path: PathBuf) -> Result<PathBuf> {
    let folder = path.parent().context("the cache has no folder")?.join(format!("daemon-{}", std::process::id()));
    std::fs::create_dir_all(&folder)?;
    let result = crate::update::download_daemon(&platform.triple(), &folder)
        .and_then(|daemon| Ok(std::fs::rename(daemon, &path)?));
    let _ = std::fs::remove_dir_all(&folder);
    result.map(|()| path)
}

/// The Linux daemon for containers on this computer.
pub(crate) fn container_artifact() -> Result<PathBuf> {
    artifact(Platform { system: System::Linux, arm: cfg!(target_arch = "aarch64") })
}

fn daemon_cache_name(platform: Platform) -> String {
    format!(
        "outpostd-{}-{}",
        env!("CARGO_PKG_VERSION"),
        platform.name()
    )
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// Return the currently running remote daemon if any.
pub fn running(host: &str) -> Result<Option<RunningDaemon>> {
    super::Target::ssh(host, ".".into())?;
    let probe = look(host)?;
    Ok(probe.running)
}

/// `script` for the shell of this computer, with what it takes.
fn here(script: &str, args: &[&str]) -> Result<String> {
    let mut command = if cfg!(windows) {
        let mut words = script.split(' ');
        let mut command = background(words.next().unwrap_or_default());
        command.args(words);
        command
    } else {
        let mut command = background("sh");
        command.args(["-c", script, "sh"]).args(args);
        command
    };
    let output = command.output().context("ask this computer about its outpostd")?;
    ensure!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr).trim());
    String::from_utf8(output.stdout).context("the answer is not UTF-8")
}

/// The daemon that runs on this computer, whatever its version is.
pub fn running_here() -> Result<Option<RunningDaemon>> {
    let probe = if cfg!(windows) { windows_host::probe() } else { PROBE.to_owned() };
    Ok(parse_probe(&here(&probe, &[])?)?.running)
}

/// Stops the daemon that `running_here` found, by its process: one of another
/// version takes no request. Its terminals end.
pub fn stop_here(daemon: &RunningDaemon) -> Result<()> {
    if cfg!(windows) {
        here(&windows_host::stop(daemon), &[])?;
    } else {
        here(STOP, &[&daemon.pid.to_string(), &daemon.version, &daemon.start_time.to_string()])?;
    }
    outpost_protocol::local::wait_until_stopped().context("wait for outpostd to stop")
}

/// Check, install and upgrade a remote daemon. Call again with the exact
/// returned running daemon to authorize replacing it. The remote rechecks the
/// lock owner immediately before stopping it.
pub fn prepare(host: &str, approved: Option<&RunningDaemon>) -> Result<Preparation> {
    // Use the same validation as user-provided SSH targets.
    super::Target::ssh(host, ".".into())?;
    if approved.is_none() {
        // Mostly the right daemon is there, and then this connection is all it takes.
        match crate::machine::greeting(&Place::Host(host.to_owned())) {
            Ok(greeting) if greeting.installed == expected_version() && greeting.running == expected_version() => {
                return Ok(Preparation::Ready);
            }
            Err(error) if error.is::<Unreachable>() => return Err(error),
            _ => {}
        }
    }
    // What is installed or stopped below is no longer what it leads to.
    crate::machine::disconnect(host);
    let probe = look(host)?;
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
    let binary = artifact(probe.platform)?;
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
    let probe = look(host)?;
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

/// The Rust target of `host`'s daemon.
pub fn remote_triple(host: &str) -> Result<String> {
    super::Target::ssh(host, ".".into())?;
    Ok(look(host)?.platform.triple())
}

fn valid_remote_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.chars().all(|c| c.is_ascii() && !c.is_control())
}

/// Sends `binary` to `command`, and returns what that prints.
fn upload(mut command: Command, binary: &Path) -> Result<String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .context("start daemon upload")?;
    let result = (|| -> Result<String> {
        let mut input = child.stdin.take().context("open SSH upload input")?;
        std::io::copy(&mut File::open(binary)?, &mut input)?;
        input.flush()?;
        drop(input);
        let mut told = String::new();
        child.stdout.take().context("open SSH upload output")?.read_to_string(&mut told)?;
        ensure!(child.wait()?.success(), "daemon upload failed");
        Ok(told)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn upload_and_install(
    host: &str,
    binary: &Path,
    expected_version: &str,
    approved: Option<&RunningDaemon>,
) -> Result<()> {
    if crate::hosts::known_windows(host) {
        let temp = run_on_windows(host, &windows_host::place())?;
        let install = windows_host::install(temp.trim(), expected_version, approved)?;
        finish(host, crate::hosts::copy(host, binary, &temp.trim().replace('\\', "/"))?).context("copy outpostd there")?;
        return run_on_windows(host, &install).map(drop);
    }
    let temp = run(host, CREATE_TEMP)?.trim().to_owned();
    ensure!(temp.starts_with('/'), "invalid remote temporary file path");
    let write = format!("umask 077; cat > {}", quote(&temp));
    if let Err(error) = upload(crate::hosts::shell(host, &write), binary) {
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

    const LINUX: Platform = Platform { system: System::Linux, arm: false };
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
        assert_eq!(probe.platform, LINUX);
        assert_eq!(probe.running.unwrap().pid, 123);
        assert!(
            parse_probe("Linux\nx86_64\n\nmissing\n\nmissing\n\n")
                .unwrap()
                .running
                .is_none()
        );
        let mac = parse_probe("Darwin\narm64\n\nmissing\n\nmissing\n\n").unwrap().platform;
        assert_eq!((mac.name().as_str(), mac.triple().as_str()), ("macos-aarch64", "aarch64-apple-darwin"));
        let windows = parse_probe("Windows\r\nAMD64\r\nC:\\outpostd.exe\r\nmissing\r\n\r\nmissing\r\n\r\n").unwrap();
        assert_eq!(windows.platform.triple(), "x86_64-pc-windows-msvc");
        assert!(windows.running.is_none());
        assert!(parse_probe("FreeBSD\namd64\n\nmissing\n\nmissing\n\n").is_err());
        assert!(parse_probe("Linux\nriscv64\n\nmissing\n\nmissing\n\n").is_err());
    }
    #[test]
    fn a_changed_host_key_is_explained() {
        let told = "@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@\n\
            Offending ED25519 key in C:\\\\Users\\\\dev/.ssh/known_hosts:3\nHost key verification failed.";
        let error = unreachable("changed-key", told).to_string();
        assert!(error.contains("did not connect") && error.ends_with("which is in C:\\Users\\dev/.ssh/known_hosts:3"), "{error}");
        let error = unreachable("closed", "ssh: connect to host closed port 22: Connection refused").to_string();
        assert_eq!(error, "SSH command failed: ssh: connect to host closed port 22: Connection refused");
    }
    #[test]
    fn shell_quotes_host_output_safely() {
        assert_eq!(quote("a'b"), "'a'\\''b'");
    }
    #[test]
    fn accepts_only_programs_for_the_host() {
        let path = env::temp_dir().join(format!("outpost-elf-{}", std::process::id()));
        let mut header = [0; 20];
        header[..6].copy_from_slice(&[0x7f, b'E', b'L', b'F', 2, 1]);
        header[18..20].copy_from_slice(&62u16.to_le_bytes());
        std::fs::write(&path, header).unwrap();
        assert!(LINUX.runs(&path));
        assert!(!Platform { system: System::Linux, arm: true }.runs(&path));
        header[..8].copy_from_slice(&[0xcf, 0xfa, 0xed, 0xfe, 12, 0, 0, 1]);
        std::fs::write(&path, header).unwrap();
        assert!(Platform { system: System::Mac, arm: true }.runs(&path));
        assert!(!Platform { system: System::Mac, arm: false }.runs(&path));
        assert!(!LINUX.runs(&path));
        let mut program = vec![0; 256];
        program[..2].copy_from_slice(b"MZ");
        program[0x3c] = 128;
        program[128..134].copy_from_slice(&[b'P', b'E', 0, 0, 0x64, 0x86]);
        std::fs::write(&path, program).unwrap();
        assert!(Platform { system: System::Windows, arm: false }.runs(&path));
        assert!(!Platform { system: System::Windows, arm: true }.runs(&path));
        assert!(!LINUX.runs(&path));
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn daemon_cache_name_matches_linux_arch() {
        assert_eq!(
            daemon_cache_name(Platform { system: System::Linux, arm: true }),
            format!("outpostd-{}-linux-aarch64", env!("CARGO_PKG_VERSION"))
        );
        assert_eq!(
            daemon_cache_name(LINUX),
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
