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

A [package](../concepts/packages.md) can add a server too: a kind with the `language` role, whose `run` is the server's command and whose `languages` say what it serves. It starts beside the configured servers as `<package>/<kind>`, when the package is on and the workspace trusted. The servers are the `lsp` block, so scripts and agents can list them, restart one or read its log with `outpost block call lsp status`, `control` and `logs`.

Format Document asks a package's **formatter** first, when one lists the file's extension (see [roles](../concepts/blocks.md#roles)), and a language server only when none does.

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
- Hover, completion with snippets and auto-imports (one undo takes back the word and its import together), signature help, go to definition, references, implementations, document and workspace symbols, rename, code actions, formatting and Organize Imports.

![Ruff and ty findings with the Problems panel](../screenshots/lsp-lint.png)
