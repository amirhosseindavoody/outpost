# outpost

outpost is an open-source development environment with a desktop app and a headless daemon for local use or SSH.

Website: https://amirhosseindavoody.github.io/outpost/

![The outpost window with the explorer, an editor, a terminal and the status bar](docs/images/ui-window.png)

The daemon owns the workspace on the machine where the code lives, so terminals, agent sessions and unsaved edits survive a closed window or a dropped connection. The [documentation](docs/README.md) explains the architecture, the concepts, the expected behavior and every part of the window.

## Install

On Linux (x86_64), this installs `outpost` and `outpostd` into `~/.local/bin`:

```sh
curl -fsSL https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.sh | sh
```

On Windows, run this in PowerShell. It installs the portable `outpost.exe` into `%LOCALAPPDATA%\Programs\outpost` and adds that folder to your user PATH:

```powershell
irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex
```

Both scripts download the latest release, check it against its `.sha256` file and stop if it doesn't match. Set `OUTPOST_VERSION=v0.6.0` to install a given release. On Linux, `PREFIX` changes the install folder and `OUTPOST_LIBC=gnu` picks the glibc build in place of the static musl one. On Windows, `OUTPOST_INSTALL_DIR` changes the folder and `OUTPOST_NO_PATH=1` leaves your PATH alone.

To install by hand instead:

1. Download the archive for your system from the GitHub Releases page. Use a Linux tar.gz or .deb file. Use a Windows zip file for the client.
2. Check the SHA256 file.
3. On Linux, run the included `install.sh`, or install the .deb package. On Windows, unzip the archive and run `outpost.exe`. The Windows client connects to a Linux daemon over SSH.

### Update

- **Linux:** run `outpost update`. The running daemon and its terminals carry on with the old version until you run `outpost restart`, which ends those terminals.
- **Windows:** when a new version is out, its number shows in the status bar. Click it, read what changed, and press **Update and restart**. **Check for updates** in the command palette looks at once. From 0.11 or older, close outpost and run the PowerShell install line above once more.
- **SSH hosts:** the daemon on the host has to match the app's version, so the app updates it when you connect. If an older daemon is running there, the app asks first, because replacing it ends its terminals.

### What each release file contains

| File | Contains | Desktop app |
| --- | --- | --- |
| Linux tar.gz (glibc or musl, x86_64) | `outpost` CLI, `outpostd` daemon, `install.sh`, `uninstall.sh` | Not included |
| Linux .deb (x86_64) | `outpost` and `outpostd` in `/usr/bin` | Not included |
| Windows zip (x86_64) | portable `outpost.exe` with the desktop app built in, and the static Linux `outpostd` it installs on SSH hosts | Included; connects to a Linux daemon over SSH |

On Linux, the release files are enough to run `outpostd` as an SSH host and to use the CLI. To use the desktop app on Linux, build it from a source checkout with Native Shell as described in [docs/building.md](docs/building.md), and point `OUTPOST_APP_DIR` at that checkout. There is no macOS release.

## Run

Run `outpost /path/to/project` to open a local project.
Run `outpost ssh user@host:/path` to open a project over SSH.
To build from source, see [docs/building.md](docs/building.md).

## Features

- **Remote first.** Open a local folder, a Linux host over SSH, WSL or a dev container; the app installs the matching daemon on the host. Open other hosts' files beside your workspace and copy between them. [Connections](docs/architecture/connections.md)
- **Blocks in one dock.** Files, viewers, settings, diffs, agent sessions, explorers, terminals and package views are all tabs that split and move together. [Blocks](docs/concepts/blocks.md), [the dock](docs/ui/dock.md)
- **Editor and viewers.** Tabs, splits, multiple cursors, [Vim keys](docs/ui/vim.md), folding, large files, encodings, Markdown preview with math and Mermaid; PDF, LaTeX, Word and Excel files, tables, images, hex, archives and colored logs open in their own viewers. [Editor and viewers](docs/ui/editor-and-viewers.md)
- **Managed language servers.** Ruff, ty, Tombi, clangd, rust-analyzer and a JSON server, installed and checked by the daemon. [Language servers](docs/behavior/language-servers.md)
- **Terminals that keep running.** The daemon owns each shell; programs can report their state and how to resume them. [Terminals](docs/concepts/terminals.md)
- **Agent sessions.** Claude Code, Codex, Cursor, Gemini and GitHub Copilot in a native chat view, with tool cards, approvals from any window, changes and artifacts, forks and side questions. Agents can drive the workspace with `outpost block`. [Agent sessions](docs/concepts/agents.md)
- **Source control.** Diffs, hunk staging, conflicts, a commit graph and worktrees. [Sidebar views](docs/ui/sidebar.md#source-control)
- **Packages.** Views, sidebar sections, commands, keys, viewers, formatters, language servers, highlighters and event handlers, all as block kinds in one `outpost.json`, installed from a folder or a Git URL. [Packages](docs/concepts/packages.md)
- **Ports and links.** Dev servers started in terminals show up with an SSH tunnel to open them; links printed on a remote host open in your browser. [Ports](docs/behavior/ports.md)
- **Workspace trust.** A new workspace runs none of its own tools until you trust it. [Trust](docs/concepts/trust.md)
- **CLI automation.** `outpost open --wait`, `outpost run`, `outpost show`, `outpost events`, and `outpost block` for scripts and agents. [Agent guide](docs/agents/SKILL.md)

## Documentation

- [Documentation index](docs/README.md)
- [Architecture](docs/architecture/README.md), [concepts](docs/concepts/README.md), [behavior](docs/behavior/README.md) and [the UI](docs/ui/README.md)
- [Build from source](docs/building.md)
- [Protocol reference](docs/PROTOCOL.md)
- [Roadmap](docs/ROADMAP.md)
