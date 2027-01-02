# Workspaces and hosts

A **host** is any machine that runs `outpostd`. A **workspace** is one root folder on one host. A window shows one workspace at a time and keeps the ones you visited [loaded](../behavior/connection-and-restore.md#switching-workspaces). Almost everything in it (buffers, terminals, Git, language servers, agent sessions, trust) belongs to that workspace.

## Targets

You name a workspace with a target:

| Target | Example |
| --- | --- |
| A local path | `outpost ~/src/app` |
| An SSH host and path | `outpost ssh dev@build-box:/srv/app` |
| A saved SSH name | `outpost ssh build` (from `remotes.json`) |
| A dev container | `container:<id>:<path>`, made by **Dev Container: Reopen in Container** |

`outpost --restore` reopens the last target. A relative path on a remote host is relative to the daemon user's home.

The daemon resolves the target to a canonical root, and two windows on the same root share it: same buffers, same terminals, same agent sessions.

## The workspace rail

The project menu at the top left of the window lists saved workspaces, local and SSH, and the Git worktrees of the current repository. Choosing one shows it: at once if you visited it in this window, and else after the app has opened the root and restored the tabs, dock and terminals it saved for it. See [switching workspaces](../behavior/connection-and-restore.md#switching-workspaces). You can rename every entry, and remove those that aren't on screen.

The same list, without the worktrees, is a view of the window that stays in sight: it starts in the second sidebar on the right, and you can [drag it](../ui/sidebar.md#move-a-view) under another view or to the activity bar.

![The project menu with the workspace rail](../images/ui-workspace-rail.png)

## Opening a folder

**Open a file or folder** (`Ctrl+O`, except in a terminal, whose programs use that key) and the `+` of the list open any folder of any machine you can reach. It is one dialog with two steps:

1. **The machine**: this computer, those of the list, the hosts that `~/.ssh/config` and `remotes.json` name, and WSL distributions. A name that isn't listed, such as `dev@build-box`, connects as soon as you press Enter, and the machine stays in the list from then on. `Ctrl+O` and the `+` of a machine skip this step.
2. **The folder**: a path, with the folders there under it. The list starts beside the folder that is open, with the ones you opened last on that machine on top. Typing narrows it, Enter goes into a folder, and Enter on the first row opens the folder you are in; `Ctrl+Enter` opens a folder without going in. Git repositories have a branch for an icon, and folders whose name starts with a dot show once you type one.

A whole target (`dev@build-box:/srv/app`) works in both steps. The machine's daemon lists the folders and needs no workspace for it.

If the machine runs another version of the daemon, the dialog asks whether to replace it. What SSH asks, such as a password, comes up over the dialog.

## Files outside the workspace

A workspace is where search, Git, agents and packages work, not a wall around what you can open. Any file that you can read on the machine opens in the workspace on screen and can be edited and saved there:

- **Go to Definition** and the other jumps of the language servers lead into the standard library or an installed package.
- `Ctrl+O` lists the files of a folder too, and takes a full path, such as `/etc/hosts`. A folder that you press above the text of such a file shows what is beside it.
- `outpost open /etc/hosts`, a path in a terminal's output, and a link in Markdown or in an agent's answer.

The tab has the file's name, and the line above the text its full path. Git marks, blame and the Explorer leave such a file out. Nobody watches its folder, so a change by another program shows after a second or so while you look at the file.

This is for you, not for agents: an agent that edits through outpost, and every package, stays in the folder of its workspace.

## Worktrees

From the project switcher or **Git: New worktree**, you can create a Git worktree for a new or existing branch, switch to it, and remove it. Removing refuses the main checkout, a locked worktree and one with changes, and keeps the branch.

## Several hosts in one window

A window can also show other saved workspaces beside its own, read-only for browsing and copying: **Open another workspace beside this one** opens that workspace's explorer as a block in the dock, marked with its host. You can read files there, copy them to your workspace from the menu, or drag them onto the other explorer. See [connections](../architecture/connections.md#several-hosts-in-one-window).

## What belongs to a workspace, and what doesn't

| Belongs to the workspace | Belongs to the host (all workspaces) | Belongs to your machine |
| --- | --- | --- |
| Buffers and drafts, terminals, agent sessions, language server processes, trust choice, `.outpost/settings.json`, workspace packages, the shared dock layout | Daemon config (shell, language servers, agents), user packages and their settings, installed language servers, agent setup files | Client settings, themes, keybindings, the workspace rail, window state |

Agent sessions belong to the workspace they started in, but the Agents sidebar lists those of every workspace on every connected machine. See [agent sessions](agents.md).
