---
title: Work with files and folders
summary: Make, rename, move and delete files in the explorer, and see what agents changed.
---

Press <kbd>Ctrl+B</kbd> to show the explorer. It shows changes automatically. For example, a file that a program makes in a terminal shows immediately.

![The explorer with a menu for a file](images/explorer-menu.webp)

## Make a file or a folder

1. Click **New file** or **New folder** at the top of the explorer.
2. Type a name.
3. Press <kbd>Enter</kbd>.

You can type a path, such as `docs/images/map.png`. outpost makes the folders that are missing.

To make a file in a specified folder, right-click the folder and select **New file**.

## Rename, move and delete

| Task | What to do |
| --- | --- |
| Rename an item | Right-click it and select **Rename**. |
| Move an item | Drag it to a folder. |
| Move an item with the menu | Right-click it and select **Cut**. Then right-click the folder and select **Paste**. |
| Copy the path | Right-click the item and select **Copy path** or **Copy relative path**. |
| Copy files from your computer | Drag them from your file manager to the explorer. |
| Delete an item | Right-click it and select **Delete**. |

> [!CAUTION]
> **Delete** removes the item from the disk. It does not go to a trash folder.

If a file with the same name is in the folder, outpost asks you to select **Overwrite** or **Skip**.

You cannot rename, move or delete a file that has changes that you did not save. Save the file first.

## Work with more than one item

1. Click **More** (the three dots) at the top of the explorer.
2. Select **Select files**.
3. Click each file.
4. Use the buttons above the list to cut the files, copy their paths or delete them.

To stop, select **Select files** again.

## Change what the explorer shows

Click **More** (the three dots) at the top of the explorer:

| Item | What it does |
| --- | --- |
| **Filter files** | Shows only the names that contain your text |
| **Refresh** | Reads the folders again |
| **Collapse folders** | Closes all folders |
| **Show hidden files** | Shows names that start with a dot |
| **Show ignored files** | Shows files that `.gitignore` excludes |
| **Sort folders first** | Puts the folders before the files |

> [!NOTE]
> Use **Refresh** on a network disk, such as NFS. Such a disk does not tell outpost about changes.

## Read the colors and marks

| Mark | What it means |
| --- | --- |
| `U` and a blue name | The file is new and not in Git |
| `M` and an orange name | The file has changes |
| Dot on a folder | A file in the folder has changes |
| Eye | An agent read the file |
| Pen | An agent changed the file |

The marks of agents go away after 15 minutes.

![The explorer with marks from an agent](images/agent-marks.webp)

## Open a second explorer

To see two folders at the same time, right-click a folder and select **Open in New Explorer**. The new explorer opens as a tab in the dock.

To see the files of a different workspace, see [Copy files between hosts](remote.md#copy-files-between-hosts).

## Follow a code tour

A tour shows you the code one step at a time. The tours are `.json` files in the folder `.tours`. outpost reads the format of CodeTour.

1. Click **Tours** in the activity bar.
2. Click a tour.
3. Click **Next** to go to the next step.

![A step of a tour and the line that it tells you about](images/tour.webp)
