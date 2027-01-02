//! Installing and starting the daemon on a Windows computer over SSH. Its
//! OpenSSH server runs a command with cmd or PowerShell, so a script goes to
//! `powershell` encoded, and reads the same through both.

use crate::remote::RunningDaemon;
use anyhow::{Result, ensure};
use outpost_protocol::base64;

/// Starts the installed daemon's `--multiplex` with nothing between it and SSH.
/// `cd` takes a folder with spaces as it is, whichever shell runs this.
pub(crate) const MULTIPLEX: &str = r#"cmd /d /c "cd /d %LOCALAPPDATA%\outpost\bin && outpostd.exe --multiplex""#;

/// Prints `Windows_NT` on Windows alone: `%OS%` is cmd's, `$env:OS` PowerShell's.
pub(crate) const NAME: &str = "echo %OS% $env:OS";

/// What the scripts have in common: the daemon's places and who holds its lock.
const WORDS: &str = r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$base = Join-Path $env:LOCALAPPDATA 'outpost'
$folder = Join-Path $base 'bin'
$bin = Join-Path $folder 'outpostd.exe'
$runtime = if ($env:OUTPOST_RUNTIME_DIR) { $env:OUTPOST_RUNTIME_DIR } else { Join-Path $base 'run' }
function Holder {
  $note = Join-Path $runtime 'outpostd.pid'
  if (-not (Test-Path -LiteralPath $note)) { return $null }
  $id = 0
  if (-not [int]::TryParse((Get-Content -LiteralPath $note -Raw).Trim(), [ref]$id)) { return $null }
  Get-Process -Id $id -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'outpostd*' }
}
function VersionOf($path) { ((& $path --version) | Out-String).Trim() }
function StopApproved {
  $holder = Holder
  if ($holder) {
    if ("$($holder.Id)" -ne $approvedId -or "$($holder.StartTime.ToFileTimeUtc())" -ne $approvedStart) { throw 'Running daemon changed; confirmation required' }
    & taskkill /T /F /PID $holder.Id | Out-Null
    [void]$holder.WaitForExit(5000)
  }
}
"#;

const PROBE: &str = r#"
$version = 'missing'
if (Test-Path -LiteralPath $bin) { $version = VersionOf $bin }
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$holder = Holder
$id = ''; $running = 'missing'; $start = ''
if ($holder) { $id = $holder.Id; $running = VersionOf $holder.Path; $start = $holder.StartTime.ToFileTimeUtc() }
foreach ($line in @('Windows', $arch, $bin, $version, $id, $running, $start)) { [Console]::Out.WriteLine($line) }
"#;

/// Makes the daemon's folder and prints a new file's place in it. The file
/// itself comes with `scp`: what a program reads over SSH goes through
/// PowerShell, which takes it for lines of text.
const PLACE: &str = r#"
[void](New-Item -ItemType Directory -Force -Path $folder)
[Console]::Out.WriteLine((Join-Path $folder ('.outpostd.' + [Guid]::NewGuid().ToString('N') + '.exe')))
"#;

const INSTALL: &str = r#"
try {
  $actual = VersionOf $temp
  if ($actual -ne $expected) { throw "Uploaded daemon version is $actual, expected $expected" }
  [void](New-Item -ItemType Directory -Force -Path $runtime)
  StopApproved
  & $temp --install-into (Join-Path $runtime 'outpostd.lock') $temp $bin
  if ($LASTEXITCODE -ne 0) { throw 'Cannot install the daemon' }
} catch {
  Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
"#;

/// The command line that runs a script.
fn encoded(script: &str) -> String {
    let wide: Vec<u8> = format!("{WORDS}{script}").encode_utf16().flat_map(u16::to_le_bytes).collect();
    format!("powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {}", base64::encode(&wide))
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub(crate) fn probe() -> String {
    encoded(PROBE)
}

pub(crate) fn place() -> String {
    encoded(PLACE)
}

pub(crate) fn install(temp: &str, expected: &str, approved: Option<&RunningDaemon>) -> Result<String> {
    ensure!(
        temp.as_bytes().get(1) == Some(&b':') && !temp.contains(['\r', '\n']),
        "invalid remote temporary file path"
    );
    let (id, start) = approved.map_or_else(Default::default, |running| {
        (running.pid.to_string(), running.start_time.to_string())
    });
    Ok(encoded(&format!(
        "$temp = {}\n$expected = {}\n$approvedId = {}\n$approvedStart = {}\n{INSTALL}",
        quote(temp),
        quote(expected),
        quote(&id),
        quote(&start)
    )))
}

/// Stops `daemon`, and no other.
pub(crate) fn stop(daemon: &RunningDaemon) -> String {
    encoded(&format!("$approvedId = '{}'\n$approvedStart = '{}'\nStopApproved", daemon.pid, daemon.start_time))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_fit_a_command_line_and_need_no_quotes() {
        let running = RunningDaemon { pid: 4, version: "outpostd 0.0.1".into(), start_time: 9 };
        let install = install(r"C:\Users\O'Hara\AppData\Local\outpost\bin\.outpostd.a.exe", "outpostd 1", Some(&running));
        for command in [probe(), place(), install.unwrap()] {
            // cmd takes at most 8191 characters.
            assert!(command.len() < 8000, "{}", command.len());
            assert!(!command.contains(['"', '\'', '%', '$']));
        }
        assert_eq!(quote("O'Hara"), "'O''Hara'");
        assert!(super::install("/tmp/x", "v", None).is_err());
    }
}
