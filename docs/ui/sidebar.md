# Sidebar views

The activity bar on the far left picks what the sidebar shows. The button at the top left of the title bar hides or shows the sidebar; `Ctrl+B` opens the Explorer and `Ctrl+Shift+G` Source Control.

| Icon | View | Badge |
| --- | --- | --- |
| Files | [Explorer](explorer.md) | |
| Branch | Source Control | The number of changed files |
| Robot | Agents | A dot while a session waits for approval |
| Magnifier | Search (`Ctrl+Shift+F`) | |
| Map | Tours | |
| Gear (bottom) | Opens [Settings](settings.md) as a tab in the dock | |

## Explorer

The workspace's files with Git colors, a filter box, a Markdown contents list for the active file, and sections that extensions add. See [Explorer](explorer.md).

## Source Control

![Source Control with changes grouped by folder and the commit graph below](../images/sidebar-source-control.png)

- **Header**: the branch, and buttons for history, pull, push and refresh.
- **Commit message** and **Commit**.
- **Staged** and **Changes** sections, grouped by folder. Each file shows its status letter; its buttons stage, unstage, revert, or delete an untracked file. Clicking a file opens its diff as a tab, where single hunks can be staged or reverted.
- **Conflicts**: a conflicted file opens with the merge bar (previous and next conflict; take Current, Incoming, Both or Base). Save it, then stage it.
- **Graph**: the commits of every branch, with branch and tag labels, at the bottom of the panel. Drag its top edge to resize it. Click a commit to see its files; open **History** for the full log in the dock.

## Agents

![The Agents view with a session and its fork](../images/agent-fork-tree.png)

- **Sessions** and **Terminal** switch between structured sessions and plain agent CLIs in terminals.
- **This workspace** and **All workspaces** choose whether to list only this workspace's sessions or every session on the host, grouped by workspace.
- **New session** (`+`), refresh, and options in the header.
- Each row shows the session's title, its state (Idle, Working, Waiting for approval, Stopped), the agent, the workspace and when it last changed. Forks sit under their parent with guide lines; the arrow beside a session folds its forks. Click a row to open the session in the dock.

See [Agent Manager](agent-manager.md).

## Search

![Search results grouped by file](../images/sidebar-search.png)

Type a query and press Enter. The toggles beside the box choose case-sensitive, whole-word and regular-expression matching and whether ignored files are skipped; **filters** adds include and exclude globs. Results are grouped by file with line numbers; click one to open it at the match. **Replace** shows a second box and opens a preview of every change as a tab, which you apply or cancel.

## Tours

Code tours from `.tours/` or `.outpost/tours/` (the CodeTour format). Start one to step through files and lines with **Previous**, **Next** and **Stop**. The dashboard lists the same tours.
