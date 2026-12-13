# outpost

outpost is an open-source agentic development environment with a native desktop app and a headless daemon. Open local or SSH workspaces in a file explorer, code editor, and tabbed terminal.

![Outpost on Linux showing the explorer, a Rust source file, and two terminal tabs](docs/screenshot.png)

## Run from source

Install Rust and [Native Shell 0.9.0](https://nsh.dev/docs/installation.md). For the Linux desktop, install GTK 4.14 or newer development headers, Clang, and pkgconf (`libgtk-4-dev clang pkgconf` on Debian or Ubuntu). Add `nsh` to your path.

```sh
export PATH="$HOME/.nsh/bin:$PATH"
cargo build --locked
./target/debug/outpost /path/to/project
./target/debug/outpost ssh user@host:/path/to/project
./target/debug/outpost --restore
```

Use `outpost status`, `outpost stop`, `outpost restart`, or `outpost reload` (optionally followed by `ssh <target>`) to inspect or manage the local or remote daemon. The desktop app reconnects automatically with backoff if a daemon or SSH connection drops and restores your last workspace, open tabs, active file, and explorer folder from `~/.local/state/outpost/state.json` (`OUTPOST_STATE_FILE`, `$XDG_STATE_HOME/outpost/state.json`, or `%LOCALAPPDATA%\outpost\state.json`).

SSH uses your OpenSSH keys and host keys. The client installs a matching `outpostd` under `~/.local/share/outpost/bin` on Linux x86-64 or ARM64 and asks before replacing a running daemon. Installation uses Perl on the server. If you cross-build, point `OUTPOST_DAEMON_ARTIFACT` at the Linux binary or place it in the client cache at `~/.cache/outpost/outpostd-<version>-linux-<x86_64|aarch64>`. Either command accepts `--list` before the target to print the root directory without opening a window.

Save named SSH targets in the client’s `~/.config/outpost/remotes.json`, for example `{"lab":"dev@host:~/project"}`. Use `outpost ssh lab` to connect or `outpost remotes` to list them.

Edit files and save with Ctrl+S. The daemon checkpoints unsaved edits. Open **Drafts** to recover them. For `.md`, `.markdown`, and `.mdx` files, switch between **Source**, **Preview**, and **Split** (`Ctrl+Shift+M` or **Toggle Markdown preview**) to render headings, tables, alerts, task lists, math, and links natively; `mermaid` blocks show a source code fallback with a copy button because diagram graphics are not rendered without a WebView.

Language tools run on the daemon host. Install `tombi`, `ruff`, and `ty` there, or set their commands and paths in [daemon settings](docs/DESIGN.md#language-servers).

Use Ctrl+P for **Quick open**, Ctrl+Shift+P for **Commands**, and Ctrl+Shift+F to search file contents. Filter the active folder in **Explorer**. Select entries to copy their paths, rename one, or delete the selection. Switch to **Source Control** to inspect diffs against `HEAD`, stage, unstage, commit, and revert or delete changed files.

Use **+ Terminal** to start a shell. Drag to copy terminal text, paste with Ctrl+Shift+V, or Ctrl+click a workspace file path such as `src/main.rs:12:4`. The explorer follows the selected shell inside the workspace.

Open **Agents** to start or reattach to Codex, Claude, or Cursor Agent installed on the daemon host. Agent sessions survive client disconnects. Edit the launch list in **Settings → Daemon → Coding Agents**.

The daemon's default shell and language servers live in `~/.config/outpost/config.json` on the daemon host (`OUTPOST_CONFIG` or `$XDG_CONFIG_HOME/outpost/config.json`). Local UI preferences and keybindings live in `~/.config/outpost/client.json` (`OUTPOST_CLIENT_CONFIG`, `$XDG_CONFIG_HOME/outpost/client.json`, or `%APPDATA%\outpost\client.json`), and per-workspace UI overrides live in `<workspace>/.outpost/settings.json`. Open **Settings** (Ctrl+,) in the app to edit shell, font size, word wrap, Tombi/Ruff/ty server paths, explorer hidden patterns, and context-aware keybindings. Run `outpost reload [ssh <[user@]host[:path] | name>]` or use **Reload daemon config** to reload `config.json` without restarting `outpostd`. If a configured shell fails to start, outpost falls back to `$SHELL` and then `/bin/sh`. Run `outpost restart` (or **Restart server** in **Commands**) after upgrading a local daemon.

## Portable Windows client

From a Windows checkout with Native Shell 0.9.0 and the MSVC Rust toolchain, build the embedded client and use it with a Linux daemon over OpenSSH.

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

See the [roadmap](docs/ROADMAP.md), [design](docs/DESIGN.md), and [protocol](docs/PROTOCOL.md).
