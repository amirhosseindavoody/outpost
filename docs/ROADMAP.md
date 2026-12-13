# Roadmap

- **M0 — Bootstrap.** Native Linux explorer and file viewer, one daemon per user, and a shared protocol for local and SSH connections.
- **M1 — Local and remote daily driver.** Remote install, writable editor, recoverable workspaces, terminal UI, and everyday navigation, Git, and language tools.
- **M2 — Parity.** Cover fresh-gui's advanced editing, workspace, terminal, Git, and release workflows.
- **M3 — Beyond.** Add the workflows in the parity backlog and develop outpost's own extension and workspace integrations.

The fresh-gui column uses the reference checkout at `02b5824` and the supplied issue archive through [#171](https://github.com/amirhosseindavoody/fresh-gui/issues/171). Issue numbers beside shipped or partial features identify their history. “Done” applies to the outpost behavior described in that row.

## Remote/daemon

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Versioned client–daemon protocol | shipped | M0 | done | Length-prefixed JSON, strict version handshake, framing tests. |
| Private local socket and singleton attach-or-start | shipped (#18) | M0 | done | Per-user directory and lifetime lock. fresh-gui uses a loopback socket with a token. |
| Concurrent clients with one open root per connection | shipped | M0 | done | File operations are relative to the open workspace. |
| Stdio over SSH to a Linux daemon | n/a | M0 | done | Uses a preinstalled daemon. fresh-gui uses SSH forwarding. |
| SSH binary install, version upgrade, and saved remotes | shipped (#90, #95, #97) | M1 | done | Linux x86-64/ARM64 detection, local build or cache artifact, version verification, and consent before replacing an active daemon. Saved names come from client JSON. Loopback OpenSSH install and upgrade tested on x86-64. |
| Workspace rail, name and root changes, and active-root switching | shipped (#98, #102) | M1 | done | Workspace rail lists named local and SSH workspaces, supports adding, renaming, removing non-active entries, and switching active roots immediately while scoping state, drafts, Git, LSP, and PTYs per daemon authority and root. |
| Reconnect and restore workspaces, tabs, splits, Explorer state | partial (#55) | M1 | done | Auto-reconnect with exponential backoff, buffer reconciliation, and persistent restoration of last workspace target, open tabs, active file, pinned tabs, editor dock splits, explorer folder, terminal splits, and daemon PTY sessions with scrollback replay (`state.json`). |
| Server status, stop, restart, and config reload | partial (#88, #131, #139) | M1 | done | CLI (`outpost status\|stop\|restart\|reload`), command palette actions, live `outpostd` status/stop/restart with lock synchronization, and config reload without restarting `outpostd`. |
| Workspace trust and environment activation | open issue #157 | M2 | planned | Gate project-supplied tools and activate environments per root. |
| Session memory measurements | shipped (#47) | M2 | planned | Log peak and average memory usage. |
| Devcontainers and remote workspace lifecycle | open issue #167 | M3 | planned | Per-workspace authority for files, tools, terminals, and forwarded ports. |

## Terminal

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Workspace PTY spawn, byte I/O, resize, and close | shipped (#90, #109) | M0 | done | Bounded polling and daemon integration tests, including the child shell's cwd and dimensions. |
| Configurable default shell and arguments | shipped (#109) | M0 | done | Daemon user config accepts names and absolute paths for fish, zsh, bash, pwsh, and other executables. |
| Native terminal pane and interactive shell keys | shipped (#90, #109, #114) | M1 | done | Native Shell VT display with cursor, keyboard input, and per-tab PTY exchange. Tested in GTK and headless. |
| TUI rendering, mouse reporting, resize, and scrolling | partial (#105, #126, #134, #137, #139) | M1 | in progress | Alternate screen, ANSI styles, 4000-line scrollback, PTY resize, DECSET `2026` synchronized updates, SGR/UTF-8/X10 mouse reporting (`1000/1002/1003`), alt-screen wheel capture (`1007`), and `Select text` bypass work cleanly. Remaining `nsh 0.9` limits: `VtEmulator` is internal to Native Shell (scrollbar-thumb drags during alt-screen can still reach retained scrollback) and `PressEvent` only fires primary-button presses while middle/right clicks use `MouseUp`/`ContextMenu` without held press events. |
| Clipboard, copy on selection, word or path selection | shipped (#128, #131) | M1 | done | Native selection copies on release. Ctrl+Shift+V pastes, including bracketed mode. Ctrl+C interrupts with terminal focus. Verified on GTK. |
| Ctrl+click file paths, including line and column | shipped (#117, #128, #131) | M1 | in progress | Ctrl+click resolves quoted paths, `:line:col`, `path(line,col)`, `#LlineCcol`, `file://` URIs, and trailing punctuation on the current screen. Native Shell 0.9 `TerminalRef` does not expose scroll offsets or scrollback hit-testing; scrolling back prompts to select the path and use `Open selected path`. |
| Terminal tabs, split placement, and active working directory | shipped (#46, #90, #102, #122) | M1 | done | Daemon-backed PTY tabs with 4000-line scrollback replay across reconnect/reopen, side-by-side (`Split right`) and stacked (`Split down`) splits, `Move split`, MRU tab selection on close, active-pane cwd tracking, and persisted split layout (`state.json`). |
| OSC title, clipboard, and working directory integration | shipped (#109, #137) | M2 | planned | Use OSC 7 or tracked cwd for the last selected terminal. |
| Scrollback search, keyboard capture, restart, and persistence | open issue #164 | M2 | planned | Include send selection, scroll policy, and retained bounded scrollback. |

## Editor

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Native read-only file viewer | shipped | M0 | done | Uses Native Shell Editor with language inferred from the filename, for UTF-8 files up to 1 MiB. |
| Writable buffers, new file, save, and revisioned edits | shipped (#141) | M1 | done | Shared daemon revisioned UTF-8 snapshots up to 1 MiB, native undo/redo, new paths, Save As to a new path, and Save All. |
| Dirty and untitled draft recovery | shipped (#142) | M1 | done | Named drafts and pathless untitled buffers (`Untitled-1`, `Mod+N`) are checkpointed on the daemon across restarts, recovered in `Drafts`, and prompt Save (promoting untitled buffers to a workspace path), Keep draft, Discard draft, or Cancel on close. |
| Reload external changes and handle conflicting drafts | shipped (#143) | M1 | done | Clean active buffers reload automatically; dirty and stale buffers preserve local edits, open side-by-side or unified diffs via `DiffView` (`Compare`), and resolve with `Reload disk`/`Use daemon version` or `Keep my edits`. |
| Word wrap toggle and default | shipped (#132) | M1 | done | Toggle the active view. The last choice becomes the default for newly opened views and app launches. |
| Tab reorder, pin, bulk close, and dock splits | shipped (#46, #107, #122) | M1 | done | Native `DockArea` editor groups with drag-and-drop and button reorder (`◀`/`▶`), tab pin/unpin (pinned tabs stay first and protected during `Close Others`/`Close to the Right`/`Close Saved`), `Tabs` context/command-palette bulk closes (with queued dirty draft confirmations), horizontal/vertical dock splits (`Split R`/`Split D`), and persisted split/pin layout. |
| Language highlighting and log tokens | shipped (#107, #133) | M1 | done | Native Editor highlights common languages by filename. Log files highlight timestamps, levels, and paths. |
| Markdown preview and Mermaid | partial (#52, #107, #122) | M1 | in progress | Native `TextView` preview with Source/Preview/Split modes (`Mod+Shift+M`), live edits, tables, alerts, task toggles, KaTeX math, and workspace/external link routing. Graphical Mermaid rendering is infeasible in `nsh 0.9` (`TextView` lacks a WebView/JS/SVG diagram engine), so ```` ```mermaid ```` blocks render as a labeled source fallback with copy. |
| Markdown outline and synchronized compose mode | open issue #166 | M2 | planned | Editable rendered blocks, headings, and accurate source ranges. |
| Large-file paging and incremental saves | partial (#144) | M2 | planned | Bounded viewport reads, offset navigation, recovery journal, and measured limits. |
| Multi-cursor, column selections, and smart editing | partial (#153) | M2 | planned | Include expand and occurrence selections, comment/bracket actions, and line operations. |
| Encoding, BOM, EOL, auto-save, and save policy | partial (#156) | M2 | planned | Include whitespace trimming and final newline. Paged support differs in fresh-gui. |
| Folding, rulers, whitespace, and view decorations | open issue #154 | M2 | planned | Preserve state per buffer and view. |
| Macros, bookmarks, and alternate keymaps | open issue #155 | M2 | planned | Include keyboard recording and Emacs/Vim workflows. |

## Explorer

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Daemon-backed file and folder browse | shipped | M0 | done | Folder navigation, parent, refresh, and open in viewer. |
| Follow the last-selected terminal's cwd | shipped (#105, #131, #137) | M1 | done | Tracks Linux shell cwd via /proc and follows within the workspace. Editor focus preserves the last selected terminal. Tested with two PTYs and across tab changes. |
| First-level live filtering, hide .git, and file type icons | shipped (#62, #83, #105, #107) | M1 | done | Case-insensitive filtering of the visible folder (preserved across same-folder refresh), configurable hidden glob patterns (`explorer.hiddenPatterns`, defaulting to `[".git"]`), and monospace file type glyphs. |
| Rename, multi-select, copy paths, and batch delete | shipped (#56, #57, #107, #110) | M1 | done | Selection controls and Shift+arrow range selection, copying paths, rename without overwrite, and confirmed batch delete operate on daemon paths. |
| Ignore rules, preview tabs, cut/paste, and keyboard reveal | open issue #165 | M2 | planned | Separate hidden and ignored files and handle move conflicts. |
| Resizable Explorer, Source Control, workspace rail, and dock | partial (#122, #128) | M2 | planned | Shared sidebar width and visible resize handles. |

## LSP

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Configurable servers with user-specified commands and args | shipped (#113) | M1 | done | Tombi for TOML and Ruff plus ty for Python. Daemon config sets paths, args, languages, and routing. Tested with fake and actual servers. |
| Problems, diagnostic filters, and formatting | shipped (#113, #152) | M1 | done | Problems panel lists workspace push and opened-file pull diagnostics with `All files`/`Current file` scope, `Errors only`/`All severities`, and text filtering, clickable related locations, and cross-file jumps; `Format document` command (`Alt+Shift+F`) and configurable `editor.formatOnSave`. |
| Completion, hover, and signature help | partial (#145) | M2 | in progress | Revision-checked hover and single-edit completions. Signature help, snippets, and additional completion edits remain planned. |
| Definitions, references, implementations, and symbols | shipped (#146) | M2 | in progress | Ctrl+click and F12 open definitions inside the workspace. References, implementations, symbols, and navigation history remain planned. |
| Rename, code actions, and workspace edits | partial (#147) | M2 | planned | Preview and revision-check open-file and disk changes, with rollback on failure. |
| Server status, logs, and lifecycle controls | shipped (#152) | M2 | planned | Inspect, start, stop, and restart individual servers. |

## Agents/AI integration

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Agent sessions per workspace | open issue #163 | M1 | done | Agents panel explicitly launches configured CLIs on the daemon. Sessions and bounded output history are scoped to the workspace and survive client reconnects. |
| Ask overlay and editor context | partial (#49, #107) | M2 | planned | fresh-gui ships Ask Copilot through its CLI. |
| Resume agent conversations and show background status | open issue #163 | M2 | planned | Track provider session IDs and restore where supported. |
| Extensions, commands, virtual buffers and native surfaces | open issue #158 | M3 | planned | Outpost extension API with workspace permissions. |
| CLI automation, blocking editor mode, scripting, tours, dashboard | open issue #168 | M3 | planned | Command registration and daemon-side workspace automation. |

## Git

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Source Control tree and per-file revert | shipped (#88, #92, #120, #139) | M1 | done | Folder-grouped staged and unstaged changes with counts, refresh, diff vs HEAD, and confirmed restores or untracked-file deletion. |
| Stage, unstage, commit, pull, push | shipped (#88, #107) | M1 | done | Stage, unstage, commit, pull (`git pull --no-edit`), and push run non-interactively on the daemon in the repository root; Source Control toolbar buttons and Command Palette actions sync open buffers and Explorer cleanly. |
| Editable split diffs and persistent diff tabs | partial (#88, #135, #139) | M2 | planned | Keep scroll synchronized, highlight additions, and allow saving the working copy. |
| Git history, live diffs, review and hunk navigation | open issue #160 | M2 | planned | Include per-hunk actions and revision-aware reviews. |
| Merge-conflict navigation and resolution | open issue #161 | M2 | planned | Current, incoming, and base with per-conflict actions. |
| Worktree lifecycle and workspace status | open issue #162 | M3 | planned | Branch, task and optional PR metadata, plus safe cleanup. |

## Search

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Quick open and path completion | shipped (#117, #126, #128, #131, #150) | M1 | done | Ranked case-insensitive path matches, open buffers, keyboard selection, and path:line:column jumps. |
| Command palette and command registry | shipped (#117, #150) | M1 | done | Shared actions for navigation, save, wrap, terminal creation, and explorer refresh. |
| In-buffer find, replace, and query replace | partial (#148) | M2 | planned | Case, word, regex, selection scope, match-by-match review, and bounded paged search. |
| Workspace search and replace | partial (#149) | M2 | in progress | Bounded literal search on the daemon, honoring project ignore files and opening at each match. Replace, include filters, and daemon cancellation remain planned. |

## Settings

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| User shell config on daemon machine | shipped (#109) | M0 | done | JSON config under XDG config home with an explicit path override. |
| Local, daemon, and per-workspace settings | partial (#61, #151) | M1 | done | Client (`client.json`), daemon (`config.json`), and workspace (`.outpost/settings.json`) JSON files with typed Settings view, raw JSON editor, live daemon reload without restart, and shell/LSP guards in workspace settings. |
| Context-aware keybindings and defaults | shipped (#61, #151) | M1 | done | Resolve global, editor, and terminal focus contexts with built-in defaults, unbinding (`null`), and live Settings UI editing. |
| Appearance, contrast, and separate UI/content zoom | partial (#102, #105, #128, #139) | M2 | planned | Preserve terminal ANSI contrast and reload client theme independently. |
| Custom themes, grammars, and language packages | open issue #159 | M3 | planned | Register native highlighters and scoped editor themes. |
| Localization | open issue #169 | M3 | planned | Menus, commands, dialogs, settings, and extensions. |

## Packaging/platforms

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Linux native app and headless Linux build | shipped (#48, #95) | M0 | done | Source builds and headless checks. |
| Portable Windows client and Windows-to-Linux SSH | shipped (#81, #83, #85, #88, #95, #98, #110, #114) | M1 | in progress | Workspace crates and `ext/outpost-native` cross-check cleanly for `x86_64-pc-windows-msvc`; Windows desktop and Windows-to-Linux SSH runtime verification cannot run on Linux and remain pending. |
| Release artifacts, installers, updates, and uninstall | partial (#48, #95), open issue #170 | M2 | planned | Checksums, Linux ABI coverage, platform smoke tests, and coordinated upgrades. |
| Additional architectures and platforms | open issue #170 | M3 | planned | Audit the native backends before claiming support. |
