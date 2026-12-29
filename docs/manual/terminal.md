---
title: Terminals
summary: Use terminals, save commands, run a file, and open the ports of your programs.
---

A terminal runs on the host. It does not stop when you close the window or when the network stops. When you open the workspace again, you see the same terminal.

## Open a terminal

1. Open the command palette.
2. Select **New terminal**.

If a terminal is open, click **New terminal** (the plus symbol) at the right end of its tabs. You can also press <kbd>Ctrl+Shift+T</kbd> in the terminal.

![The terminal panel with two terminals side by side](images/terminal.webp)

To show or hide all terminals, click **Toggle terminal** at the top right of the window.

## Put terminals side by side

1. Click **More** (the three dots) at the right end of the tabs.
2. Select **Split right** or **Split down**.

The panel can show four terminals at the same time.

To put a terminal in the dock beside your files, select **Move to Editor Area** in the same menu. **Move to Panel** moves it back.

## Copy, paste and find

| Task | What to do |
| --- | --- |
| Copy text | Select it with the mouse. outpost copies it immediately. |
| Paste text | Press <kbd>Ctrl+Shift+V</kbd>. |
| Stop a program | Press <kbd>Ctrl+C</kbd>. |
| Open a file that a program shows | Hold <kbd>Ctrl</kbd> and click the path. |
| Find text in the output | Click **More** and select **Find in scrollback**. |
| Hold the text in its position | Click **More** and select **Hold output**. |

## Use the menu of the terminal

![The menu of the terminal panel](images/terminal-menu.webp)

| Item | What it does |
| --- | --- |
| **Colors** | Sets light or dark colors for the terminals only |
| **Send selected line** | Sends the selected text to the terminal |
| **Send every key to the shell** | Sends the shortcuts of outpost to the program. Press <kbd>Esc</kbd> to stop. |
| **Select text in full-screen programs** | Lets you select text in a program that uses the mouse |
| **Restart shell** | Starts a new shell in the same tab |

## Run a file

An open Python or shell file has the button **Run this file in a terminal** (▷) above its text. Click it to save the file and run it.

## Save a command

If you use a command frequently, save it as a run configuration.

1. Click **More** in the terminal panel.
2. Point at **Run** and select **New run configuration**.
3. Type a name and the command.
4. If it is necessary, type a folder and environment variables.
5. Click **Save**.

![The form for a run configuration](images/run-configuration.webp)

To run the command, point at **Run** in the same menu and select its name. The command palette and the dashboard also show it.

outpost keeps these commands in the file `.outpost/commands.json`. Commit this file to give the commands to all persons on the project.

> [!NOTE]
> **Run** works only in a [trusted](workspaces.md#trust-a-workspace) workspace.

## See which programs wait for you

The bell at the right end of the status bar opens the **Activity** list. It shows your terminals and agent sessions in groups. The items that wait for you are at the top.

![The activity list with a program that waits](images/activity.webp)

A program can tell outpost its status. For example, this command shows a question in the list:

```sh
printf '\033]7501;blocked;Approve the migration?\007'
```

The status can be `idle`, `working`, `blocked`, `error` or `done`.

## Open a port

When a program in a terminal uses a port, the number of ports shows in the status bar.

1. Click the number.
2. Click **Open in browser** beside the port.

![The list of ports](images/ports.webp)

If the workspace is on a remote host, the button is **Forward and open**. outpost makes an SSH tunnel to the port and then opens it on your computer.

## Start a program again

When the daemon stops, all programs in the terminals stop. When you open the workspace again, each terminal shows its old text and starts a new shell.

A program can tell outpost how to start it again. Then the terminal shows a bar with the command. Click **Resume** to run it.

![The bar that starts a program again](images/resume.webp)
