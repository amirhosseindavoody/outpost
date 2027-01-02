# The desktop app

The window is a TSX application rendered by [Native Shell](https://nsh.dev) 0.9: native widgets, no browser engine. A Rust module, `outpost-native`, does everything that blocks or touches the network, off the UI thread.

```mermaid
flowchart TB
  subgraph TSX["TSX app (App.tsx and src/)"]
    UI["Panes and blocks<br/>FileEditor, TerminalPane,<br/>SessionView, ExplorerBlock …"]
    Loaded["src/window: the loaded workspaces<br/>and what they share"]
    State["src/state: commands, hosts,<br/>activity, prompts, ports …"]
    Events["workspaceEvents.ts<br/>(one event loop per workspace)"]
  end
  subgraph NM["outpost-native (Rust)"]
    Host["host.rs: WorkspaceHost methods,<br/>each for one workspace"]
    Window["window.rs: settings and state files"]
    Conn["connection.rs: request connection,<br/>reconnect state"]
    Stream["stream.rs: event connection<br/>and inbox"]
    Peers["peers.rs: other hosts<br/>in this window"]
    Fwd["forward.rs: SSH port tunnels"]
  end
  Loaded --> UI
  Loaded --> Window
  UI --> Host
  State --> Host
  Events --> Stream
  Host --> Conn
  Host --> Peers
  Host --> Fwd
  Conn -- requests --> D[(outpostd)]
  Stream <-- events --> D
```

## Starting

`outpost /path` runs `nsh run` on the app folder (`OUTPOST_APP_DIR`, or the checkout the CLI was built from) with the target in `OUTPOST_ROOT`, plus `OUTPOST_HOST` for SSH or `OUTPOST_CONTAINER` for a dev container. On Windows the app is built into `outpost.exe`, which also carries the static Linux `outpostd` it installs on SSH hosts.

## Several workspaces

`createWorkspaces` in `src/window/workspaces.ts` holds the workspaces that are [loaded](../behavior/connection-and-restore.md#switching-workspaces), the one that is shown, and what belongs to the window and not to a workspace: the list of saved workspaces, `client.json`, `state.json`, updates and the questions of SSH. `App` draws a `WorkspaceWindow` for each and hides all but one (`display: "none"`), so a switch lays out what is already there.

The native module numbers the workspaces, and each method of `WorkspaceHost` and `BufferEdits` takes the number first. TSX code never passes it: a component or a creator calls `useHost()` (`src/host.ts`) while it is set up and uses what it gets, which is bound to the workspace around it. A plain function that asks the daemon takes that `host` as its first argument. A few rules come from this:

- Only `src/host.ts` imports `WorkspaceHost` and `BufferEdits` (`scripts/check-modules.sh` checks it).
- `useHost()` works during setup, not in an event handler: keep the answer.
- A key binding, a timer, a dialog or anything else that is the window's checks `host.shown()` first.
- State at the top level of a module is shared by all workspaces. Keep what belongs to one in its creator, or in a `WeakMap` by `Host`.

## Connections

A workspace keeps several connections to its daemon, so a slow request never holds up typing:

| Connection | Carries |
| --- | --- |
| Request | Files, buffers, explorer, settings, blocks. Requests go out without waiting for the answers before theirs, which come back in order (`crates/outpost/src/pipeline.rs`). |
| Event | Subscribed with `stream_subscribe`, then full duplex: terminal input goes up, terminal output, PTY changes, language activity and client commands come down as they happen. |
| Side connections | Language, search and Git requests, which can take a while. |
| Peers | One connection per extra host opened beside the workspace. See [connections](connections.md#several-hosts-in-one-window). |

On another computer all of them are channels of one `ssh`, so a further one costs a round trip and no login. See [one connection per machine](connections.md#one-connection-per-machine).

The native module reads the event connection on its own thread into an inbox. Terminal panes long-poll that inbox for their PTY, and one loop per workspace in `src/workspaceEvents.ts` hands PTY, language and command events to the panes that need them. If the native module lacks the stream methods, the app falls back to polling requests.

A transport failure on one connection drops all of that workspace's and starts the reconnect described in [connection and restore](../behavior/connection-and-restore.md).

## How the TSX side is organized

- `App.tsx` composes a workspace: title bar, activity bar, sidebar, the dock, the terminal panel, the status bar and the notice bars.
- `src/vim/` is [Vim's keys](../ui/vim.md): the text, motions, key grammar, command line and modes have no interface in them (`text.ts`, `motions.ts`, `keys.ts`, `ex.ts`, `engine.ts`) and are tested alone; `mode.tsx` puts what they do into the editor, and `places.tsx` moves in the tree, previews and Git log.
- `src/documents/` shows PDF, LaTeX, Word and Excel files, which the daemon reads.
- `src/blocks/` is the client half of [blocks](../concepts/blocks.md): the block registry (`registry.ts`), the [opener registry](../concepts/openers.md) (`openers.ts`), the built-in viewers, package views, and calls to the daemon's block API (`daemon.ts`).
- `src/state/` holds logic with no UI: the command table every palette entry comes from (`commands.ts`), hosts, ports, prompts, activity, agent touches, package installs.
- `src/agents/` is the [Agent Manager](../ui/agent-manager.md): the session list, the new session, a session with its steps, requests, message box and side column. `activity.ts` and `mentions.ts` have no interface in them and are tested alone. `src/structuredAgents.ts` keeps the sessions the window knows.
- `src/workspace/` holds the dock blocks drawn from that state: the explorer block, the activity list and the ports list.
- `src/ui/` is the small design system: tokens (spacing, type, radii, motion), buttons, controls, panels and marks.
- The remaining `src/*.tsx` files own their panes: `FileEditor.tsx` (the dock and editors), `TerminalPane.tsx`, `SourceControl.tsx`, `SettingsView.tsx` and so on.

Tests run with `nsh test` (headless) and live runs in `ci/live/` drive the real app on a debug runner. See [building](../building.md) and [debugging on live runners](../windows-debug.md).

## What the app stores

The app writes `client.json` (your settings) and `state.json` (layout, open tabs, terminals and scrollback per workspace). Both are described in [files on disk](files-on-disk.md).
