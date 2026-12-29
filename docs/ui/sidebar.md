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
- **Header**: refresh, and "…" for pull, push, every change in one tab, and history. The branch is in the status bar, where a click switches it, and in the commit box.
- **Repository**: when the workspace holds several, a row with the name of the one shown; press it to pick another. Each is found up to four folders down, submodules included. The explorer colors the changed files of all of them, and a file's diff, blame and history come from its own repository.
- **Commit message**, and the check mark that commits (`Enter` does the same).
- **Staged** and **Changes** sections, grouped by folder. Each file shows its status letter at the right; point at it for buttons that stage, unstage, revert, or delete an untracked file. Clicking a file opens its diff as a tab, where single hunks can be staged or reverted. Point at a section's title for the button that opens all of its files in one tab.
- **Ticked files**: "…", **Choose files to commit by ticking them** shows one list with a box before each file instead of the two sections. A commit then holds the ticked files as they are on disk, and what is staged of other files stays staged. Changed files start ticked and new ones don't. The choice is `git.commitWith` in `client.json` (`ticked`, or `staged` when it is left out).
- **Conflicts**: a conflicted file opens with the merge bar (previous and next conflict; take Current, Incoming, Both or Base). Save it, then stage it.
- **Branches**: folded until you press it. A tree of local branches, each remote and the tags, grouped by the parts of their names. Click a branch to see only its commits in the graph; point at it to switch, or right-click to compare it with the working tree.
- **Graph**: the commits of every branch, with branch and tag labels, at the bottom of the panel. Drag its top edge to resize it. Click a commit to see its files; open **History** for the full log in the dock. Beside a commit's title, one button opens all of its files in one tab, and the other compares the commit with the working tree.

## Agents

![The Agents view with a session and its fork](../images/agent-fork-tree.png)

- **Header**: **New session** (`+`), and "…", which chooses between this workspace's sessions, every session on the host grouped by workspace, and plain agent CLIs in terminals (**Terminal agents**). It also refreshes the list and opens the agent settings.
- Each row shows the session's title, a dot for its state, and when it last changed; it says so in words when a session waits for you or failed. Point at a row for its state, agent and workspace, and for the button that ends it. Forks sit under their parent with guide lines; the arrow beside a session folds its forks. Click a row to open the session in the dock.

See [Agent Manager](agent-manager.md).

## Search

![Search results grouped by file](../images/sidebar-search.png)

Type a query and press Enter. The toggles in the box choose case-sensitive, whole-word and regular-expression matching; "…" shows the boxes for include and exclude globs and whether ignored files are skipped. Results are grouped by file with line numbers; click one to open it at the match. The tree button puts them under their folders. The window button beside **Skip ignored files** (or **Search: Move between the sidebar and a dialog**) moves the search into a dialog in the middle of the window; outpost remembers both choices as `search.results` and `search.view` in `client.json`. **Replace** shows a second box and opens a preview of every change as a tab, which you apply or cancel.

## Tours

Code tours from `.tours/` or `.outpost/tours/` (the CodeTour format). Start one to step through files and lines with **Previous**, **Next** and **Stop**. The dashboard lists the same tours.
