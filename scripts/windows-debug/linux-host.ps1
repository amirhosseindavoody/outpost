# Sets up a Linux SSH host for the Windows client inside a debug session:
# Alpine Linux in WSL2 with sshd on port 2222, the tools outpostd needs, a
# project folder and an SSH key, reachable from Windows as the SSH host "linux".
# Afterwards: outpost.exe ssh linux:/root/project
#
#   & "$env:DBG_TOOLS/linux-host.ps1"
#
# With -Ask nothing is known about the host yet, as on a user's own computer:
# the SSH host "stranger" has a key that Windows has never seen, and its user
# dev logs in with the password "harbour-7" and has the C shell.
# Afterwards: outpost.exe ssh dev@stranger
#
# WSL1 does not work: it has no /proc/locks, which outpostd's installer reads.
param(
    [string] $Name = 'linux',
    [int] $Port = 2222,
    [string] $Alpine = '3.21.3',
    [switch] $Ask
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$env:WSL_UTF8 = '1'
$distro = "outpost-$Name"

if (-not ((wsl --list --quiet) -contains $distro)) {
    $series = ($Alpine -split '\.')[0..1] -join '.'
    $tar = Join-Path $env:TEMP "alpine-$Alpine.tar.gz"
    Invoke-WebRequest -UseBasicParsing -OutFile $tar `
        "https://dl-cdn.alpinelinux.org/alpine/v$series/releases/x86_64/alpine-minirootfs-$Alpine-x86_64.tar.gz"
    $folder = Join-Path $env:LOCALAPPDATA "wsl\$distro"
    New-Item -ItemType Directory -Force $folder | Out-Null
    wsl --import $distro $folder $tar --version 2
    if ($LASTEXITCODE -ne 0) { throw "wsl --import failed ($LASTEXITCODE)" }
}

$setup = @"
set -e
apk add --no-cache openssh-server bash curl tar gzip unzip git >/dev/null
ssh-keygen -A >/dev/null
sed -i 's/^#\?Port .*/Port $Port/; s/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/; s/^#\?AllowTcpForwarding .*/AllowTcpForwarding yes/' /etc/ssh/sshd_config
mkdir -p /root/.ssh /root/project
chmod 700 /root/.ssh
[ -e /root/project/README.md ] || echo 'A project on the Linux host of a Windows debug session.' >/root/project/README.md
"@
wsl -d $distro -u root -- sh -c ($setup -replace "`r", '')
if ($LASTEXITCODE -ne 0) { throw "setting up $distro failed ($LASTEXITCODE)" }

$ssh = Join-Path $HOME '.ssh'
$key = Join-Path $ssh 'id_ed25519'
New-Item -ItemType Directory -Force $ssh | Out-Null
if (-not (Test-Path $key)) { ssh-keygen -q -t ed25519 -N '' -f $key }
$public = (Get-Content -Raw "$key.pub").Trim()
wsl -d $distro -u root -- sh -c "grep -qxF '$public' /root/.ssh/authorized_keys 2>/dev/null || echo '$public' >>/root/.ssh/authorized_keys; chmod 600 /root/.ssh/authorized_keys"

# sshd -D keeps the WSL2 instance alive; WSL forwards its port to localhost.
# It starts through the task scheduler, because a child of this command would
# hold its output open and the session would wait for it.
$running = wsl -d $distro -u root -- sh -c 'pgrep -x sshd >/dev/null && echo yes'
if ($running -ne 'yes') {
    $action = New-ScheduledTaskAction -Execute (Get-Command wsl).Source -Argument "-d $distro -u root -- /usr/sbin/sshd -D -e"
    Register-ScheduledTask -TaskName "$distro-sshd" -Action $action -User $env:USERNAME -RunLevel Highest -Force | Out-Null
    Start-ScheduledTask -TaskName "$distro-sshd"
    Start-Sleep -Seconds 3
}

$config = Join-Path $ssh 'config'
if (-not ((Test-Path $config) -and (Select-String -Quiet -Path $config -Pattern "^Host $Name$"))) {
    Add-Content -Encoding ascii -Path $config -Value @"

Host $Name
  HostName 127.0.0.1
  Port $Port
  User root
  IdentityFile ~/.ssh/id_ed25519
  StrictHostKeyChecking accept-new
"@
}

ssh -o BatchMode=yes $Name 'echo "ssh $(whoami)@$(hostname) ok, $(uname -sr)"'
if ($LASTEXITCODE -ne 0) { throw "ssh $Name failed ($LASTEXITCODE)" }

if ($Ask) {
    $setup = "apk add --no-cache tcsh >/dev/null; id dev >/dev/null 2>&1 || adduser -D -s /bin/tcsh dev; echo 'dev:harbour-7' | chpasswd 2>/dev/null; " +
        "sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication yes/' /etc/ssh/sshd_config; pkill -HUP -o -x sshd"
    wsl -d $distro -u root -- sh -c $setup
    # Another name for the same host, whose key isn't known by it.
    if (-not (Select-String -Quiet -Path $config -Pattern '^Host stranger$')) {
        Add-Content -Encoding ascii -Path $config -Value "`nHost stranger`n  HostName 127.0.0.1`n  HostKeyAlias stranger`n  Port $Port"
    }
    ssh-keygen -R stranger 2>$null | Out-Null
}
