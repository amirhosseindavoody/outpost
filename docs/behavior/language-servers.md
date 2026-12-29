# Language servers

## Which servers, and when they start

The daemon manages these servers and installs pinned releases into `~/.cache/outpost/lsp` on the host, checking each download's SHA-256:

| Language | Servers |
| --- | --- |
| Python | Ruff, ty |
| TOML | Tombi |
| C and C++ | clangd |
| Rust | rust-analyzer |
| JSON and JSONC | light-json-lsp |

A server starts when a matching file opens in a **trusted** workspace. Restricted and blocked workspaces start none.

`lsp.servers` in the daemon config can turn a server off (`"enabled": false`), point at your own copy (`"path"`), try the daemon's `PATH` first (`"preferPath": true`), or define a server with its own command, languages, features and timeout. An empty list turns language servers off. Saving in Settings or `outpost reload` applies a change without restarting the daemon. See [building](../building.md#language-servers) for examples.

### Without a server

**Go to definition** and **Find references** also work where no language server answers: in a language that has none here, in a folder you don't trust, or with language servers turned off. The daemon then looks for the word itself in the files of the same language, and for a definition for the lines that declare it (`fn name`, `class Name`, `name = …`). It can't tell two things of the same name apart, so the list of references says it was found by name.

### A project's own choice

A project can pick the server for a language in its workspace settings, `.outpost/settings.json`:

```json
{
  "lsp": {
    "select": {
      "python": ["ruff", "pyright-langserver"],
      "typescript": "environment"
    }
  }
}
```

The value is one name or a list. A name is one of your configured servers or one outpost knows how to start: `pyright-langserver`, `basedpyright-langserver`, `pylsp`, `jedi-language-server`, `typescript-language-server`, `vtsls`, `gopls`, `zls`, `taplo`, `bash-language-server`, `yaml-language-server`, `vscode-css-language-server`, `vscode-html-language-server`, `vscode-json-language-server`, `marksman`, `ruby-lsp`, `solargraph`, `sourcekit-lsp` or `csharp-ls`; `pyright` or `yaml` is enough for the ones that end in `-langserver` or `-language-server`. outpost doesn't install these: they must be on the daemon's `PATH`. `environment` is the first of them found in the project's own `node_modules/.bin` or Python environment.

outpost asks before it starts a server that a project picks, in a bar under the title bar, and asks again when the choice changes. Until you answer, and for a name it doesn't know, your usual servers run. A project's settings can only pick: a server's command, arguments and path come from your daemon config alone.

A [package](../concepts/packages.md) can add a server too: a kind with the `language` role, whose `run` is the server's command and whose `languages` say what it serves. It starts beside the configured servers as `<package>/<kind>`, when the package is on and the workspace trusted. The servers are the `lsp` block, so scripts and agents can list them, restart one or read its log with `outpost block call lsp status`, `control` and `logs`.

## Fixes on save

`"editor": {"codeActionsOnSave": ["source.organizeImports", "source.fixAll"]}`, or the two switches in Settings ▸ Local ▸ Editor, runs those code actions each time you save by hand, before the file is formatted. Auto-save doesn't run them. They can change the saved file alone, and one that fails doesn't stop the save.

Some servers answer with a command of theirs instead of an edit. A command can do more than edit, so outpost runs one on save only when its exact name is in that server's `commandsOnSave` in your daemon config:

```json
{ "lsp": { "servers": [{ "name": "ruff", "commandsOnSave": ["ruff.applyAutofix"] }] } }
```

A workspace's settings can turn the actions on, but can't allow a command.

## Formatting

**Format Document** and format on save use the first of these that takes the file:

1. A package's **formatter** that lists the file's extension (see [roles](../concepts/blocks.md#roles)).
2. The one you name in `client.json` or `workspace.json`: `{"editor": {"formatters": {"py": "black", "md": "off"}}}`. `server` is the language server and `off` leaves such files alone.
3. A formatter that the project has a configuration for, such as `.prettierrc`, `[tool.black]` in `pyproject.toml` or `go.mod`.
4. The language server.
5. Any formatter in the list below that is installed.

| Name | Files |
| --- | --- |
| `prettier` | JavaScript, TypeScript, JSON, CSS, HTML, Vue, Markdown, YAML, GraphQL |
| `black`, `ruff` | Python |
| `gofmt` | Go |
| `rustfmt` | Rust |
| `clang-format` | C, C++, Objective-C, Protocol Buffers |
| `shfmt` | Shell |
| `stylua` | Lua |
| `taplo` | TOML |
| `zig` | Zig |
| `terraform` | Terraform |

outpost looks for the program in `node_modules/.bin` from the file's folder up, then on the PATH a terminal of the workspace has, so a project's Python environment counts. It doesn't install formatters. The daemon gives the program the text and reads the result, for at most 20 seconds, and only in a [trusted](../concepts/trust.md) workspace.

## Shared per workspace

All connections to the same workspace root share one process per server, so two windows don't start two rust-analyzers. Language requests use a connection of their own, so a slow server never holds up typing or terminals. A request waits 3 seconds for an answer, unless the server's `timeout_ms` (100 to 120000) says otherwise.

## Crashes and restarts

After an unexpected exit, the server shows as **restarting**, and the daemon tries again after 250 ms, 500 ms and 1 s: at most three automatic attempts in any 60 seconds. It resends the open documents once the server is up. After that budget the server shows as **error** until you start it again.

The **Language servers** panel (click **LSP** in the status bar) shows each server's state, progress and logs, and starts, stops or restarts one. A server you stop stays stopped until you start it.

## Shutdown

When the last connection to a workspace root closes, or the daemon stops, the daemon sends each server `shutdown` and `exit`, and kills any that miss the deadline.

## What you see

- Errors and warnings in the editor, counted in the status bar and listed in **Problems** (filter by file, severity and text).
- Findings that need a compiler, such as the `cargo check` errors rust-analyzer reports, follow a save: the daemon tells each server that has the file open, and asked to hear about it, that the file was saved. They leave a file's list when you edit it, since their positions may no longer fit, and come back with the next save if they still hold.
- Types and parameter names beside the code (inlay hints), where the server has them. `"editor": {"inlayHints": false}` turns them off, and **LSP: Show or hide type and parameter hints** switches them in this window.
- Hover, completion with snippets and auto-imports (one undo takes back the word and its import together), signature help, go to definition, references, implementations, document and workspace symbols, rename, code actions, formatting and Organize Imports.

![Ruff and ty findings with the Problems panel](../screenshots/lsp-lint.png)
