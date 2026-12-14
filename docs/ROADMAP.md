# Roadmap

- **M0: Bootstrap.** M0 provides a native Linux explorer and file viewer, one daemon per user, and a shared protocol for local and SSH connections.
- **M1: Local and remote everyday use.** M1 adds remote install, a writable editor, recoverable workspaces, a terminal UI, and standard navigation, Git, and language tools.
- **M2: Parity.** M2 covers advanced edit, workspace, terminal, Git, and release workflows from fresh-gui.
- **M3: Beyond.** M3 adds the parity backlog workflows and builds outpost extension and workspace integrations.

The fresh-gui column uses the reference checkout at `02b5824` and the issue archive through [#171](https://github.com/amirhosseindavoody/fresh-gui/issues/171). Issue numbers beside shipped or partial features identify their history. "Done" applies to the outpost behavior described in that row.

## Remote/daemon

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Versioned client–daemon protocol | shipped | M0 | done | The protocol uses length-prefixed JSON, a strict version handshake, and frame tests. |
| Private local socket and singleton attach-or-start | shipped (#18) | M0 | done | outpost uses a per-user directory and a lifetime lock. fresh-gui uses a loopback socket with a token. |
| Concurrent clients with one open root per connection | shipped | M0 | done | File operations run relative to the open workspace. |
| Stdio over SSH to a Linux daemon | n/a | M0 | done | outpost uses a preinstalled daemon, while fresh-gui uses SSH forwarding. |
| SSH binary install, version upgrade, and saved remotes | shipped (#90, #95, #97) | M1 | done | The client detects Linux x86-64 or ARM64, uses a local build or cache artifact, checks the version, and asks before it replaces an active daemon. Saved names come from client JSON. Tests cover loopback OpenSSH install and upgrade on x86-64. |
| Workspace rail, name and root changes, and active-root switching | shipped (#98, #102) | M1 | done | The workspace rail lists named local and SSH workspaces. You can add, rename, and remove non-active entries and switch active roots. outpost scopes state, drafts, Git data, LSP, and PTYs by daemon authority and root. |
| Reconnect and restore workspaces, tabs, splits, Explorer state | partial (#55) | M1 | done | The client reconnects automatically with exponential backoff and reconciles buffers. It restores the last workspace target, open tabs, active file, pinned tabs, editor dock splits, explorer folder, and terminal splits from `state.json`. It also restores daemon PTY sessions with scrollback replay. |
| Server status, stop, restart, and config reload | partial (#88, #131, #139) | M1 | done | The CLI (`outpost status\|stop\|restart\|reload`) and the command palette control `outpostd` status, stop, and restart with lock synchronization. You can reload the config and keep `outpostd` active. |
| Workspace trust and environment activation | open issue #157 | M2 | done | Done: a new workspace stays restricted until you trust it. Restricted mode does not start language servers. Blocked mode does not start terminals. The daemon remembers the choice for each root. A trusted workspace puts .venv/bin on PATH for new terminals. A trusted workspace loads mise, direnv, pipenv, and poetry into each new terminal. The tool must be on PATH. mise needs mise.toml or .mise.toml. direnv needs .envrc. pipenv needs a Pipfile. poetry needs poetry.lock or [tool.poetry] in pyproject.toml. The daemon runs pipenv --venv and poetry env info --path. It puts the virtualenv bin directory on PATH and sets VIRTUAL_ENV. The daemon waits 5 seconds. It ignores a failed run. It runs these tools only for a trusted workspace. Missing: none. |
| Session memory measurements | shipped (#47) | M2 | done | The daemon samples resident memory every 2 seconds. When it stops, it writes peak and average MiB to memory.log in the runtime directory. A forced kill does not write that file. |
| Devcontainers and remote workspace lifecycle | open issue #167 | M3 | planned | outpost sets a per-workspace authority for files, tools, terminals, and forwarded ports. |

## Terminal

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Workspace PTY spawn, byte I/O, resize, and close | shipped (#90, #109) | M0 | done | outpost uses bounded poll requests and daemon integration tests that check the child shell cwd and dimensions. |
| Configurable default shell and arguments | shipped (#109) | M0 | done | The daemon user config accepts names and absolute paths for fish, zsh, bash, pwsh, and other executables. |
| Native terminal pane and interactive shell keys | shipped (#90, #109, #114) | M1 | done | The pane uses a Native Shell VT display with a cursor, keyboard input, and per-tab PTY exchange. Tests run in GTK and headless modes. |
| TUI rendering, mouse reporting, resize, and scrolling | partial (#105, #126, #134, #137, #139) | M1 | in progress | Alternate screen, ANSI styles, 4000-line scrollback, PTY resize, DECSET `2026` synchronized updates, SGR/UTF-8/X10 mouse reports (`1000/1002/1003`), alt-screen wheel capture (`1007`), and `Select text` bypass work. Two `nsh 0.9` limits remain. First, `VtEmulator` is internal to Native Shell, so scrollbar-thumb drags during alt-screen can still reach retained scrollback. Second, `PressEvent` fires only on primary-button presses, while middle and right clicks use `MouseUp` and `ContextMenu` without held press events. |
| Clipboard, copy on selection, word or path selection | shipped (#128, #131) | M1 | done | Native selection copies text on release. Ctrl+Shift+V pastes text, including in bracketed mode. Ctrl+C interrupts when the terminal has focus. Tests pass on GTK. |
| Ctrl+click file paths, including line and column | shipped (#117, #128, #131) | M1 | in progress | Ctrl+click resolves quoted paths, `:line:col`, `path(line,col)`, `#LlineCcol`, `file://` URIs, and trailing punctuation on the current screen. Native Shell 0.9 `TerminalRef` does not expose scroll offsets or scrollback hit tests. When you scroll back, outpost prompts you to select the path and use `Open selected path`. |
| Terminal tabs, split placement, and active working directory | shipped (#46, #90, #102, #122) | M1 | done | Daemon-backed PTY tabs replay 4000-line scrollback across reconnect and reopen. The UI supports `Split right` and `Split down` layouts, `Move split`, MRU tab selection on close, and persisted split layouts in `state.json`. It also tracks the active-pane cwd. |
| OSC title, clipboard, and working directory integration | shipped (#109, #137) | M2 | done | The client reads OSC 0 and OSC 2 as the tab title. OSC 52 copies at most 256 KiB and does not answer a clipboard read. After the first OSC 7, that path stays the focused terminal directory until the next OSC 7. Before that, outpost uses the tracked directory. |
| Scrollback search, keyboard capture, restart, and persistence | open issue #164 | M2 | done | Find lists scrollback matches and moves to the next or previous match. Native Shell 0.9 has no terminal scroll offset. The terminal view keeps its place. Keyboard capture sends keys to the shell. Escape leaves capture in the client. Restart replaces an exited shell in the same tab. The client keeps bounded scrollback, the title, the directory, and the follow or hold policy. A daemon restart starts a new process and shows the saved scrollback above it. |

## Editor

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Native read-only file viewer | shipped | M0 | done | The viewer uses Native Shell Editor for UTF-8 files up to 1 MiB and infers the language from the filename. |
| Writable buffers, new file, save, and revisioned edits | shipped (#141) | M1 | done | The editor supports shared daemon revisioned UTF-8 snapshots up to 1 MiB, native undo and redo, new paths, Save As to a new path, and Save All. |
| Dirty and untitled draft recovery | shipped (#142) | M1 | done | The daemon checkpoints named drafts and pathless untitled buffers (`Untitled-1`, `Mod+N`) across restarts, and the client recovers them in `Drafts`. On close, the client prompts to Save (which promotes an untitled buffer to a workspace path), Keep draft, Discard draft, or Cancel. |
| Reload external changes and handle conflicting drafts | shipped (#143) | M1 | done | Clean active buffers reload automatically. Dirty and stale buffers keep local edits and open side-by-side or unified diffs via `DiffView` (`Compare`). You can resolve conflicts with `Reload disk`, `Use daemon version`, or `Keep my edits`. |
| Word wrap toggle and default | shipped (#132) | M1 | done | You can toggle word wrap for the active view. The last choice becomes the default for new views and application starts. |
| Tab reorder, pin, bulk close, and dock splits | shipped (#46, #107, #122) | M1 | done | Native `DockArea` editor groups support drag-and-drop and button reorder (`◀`/`▶`), plus tab pin and unpin. Pinned tabs stay first and stay protected during `Close Others`, `Close to the Right`, and `Close Saved`. `Tabs` context and command-palette bulk closes queue dirty draft confirmations. The editor also persists `Split R`, `Split D`, and pin layouts. |
| Language highlighting and log tokens | shipped (#107, #133) | M1 | done | Native Editor highlights common languages by filename, and log files highlight timestamps, levels, and paths. |
| Markdown preview and Mermaid | partial (#52, #107, #122) | M1 | in progress | Native `TextView` preview supports Source, Preview, and Split modes (`Mod+Shift+M`), live edits, tables, alerts, task toggles, KaTeX math, and workspace or external links. Graphical Mermaid diagrams cannot render in `nsh 0.9` because `TextView` lacks a WebView, JS, or SVG diagram engine. Therefore, ```` ```mermaid ```` blocks render as a labeled source card with copy. |
| Markdown outline and synchronized compose mode | open issue #166 | M2 | in progress | Done: the Contents list shows the headings in the active Markdown file. A click moves the caret to that line. The list follows the caret and skips fenced code. Missing: compose mode and synchronized scroll between preview and source. Blocked by nsh 0.9: TextView is not an editor and gives no block source ranges. |
| Large-file paging and incremental saves | partial (#144) | M2 | done | Done: a file larger than 1 MiB opens as a page of at most 64 KiB. Next and previous move by byte offset. The daemon refuses files larger than 64 MiB. You can edit the page and save it. The daemon writes the new bytes into the old byte range. It writes a temporary file and renames that file into place. It saves only when the file size and modification time still match the open page. Before the write, it appends the edit to a journal file in the daemon state directory. It deletes that journal after a successful save. The next open offers Recover and Discard when a journal exists. Missing: none. nsh 0.9 does not block this work. |
| Multi-cursor, column selections, and smart editing | partial (#153) | M2 | done | The command palette runs caret, occurrence, comment, bracket, and line commands. Auto-close, auto-indent, and matching brackets stay on. A column selection starts with Alt+Shift drag. On Linux, use Control+Alt drag. Native Shell 0.9 has no command that starts a column selection. It also has no unique-lines command. |
| Encoding, BOM, EOL, auto-save, and save policy | partial (#156) | M2 | done | The daemon detects UTF-8, UTF-8 BOM, UTF-16 LE, UTF-16 BE, and Latin-1. It restores that encoding and the line ending on save. A lossy open shows a warning. A read-only file cannot be saved. Reload and save commands change the encoding or the line ending. Auto-save, trailing-space trim, and a final newline are editor settings. The open editor still stores LF text. Paged files stay out of scope. |
| Folding, rulers, whitespace, and view decorations | open issue #154 | M2 | done | Fold, unfold, and fold all use Native Shell indentation folds. Whitespace, indent guides, the current line, a column ruler, and a read-only view can change per file. Those choices and the folds are saved with the workspace. Other copies of the selected word are highlighted. Language-server fold ranges are not requested. Paged files stay out of scope. |
| Macros, bookmarks, and alternate keymaps | open issue #155 | M2 | in progress | Done: record up to 32 editor commands and play them again. Toggle a bookmark on the caret line, and jump to the next or previous bookmark. The command palette lists a small Emacs set and a small Vim set. Missing: full Emacs and Vim keymaps. Blocked by nsh 0.9: the app cannot replace the key chords of the Native Shell Editor. |

## Explorer

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Daemon-backed file and folder browse | shipped | M0 | done | Explorer supports folder navigation, parent navigation, and refresh. It also lets you open files in the viewer. |
| Follow the last-selected terminal's cwd | shipped (#105, #131, #137) | M1 | done | Explorer tracks the Linux shell cwd through `/proc` and follows it inside the workspace. Editor focus preserves the last selected terminal. Tests use two PTYs across tab changes. |
| First-level live filtering, hide .git, and file type icons | shipped (#62, #83, #105, #107) | M1 | done | Explorer filters the visible folder case-insensitively and keeps the filter across same-folder refreshes. It supports configurable hidden glob patterns (`explorer.hiddenPatterns`, which defaults to `[".git"]`) and monospace file type glyphs. |
| Rename, multi-select, copy paths, and batch delete | shipped (#56, #57, #107, #110) | M1 | done | Selection controls, Shift+arrow range selection, path copy, rename without overwrite, and confirmed batch delete all operate on daemon paths. |
| Ignore rules, preview tabs, cut/paste, and keyboard reveal | open issue #165 | M2 | done | List entries mark gitignore matches. Show hidden files and show ignored files are separate. One click opens a preview tab. Enter, an edit, a pin, or a second press keeps the tab. Native Shell 0.9 has no double-click event. The second press must arrive within 1 second. Cut and paste move entries. Escape cancels a cut. Overwrite and Skip resolve a name conflict. A move keeps open drafts. Reveal selects the active file in its parent folder. The explorer shows one folder at a time. |
| Resizable Explorer, Source Control, workspace rail, and dock | partial (#122, #128) | M2 | done | Explorer, Source Control, Agents, and Search share one sidebar width. Drag the sidebar edge or the terminal edge. Editor splits keep their own drag handles. The activity bar stays 42 points wide. The workspace list stays in the project menu. The client saves both sizes in state.json. |

## LSP

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Configurable servers with user-specified commands and args | shipped (#113) | M1 | done | outpost configures Tombi for TOML and Ruff plus ty for Python. The daemon config sets paths, args, languages, and routing. Tests run against fake and actual servers. |
| Problems, diagnostic filters, and formatting | shipped (#113, #152) | M1 | done | The Problems panel lists workspace push diagnostics and open-file pull diagnostics. It supports `All files` or `Current file` scope, `Errors only` or `All severities`, text filters, clickable related locations, and cross-file jumps. The editor includes the `Format document` command (`Alt+Shift+F`) and configurable `editor.formatOnSave`. |
| Completion, hover, and signature help | partial (#145) | M2 | done | The editor shows revision-checked hover and completions with snippets and additional edits. Typing arguments or pressing `Mod+Shift+Space` shows signature help. |
| Definitions, references, implementations, and symbols | shipped (#146) | M2 | done | The editor opens definitions, references, and implementations across workspace files. It searches document and workspace symbols and keeps per-workspace navigation history. |
| Rename, code actions, and workspace edits | partial (#147) | M2 | done | Press F2 or Mod+. to prepare renames and code actions across open buffers and disk files. The daemon previews diffs, checks revisions and disk snapshots before apply, and rolls back on failure. |
| Server status, logs, and lifecycle controls | shipped (#152) | M2 | done | Open the Language Servers panel to inspect server state, PID, progress, and retained logs. You can start, stop, or restart individual servers without restarting `outpostd`. |

## Agents/AI integration

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Agent sessions per workspace | open issue #163 | M1 | done | The Agents panel explicitly starts configured CLIs on the daemon. The daemon scopes sessions and bounded output history to the workspace across client reconnects. |
| Ask overlay and editor context | partial (#49, #107) | M2 | in progress | Done: Ask opens an overlay. It sends the question, the active file, the caret line, and the selection to a configured agent that the daemon starts. Insert answer places the agent answer at the caret. It replaces the selected text. Missing: inline agent completion. Blocked by nsh 0.9: inline completion only. |
| Resume agent conversations and show background status | open issue #163 | M2 | done | The panel shows Running or Exited for each agent process. Exited includes the exit code. Scrollback stays until you close the session. A generic terminal does not show a Waiting state. The app cannot resume a saved agent chat. A daemon restart starts a new process. The app shows a notice that earlier conversations were not restored. |
| Extensions, commands, virtual buffers and native surfaces | open issue #158 | M3 | planned | This item adds the outpost extension API with workspace permissions. |
| CLI automation, blocking editor mode, scripting, tours, dashboard | open issue #168 | M3 | in progress | Done: workspace commands, code tours, and a start dashboard (workspace summary, recent files, commands, tours, and shortcuts) when no editor tab is open. Missing: blocking editor mode and the rest of daemon-side automation. |

## Git

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Source Control tree and per-file revert | shipped (#88, #92, #120, #139) | M1 | done | Source Control groups staged and unstaged changes by folder with counts. It supports refresh, diff vs HEAD, confirmed restores, and untracked-file deletion. |
| Stage, unstage, commit, pull, push | shipped (#88, #107) | M1 | done | Stage, unstage, commit, pull (`git pull --no-edit`), and push run non-interactively on the daemon in the repository root. Source Control toolbar buttons and Command Palette actions sync open buffers and Explorer. |
| Editable split diffs and persistent diff tabs | partial (#88, #135, #139) | M2 | done | A split worktree diff can be edited and saved through the file buffer. Unified layout stays read-only. The two sides keep the same scroll position. The client stores up to 16 diff tabs and restores the active tab. |
| Git history, live diffs, review and hunk navigation | open issue #160 | M2 | done | History lists commits for the repository or one file, up to 200 at a time. You can open a commit and its files. Diff modes compare HEAD, the index, and the worktree. Next and previous jump between hunks. Stage, unstage, and revert apply one hunk after you save. Commit review does not stage hunks. The editor marks changed lines against HEAD. The diff view highlights changed words. Text sides stop at 1 MiB. |
| Merge-conflict navigation and resolution | open issue #161 | M2 | done | The conflict bar appears only when Git status marks the file conflicted. Marker text in a normal file stays ordinary text. Current, Incoming, Both, and Base replace one conflict. Base uses the diff3 section, or stage 1 when that section is absent. Next and previous move between conflicts. Save and stage remain separate steps. |
| Worktree lifecycle and workspace status | open issue #162 | M3 | in progress | Done: The project switcher lists worktrees with the branch, the dirty count, and the ahead and behind counts. You can create a worktree from a new branch or an existing branch, and you can visit it. Remove refuses the main worktree, a locked worktree, and a dirty worktree. Remove keeps the branch. Workspace Next and Workspace Previous use Ctrl+Alt+PageDown and Ctrl+Alt+PageUp. These actions work for a local daemon and an SSH daemon. The client saves the worktree on the workspace rail and drops that entry when you remove the worktree. Terminal sessions stay on the daemon when you switch. Missing: a background workspace, PR metadata, and task metadata. Editor tabs close when you switch and open again from saved state. |

## Search

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Quick open and path completion | shipped (#117, #126, #128, #131, #150) | M1 | done | Quick Open provides ranked case-insensitive path matches, open buffers, keyboard selection, and `path:line:column` jumps. |
| Command palette and command registry | shipped (#117, #150) | M1 | done | The Command Palette provides shared actions for navigation, save, wrap, terminal creation, and explorer refresh. |
| In-buffer find, replace, and query replace | partial (#148) | M2 | done | The find bar supports case, whole-word, regex, capture groups, and selection scope. Query replace reviews matches one by one inside 1 MiB buffers, capped at 10,000 matches. |
| Workspace search and replace | partial (#149) | M2 | done | The daemon runs case, word, regex, glob-filtered, and cancelable search across files and open buffers. Replace previews diffs, checks buffer revisions and disk bytes, and commits selected files. |

## Settings

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| User shell config on daemon machine | shipped (#109) | M0 | done | The daemon reads a JSON config under XDG config home or from an explicit path override. |
| Local, daemon, and per-workspace settings | partial (#61, #151) | M1 | done | outpost uses client (`client.json`), daemon (`config.json`), and workspace (`.outpost/settings.json`) JSON files. The UI provides a typed Settings view, a raw JSON editor, live daemon reload without restart, and shell or LSP guards in workspace settings. |
| Context-aware keybindings and defaults | shipped (#61, #151) | M1 | done | Keybindings resolve global, editor, and terminal focus contexts with built-in defaults, `null` to unbind, and live edits in Settings. |
| Appearance, contrast, and separate UI/content zoom | partial (#102, #105, #128, #139) | M2 | in progress | Done: content zoom changes the editor font and the terminal font. UI zoom is saved in the client settings and scales the status text. Missing: UI zoom for the rest of the window. Blocked by nsh 0.9: chrome scaling only. Blocked by nsh 0.9: the Terminal widget has no color palette property. Its 16 ANSI colors are a private fixed list (the VS Code terminal palette). OSC sets only the window title. The client cannot remap ANSI colors 0-15. |
| Custom themes, grammars, and language packages | open issue #159 | M3 | planned | This item registers native highlighters and scoped editor themes. |
| Localization | open issue #169 | M3 | planned | This item translates menus, commands, dialogs, settings, and extensions. |

## Packaging/platforms

| Feature | fresh-gui status | outpost milestone | Status | Notes |
| --- | --- | --- | --- | --- |
| Linux native app and headless Linux build | shipped (#48, #95) | M0 | done | outpost supports source builds and headless checks. |
| Portable Windows client and Windows-to-Linux SSH | shipped (#81, #83, #85, #88, #95, #98, #110, #114) | M1 | done | The portable Windows client passed a test in a Windows 11 VM against a Linux daemon over SSH. The test covered connect, edit and save, terminal, Source Control, and reconnect. Commit eea3f72 enables the nsh-base `term` feature in `windows/Cargo.toml`. Without this feature, the client bundle does not load. |
| Release artifacts, installers, updates, and uninstall | partial (#48, #95), open issue #170 | M2 | in progress | Done: `scripts/package.sh` builds `outpost` and `outpostd` and writes SHA256 sums. The tar.gz file includes `install.sh`. The script builds a `.deb` package when `dpkg-deb` is on PATH. The script also builds static musl binaries for `x86_64-unknown-linux-musl` when that Rust target is installed. `scripts/package-windows.sh` puts `outpost.exe` in a zip when that file exists. `scripts/install.sh` checks the sums and copies the binaries. `scripts/uninstall.sh` removes only those two files and keeps your settings. `outpost update` downloads the latest GitHub release for this computer, checks the SHA256 sum, and replaces the binaries. With an SSH host, `outpost update` installs that `outpostd` through the existing remote install path. Tests use a local fake release. Missing: macOS builds and a release workflow. Build the portable Windows client on Windows (see [Building](building.md)) or with `cargo xwin` on Linux. nsh 0.9 does not block this work. |
| Additional architectures and platforms | open issue #170 | M3 | planned | Audit the native backends before you claim support. |
