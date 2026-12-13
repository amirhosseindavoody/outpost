# outpost

outpost is an open-source agentic development environment built as a native desktop app and a headless daemon. Open local workspaces on Linux or connect over SSH to a Linux host.

![Outpost on Linux showing the explorer, a Rust source file, and two terminal tabs](docs/screenshot.png)

## Features

- **Remote development over SSH** — connects with your OpenSSH keys, installs or upgrades `outpostd` on Linux x86-64/ARM64 (asking before replacing a running daemon), supports saved remotes, reconnects with backoff and restores session state, and provides `status`/`stop`/`restart`/`reload` server commands.
- **Workspaces rail** — add, rename, remove, and switch between local and SSH workspaces with isolated state, drafts, terminals, Git, and language servers.
- **Terminal** — daemon-backed tabs and splits with 4000-line scrollback, copy on selection, `Ctrl+Shift+V` paste, `Ctrl+click` workspace file paths, configurable default shell, and Explorer tracking of the active shell's directory.
- **Editor** — tabs with reorder, pin, bulk close, and splits, revisioned saves (`Ctrl+S`), daemon-checkpointed drafts and untitled buffers, syntax and log highlighting, word wrap, and Markdown preview (Mermaid shown as source).
- **Explorer** — browse workspace folders with live filtering, configurable hidden patterns (hiding `.git` by default), file type glyphs, multi-select, copy paths, rename, and batch delete.
- **Language servers** — runs `tombi` (TOML), `ruff`, and `ty` (Python) on the daemon host, with configurable commands, arguments, and routing.
- **Problems and formatting** — filterable Problems panel across workspace and open files, document formatting (`Alt+Shift+F`), and optional format on save.
- **Agents panel** — launch and reattach to coding agent CLIs (such as Codex, Claude, or Cursor Agent) on the daemon host, surviving client disconnects.
- **Source Control** — inspect diffs against `HEAD`, stage, unstage, commit, pull, push, and revert or delete changed files.
- **Navigation and search** — Quick Open (`Ctrl+P`), Command Palette (`Ctrl+Shift+P`), and file-content search (`Ctrl+Shift+F`).
- **Settings and keybindings** — layered local, daemon, and per-workspace JSON settings (`Ctrl+,`), live daemon config reload, and context-aware keybindings.
- **Platforms** — native Linux desktop app and headless Linux daemon; a portable Windows client over SSH to Linux is in progress and being verified.

Run locally with `outpost /path/to/project` or over SSH with `outpost ssh user@host:/path`. To build from source, see [docs/building.md](docs/building.md).

## Documentation

- [Building from source](docs/building.md)
- [Roadmap](docs/ROADMAP.md)
- [Design](docs/DESIGN.md)
- [Protocol](docs/PROTOCOL.md)

See [docs/ROADMAP.md](docs/ROADMAP.md) for planned features and upcoming milestones.
