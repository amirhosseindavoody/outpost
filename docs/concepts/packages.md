# Packages

A **package** is a folder whose `outpost.json` lists block kinds, and themes, languages and highlighters, which are data that nothing runs. Each kind becomes part of the [block registry](blocks.md#the-block-registry) as `<package id>/<kind>`, and each block of it runs as its own program on the workspace's host. That program keeps its own state, pushes what it wants to show whenever it likes, answers calls on its methods, and calls other blocks the same way an agent does. Outpost needs no new code to host it.

Packages are the only way to add to outpost. Everything an add-on used to contribute is something a block kind says about itself:

| To add | A kind… |
| --- | --- |
| A pane in the dock | shows a `view` (or runs in a `terminal`). |
| A sidebar section | shows a `view` with `"place": "sidebar"`. The daemon starts one with the workspace. |
| A palette command | has a method with `"palette": "Title"`. |
| A key | has a method with `"key": "mod+shift+n"`. |
| Something that reacts to events | shows `none`, has `"autostart": true`, and `subscribe`s to topics. |
| A viewer for a file type | has `"opens": {"extensions", "globs", "priority"}`. |
| Languages and highlighters | lists `languages` and `highlighters`. A package with nothing to run lists them beside `blocks` instead (see [Data without a program](#data-without-a-program)). |
| Themes | (the package lists `themes`.) |
| A formatter | has the `formatter` role, a `format` method and `formats` (extensions without the dot). See `docs/examples/packages/demo.format`. |
| A language server | has the `language` role, shows `none`, runs the server, and lists the `languages` it serves. |
| A built-in job, such as the explorer behind Reveal in Explorer | lists the [roles](blocks.md#roles) it fills, such as `"roles": ["explorer"]`, and has the methods the role needs. |

## Where packages come from

| Folder | Loads |
| --- | --- |
| `<config dir>/packages/<id>/` on the host | In every trusted workspace. |
| `<workspace>/.outpost/packages/<id>/` | In that workspace, once it is trusted. A workspace package hides a user package with the same id. |

Package blocks run only in trusted workspaces, because their programs run in the workspace's root. The folder's name must be the package's id.

## A manifest

```json
{
  "outpost": 2,
  "id": "dev.outpost.counter",
  "name": "Counter",
  "version": "1.0.0",
  "requires": ["program:python3"],
  "settings": [{ "key": "step", "title": "Step", "type": "text", "default": "1" }],
  "blocks": [
    {
      "kind": "counter",
      "title": "Counter",
      "show": "view",
      "run": ["python3", "${package}/counter.py"],
      "methods": [
        { "name": "increment", "description": "Adds one.", "input_schema": { "type": "object" },
          "palette": "Add one to the counter", "key": "mod+alt+i" }
      ]
    }
  ]
}
```

- `show` is `view` (the block pushes a view that the window draws), `terminal` (its program runs in a terminal in the dock, with `OUTPOST_BLOCK` and, when it opened a file, `OUTPOST_BLOCK_PATH` set) or `none` (a service with no pane that runs in the background).
- `place` is `dock` (the default) or `sidebar`, for a view that shows as a section under the explorer.
- `run` is the program and its arguments; `${package}` is the package's folder. The program also gets `OUTPOST_PACKAGE_DIR` and each setting as `OUTPOST_SETTING_<KEY>` (a switch as `1` or `0`).
- `methods` are what callers can call, with JSON schemas. Every view or service block also has `view` and `close`, which the daemon answers itself, and its kind has `new`. A method with `palette` shows in the command palette, and one with `key` is bound to that key, unless outpost or you already bind it. When a palette method returns a string or `{"text"}`, the text opens in a buffer.
- `autostart` starts one block of the kind with the workspace (a service). A sidebar view always starts with the workspace.
- `opens` makes the kind a viewer: opening a matching file starts a block with `params.path` set, ranked against the built-in viewers by `priority` (the text editor is 0, tables 60, images 70). Open With lists it too.
- `languages` (`id`, `extensions` like `.wgsl`, `filenames`, `mapsTo`) and `highlighters` (`id`, `pattern`, `scope` glob, `color` as a theme token or `#rrggbb`) are data for the editor.
- `settings` (`key`, `title`, `description`, `type` of `text`, `switch` or `secret`, `default`) show as a form under the package in **Settings ▸ Packages**. The program gets them in `start` too, secrets left out.
- `requires` lists `protocol:<n>`, `program:<name>`, `os:<name>` or `client:<feature>` (`view`, `terminal`, `sidebar`, `palette`, `keys`, `opens`, `languages`, `highlighters`, `settings`, `events`, `themes`, `tokens`). A package whose requirements aren't met doesn't run, and Settings greys it out with what is missing.

### Data without a program

A package may leave out `blocks` and list data at the top of its manifest:

```json
{
  "outpost": 2, "id": "me.look", "name": "My look", "version": "1.0.0",
  "themes": ["themes/night.json"],
  "languages": [
    { "id": "ini", "extensions": [".ini"], "filenames": [],
      "tokens": [
        { "match": "[;#].*", "token": "comment" },
        { "match": "^\\[.*\\]", "token": "title" },
        { "match": "^[\\w.]+(?=\\s*=)", "token": "attr" }
      ] }
  ],
  "highlighters": [{ "id": "todo", "pattern": "TODO", "color": "warning" }]
}
```

- `themes` are [theme files](settings.md#themes-and-display-language) inside the package, up to 32 of at most 64 KB. **Select Theme** lists them. Picking one saves it in the window's own themes folder, so it stays when the window opens another host.
- A language's `tokens` color its text when no built-in language fits (`mapsTo` borrows a built-in one's colors instead). Each is a JavaScript pattern and what it colors: `comment`, `keyword`, `string`, `number`, `title`, `attr`, `built` or `deletion`. The leftmost match wins, and of two at one place the rule listed first. `^` and `$` match at line ends, and a pattern may span lines. Files over 512 KB stay plain.

`docs/examples/packages/dev.outpost.counter` and `docs/examples/packages/demo.notes` are complete packages. Copy one into `<config dir>/packages/` (or a workspace's `.outpost/packages/`) to try it: **Open Counter** in the palette starts a counter in the dock, and Demo Notes adds a Notes section to the sidebar, opens `.note` files in its board, and runs a clock in a terminal. `demo.format` formats `.note` and `.txt` files. `demo.tree` is a whole file explorer built only on the public API (`files.list`, `workspace.open`, `file.saved`), and with `{"roles": {"explorer": "demo.tree/tree"}}` it takes over Reveal in Explorer.

## How a block talks

A block's program reads and writes JSON lines on stdin and stdout. What it writes to stderr is kept as its log, and the last lines show in the dock when the program stops.

| From the daemon | Meaning |
| --- | --- |
| `{"type":"start","id","kind","params","root","settings"}` | The first line: the block's id, what `new` was given (`params.path` when it opened a file) and its package's settings, secrets left out. |
| `{"type":"call","req":n,"method","args"}` | Someone called a method. Answer with a `result` for the same `req`. |
| `{"type":"result","req":n,"value"}` or `{…,"error"}` | The answer to a call the block made. |
| `{"type":"event","topic","data","seq"}` | Something happened in the workspace that the block subscribed to. |

| From the block | Meaning |
| --- | --- |
| `{"type":"result","req":n,"value"}` or `{…,"error"}` | The answer to a call on it. |
| `{"type":"view","tree":{…}}` | What to show, at any time. |
| `{"type":"title","title"}`, `{"type":"activity","activity"}` | Its tab title, and `idle`, `working`, `blocked`, `error` or `done`. |
| `{"type":"call","req":n,"target","method","args"}` | Calls a method on any block, such as `files` `list` or `editor:src/main.rs` `selection`. |
| `{"type":"new","req":n,"kind","args"}` | Starts a block. |
| `{"type":"list","req":n}` | The workspace's blocks. |
| `{"type":"batch","req":n,"calls":[{target, method, args}, …]}` | Several calls at once; the result is one `{value}` or `{error}` per call. |
| `{"type":"subscribe","topics":[…]}` | The events to receive from now on, replacing the manifest's `subscribe`. |

### Events

A block hears about the workspace without anyone calling it. List the topics in the kind's `"subscribe"`, or send `subscribe` later: `file.saved` (saved through outpost), `files.changed` (anything on disk, by anyone, while a window or a follower is connected), `selection.changed`, `agent.status`, `agent.touched`, `terminal.activity`, `terminal.exit`, `block.opened`, `block.closed` and `layout.changed`. Scripts and agents follow the same events with `outpost events --topic file.saved,agent.status`.

### The dock

The window serves a `dock` block, so a block can arrange what the user sees: `dock` `list`, `open` (`id`, with `place` `tab`, `right` or `below`, and `beside`), `focus`, `close`, and `swap` (`id`, `into`), which shows a block in another's place. The block that is swapped out keeps running out of sight, and `open` or another swap shows it again.

A block's own calls go through the daemon's socket like any other client's, so a block can do nothing that `outpost block` can't. A call on a block waits 30 seconds for its answer. A program that waits on a call while it reads its stdin on the same thread can't answer calls in the meantime, so run calls on another thread.

## A view

A view is `{"title"?, "items": [...]}`. An item is one of:

| Item | Fields |
| --- | --- |
| `text` | `text`, `style` (`body`, `heading`, `muted`, `code`) |
| `markdown` | `text` |
| `code` | `text`, `language` |
| `list` | `items`: strings or `{label, detail?, method?, args?}` |
| `table` | `columns`, `rows` |
| `tree` | `nodes`: `{label, detail?, icon?, children?, method?, args?}` |
| `input` | `name`, `label?`, `value?`, `placeholder?` |
| `button` | `label`, `method`, `args?`, `primary?` |
| `toolbar` | `items`: buttons |
| `image` | `path` |

A button, or a list or tree row with a `method`, calls that method with its `args` and `inputs`, what the inputs hold by name. The window draws a new view when the block pushes one. Items the window doesn't know are left out.

## Turning packages on and off, installing and settings

**Settings ▸ Packages** lists every package of the host and, once it is trusted, of the workspace. Each can be turned on or off for this workspace; turning one off stops its blocks.

**Browse** shows the official packages. The list is `packages/official.json` in outpost's repository, and each entry names a commit and the SHA-256 of the package's files. Installing one fetches only its folder at that commit, and nothing is installed when the files don't match. `OUTPOST_PACKAGE_LIST`, set for the daemon, names another list: an https URL or a file on the host.

**+** adds packages from elsewhere:

| Source | |
| --- | --- |
| A Git URL (https, ssh or `user@host:path`), with an optional branch or tag | Cloned shallowly, with no submodules and no hooks, in at most 2 minutes. `file:` and `ext:` transports are refused. |
| A folder on the workspace's host | Copied without its `.git`. |
| A ZIP on the workspace's host | Unpacked. One folder around everything, as in GitHub's source ZIPs, is stepped into. Links and paths that leave the archive are refused. |

A source is one package, or several in `packages/<folder>/` (its `packages` folder is a source too). When there are several, you tick the ones to install. An install takes at most 20,000 files and 256 MB.

Outpost asks first. Then the daemon checks the manifest, moves the package into the host's packages folder with a note of where it came from, and turns it on for the current workspace. An id that is already there is refused, unless you update it; a package you put there by hand is never replaced.

An arrow on a package's row says that there is something newer: another version in the official list, or another commit on the branch it was cloned from. Pressing it installs that in its place and keeps the settings; blocks that run stop and start again. A folder or ZIP is updated by installing the new copy.

Remove deletes only packages installed this way, with their settings. Settings are kept on the daemon's host in `package-settings/<id>.json`, readable by the daemon's user only. Secrets are never sent back to the window: the form only shows whether each one is set.

From a terminal: `outpost api packages`, `outpost api offers` (the official list), `outpost api install <source> [<ref>] [--update] [--only <id,id>]` (`official:<id>` and `installed:<id>` are sources too), `outpost api updates`, `outpost api uninstall <id>`, `outpost api enable <id>`, `outpost api disable <id>` and `outpost api settings <id> [json]`.

### Changing an official package

The official packages are folders in `packages/`. After a change, raise the package's `version` and commit, then run `pixi run xtask packages --update`, which lists the new version at that commit, and commit the list. CI runs `cargo xtask packages`, which fails when a package changed and its version didn't. Merge such a change with a merge commit, so that the listed commit stays in the history.

## Limits

At most 32 package blocks run in one workspace. A line is at most 1 MiB, and the daemon keeps a block's last 200 log lines. A package lists at most 32 block kinds of at most 64 methods each, at most 64 settings, and at most 64 token rules a language. The old `extension.json` format is not read: a manifest has `"outpost": 2` and unknown fields are refused.
