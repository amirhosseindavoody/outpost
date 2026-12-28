# Explorer

The explorer shows the workspace's files on the daemon's host. There is always one in the sidebar, and more can open in the dock as blocks, including explorers for other hosts.

![The explorer with Git colors and agent marks](../images/explorer-agent-marks.png)

## The sidebar explorer

- **Header buttons**: new file, new folder, and "…" for the rest: filter files, refresh, collapse folders, paste (while something is cut), show hidden files (names starting with a dot), show ignored files (matched by `.gitignore`), folders first, and select several files.
- **Filter files** (in "…") opens a box that narrows the tree as you type.
- **Contents**: for a Markdown file, the list of its headings; a click moves the caret there.
- **Rows** show a file-type icon, the name in its Git color (blue for untracked, orange for modified), a status letter (`U`, `M`…), and a dot on folders with changes inside.
- **It keeps itself up to date**: files and folders that anything makes, moves or deletes (an agent, a terminal, a Git checkout) show within a moment. **Refresh** is for file systems that report no changes, such as NFS, and for folders `.gitignore` leaves out. See [the folder watch](../behavior/files-and-saving.md#changes-made-outside-outpost).
- **Package sections** appear below the tree: view blocks a package places in the sidebar, each with a fold button. They redraw whenever their block pushes a view.

## Opening files

One click opens a preview tab; Enter, a double click or an edit keeps it. Files open in the viewer the [opener registry](../concepts/openers.md) picks.

## Changing files

- Right-click a file or folder for **Open With**, **Open in New Explorer**, **Copy to <other workspace>**, **New file**, **New folder**, **Rename**, **Cut**, **Paste**, **Copy path**, **Copy relative path**, **Mention in Agent Session** and **Delete**.
- With several selected, a bar above the tree offers cut, copy path, copy relative path, rename (one item) and delete.
- **Cut** then **Paste** moves items; `Escape` cancels a cut. A name clash asks **Overwrite** or **Skip**.
- Dragging an item onto a folder moves it there. Files dropped from your file manager are copied to the workspace's host.
- **Reveal active file** (palette) opens the active file's folder and selects it.

The rules (no overwrites, no `..`, unsaved files protected) are in [files and saving](../behavior/files-and-saving.md#explorer-operations).

## Agent marks

The explorer shows what agent sessions did in the last 15 minutes:

| Mark | Meaning |
| --- | --- |
| Eye beside a file | A session read it. |
| Pen beside a file | A session edited it. |
| Working badge on a folder | A running session touched files in it. |
| Blocked badge on a folder | That session is waiting for approval. |

The marks fade over the 15 minutes. **Mention in Agent Session** adds `@path` for the selected files to a session's prompt and shows the session. The window also tells the daemon what is selected, so an agent can ask (`outpost block call files selection`).

## Explorer blocks

**Open a new explorer** (palette) or **Open in New Explorer** (on a folder) opens an explorer in the dock, with its own path bar to move up, a button to reveal the active file, and refresh.

**Open another workspace beside this one** opens an explorer for another saved workspace, marked with its host. Click a text file there to read it; right-click an entry to copy it into your workspace, or drag it onto the other explorer to copy it into the folder under the pointer.

![Explorers for two hosts side by side](../images/dock-explorer-host.png)
