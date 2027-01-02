---
title: Command line
summary: Open files and folders, control the window from a script, and control the daemon.
---

Each terminal in outpost has the command `outpost`. To use it in other terminals, see [Install the terminal command](install.md#install-the-terminal-command).

> [!NOTE]
> On Windows, `outpost.exe` only opens a folder. The other commands work in the terminals of a Linux or macOS host.

## Open a folder

| Command | What it does |
| --- | --- |
| `outpost` | Opens the folder of the terminal |
| `outpost ~/projects/harbour` | Opens a folder |
| `outpost ssh ada@pier` | Opens your home folder on a remote host |
| `outpost ssh ada@pier:/home/ada/harbour` | Opens a folder on a remote host |
| `outpost ssh pier` | Opens a host with a [short name](remote.md#give-a-short-name-to-a-host) |
| `outpost --restore` | Opens the last folder again |
| `outpost open <folder>` | Adds a folder to the open window and shows it |

## Open a file in the window

```sh
outpost open report.py
outpost open report.py:12
outpost open report.py:12:5
```

The file can also be [outside the workspace](open.md#open-a-file-outside-the-workspace).

The numbers are the line and the column. You can also write them as separate words: `outpost open report.py 12 5`.

With `--wait`, the command stops until you close the tab. Thus you can use outpost as the editor of Git:

```sh
git config --global core.editor "outpost open --wait"
```

## Show text in the window

`outpost show` reads text from a pipe and shows it in a tab:

```sh
git log --oneline | outpost show --title "Last commits"
```

## Run a command of the palette

`outpost run` runs a command in the window. Use the ID from the list of [commands](commands.md):

```sh
outpost run git-changes
```

To run a saved command, write `run:` and its ID:

```sh
outpost run run:report
```

## Control the daemon

| Command | What it does |
| --- | --- |
| `outpost status` | Shows the version, the time and the sessions of the daemon |
| `outpost reload` | Reads the daemon settings again |
| `outpost restart` | Stops the daemon and starts it again |
| `outpost stop` | Stops the daemon |
| `outpost update` | Downloads the latest version |
| `outpost remotes` | Shows the short names of your hosts |

For a remote host, add `ssh` and the name of the host: `outpost status ssh pier`.

> [!CAUTION]
> `outpost restart` and `outpost stop` stop all programs in your terminals.

## Control a dev container

```sh
outpost devcontainer up
outpost devcontainer open
outpost devcontainer rebuild
outpost devcontainer status
outpost devcontainer down
```

Each command uses the folder of the terminal. You can also write a path at the end.

## Control blocks from a script

Each view in outpost is a block with a name, such as `terminal:3` or `editor:report.py`. A script or an agent can control it.

| Command | What it does |
| --- | --- |
| `outpost block list` | Shows the open blocks |
| `outpost api list` | Shows all types of blocks and their methods |
| `outpost block new terminal --beside` | Opens a new terminal beside this one |
| `outpost block send <id> 'make' --submit` | Types text in a terminal and presses Enter |
| `outpost block wait <id>` | Waits until the block completes its work |
| `outpost block call <id> snapshot --raw` | Prints the text that a terminal shows |
| `outpost events` | Prints each event of the workspace as JSON |

This script runs the tests in a new terminal and prints the result:

```sh
id=$(outpost block new terminal --beside)
outpost block send "$id" 'python3 -m unittest' --submit
outpost block wait "$id"
outpost block call "$id" snapshot '{"lines":40}' --raw
```

The [guide for agents](https://github.com/amirhosseindavoody/outpost/blob/main/docs/agents/SKILL.md) has more examples.
