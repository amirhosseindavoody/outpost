# outpost

outpost is an open-source agentic development environment with a native desktop application and a headless daemon. Open local workspaces on Linux, or connect over SSH to a Linux host.

![outpost with the Explorer, an open Markdown file, tabs, and the status bar](docs/screenshot.png)

## Features

- **Remote development over SSH:** outpost connects with your OpenSSH keys. It installs or upgrades `outpostd` on Linux x86-64 and ARM64 hosts, and it asks before it replaces an active daemon. It supports saved remotes, reconnects with backoff, and restores session state. It also provides `status`, `stop`, `restart`, and `reload` server commands. When the daemon stops, it logs peak and average memory use.
- **Workspaces rail:** Add, rename, remove, and switch between local and SSH workspaces. Each workspace isolates its state, drafts, terminals, Git operations, and language servers. A new workspace stays restricted until you trust it.
- **Terminal:** The daemon manages terminal tabs and splits with 4000-line scrollback. You can copy on selection, paste with `Ctrl+Shift+V`, and use `Ctrl+click` on file paths on the screen. You can configure the default shell, and Explorer tracks the active shell directory. OSC 0 and OSC 2 set the tab title. After the shell sends OSC 7, that path stays the directory until the next OSC 7. OSC 52 copies text and cannot read the clipboard. You can search scrollback, hold output, capture keys, and restart an exited shell in the same tab. Drag the terminal edge to change its height.
- **Editor:** You can reorder, pin, bulk-close, and split tabs. The editor supports revisioned saves (`Ctrl+S`), daemon-checkpointed drafts, and untitled buffers. It also provides syntax and log highlights, word wrap, and a Markdown preview that shows Mermaid blocks as source. The editor keeps the file encoding and line endings. You can turn on auto-save, trailing-space trim, and a final newline. Command palette actions add carets, comments, and line edits. Drag with Alt+Shift to select a column. On Linux, use Control+Alt. You can fold lines, show whitespace, and set column rulers. The editor keeps those choices for each file. Drag a split edge to resize editor groups. You can record editor commands and toggle bookmarks. Emacs and Vim chords stay with the editor. A file larger than 1 MiB opens as a page you can edit and save. The Contents list jumps to headings in the active Markdown file.
- **Explorer:** You can browse workspace folders with a live filter and configurable hidden patterns that hide `.git` by default. Explorer shows file type glyphs and lets you multi-select, copy paths, rename items, and delete items in batches. Show hidden files and show ignored files are separate. One click opens a preview tab. Cut and paste move entries. Escape cancels a cut. Drag its edge to resize the shared sidebar.
- **Language servers:** The daemon runs `tombi` (TOML), `ruff`, and `ty` (Python) on the daemon host. You can configure their commands, arguments, and routing. You can inspect per-server status and logs, and start, stop, or restart individual servers.
- **Problems and format:** The Problems panel filters findings across the workspace and open files. You can format documents with `Alt+Shift+F` and enable optional format on save.
- **Agents panel:** You can start and reattach to coding agent CLIs (such as Codex, Claude, or Cursor Agent) on the daemon host. These sessions stay active when a client disconnects. The panel shows Running or Exited. A daemon restart starts a new process. Ask sends the open file, the caret line, and your question to a configured agent.
- **Source Control:** You can compare a file with HEAD, the index, or a commit. You can stage or revert one hunk, edit a split diff, and keep diff tabs. History lists commits. A confirmed merge conflict offers Current, Incoming, Both, and Base.
- **Navigation and search:** You can use Quick Open (`Ctrl+P`), the Command Palette (`Ctrl+Shift+P`), in-buffer find and replace (`Ctrl+F`), and file-content search (`Ctrl+Shift+F`).
- **Settings and keybindings:** outpost uses layered local, daemon, and per-workspace JSON settings (`Ctrl+,`). It supports live daemon config reloads and context-aware keybindings. Content zoom changes editor and terminal text. UI zoom stays in the client settings.
- **Platforms:** outpost provides a native Linux desktop application and a headless Linux daemon. A portable Windows client connects over SSH to a Linux daemon.

Run `outpost` locally with `outpost /path/to/project`, or connect over SSH with `outpost ssh user@host:/path`. To build from source, see [docs/building.md](docs/building.md). Release scripts write checksums and install or remove the binaries.

## Documentation

- [Build from source](docs/building.md)
- [Roadmap](docs/ROADMAP.md)
- [Design](docs/DESIGN.md)
- [Protocol](docs/PROTOCOL.md)
