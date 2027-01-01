# Editor and viewers

A file in the dock is shown by the opener the [opener registry](../concepts/openers.md) picks: the text editor for most files, a viewer for tables, images, archives, binaries and colored logs.

## The text editor

![A Python file in the editor, with breadcrumbs above it](../images/ui-window.png)

- **Above the text**: breadcrumbs (folders, then the file). A dot on the tab means the file has changes you haven't saved.
- **"…"** at the right end of the tabs: save, find, format, word wrap, and what you can do with the tab.
- **Gutter**: line numbers and fold arrows. The editor folds by indentation.
- **Editing**: multiple cursors (`Alt+Shift` drag for a column selection, `Ctrl+Alt` drag on Linux), add a cursor above or below, select the next occurrence, toggle comments, move and duplicate lines. Other copies of the selected word are highlighted.
- **Find and replace** in the file (`Ctrl+F`, `Ctrl+Alt+F`), and **Query replace** (`Ctrl+Shift+H`, or **Review each match** in the replace row) to confirm each match.
- **Language features** from the workspace's language servers: errors and warnings, hover, completion, signature help, go to definition (`F12` or `Ctrl+click`), references, implementations, rename (`F2`), code actions (`Ctrl+.`), formatting (`Alt+Shift+F`). See [language servers](../behavior/language-servers.md).
- **Extras**: bookmarks, macros of up to 32 commands, whitespace, indent guides and column rulers, kept per file. The palette has small Emacs and Vim command sets.
- **The right-click menu** has fold and unfold, comment, cursors, find, references, rename, symbols, and back and forward.

When the file changes on disk under unsaved edits, a bar above the text offers **Compare**, **Reload disk** and **Keep my edits**. See [files and saving](../behavior/files-and-saving.md#conflicts).

## Markdown

The Markdown preview is a block of its own, `preview:<path>`, in a tab beside the file's: the columns button on a `.md`, `.markdown` or `.mdx` tab (or **Open Markdown preview to the side**) opens it to the right, and `Ctrl+Shift+M` goes from a file to its preview and back. Either edge of the page drags its width, the same for every preview, and a double click on an edge, or a drag to the side of the tab, fills the tab again. It follows the editor's text as you type, and reads the file from the daemon when the file isn't open. **Open With ▸ Markdown preview** opens only the preview. The [`preview` role](../concepts/blocks.md#roles) can hand the job to a package's block instead. The preview is native, with no browser: GitHub-flavored Markdown with tables, task checkboxes you can tick (they edit the source), alerts, footnotes, highlighted code, KaTeX math, and Mermaid diagrams drawn as images. The pencil at the top right turns the preview into a place to write: the text keeps its headings, bold words, lists and links as they look, the marks beside a word show when the caret reaches them, and every change goes to the file. Pictures, tables, math and diagrams are drawn again when you press the eye. Images from the workspace show too, read from the host that has them: an address starts from the Markdown file's folder, or from the workspace root when it begins with `/`. Pictures on a line of their own and diagrams stand in the middle; a press opens one large over the window, where it zooms and moves like in the image viewer. A picture inside a link follows the link, unless the link leads to a picture, which opens large. An image that can't be shown leaves its alt text. Links to workspace files open them; web links open in your browser. **Contents** in the explorer lists the file's headings and follows the caret.

**Paste an image** (`Ctrl+V` with a screenshot or a copied image on the clipboard) into a Markdown file and outpost saves it in the file's folder, as `image.png`, `image-1.png` and so on, and puts a link to it at the caret. In a workspace on another host the image is saved there. If the clipboard also holds text, the text is pasted as usual. The large file view doesn't take images.

## Viewers

Every viewer has a bar with what the file is (rows and columns, pixel size, bytes), arrows for the previous and next page, and a button to open the file another way.

| Viewer | |
| --- | --- |
| ![Table viewer](../images/viewer-table.png) | **Table**: CSV, TSV and similar files, 200 rows a page, with a row number column. Pages through files of any size. |
| ![Image viewer](../images/viewer-image.png) | **Image**: PNG, JPEG, GIF, WebP and SVG fitted to the pane. `Ctrl` with the wheel, or a pinch, zooms at the pointer; the wheel or a drag moves. The bar has **−**, the scale and **+**; click the scale to switch between fitted and actual size. |
| | **PDF**: the pages under one another, with the page you are on, buttons to the one before and after, and the image viewer's zoom. |
| | **LaTeX preview**: the pages of a `.tex` file beside its source. `Ctrl+Shift+M` or the columns button opens it, and saving typesets again. The first error shows below the pages; press it to go to its line. |
| | **Word document**: the text of a `.docx` with headings, lists, tables, links and pictures. |
| | **Spreadsheet**: Excel and OpenDocument files like the table viewer, with the file's sheets in the bar. |
| ![Hex viewer](../images/viewer-hex.png) | **Hex**: offsets, bytes and printable text, a page at a time, with **Go to offset**. |
| ![Archive viewer](../images/viewer-archive.png) | **Archive**: a zip or tar file as a folder tree. Click a text member to read it; **Extract** copies one next to the archive. |
| ![Colored output viewer](../images/viewer-colored-output.png) | **Colored output**: a log with terminal colors, drawn in color with the other escape codes removed. |

## Large files

A file over 1 MiB opens in the **large file view**, in a tab like any other: a stretch of the file at a time as you scroll, with line numbers, colors, go to line, find in both directions, and edits saved in place. See [files and saving](../behavior/files-and-saving.md#large-files).

## Diffs

A diff tab (from Source Control, a commit, a conflict or an agent's change) shows the old and new text side by side or inline. The words beside the path choose what to compare. The buttons on the right step through the changes, edit the file in place, switch between one column and side by side, and open the file; "…" shows the file's history. From Source Control, single hunks can be staged, unstaged or reverted from the diff.

A tab of changes shows every changed file of a comparison under one another: everything not committed (**Git: Open all changes** in the palette), one section of Source Control, one commit, or a commit and the working tree. A file's title folds it. The tab follows the files as they change. A patch over 3 MiB is cut after a whole file, and the files left out are named at the top.

**Git: Show or hide who wrote each line** puts the author and the age of each line beside the text. Lines you have not committed say so, unsaved ones too.

## Package blocks on files

A package's block kind can open files of its own types. The demo notes package (`docs/examples/packages/demo.notes`) opens `.note` files in its notes board, a block that pushes its own view:

![The demo notes board opened on data/todo.note](../images/package-notes-board.png)
