# Builds the portable Windows client from the session's commit, for a debug
# session command, and prints the path of outpost.exe. Give the command a long
# timeout:
#
#   scripts/windows-debug.sh run --timeout 2400 '& "$env:DBG_TOOLS/build-client.ps1"'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = $env:GITHUB_WORKSPACE
Set-Location $repo

pixi run build
if ($LASTEXITCODE -ne 0) { throw "pixi run build failed ($LASTEXITCODE)" }
$exe = Join-Path $repo 'windows/target/x86_64-pc-windows-msvc/release/outpost.exe'
if (-not (Test-Path $exe)) { throw "the build finished but $exe is missing" }
Write-Output $exe
