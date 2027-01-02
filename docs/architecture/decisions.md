# Design decisions

Why outpost is built the way it is. Each entry gives the choice, the reason, and what it costs.

## The daemon owns the workspace

**Choice:** files, buffers, terminals, agents, language servers and package blocks live in `outpostd` on the code's host; the window is a view.

**Why:** remote work is the normal case. A dropped connection, a closed laptop or a second window must not lose a terminal, an agent's work or an unsaved edit.

**Cost:** every feature needs a protocol request, and the window must rebuild itself after a reconnect. See [connection and restore](../behavior/connection-and-restore.md).

## Native widgets, no browser engine

**Choice:** the window is TSX rendered by Native Shell with native widgets: its `Editor` for code, `TextView` for Markdown, its terminal view for PTYs.

**Why:** one UI stack, native input, IME and accessibility on Linux and Windows, and no browser runtime to ship. The Native Shell editor already does multi-cursor editing, folding and highlighting, so outpost could focus on the client-daemon buffer protocol.

**Cost:** some things a browser gives for free need work: Mermaid diagrams are drawn in Rust and shown as images; the editor's own keys can't all be rebound in Native Shell 0.9; the terminal view has no scroll offset to query. A custom editor in Rust would give full control but would need its own input, accessibility and Windows work; a WebView editor would add a second UI stack.

## Two connections per window

**Choice:** a request connection for one-at-a-time requests and a subscribed event connection that is full duplex (plus side connections for slow requests).

**Why:** over SSH, polling for terminal output costs a round trip per update, and a slow search would delay keystrokes queued behind it.

**Cost:** two code paths (the app still falls back to polling for an older native module). See [the protocol](protocol.md#the-event-stream).

## One SSH connection per machine

**Choice:** one `ssh` per machine carries all connections of the window to the daemon there, as channels with their own flow control. Requests don't name a workspace; each connection still has one.

**Why:** a login costs several round trips and sometimes a code from a phone, and every switch of the workspace needed three. Channels keep what separate connections gave: a slow request holds up no other. OpenSSH can share a connection too (`ControlMaster`), but not on Windows, and not for WSL or Docker.

**Cost:** outpost has its own flow control, and when the one connection breaks, every workspace of that machine reconnects.

## Visited workspaces stay loaded

**Choice:** the window keeps a whole set of panes for each of the last eight workspaces and hides all but one. A switch changes which one is shown.

**Why:** restoring a workspace takes a dozen requests, and however fast they are, the eye sees tabs and trees come back one by one. What is only hidden can't come back wrong: scroll places, the caret, undo and the terminal's screen need no saving.

**Cost:** each loaded workspace takes memory in the window, and hidden panes still take in their events. Code in the window must know which workspace it is in, so nothing of a workspace may live at the top level of a module. See [the desktop app](desktop-app.md#several-workspaces).

## The host watches its own folders

**Choice:** the daemon watches the workspace where it is stored and pushes what changed; the window reads again only that. Nothing in the window asks on a timer whether files changed.

**Why:** a watch can't see another machine's writes, and polling over SSH costs a round trip each time. One thread per workspace also serves every window, package block and script at once.

**Cost:** each watched folder takes a little kernel memory, so ignored folders are left out, and a file system that reports nothing still needs a check now and then. The idea comes from [Winc](https://github.com/DEEIX-AI/Winc), which watches WSL and SSH folders from inside the host.

## One file list, searched by several threads

**Choice:** Quick Open, search and replace share one list of the workspace's files, made by one walk with one set of ignore rules. While the folders are watched the list stays in memory until an entry appears or goes. Searches read files on up to eight threads and give their results in the list's order.

**Why:** each of them used to walk the whole tree again, for every letter typed in Quick Open, and stopped after 20,000 entries or 16 MiB of text, so a large project got results that were missing files. Results in a fixed order make two runs of a search alike.

**Cost:** the paths take memory, about 100 bytes each.

## Budgets for speed

**Choice:** `cargo xtask bench` measures the daemon and `scripts/measure-window.py` the window, and both fail over a written budget, in CI too. The window is measured by its pixels: from a key press to the letter on screen. See [how fast outpost is](../performance.md).

**Why:** "fast" that nobody measures stops being true without anyone noticing.

**Cost:** a shared runner is noisy, so the budgets are loose and catch only large slips.

## A strict protocol version

**Choice:** the handshake refuses any version but its own.

**Why:** the protocol changes often, and a half-compatible daemon fails in confusing ways. Instead the app installs the matching daemon on SSH hosts before it connects.

**Cost:** the app, the CLI and a host's daemon must come from the same release, and an upgrade restarts the daemon. See [connections](connections.md#ssh).

## Everything is a block

**Choice:** every pane is an instance of a block kind with an id, opened through one registry; the daemon describes its terminals, agents, files and window as blocks with JSON Schema methods.

**Why:** a new viewer or a package's view gets tabs, splits, Open With and the palette without being wired by hand, and scripts and agents can discover and drive the workspace (`outpost api list`).

**Cost:** two registries (the window's dock blocks and the daemon's blocks) that share ids only where they overlap. See [blocks](../concepts/blocks.md).

## Settings that start programs stay on the host

**Choice:** the shell, its arguments and language servers can be set only in the daemon config on the host, never in a workspace's `.outpost/settings.json`; workspace packages show only once the workspace is trusted, and package blocks run only in a trusted workspace.

**Why:** opening a repository must not run code from it. See [trust](../concepts/trust.md).

## Package secrets live with the daemon

**Choice:** a package's secret settings are stored in a file on the daemon's host readable only by its user, not in your machine's keychain.

**Why:** the daemon runs the package's programs and is often a headless remote host with no keychain; sending secrets from the window every time would spread them further.

## Agents talk structured protocols

**Choice:** sessions use each agent's structured mode (ACP, Codex `exec --json`, Claude `stream-json`) rather than scraping a terminal.

**Why:** tool calls, diffs, approvals and transcripts become data: the change review, the side column, forks, side questions, explorer marks and approvals from any window all come from it. The agent's own CLI is still one click away with **Open in terminal**.

## The daemon follows an agent's edits itself

**Choice:** the daemon reads a file when a tool call says it will change it, and again when the call is done. Keep, undo and going back to a message work from those two texts.

**Why:** it works the same for every agent, and in a folder without Git. The price is that a file that a command of the agent writes, such as a formatter's, is not in the review.

## Copilot comes from outpost at a pinned version

**Choice:** outpost can download GitHub Copilot's CLI into its own cache folder, at a version and checksum written in the source, when the user presses **Install**. It never installs an agent by itself, and its own copy doesn't update itself.

**Why:** an agent's protocol changes between versions, so a known one is a tested one. The user's system stays as it is, and a `copilot` that is on `PATH` already is used as before.

## One kind of add-on: packages of blocks

**Choice:** outpost has no extension format. A package's `outpost.json` lists block kinds and nothing else; a palette command, a key, a sidebar section, an event handler and a file viewer are each something a kind says about itself (`palette`, `key`, `place: sidebar`, `autostart` with `subscribe`, `opens`). The old `extension.json` is not read.

**Why:** two models (blocks with methods, and extensions with nine kinds of contribution and one-shot programs) overlapped and confused. A block that is a long-lived program can keep state, push its view, react to events and call any other block, so everything an extension did is a block, and a new idea needs no new built-in code.

## Built-in features call roles, not kinds

**Choice:** a feature such as Reveal in Explorer asks for whichever kind fills a role (`explorer`, `viewer`, later `preview`, `formatter`, `language`), picked with the `roles` setting, and calls the role's methods on it. A kind says which roles it fills, and the daemon refuses a package kind that claims a role without its methods.

**Why:** without roles, replacing a built-in pane means changing the code that calls it. With them, a package can take over the explorer (or, later, the Markdown preview and formatting) and every feature that used the built-in follows.

## Language servers and formatters are blocks too

**Choice:** the language-server manager is the daemon's `lsp` block, filling the `language` role, and a package adds a server with a `language` kind (its `run` is the server). A `formatter` kind answers Format Document for the extensions it lists before any language server.

**Why:** adding a language or a formatter was a daemon config edit or a code change. As blocks, they come in packages like everything else, and agents manage the servers through the same `outpost block call` as any other block.
