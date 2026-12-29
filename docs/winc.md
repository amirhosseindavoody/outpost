# Outpost and Winc, compared

Winc read at commit `aed4f07` (its README, 228 lines, and its source). Outpost was read at `8c9a986`, and rows change here as features land. Status comes from reading the code and docs, not from a side-by-side run, unless a row says so. Winc is GPL-3.0-or-later and outpost is MIT, so outpost takes ideas only: no Winc code, language files, icons or strings.

**Status words:** *has* it, has *part* of it, *lacks* it. "Out of reach" says what it would take.

## Design choices

| Winc's choice | Take? | Why, and what it means in outpost |
| --- | --- | --- |
| Watch folders on the machine that holds them, batch the changes, and ask for a rescan when notices are lost | **Take, first** | Done. The daemon sits beside the files, so it watches them and pushes changes on the event stream. The tree, Source Control and open files follow it. See [the folder watch](behavior/files-and-saving.md#changes-made-outside-outpost). |
| One search engine for every kind of search: a shared walker, several threads, a budget shared between them | **Take** | Done. Outpost walked the whole tree for each Quick Open keystroke and stopped after 20,000 entries or 16 MiB of text. Now every file is looked at, on several threads, from one list. |
| `xtask bench`: startup, memory, scrolling and typing measured against numbers written down, failing when one is over | **Take** | Done, in CI: the daemon with `cargo xtask bench`, the window with `scripts/measure-window.py`. |
| Logic with no interface in it: the editor, Vim, key table and search are separate from the window and tested alone | **Take, as we go** | Under way. New features have modules of their own with a plain interface, such as `src/vim/`, `src/run/` and `src/updates/`, and each one that touched `App.tsx` moved its part out: 5,409 lines became 4,843. |
| A limit of 1,500 lines per source file, checked by a tool | **Take, as a ratchet** | Done, in CI. Files over the limit today may only shrink; new ones may not cross it. |
| Optional modules: Git, terminal, SSH, language servers and plugins can be off, and then do nothing | **Take** | Done. One module table that the activity bar, palette, keys and daemon all read, so an unused part costs nothing and shows nothing. |
| Languages and run configurations as data files | **Take** | Done. A package adds a language with its colors and server, and run configurations are in `.outpost/commands.json`. |
| Files opened only through one layer, enforced by the linter | **Take in part** | Done. The daemon already checked paths through one workspace handle. Now `crates/outpostd/clippy.toml` refuses code that writes by path elsewhere, but in the modules that keep outpost's own files, which say so. |
| Its own CPU-drawn toolkit | Leave | Outpost draws with Native Shell's native widgets. Replacing that is a new application. |
| 19 crates | Leave | Outpost's Rust is about 53,000 lines against Winc's 695,000. Three crates with clear modules are enough. |
| Remote paths disguised as local ones | Leave | Outpost's daemon already owns files on the host, so nothing needs disguising. |
| A helper process per terminal | Leave | The daemon already owns terminals and keeps them alive. |
| A separate plugin system | Leave | Packages of blocks do this already. Winc's other pieces (themes, ZIP, updates) went into them. |

## Features in Winc's README

| # | Area | Winc has | Outpost | Evidence, and what is missing |
| --- | --- | --- | --- | --- |
| 1 | Editing | Multiple cursors | has | Editor and palette commands |
| 2 | Editing | Find and replace | has | Case, word, regex, selection, one-by-one review |
| 3 | Editing | Split panes | has | Dock groups |
| 4 | Editing | Native input methods | has | Native Shell's editor; not tested by hand here |
| 5 | Editing | Smooth scrolling in gigabyte files | has | In tabs, with line numbers, colors and find both ways |
| 6 | Editing | Color picker on colors in code | has | A square before each color opens it |
| 7 | Editing | Vim mode in the editor | has | `editor.vim`; see [Vim keys](ui/vim.md) for what is left out |
| 8 | Editing | Vim keys in previews, file tree and Git log | has | Moving, opening and the tree's filter |
| 9 | Syntax | Highlighting for common languages | has | 55 or so built into Native Shell; Winc lists about 110 |
| 10 | Syntax | Go to definition and usages with no language server | has | By name, among the files of the same language |
| 11 | LSP | Completions | has | |
| 12 | LSP | Hover | has | |
| 13 | LSP | Diagnostics | has | |
| 14 | LSP | Inlay hints | has | `editor.inlayHints` turns them off |
| 15 | LSP | Go to definition | has | |
| 16 | LSP | Find references | has | |
| 17 | LSP | Rename | has | |
| 18 | LSP | Code actions | has | |
| 19 | LSP | Server picked per project, with a confirmation | has | `lsp.select` in the workspace settings, 19 more servers known by name |
| 20 | LSP | Server from the project's own environment | has | `"environment"` in `lsp.select` |
| 21 | LSP | Allowed commands on save | has | `commandsOnSave` in the daemon config, with organize imports and fixes on save |
| 22 | Formatting | rustfmt, Prettier, Black, Ruff, gofmt and others | has | Those and clang-format, shfmt, StyLua, Taplo, zig and terraform; `editor.formatters` picks one |
| 23 | Preview | Markdown edited in the preview | has | The pencil on a preview |
| 24 | Preview | Outline | has | Contents list |
| 25 | Preview | Math | has | |
| 26 | Preview | Mermaid | has | |
| 27 | Preview | Images | has | |
| 28 | Preview | SVG | has | |
| 29 | Preview | PDF | has | Drawn on the workspace's host by poppler |
| 30 | Preview | LaTeX | has | Typeset on the workspace's host when you save, with the errors |
| 31 | Preview | Word documents | has | `.docx`: the text, tables, pictures and footnotes, not the page layout |
| 32 | Preview | Spreadsheets | has | CSV, TSV, Excel and OpenDocument |
| 33 | Preview | Source one click away | has | |
| 34 | Preview | Zoom, pan and fit for images, SVG and PDF | has | |
| 35 | Git | Several repositories in one folder | has | Up to four folders down, submodules included |
| 36 | Git | Worktrees | has | |
| 37 | Git | Side-by-side diffs with changed words | has | |
| 38 | Git | All uncommitted changes in one tab | has | Also one commit, or a commit and the working tree |
| 39 | Git | Staging area | has | |
| 40 | Git | Checkbox commits | has | `git.commitWith` |
| 41 | Git | Hunk staging | has | |
| 42 | Git | Push | has | |
| 43 | Git | Commit graph | has | |
| 44 | Git | Branch tree | has | Local, remotes and tags; also a switcher in the status bar |
| 45 | Git | Compare a commit with the working tree | has | |
| 46 | Git | Blame | has | Status bar, and a column beside the text |
| 47 | Project | File tree | has | Follows changes on disk by itself |
| 48 | Project | Quick Open | has | Up to 1,000,000 files |
| 49 | Project | Search that follows ignore files and `files.exclude` | has | `files.exclude` in the workspace settings |
| 50 | Project | Search in the sidebar or a dialog | has | One search, moved between the two |
| 51 | Project | Results as a list or a tree | has | |
| 52 | Terminal | Split panes | has | |
| 53 | Terminal | Tab groups | has | Up to four in the panel; the dock's own groups as well |
| 54 | Terminal | Its own light or dark theme | has | "…", Colors |
| 55 | Terminal | Project's Python environment | has | `.venv`, pipenv, poetry, mise, direnv |
| 56 | Terminal | Saved run configurations | has | `.outpost/commands.json`, with a form, a folder and environment variables |
| 57 | Terminal | Run the current Python or shell file | has | The ▷ button above the text, or the palette |
| 58 | Remote | Linux hosts over SSH | has | Edit, search, format, Git, terminals |
| 59 | Remote | macOS hosts | has | Tested on GitHub's Macs, not from another computer yet |
| 60 | Remote | Windows hosts | has | With Windows' own OpenSSH server; tried on a Windows Server 2025, connecting to itself |
| 61 | Remote | WSL folders from Windows | has | `wsl:<distribution>:<path>`, no SSH server needed |
| 62 | Plugins | Commands | has | Packages |
| 63 | Plugins | Themes | has | A package lists theme files |
| 64 | Plugins | Languages | has | With rules for its own colors, or a built-in language's |
| 65 | Plugins | Language servers | has | |
| 66 | Plugins | Browse an official list, checked on download | has | `packages/official.json`, checked by SHA-256 |
| 67 | Plugins | Install from a Git URL | has | |
| 68 | Plugins | Install from a folder | has | On the workspace's host |
| 69 | Plugins | Install from a ZIP | has | GitHub's source ZIPs too |
| 70 | Plugins | Several plugins in one source | has | `packages/<folder>/`; you tick the ones you want |
| 71 | Plugins | Update checks | has | By the list's versions, or the branch's commit |
| 72 | Interface | Light and dark themes | has | |
| 73 | Interface | Themes from JSON | has | Needs a restart |
| 74 | Interface | English, Simplified and Traditional Chinese | has | And German and Persian |
| 75 | Modules | Turn Git, terminal, SSH, LSP, plugins off | has | Settings, Parts; agents too |
| 76 | Modules | First-launch setup page | has | Theme, language and parts |
| 77 | Updates | Signed updates in the app | part | In the window on all three systems; signatures are checked once you [make a key](building.md#signed-updates-needs-your-key) |
| 78 | Updates | Release notes after an update | has | |
| 79 | Touch | Tap, double-tap, swipe, drag, hold for a menu | has | Tested with simulated fingers, not on a touchscreen |
| 80 | Touch | Windows title bar and edges by touch | has | Windows draws the title bar and edges itself; not tried on a touchscreen |
| 81 | Command line | Open a folder, `file:line:column`, `--wait`, standard input | has | `outpost open`, `outpost show` |
| 82 | Command line | Add a folder to the current window | has | `outpost open <folder>`, or `outpost -a <folder>` |
| 83 | Command line | `file line column` as separate words | has | |
| 93 | Command line | Install the command from the app, on macOS and for the AppImage | has | "Terminal command: Install outpost" in the palette |
| 94 | Command line | Keep the shell's environment on macOS (`--new-instance`) | has | `outpost` opens the window itself, so it always does. Opened from the Finder, the app takes `PATH` from your login shell |
| 84 | Platforms | macOS app | has | From the next release on, for Apple silicon and Intel; built, tested and opened on GitHub's Macs. Unsigned, so macOS asks before the first start |
| 85 | Platforms | Linux app packages (AppImage, deb, rpm, Arch) | has | From the next release on |
| 86 | Platforms | Linux ARM64 | has | From the next release on; built, installed and opened on an ARM64 computer |
| 87 | Platforms | Windows installers (NSIS, MSI) | has | From the next release on; unsigned |
| 88 | Platforms | Windows portable ZIP | has | |
| 89 | Platforms | Portable `data` folder beside the program | has | [Make the folder](building.md#a-portable-copy-on-windows) |
| 90 | Platforms | Windows ARM64 | has | From the next release on; built and its daemon tested on an ARM64 computer |
| 91 | Platforms | Homebrew, winget, Scoop, Arch repository | part | The files to hand in are written with each release; handing them in is yours |
| 92 | Speed | Published startup, memory, scrolling and typing numbers | has | [How fast outpost is](performance.md) |

## Out of reach without you

| Feature | What it would take |
| --- | --- |
| Signed updates and signed Windows installers (77, 87) | A signing certificate in your name, and for updates a private key only you hold. The code around them can be built and tested unsigned. |
| A macOS app people can open without a warning (84) | An Apple Developer account, a paid yearly membership in your name. An unsigned build can be made on GitHub's Mac runners. |
| Homebrew, winget, Scoop, Arch repository (91) | Submissions under your name to other people's repositories. The files to submit can be prepared. |
| Touch (79, 80) | A touchscreen to try it on. Code and simulated touches can be checked, the feel can't. |
