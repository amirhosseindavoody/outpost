# Sidebar views

The activity bar on the far left picks what the sidebar shows. Each view has the same header: its name, two or three symbols, and "…" for the rest. The button at the top left of the title bar hides or shows the sidebar; `Ctrl+B` opens the Explorer and `Ctrl+Shift+G` Source Control.

| Icon | View | Badge |
| --- | --- | --- |
| Files | [Explorer](explorer.md) | |
| Branch | Source Control | The number of changed files |
| Robot | Agents | A dot while a session waits for approval |
| Magnifier | Search (`Ctrl+Shift+F`) | |
| Map | Tours, when the workspace has some | |
| Gear (bottom) | Opens [Settings](settings.md) as a tab in the dock | |

## Explorer

The workspace's files with Git colors, a filter box, a Markdown contents list for the active file, and sections that packages add. See [Explorer](explorer.md).

## Source Control

![Source Control with changes grouped by folder and the commit graph below](../images/sidebar-source-control.png)

- **It follows the repository**: a file you save, a `git commit` in a terminal or an agent's edit shows here and in the explorer's colors without a refresh.
- **Header**: refresh, and "…" for pull, push and history. The branch is in the status bar and in the commit box.
- **Commit message**, and the check mark that commits (`Enter` does the same).
- **Staged** and **Changes** sections, grouped by folder. Each file shows its status letter at the right; point at it for buttons that stage, unstage, revert, or delete an untracked file. Clicking a file opens its diff as a tab, where single hunks can be staged or reverted.
- **Conflicts**: a conflicted file opens with the merge bar (previous and next conflict; take Current, Incoming, Both or Base). Save it, then stage it.
- **Graph**: the commits of every branch, with branch and tag labels, at the bottom of the panel. Drag its top edge to resize it. Click a commit to see its files; open **History** for the full log in the dock.

## Agents

![The Agents view with a session and its fork](../images/agent-fork-tree.png)

- **Header**: **New session** (`+`), and "…", which chooses between this workspace's sessions, every session on the host grouped by workspace, and plain agent CLIs in terminals (**Terminal agents**). It also refreshes the list and opens the agent settings.
- Each row shows the session's title, a dot for its state, and when it last changed; it says so in words when a session waits for you or failed. Point at a row for its state, agent and workspace, and for the button that ends it. Forks sit under their parent with guide lines; the arrow beside a session folds its forks. Click a row to open the session in the dock.

See [Agent Manager](agent-manager.md).

## Search

![Search results grouped by file](../images/sidebar-search.png)

Type a query and press Enter. The toggles in the box choose case-sensitive, whole-word and regular-expression matching; "…" shows the boxes for include and exclude globs and whether ignored files are skipped. Results are grouped by file with line numbers; click one to open it at the match. **Replace** shows a second box and opens a preview of every change as a tab, which you apply or cancel.

## Tours

Code tours from `.tours/` or `.outpost/tours/` (the CodeTour format). Start one to step through files and lines with **Previous**, **Next** and **Stop**. The dashboard lists the same tours.
