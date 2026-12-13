# Building from source

## Prerequisites

- Rust (2024 edition)
- [Native Shell 0.9.0](https://nsh.dev/docs/installation.md) with `nsh` on your `PATH`
- Linux desktop build dependencies: GTK 4.14+ development headers, Clang, and `pkgconf` (`libgtk-4-dev clang pkgconf` on Debian/Ubuntu)

## Build and run

```sh
export PATH="$HOME/.nsh/bin:$PATH"
cargo build --locked
./target/debug/outpost /path/to/project
./target/debug/outpost ssh user@host:/path/to/project
./target/debug/outpost --restore
```

`cargo build --locked` builds both `outpost` and `outpostd` in `target/debug/`.

- **Local**: pass a workspace path, or omit it to open the current directory. `outpost` launches the desktop app with `nsh run` from the repo checkout (`OUTPOST_APP_DIR`) and uses the sibling `outpostd` (`OUTPOST_DAEMON`).
- **SSH**: uses your OpenSSH keys and host keys. The client installs a matching `outpostd` to `~/.local/share/outpost/bin/outpostd` on Linux x86-64 or ARM64 (requires Perl with `Fcntl` on the server) and asks before replacing a running daemon. When cross-building, set `OUTPOST_DAEMON_ARTIFACT` to the Linux `outpostd` binary or place it at `~/.cache/outpost/outpostd-<version>-linux-<x86_64|aarch64>`.
- **Restore**: `outpost --restore` reopens your last workspace, tabs, splits, active file, explorer folder, and terminal sessions from `state.json`.

## CLI commands

Daemon commands target the local daemon by default, or a remote host when passed `ssh <[user@]host[:path] | name>` (or `[user@]host`):

```sh
outpost status [ssh <target>]   # Show daemon PID, version, protocol, uptime, and sessions
outpost stop [ssh <target>]     # Stop the daemon
outpost restart [ssh <target>]  # Restart the daemon (e.g. after rebuilding outpostd)
outpost reload [ssh <target>]   # Reload daemon config.json without restarting outpostd
outpost remotes                 # List saved SSH remotes from remotes.json
outpost --list [ssh] <target>   # Print the workspace root and entries without opening a window
```

Save named SSH targets in `remotes.json`, for example `{"lab": "dev@host:~/project"}`, and connect with `outpost ssh lab`.

## Config and state files

| Purpose | Host | Default path | Env override |
| --- | --- | --- | --- |
| Local UI & keybindings | Client | `~/.config/outpost/client.json` (`%APPDATA%\outpost\client.json` on Windows) | `OUTPOST_CLIENT_CONFIG` |
| Saved SSH remotes | Client | `~/.config/outpost/remotes.json` (`%APPDATA%\outpost\remotes.json` on Windows) | — |
| Session state | Client | `~/.local/state/outpost/state.json` (`%LOCALAPPDATA%\outpost\state.json` on Windows) | `OUTPOST_STATE_FILE` |
| Daemon shell, LSP, agents | Daemon | `~/.config/outpost/config.json` | `OUTPOST_CONFIG` |
| Workspace UI overrides | Daemon | `<workspace>/.outpost/settings.json` | — |

On Linux, `$XDG_CONFIG_HOME` and `$XDG_STATE_HOME` override `~/.config` and `~/.local/state`. Settings and keybindings can also be edited inside the app via **Settings** (`Ctrl+,`). If a configured shell fails to start, `outpostd` falls back to `$SHELL` and then `/bin/sh`. Executable settings (`terminal.shell`, `terminal.args`, `lsp`) are rejected in `<workspace>/.outpost/settings.json`.

## Language servers

Language servers run on the daemon host. Install `tombi` (TOML), `ruff`, and `ty` (Python) on the daemon host's `PATH`, or configure their commands, arguments, and routing in **Settings → Daemon** or `lsp.servers` in `config.json` (see [DESIGN.md](DESIGN.md#language-servers)), then run `outpost reload`.

## Portable Windows client

From a Windows checkout with Native Shell 0.9.0 and the MSVC Rust toolchain, build the embedded client to connect to a Linux daemon over OpenSSH (Windows runtime verification is in progress):

```powershell
nsh build --release -o .nsh/out/windows-portable-bundle
cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path windows/Cargo.toml
.\windows\target\x86_64-pc-windows-msvc\release\outpost.exe ssh user@host:/path/to/project
```

## Verify

```sh
nsh check
nsh test
cargo build --locked
cargo test --locked
```
