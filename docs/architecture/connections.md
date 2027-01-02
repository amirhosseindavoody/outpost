# Connections and hosts

The app reaches a daemon in one of four ways. Whichever it uses, the protocol on top is the same, so every feature works the same way locally and remotely.

| Target | How you open it | How the app connects |
| --- | --- | --- |
| Local folder | `outpost /path`, or `outpost.exe C:\path` | The per-user Unix socket, which Windows has too. The app starts the daemon if none is running; on Windows from a copy in `%LOCALAPPDATA%\outpost\daemon`, so that an update never meets a running program. |
| SSH host | `outpost ssh user@host:/path`, `outpost ssh user@host` for the home folder, or a name from `remotes.json` | `ssh host outpostd --multiplex`, once. The gateway joins each connection to that host's daemon socket. |
| WSL, from Windows | `outpost.exe wsl:<distribution>:<path>`, or a distribution's name in the project menu's **Add** form | As an SSH host, with `wsl.exe` in place of `ssh`: the distribution needs no SSH server. Its ports are already on this computer's `localhost`. |
| Dev container | Palette: **Dev Container: Reopen in Container**, or `outpost devcontainer open` | The app copies `outpostd` into the container and runs it with `docker exec`, once. The target is `container:<id>:<path>`. |

## One connection per machine

A window needs several connections to a daemon, so that a slow search holds up no typing, and more when it has several workspaces. Each `ssh` costs several round trips, a login and perhaps a one-time code. So the program starts one `ssh` (or `wsl.exe`, or `docker exec`) per machine and keeps it until it ends. All its connections to the daemon there go through it as channels (`crates/outpost/src/machine.rs`, `crates/outpost-protocol/src/mux.rs`). On the other side, `outpostd --multiplex` joins each channel to the daemon's socket.

- **A channel is a connection like any other.** The daemon knows nothing of the sharing: a channel has its own workspace and its own thread there, so requests of one channel don't wait for those of another.
- **Channels take turns.** At most 16 KiB of one channel go before the next one's, and at most 512 KiB of a channel are under way until they are read. So a large file that arrives delays a key press by milliseconds.
- **The first connection asks nothing in advance.** The gateway's first line says which daemon is installed and which one runs. Only when those don't fit does the app probe the host and install its own (see [below](#the-daemon-on-the-host)).
- **A dead network is noticed.** After 15 seconds of silence the client asks for a sign of life, and after 25 more it ends the connection and with it every channel. The next request connects again.

Measured with a line that takes 20 ms each way: what one switch to another folder of the host connects took 1.53 s with an `ssh` per connection, and takes 0.18 s now. The first folder takes 0.63 s instead of 1.54 s.

## SSH

![The Windows client connected over SSH to a Linux host in WSL](../images/windows-ssh-window.png)

SSH carries only frames: it allocates no terminal, uses stdout for frames and stderr for errors, and inherits OpenSSH's authentication and host-key checks. The remote path travels in a frame, not on the command line.

### What OpenSSH asks

OpenSSH has no terminal here, so it asks a program: `SSH_ASKPASS` is outpost itself (`outpost.exe`, or the command line beside the window elsewhere), with `SSH_ASKPASS_REQUIRE=force`. That process sends the question through a socket in the private runtime folder to the window that started `ssh`, and prints the answer (`crates/outpost/src/ask.rs`). The window shows a dialog for a new host's key with its fingerprint, a password, a key's passphrase, or anything else, such as a one-time code.

- `StrictHostKeyChecking` stays as the user has it, so a changed key is refused without a question.
- The window connects to a host once, so it asks once, also for a one-time code. It keeps passwords and passphrases in its memory for when it has to connect again and for port tunnels, which are an `ssh` of their own. When the host doesn't take one, it is forgotten and the window asks again. A one-time code is asked each time.
- **Cancel** ends that connection, and a reconnect then waits until the user asks for it.
- `outpost --list`, `status` and the other commands let OpenSSH ask in their terminal. Without a terminal, or with an OpenSSH that is too old to ask a program (before 8.4, on Windows before 8.1), it runs with `BatchMode=yes` and fails instead.

### The user's shell on the host

An SSH server hands the command line to the user's login shell, which may be csh or fish. csh ends a quoted text at a line end and reads `!` even inside one. So each script goes as one line of quoted words in which all but plain characters are octal numbers, and `sh` turns it back (`for_any_shell` in `crates/outpost/src/hosts.rs`). A test runs such a line through every shell that the computer has.

### The daemon on the host

Mostly the gateway's first line says that the host has this version's daemon, and nothing else is necessary. Otherwise the app makes sure that it gets one:

1. It probes the host: Linux, macOS or Windows on x86-64 or ARM64, and whether `outpostd` is already in `~/.local/share/outpost/bin` or on `PATH`.
2. If the daemon is missing or a different version, it uploads one (a local build, one that came with the app, or this version's from the GitHub release, checked and kept in `~/.cache/outpost`) and installs it under a lock.
3. If an older daemon is running with clients attached, the window asks before it replaces it, because that ends those clients' terminals.

A **Windows host** needs its OpenSSH server switched on (**Settings ▸ System ▸ Optional features**), with cmd or PowerShell as its shell. The probe for Linux fails there, so the app asks for the system's name and goes on with PowerShell scripts, sent encoded so that both shells read them the same (`crates/outpost/src/windows_host.rs`). The daemon goes to `%LOCALAPPDATA%\outpost\bin`. `outpost ssh me@pc:C:/work` opens a folder there. Paths have `/` everywhere in outpost.

Saved names live in `remotes.json` next to `client.json` and are listed by `outpost remotes`. The workspace rail in the project menu also keeps named local and SSH workspaces.

## Dev containers

The app reads `.devcontainer/devcontainer.json` or `.devcontainer.json` (JSON with comments) and supports `name`, `image`, `build`, `workspaceFolder`, `forwardPorts`, `remoteUser`, `containerEnv`, `postCreateCommand` and `runArgs`. It works for a local workspace only, and not with Docker Compose. The palette and `outpost devcontainer up|rebuild|down|status|open` start, rebuild, stop and inspect it, and the **Dev Container Log** tab shows each step.

## Several hosts in one window

A window has one workspace, but it can open other saved workspaces beside it: run **Open another workspace beside this one** from the palette. Each extra target gets its own connection (its own `hello` and `open`, through the [one that the machine has](#one-connection-per-machine)), so it can be another SSH host, a container or a local folder. Its explorer opens in the dock, marked with the host.

Resources name their host as `file://<host>/<path>`, with an empty host for the window's own workspace. Copying between hosts reads the source a page at a time with `fs_read_range` and writes the destination with `fs_write`; it never replaces a file that is already there, and it stops past 2000 files or 1 GiB.

![An explorer for a second host in the dock](../images/dock-explorer-host.png)

## Port tunnels

When a program in a workspace terminal listens on a TCP port, the **Ports** block offers to open it. For a local workspace that is `localhost`. For an SSH workspace the native module starts `ssh -N -L` and opens the local end. See [ports and tunnels](../behavior/ports.md).

## Links from remote programs

Terminals the daemon starts get `BROWSER` pointed at a script that runs `outpost open <url>`. A sign-in link printed by a CLI on a remote host therefore shows in your window, with **Open in browser** and **Copy link**, instead of trying to start a browser on the server.
