# outpost documentation

outpost is a development environment split in two: a desktop app that draws the window, and a daemon, `outpostd`, that owns the workspace on the machine where the code lives. The same app works on a local folder, on a Linux host over SSH, in WSL and in a dev container.

![The outpost window with the explorer, an editor, a terminal and the status bar](images/ui-window.png)

These pages are grouped by the question they answer. Each page is short and links to the next level of detail.

## Start here

- [User manual](manual/index.md): how to use outpost, step by step. It is also [on the website](https://amirhosseindavoody.github.io/outpost/manual/).
- [Install and run](../README.md#install): the release files and the first command to run.
- [How fast outpost is](performance.md): starting, typing, scrolling and memory, measured.
- [Build from source](building.md): Native Shell, the Rust workspace and the desktop app.
- [The window at a glance](ui/README.md): what each part of the screen is called.

## How it is built: [architecture](architecture/README.md)

- [Overview](architecture/README.md): the three programs and who owns what.
- [The daemon](architecture/daemon.md): `outpostd`, its socket, and the state it keeps.
- [The desktop app](architecture/desktop-app.md): the TSX app, its native module and its connections.
- [Connections and hosts](architecture/connections.md): local, SSH, WSL, dev containers and several hosts in one window.
- [The protocol](architecture/protocol.md): frames, requests, the event stream and the block API, with the full [protocol reference](PROTOCOL.md).
- [Files on disk](architecture/files-on-disk.md): every config, state and cache file and who writes it.
- [Code layout](architecture/code-layout.md): where each part lives in the repository.
- [Design decisions](architecture/decisions.md): why it is built this way, and what that costs.

## What things are: [concepts](concepts/README.md)

- [Workspaces and hosts](concepts/workspaces-and-hosts.md)
- [Workspace trust](concepts/trust.md)
- [Blocks and the dock](concepts/blocks.md)
- [Openers and viewers](concepts/openers.md)
- [Terminals](concepts/terminals.md)
- [Agent sessions](concepts/agents.md)
- [Settings and keybindings](concepts/settings.md)

## What to expect: [behavior](behavior/README.md)

- [Connection, reconnect and restore](behavior/connection-and-restore.md)
- [Files, buffers and saving](behavior/files-and-saving.md)
- [Terminals](behavior/terminals.md)
- [Agent sessions](behavior/agents.md)
- [Language servers](behavior/language-servers.md)
- [Ports and tunnels](behavior/ports.md)
- [Limits](behavior/limits.md): every size, count and timeout in one table.

## What is on screen: [UI](ui/README.md)

- [The window](ui/README.md): title bar, activity bar, sidebar, dock, terminal panel and status bar.
- [Sidebar views](ui/sidebar.md): Explorer, Source Control, Agents, Search and Tours.
- [The dock](ui/dock.md): tabs, groups, splits and drag to dock.
- [Editor and viewers](ui/editor-and-viewers.md)
- [Vim keys](ui/vim.md)
- [Explorer](ui/explorer.md)
- [Terminal panel and terminal blocks](ui/terminal.md)
- [Agent Manager](ui/agent-manager.md)
- [Command palette and Quick Open](ui/palette.md)
- [Settings](ui/settings.md)
- [Status bar and notice bars](ui/status-bar.md)

## Reference

- [Protocol reference](PROTOCOL.md): every request, response and event, version by version.
- [Working on outpost](../AGENTS.md): what a coding agent, or a person, needs before changing outpost: the environment, versions, GitHub's runners and releases.
- [Agent guide](agents/SKILL.md): what an agent running in an outpost terminal reads to drive the workspace.
- [Roadmap](ROADMAP.md): what is done, in progress and missing, by area.
- [Outpost and Winc, compared](winc.md): which of Winc's design choices and features outpost has.
- [Outpost's agents and Athas's, compared](athas.md): what agent sessions took over from Athas, and what not.
- [Debugging on live runners](windows-debug.md): the Windows and Linux debug sessions.
- [The user manual](user-manual.md): how its pages, lists and pictures are made.
- [The intro video](intro-video.md): how each release records the video and publishes the website.
- [Design notes](DESIGN.md): the older single-page design notes, now split into the pages above.
