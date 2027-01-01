---
title: Settings files
summary: All settings that you can write in the three settings files.
---

The [settings](settings.md) write to three files. You can also edit the files. They use the JSON format.

| Group | File |
| --- | --- |
| Local | `client.json` in your [settings folder](files.md#files-on-your-computer) |
| Daemon | `config.json` in the [settings folder of the host](files.md#files-on-the-host) |
| Workspace | `.outpost/settings.json` in the workspace |

This is an example of `client.json`:

```json
{
  "editor": { "fontSize": 14, "formatOnSave": true, "rulers": [80, 100] },
  "explorer": { "hiddenPatterns": [".git", "*.pyc"] },
  "keybindings": [
    { "key": "mod+k", "action": "commands", "context": "global" }
  ]
}
```

## Local settings

The column **Workspace** tells you if you can also use the setting in `.outpost/settings.json`.

### Editor

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `editor.fontSize` | `13` | Size of the text, from 8 to 72 | Yes |
| `editor.wordWrap` | `false` | Puts long lines on more than one row | Yes |
| `editor.formatOnSave` | `false` | Formats the file when you save it | Yes |
| `editor.autoSave` | `false` | Saves the file automatically | Yes |
| `editor.trimTrailingWhitespace` | `false` | Removes spaces at the end of lines | Yes |
| `editor.insertFinalNewline` | `false` | Adds an empty line at the end of the file | Yes |
| `editor.showWhitespaces` | `false` | Shows spaces and tabs | Yes |
| `editor.indentGuides` | `true` | Shows vertical lines for the indentation | Yes |
| `editor.rulers` | `[]` | Shows vertical lines at these columns | Yes |
| `editor.inlayHints` | `true` | Shows types and parameter names beside the code | Yes |
| `editor.codeActionsOnSave` | `[]` | Runs these actions when you save, such as `source.organizeImports` | Yes |
| `editor.formatters` | `{}` | Selects a [formatter](#formatters) for a type of file | Yes |
| `editor.colorSwatches` | `true` | Shows a square before each color | No |
| `editor.vim` | `false` | Sets the Vim keys to on | No |

### Terminal, explorer and Git

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `terminal.fontSize` | Same as the editor | Size of the text, from 8 to 72 | Yes |
| `terminal.theme` | Same as the window | `light` or `dark` colors for terminals only | No |
| `explorer.hiddenPatterns` | `[".git"]` | Names that the explorer does not show | Yes |
| `git.commitWith` | `staged` | `ticked` shows a check box beside each file | No |
| `search.view` | `sidebar` | `dialog` shows the search in the center of the window | No |
| `search.results` | `list` | `tree` shows the results below their folders | No |

### Window

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `appearance.animation` | `snappy` | `natural` or `off` | No |
| `appearance.panes` | `comfortable` | `compact` removes the space around the groups | No |
| `appearance.smoothScrolling` | `false` | The content moves smoothly when you turn the mouse wheel. On Linux, it moves smoothly without this | No |
| `appearance.uiZoom` | `100` | Size of the full window in percent, from 80 to 200 | No |
| `appearance.contentZoom` | `100` | Size of the content in percent: the editor, the Markdown page and the terminals, from 80 to 200 | No |
| `appearance.previewWidth` | | Width of a Markdown page, 240 or more. Without this, the page fills its tab | No |
| `theme` | `light` | Name of the theme | No |
| `locale` | `auto` | Language of the window: `en`, `de`, `fa`, `zh-Hans` or `zh-Hant` | No |
| `notifications.agents` | `true` | Shows a notification when an agent asks for permission | No |
| `updates.check` | `true` | Looks for a new version each day | No |
| `modules` | `{}` | Sets [parts](#parts) to off | No |
| `keybindings` | `[]` | Your [shortcuts](#shortcuts) | No |

### Files

| Setting | What it does | Workspace |
| --- | --- | --- |
| `openers` | Selects a [view](#openers) for a type of file | Yes |
| `roles` | Selects the package that does a job of outpost, such as the explorer | Yes |
| `files.associations` | Selects a language for a type of file, such as `{"*.inc": "php"}` | Yes |

## Formatters

The name of the setting is the end of the file name. The value is a formatter, `server` for the language server, or `off`.

```json
{
  "editor": { "formatters": { "py": "black", "md": "off" } }
}
```

The formatters are `prettier`, `black`, `ruff`, `gofmt`, `rustfmt`, `clang-format`, `shfmt`, `stylua`, `taplo`, `zig` and `terraform`.

## Openers

```json
{
  "openers": { "*.csv": "dev.outpost.editor" }
}
```

| View | Name for `openers` |
| --- | --- |
| Text editor | `dev.outpost.editor` |
| Table | `dev.outpost.table` |
| Spreadsheet | `dev.outpost.sheet` |
| Picture | `dev.outpost.image` |
| PDF | `dev.outpost.pdf` |
| Word document | `dev.outpost.word` |
| Markdown page | `dev.outpost.markdown` |
| LaTeX pages | `dev.outpost.latex` |
| Archive | `dev.outpost.archive` |
| Log with colors | `dev.outpost.ansi` |
| Large file | `dev.outpost.large` |
| Bytes | `dev.outpost.hex` |

## Shortcuts

Each item in `keybindings` has three values:

| Value | What it is |
| --- | --- |
| `key` | The keys, such as `mod+shift+k`. `mod` is Ctrl on Linux and Windows, and Cmd on macOS. |
| `action` | The name of the action. See [Shortcuts](shortcuts.md). `null` removes the function of the keys. |
| `context` | `global`, `editor` or `terminal` |

## Parts

```json
{
  "modules": { "agents": false }
}
```

The parts are `git`, `terminal`, `agents`, `ssh`, `lsp` and `packages`.

## Daemon settings

These settings are in `config.json` on the host. A workspace cannot change them, because they start programs.

| Setting | What it does |
| --- | --- |
| `terminal.shell` | The program for new terminals |
| `terminal.args` | The arguments for this program |
| `agents` | The list of [agents](#agents) |
| `lsp.servers` | The list of [language servers](#language-servers) |
| `modules` | Sets `lsp` or `packages` to off for all windows |

After you edit the file, run `outpost reload`.

### Agents

```json
{
  "agents": [
    { "name": "Claude Code", "command": "claude", "backend": "claude" },
    { "name": "My agent", "command": "my-agent", "args": ["--acp"], "backend": "acp" }
  ]
}
```

| Value | What it is |
| --- | --- |
| `name` | The name in the list |
| `command` | The program of the agent |
| `args` | The arguments of the program |
| `backend` | `acp`, `claude`, `codex` or `cursor` |
| `models` | The names of the models that you can select |

> [!NOTE]
> If you write this list, it replaces the list of outpost. Add each agent that you use.

### Language servers

```json
{
  "lsp": {
    "servers": [
      { "name": "ruff", "preferPath": true },
      { "name": "ty", "enabled": false },
      { "name": "clangd", "path": "/opt/llvm/bin/clangd" },
      { "name": "rust-analyzer" },
      { "name": "tombi" },
      { "name": "json" }
    ]
  }
}
```

| Value | What it does |
| --- | --- |
| `enabled` | `false` does not start the server |
| `path` | Uses your copy of the server |
| `preferPath` | `true` uses the copy that the host finds first |
| `timeout_ms` | The maximum time for an answer, from 100 to 120000 milliseconds |
| `commandsOnSave` | The commands of the server that can run when you save |

> [!NOTE]
> If you write this list, it replaces the list of outpost. Write the name of each server that you use.

## Workspace settings

These settings are only for `.outpost/settings.json`:

| Setting | What it does |
| --- | --- |
| `files.exclude` | Keeps files out of the search, the palette and the explorer |
| `lsp.select` | Selects the language servers for this project |

```json
{
  "files": { "exclude": ["*.snap", "fixtures/large"] },
  "lsp": {
    "select": {
      "python": ["ruff", "pyright"],
      "typescript": "environment"
    }
  }
}
```

The value `environment` uses the server that the project has in `node_modules` or in its Python environment. outpost asks you before it starts a server that a project selects.

## Saved commands

The file `.outpost/commands.json` holds the [saved commands](terminal.md#save-a-command):

```json
[
  {
    "id": "serve",
    "title": "Serve",
    "command": "npm run dev",
    "cwd": "web",
    "env": { "PORT": "8080" }
  }
]
```

`cwd` and `env` are optional.
