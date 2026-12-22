# Design

Native Shell 0.9 renders the TSX desktop application. A Rust extension runs blocking daemon requests off the UI thread (see [Native Shell's Rust extension model](https://nsh.dev/docs/nshm.md)). On Linux, the local client and the SSH gateway connect to the same per-user Unix socket. A lock held for the daemon's lifetime serializes startup. The daemon serves concurrent connections, each with its own workspace and terminals. Client reconnection, buffer reconciliation, and workspace layout recovery run in the desktop host. The workspace rail in the project menu switches one window between saved workspaces and Git worktrees, one open root at a time.

The socket lives in a private user-owned directory. Remote connections inherit OpenSSH authentication and host-key verification. A connection grants shell access as the daemon user. Directory and file reads use a workspace directory handle to constrain paths. Terminal processes run with the daemon user's ordinary OS permissions. The daemon reads shell settings from its own machine (see [Protocol](PROTOCOL.md)).

## Pushed updates

Each window keeps two daemon connections for its workspace, plus side connections for language, search and Git requests. The request connection answers one request at a time. The event connection subscribes with `stream_subscribe` and then carries frames both ways at once: the client attaches terminals and sends keystrokes, and the daemon pushes terminal output, PTY list changes, language-server activity and client commands as they happen (see [Protocol](PROTOCOL.md#event-stream)). Over SSH this removes a round trip per terminal update, and output no longer waits behind a slow request such as a large search or a language-server call.

Inside the daemon, PTY readers, language-server readers and the client-command queue wake one shared pulse, and each stream wakes on it, collects what changed since its last pass and writes the events. The pass also runs once a second as a backstop. In the desktop host, the native module reads the event connection on its own thread into an inbox. Terminal panes long-poll that inbox for their PTY, and one shared loop in `src/workspaceEvents.ts` fans PTY, language and command events out to the panes that need them. Diagnostics refresh on language activity, with a slow poll kept as a backstop. When the native module lacks the stream methods, the app uses the earlier polling requests. A terminal pane whose stream request fails with an error other than a lost connection also falls back to polling. The shared event loop retries a failed wait after a second. A transport failure on either connection drops both and starts the usual reconnect.

## Code layout

- `crates/outpost-protocol` defines frames, requests, responses and stream events. `crates/outpostd` is the daemon. `events.rs` holds the shared pulse and `stream.rs` serves subscribed connections. `crates/outpost` is the CLI and the client library, including `Client::subscribe`, which splits a connection into an event sender and receiver.
- `ext/outpost-native` is the Native Shell module that the TSX app calls. `host.rs` holds the methods that the app calls, `connection.rs` owns the daemon connections and reconnect state, `stream.rs` owns the event connection and its inbox, and `config.rs`, `terminal.rs` and `devcontainer.rs` hold client config and state files, terminal text decoding, and dev container jobs.
- `App.tsx` composes the window. Self-contained behavior lives in `src/`: for example `clientCommandRunner.ts` runs `outpost open`, `run` and `show` commands, `agentSessions.ts` tracks agent processes, `gitHistoryState.ts` holds the commit graph and history view, `workspaceEvents.ts` shares the event loop, and `TerminalPane.tsx`, `LanguageTools.tsx`, `FileEditor.tsx` and the panel components own their panes.

## Terminal reports

The client reads OSC sequences from the PTY stream before the terminal draws them. OSC 0 and OSC 2 set the tab title. After the shell sends OSC 7, that path is the terminal directory until the next OSC 7. Before the first OSC 7, the client uses the directory tracked from `/proc`. OSC 52 copies at most 256 KiB to the clipboard. The client does not answer an OSC 52 read.

Find searches the saved scrollback and lists each match. Next and previous select another match. Native Shell 0.9 has no terminal scroll offset. The terminal view keeps its place. Hold output keeps new text until you choose Follow output. Keyboard capture sends keys to the shell. Escape leaves capture in the client. Restart replaces an exited shell in the same tab. The client stores at most 64 KiB and 4000 lines for each terminal. A daemon restart starts a new process. The saved scrollback is shown above that process.

## Layout

Drag the sidebar edge to set one width. Explorer, Source Control, Agents, and Search use that width. Drag the terminal edge to set its height. Drag an editor split edge to resize that group. The activity bar stays 42 points wide. The workspace list stays in the project menu. The client saves the sidebar width and the terminal height in state.json.

## Explorer

Show hidden files and show ignored files are separate controls. A name that starts with a dot is hidden. A gitignore match is ignored. One click opens a preview tab. Enter, an edit, a pin, or a second press keeps that tab. Cut and paste move the selection. Escape cancels a cut. Overwrite and Skip resolve a name conflict. Reveal opens the parent folder and selects the active file.

## Built-in editor

The TSX application uses the Rust-backed `Editor` widget from Native Shell (see [Native Shell Editor](https://nsh.dev/elements/editor.md)). It loads daemon-owned buffers and uses revision checks for edits and saves. Its built-in highlighter uses the file name to infer the language. The widget provides desktop text input, IME, selections, and code display as the editor grows. It runs multi-cursor edits, comments, and line operations. A column selection uses Alt+Shift drag. On Linux, use Control+Alt drag. The editor folds by indentation and can show whitespace, indent guides, and column rulers. It highlights other copies of the selected word. It keeps folds and those choices for each file. Language-server fold ranges are not requested.

The client applies input locally and sends bounded UTF-8 snapshots. The daemon shares revisions across clients, checkpoints dirty buffers, and checks for conflicting disk changes before it saves. The daemon stores UTF-8, UTF-16, and Latin-1 text and writes the original line ending on save. A file larger than 1 MiB opens as a page of at most 64 KiB. You can edit that page and save it. The daemon writes the new bytes into the old byte range. It writes a temporary file and renames that file into place. It checks the file size and modification time before the write. It keeps a recovery journal in the daemon state directory. The next open can recover or discard that edit. Keep viewport highlights in the client, and evaluate tree-sitter for grammars that the Native Shell highlighter lacks.

A custom editor in the Rust extension would give direct control over the display and the buffer API. However, it would require separate work for input, accessibility, and Windows integration. A WebView editor would add a browser runtime and a second UI stack. The Native Shell widget lets outpost start with a native editor and focus on the client–daemon buffer API.

You can record up to 32 editor commands and play them again. Toggle a bookmark on the caret line. Next and previous jump between bookmarks. The command palette lists a small Emacs set and a small Vim set. Native Shell Editor keeps its own keys. The app cannot replace those chords in Native Shell 0.9.

## Markdown preview

`.md`, `.markdown`, and `.mdx` tabs offer **Source**, **Preview**, and **Split** views. They use the Native Shell `TextView` (`Text` and `View` elements without a WebView). The preview renders CommonMark and GitHub Flavored Markdown and updates live as you edit. It supports tables, task checkboxes wired to buffer edits, alerts, footnotes, syntax-highlighted code blocks, and KaTeX math.

Workspace-relative links open target files in the editor with `#L<line>` or `:line:col`, while `http(s):` and `mailto:` links call `openUrl`. Native Shell renders without a browser or JS diagram runtime. Because of this limit, fenced ```` ```mermaid ```` blocks appear as a labeled source-code card with a copy action instead of graphical diagrams.

The Contents list shows headings in the active Markdown file. A click moves the caret to that line. The list follows the caret. The list skips fenced code. Native Shell 0.9 TextView is not an editor. It does not give block source ranges. Compose mode cannot change the source. The preview and the source do not scroll together.

## Workspace trust

A new workspace stays restricted until you trust it. Restricted mode does not start language servers. Blocked mode does not start terminals. The daemon remembers the choice for that root. A trusted workspace puts `.venv/bin` on `PATH` for new terminals. A trusted workspace loads mise, direnv, pipenv, and poetry into each new terminal. The tool must be on `PATH`. mise needs `mise.toml` or `.mise.toml`. direnv needs `.envrc`. pipenv needs a `Pipfile`. poetry needs `poetry.lock` or `[tool.poetry]` in `pyproject.toml`. The daemon runs `pipenv --venv` and `poetry env info --path`. It puts the virtualenv `bin` directory on `PATH` and sets `VIRTUAL_ENV`. The daemon waits 5 seconds. It ignores a failed run. It runs these tools only for a trusted workspace.

## Language servers

The daemon manages Tombi for TOML, Ruff and ty for Python, clangd for C and C++, rust-analyzer for Rust, and a JSON language server for JSON and JSONC. It installs pinned releases in its own cache when a matching file opens in a trusted workspace. Each workspace root shares one process per server across connections. The daemon backs off after a crash and shows restart attempts and failures in the Language Servers panel. It shuts down the processes when the last connection to the root closes or the daemon stops. Daemon `lsp.servers` settings can disable a server, use a custom path, prefer the daemon's PATH, or configure arguments and feature routing. An empty list disables language servers. Run `outpost reload` or save in Settings to apply configuration changes. See [Building](building.md#language-servers) for configuration examples.

```json
{
  "lsp": {
    "servers": [
      {
        "name": "ty",
        "command": "/home/dev/.local/bin/ty",
        "args": ["server"],
        "languages": ["python"],
        "features": ["diagnostics", "hover", "completion", "signature_help", "definition", "references", "implementation", "document_symbols", "workspace_symbols", "rename", "code_actions"]
      }
    ]
  }
}
```

The Problems panel shows workspace push diagnostics and diagnostics for open files from pull servers. It supports scope (`All files` or `Current file`), severity, and text filters. The panel also displays related diagnostic locations and jumps to findings across files.

Use **Format**, the **Format document** command, or `Alt+Shift+F` to format a document. Enable **Format on save** in **Settings** (`editor.formatOnSave` in local or workspace settings), and use **F12** or **Ctrl+click** for definitions. Completions expand snippets and apply additional edits such as imports. Type `(` or `,`, or press `Mod+Shift+Space`, to view signature help. Press `Shift+F12` for references, `Mod+F12` for implementations, `Mod+Shift+O` for document symbols, and `Mod+T` for workspace symbols. Press `Alt+[` and `Alt+]` to move backward and forward in navigation history. Press `F2` or choose **Rename Symbol** to rename identifiers across open buffers and disk files. Press `Mod+.` or choose **Code Actions** to view fixes and server commands. Multi-file edits open a diff preview and roll back all changes if any step fails. Click **LSP** in the status bar or run **Language servers** to view server states and retained logs. You can start, stop, or restart individual servers. Stopped servers remain inactive across diagnostic refreshes until you start or restart them. The daemon supports both push and pull diagnostics, and push notifications without a document version apply to the server's current document.

## Appearance

Content zoom changes the editor font and the terminal font. UI zoom is saved in the client settings. It scales the status host text. Native Shell 0.9 does not scale the rest of the chrome. Terminal ANSI colors are not remapped. The client settings reload without a daemon restart.

## Settings and keybindings

Configuration splits across three JSON files by authority:

- **Local client** (`$OUTPOST_CLIENT_CONFIG`, `$XDG_CONFIG_HOME/outpost/client.json`, `%APPDATA%\outpost\client.json`, or `~/.config/outpost/client.json`): This file stores editor and terminal font size, word wrap, and explorer hidden glob patterns. It also stores context-aware `keybindings` (`global`, `editor`, `terminal`).
- **Daemon** (`$OUTPOST_CONFIG`, `$XDG_CONFIG_HOME/outpost/config.json`, or `~/.config/outpost/config.json` on the daemon host): This file sets default `terminal.shell`, `terminal.args`, and `lsp.servers`.
- **Workspace** (`<root>/.outpost/settings.json` on the daemon host): This file sets per-workspace overrides for editor font size, terminal font size, word wrap, and explorer hidden patterns. The daemon rejects executable settings (`terminal.shell`, `terminal.args`, and `lsp`) in this file.

Keybindings resolve in the order `user[context] > user[global] > default[context] > default[global]`. Set `"action": null` to unbind a shortcut. Context-specific bindings depend on whether the editor, the terminal, or another surface holds focus.

## Reconnection, restore, and daemon lifecycle

- **State persistence:** Client state lives in `$OUTPOST_STATE_FILE`, `$XDG_STATE_HOME/outpost/state.json`, `%LOCALAPPDATA%\outpost\state.json`, or `~/.local/state/outpost/state.json`. It stores `lastTarget` for `outpost --restore` and bare start fallback. It also stores per-workspace `tabs`, `activeFile`, `folder`, active sidebar tab, `pinnedTabs`, `editorLayout` (dock split groups), and `terminals` (split panes and active shells). Client state also stores up to 16 diff tabs and the active diff tab.
- **Auto-reconnect:** Transport failures (`EOF`, broken pipe, or socket errors) clear the native client handle. The client shows a live status indicator with exponential backoff (`500 ms` up to `15 s`). It pauses editor and terminal requests and the event stream until the connection recovers. On reconnect, dirty buffers push unsaved edits back if the disk file has not changed. If the disk file has changed, the client keeps local drafts marked stale.
- **Lifecycle commands:** `DaemonStatus` reports the PID, version, protocol version, uptime, active session count, and config path. `DaemonStop` unlinks the local socket. Restarts wait for the exclusive `outpostd.lock` to release before they start a replacement daemon. Both the CLI (`outpost status|stop|restart|reload`) and the desktop command palette expose these controls.
- **Memory:** The daemon samples resident memory every 2 seconds. When it stops, it writes peak and average MiB to `memory.log` in the runtime directory. A forced kill does not write that file.

## Agents

The Agent Manager runs a structured session on the daemon. Cursor, Gemini, and GitHub Copilot use ACP. Codex uses `exec --json`. Claude Code uses `stream-json`, or ACP when the command is `claude-code-acp`. The view shows the prompt, the reply, tool calls, approvals, and diffs.

Every program the daemon starts in a workspace, a terminal's shell or an agent session, gets `OUTPOST=1`, `OUTPOST_BLOCK` (its block id, such as `terminal:<id>` or `agent:<id>`), `OUTPOST_ROOT` and the `outpost` command on `PATH`. Settings ▸ Agents ▸ **Teach agents to use outpost** installs a stub skill and a session hook for Claude Code, Codex, OpenCode and Pi on the daemon's host, in the same places Rex uses, so an agent started there reads `docs/agents/SKILL.md` through `outpost __skill` and learns which block it runs in. Turning it off removes only outpost's files and hooks. See [Protocol](PROTOCOL.md) for what it changes.

Agents can work beside each other. `outpost block new terminal --beside` (or `agent '<json>' --beside`) starts a block and asks the window to show it in a group to the right of the caller's own block; `--show` only shows it. `outpost block send <id> <text> --submit` types into a terminal or prompts a session, and `outpost block wait <id>` waits until a busy block settles. The daemon reads OSC 7501 from terminal output itself, so a terminal's reported state shows in `block list` and `block wait` sees it even when no window is open.

The explorer shows what agents did. A file an agent session read gets an eye and one it edited a pen, fading over 15 minutes; a folder where a running session touched files gets a working badge, or a blocked one while that session waits for approval. The daemon keeps these touches in memory from each session's tool calls. Mention in Agent Session in a file's menu adds `@path` for the selected files to a session's prompt and shows the session. The window also reports its explorer selection, so an agent can ask what the user has selected.

Settings ▸ Extensions can install an extension from a Git URL. The daemon clones it into its own user extensions folder, so it runs on the daemon's host in every workspace where it is on, and the window asks before it installs. An extension can declare settings (text, switch or secret); the form under its row saves them on the daemon's host in a file only the daemon's user can read, and its programs get them as environment variables. Secrets are kept there rather than in the client's keychain because the daemon, which runs the extension, is often a headless remote host.

An extension can bind keys to its commands, and react to what happens in a workspace: an agent session's status, a terminal's reported state or exit, and saved files. The daemon runs those handlers, so they fire with no window open, and a window never gives an extension a key that outpost or the user already uses. An extension can say what it needs, such as a program on the host, a newer protocol or a window feature; Settings greys out one that can't run and says what is missing, instead of letting it fail when used.

The daemon uses tool locations and arguments to fill in generic ACP titles. For files in the workspace, it shows paths from the workspace root. It includes line numbers when the agent supplies them.

The daemon starts Copilot with `--acp`. Copilot loads repository instructions in this mode. The daemon starts Copilot only in a trusted workspace. It passes a selected model ID with `--model` and reads the model list from the ACP session.

The daemon keeps the session running when the view closes or the client disconnects. The app shows the saved transcript when the view opens again.

Each session belongs to the workspace it started in. `agent_list` returns the open workspace's sessions. `agent_list_all` returns every session on the daemon, grouped by workspace root, for the **All workspaces** list. Attaching, prompting, and closing still need the session's own workspace, so the app switches the window to that workspace before it opens the session. The list reloads on `agents_changed`, which the daemon sends for status changes in any workspace.

After a restart, the daemon marks the session as stopped. The next prompt starts an agent process. The daemon stores the agent's session ID with the transcript. ACP uses `session/resume` or `session/load` when the agent supports it. Codex and Claude Code use their resume options. A fresh session gets a short part of the saved conversation for context. The app shows the follow-up as one user message.

The daemon checks which commands it can run in SSH and container workspaces. The new session form shows only agents it finds on that host.

The `agents` array in the daemon config lists each agent. Each entry has `name` and `command`. Optional fields are `args`, `backend` (`acp`, `codex`, `claude`, or `cursor`), and `models`. See the README for the steps and a sample.

Ask starts a structured session. The prompt includes the question, the active file, the caret, and the selection. The overlay shows the answer from the transcript. **Insert answer** puts the answer at the caret or replaces the selection. **Open in Agent Manager** opens the session. The overlay also has a terminal option.
