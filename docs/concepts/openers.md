# Openers and viewers

Every way of opening a file goes through one **opener registry**: a click in the explorer, Quick Open, a path in a terminal, a search result, `outpost open`, or a file an agent touched. The registry decides how to show the file, so a CSV opens as a table wherever you open it from.

## How the opener is chosen

Before it opens a file, the app asks the daemon what the file is (`fs_stat`): its size, and its kind sniffed from the first 4 KiB, so the bytes win over the name. Each opener says which files it takes, by extension, name pattern, kind and size. When several match:

1. A setting wins: `"openers": { "*.csv": "dev.outpost.table" }` in your `client.json`, then in the workspace's `.outpost/settings.json`.
2. Otherwise the opener with the highest priority wins.

**Open With…** in a tab's or a file's menu lists every opener that matches, so you can always switch to another view of the same file.

## Built-in openers

| Opener | Id for the `openers` setting | Takes | Priority |
| --- | --- | --- | --- |
| Archive | `dev.outpost.archive` | zip (and `.jar`, `.whl`, `.apk`, `.vsix`, `.nupkg`, `.epub`), `.tar`, `.tar.gz`, `.tgz` | 70 |
| Image | `dev.outpost.image` | files whose bytes are an image (PNG, JPEG, GIF, WebP, SVG…) | 70 |
| Table | `dev.outpost.table` | `.csv`, `.tsv`, `.tab`, `.psv` | 60 |
| Colored output | `dev.outpost.ansi` | text that holds terminal color codes, such as a build log | 55 |
| Large file view | `dev.outpost.large` | text over 1 MiB | 50 |
| Text editor | `dev.outpost.editor` | text up to 1 MiB | 0 |
| Markdown preview | `dev.outpost.markdown` | `.md`, `.markdown`, `.mdx` (as an Open With choice; it opens the preview block, also reachable from the Markdown tab's own button) | -10 |
| Hex | `dev.outpost.hex` | any file; the default only for binary files no other opener takes | -50 |
| A package kind's `opens` | `pkg:<package>/<kind>` | the extensions and globs it lists, at the priority it sets | set by the package |

| | |
| --- | --- |
| ![A CSV file in the table viewer](../images/viewer-table.png) | ![A PNG in the image viewer](../images/viewer-image.png) |
| ![A binary file in the hex viewer](../images/viewer-hex.png) | ![A zip archive opened as a folder](../images/viewer-archive.png) |

## What each viewer does

- **Table** pages through the file, so a CSV of millions of rows opens at once.
- **Image** draws the picture at its size; a truncated file shows a message instead of a broken image.
- **Hex** shows offsets, bytes and text, a page at a time.
- **Archive** lists members as a tree without extracting anything. A click shows a text member; **Extract** copies one next to the archive, on the host that has it.
- **Colored output** draws ANSI colors and styles and drops other escape codes (cursor moves, titles), so a saved log reads as it did in the terminal.
- **Large file view** keeps the file on disk and edits it in place. See [files and saving](../behavior/files-and-saving.md#large-files).

`docs/fixtures/edge-cases` has files that test how each viewer copes with odd input: a BOM, CRLF, Latin-1, a NUL byte, a picture named `.txt`, a truncated PNG.

## Package openers

A package's block kind can list `opens`, the file extensions or globs it opens; opening such a file starts a block of that kind on it. Those kinds appear in Open With beside the built-in viewers, and with a high enough priority they become the default. See [packages](packages.md).
