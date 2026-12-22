# Extensions

An **extension** is a folder with an `extension.json` manifest and whatever programs it runs. Extensions are declarative: outpost never loads their code into the window. The daemon runs their programs on the workspace host, in the workspace root, and shows what they print.

## Where they come from

| Source | Folder | Loads |
| --- | --- | --- |
| Workspace extension | `<root>/.outpost/extensions/<id>/` | Only once the workspace is trusted. |
| User extension | `extensions/<id>/` in the daemon config folder on the host | In every workspace where it is turned on. |
| Installed from Git | Same as a user extension | **Settings ▸ Extensions ▸ Install from Git** clones it on the host (shallow, no submodules, no hooks) after you confirm. |

Turning an extension on or off is stored per workspace. **Settings ▸ Extensions** lists them, reloads the list and shows each one's settings.

![The extensions list in Settings](../images/settings-extensions.png)

## What an extension can add

`contributes` in the manifest lists any of these:

| Contribution | What it does |
| --- | --- |
| `commands` | Palette entries that run a program and show its output in a buffer, in a terminal, or not at all. |
| `keybindings` | Keys for those commands. A key outpost or you already use is never given to an extension. |
| `highlighters` | Regular expressions that color text in the editor, for files matching a scope. |
| `sidebar` | A section in the Explorer sidebar filled from a program's output. |
| `languages` | Language ids for file extensions and names, optionally mapped to a built-in language. |
| `blocks` | Views in the dock: a `form` block drawn from JSON its program prints (text, lists, tables, inputs, images and buttons that call its methods), or a `tui` block that runs its program in a terminal tab. |
| `openers` | Rules that open files with given extensions or names in one of its blocks. |
| `settings` | Text, switch or secret settings, edited under its row in Settings and passed to its programs as `OUTPOST_SETTING_<KEY>`. |
| `events` | Handlers the daemon runs when an agent session changes status, a terminal reports a state or exits, or a file is saved. |

A manifest can also list `requires`: a protocol version, a program on the host's `PATH`, an operating system, or a window feature. Settings greys out an extension whose requirements aren't met and says what is missing.

## A small example

```json
{
  "outpost": 1,
  "id": "tools.echo",
  "name": "Echo",
  "version": "1.0.0",
  "description": "Show a short note.",
  "requires": ["program:echo"],
  "contributes": {
    "commands": [{ "id": "note", "title": "Show note", "run": ["echo", "hello"], "output": "buffer" }],
    "keybindings": [{ "key": "mod+shift+e", "command": "note" }],
    "highlighters": [{ "id": "todo", "pattern": "TODO", "scope": "*.rs", "color": "keyword" }]
  }
}
```

`docs/examples/demo.notes` is a complete example with a form block, a tui block and an opener for `.note` files.

![The demo extension's notes board opened on a .note file](../images/extension-form-block.png)

## Where secrets go

An extension's secret settings are stored on the daemon's host, in a file only the daemon's user can read, not in your machine's keychain. The daemon is often a headless remote host, and it is the daemon that runs the extension's programs.

The full manifest format is in the [protocol reference](../PROTOCOL.md). What runs when, and the time and size limits, are in [extension behavior](../behavior/extensions.md).
