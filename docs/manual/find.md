---
title: Find and replace
summary: Find text in one file or in all files, and replace it safely.
---

## Find text in a file

1. Press <kbd>Ctrl+F</kbd>.
2. Type the text.
3. Press <kbd>F3</kbd> to go to the next match.
4. Press <kbd>Shift+F3</kbd> to go to the previous match.

![The find bar above a Python file](images/find.webp "The bar shows the number of matches.")

The buttons in the bar change the search:

| Button | What it does |
| --- | --- |
| `Aa` | Makes a difference between large and small letters |
| `ab` | Finds full words only |
| `.*` | Uses a regular expression |
| **Find in selection** | Finds text only in the selected lines |

Press <kbd>Esc</kbd> to close the bar.

## Replace text in a file

1. Press <kbd>Ctrl+Alt+F</kbd>.
2. Type the text to find.
3. Type the new text in the second box.
4. Click **Replace** to change one match, or click **Replace all**.

To examine each match before you change it, click **Review each match**, or press <kbd>Ctrl+Shift+H</kbd>. Then accept or skip each match.

![The bar that asks about each match](images/replace-review.webp)

With a regular expression, you can use groups. For example, find `(\w+)_m` and replace it with `$1_metres`.

## Find text in all files

1. Press <kbd>Ctrl+Shift+F</kbd>.
2. Type the text.
3. Press <kbd>Enter</kbd>.
4. Click a result to open the file at that line.

![The search view with results in five files](images/search.webp)

To search only some files, click **Choose which files to search** (the three dots). Then type a pattern:

| Box | Example | What it does |
| --- | --- | --- |
| Files to include | `*.py, docs/**` | Searches only these files |
| Files to exclude | `*.test.py` | Does not search these files |

outpost does not search files that `.gitignore` excludes. To search them also, set **Skip ignored files** to off.

You can show the results in two ways. Click **Show the results as a tree** to put them below their folders.

You can also move the search to the center of the window. Click **Move the search to a dialog**.

> [!NOTE]
> One search shows 500 results as a maximum. It does not look in files that are larger than 16 MiB. The results tell you when this occurs.

## Replace text in all files

1. Press <kbd>Ctrl+Shift+R</kbd>.
2. Type the text to find and press <kbd>Enter</kbd>.
3. Type the new text in the second box.
4. Click **Preview**.
5. Read the changes in the new tab.
6. Click **Apply**.

![A preview of the changes in five files](images/replace-preview.webp "The preview shows each change before outpost writes it.")

If one file cannot change, outpost changes no files. Thus the workspace does not stay in a half-changed condition.

## Keep files out of the search

To keep files out of the search, the palette and the explorer, add this to `.outpost/settings.json` in the workspace:

```json
{
  "files": { "exclude": ["*.snap", "fixtures/large"] }
}
```
