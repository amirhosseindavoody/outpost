---
title: View other types of files
summary: Markdown, tables, pictures, PDF, Word, spreadsheets, LaTeX, archives, logs and binary files.
---

outpost selects a view for each type of file. To use a different view, see [Open a file with a different view](open.md#open-a-file-with-a-different-view).

| Type of file | View |
| --- | --- |
| `.md`, `.markdown`, `.mdx` | Text, with a [Markdown page](#read-markdown-as-a-page) |
| `.csv`, `.tsv`, `.psv` | [Table](#read-a-table) |
| `.xlsx`, `.xls`, `.ods` | [Spreadsheet](#read-a-table) |
| PNG, JPEG, GIF, WebP, SVG | [Picture](#look-at-a-picture) |
| `.pdf` | [Pages](#read-a-pdf) |
| `.docx` | [Text of the document](#read-a-word-document) |
| `.tex` | Text, with [LaTeX pages](#read-latex-as-pages) |
| `.zip`, `.jar`, `.tar`, `.tar.gz` | [List of the files](#look-in-an-archive) |
| Logs with terminal colors | [Colored text](#read-a-log-with-colors) |
| Binary files | [Bytes](#look-at-the-bytes-of-a-file) |

## Read Markdown as a page

1. Open a Markdown file.
2. Click **Open Markdown preview to the side** (the two columns) at the right end of the tabs.

![A Markdown file and its page side by side](images/markdown.webp "The page changes as you type.")

Press <kbd>Ctrl+Shift+M</kbd> to go from the text to the page and back.

The page shows tables, lists with boxes, pictures, code with colors, math and Mermaid diagrams. Click a box in a list to set it. Click a link to open the file.

**Contents** in the explorer shows the headings of the file. Click a heading to go there.

### Change the width of the page

Drag the left or the right edge of the page. A small mark shows where each edge is. The page stays in the center of the tab, and each Markdown page uses the same width.

To fill the full tab again, drag the edge to the side of the tab. You can also double-click the edge.

### Look at a picture in the page

Click a picture or a diagram to make it larger. It opens above the window.

- To zoom, press <kbd>Ctrl+=</kbd> or <kbd>Ctrl+-</kbd>. You can also hold <kbd>Ctrl</kbd> and turn the mouse wheel, or use **−** and **+** at the top.
- To move the picture, drag it.
- To close it, press <kbd>Escape</kbd> or click next to it.

A click on a picture that is a link opens the link. If the link goes to a picture, the picture becomes larger.

### Write in the page

1. Click **Edit here** (the pencil) at the top right of the page.
2. Type in the page.
3. Click **Back to reading** (the eye) when you complete your work.

Each change goes to the file. The marks of a word, such as `**`, show when the cursor is on the word.

### Paste a picture

Copy a picture or a screenshot. Then press <kbd>Ctrl+V</kbd> in a Markdown file. outpost saves the picture in the same folder and adds a link to it.

## Read a table

A `.csv` file opens as a table with 200 rows on each page. Use the arrows in the bar to go to the next page. A table can have millions of rows.

![A table with the data of a tide gauge](images/table.webp)

A spreadsheet looks almost the same. The tabs at the bottom show the sheets.

![A spreadsheet with two sheets](images/spreadsheet.webp)

> [!NOTE]
> A spreadsheet shows the last values that were calculated. You cannot edit it here.

## Look at a picture

![A picture in the picture view](images/picture.webp)

- To zoom, hold <kbd>Ctrl</kbd> and turn the mouse wheel. You can also use **−** and **+** in the bar.
- To move the picture, drag it.
- To change between the full size and a size that fits, click the percentage in the bar.

## Read a PDF

The pages show one below the other. The bar shows the page number. You can zoom in the same way as in a picture.

![A PDF with the rules of the harbour](images/pdf.webp)

> [!NOTE]
> The host must have the program `poppler`. On Debian and Ubuntu, install it with `sudo apt install poppler-utils`.

## Read a Word document

outpost shows the text of a `.docx` file with its headings, lists, tables and pictures. It does not show the layout of the pages.

![The text of a Word document](images/word.webp)

## Read LaTeX as pages

1. Open a `.tex` file.
2. Press <kbd>Ctrl+Shift+M</kbd>.

outpost makes the pages again each time you save. If there is an error, it shows below the pages. Click the error to go to its line.

The host must have `tectonic`, `latexmk` or `pdflatex`. The workspace must be [trusted](workspaces.md#trust-a-workspace).

## Look in an archive

An archive shows its files as folders. outpost does not unpack it.

![The files in a zip archive](images/archive.webp)

- Click a text file to read it.
- To copy a file to the folder of the archive, right-click it and select **Extract next to the archive**.

## Read a log with colors

A log file can have the color codes of a terminal. outpost shows the colors and removes the codes.

![A log file with colors](images/log.webp)

## Look at the bytes of a file

A file with unknown data opens as bytes. The left column shows the position. The right column shows the bytes that are text. To go to a position, type it in **Go to offset**.

![The bytes of a binary file](images/hex.webp)
