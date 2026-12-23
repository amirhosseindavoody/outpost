# Concepts

The words outpost uses, what each one means, and where to read more.

| Term | Meaning | More |
| --- | --- | --- |
| **Host** | A machine that runs `outpostd`: your own Linux machine, an SSH host, a WSL distribution or a dev container. | [Workspaces and hosts](workspaces-and-hosts.md) |
| **Workspace** | One root folder on one host, opened in a window. A window has one workspace at a time. | [Workspaces and hosts](workspaces-and-hosts.md) |
| **Workspace rail** | The saved list of workspaces in the project menu, for switching a window between them. | [Workspaces and hosts](workspaces-and-hosts.md#the-workspace-rail) |
| **Trust** | Whether a workspace may run its own tools: restricted, trusted or blocked. | [Workspace trust](trust.md) |
| **Block** | Any unit of the workspace that can be shown and driven: an editor, an explorer, a terminal, an agent session, a viewer, settings, an extension's view. | [Blocks and the dock](blocks.md) |
| **Dock** | The centre of the window, where blocks open as tabs in groups that split and move. | [Blocks and the dock](blocks.md#the-dock) |
| **Opener** | A way to show a file: text editor, table, image, hex, archive, colored output, an extension's block. | [Openers and viewers](openers.md) |
| **Terminal (PTY)** | A shell the daemon runs. It keeps running when no window is open. | [Terminals](terminals.md) |
| **Activity** | The state a block reports: idle, working, blocked, error or done. | [Terminals](terminals.md#reporting-state) |
| **Agent session** | A coding agent (Claude Code, Codex, Cursor, Gemini, Copilot…) run by the daemon, with a transcript, tool calls and approvals. | [Agent sessions](agents.md) |
| **Fork, side question** | A copy of a session from a point, and a question asked beside a session without joining its conversation. | [Agent sessions](agents.md#forks-and-side-questions) |
| **Package** | A folder with `outpost.json` that lists block kinds; each block runs as its own program, pushes its view and calls other blocks. | [Packages](packages.md) |
| **Extension** | A folder with `extension.json` that adds commands, highlighters, sidebar sections, languages, blocks, openers, settings, keys and event handlers. | [Extensions](extensions.md) |
| **Settings scopes** | Local (your machine), daemon (the host) and workspace (one root). | [Settings and keybindings](settings.md) |
| **Client command** | A request from the CLI for a window to do something: open a file, run an action, show text or a link. | [The protocol](../architecture/protocol.md#client-commands) |
