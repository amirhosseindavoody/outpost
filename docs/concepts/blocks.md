# Blocks and the dock

A **block** is any unit of the workspace that can be shown and driven. A file in the editor is a block; so are an explorer, a terminal, an agent session, a diff, the settings form, a table viewer and a package's view. Treating them all the same way is what lets every one of them open as a tab, split, move between groups, and be driven by a script.

There is one registry of blocks. The daemon serves terminals, agent sessions, the workspace's files and the workspace itself; an open window adds the blocks only it can answer for, such as a file in the editor or a table viewer, and reports them to the daemon. Scripts and agents see both kinds in one list and call them the same way.

## In the window: dock blocks

Everything in the [dock](#the-dock) has a dock id inside the window, and a block id that scripts and agents use:

| Dock id | Block id | Block |
| --- | --- | --- |
| a workspace path, such as `src/main.rs` | `editor:src/main.rs`, or the viewer's kind (`table:`, `image:`, `hex:`, `ansi:`, `archive:`, `pdf:`, `word:`, `sheet:`, `large:`) | A file, shown by the opener the [opener registry](openers.md) picks. |
| `untitled:<n>` | `editor:untitled:<n>` | An untitled buffer. |
| `block:settings` | `settings` | The settings form. |
| `block:changes:<key>` | `changes` | Every changed file of a comparison: `all`, `staged`, `unstaged`, `commit:<sha>` or `against:<sha>`. |
| `block:history` | `history` | Git history. |
| `block:replace` | `replace` | The replace-in-files preview. |
| `block:diff:<key>` | `diff:<key>` | A diff of one file. |
| `block:agent:<session>` | `agent:<session>` | An agent session. |
| `block:files:<n>` | `explorer:<n>` | An explorer opened in the dock, or another host's explorer. |
| `block:terminal:<pty>` | `terminal:<pty>` | A terminal moved from the terminal panel into the dock. |
| `block:activity` | `activity` | The activity list. |
| `block:ports` | `ports` | The listening ports list. |
| `block:pkg:<package>/<kind>:<n>` | `<package>/<kind>:<n>` | A [package](packages.md)'s view block. |

A kind with one instance (settings, history) has no key; a kind with many has one.

## The block registry

The registry describes the workspace as typed blocks with methods, so that a script or an agent can drive it. Blocks served by the daemon work without a window; the window's blocks are listed while a window shows them, and calls on them go to that window:

| Block id | Kind | Some of its methods |
| --- | --- | --- |
| `terminal:<pty>` | `terminal` | `send`, `snapshot`, `read`, `format`, `close` |
| `agent:<session>` | `agent` | `prompt`, `transcript`, `status`, `answer`, `cancel`, `close` |
| `files` | `files` | `list`, `stat`, `read`, `selection`, `touched` |
| `workspace` | `workspace` | `open`, `run`, `show`, `prompts` |
| `lsp` | `lsp` | `status`, `control` (start, stop or restart a server), `logs` |
| `<package>/<kind>:<n>` | a [package](packages.md)'s kind | `view`, `close` and the methods its manifest declares |
| `editor:<path>` (window) | `editor` | `describe`, `focus`, `close`, `text`, `selection`, `goto`, `save` |
| `table:<path>`, `image:`, `hex:`, `ansi:`, `archive:`, `pdf:`, `word:`, `sheet:`, `large:` (window) | the viewer's kind | `describe`, `focus`, `close` |
| `explorer` (the sidebar's tree) and `explorer:<n>` (window) | `explorer` | `describe`, `focus`, `close`, `reveal`, `selection` |
| `preview:<path>`, `diff:<key>`, `changes:<key>`, `settings`, `history`, `replace`, `activity`, `ports` (window) | the same name | `describe`, `focus`, `close` |

Each method has a description and JSON Schemas for its input and output, and the daemon checks the input before it runs the method. Each block reports an **activity** when it knows one: `idle`, `working`, `blocked`, `error` or `done`.

```sh
outpost api list                     # every kind and its methods
outpost block list                   # the blocks open now
outpost block new terminal --beside  # a terminal next to the caller's own block
outpost block call terminal:3 snapshot '{"lines":40}' --raw
outpost block wait agent:7 --for done,blocked
```

`outpost block list --json`, `api describe <kind>` and the rest are in the [agent guide](../agents/SKILL.md). Exact method lists come from `outpost api list`, which always matches the running daemon.

## Roles

A **role** is a job that built-in features hand to whichever kind fills it, so a package can take a job over without outpost knowing about it. A kind lists the roles it fills, and a role that features call into names the methods the kind must have:

| Role | Needs | Filled by default by | Used by |
| --- | --- | --- | --- |
| `viewer` | | the editor and the table, image, hex, colored-output and archive viewers | Open With. A package kind with `opens` fills it without listing it. |
| `explorer` | `reveal`, `selection` | the sidebar's tree (`explorer`) | Reveal in Explorer. The example package `demo.tree` is an explorer built on the public API alone. |
| `preview` | | the Markdown preview (`preview:<path>`) | Open Markdown preview, `Ctrl+Shift+M` and Open With ▸ Markdown preview. A package kind gets the file as `params.path`, and can subscribe to `file.saved` to redraw. |
| `formatter` | `format` | (language servers that format) | Format Document and format on save, for the extensions the kind lists in `formats`, before any language server. `format` gets `{"path", "text"}` and answers `{"text"}`. With several, `roles.formatter` picks. |
| `language` | | the `lsp` block, which runs the language servers | A package kind with this role is a language server: it shows `none`, its `run` is the server's command line, and `languages` says what it serves. The `lsp` block starts it beside the configured servers, as `<package>/<kind>`. |
| `agent` | `prompt`, `status` | agent sessions | |
| `terminal` | `send`, `snapshot` | terminals | |

The `roles` setting picks the kind for a role, the client's over the workspace's: `{"roles": {"explorer": "dev.example.tree/tree"}}` makes Reveal in Explorer call that kind's `reveal` (on its running block, or on a new one in the dock) instead of selecting the file in the sidebar. `agent` and `terminal` are for outpost's own kinds; a package can't claim them.

```sh
outpost api roles                 # each role, the methods it needs and the kinds that fill it
outpost api list --role viewer    # only the kinds that fill one role
outpost block call explorer reveal '{"path":"src/main.rs"}'
outpost block call explorer selection
```

## The dock

The dock is the centre of the window. It holds tab groups that split left, right, up and down. Any block can open there, beside files:

- Tabs can be dragged within a group, into another group, or to a group's edge to split it.
- A block that a script opens with `--show` appears in the dock; with `--beside <id>` it opens in a group to the right of that block.
- The window's `dock` block lets a script or a package block do the same: `list`, `open` (as a tab, or split right or below), `focus`, `close`, and `swap`, which shows one block in another's place and keeps the one it replaces running out of sight.
- The dock layout is saved per workspace in the window's state, and a copy is kept on the daemon so a second window on the workspace can start from the same arrangement.

![Settings opened as a tab and dragged into a split beside a file](../images/dock-split.png)

The sidebar, the terminal panel and the status bar are not part of the dock. The terminal panel holds terminals by default; a terminal can move into the dock and back. See [the dock](../ui/dock.md) for the controls.

## Why blocks

Before blocks, each pane was wired by hand and each feature had its own requests. With one registry, a new viewer or a package's view gets tabs, splits, Open With, the palette and scripting for free, and an agent can ask the workspace what it can do with `outpost api list`.
