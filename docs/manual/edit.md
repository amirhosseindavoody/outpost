---
title: Edit and save files
summary: Edit with many cursors, fold code, save files, and solve a conflict with the file on the disk.
---

## Make a new file

1. Press <kbd>Ctrl+N</kbd>.
2. Type your text.
3. Press <kbd>Ctrl+S</kbd>.
4. Type a path for the file and press <kbd>Enter</kbd>.

You can also make a file in the [explorer](folders.md#make-a-file-or-a-folder).

## Save a file

| Task | What to do |
| --- | --- |
| Save this file | Press <kbd>Ctrl+S</kbd>. |
| Save all files | Press <kbd>Ctrl+Shift+S</kbd>. |
| Save a copy with a new name | Click **More** (the three dots) above the text and select **Save As…**. |
| Save automatically | Set **Auto-save** to on in the settings. |

outpost keeps a copy of changes that you did not save. If the window closes, your changes show again when you open the file. To see all such files, click **More** and select **Recovered drafts**.

outpost can also change a file each time you save it:

| Setting | What it does |
| --- | --- |
| **Format on save** | Formats the code |
| **Trim trailing whitespace** | Removes spaces at the end of each line |
| **Insert final newline** | Adds an empty line at the end of the file |
| **Organize imports on save** | Sorts the imports |
| **Fix problems on save** | Applies the corrections of the language server |

See [Change a setting](settings.md#change-a-setting).

## Use more than one cursor

With more than one cursor, you type the same text in many places at the same time.

![The same word selected in more than one place](images/cursors.webp "Each selected word has a cursor. What you type goes to all of them.")

To add a cursor for each place that has the same word:

1. Put the cursor on the word.
2. Open the command palette.
3. Select **Select next occurrence**.
4. Do step 3 again for each place.

To select all places in one step, use **Select all occurrences**.

To add a cursor on the line above or below, use **Add cursor above** or **Add cursor below**.

To select a column of text, hold <kbd>Alt+Shift</kbd> and drag. On Linux, hold <kbd>Ctrl+Alt</kbd> and drag.

To go back to one cursor, click in the text.

## Change lines

These commands are in the command palette:

| Command | What it does |
| --- | --- |
| **Move line up**, **Move line down** | Moves the line |
| **Duplicate line** | Makes a copy of the line below |
| **Delete line** | Removes the line |
| **Join lines** | Puts the next line at the end of this line |
| **Sort lines ascending** | Sorts the selected lines from A to Z |
| **Toggle line comment** | Makes the line a comment, or makes it code again |
| **Transform to uppercase** | Changes the selected text to large letters |

## Fold code

Folded code shows only its first line. Click the arrow at the left of a line to fold the lines below it. Click the arrow again to open them.

To fold all of the file, use **Fold all** in the command palette. To open it, use **Unfold all**.

## See more in the text

| Command | What it does |
| --- | --- |
| **Toggle word wrap** (<kbd>Alt+Z</kbd>) | Puts long lines on more than one row |
| **Toggle whitespace** | Shows spaces and tabs |
| **Toggle indent guides** | Shows vertical lines for the indentation |
| **Toggle ruler at column 80** | Shows a vertical line at column 80 |
| **Toggle bookmark** | Puts a mark on the line |
| **Next bookmark** | Goes to the next mark |

## Change a color

outpost shows a small square before each color in your code.

1. Click the square.
2. Select a color.

![The color panel above a CSS file](images/color.webp)

## Record a macro

A macro repeats a sequence of editor commands.

1. Select **Start macro recording** in the command palette.
2. Use the commands that you want to record.
3. Select **Stop macro recording**.
4. Select **Play macro** to do the commands again.

A macro can hold 32 commands.

## Change the encoding or the line ending

The status bar shows the encoding and the line ending of the file.

- To read the file with a different encoding, click the encoding and point at **Reopen with**.
- To write the file with a different encoding, click the encoding and point at **Save with**.
- To change the line ending, click `LF` or `CRLF`.

![The menu for the encoding](images/encoding.webp)

outpost can use UTF-8, UTF-16 and Latin-1.

## Solve a conflict with the disk

Sometimes a different program changes a file that you edit. Then a bar shows above the text: **The file changed on disk**.

![The bar tells you that the file changed on the disk](images/disk-conflict.webp)

| Button | What it does |
| --- | --- |
| **Compare** | Shows your text and the file on the disk side by side |
| **Reload disk** | Uses the file on the disk and removes your changes |
| **Keep my edits** | Keeps your text. The next save writes it over the file on the disk. |

If you have no changes, outpost loads the new file automatically.

## Edit a very large file

A file that is larger than 1 MiB opens in the large file view. It shows a part of the file at a time. Thus a file of some gigabytes opens immediately.

You can scroll, find text, go to a line, edit and save. Language servers do not work in this view.

## Use Vim keys

If you know Vim, you can use its keys in the editor.

1. Open the command palette.
2. Select **Vim: Turn Vim keys on or off**.

The status bar shows the mode. outpost has the usual modes, motions, text objects, registers and macros, and commands such as `:w` and `:s`. The page [Vim keys](https://github.com/amirhosseindavoody/outpost/blob/main/docs/ui/vim.md) has the full list.

The shortcuts of outpost have priority. For example, <kbd>Ctrl+F</kbd> opens the find bar.
