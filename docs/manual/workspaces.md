---
title: Workspaces and trust
summary: Go from one workspace to a different one, and control what a project can run.
---

A window shows one workspace at a time. Each workspace has its own tabs, terminals, agent sessions and trust.

## Go to a different workspace

1. Click the name of the folder at the top left of the window.
2. Click a workspace.

![The workspace menu](images/workspace-menu.webp "The menu shows your workspaces and the Git worktrees.")

outpost keeps the first workspace loaded. When you go back to it, it shows immediately. Its tabs, its text and its terminals are as you left them. Its programs and agents continue to run.

One window keeps 8 workspaces loaded. If you open more, outpost closes the workspace that you did not use for the longest time. Its terminals and agents continue to run, and its tabs open again when you go back to it.

You can also press <kbd>Ctrl+Alt+Page Down</kbd> and <kbd>Ctrl+Alt+Page Up</kbd> to go through the list.

## Add or remove a workspace

To add a workspace, click **Add workspace** (the plus symbol) in the menu. See [Open a folder](install.md#open-a-folder).

To change or remove a workspace, point at it in the menu. Then click the pencil or the **×**.

When you remove a workspace from the menu, its folder stays on the disk.

You can also add a folder from a terminal in outpost:

```sh
outpost open ~/projects/boats
```

## Trust a workspace

A project can contain settings that start programs. Thus outpost does not start them until you trust the workspace.

| Choice | What outpost can do |
| --- | --- |
| **Restricted** | You can read and edit files, use Git, search and use terminals. The tools of the project do not start. This is the choice for each new workspace. |
| Trusted | All functions work. New terminals use the environment of the project. |
| **Blocked** | The same as **Restricted**, but terminals do not start. |

To change the trust:

1. Click **Restricted** or **Blocked** in the status bar.
2. Select **Trust workspace**, **Restrict workspace** or **Block workspace**.

These functions work only in a trusted workspace:

- Language servers and formatters
- Packages
- Run configurations and the button to run a file
- LaTeX pages
- Some agents, such as GitHub Copilot

## The environment of the project

In a trusted workspace, a new terminal uses the tools of the project automatically. outpost knows these tools:

| Tool | What it looks for |
| --- | --- |
| Python virtual environment | `.venv` |
| mise | `mise.toml` or `.mise.toml` |
| direnv | `.envrc` |
| pipenv | `Pipfile` |
| Poetry | `poetry.lock` or `pyproject.toml` |

The status bar shows the environment that outpost found.

## Work with two windows

You can open the same workspace in two windows. The two windows show the same files, terminals and agent sessions. If you type in one window, the text changes in the other window also.
