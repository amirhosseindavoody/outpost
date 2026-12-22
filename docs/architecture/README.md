# Architecture overview

outpost is three programs that talk one protocol:

| Program | Runs on | Job |
| --- | --- | --- |
| `outpost` desktop app | Your machine (Linux, or Windows as the portable `outpost.exe`) | Draws the window with [Native Shell](https://nsh.dev). Holds no project state of its own beyond layout and drafts it can rebuild. |
| `outpostd` daemon | The machine with the code (Linux only) | Owns the workspace: files, buffers, terminals, Git, language servers, agent sessions, extensions and the block registry. |
| `outpost` CLI | Either machine, and inside every terminal the daemon starts | Opens the app, controls the daemon, and drives a running window or its blocks from a script. |

```mermaid
flowchart LR
  subgraph You["Your machine"]
    App["Desktop app<br/>(TSX on Native Shell)"]
    Native["outpost-native<br/>(Rust module)"]
    App --- Native
  end
  subgraph Host["Workspace host (Linux)"]
    Gateway["outpostd --stdio<br/>(SSH gateway)"]
    Daemon["outpostd<br/>(one per user)"]
    Kids["shells, agents,<br/>language servers,<br/>extension programs"]
    CLI["outpost CLI<br/>in a terminal"]
    Gateway --> Daemon
    Daemon --> Kids
    CLI --> Daemon
  end
  Native -- "Unix socket (local)" --> Daemon
  Native -- "ssh … outpostd --stdio" --> Gateway
```

## Who owns what

The daemon is the source of truth. That one rule explains most of outpost's behavior:

- **Terminals keep running when the window closes.** The daemon owns each PTY and keeps its last 1 MiB of output, so a new window replays it. See [terminals](../behavior/terminals.md).
- **Two windows on one workspace see the same buffers.** Edits go to the daemon with a revision number; the daemon decides what is saved. See [files and saving](../behavior/files-and-saving.md).
- **Agent sessions outlive the window.** The daemon runs the agent process and keeps its transcript. See [agent sessions](../behavior/agents.md).
- **Settings that start programs live on the daemon's host.** A workspace file can't set a shell or a language server. See [settings](../concepts/settings.md).
- **Extensions run where the code is.** The daemon runs their programs and event handlers, with or without a window. See [extensions](../concepts/extensions.md).

The app keeps what only a window needs: tab order, splits, the sidebar width, scrollback it last saw, and unsaved drafts while the connection is down. It rebuilds the rest from the daemon after a reconnect.

## One daemon per user

On a host, every client of one user shares one `outpostd`. The first client starts it; the rest attach. A lock file held for the daemon's whole life makes that safe when two clients start at once. The daemon serves many connections at a time, and each connection has one open workspace (a root folder) at a time.

## Read next

- [The daemon](daemon.md)
- [The desktop app](desktop-app.md)
- [Connections and hosts](connections.md)
- [The protocol](protocol.md)
- [Files on disk](files-on-disk.md)
- [Code layout](code-layout.md)
- [Design decisions](decisions.md)
