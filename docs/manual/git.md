---
title: Git
summary: See your changes, make commits, go to a different branch, and solve merge conflicts.
---

Press <kbd>Ctrl+Shift+G</kbd> to show **Source Control**. It follows your repository. If you use `git` in a terminal, the view changes automatically.

![Source control with changes and the commit graph](images/source-control.webp)

## Look at your changes

Click a file in the list to see its changes. The old text is on the left side and the new text is on the right side.

![The changes in one file, side by side](images/diff.webp)

| Button | What it does |
| --- | --- |
| **Previous change**, **Next change** | Goes to a change |
| **Edit the file here** | Lets you change the new text |
| **Show in one column** | Shows the old and the new lines together |
| **Open file** | Opens the file in the editor |

To see all changes in one tab, select **Git: Open all changes** in the command palette.

![All changes in one tab](images/all-changes.webp)

## Make a commit

1. Point at a file in **Changes**.
2. Click **Stage changes** (the plus symbol). The file moves to **Staged**.
3. Do steps 1 and 2 for each file.
4. Type a message in the box at the top.
5. Press <kbd>Enter</kbd>.

To stage only one part of a file, open its changes. Point at the part and click **Stage this change**.

### Select files with check boxes

If you do not use the staging area, you can select files with check boxes:

1. Click **More** (the three dots) at the top of the view.
2. Select **Choose files to commit by ticking them**.
3. Set the box of each file that you want in the commit.
4. Type a message and press <kbd>Enter</kbd>.

## Discard a change

1. Point at a file in **Changes**.
2. Click **Discard changes**.
3. Read the question and click **Revert**.

> [!CAUTION]
> You cannot get a discarded change back.

## Pull and push

The status bar shows two numbers, such as `2↓ 1↑`. The first number is the commits to pull. The second number is the commits to push.

Click the numbers. Then select **Pull** or **Push**.

## Go to a different branch

1. Click the branch in the status bar.
2. Type a part of the name.
3. Press <kbd>Enter</kbd>.

To make a new branch, type a new name and select **Create branch**.

![The list of branches](images/branches.webp)

**Branches** in the view shows all branches as a tree. Click a branch to see only its commits. Right-click it to compare it with your files.

## Look at the history

**Graph** at the bottom of the view shows the commits of all branches. Click a commit to see its files.

| Task | What to do |
| --- | --- |
| See the full history | Click **More** and select **Show history**. |
| See the history of one file | Open the file. Then select **Git: Show file history** in the command palette. |
| See all changes of a commit | Point at the commit and click **Open every file of this commit in one tab**. |
| Compare a commit with your files | Point at the commit and click **Compare this commit with the working tree**. |

![The history of the repository](images/history.webp)

## See who changed a line

The status bar shows who changed the line of the cursor last. Click it to open the commit.

To show this for all lines, select **Git: Show or hide who wrote each line** in the command palette.

![The names of the authors beside the lines](images/blame.webp)

## Solve a merge conflict

When a merge stops, the files with a conflict show in the list.

1. Click a file with a conflict.
2. Click **Current**, **Incoming**, **Both** or **Base** in the bar above the text.
3. Go to the next conflict and do step 2 again.
4. Save the file.
5. Stage the file.
6. Make a commit.

![The merge bar above a conflict](images/conflict.webp)

## Use worktrees

A worktree is a second folder for the same repository, with a different branch. With worktrees, you can work on two branches at the same time.

1. Select **Git: New worktree** in the command palette.
2. Type the name of the branch.
3. If it is a new branch, set **Create new branch**.
4. Type a path for the folder.
5. Click **Create**.

The workspace menu at the top left shows all worktrees. Click a worktree to go to it.

outpost does not remove a worktree that has changes.

## Work with more than one repository

If the workspace has more than one repository, the view shows the name of one repository. Click the name to select a different one. outpost finds repositories up to four folders below the workspace.
