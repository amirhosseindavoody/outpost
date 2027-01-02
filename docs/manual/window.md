---
title: The window
summary: The parts of the window, the command palette, and the size of the text.
---

![The parts of the window with numbers](images/window-parts.webp "The parts of the window.")

| Number | Part | What it does |
| --- | --- | --- |
| 1 | Sidebar button and workspace menu | Shows or hides the sidebar. Opens a different workspace. |
| 2 | Command palette | Finds commands and files by name. |
| 3 | Activity bar | Selects what the sidebar shows. |
| 4 | Sidebar | Shows the explorer, source control, agents or search. |
| 5 | Dock | Shows files and other blocks as tabs. |
| 6 | Terminal panel | Shows your terminals. |
| 7 | Status bar | Shows data about the workspace and the open file. |
| 8 | Second sidebar | Shows the list of workspaces. |

Drag the edge of the sidebar to change its width. Drag the top edge of the terminal panel to change its height.

## Use the command palette

The command palette has all commands. If you do not know where a function is, look here first.

1. Press <kbd>Ctrl+Shift+P</kbd>.
2. Type a part of the name.
3. Press <kbd>↓</kbd> or <kbd>↑</kbd> to select a command.
4. Press <kbd>Enter</kbd>.

![The command palette with the commands for a split](images/palette.webp "Type a word to see the commands that have it in their names.")

Press <kbd>Esc</kbd> to close the palette. The chapter [Commands](commands.md) has a list of all commands.

## Use the activity bar

The activity bar is at the left edge of the window.

| View | What it shows | Shortcut |
| --- | --- | --- |
| **Explorer** | The files and folders of the workspace | <kbd>Ctrl+B</kbd> |
| **Source Control** | Your changes, the commits and the branches | <kbd>Ctrl+Shift+G</kbd> |
| **Agents** | The sessions with coding agents | |
| **Search in workspace** | Text in all files | <kbd>Ctrl+Shift+F</kbd> |
| **Tours** | Guided tours of the code, if the workspace has some | |
| **Workspaces** | All your workspaces. This view is in the second sidebar at first. | |
| **Settings** | The settings, as a tab in the dock | <kbd>Ctrl+,</kbd> |

A number on **Source Control** is the number of changed files. A dot on **Agents** tells you that an agent waits for your answer.

## Go to a different workspace

The second sidebar is at the right edge of the window. It shows all your workspaces. If some are on a different computer, they are in groups, one for each computer.

- Click a workspace to open it in this window.
- Click **Add workspace** (the plus sign) to [open a folder](workspaces.md#open-a-folder-from-the-window) on your computer or on a different one.
- Point at a workspace to see the buttons that edit it or remove it from the list.

Press <kbd>Ctrl+Alt+B</kbd> to show or hide the second sidebar.

## Move a view

You can drag each view of the activity bar to a different place. Drag its icon, or drag the title at the top of the view.

| Where you drop it | What occurs |
| --- | --- |
| On a different view | The two views show together, one above the other. |
| At the right edge of the window | The view goes to the second sidebar. |
| On the activity bar | The view gets its own icon. |
| Between two icons | The icon moves there. |

A blue area shows where the view will go. Press <kbd>Esc</kbd> to stop.

![Source Control on its way to a position below the explorer](images/move-view.webp "Drop the view in the blue area.")

When two views show together, click the title of a view to close it or to open it again. Drag the line between the views to change their heights.

To move a view without a drag, right-click its icon or its title and select a place. To put all views back, select **Reset the places of the views** in the same menu.

## Read the status bar

The left side is about the workspace. The right side is about the open file. An item shows only when it has something to tell you.

![The left side of the status bar](images/status-left.webp "The left side.")

![The right side of the status bar](images/status-right.webp "The right side.")

| Item | What it shows | When you click it |
| --- | --- | --- |
| Host | Your computer, or the name of the remote host | The workspace menu opens |
| **Restricted** or **Blocked** | The trust of the workspace | You can change the trust |
| Branch | The Git branch, with `*` if there are changes | You can go to a different branch |
| Arrows | The number of commits to pull and to push | You can pull and push |
| Problems | The number of errors and warnings | The **Problems** list opens |
| Ports | The ports that your programs use | The **Ports** list opens |
| Name and time | Who changed this line last | The commit opens |
| Line and column | The position of the cursor | You can go to a line |
| Spaces or tabs | The indentation of the file | |
| Encoding | The encoding of the file, such as `UTF-8` | You can change the encoding |
| Line ending | `LF` or `CRLF` | You can change the line ending |
| Braces | The language servers | The list of servers opens |
| Language | The language of the file | You can select a different language |
| Bell | The number of items that wait for you | The **Activity** list opens |

## Use the dashboard

The dashboard shows when no tab is open. It shows your last files, your saved commands, the tours and some shortcuts. Click an item to open it.

![The dashboard with saved commands and shortcuts](images/dashboard.webp)

To open the dashboard at any time, select **Dashboard: Open** in the command palette.

## Change the size of the text

You can change the size of the content only, or the size of the full window. The content is the text in the editor, the Markdown page and the terminals.

| Press | On macOS | What it does |
| --- | --- | --- |
| <kbd>Ctrl+=</kbd> | <kbd>Cmd+=</kbd> | Makes the content larger |
| <kbd>Ctrl+-</kbd> | <kbd>Cmd+-</kbd> | Makes the content smaller |
| <kbd>Ctrl+Shift+=</kbd> | <kbd>Cmd+Shift+=</kbd> | Makes the full window larger |
| <kbd>Ctrl+Shift+-</kbd> | <kbd>Cmd+Shift+-</kbd> | Makes the full window smaller |
| <kbd>Ctrl+0</kbd> | <kbd>Cmd+0</kbd> | Sets the two sizes to 100% |

On most keyboards, the key with the equals sign is also the plus key. On Windows, you can also use the plus on the number pad.

Each press changes the size by 10%, from 80% to 200%. The status bar shows a size that is not 100%. Click it there to go back to 100%. outpost keeps the sizes when you close the window.

> [!NOTE]
> The size of the system menus does not change.

To set an accurate size for the text, see [Settings](settings.md#change-a-setting).

## Answer a message bar

Sometimes a bar shows below the top edge of the window. It tells you that something waits for you:

- An agent asks for permission. See [Give permission to an agent](agents.md#give-permission-to-an-agent).
- A program wants to open a link. See [Open a link from a remote program](remote.md#open-a-link-from-a-remote-program).
- A program started to use a port. See [Open a port](terminal.md#open-a-port).
- An operation failed. Read the message, then click **Retry** if the bar has this button.

Click a button on the bar, or close the bar.
