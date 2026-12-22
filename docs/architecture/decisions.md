# Design decisions

Why outpost is built the way it is. Each entry gives the choice, the reason, and what it costs.

## The daemon owns the workspace

**Choice:** files, buffers, terminals, agents, language servers and extensions live in `outpostd` on the code's host; the window is a view.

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

## A strict protocol version

**Choice:** the handshake refuses any version but its own.

**Why:** the protocol changes often, and a half-compatible daemon fails in confusing ways. Instead the app installs the matching daemon on SSH hosts before it connects.

**Cost:** the app, the CLI and a host's daemon must come from the same release, and an upgrade restarts the daemon. See [connections](connections.md#ssh).

## Everything is a block

**Choice:** every pane is an instance of a block kind with an id, opened through one registry; the daemon describes its terminals, agents, files and window as blocks with JSON Schema methods.

**Why:** a new viewer or an extension's view gets tabs, splits, Open With and the palette without being wired by hand, and scripts and agents can discover and drive the workspace (`outpost api list`).

**Cost:** two registries (the window's dock blocks and the daemon's blocks) that share ids only where they overlap. See [blocks](../concepts/blocks.md).

## Settings that start programs stay on the host

**Choice:** the shell, its arguments and language servers can be set only in the daemon config on the host, never in a workspace's `.outpost/settings.json`; workspace extensions load only once the workspace is trusted.

**Why:** opening a repository must not run code from it. See [trust](../concepts/trust.md).

## Extension secrets live with the daemon

**Choice:** an extension's secret settings are stored in a file on the daemon's host readable only by its user, not in your machine's keychain.

**Why:** the daemon runs the extension's programs and is often a headless remote host with no keychain; sending secrets from the window every time would spread them further.

## Agents talk structured protocols

**Choice:** sessions use each agent's structured mode (ACP, Codex `exec --json`, Claude `stream-json`) rather than scraping a terminal.

**Why:** tool calls, diffs, approvals and transcripts become data: the Changes and Artifacts tabs, forks, side questions, explorer marks and approvals from any window all come from it. The agent's own CLI is still one click away with **Open in terminal**.
