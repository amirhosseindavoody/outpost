# Protocol v12

The CLI and desktop bridge speak the same protocol over a Unix socket or over standard input and output. SSH starts the installed `outpostd --stdio`, which relays frames to the daemon's private socket. It also accepts a matching daemon on the remote PATH. The launcher probes and installs or upgrades the executable before opening the protocol stream. SSH does not allocate its own terminal. The remote workspace path is sent in a frame. The gateway uses stdout for frames and stderr for errors.

A frame is a four-byte unsigned big-endian length followed by that many bytes of UTF-8 JSON. Frame lengths are 1 byte through 8 MiB. EOF between frames closes the stream. An incomplete header or body is an error. Byte arrays use JSON integers from 0 through 255.

The client sends one request at a time and receives one reply before sending the next. The first request must be `{"type":"hello","version":12}`. The daemon replies with its own version and closes on a mismatch. Later operation errors return `{"type":"error","message":"…"}` and leave the stream open.

| Request type | Fields | Response type and fields |
| --- | --- | --- |
| `open` | `path` | `opened` with canonical `root` |
| `list` | `path` | `listed` with `entries`, each containing `name` and `kind` |
| `read` | `path` | `file` with `text` |
| `explorer_rename` | `from`, `to` | `ok` |
| `explorer_delete` | `path` | `ok` |
| `daemon_status` | | `daemon_status` with `pid`, `version`, `protocol_version`, `uptime_secs`, `active_sessions`, and optional `config_path` |
| `daemon_config` | | `daemon_config` with optional `path` and `json` |
| `daemon_config_update` | `json` | `daemon_config` with optional `path` and `json` |
| `daemon_reload` | | `daemon_config` with optional `path` and `json` |
| `daemon_stop` | | `ok` (followed by daemon socket unlink and exit) |
| `workspace_config` | | `workspace_config` with `path` and `json` |
| `workspace_config_update` | `json` | `workspace_config` with `path` and `json` |
| `quick_open` | `query`, `limit` | `quick_open_results` with `paths` and `truncated` |
| `workspace_search` | `query`, `limit` | `workspace_search_results` with `matches` and `truncated` |
| `git_status` | | `git_status` with `repo`, `branch`, `entries` (`path`, `staged`, `unstaged`, optional `original_path`) |
| `git_diff` | `path` | `git_diff` with `path`, `old_text`, `new_text`, `old_exists`, `new_exists`, `binary`, `truncated` |
| `git_stage` | `path` | `ok` |
| `git_unstage` | `path` | `ok` |
| `git_revert` | `path` | `ok` |
| `git_remove_untracked` | `path` | `ok` |
| `git_commit` | `message` | `ok` |
| `git_pull` | | `git_op` with bounded `summary` |
| `git_push` | | `git_op` with bounded `summary` |
| `buffer_open` | `path` | `buffer` with `path`, `text`, `revision`, `dirty`, `conflict`, `exists` |
| `buffer_edit` | `path`, `revision`, `text` | `buffer` |
| `buffer_save` | `path`, `revision` | `buffer` |
| `buffer_refresh` | `path`, `action`, optional `revision` | `buffer` |
| `buffer_drafts` | | `buffer_drafts` with `paths` |
| `lsp_request` | `path`, `language`, `revision`, `feature`, optional `position` | `lsp_result` with `revision` and per-server `servers` |
| `lsp_workspace_diagnostics` | | `lsp_workspace_diagnostics` with `reports` (workspace-relative `path`, `server`, optional `revision`, and `items`) |
| `lsp_resolve` | `uri` | `lsp_resolved` with a workspace-relative `path` |
| `terminal_spawn` | `rows`, `cols` | `terminal_spawned` with `id` and `shell` |
| `terminal_write` | `id`, `data` | `ok` |
| `terminal_read` | `id` | `terminal_output` with `data`, `dropped`, `eof` |
| `terminal_exchange` | `id`, `data`, optional `size` with `rows` and `cols` | `terminal_update` with `data`, `dropped`, `eof`, and absolute `cwd` |
| `terminal_cwd` | `id` | `terminal_cwd` with absolute `path` |
| `terminal_resolve` | `id`, `path` | `terminal_resolved` with a workspace-relative file `path` |
| `terminal_resize` | `id`, `rows`, `cols` | `ok` |
| `terminal_close` | `id` | `ok` |
| `pty_list` | | `pty_list` with `sessions` |
| `pty_spawn` | optional `agent` name, `size` with `rows` and `cols` | `pty_spawned` with `session` |
| `pty_exchange` | `id`, byte `offset`, `data`, optional `size` | `pty_update` with `data`, next `offset`, `dropped`, `eof`, and absolute `cwd` |
| `pty_resolve` | `id`, `path` | `terminal_resolved` with a workspace-relative file `path` |
| `pty_close` | `id` | `ok` |

An open connection has one workspace at a time. Daemon configuration requests (`daemon_config`, `daemon_config_update`, `daemon_reload`) operate on the daemon's configuration file (`OUTPOST_CONFIG`, `$XDG_CONFIG_HOME/outpost/config.json`, or `$HOME/.config/outpost/config.json`) without requiring an open workspace; reloads take effect immediately for new shells and changed/removed language servers. Workspace configuration requests (`workspace_config`, `workspace_config_update`) require an open workspace and read/write `<root>/.outpost/settings.json` while rejecting executable overrides (`terminal.shell`, `terminal.args`, `lsp`). Relative `open` paths resolve against the daemon user's home. The local launcher makes local paths absolute first. For `list` and `read`, paths are workspace-relative and cannot contain `..`. Entry kinds are `directory`, `file`, and `other`. Directories are limited to 4,096 entries. Names that cannot be represented in UTF-8 are omitted. Reads cover UTF-8 files up to 1 MiB and reject NUL bytes.

Explorer operations use workspace-relative paths, reject overwrites, and block changes to entries containing unsaved drafts. Delete removes directories recursively.

Git requests scope paths relative to the workspace root and keep pathspecs literal. `git_diff` compares `HEAD` (following staged renames/copies) against the working tree, capping text sides at 1 MiB and marking binary files without returning raw bytes. `git_revert` restores tracked files (including staged changes and renames) to `HEAD`, whereas `git_remove_untracked` deletes untracked files only. `git_commit`, `git_pull`, and `git_push` require the workspace to be the repository root and run non-interactively (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`).

Terminals start at the workspace root. IDs belong to the connection. A read polls and consumes at most 64 KiB of output. `dropped` counts older bytes discarded since the last poll if pending output exceeded 1 MiB. `eof` is true once the PTY has closed and all pending output has been read. Writes are limited to 64 KiB. Changing workspace requires closing its terminals. Disconnect releases the connection's terminals and workspace.

`terminal_exchange` applies the resize and input before draining output and reporting the shell cwd. Linux tracks the shell process cwd through `/proc`. `terminal_resolve` starts relative paths at that cwd and checks the resolved file against the workspace boundary.

Workspace PTYs live until closed or the daemon exits. A session has a string `id`, `command`, and optional `agent` name. Agent names come from daemon configuration. An exchange replays up to 64 KiB from the caller's byte offset without consuming it for other clients. Start at zero for a fresh view. The daemon retains the latest 1 MiB per PTY and reports skipped bytes if the requested offset fell out of history.

Buffers are shared by clients opening the same canonical workspace. Edits replace the accepted UTF-8 snapshot and require its revision. A refresh with `check` reads external changes. `reload` takes the disk copy, and `keep` acknowledges the disk copy as the new baseline while retaining the draft. Both conflict choices require the current revision. Dirty drafts and pathless untitled buffers (`untitled:<id>`) are checkpointed separately on the daemon in its private XDG state directory. Saving an untitled buffer requires promoting it to a workspace path first.

Language requests use the daemon buffer at the requested revision. Positions are zero-based UTF-16 `line` and `character`. The client uses a separate connection for language operations so server delays leave other panes responsive.

Quick Open ranks case-insensitive path matches. Workspace search finds literal, case-sensitive matches and reports one-based lines and UTF-16 columns. Both respect ignore files and bound traversal and results.
