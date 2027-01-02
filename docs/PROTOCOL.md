# Protocol v63

The CLI and the desktop bridge speak the same protocol over a Unix socket or through a program that leads to another computer. SSH starts the installed `outpostd --multiplex`, which carries many connections to the private daemon socket (see [Many connections through one pipe](#many-connections-through-one-pipe)). `outpostd --stdio` carries a single one over standard input and output. SSH also accepts a matching daemon on the remote PATH. The client probes and installs or upgrades the executable before it opens the protocol stream.

SSH does not allocate its own terminal. The client sends the remote workspace path in a frame. The gateway uses stdout for frames and stderr for errors.

## Many connections through one pipe

`outpostd --multiplex` first prints one line: `outpostd-multiplex ` and a JSON object with `installed` (its own version, as `outpostd --version` prints it) and `running` (the daemon's). The client skips what a login shell prints before that line. Then both sides send frames of their own kind, which are not JSON: a kind (one byte), a channel (`u32`) and a size (`u32`), both big endian.

| Kind | Meaning |
| --- | --- |
| 1, open | The client opens the channel, which the gateway joins to a new connection to the daemon's socket. There is no answer, so the first bytes may follow at once. |
| 2, data | That many bytes of the channel follow. |
| 3, close | The sender sends and reads nothing more on the channel. |
| 4, credit | The receiver read that many bytes. At most 512 KiB of a channel may be sent and not read. |
| 5, ping and 6, pong | The client asks after 15 seconds of silence, and ends the pipe when 25 more bring no answer. |

Each side sends the channels' data in turns of at most 16 KiB. What a channel carries is the protocol below, byte for byte.

## Frames and requests

A frame starts with a four-byte unsigned big-endian length, followed by that many bytes of UTF-8 JSON. Frame lengths are 1 byte through 8 MiB. EOF between frames closes the stream. An incomplete header or body is an error. Bytes, such as terminal input and output, travel as a standard base64 string.

The client sends one request at a time and receives one reply before it sends the next request. A connection that subscribes to events stops following this rule. See [Event stream](#event-stream). The first request must be `{"type":"hello","version":63}`. The daemon replies with its own version and closes the stream on a mismatch. Later operation errors return `{"type":"error","message":"…"}` and leave the stream open.

| Request type | Fields | Response type and fields |
| --- | --- | --- |
| `open` | `path` | `opened` with canonical `root` |
| `allow_outside` | none | `ok`. From here on the connection may name files outside the workspace, see [Files outside the workspace](#files-outside-the-workspace) |
| `list` | `path` | `listed` with `entries`. Each entry has `name`, `kind`, and optional `ignored`. |
| `list_many` | `paths` | `listed_many` with `listings`. Each listing has `path` and either `entries` or `error`, so one missing folder does not fail the rest. |
| `read` | `path` | `file` with `text` |
| `browse` | `path`, absolute or relative to the home folder, and optional `files` | `folders` with the canonical `path`, its `parent` and the user's `home`, each left out when there is none, `folders` (`name`, and `repository` when it holds `.git`) in the order of their names, and `truncated` when there are more than 4,096. With `files`, also `files`, the names of the files there. Needs no open workspace |
| `fs_stat` | `path` | `fs_stat` with `path`, `kind` (`file`, `directory`, `broken_link` or `other`), `size`, and optional `modified_ms`, `symlink_target`, `mime`, `encoding` and `escapes`, and `content` (`empty`, `text`, `image`, `archive` or `binary`), sniffed from the first 4 KiB, so magic bytes win over the file name. A broken symlink is reported, not an error. |
| `fs_read_range` | `path`, `offset`, `len` | `fs_range` with `offset`, `data` (base64), `size` and `eof`. It reads at most 1 MiB, binary-safe: the page a viewer shows. |
| `fs_write` | `path`, `offset`, `data` (base64), optional `create` | `ok`. Writes at most 1 MiB into a regular file at `offset`. With `create` it makes a new file and the folders above it, and fails when the path exists; without it the file must exist. It does not follow a symlink. A copy from another host arrives this way, a page at a time. |
| `document` | `path`, `op` | `document` with `reply`. Reads a file that isn't text. `op` is `{op: "pages"}` (each page's width and height in hundredths of a point), `{op: "page", page, width}` (a PNG in base64), `{op: "typeset"}` (LaTeX, in trusted workspaces only: `ok`, the `program` that ran, and `messages` with lines), `{op: "word"}` (the text as Markdown, and what was `left_out`) or `{op: "sheet", sheet, first, count}` (the `sheets`, `rows` as text, and the sheet's `height` and `width`). `pages` and `page` with `typeset: true` read the PDF that `typeset` made last. |
| `archive_list` | `path` | `archive_entries` with `entries` (each `path`, `kind` of `file` or `directory`, and uncompressed `size`) and `truncated`. Lists a zip (also `.jar`, `.whl`, `.apk`, `.vsix`, `.nupkg`, `.epub`), `.tar`, `.tar.gz` or `.tgz` without extracting it. Member names are cleaned: no leading `/`, no `..`. A folder that only shows up as a file's parent is listed too. It stops at 10,000 members. |
| `archive_read` | `path`, `member`, `offset`, `len` | `fs_range` with the member's bytes from `offset` (at most 1 MiB) and the member's uncompressed `size`. A tar stream is read through at most 1 GiB to find the member. |
| `archive_extract` | `path`, `member`, `dest` | `ok`. Copies the member to the new workspace file `dest`, which must not exist. |
| `listening_ports` | | `ports` with `ports`, each `port`, `address`, `pid`, `command` and `pty`: TCP ports that programs started from the workspace's terminals listen on, found through `/proc`. |
| `prompt_list` | | `prompts` with `prompts`, each `session`, `agent`, `session_title`, `request_id`, `title` and `options` (`id`, `name`, `kind`): the permission requests the workspace's agent sessions wait on. Every window shows them; any client answers one with `agent_permission`, and the daemon refuses answers after the first. |
| `agent_touches` | none | `agent_touches` with `now_ms` (the daemon's clock) and `touches`, each `path` (workspace-relative), `session`, `kind` (`read` or `edited`) and `at_ms`, newest first, and `sessions` (each touching session's `id`, `title` and `status`): the files the workspace's agent sessions read or edited in the last 15 minutes, from their read, edit, delete and move tool calls (locations, and the files an edit's diff names). Kept in memory only. |
| `selection_set` | `paths` (workspace-relative, at most 1000) | `ok`. A window reports what its explorer has selected; the files block's `selection` method returns the latest. |
| `block_new` on a package kind | `kind` (`<package>/<kind>`), `args` with optional `params`, `show`, `beside` | `block_result` with `value: {id}`, `<kind>:<n>`: the daemon starts the kind's program in the workspace root (trusted workspaces only, at most 32 per workspace) and sends it `start`. Package kinds come from `outpost.json` in `<config dir>/packages/<id>/` and `<workspace>/.outpost/packages/<id>/`; see [packages](concepts/packages.md) for the manifest, the JSON-lines protocol between the daemon and a block, and the view tree. `block_call` `view` returns `{tree, title, activity, exited, log}` (the view it pushed last and its last log lines) and `close` stops it; other methods go to its program and wait 30 seconds for its `result`. |
| `window_blocks` | `kinds`, `blocks` | `ok`. A window reports the block kinds it serves itself and the instances it shows now, in the shapes of `block_kinds` and `block_list` (at most 64 kinds, 64 methods each and 2000 blocks; a kind can't be named `terminal`, `agent`, `files`, `workspace` or `lsp`, and each block's id is its kind or starts with `<kind>:`). Each report replaces the same connection's last one, and the daemon forgets it when the connection closes. The daemon lists these kinds and blocks beside its own, marked `window: true`, and sends a `block_call` on one to the window as a `block_call` client command, waiting up to 15 seconds for its answer. |
| `block_kinds` | none | `block_kinds` with `kinds`: each kind's `kind`, `title`, `description`, `creatable`, `roles` (the jobs it fills: `viewer`, `preview`, `formatter`, `language`, `explorer`, `agent`, `terminal`; left out when none) and `methods` (`name`, `description`, `input_schema`, `output_schema`, JSON Schema). Kinds: `terminal`, `agent`, `files` (`list`, `stat`, `selection`, `touched`, `read`), `workspace`, `lsp` (`status`, `control`, `logs`; role `language`), and the kinds of the workspace's windows (see `window_blocks`): `editor` (`describe`, `focus`, `close`, `text`, `selection`, `goto`, `save`), `preview` (the Markdown preview, role `preview`), `table`, `image`, `hex`, `ansi`, `archive`, `explorer` (`describe`, `focus`, `close`, `reveal`, `selection`; `explorer` is the sidebar's tree), `diff`, `settings`, `history`, `replace`, `activity` and `ports` (`describe`, `focus`, `close`). |
| `block_list` | none | `blocks` with each instance's `id` (`terminal:<pty>`, `agent:<session>`, `files`, `workspace`), `kind`, `title` and `activity` (`idle`, `working`, `blocked`, `error`, `done`) when known. A terminal's activity is what its program last reported with OSC 7501, or `done` once it exits. |
| `block_describe` | `id` | `block_description` with the `block` and the methods it takes. |
| `block_new` | `kind`, `args` | `block_result` with `value: {id}`: a new terminal (`rows`, `cols`) or agent session (`agent`, `prompt`, `model`, `cwd`). With `show: true` the daemon also posts a `show_block` client command, so the workspace's window shows it in the dock; with `beside` (a block id, such as the caller's own `OUTPOST_BLOCK`) the window opens it in a group to the right of that block when it shows that block. |
| `block_call` | `id`, `method`, `args` | `block_result` with `value`, shaped as the method's output schema. Arguments are checked against the input schema first. |
| `block_batch` | `calls`: up to 64 of `{id, method, args}` | `block_results` with `results`, one per call in order, each `{value}` or `{error}`. The calls run one after another, and one failing doesn't stop the rest. |
| `events_poll` | `after` (a sequence number, 0 for the start), `topics` (names, or empty for all), `wait_ms` (at most 60000) | `bus_events` with `events` after `after` that match the topics, each `{seq, topic, data, at_ms}`, and `last`, the newest sequence number. With none yet it waits up to `wait_ms` for one. The workspace's bus keeps its last 1000 events. Topics: `file.saved` (`path`), `files.changed` (`files`, `folders`, `git`, `rescan`: anything that changed on disk, whoever changed it; at most the last 200 are kept), `selection.changed` (`paths`), `agent.status` (`block`, `status`, `title`), `agent.touched` (`block`, `paths`), `terminal.activity` (`block`, `state`, `message`), `terminal.exit` (`block`), `block.opened` and `block.closed` (`block`, `kind`), `layout.changed`. Package blocks that subscribe get the same events on stdin. |
| `package_list` | none | `packages` with each package's `id`, `version`, `source` (`user` or `workspace`), `kinds`, and an `error` when its manifest doesn't load. |
| `layout_get` | none | `layout` with the workspace's dock layout as a client last saved it, or `null`. |
| `layout_set` | `layout` | `ok`. At most 1 MiB; kept in memory for every client of the workspace. |
| `explorer_rename` | `from`, `to`, optional `overwrite` | `ok` |
| `explorer_delete` | `path` | `ok` |
| `explorer_create` | `path`, optional `directory` | `ok`. It creates missing parent folders and fails when `path` exists. |
| `daemon_status` | | `daemon_status` with `pid`, `version`, `protocol_version`, `uptime_secs`, `active_sessions`, and optional `config_path` |
| `daemon_config` | | `daemon_config` with optional `path` and `json` |
| `daemon_config_update` | `json` | `daemon_config` with optional `path` and `json` |
| `daemon_reload` | | `daemon_config` with optional `path` and `json` |
| `agent` | `request`, an object with an `op` | `agent` with `reply`, an object with an `op`. See [Agent requests with an op](#agent-requests-with-an-op). |
| `agent_setup` | `action` (`status`, `install`, or `remove`) | `agent_setup` with `agents` (`name`, `present`, `skill_path`, `skill`, optional `hook_path` and `hook`) and `changed`, the lines that say what the request added or removed |
| `daemon_stop` | | `ok`, followed by language server shutdown, socket unlink, and daemon exit |
| `workspace_config` | | `workspace_config` with `path` and `json` |
| `workspace_config_update` | `json` | `workspace_config` with `path` and `json` |
| `workspace_trust` | | `workspace_trust` with `choice`, `environment`, optional `environment_path`, and `applied` |
| `workspace_trust_set` | `choice` (`restricted`, `trusted`, or `blocked`) | `workspace_trust` |
| `quick_open` | `query`, `limit` | `quick_open_results` with `paths` and `truncated` |
| `workspace_search` | `query`, `limit` | `workspace_search_results` with `matches` and `truncated` |
| `workspace_search_query` | optional `search_id`, `query`, `limit`, `case_sensitive`, `whole_word`, `regex`, `include`, `exclude`, `respect_ignore` | `workspace_search_query_results` with optional `search_id`, `matches`, `truncated`, and `canceled` |
| `workspace_search_cancel` | `search_id` | `ok` |
| `workspace_replace_preview` | `query`, `replacement`, options, optional `files`, `known_revisions` | `workspace_replace_previewed` with `proposal_id`, `files`, `total_matches`, and `truncated` |
| `workspace_replace_apply` | `proposal_id`, `known_revisions`, optional `files` | `workspace_replace_applied` with `proposal_id`, `applied_files`, and `buffers` |
| `workspace_replace_cancel` | `proposal_id` | `ok` |
| `lsp_save_actions` | `path`, `language`, `kinds` (such as `source.organizeImports`) | `lsp_command_executed` with the changed buffer in `buffers` and what was left out in `result.skipped` |
| `lsp_select` | optional `answer`: true allows and false refuses what the project picks | `lsp_selection` with `selection`: `state` (`none`, `asking`, `allowed`, `refused`), `choices` (`language`, `servers`) and `problems`, what could not be followed |
| `format_text` | `path`, `text`, `choice`: `{"kind":"project"}` (one the project has a configuration for), `{"kind":"any"}` or `{"kind":"named","name":…}` | `formatted` with `formatter` (null when none takes the file) and `text`. Trusted workspaces only. |
| `git` | `request`, an object with an `op`; see [Git requests with an op](#git-requests-with-an-op) | `git` with `reply`, an object with the same `op` |
| `git_in` | `folder`, `request`, any other Git request | What `request` answers, about the repository in that folder of the workspace. Paths stay relative to the workspace both ways. |
| `git_status` | | `git_status` with `repo`, `branch`, `entries` (`path`, `staged`, `unstaged`, optional `original_path`) |
| `git_diff` | `path` | `git_diff` with `path`, `old_text`, `new_text`, `old_exists`, `new_exists`, `binary`, `truncated` |
| `git_stage` | `path` | `ok` |
| `git_unstage` | `path` | `ok` |
| `git_revert` | `path` | `ok` |
| `git_remove_untracked` | `path` | `ok` |
| `git_commit` | `message` | `ok` |
| `git_pull` | | `git_op` with bounded `summary` |
| `git_push` | | `git_op` with bounded `summary` |
| `git_log` | optional `path`, optional `limit` | `git_log` with `entries` (`sha`, `short_sha`, `summary`, `author`, `date_unix`, `refs`) and `has_more` |
| `git_graph` | optional `limit`, optional `skip`, optional `rev` for the commits of one branch instead of all | `git_graph` with `rows` and `has_more`. Each row has `sha`, `short_sha`, `summary`, `author`, `date_unix`, `refs`, `parents`, `lane`, and `lanes`. Each lane has `column`, `color`, and `kind`. |
| `git_commit_show` | `rev` | `git_commit_details` with `commit`, `message`, and `files` (`path`, `status`, optional `original_path`) |
| `git_diff_between` | `path`, optional `base`, optional `target`, optional `context_path` | `git_diff` |
| `git_apply_hunk` | `path`, `patch`, `action` (`stage`, `unstage`, or `revert`) | `ok` |
| `git_conflict_stages` | `path` | `git_conflict_contents` with `path`, `conflicted`, optional `base`, `current`, and `incoming`, plus `binary` and `truncated` |
| `git_worktree_list` | | `git_worktrees` with `worktrees` |
| `git_worktree_add` | `path`, `branch`, `create_branch`, optional `base` | `git_worktrees` |
| `git_worktree_remove` | `path` | `git_worktrees` |
| `buffer_open` | `path` | `buffer` with `path`, `text`, `revision`, `dirty`, `conflict`, `exists`, `encoding`, `bom`, `eol`, `read_only`, and `lossy` |
| `large` | `doc` (0 to open) and `op`: an object with `kind` | `large` with `doc` and `info`. A large file stays on disk; the daemon keeps edits in memory as byte-range replacements and appends each to a journal in `$XDG_STATE_HOME/outpost/large` before it applies it. `kind` is one of: `open` (`path`; refuses a file with a NUL byte in its first 64 KiB), `read` (`offset`, `limit` of at most 1 MiB, optional `backward`; ends at a line end, or `backward` starts at a line start, unless a line is longer than `limit`; `info.text` has `offset`, `end`, `text`, and `lossy` when the bytes are not UTF-8), `edit` (`offset`, `end`, `text` of at most 4 MiB), `save` (writes the document through a temporary file when the file's size and modification time are unchanged, then deletes the journal), `recover` and `discard` (the journal an earlier connection left), `index` (counts lines through the next 64 MiB), `line_of` (`offset`; `info.line` once counted that far), `line_start` (`line`; `info.offset`), `search` (`query`, `from`, optional `ignore_case` for ASCII; looks through the next 64 MiB: `info.offset` where it is, or `info.next` to go on from), and `close`. `info` has `path`, `size`, `dirty`, `read_only`, `recoverable` (journaled edits that fit the file), `stale_journal` (a journal for a file that changed since), `indexed` (bytes counted), and `lines` once all are counted. A connection may have 16 open; they close with it. |
| `buffer_edit` | `path`, `revision`, `text` | `buffer` |
| `buffer_patch` | `path`, `revision`, `patches` (each `start`, `end`, `text`), `digest` | `buffer_patched`: `buffer` without `text` |
| `buffer_save` | `path`, `revision` | `buffer`. Language servers that have the file open then hear `textDocument/didSave`, without holding up the reply |
| `buffer_reload_as` | `path`, `revision`, `encoding` | `buffer` |
| `buffer_set_format` | `path`, `revision`, optional `encoding`, `bom`, `eol` | `buffer` |
| `buffer_refresh` | `path`, `action`, optional `revision` | `buffer` |
| `buffer_drafts` | | `buffer_drafts` with `paths` |
| `lsp_request` | `path`, `language`, `revision`, `feature`, `position` when required | `lsp_result` with `revision` and `servers`. Each server has `name` and a `result` or `error`. |
| `lsp_workspace_diagnostics` | | `lsp_workspace_diagnostics` with `reports`. Each report has a workspace-relative `path`, `server`, `items`, and an optional synchronized document `revision`. |
| `lsp_resolve` | `uri` | `lsp_resolved` with a workspace-relative `path`, or a full one after `allow_outside` |
| `lsp_resolve_many` | `uris` | `lsp_resolved_many` with optional `paths`, named in the same way |
| `lsp_workspace_symbols` | `query`, optional `language` | `lsp_workspace_symbol_results` with per-server `servers` |
| `lsp_prepare_rename` | `path`, `language`, `revision`, `position` | `lsp_prepare_rename_result` with `can_rename`, optional `range`, optional `placeholder`, `fallback`, optional `error` |
| `lsp_rename` | `path`, `language`, `revision`, `position`, `new_name` | `lsp_result` with `revision` and per-server `servers` |
| `lsp_code_actions` | `path`, `language`, `revision`, `start`, `end`, optional `diagnostics` and `only` (array of code action kinds) | `lsp_result` with `revision` and per-server `servers` |
| `lsp_code_action_resolve` | `server`, `action` | `lsp_code_action_resolved` with `server` and `action` |
| `lsp_execute_command` | `server`, `command`, `arguments`, optional `known_revisions` | `lsp_command_executed` with `result`, `applied_files`, and `buffers` |
| `lsp_workspace_edit_preview` | optional `title`, `edit`, optional `known_revisions` | `lsp_workspace_edit_previewed` with `proposal_id`, `title`, and `files` |
| `lsp_workspace_edit_apply` | `proposal_id`, optional `known_revisions` | `lsp_workspace_edit_applied` with `proposal_id`, `applied_files`, and `buffers` |
| `lsp_workspace_edit_cancel` | `proposal_id` | `ok` |
| `lsp_server_status` | | `lsp_server_statuses` with `servers`. Each entry has `name`, `command`, `languages`, `features`, `state`, `log_count`, and optional `pid`, `last_error`, `progress`, and `install`. States are `stopped`, `running`, `restarting`, and `error`. The `install` snapshot uses the `lsp_install` event's `status` fields. |
| `lsp_server_logs` | `server`, optional `tail` | `lsp_server_log_entries` with `server` and bounded `entries` |
| `lsp_server_control` | `server`, `action` (`start`, `stop`, or `restart`) | `lsp_server_statuses` with per-server `servers` |
| `terminal_spawn` | `rows`, `cols` | `terminal_spawned` with `id` and `shell` |
| `terminal_write` | `id`, `data` | `ok` |
| `terminal_read` | `id` | `terminal_output` with `data`, `dropped`, `eof` |
| `terminal_exchange` | `id`, `data`, optional `size` with `rows` and `cols` | `terminal_update` with `data`, `dropped`, `eof`, and absolute `cwd` |
| `terminal_cwd` | `id` | `terminal_cwd` with absolute `path` |
| `terminal_resolve` | `id`, `path` | `terminal_resolved` with a workspace-relative file `path`, or a full one after `allow_outside` |
| `terminal_resize` | `id`, `rows`, `cols` | `ok` |
| `terminal_close` | `id` | `ok` |
| `pty_list` | | `pty_list` with `sessions`; a session whose program reported its state with OSC 7501 has `activity` and an optional `activity_message` |
| `pty_spawn` | optional `agent` name, `size` with `rows` and `cols` | `pty_spawned` with `session` |
| `pty_exchange` | `id`, byte `offset`, `data`, optional `size` | `pty_update` with `data`, next `offset`, `dropped`, `eof`, and absolute `cwd` |
| `pty_resolve` | `id`, `path` | `terminal_resolved` with a workspace-relative file `path`, or a full one after `allow_outside` |
| `pty_close` | `id` | `ok` |
| `client_command_post` | optional `root`, `command` | `client_command_queued` with `id` |
| `client_command_poll` | `after` | `client_commands` with `commands`. Each item has `id` and `command`. |
| `client_command_done` | `id`, optional `result` | `ok` |
| `client_command_status` | `id` | `client_command_state` with `done`, `claimed`, and optional `result` |
| `set_package_enabled` | `id`, `enabled` | `packages`. Turns a package on or off for the open workspace and stops the blocks of one turned off. |
| `install_package` | `url`, optional `git_ref`, `update` | `packages`. See [packages](concepts/packages.md#turning-packages-on-and-off-installing-and-settings). |
| `uninstall_package` | `id` | `packages` |
| `package_settings` | `id` | `package_settings` with `values` (every setting but the secrets, defaults filled in) and `secrets_set` |
| `set_package_settings` | `id`, `values` (`null` clears one) | `package_settings` |

An open connection has one workspace at a time. Daemon configuration requests (`daemon_config`, `daemon_config_update`, `daemon_reload`) act on the daemon configuration file without an open workspace. So does `agent_setup`, which acts on the coding agents' own folders in the daemon user's home: it installs or removes a stub skill (`~/.claude/skills/outpost/SKILL.md`, `~/.agents/skills/outpost/SKILL.md`) and a `SessionStart` hook (`~/.claude/settings.json`, and `~/.codex/hooks.json` when `~/.codex` exists). The stub runs `outpost __skill`, which prints the guide of the `outpost` on the agent's PATH, and the hook runs `outpost __session-start`, which prints where the agent runs only when `OUTPOST_BLOCK` is set. It leaves a settings file that isn't valid JSON alone, follows a link and keeps it, keeps the file's permissions, and removes only outpost's own hook. That file is `OUTPOST_CONFIG`, `$XDG_CONFIG_HOME/outpost/config.json`, or `$HOME/.config/outpost/config.json`. Reloads take effect at once for new shells and changed or removed language servers. Workspace configuration requests (`workspace_config`, `workspace_config_update`) require an open workspace, read and write `<root>/.outpost/settings.json`, and reject executable overrides (`terminal.shell`, `terminal.args`, `lsp`).

Relative `open` paths resolve against the daemon user's home, and the local client makes local paths absolute first. For `list` and `read`, paths are workspace-relative and cannot contain `..`. Entry kinds are `directory`, `file`, and `other`, and directories can contain at most 4,096 entries. The daemon omits names that UTF-8 cannot represent. Reads cover UTF-8 files up to 1 MiB and reject NUL bytes.

Explorer operations use workspace-relative paths, reject overwrites, and block changes to entries that contain unsaved drafts. Delete removes directories recursively.

### Agent requests with an op

`{"type":"agent","request":{"op":…}}` is about the workspace's agent sessions and the agents they run. A session's `live` has what its agent says now: `options` (each `id`, `name`, `role` of `mode`, `model`, `effort`, `permissions` or `other`, `value` and `choices`), `commands`, `usage`, `queue`, `sign_in`, `images`, `sign_out` and `draft`.

| `op` | Fields | Reply |
| --- | --- | --- |
| `catalog` | | `catalog` with `agents`: each configured agent's `name`, `command`, `backend`, `models`, `state` (`ready`, `missing` or `installing`), `program`, `managed` (outpost's own copy), `install` (the version outpost would download), `install_command` (what installs it otherwise), `needs_trust` and `error` |
| `install`, `remove` | `agent` | `done`. Downloads outpost's own copy of the agent's program, or takes it away. The catalog says how far it is. |
| `install_in_terminal` | `agent` | `terminal` with the `id` of the terminal that runs its `install_command` |
| `prepare` | `agent`, optional `cwd` | `session`: a connected session with no message yet, which no list shows. The workspace must be trusted. Asking again returns the same one. |
| `start` | `agent`, `message`, optional `prepared`, `model`, `cwd` | `session` |
| `send` | `id`, `message`, optional `now` | `session`. Queues the message while a turn runs; `now` stops that turn and sends it first. |
| `unqueue` | `id`, `index` | `message` |
| `retry` | `id` | `session`. Sends the last message again after a turn that failed. |
| `choose` | `id`, `option`, `value` | `session` |
| `sign_in` | `id`, `method` | `terminal` with an `id`, or `session` for a method the agent runs itself |
| `sign_out` | `id` | `done` |
| `answer` | `id`, `request_id`, `action` (`accept`, `decline` or `cancel`), optional `content` (a value for each field) | `session` |
| `hand_over` | `id`, `agent` | `session`: a copy of the conversation for another agent |
| `rename` | `id`, `title` | `session` |
| `review` | `id` | `review` with `files`: each `path`, `change`, `additions`, `deletions` and `hunks` (`id`, `line`, `patch`) that nobody kept or undid yet |
| `settle` | `id`, `keep`, optional `path`, `hunk` | `review`. Keeps or undoes one hunk, a file's or all of them. |
| `restore` | `id`, `seq`, optional `check` | `restored` with `files` and `skipped`. Puts files back as they were before the message at `seq`; with `check` it only says which. |

A `message` has `text` and optional `attachments`, each with a `kind` (`file`, `folder`, `image`, `selection`, `changes` or `text`), a `name`, and a `path` or `text`. An image with no path has its bytes in `text` as base64.

The events `question` (`request_id`, `message`, and `fields` or a `url`), `question_answered` and `notice` join the transcript's.

### Git requests with an op

New Git requests are one request, `git`, whose `request` says what it asks for: `{"type":"git","request":{"op":"branches"}}`.

| `op` | Fields | Reply |
| --- | --- | --- |
| `blame` | `path`, optional `text` to blame unsaved text instead of the file, or `revision` to blame the text that the daemon has for the open file at that revision | `commits` (`sha`, `author`, `date_unix`, `summary`, optional `original_path`) and `lines`, runs of `start` (from 0), `count` and `commit`, an index into `commits`. A `sha` of zeros is not committed. Both are empty for a file Git doesn't know. |
| `branches` | | `current` (null when HEAD is detached), `branches` and `truncated`. Each branch has `name`, `kind` (`local`, `remote` or `tag`), `sha`, `summary`, `date_unix`, `is_current`, `elsewhere` (checked out in another worktree), optional `upstream`, `ahead` and `behind`. At most 2000, the newest commit first. |
| `repositories` | | `repositories`, the one around the workspace as folder `""` and those up to four folders below it, each with `folder`, `branch` and `changed`, a count of files. Hidden folders, `node_modules`, `target`, `dist` and `build` are not looked into. |
| `switch` | `name`, optional `create`, optional `from` | `branch`. A remote branch gets a local one that follows it, or switches to the local one of that name. A tag detaches HEAD. Git refuses a switch that would lose changes. |
| `patch` | optional `base` (HEAD), optional `target` (`worktree`), optional `paths` | `patch`, a Git patch of every changed file, and `omitted`, the files left out: those after the first 3 MiB, and untracked files over 256 KiB. Untracked files count as added when the target is the working tree. |
| `commit_paths` | `message`, `paths` | `sha`. Commits these files as they are on disk; the rest of the index stays as it was. Needs the repository root. |

### Git

Git requests use workspace-relative paths and literal pathspecs. `git_diff` compares HEAD, including staged renames and copies, with the working tree. `git_diff_between` compares two refs for one file. A ref kind is `worktree`, `index`, or `commit` with `rev`. The default base is the HEAD commit. The default target is the worktree. `context_path` is the old path of a rename. Text sides stop at 1 MiB. Binary files omit raw bytes. The parent of a root commit has no old side. `git_log` returns at most 200 commits. The default limit is 50. A repository with no HEAD returns no commits. `git_graph` lists commits from all branches in topology order, newest first. The default limit is 200 commits. The maximum limit is 500. The daemon lays out lanes from the newest commit through `skip` plus `limit`, then drops the first `skip` rows. `has_more` is true when another commit exists. To load more, request a larger limit and replace the list. `lane` is the column of the commit dot. A lane `kind` is `pass` (the line continues through the row), `start` (the line begins at the row and goes down), `end` (the line from above ends at the dot), `merge_in` (another line from above joins the dot), or `fork_out` (a connector from the dot to an extra parent). `refs` uses the same branch and tag labels as `git_log`. `git_commit_show` returns one commit message and its files. A revision must not start with `-`. It must not contain a space or `..`. `git_apply_hunk` applies one file patch of at most 512 KiB. The action is `stage`, `unstage`, or `revert`. `git_conflict_stages` returns base, current, and incoming text. A path that is not conflicted sets `conflicted` to false. `git_revert` restores a tracked file to HEAD. That restore includes staged changes. `git_remove_untracked` deletes only an untracked file. `git_commit`, `git_pull`, and `git_push` need the repository root. They set `GIT_TERMINAL_PROMPT` to `0` and `GCM_INTERACTIVE` to `never`. `git_worktree_list` returns each checkout. `path` is absolute. `head` is the commit id. `branch` is null when HEAD is detached. `is_main` marks the primary checkout. `is_current` is true when `path` is the open workspace root. `locked` and `prunable` come from Git. `dirty` counts changed paths. `ahead` and `behind` compare the branch with its upstream. Both are 0 when the branch has no upstream. `git_worktree_add` and `git_worktree_remove` need the repository root and return the new list. `path` is absolute, or relative to the parent directory of the repository. `create_branch` true creates `branch` from optional `base`. `create_branch` false checks out the existing `branch`. Add rejects an invalid branch name and a path that exists and is not an empty directory. Remove refuses the main checkout, a locked checkout, and a checkout with changed or untracked paths. Remove keeps the branch.

Terminals start at the workspace root, and IDs belong to the connection. A read polls and consumes at most 64 KiB of output. `dropped` counts older bytes discarded since the last poll when pending output exceeded 1 MiB. `eof` is true after the PTY closes and the client reads all pending output.

Writes can contain at most 64 KiB. To change the workspace, close its terminals first. Disconnect releases the connection's terminals and workspace.

`terminal_exchange` applies the resize and input before it drains output and reports the shell cwd. Linux tracks the shell process cwd through `/proc`. `terminal_resolve` starts relative paths at that cwd and checks that the connection may read the resolved file.

Workspace PTYs stay open until the client closes them or the daemon exits. A session has a string `id`, `command`, and optional `agent` name. Agent names come from the daemon configuration. Each session also reports `running` or `exited`. An exited session includes `exit_code` when the process has one. A daemon restart starts a new process. Earlier agent conversations are not restored. An exchange replays up to 64 KiB from the caller's byte offset and does not consume bytes for other clients. Start at zero for a fresh view. The daemon keeps the latest 1 MiB per PTY and reports skipped bytes if the requested offset fell out of history.

Clients that share a workspace share buffers. An edit replaces the stored text and must send the current revision. `buffer_patch` sends only the changed spans, one for each caret or replaced match: `start` and `end` are UTF-8 byte offsets into the text at `revision`, the spans are in order and don't overlap, and `digest` is the 64-bit FNV-1a hash of that text. The daemon refuses a patch whose digest does not match, and the client then sends the whole text with `buffer_edit`. The editor text uses LF line endings. The daemon restores the file encoding and the line ending on save. Supported encodings are UTF-8, UTF-16 LE, UTF-16 BE, and Latin-1. `buffer` also reports `bom`, `eol`, `read_only`, and `lossy`. `buffer_reload_as` reads the file again in the named encoding. `buffer_set_format` marks the buffer unsaved when the format changes. `check` reads external changes. `reload` takes the disk copy. `keep` keeps the draft and uses the disk copy as the baseline.

Both conflict choices require the current revision. The daemon checkpoints dirty drafts and pathless untitled buffers (`untitled:<id>`) separately in its private XDG state directory. To save an untitled buffer, promote it to a workspace path first.

Language requests use the daemon buffer at the requested revision. `lsp_request` supports `diagnostics`, `hover`, `completion`, `signature_help`, `definition`, `references`, `implementation`, `document_symbols`, `formatting`, and `inlay_hints` (the whole file, asked of the servers that have `hover`). Hover, completion, signature help, definitions, references, and implementations require a position. Positions are zero-based with `character` measured in UTF-16 code units. `lsp_code_actions` can include diagnostics from the selected range. The daemon forwards a nonempty `only` list as LSP `context.only`. Organize Imports requests `["source.organizeImports"]`. Formatting returns LSP text edits. Workspace edits preview open buffers and disk files, check buffer revisions and disk bytes before commit, and roll back on error. The client uses a separate connection for language operations. A request waits 3 seconds for a server unless the server's `timeout_ms` (100 through 120000) says otherwise.

Opening a matching buffer in a trusted workspace starts the configured servers, using the daemon's cache by default. Connections to the same canonical root share one instance of each server. After an unexpected exit, the daemon reports `restarting` with the failure in `last_error` and the pending attempt in `progress`. It retries after 250 ms, 500 ms, and 1 second, with up to three automatic attempts in a rolling 60-second window. It resends synchronized documents once the server initializes. After exhausting the budget, the server reports `error` and can be started again manually. The daemon retains bounded stderr, `logMessage`, and lifecycle logs. A manual stop cancels pending retries. When the last connection to a root closes or the daemon stops, it sends LSP `shutdown` and `exit`, then kills and reaps children that miss the deadline.

`client_command_post` adds one command to a shared queue. The queue keeps the last 256 commands. `root` null matches every open workspace. A `root` value matches only that workspace root. `client_command_poll` returns commands with an `id` greater than `after` for the open workspace and marks those commands claimed by that connection. A command that no connection claims within 30 seconds stays unclaimed. `client_command_done` stores the optional result. `client_command_status` reports `done`, `claimed`, and `result`.

A `command` is `open`, `open_folder`, `run_action`, `show_buffer`, `open_url`, `show_block` or `block_call`. `block_call` has `id`, `method` and `args`, a call on a block the window reported with `window_blocks`; the window finishes it with `client_command_done` and a JSON result, `{"ok":true,"value":…}` or `{"ok":false,"error":"…"}`, which the daemon returns as the `block_call` request's `block_result` or error. `show_block` has `id` (`terminal:<pty>` or `agent:<session>`) and optional `beside`; its result is `shown`, `no such terminal` or `no such session`. `open` has `path`, optional `line`, optional `column`, and `wait`. `open_folder` has `path`, a folder on the daemon's host that joins the window's workspaces and shows. `run_action` has `action`. `show_buffer` has `title` and `text`. `text` is at most 1 MiB. `open_url` has `url`, an `http:` or `https:` link: the window shows it in a bar with Open in browser, Copy link and Dismiss, and the command's result is `opened`, `copied`, `dismissed`, `no browser` or `open failed`. `outpost open <url>` posts it, and terminals the daemon starts get `BROWSER` set to a script that does the same unless `BROWSER` is already set.

Packages live in `<config dir>/packages/<id>/outpost.json` and, in a trusted workspace, `<workspace>/.outpost/packages/<id>/outpost.json`. The config directory is `OUTPOST_CONFIG`'s parent, `$XDG_CONFIG_HOME/outpost`, or `$HOME/.config/outpost`. `package_list` returns each package's `id`, `name`, `version`, `description`, `source`, `path`, `enabled`, its `kinds` as the manifest lists them (`kind`, `title`, `show` of `view`, `terminal` or `none`, `place` of `dock` or `sidebar`, `run`, `methods` with optional `palette` and `key`, `subscribe`, `autostart`, `opens` with `extensions`, `globs` and `priority`, `languages`, `highlighters`, `roles`, `formats`), `settings`, `requires`, `installed_from`, and `error` or `missing` when it can't run. Opening a workspace, trusting it, and turning a package on start one block of each kind with `autostart` or `place: sidebar` that has none; distrusting the workspace or turning a package off stops its blocks. `block_new` on a `terminal` kind starts a terminal running the kind's program and returns `terminal:<pty>`. Enablement is stored per workspace in `<config dir>/package-state.json`, settings in `<config dir>/package-settings/<id>.json`, readable by the daemon's user only.

Quick Open ranks case-insensitive path matches. Legacy `workspace_search` runs literal case-sensitive search. `workspace_search_query` adds case, whole-word, regex, include and exclude globs, open-buffer search, and `search_id` cancellation. `workspace_replace_preview` stages literal or regex edits. `workspace_replace_apply` checks revisions and disk bytes before commit. Both respect ignore files unless `respect_ignore` is false.

## Files outside the workspace

Every path is inside the workspace, unless the connection sent `allow_outside` after `open`. Then these requests also take the full path of any file that the daemon's user can read: `buffer_*`, `large`, `fs_stat`, `fs_read_range`, `document` and the language requests. `..` stays refused. A file has one name: a full path into the workspace is answered with its relative one, and a link that leads out of the workspace with the full path of its target.

Listing, searching, Git, making, moving and deleting files, and edits of several files at once stay in the workspace. So does `block_call`, with which packages read files. outpost's window sends the request. Its command line doesn't, and agents never get files through the window's connection.

## Event stream

A request connection answers one request at a time, so a client that only polls pays a round trip for every terminal update, and over SSH a slow request delays the polls queued behind it. A window therefore opens a second connection for events. After `hello` and `open`, the client sends `stream_subscribe`. The daemon replies `stream_subscribed`, and from then on the connection is full duplex: the client sends only the fire-and-forget frames below, which get no reply, and the daemon pushes `stream_event` frames as things happen. The request connection keeps working as before, and a client that never subscribes sees no change.

| Client frame | Fields | Effect |
| --- | --- | --- |
| `stream_pty_attach` | `id`, byte `offset` | Push output of a workspace PTY from `offset`. Start at zero for a fresh view. Attaching again moves the offset. |
| `stream_pty_detach` | `id` | Stop pushing output of that PTY. |
| `stream_pty_input` | `id`, base64 `data` (at most 64 KiB), optional `size` with `rows` and `cols` | Apply the resize, then write the input. |
| `stream_watch_commands` | `after` | Claim client commands with an `id` greater than `after` for this workspace, now and as they are posted, and push them. |

Each `stream_event` has an `event` object whose `kind` is one of these:

| Kind | Fields | Meaning |
| --- | --- | --- |
| `pty_output` | `id`, base64 `data`, `offset`, `dropped`, `eof`, absolute `cwd` | New output of an attached PTY. `offset` is the byte offset after `data`. `dropped` counts bytes that fell out of the 1 MiB history before `data`. A frame holds at most 64 KiB. After `eof` the daemon detaches the PTY. |
| `pty_error` | `id`, `message` | An attach or an input for that PTY failed, for example because the PTY closed or the offset is past the end. The PTY is detached. |
| `ptys_changed` | `generation` | The set of workspace PTYs or their running state changed. The client reloads `pty_list`. The first event has generation 0. |
| `lsp_activity` | `generation` | A language server of this workspace sent a message or changed lifecycle state. The client refreshes diagnostics and server status. |
| `lsp_install` | `status` with `server`, `version`, `stage`, and optional `error` | The latest stage of a managed install requested by this workspace. Stages are `downloading`, `verifying`, `extracting`, `ready`, and `failed`. A cache hit can start a server without an install event. The client refreshes diagnostics and server status. |
| `blocks_changed` | `generation` | A package block started, stopped, or pushed a view, title or activity. The client calls `view` again on the package blocks it shows. |
| `files_changed` | `files`, `folders`, `git`, `rescan` | Something changed on disk, whoever changed it: `files` written, created, moved or deleted, `folders` whose entries changed (the root is an empty string), and `git` when the repository's HEAD, index or refs changed. `rescan` means more changed than the lists say (over 400 paths, or notices were lost), so the client looks at everything it shows again. |
| `files_watched` | `complete` | Whether `files_changed` covers the whole workspace. Sent once the first walk ends and when that changes. A client that hears nothing, or `false`, checks for changes itself. |
| `client_commands` | `commands` | Client commands that this stream claimed, in the same shape as `client_command_poll`. |
| `error` | `message` | The daemon could not use a client frame, for example a request type that is not a stream frame. The stream stays open. |

The daemon wakes the stream when PTY output arrives, a PTY starts or exits, a language server speaks, files change on disk, or a client command is posted, and checks it at least once a second. Events coalesce: a burst of output arrives as a few larger `pty_output` frames, and several changes produce one `ptys_changed`. `stream_subscribe` needs an open workspace, and a `stream_*` frame on a connection that has not subscribed is an error. Closing either end ends the stream and its attachments. The daemon watches a workspace's folders only while a stream or an `events_poll` for `files.changed` is connected, one watch for all of them, and leaves out what the ignore rules leave out. It gathers changes for 60 ms, so a checkout or a build arrives as a few events.

## Hosts in one window

A window holds its own workspace's connection and can open more targets beside it (`WorkspaceHost.peerOpen`). Each extra target is a second `Client` with its own `hello` and `open`, so it can be another SSH host, a container or a local folder. A resource names its host as `file://<host>/<path>`, with the host URI-encoded and empty for the window's own (`file:///src/main.rs`). A copy between two hosts reads the source with `fs_read_range` and writes the destination with `fs_write`, a page at a time, folder by folder; it never replaces a file that is there, and it stops past 2000 files or 1 GiB.

## Events from the CLI

`outpost events [--pty <id>]...` (also `outpostd events`) subscribes to the workspace's event stream (`OUTPOST_ROOT`, or the current folder) and prints each `stream_event` as one JSON line, so a script can react to terminals, agent sessions and language servers without polling. With `--pty` it also follows that terminal's output, as `pty_output` lines with the text in `text` instead of base64 `data`.
