# Debugging on a live Windows runner

`scripts/windows-debug.sh` keeps a GitHub Actions Windows runner alive and runs PowerShell commands on it, one at a time, so you can try the Windows client by hand: install it, start it, run the CLI, read its logs and take screenshots of the desktop. It needs no inbound connection to the runner, only `git` over HTTPS, so it works from a machine that can reach GitHub and nothing else. That includes a cloud agent with no SSH.

It talks to the runner through a git branch, `claude/windows-debug`:

- `start` pushes the branch with `.windows-debug/start.json`. That push starts `.github/workflows/windows-debug.yml` on `windows-latest`.
- The runner commits `.windows-debug/status.json` when it is ready.
- `run` commits a script as `.windows-debug/cmd/<id>.ps1`. The runner fetches the branch every 2 seconds, runs new scripts in name order with `pwsh`, and commits `.windows-debug/out/<id>/` with `stdout.txt`, `stderr.txt`, `result.json` and any file the script saved to `$env:DBG_OUT`.
- `stop` commits `.windows-debug/stop`. The runner then uploads everything under `.windows-debug/` as the run's artifact (kept 7 days) and deletes the branch.

The repository is public, so the commands, their output, the screenshots and the artifact are public. Never send secrets or private data through a session. The runner's `GITHUB_TOKEN` can write to this repository and sits in the checkout's git config, so don't print `git config` output in a command.

## Use it

You need `git` with push access to the repository, and `jq`, which `pixi shell -e lite` has. Run it from a checkout whose `HEAD` has that workflow; the session branch starts from `HEAD`.

```sh
scripts/windows-debug.sh start                  # 60 minutes, stops after 30 idle minutes
scripts/windows-debug.sh start --minutes 300 --idle 60
scripts/windows-debug.sh run 'Get-ComputerInfo | Select-Object OsName, OsVersion'
scripts/windows-debug.sh run --timeout 900 -f scenario.ps1
echo 'Get-Process outpost' | scripts/windows-debug.sh run -
scripts/windows-debug.sh shot app               # saves target/windows-debug/<id>/app.png
scripts/windows-debug.sh put local.json client.json   # commands read it as $env:DBG_IN\client.json
scripts/windows-debug.sh status
scripts/windows-debug.sh stop
```

`run` waits for the result, prints the script's stdout and stderr, copies everything the runner sent back to `target/windows-debug/<id>/`, and exits with the script's exit code. A command that runs past its timeout (300 seconds unless you pass `--timeout`, at most 3600) is killed with every process it started.

A round trip takes about 5 to 15 seconds on top of the command itself. The runner is usually ready about a minute after `start`.

Each command runs in a new `pwsh`, so variables don't carry over, but files do. They run in a work folder that stays for the whole session, and `$env:DBG_WORK` holds its path. These are the other variables a command gets:

| Variable | What it is |
| --- | --- |
| `DBG_OUT` | Folder for files to send back, such as screenshots and logs |
| `DBG_IN` | Folder with the files you sent with `put` |
| `DBG_TOOLS` | `scripts/windows-debug`, with `screenshot.ps1` and `linux-host.ps1` |
| `DBG_WORK` | The work folder |

To leave a GUI app running between commands, start it with `Start-Process` and return. A process that is still running when its command times out is killed. The runner's screen is 1024x768. Output is plain text (`NO_COLOR=1`), and `wsl.exe` writes UTF-8 (`WSL_UTF8=1`).

For longer scripts, write them to a file and send it with `-f`, so that your shell does not change their quotes.

## Try the Windows client

```sh
scripts/windows-debug.sh run --timeout 600 'irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex'
scripts/windows-debug.sh run 'Start-Process "$env:LOCALAPPDATA\Programs\outpost\outpost.exe"; Start-Sleep 20'
scripts/windows-debug.sh shot app
```

`outpost.exe` is a GUI program with no console. It does not print to stdout, and an argument it doesn't accept, such as `--version`, opens a modal usage dialog that stays until someone presses OK. Start it with `Start-Process` rather than `&`, so that the command returns.

### Connect it to a Linux daemon

The runner can't reach a host outside GitHub over SSH without a tunnel, but it can run Linux in WSL2. `linux-host.ps1` imports Alpine Linux into WSL2, installs sshd and the tools `outpostd` needs, makes a project at `/root/project`, and adds an SSH host named `linux` to the runner's `~/.ssh/config`. It takes about 15 seconds.

```sh
scripts/windows-debug.sh run --timeout 300 '& "$env:DBG_TOOLS/linux-host.ps1"'
scripts/windows-debug.sh run 'Start-Process "$env:LOCALAPPDATA\Programs\outpost\outpost.exe" -ArgumentList "ssh","linux:/root/project"; Start-Sleep 30'
scripts/windows-debug.sh shot connected
scripts/windows-debug.sh run 'ssh linux "ps -ef | grep outpostd"'
```

`linux-host.ps1 -Ask` also adds a host that Windows knows nothing about, for what a user meets on the first connection: `outpost.exe ssh dev@stranger` has to ask about its key and for the password `harbour-7`, and the login shell there is tcsh.

The client installs `outpostd` into `~/.local/share/outpost/bin` on the host the first time it connects. The host needs a readable `/proc/locks`, so WSL1 does not work.

## Drive a GUI by hand

`input.ps1` clicks, drags and types on the runner's desktop, for a client that nothing else can drive there:

```powershell
. "$env:DBG_TOOLS/input.ps1"
Focus-Window outpost
Send-Keys '^+p'          # SendKeys syntax: ^ Ctrl, + Shift, % Alt, {ESC}
Send-Click 548 49
Send-Drag 400 90 800 400; Send-Release
```

To try a client built from your own commit, run `& "$env:DBG_TOOLS/build-client.ps1"` with a long timeout (about 10 minutes). It runs `pixi run build`; the runner has pixi and Native Shell. A client whose protocol differs from the latest release needs a matching Linux daemon: build `outpostd` for `x86_64-unknown-linux-musl`, send it with `put`, and start the client with `$env:OUTPOST_DAEMON_ARTIFACT` set to it.

## A Linux session

`scripts/linux-debug.sh` takes the same commands and drives an Ubuntu runner through the branch `claude/linux-debug`, with bash commands instead of PowerShell. The same workflow starts it. The runner has an X display at `:99` (1280x800), and pixi with what builds outpost, so run `cargo` or `nsh` as `pixi run cargo …` in `$GITHUB_WORKSPACE`. `"$DBG_TOOLS/screenshot.sh" NAME` saves a screenshot, and `"$DBG_TOOLS/app.sh"` checks out a branch, builds outpost, starts it on a demo project and drives it with `nsh test --attach` (see the script's header). `ci/live/*.live.tsx` holds the runs used to try changes in the real app.

## Ending a session

A session ends when you run `stop`, when its time limit passes (`--minutes`, at most 340), or when no command has come for `--idle` minutes. GitHub ends any job at 6 hours. Cancelling the run in the Actions tab also ends it. In every case the workflow keeps the artifact and deletes the branch. If the runner never started, the branch stays; delete it by hand before you start the next session.

Settings, as environment variables: `WINDOWS_DEBUG_REMOTE` (default `origin`), `WINDOWS_DEBUG_BRANCH` (default `claude/windows-debug`; the workflow listens only to that name), `WINDOWS_DEBUG_OUT` (default `target/windows-debug`) and `WINDOWS_DEBUG_POLL` (seconds between checks, default 3).
