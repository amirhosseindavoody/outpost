# Build from source

## Prerequisites

You need these tools to build outpost:

- Rust (2024 edition)
- [Native Shell 0.9.0](https://nsh.dev/docs/installation.md) with `nsh` on your `PATH`
- Linux desktop build dependencies: GTK 4.14+ development headers, Clang, and `pkgconf` (`libgtk-4-dev clang pkgconf` on Debian/Ubuntu)

## Build and run

1. Add `$HOME/.nsh/bin` to your `PATH`.
2. Build `outpost` and `outpostd` in `target/debug/` with `cargo build --locked`.
3. Run one of the `outpost` commands below to start a session.

```sh
export PATH="$HOME/.nsh/bin:$PATH"
cargo build --locked
./target/debug/outpost /path/to/project
./target/debug/outpost ssh user@host:/path/to/project
./target/debug/outpost --restore
```

- **Local:** Pass a workspace path, or omit the path to open the current directory. `outpost` starts the desktop application with `nsh run` from the repository checkout (`OUTPOST_APP_DIR`). It uses the sibling `outpostd` binary (`OUTPOST_DAEMON`).
- **SSH:** The client uses your OpenSSH keys and host keys. On Linux x86-64 or ARM64, it installs a matching `outpostd` to `~/.local/share/outpost/bin/outpostd` and requires Perl with `Fcntl` on the server. It asks before it replaces an active daemon. When you cross-build, set `OUTPOST_DAEMON_ARTIFACT` to the Linux `outpostd` binary, or put the binary at `~/.cache/outpost/outpostd-<version>-linux-<x86_64|aarch64>`.
- **Restore:** `outpost --restore` reopens your last workspace, tabs, splits, active file, explorer folder, and terminal sessions from `state.json`.

## CLI commands

Daemon commands target the local daemon by default. To target a remote host, pass `ssh <[user@]host[:path] | name>` or `[user@]host`.

```sh
outpost status [ssh <target>]   # Show daemon PID, version, protocol, uptime, and sessions
outpost stop [ssh <target>]     # Stop the daemon
outpost restart [ssh <target>]  # Restart the daemon (e.g. after rebuilding outpostd)
outpost reload [ssh <target>]   # Reload daemon config.json without restarting outpostd
outpost remotes                 # List saved SSH remotes from remotes.json
outpost --list [ssh] <target>   # Print the workspace root and entries without opening a window
```

Save named SSH targets in `remotes.json`, such as `{"lab": "dev@host:~/project"}`. Connect to a saved target with `outpost ssh lab`.

## Config and state files

| Purpose | Host | Default path | Env override |
| --- | --- | --- | --- |
| Local UI & keybindings | Client | `~/.config/outpost/client.json` (`%APPDATA%\outpost\client.json` on Windows) | `OUTPOST_CLIENT_CONFIG` |
| Saved SSH remotes | Client | `~/.config/outpost/remotes.json` (`%APPDATA%\outpost\remotes.json` on Windows) | None |
| Session state | Client | `~/.local/state/outpost/state.json` (`%LOCALAPPDATA%\outpost\state.json` on Windows) | `OUTPOST_STATE_FILE` |
| Daemon shell, LSP, agents | Daemon | `~/.config/outpost/config.json` | `OUTPOST_CONFIG` |
| Workspace UI overrides | Daemon | `<workspace>/.outpost/settings.json` | None |

On Linux, `$XDG_CONFIG_HOME` and `$XDG_STATE_HOME` override `~/.config` and `~/.local/state`. You can also edit settings and keybindings in the application under **Settings** (`Ctrl+,`). If a configured shell fails to start, `outpostd` falls back to `$SHELL` and then `/bin/sh`. `outpostd` rejects executable settings (`terminal.shell`, `terminal.args`, `lsp`) in `<workspace>/.outpost/settings.json`.

## Language servers

Language servers run on the daemon host. You can also configure commands, arguments, and routing in **Settings → Daemon** or `lsp.servers` in `config.json`. See [DESIGN.md](DESIGN.md#language-servers) for details.

1. Install `tombi` (TOML), `ruff`, and `ty` (Python) on the daemon host `PATH`.
2. Run `outpost reload` to apply your changes.

## Portable Windows client

On Windows, use Native Shell 0.9.0 and the MSVC Rust toolchain. Build the embedded client to connect to a Linux daemon over OpenSSH. Windows runtime verification is in progress.

1. Run these commands from your Windows checkout:

```powershell
nsh build --release -o .nsh/out/windows-portable-bundle
cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path windows/Cargo.toml
.\windows\target\x86_64-pc-windows-msvc\release\outpost.exe ssh user@host:/path/to/project
```

## Verify

Run these commands to check and test the workspace:

```sh
nsh check
nsh test
cargo build --locked
cargo test --locked
```
