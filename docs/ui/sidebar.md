# Sidebar views

The activity bar on the far left picks what the sidebar shows. Each view has the same header: its name, two or three symbols, and "…" for the rest. The button at the top left of the title bar hides or shows the sidebar; `Ctrl+B` opens the Explorer and `Ctrl+Shift+G` Source Control.

| Icon | View | Badge |
| --- | --- | --- |
| Files | [Explorer](explorer.md) | |
| Branch | Source Control | The number of changed files |
| Robot | Agents | A dot while a session waits for approval |
| Magnifier | Search (`Ctrl+Shift+F`) | |
| Map | Tours, when the workspace has some | |
| Layers | [Workspaces](#workspaces); it starts in the second sidebar, so it has no icon until you move it to the bar | |
| Gear (bottom) | Opens [Settings](settings.md) as a tab in the dock | |

## Move a view

Each view can be in one of three places:

- **behind an icon of its own** in the activity bar, one view at a time;
- **under or above another view**, as an accordion: both show at once, and each header folds its view;
- **in the second sidebar** on the right, which stays as it is while the first one changes. It can hold several views too, stacked in the same way.

Drag an icon of the activity bar, or a view's header, to move it. The place where it would land is tinted: half of the view it would stack with, the right edge of the window while the second sidebar is empty or hidden, a line between two icons, or the whole bar. `Escape` drops nothing. An icon with a stack behind it moves the whole stack; a header moves only its own view. Drag the line between two stacked views to share out their height.

![The Workspaces view on its way to the second sidebar, whose place is tinted](../images/sidebar-view-drag.png)

![Explorer, Source Control and Workspaces stacked in the sidebar](../images/sidebar-views-stacked.png)

Right-click an icon or a header (or hold a finger on it) for the same moves in a menu, and **Reset the places of the views** to undo all of them; the palette has that command too. The button at the right end of the title bar, or `Ctrl+Alt+B`, hides and shows the second sidebar.

The places, the folded views, their heights and the second sidebar's width belong to the window, not to a workspace, so nothing moves when you switch workspaces.

## Workspaces

Every saved workspace, one row each; the one on screen is marked. Press a row to switch the window to it. Once a folder of another machine is among them, the rows stand under their machines, each with a dot that says whether it is connected. Pointing at a machine shows `+`, which [opens another folder](../concepts/workspaces-and-hosts.md#opening-a-folder) there, and `×`, which takes the machine and its folders off the list; pointing at a row shows its buttons to edit or remove it. The same acts, and **Copy the path**, are in the menu of the right button. `+` in the header asks for the machine first. A row whose folder is being opened pulses, and one whose agents wait for you or work has a dot.

It is the same list as in the project menu at the top left, which also has the Git worktrees. See [workspaces and hosts](../concepts/workspaces-and-hosts.md#the-workspace-rail).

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

- **Header**: **New session** (`+`), and "…", which chooses between the sessions of all workspaces, only this one's, and plain agent CLIs in terminals (**Terminal agents**). It also refreshes the list and opens the agent settings.
- The sessions of every workspace on every connected machine are here: those that wait for you on top, then a group for each workspace, the open one first. See [sessions in other workspaces](../behavior/agents.md#sessions-in-other-workspaces).
- Each row shows the session's title, a dot for its state, and when it last changed; it says so in words when a session waits for you or failed. Point at a row for its state, agent and workspace, and for the button that ends it. Forks sit under their parent with guide lines; the arrow beside a session folds its forks. Click a row to open the session in the dock.

See [Agent Manager](agent-manager.md).

## Search

![Search results grouped by file](../images/sidebar-search.png)

Type a query and press Enter. The toggles in the box choose case-sensitive, whole-word and regular-expression matching; "…" shows the boxes for include and exclude globs and whether ignored files are skipped. Results are grouped by file with line numbers; click one to open it at the match. The tree button puts them under their folders. The window button beside **Skip ignored files** (or **Search: Move between the sidebar and a dialog**) moves the search into a dialog in the middle of the window; outpost remembers both choices as `search.results` and `search.view` in `client.json`. **Replace** shows a second box and opens a preview of every change as a tab, which you apply or cancel.

## Tours

Code tours from `.tours/` or `.outpost/tours/` (the CodeTour format). Start one to step through files and lines with **Previous**, **Next** and **Stop**. The dashboard lists the same tours.
