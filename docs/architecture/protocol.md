# The protocol

The CLI, the desktop app and the SSH gateway all speak one protocol. This page explains its shape. Every request and field is listed in the [protocol reference](../PROTOCOL.md), which also gives the current version number.

## Frames

A frame is a 4-byte big-endian length followed by that many bytes of UTF-8 JSON, from 1 byte to 8 MiB. Binary data, such as terminal bytes, travels as base64. End of file between frames closes the stream; a short header or body is an error.

The same frames travel over the Unix socket and to another computer, where [one connection carries many](connections.md#one-connection-per-machine).

## Handshake

The first frame must be `{"type":"hello","version":N}`. The daemon answers with its own version and closes the stream if they differ. That strict check is why the app installs a matching daemon on SSH hosts before it connects (see [connections](connections.md#ssh)).

Next comes `open` with a path, which sets the connection's workspace. The client library sends both frames at once, so that a connection to another computer costs one round trip. Most requests need an open workspace; daemon configuration and agent setup requests don't.

## Requests

A plain connection is strictly one request, one reply. Errors come back as `{"type":"error","message":…}` and leave the stream open.

Requests fall into families, each with its section in the reference:

| Family | Examples |
| --- | --- |
| Files and explorer | `list`, `list_many`, `fs_stat`, `fs_read_range`, `fs_write`, `explorer_rename`, `archive_list` |
| Buffers and large files | `buffer_open`, `buffer_patch`, `buffer_save`, `large` |
| Search | `quick_open`, `workspace_search_query`, `workspace_replace_preview` |
| Git | `git_status`, `git_diff`, `git_graph`, `git_apply_hunk`, `git_worktree_add` |
| Language servers | `lsp_request`, `lsp_rename`, `lsp_server_status` |
| Terminals | `pty_list`, `pty_spawn`, `pty_exchange`, `listening_ports` |
| Agents | `agent_list`, `agent_list_all`, `agent_permission`, `prompt_list`, `agent_touches`, `agent_setup`, `agent` with an `op` |
| Blocks and layout | `block_kinds`, `block_list`, `block_new`, `block_call`, `layout_get`, `layout_set`, `selection_set` |
| Daemon, workspace and trust | `daemon_status`, `daemon_config_update`, `workspace_config`, `workspace_trust_set` |
| Packages | `package_list`, `set_package_enabled`, `install_package`, `package_settings` |
| Client commands | `client_command_post`, `client_command_poll`, `client_command_done` |

## The event stream

A window opens a second connection and sends `stream_subscribe` after `open`. From then on that connection is full duplex:

- The client sends fire-and-forget frames: attach to a PTY from a byte offset, detach, send input (with an optional resize), and watch client commands.
- The daemon pushes `stream_event` frames: `pty_output`, `pty_error`, `ptys_changed`, `lsp_activity`, `lsp_install`, `client_commands` and `error`.

This removes a round trip per terminal update over SSH, and terminal output never waits behind a slow search. `outpost events` prints the same events as JSON lines for scripts.

## Client commands

The CLI drives a window through a queue the daemon keeps. `outpost open`, `outpost run`, `outpost show` and `outpost open <url>` post a command (`open`, `open_folder`, `run_action`, `show_buffer`, `open_url`, `show_block`). A window of that workspace claims it, does it, and posts a result, which `outpost open --wait` waits for. A command nobody claims within 30 seconds stays unclaimed.

## The block API

`block_kinds`, `block_list`, `block_describe`, `block_new` and `block_call` expose the workspace as typed blocks with JSON Schema methods. The CLI wraps them as `outpost api …` and `outpost block …`; see [blocks](../concepts/blocks.md) and the [agent guide](../agents/SKILL.md).

## Versioning

Every change to a request or response bumps the version, and the reference notes what changed. Because the handshake is strict, the desktop app, the CLI and the daemon on a host must be the same release; the app takes care of that for SSH hosts.
