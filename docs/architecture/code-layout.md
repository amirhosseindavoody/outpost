# Code layout

```
.
├── App.tsx                  the window: composes every pane
├── src/                     the TSX app
│   ├── blocks/              block and opener registries, viewers, package views
│   ├── git/                 Git in the window: diff tabs, all changes in one tab, blame, branches
│   ├── run/                 run configurations: the form, their file, running a script
│   ├── tours/               code tours: their files and the one being followed
│   ├── terminal/, editor/   mouse reports and file locations; names of files and encodings
│   ├── state/               logic without UI: commands, hosts, ports, prompts, activity
│   ├── window/              the workspaces that are loaded, what they share, their list, the folder picker, and the agents of all of them
│   ├── workspace/           the activity bar, stacked sidebar views, the list of workspaces, dock blocks
│   ├── ui/                  design system: tokens, buttons, controls, panels
│   ├── lsp/                 the question about a project's language servers
│   ├── welcome/             the page of the first launch
│   ├── search/              the workspace search, its dialog and the replace preview
│   ├── settings/            the package manager and the switches for whole parts
│   ├── testing/             stand-ins for the native module, for tests that open the whole app
│   └── locales/             English, German, Persian and Chinese strings
├── crates/
│   ├── outpost-protocol/    frames, requests, responses, events, block CLI
│   ├── outpostd/            the daemon
│   └── outpost/             the CLI and the client library
├── pixi.toml                the tools and tasks for working on outpost; pixi.lock has the versions
├── xtask/                   `cargo xtask`: benchmarks against budgets, the limit on file length
├── ext/outpost-native/      the Rust module the TSX app calls
├── ci/live/                 live runs that drive the real app on a debug runner
├── scripts/                 install, package and debug-runner scripts
├── site/                    the project website (each release publishes it to the gh-pages branch)
└── docs/                    these pages
```

## Protocol crate: `crates/outpost-protocol`

Shared by everything that speaks the protocol. `lib.rs` defines `Request`, `Response`, stream frames and events, and the protocol `VERSION`. `frame.rs` reads and writes frames. `git.rs` holds what Git requests and answers carry; a new Git request is a variant of its `GitRequest`. `lsp.rs` and `format.rs` do the same for language servers and formatters. `mux.rs` carries many connections over one pipe. `local.rs` finds the runtime folder and does attach-or-start. `blockcli.rs` implements `outpost block` and `outpost api`, so the CLI and `outpostd` print the same thing. `agentguide.rs` holds the guide that `outpost __skill` prints. `window.rs` holds the client-command shapes.

## Daemon: `crates/outpostd/src`

| Module | Owns |
| --- | --- |
| `server.rs`, `server/` | The socket, `--stdio`, and the request loop for each connection. |
| `bridge.rs` | `--multiplex`: the far end of a window's one connection to this computer. |
| `stream.rs`, `events.rs` | Subscribed connections and the shared pulse that wakes them. |
| `workspace.rs` | The open root and path checks (a directory handle keeps paths inside it). |
| `buffer.rs`, `checkpoint.rs`, `textfile.rs` | Shared buffers, draft checkpoints, encodings and line endings. |
| `large.rs` | Files over 1 MiB: a piece table on disk plus a journal. |
| `pty.rs`, `shell.rs` | Terminals, the shell to start, and the environment it gets. |
| `git.rs`, `git/`, `graph.rs`, `worktree.rs` | Git status, diffs, hunks, blame, branches, patches of many files, the commit graph and worktrees. |
| `browse.rs` | The folders of the computer, for a window that looks for one to open. |
| `files.rs` | The workspace's file list and its ignore rules, and work on many files over several threads. |
| `names.rs` | Definitions and usages by name, where no language server answers. |
| `search.rs`, `workspace_edit.rs` | Quick open, search and replace, and multi-file edits with rollback. |
| `lsp.rs`, `lsp/` | Language server processes, installs and their lifecycle. |
| `agent/` | Agent sessions: ACP (`acp.rs`), Codex and Claude JSON lines (`jsonl.rs`), the sessions and their transcripts (`session.rs`), which agents there are and how to install them (`catalog.rs`), modes and models (`options.rs`), questions, the change review (`review.rs`), and a mock agent for tests. |
| `agent_setup.rs` | Teach agents to use outpost: stub skills and session hooks. |
| `blocks.rs` | The block registry: kinds, methods, schemas, `block_call`. |
| `documents.rs` | PDF pages (`documents/pdf.rs`, with poppler), LaTeX (`latex.rs`), Word (`word.rs`) and spreadsheets (`sheet.rs`), sent as pictures, Markdown and rows. |
| `packages.rs` | Packages: the switches per workspace, settings and requirements. `packages/check.rs` reads manifests, and `packages/install.rs` installs from the official list, Git, a folder or a ZIP. |
| `runtime.rs` | Package blocks as long-lived programs: start, calls, views, services that start with the workspace. |
| `watch.rs` | The folder watch: what changed on disk, read from inotify on Linux and FSEvents on macOS, in batches, for the event streams and the bus. |
| `bus.rs` | The workspace's event bus behind `events_poll`, `outpost events --topic` and package subscriptions. |
| `formatters.rs` | Formatting with Prettier, Black and other programs, a table of them and how each runs. |
| `commands.rs` | The client-command queue behind `outpost open`, `run` and `show`. |
| `archive.rs` | Zip and tar archives read as folders. |
| `ports.rs` | Ports that programs in workspace terminals listen on. |
| `trust.rs` | Trust choices and environment activation. |
| `install.rs` | The last step of an upgrade on an SSH host. |
| `memory.rs` | The memory samples written to `memory.log`. |
| `cli.rs` | `outpostd open`, `run`, `show`, `block`, `api`, `layout`, `events`. |

## CLI: `crates/outpost/src`

`main.rs` parses the command line and starts the app. `machine.rs` keeps one connection to each other computer, `remote.rs` probes and installs the daemon on SSH hosts, `hosts.rs` runs commands there, `ask.rs` hands what OpenSSH asks to the window, `remotes.rs` reads saved names and those of the SSH settings, `devcontainer.rs` runs dev containers, and `update.rs` implements `outpost update`. `lib.rs` is the client library, including `Client::subscribe`, which splits a connection into an event sender and receiver. `pipeline.rs` lets many threads ask over one connection without waiting for each other's answers.

## Native module: `ext/outpost-native/src`

`host.rs` holds the `WorkspaceHost` methods the TSX app calls for one of its workspaces, and `window.rs` the `WindowHost` methods, which belong to none. `connection.rs` owns each workspace's request connection and reconnect state, `stream.rs` the event connection and its inbox, `machines.rs` the connections that list folders and agents and have no workspace, and `peers.rs` the extra hosts in a window. `repositories.rs` sends a Git request to the repository of its file, and `agents.rs` finds agent programs. `forward.rs` runs SSH port tunnels. `config.rs` reads and writes `client.json` and `state.json`, `terminal.rs` decodes terminal text, `viewer.rs` turns image bytes (SVG drawn with resvg) into what the image viewer shows, `paste.rs` saves an image pasted into a file beside it, `mermaid.rs` draws Mermaid diagrams for the Markdown preview, and `devcontainer.rs` runs container jobs.

## Tests

- `pixi run test` runs all of them. `pixi run test-crates` covers the crates, and `pixi run test-native` the native module.
- `pixi run check-app` type-checks the TSX app, and `pixi run test-app` runs the `*.test.tsx` and `*.test.ts` files headless, side by side. In `pixi shell`, `nsh test <file>` runs one file.
- `ci/live/*.live.tsx` drive the running app on a debug runner. `ci/live/docs-screenshots.live.tsx` takes the screenshots in `docs/images`.
