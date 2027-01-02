---
title: Open files and move between them
summary: Open files, keep them in tabs, put them side by side, and go back to the last position.
---

## Open a file from the explorer

1. Press <kbd>Ctrl+B</kbd> to show the explorer.
2. Click a folder to open it.
3. Click a file.

One click opens a temporary tab. Its name is in italic type. The next file that you click replaces this tab.

To keep the tab, click the file two times, press <kbd>Enter</kbd>, or edit the file.

## Open a file by name

1. Press <kbd>Ctrl+P</kbd>.
2. Type a part of the name or of the path.
3. Press <kbd>Enter</kbd> to open the first file in the list.

![Quick open with the word "tide"](images/quick-open.webp "Type a part of the name. The best result is at the top.")

The list does not show files that `.gitignore` excludes. It can hold 1,000,000 files.

## Open a file outside the workspace

You can open all files that you can read on the computer of the workspace.

1. Press <kbd>Ctrl+O</kbd>.
2. Type the path, such as `/etc/hosts`.
3. Press <kbd>Enter</kbd> when the file is the first in the list.

![The dialog with the files of a folder](images/open-file.webp "The dialog shows the folders first, and then the files.")

The file opens in a tab. The line above the text shows its full path. To see the other files in a folder of this path, click the folder.

These also open files outside the workspace:

- <kbd>F12</kbd> (go to the definition), for example in the library of your language
- A path in the output of a terminal
- The command `outpost open` with a full path

The search, Git and the agents do not use these files. They use only the folder of the workspace.

## Go to a line or a symbol

A symbol is a name in your code, such as a function or a class.

| Task | What to do |
| --- | --- |
| Go to a line | Click the line and column in the status bar. Type a number, such as `40` or `40:12`. |
| Go to a symbol in this file | Press <kbd>Ctrl+Shift+O</kbd>. |
| Go to a symbol in the workspace | Press <kbd>Ctrl+T</kbd>. |
| Go to the definition of a name | Hold <kbd>Ctrl</kbd> and click the name, or press <kbd>F12</kbd>. |
| Go back | Press <kbd>Alt+[</kbd>. |
| Go forward | Press <kbd>Alt+]</kbd>. |

![The list of the symbols in a Python file](images/symbols.webp)

## Work with tabs

- To close a tab, click the **×** on the tab.
- To move a tab, drag it along the row of tabs.
- To see all functions of a tab, right-click it.

| Tab menu | What it does |
| --- | --- |
| **Pin tab** | Keeps the tab at the start of the row |
| **Split right**, **Split down** | Shows the tab in a new group |
| **Close Others** | Closes all other tabs |
| **Close to the Right** | Closes the tabs on the right side |
| **Close Saved** | Closes the tabs that have no changes |
| **Close All** | Closes all tabs |

A dot on a tab tells you that the file has changes that you did not save.

If you close such a tab, outpost asks what to do:

| Button | What it does |
| --- | --- |
| **Save** | Saves the file and closes the tab |
| **Keep draft** | Closes the tab and keeps your changes. They show again when you open the file. |
| **Discard draft** | Closes the tab and removes your changes |
| **Cancel** | Does not close the tab |

## Put tabs side by side

The dock can show many groups of tabs at the same time.

1. Drag a tab to an edge of the dock.
2. When the colored area shows the correct position, release the mouse button.

![A tab above the right half of the dock](images/drop-target.webp "The colored area shows where the tab will go.")

Files, terminals, settings, agent sessions and all other blocks can go side by side.

![A file and the settings side by side](images/split.webp)

Drag the line between two groups to change their size. To close a group, close or move its last tab.

outpost keeps the layout of each workspace. You see the same tabs when you open the workspace again.

## Open a file with a different view

outpost selects a view for each file. For example, a `.csv` file opens as a table. To use a different view:

1. Right-click the file in the explorer.
2. Point at **Open With**.
3. Select a view.

To always use a view for a type of file, use the `openers` setting. See [Settings files](settings-files.md#openers).
