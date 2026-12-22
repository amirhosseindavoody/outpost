# outpost

outpost is an open-source development environment with a desktop app and a headless daemon for local use or SSH.

Website: https://amirhosseindavoody.github.io/outpost/

![outpost editor with tabs and breadcrumbs](docs/screenshots/editor.png)

## Install

On Linux (x86_64), this installs `outpost` and `outpostd` into `~/.local/bin`:

```sh
curl -fsSL https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.sh | sh
```

On Windows, run this in PowerShell. It installs the portable `outpost.exe` into `%LOCALAPPDATA%\Programs\outpost` and adds that folder to your user PATH:

```powershell
irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex
```

Both scripts download the latest release, check it against its `.sha256` file and stop if it doesn't match. Set `OUTPOST_VERSION=v0.6.0` to install a given release. On Linux, `PREFIX` changes the install folder and `OUTPOST_LIBC=gnu` picks the glibc build in place of the static musl one. On Windows, `OUTPOST_INSTALL_DIR` changes the folder and `OUTPOST_NO_PATH=1` leaves your PATH alone. Run `outpost update` later to update.

To install by hand instead:

1. Download the archive for your system from the GitHub Releases page. Use a Linux tar.gz or .deb file. Use a Windows zip file for the client.
2. Check the SHA256 file.
3. On Linux, run the included `install.sh`, or install the .deb package. On Windows, unzip the archive and run `outpost.exe`. The Windows client connects to a Linux daemon over SSH.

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

### Editor

The editor has tabs, splits, breadcrumbs, and syntax colors.
You can find and replace text, use multiple cursors, fold lines, edit large files, and open a Markdown outline.

![Editor with tabs, splits, and breadcrumbs](docs/screenshots/editor.png)

### Managed language servers

1. Trust the workspace. Open a supported file. By default, the daemon installs the servers for that file type. It uses Ruff and ty for Python, Tombi for TOML, clangd for C and C++, and rust-analyzer for Rust. On Linux and macOS, it uses light-json-lsp for JSON and JSONC.
2. Find the servers in `~/.cache/outpost/lsp` on the daemon host. If the daemon uses `XDG_CACHE_HOME`, look in `$XDG_CACHE_HOME/outpost/lsp`.
3. To change a server, open **Settings**. Select **Daemon** and click **Edit JSON**. In `lsp.servers`, set `"enabled": false` to turn a server off. Set `"path": "/path/to/server"` to use your own copy. Set `"preferPath": true` to try the daemon's `PATH` first. Include each server you want to keep. Click **Save**. [See a sample configuration](docs/building.md#language-servers).
4. Open **Settings**. Select **Local**. Under **Editor**, turn on **Format on save**. Click **Save**.
5. Open the command palette. Run **Toggle Problems**. Select an error or a warning to go to its line in the editor.
6. Open a Python file. Run **Organize Imports** from the command palette to sort its imports with Ruff.
Ruff and ty mark errors in the editor. The Problems panel lists them, and the status bar counts them.

![Ruff and ty errors with the Problems panel](docs/screenshots/lsp-lint.png)

Put the pointer on a name to see its type, its docs, and its errors.

![Hover tooltip from ty](docs/screenshots/lsp-hover.png)

**Format Document** formats the file with Ruff.

| Before | After |
|---|---|
| ![Python file before Format Document](docs/screenshots/lsp-format-before.png) | ![Python file after Format Document](docs/screenshots/lsp-format-after.png) |

**Organize Imports** sorts the imports with Ruff.

| Before | After |
|---|---|
| ![Imports before Organize Imports](docs/screenshots/lsp-imports-before.png) | ![Imports after Organize Imports](docs/screenshots/lsp-imports-after.png) |

### Explorer

Explorer shows file icons, Git colors, and Markdown contents.
You can open a preview tab, rename an item, cut and paste, and set ignore rules.

![Explorer with file icons](docs/screenshots/explorer.png)

### Terminal

The daemon manages terminal tabs and splits, and you can search the scrollback.
Terminal sessions stay active after the client disconnects. If the daemon
restarts, the window opens new shells in their place, and a program that
registered a resume command with OSC 7577 (see docs/agents/SKILL.md) gets a
Resume button there.

![Terminal tabs](docs/screenshots/terminal.png)

### Dev Containers

Reopen a local workspace in its Dev Container from the command palette.
The app reads `.devcontainer/devcontainer.json` or `.devcontainer.json`.
It copies `outpostd` into the container and runs the daemon there.
You can rebuild the container, stop it, reopen the local folder, or show the log.
Use `outpost devcontainer` to start, rebuild, stop, show, or open the container.

### Source Control

Source Control shows diffs and commit history.
You can stage or revert one hunk, and you can resolve merge conflicts.
A graph of commits, branches, and tags shows at the bottom of the panel. Click a commit to see its files.

![Source Control diffs](docs/screenshots/source-control.png)

### Search

Press `Ctrl+Shift+F` to search and replace text across the workspace.
Press `Ctrl+P` to open Quick Open.

![Workspace search](docs/screenshots/search.png)

### Command palette

Press `Ctrl+Shift+P` to open the command palette.

![Command palette](docs/screenshots/palette.png)

### Agents

The Agent Manager runs an agent session on the daemon. The session shows the prompt, the agent reply, tool calls, and file diffs.

The manager supports these agents:

- Cursor (`agent` or `cursor-agent`) and Gemini use ACP.
- GitHub Copilot uses `copilot --acp`.
- Codex uses `codex exec --json`.
- Claude Code uses `stream-json`. `claude-code-acp` uses ACP.

Start a session:

1. Open **Agents**.
2. Select **New session**.
3. Select an agent. Install its command on the workspace host. For SSH and container workspaces, the list shows only commands that the remote daemon can run.
4. Type a prompt. Select **Start**.

The session list shows the sessions of the open workspace. Select **All workspaces** above the list to also see the sessions of every other workspace on the same host, grouped by workspace. Select a session from another workspace to switch the window to that workspace and open it. The app keeps your choice.

To set up GitHub Copilot, do these steps.

1. Run `npm install -g @github/copilot` on the workspace host.
2. Run `copilot login` on that host.
3. Set the outpost workspace trust to **Trusted**.

Enter a Copilot model ID or select a model from the list that Copilot supplied in an earlier session.

When the agent asks for approval, select **Allow** or **Reject**.
Select **Stop** to stop the current turn.
Select **End agent session** on a session row to end that session.

The daemon keeps the session running when you close the view or disconnect. Open the session again to read the transcript.
A daemon restart stops the agent and keeps the transcript. Send a follow-up to restart the agent. The daemon resumes the saved agent session when it can. If it starts a new agent session, it sends a short part of the saved conversation for context.

A session has three tabs:

- **Conversation** shows the transcript.
- **Changes** lists each file that the agent added, changed, moved, or deleted, with line counts. Select a file to see each of its diffs. Select **Open file** to open it in the editor.
- **Artifacts** lists what the agent made: new files, code blocks from its replies (select **Copy code**), web links, the side questions you asked, and the forks of the session. Select a side question or a fork to open it.

The lists come from the tool calls in the transcript, so they work with every agent that reports its file edits.

To try another direction without losing the current one, fork the conversation:

- Select **Fork conversation** in the session header to copy the whole conversation into a new session. If the agent is still working, the copy leaves out the running turn and puts its message in the new session's message box.
- Select **Fork from here** under one of your messages to copy only what came before it. That message goes into the new session's message box, so you can change it and send it again.

The fork starts with no agent process. Its first message starts the agent and sends the copied conversation for context, the same way a session continues after a daemon restart. A fork counts toward the limit of 8 sessions in a workspace.

Forks make a tree. A fork keeps its parent's title until you send its first message, which then names it. In the session list, each fork sits under the session it came from, with guide lines as in the file explorer. Select the arrow beside a session to hide or show its forks. A fork shows the path from the first session above its tabs; select a session in the path to go to it, or select **Open the session this was forked from** in the header to go up one level.

To ask something without adding it to the conversation, select **Side question**, type the question, and select **Ask**. The answer shows in a panel above the message box. The side question runs in a separate agent process that gets a copy of the conversation so far, also while the agent is still working. Type a follow-up in the panel's own box to keep asking in the same side question. Each new **Side question** starts a separate one, and the earlier ones stay under **Artifacts**. A session keeps up to 8 side questions; a ninth closes the oldest one that is not answering. Side questions do not show in the session list and do not count toward the session limit.

To ask about a file in the editor, do these steps.

1. Open **Ask agent** from the command palette.
2. Type a question. Select an agent. The prompt includes the file, caret, and selected text.
3. Select **Insert answer** to put the answer at the caret or replace the selection. Select **Open in Agent Manager** to see the full session and answer approval requests.

To use the agent CLI, select **Open in terminal** in the manager or **Ask [agent] in terminal** in the Ask overlay.

Set the `agents` array in the daemon config (`~/.config/outpost/config.json`, or the file in `OUTPOST_CONFIG`). If you do not set this array, the daemon uses the default agents. Each entry needs `name` and `command`. Optional fields are `args`, `backend` (`acp`, `codex`, `claude`, or `cursor`), and `models`.

```json
{
  "agents": [
    { "name": "Cursor", "command": "agent", "backend": "acp", "models": ["composer"] }
  ]
}
```

![Agent session list](docs/screenshots/agents-session-list.png)

![Live agent session](docs/screenshots/agents-live-session.png)

### Settings

Press `Ctrl+,` to open Settings.
The form edits local, daemon, and workspace JSON settings.

![Settings form](docs/screenshots/settings.png)

### Extensions

Put `extension.json` in `.outpost/extensions/<id>/` or in `extensions/<id>/` under the daemon config directory.

An extension can add its own blocks to the dock: a `form` block drawn from the JSON its program prints (text, lists, tables, inputs, images and buttons that call its methods), or a `tui` block that runs its program in a terminal tab. An opener sends files with a given extension or name to one of those blocks, so Open With lists it beside the built-in viewers. Blocks run only in a trusted workspace. See `docs/PROTOCOL.md` for the manifest fields and `ci/live/extension-blocks.live.tsx` for a demo; the demo extension itself is in `docs/examples/demo.notes`.

A window can show another workspace's files beside its own: run "Open another workspace beside this one" from the palette and pick one of your saved workspaces. Its explorer opens in the dock, marked with the host. Click a text file there to read it, right-click an entry to copy it to the other workspace, or drag it onto the other explorer to copy it into the folder under the mouse. Files dropped from your file manager onto an explorer are copied to that workspace's host.

A zip, jar or tar archive opens as a folder: its files show in a tree, a click shows a text file, and Extract copies one next to the archive, all on the host that has the archive. A log with terminal colors opens in Colored output, with the colors drawn and the other escape codes left out; Open With still offers the text editor. `docs/fixtures/edge-cases` has files that test how each viewer copes.
Trust the workspace before a workspace extension loads.
Open Settings, then Extensions, to enable an extension or to reload the list.
A palette command can open a text buffer, run in the terminal, or show a status line.
A highlighter marks text in the editor. Explorer can show a section from the extension.

```json
{
  "outpost": 1,
  "id": "tools.echo",
  "name": "Echo",
  "version": "1.0.0",
  "description": "Show a short note.",
  "contributes": {
    "commands": [{ "id": "note", "title": "Show note", "run": ["echo", "hello"], "output": "buffer" }],
    "highlighters": [{ "id": "todo", "pattern": "TODO", "scope": "*.rs", "color": "keyword" }]
  }
}
```

### Themes and languages

Put a theme file in `themes/` next to `client.json` (`$XDG_CONFIG_HOME/outpost` or `$HOME/.config/outpost`).
Run Select Theme, then restart Outpost. The app reads the theme when it starts.
Set `files.associations` in the client settings or the workspace settings. The workspace value replaces the same pattern.
Run Change Language Mode to set the language of the open file for this session.
An extension can add `contributes.languages` with an `id`, file `extensions` or `filenames`, and optional `mapsTo`.

```json
{
  "outpost": 1,
  "name": "Ocean",
  "extends": "dark",
  "colors": {
    "background": "#102030",
    "foreground": "#d6e8f5"
  }
}
```

### Display language

Outpost shows English, German, or Persian.
Run Select Display Language, then restart Outpost. The app reads the language when it starts.
In the client config, `locale` is `auto` or a locale tag (`en`, `de`, `fa`, or a regional tag such as `de-AT`).
`auto` reads the process locale: `LC_ALL`, then `LC_MESSAGES`, then `LANG`. A tag such as `de_AT.UTF-8` uses the German catalog.
Windows, a blank value, `C`, `POSIX`, and a language with no catalog use English.

- You can develop on a remote host over SSH.
- CLI automation includes `outpost open --wait`, `outpost run`, `outpost show`, `outpost open <url>` (also `$BROWSER` in outpost terminals, so a sign-in link from a remote CLI shows in the window with Open in browser and Copy link), and `outpost events` (daemon events as JSON lines), plus workspace commands, code tours, and a start dashboard. They also work in a terminal on an SSH or WSL host, where outpost puts `outpost` on PATH.
- You can create, switch, and safely remove Git worktree workspaces from the project switcher.
- A new workspace stays restricted until you trust it.
- Release scripts write checksums and install or remove the binaries.
- The default theme is light.

## Documentation

- [docs/building.md](docs/building.md)
- [docs/ROADMAP.md](docs/ROADMAP.md)
- [docs/DESIGN.md](docs/DESIGN.md)
- [docs/PROTOCOL.md](docs/PROTOCOL.md)
