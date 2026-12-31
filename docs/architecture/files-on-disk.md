# Files on disk

outpost keeps your settings and its state in a handful of files. Files on **your machine** belong to the desktop app; files on the **workspace host** belong to the daemon. For a local workspace both are the same machine.

`$XDG_CONFIG_HOME` defaults to `~/.config`, `$XDG_STATE_HOME` to `~/.local/state` and `$XDG_CACHE_HOME` to `~/.cache`. On Windows they default to `%APPDATA%`, `%LOCALAPPDATA%` and `%LOCALAPPDATA%`, and the daemon's socket, lock and process id are in `%LOCALAPPDATA%\outpost\run`.

## On your machine (desktop app)

| File | Linux | Windows | Holds |
| --- | --- | --- | --- |
| Client settings | `$OUTPOST_CLIENT_CONFIG`, else `$XDG_CONFIG_HOME/outpost/client.json` | `%APPDATA%\outpost\client.json` | Your editor, terminal, explorer and interface settings, keybindings, theme, display language and opener choices. |
| Themes | `themes/` next to `client.json` | same | Theme files. |
| Saved SSH names | `remotes.json` next to `client.json` | same | Names for `outpost ssh <name>`. |
| Window state | `$OUTPOST_STATE_FILE`, else `$XDG_STATE_HOME/outpost/state.json` | `%LOCALAPPDATA%\outpost\state.json` | The last target (for `outpost --restore`), the saved workspaces, the places of the sidebar views (`views`, only when they were moved) and, per workspace: open and pinned tabs, the dock layout, the sidebar tab and width, terminal splits and their scrollback (at most 64 KiB and 4000 lines each), diff tabs, and resume commands registered with OSC 7577. |
| Notifications | `notifications/` next to `state.json` | same | Which permission requests were shown on the desktop, so that several windows show one once. Files older than a day are removed. |

## On the workspace host (daemon)

| File | Where | Holds |
| --- | --- | --- |
| Daemon config | `$OUTPOST_CONFIG`, else `$XDG_CONFIG_HOME/outpost/config.json` | Shell and arguments, language servers, agents. Settings that start programs can only be set here. |
| Workspace settings | `<root>/.outpost/settings.json` | Per-workspace editor, terminal and explorer overrides, and opener choices. The daemon refuses `terminal.shell`, `terminal.args` and `lsp` here. |
| Trust choices | `workspace-trust.json` in the daemon config folder | Restricted, trusted or blocked, per root. |
| User packages | `packages/<id>/` in the daemon config folder | Packages for every workspace on this host, including ones installed from Git (with `.outpost-install.json` recording the URL and commit). |
| Package settings | `package-settings/<id>.json` in the daemon config folder | Values of a package's settings, secrets included. Readable by the daemon's user only. |
| Package switches | `package-state.json` in the daemon config folder | Which packages are off, per workspace. |
| Workspace packages | `<root>/.outpost/packages/<id>/` | Packages for one workspace; they show only once it is trusted. |
| Draft checkpoints | `$XDG_STATE_HOME/outpost/` (mode `0700`) | Unsaved buffers and untitled buffers, for recovery. |
| Large-file journals | `$XDG_STATE_HOME/outpost/large/` | Edits to a file over 1 MiB, written before they apply, so a crash can recover them. |
| Agent transcripts | `$XDG_STATE_HOME/outpost/agents/` | Each session's transcript and the agent's own session id, for resume after a restart. |
| Language servers | `$XDG_CACHE_HOME/outpost/lsp/` | Managed language server downloads, checked by SHA-256. |
| Runtime folder | `$OUTPOST_RUNTIME_DIR`, else `$XDG_RUNTIME_DIR/outpost`, else `/tmp/outpost-<uid>` | `outpostd.sock`, `outpostd.lock`, `memory.log` after a clean stop, and an `ask-<process>.sock` for each window, where SSH's questions reach it. |
| Installed daemon | `~/.local/share/outpost/bin/outpostd` | The daemon the app installs on SSH hosts. |

## Agent setup files

**Settings ▸ Daemon ▸ Agents ▸ Teach agents to use outpost** writes into the coding agents' own folders in the daemon user's home: a stub skill in `~/.claude/skills/outpost/` and `~/.agents/skills/outpost/`, and a session hook in `~/.claude/settings.json` (and `~/.codex/hooks.json` when `~/.codex` exists). Turning it off removes only outpost's files and hook. See [agent sessions](../concepts/agents.md#teaching-agents-about-outpost).

## In memory only

Some state is never written: the dock layout the daemon shares between windows, the explorer selection a window reports, the files agents touched in the last 15 minutes, the client-command queue and the PTYs' output history. A daemon restart clears them.
