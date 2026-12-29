# Runs on the Windows runner of .github/workflows/windows-debug.yml, and on the
# Ubuntu runner of .github/workflows/linux-debug.yml.
#
# Watches the session branch for scripts under .windows-debug/cmd/ (PowerShell)
# or .linux-debug/cmd/ (bash), runs each one once, in name order, and pushes
# back out/<id>/ with stdout.txt, stderr.txt, result.json and any file the
# script wrote to $env:DBG_OUT (screenshots, logs). It stops when stop appears
# beside them, when the session's time limit passes, or when no command has
# come for the idle limit. See docs/windows-debug.md.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repo = $env:GITHUB_WORKSPACE
$branch = $env:GITHUB_REF_NAME
$name = if ($IsLinux) { 'linux-debug' } else { 'windows-debug' }
$ext = if ($IsLinux) { 'sh' } else { 'ps1' }
$tools = if ($IsLinux) { Join-Path $repo 'scripts/linux-debug' } else { $PSScriptRoot }
$io = Join-Path $repo ".$name"
$work = Join-Path $env:RUNNER_TEMP "$name-work"
$maxOutput = 512KB
New-Item -ItemType Directory -Force -Path $work, (Join-Path $io 'out'), (Join-Path $io 'in') | Out-Null

git -C $repo config user.name 'github-actions[bot]'
git -C $repo config user.email '41898282+github-actions[bot]@users.noreply.github.com'

$start = Get-Content -Raw (Join-Path $io 'start.json') | ConvertFrom-Json
$minutes = [Math]::Clamp([int]($start.minutes ?? 60), 5, 340)
$idleMinutes = [Math]::Clamp([int]($start.idle_minutes ?? 30), 1, $minutes)
$startedAt = Get-Date
$deadline = $startedAt.AddMinutes($minutes)
$runUrl = "$env:GITHUB_SERVER_URL/$env:GITHUB_REPOSITORY/actions/runs/$env:GITHUB_RUN_ID"

function Invoke-Git {
    $out = & git -C $repo @args 2>&1
    if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed: $out" }
    $out
}

function Sync-Branch {
    # Brings in commands that were pushed since the last look. The runner only
    # writes under out/ and status.json, so a rebase never conflicts.
    try {
        Invoke-Git fetch --quiet origin $branch | Out-Null
        Invoke-Git rebase --quiet FETCH_HEAD | Out-Null
        return $true
    } catch {
        Write-Host "sync: $($_.Exception.Message)"
        git -C $repo rebase --abort 2>$null
        return $false
    }
}

function Publish([string] $message) {
    Invoke-Git add -A -- ".$name" | Out-Null
    git -C $repo diff --cached --quiet
    if ($LASTEXITCODE -eq 0) { return }
    Invoke-Git commit --quiet -m $message | Out-Null
    for ($i = 1; $i -le 10; $i++) {
        git -C $repo push --quiet origin "HEAD:refs/heads/$branch" 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Seconds ([Math]::Min($i, 5))
        Sync-Branch | Out-Null
    }
    throw "could not push '$message'"
}

function Write-Status([string] $state, [string] $reason = '') {
    $status = [ordered]@{
        state        = $state
        reason       = $reason
        run_url      = $runUrl
        started_at   = $startedAt.ToUniversalTime().ToString('o')
        deadline     = $deadline.ToUniversalTime().ToString('o')
        idle_minutes = $idleMinutes
        updated_at   = (Get-Date).ToUniversalTime().ToString('o')
        os           = [Environment]::OSVersion.VersionString
        image        = "$env:ImageOS $env:ImageVersion"
        display      = $env:DISPLAY
    }
    $status | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $io 'status.json')
}

function Limit-File([string] $path) {
    if ((Test-Path $path) -and (Get-Item $path).Length -gt $maxOutput) {
        $stream = [IO.File]::OpenRead($path)
        $buffer = New-Object byte[] $maxOutput
        $read = $stream.Read($buffer, 0, $maxOutput)
        $stream.Close()
        [IO.File]::WriteAllBytes($path, $buffer[0..($read - 1)])
        Add-Content -Path $path -Value "`n[cut at $($maxOutput / 1KB) KB]"
    }
}

function Invoke-DebugCommand([IO.FileInfo] $script) {
    $id = $script.BaseName
    $dir = Join-Path $io "out/$id"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null

    $timeout = 300
    foreach ($line in (Get-Content $script.FullName -TotalCount 5)) {
        if ($line -match '^#\s*timeout:\s*(\d+)') { $timeout = [int]$Matches[1] }
    }
    $timeout = [Math]::Clamp($timeout, 1, 3600)

    $env:DBG_OUT = $dir
    $env:DBG_IN = Join-Path $io 'in'
    $env:DBG_TOOLS = $tools
    $env:DBG_WORK = $work
    $env:NO_COLOR = '1'      # plain text output, no ANSI colours
    $env:WSL_UTF8 = '1'      # wsl.exe writes UTF-8, not UTF-16

    Write-Host "running $id (timeout $timeout s)"
    $clock = [Diagnostics.Stopwatch]::StartNew()
    # On Linux the script runs in its own session (setsid), so that a timeout
    # can kill every process it started by its process group.
    $run = @{ FilePath = 'setsid'; ArgumentList = @('bash', $script.FullName) }
    $stdout = Join-Path $dir 'stdout.txt'
    $stderr = Join-Path $dir 'stderr.txt'
    $process = if ($IsLinux) {
        Start-Process @run -PassThru -NoNewWindow -WorkingDirectory $work `
            -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    } else {
        # cmd opens the files itself. With Start-Process's own redirection the
        # wait below also waits for every program the command left running, such
        # as the app it started, and the session would hang.
        $line = '/d /s /c "pwsh -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" >"{1}" 2>"{2}""' -f $script.FullName, $stdout, $stderr
        Start-Process cmd.exe -ArgumentList $line -PassThru -NoNewWindow -WorkingDirectory $work
    }
    $null = $process.Handle  # keeps ExitCode readable after the process ends
    $timedOut = -not $process.WaitForExit($timeout * 1000)
    if ($timedOut) {
        if ($IsLinux) {
            & kill -KILL -- "-$($process.Id)" 2>&1 | Out-Null
        } else {
            & taskkill.exe /T /F /PID $process.Id 2>&1 | Out-Null
            # A daemon that a test started has left that tree, and would keep
            # the output files open.
            Get-Process | Where-Object {
                $_.StartTime -gt $process.StartTime -and "$($_.Path)" -like "$env:GITHUB_WORKSPACE\*"
            } | Stop-Process -Force -ErrorAction SilentlyContinue
        }
        $process.WaitForExit(10000) | Out-Null
    }
    $clock.Stop()

    Limit-File (Join-Path $dir 'stdout.txt')
    Limit-File (Join-Path $dir 'stderr.txt')
    [ordered]@{
        id          = $id
        exit_code   = if ($timedOut) { $null } else { $process.ExitCode }
        timed_out   = $timedOut
        seconds     = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
        finished_at = (Get-Date).ToUniversalTime().ToString('o')
    } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $dir 'result.json')

    Write-Status 'ready'
    Publish "${name}: result $id"
}

Write-Status 'ready'
Publish "${name}: runner ready"
Write-Host "session ready until $($deadline.ToUniversalTime().ToString('u')), idle limit $idleMinutes min"

$lastActivity = Get-Date
$reason = $null
while (-not $reason) {
    if (Test-Path (Join-Path $io 'stop')) { $reason = 'stop requested'; break }
    if ((Get-Date) -gt $deadline) { $reason = "time limit of $minutes minutes"; break }
    if (((Get-Date) - $lastActivity).TotalMinutes -gt $idleMinutes) { $reason = "no command for $idleMinutes minutes"; break }

    $pending = @(Get-ChildItem -Path (Join-Path $io 'cmd') -Filter "*.$ext" -File -ErrorAction SilentlyContinue |
        Sort-Object Name |
        Where-Object { -not (Test-Path (Join-Path $io "out/$($_.BaseName)/result.json")) })
    if ($pending.Count -gt 0) {
        Invoke-DebugCommand $pending[0]
        $lastActivity = Get-Date
        continue
    }
    Start-Sleep -Seconds 2
    Sync-Branch | Out-Null
}

Write-Host "stopping: $reason"
Write-Status 'stopped' $reason
Publish "${name}: stopped ($reason)"
