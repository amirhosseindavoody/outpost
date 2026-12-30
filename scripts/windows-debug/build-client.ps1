# Builds the portable Windows client from the session's commit, for a debug
# session command, and prints the path of outpost.exe. Installs Native Shell
# first when the session's cache has none (about 10 minutes); the workflow
# keeps it for the next session. Give the command a long timeout:
#
#   scripts/windows-debug.sh run --timeout 2400 '& "$env:DBG_TOOLS/build-client.ps1"'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = $env:GITHUB_WORKSPACE
Set-Location $repo

# --force: a cache can bring an older nsh along.
if (-not (Get-Command nsh -ErrorAction SilentlyContinue) -or (nsh --version) -notlike '*0.12.0*') {
    cargo install nsh-cli --version 0.12.0 --locked --force
    if ($LASTEXITCODE -ne 0) { throw "cargo install nsh-cli failed ($LASTEXITCODE)" }
}
nsh build --release -o .nsh/out/windows-portable-bundle
if ($LASTEXITCODE -ne 0) { throw "nsh build failed ($LASTEXITCODE)" }
cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path windows/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw "cargo build failed ($LASTEXITCODE)" }
$exe = Join-Path $repo 'windows/target/x86_64-pc-windows-msvc/release/outpost.exe'
if (-not (Test-Path $exe)) { throw "cargo finished but $exe is missing" }
Write-Output $exe
