# The window

Every outpost window has the same parts. The names below are the ones the rest of these docs use.

![The outpost window with its parts numbered](../images/ui-window-parts.png)

| # | Part | What it holds | More |
| --- | --- | --- | --- |
| 1 | **Title bar: sidebar toggle and project switcher** | Shows or hides the sidebar; the switcher opens the workspace rail (saved workspaces and Git worktrees). | [Workspaces](../concepts/workspaces-and-hosts.md#the-workspace-rail) |
| 2 | **Command search** | Opens the command palette. Back and forward sit to its left; the buttons of the terminal panel and the second sidebar are at the right end of the title bar. | [Palette](palette.md) |
| 3 | **Activity bar** | Explorer, Source Control (with a count of changes), Agents (with a dot when a session waits for approval), Search, Tours when the workspace has some, and Settings at the bottom. Every icon but Settings can be [dragged](sidebar.md#move-a-view) to another place. | [Sidebar views](sidebar.md) |
| 4 | **Sidebar** | The view chosen in the activity bar. One width for all views; drag its edge to change it. | [Sidebar views](sidebar.md) |
| 5 | **Dock** | Files, viewers and every other block, as tabs in groups that split. Shows the workspace dashboard when nothing is open. | [The dock](dock.md) |
| 6 | **Terminal panel** | The workspace's terminals as tabs and splits. Drag its top edge to change its height. | [Terminal](terminal.md) |
| 7 | **Status bar** | Host and connection, branch, commits to pull and push, problems and ports on the left; the file's cursor, indentation, encoding, line ending and language on the right. | [Status bar](status-bar.md) |
| 8 | **Tab bar of a dock group** | The group's tabs, with a menu on the right. | [The dock](dock.md) |
| 9 | **Second sidebar** | Starts with the list of workspaces, and takes any view you drag to it. The button at the right end of the title bar shows or hides it. | [Move a view](sidebar.md#move-a-view) |

## Buttons

Most buttons are small symbols, and only the few you use most are on show. The rest are one step away:

- **Point at a symbol** to see its name. Every symbol has one, and screen readers get the same name.
- **Point at a row or a tab** to see its own buttons, such as stage and discard on a changed file. They also show when the keyboard reaches them.
- **The "…" button** at the end of a panel's header holds everything else that panel can do.
- **Right-click** a row or a tab for its menu, and use the [palette](palette.md) for any command by name.

Words stay where a symbol would leave you guessing: a dialog's choices, **Allow once** and **Reject**, **Save** in Settings, and the sides of a merge conflict.

## Bars that come and go

Between the title bar and the rest, the window shows a bar when something needs you. Each has its own buttons and a close button:

- **A permission request** from an agent session: its options (such as **Allow once** and **Reject**) and **Open session**.
- **A link** a program in a terminal wants to open: **Open in browser**, **Copy link**, **Dismiss**.
- **A notice**, such as a port a program just started listening on.
- **Replace the running daemon** on an SSH host, before an upgrade.
- **An error**, with **Retry** and **Show log** for a failed dev container.

A blocked workspace also shows a banner above the dock with **Trust**, **Restrict** and **Block**. See [status bar and notice bars](status-bar.md).

## Before a workspace opens

While the window connects, it shows **Opening workspace…**; if the connection fails it shows **Retry connection** and **Open another folder**. With nothing open in the dock, the **dashboard** shows the workspace's name, recent files, [run configurations](terminal.md#run-configurations), code tours and shortcuts.

![The dashboard of a restricted workspace](../images/ui-trust-restricted.png)

## On Windows

The Windows client is the same window with the system title bar. It opens folders of the computer itself, of a WSL distribution and of SSH hosts. For the last two the status bar shows the host's name (here `linux`, a WSL distribution) where a local window shows only a laptop symbol.

![The Windows client showing the dashboard of a workspace on an SSH host](../images/windows-ssh-dashboard.png)

## Pages in this section

- [Sidebar views](sidebar.md)
- [The dock](dock.md)
- [Editor and viewers](editor-and-viewers.md)
- [Explorer](explorer.md)
- [Terminal panel and terminal blocks](terminal.md)
- [Agent Manager](agent-manager.md)
- [Command palette and Quick Open](palette.md)
- [Settings](settings.md)
- [Status bar and notice bars](status-bar.md)
