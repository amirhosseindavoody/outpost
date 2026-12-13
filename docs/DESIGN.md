# Design

Native Shell 0.9 renders the TSX desktop app. A Rust extension runs blocking daemon requests off the UI thread. On Linux the launcher and SSH gateway connect to the same per-user Unix socket. A lock held for the daemon's lifetime serializes startup. The daemon serves concurrent connections, each with its own workspace and terminals. Client reconnection, buffer reconciliation, and workspace layout recovery run in the desktop host, while a multi-root workspace rail remains a future milestone. [Native Shell's Rust extension model](https://nsh.dev/docs/nshm.md)

The socket lives in a private user-owned directory. Remote connections inherit OpenSSH's authentication and host-key verification. A connection grants shell access as the daemon user. Directory and file reads use a workspace directory handle to constrain paths, while terminal processes run with the daemon user's ordinary OS permissions. The daemon reads shell settings from its own machine. [Protocol](PROTOCOL.md)

## Built-in editor

Use Native Shell's Rust-backed `Editor` in the TSX app. It loads daemon-owned buffers and uses revision checks for edits and saves. Its built-in highlighter uses the file name to infer the language. The widget provides desktop text input, IME, selections, and code rendering as the editor grows. [Native Shell Editor](https://nsh.dev/elements/editor.md)

The client applies input locally and sends bounded UTF-8 snapshots. The daemon shares revisions across clients, checkpoints dirty buffers and checks for conflicting disk changes before saving. Paged files and incremental protocol edits remain future work. Keep viewport highlighting in the client and evaluate tree-sitter for grammars the Native Shell highlighter lacks.

A custom editor in the Rust extension would give direct control over rendering and the buffer API, with separate work for input, accessibility, and Windows integration. A WebView editor would add a browser runtime and a second UI stack. Native Shell's existing widget lets outpost start with a native editor and focus on the client–daemon buffer API.

## Markdown preview

`.md`, `.markdown`, and `.mdx` tabs offer **Source**, **Preview**, and **Split** views using Native Shell's native `TextView` (`Text` and `View` elements without a WebView). It renders CommonMark and GitHub Flavored Markdown (tables, task checkboxes wired back to buffer edits, alerts, footnotes, syntax-highlighted code blocks, and KaTeX math) and updates live as you edit. Workspace-relative links open target files in the editor (supporting `#L<line>` / `:line:col`), while `http(s):` and `mailto:` links delegate to `openUrl`. Because Native Shell renders without a browser/JS diagram runtime, fenced ```` ```mermaid ```` blocks render as a labeled native source-code fallback card with a copy action rather than graphical diagrams.

## Language servers

The daemon starts `tombi lsp` for TOML, `ruff server` for Python diagnostics and formatting, and `ty server` for Python diagnostics, hover, completion, and definitions. It finds them on the daemon process's `PATH`. Edit them in **Settings → Daemon** or set `lsp.servers` in the daemon's `config.json` and run `outpost reload` (or save in the Settings view) to restart only changed or removed servers without restarting `outpostd`. An empty list disables language servers.

```json
{
  "lsp": {
    "servers": [
      {
        "name": "ty",
        "command": "/home/dev/.local/bin/ty",
        "args": ["server"],
        "languages": ["python"],
        "features": ["diagnostics", "hover", "completion", "definition"]
      }
    ]
  }
}
```

The Problems panel shows workspace push diagnostics and diagnostics for opened files from pull servers, supports scope (`All files`/`Current file`), severity, and text filters, renders related diagnostic locations, and jumps to findings across files. Use **Format** (or the **Format document** command / `Alt+Shift+F`) for document formatting, enable **Format on save** in **Settings** (`editor.formatOnSave` in local or workspace settings), and use **F12** or **Ctrl+click** for definitions. The daemon supports both push and pull diagnostics. Push notifications without a document version are associated with the server's current document.

## Settings and keybindings

Configuration splits across three JSON files by authority:

- Local client (`$OUTPOST_CLIENT_CONFIG`, `$XDG_CONFIG_HOME/outpost/client.json`, `%APPDATA%\outpost\client.json`, or `~/.config/outpost/client.json`): editor and terminal font size, word wrap, explorer hidden glob patterns, and context-aware `keybindings` (`global`, `editor`, `terminal`).
- Daemon (`$OUTPOST_CONFIG`, `$XDG_CONFIG_HOME/outpost/config.json`, or `~/.config/outpost/config.json` on the daemon host): default `terminal.shell`/`terminal.args` and `lsp.servers`.
- Workspace (`<root>/.outpost/settings.json` on the daemon host): per-workspace overrides for editor font size, terminal font size, word wrap, and explorer hidden patterns. Executable settings (`terminal.shell`, `terminal.args`, `lsp`) are rejected here.

Keybindings resolve in order `user[context] > user[global] > default[context] > default[global]` with `"action": null` unbinding a shortcut. Context-specific bindings activate based on whether the editor, terminal, or another surface holds focus.

## Reconnection, restore, and daemon lifecycle

- **State persistence**: Client state lives in `$OUTPOST_STATE_FILE`, `$XDG_STATE_HOME/outpost/state.json`, `%LOCALAPPDATA%\outpost\state.json`, or `~/.local/state/outpost/state.json`. It stores `lastTarget` (for `outpost --restore` and bare launch fallback) plus per-workspace `tabs`, `activeFile`, `folder`, active sidebar tab, `pinnedTabs`, `editorLayout` (dock split groups), and `terminals` (split panes and active shells).
- **Auto-reconnect**: Transport failures (`EOF`, broken pipe, socket error) clear the native client handle, surface a live status indicator with exponential backoff (`500 ms` up to `15 s`), and pause editor/terminal polling until reconnected. On reconnect, dirty buffers push unsaved edits back when disk has not diverged, or keep local drafts flagged stale when it has.
- **Lifecycle commands**: `DaemonStatus` reports PID, version, protocol version, uptime, active session count, and config path. `DaemonStop` unlinks the local socket cleanly, and restarts wait for the exclusive `outpostd.lock` to release before starting a replacement daemon. Both CLI (`outpost status|stop|restart|reload`) and the desktop command palette expose these controls.
