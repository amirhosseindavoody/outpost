# Limits

Every fixed size, count and timeout in outpost, in one place. The page each row comes from has the context.

## Protocol and files

| Limit | Value | Notes |
| --- | --- | --- |
| Frame size | 1 byte to 8 MiB | [Protocol](../architecture/protocol.md#frames) |
| Entries listed per folder | 4,096 | |
| Plain `read` of a file | UTF-8, up to 1 MiB, no NUL bytes | |
| Buffer (text editor) | up to 1 MiB; larger files open in the large file view | [Files and saving](files-and-saving.md#large-files) |
| Large file page | up to 1 MiB per read | |
| Large file search and line count | 64 MiB per step | |
| Files searched, or listed for Quick Open | 1,000,000 | |
| File searched | up to 16 MiB; larger ones are left out and the results say so | |
| Results of one search | 500 | |
| Large file edit | up to 4 MiB of text per edit | |
| Large files open per connection | 16 | |
| `fs_read_range` / `fs_write` | up to 1 MiB per call | |
| Image pasted into a Markdown file | up to 32 MiB | [Editor](../ui/editor-and-viewers.md#markdown) |
| Image in the Markdown preview or the image viewer | up to 32 MiB | [Editor](../ui/editor-and-viewers.md#markdown) |
| Archive listing | 10,000 members | [Openers](../concepts/openers.md) |
| Tar read to find a member | up to 1 GiB | |
| Workspaces loaded in a window | 8; one more unloads the one that was away longest | [Switching workspaces](connection-and-restore.md#switching-workspaces) |
| Folders watched for changes | 30,000 per workspace, and the kernel's limit per user | [Files and saving](files-and-saving.md#changes-made-outside-outpost) |
| Changed paths named at once | 400; past that, "look at everything" | |
| Time a burst of changes is gathered | 60 ms | |
| Copy between hosts | 2,000 files or 1 GiB | [Connections](../architecture/connections.md#several-hosts-in-one-window) |
| Git diff side | 1 MiB of text | |
| `git_log` | 50 commits by default, 200 at most | |
| Git graph | 200 commits by default, 500 at most | |
| Hunk patch | 512 KiB | |

## Terminals

| Limit | Value | Notes |
| --- | --- | --- |
| Output history the daemon keeps per terminal | 1 MiB | [Terminals](terminals.md) |
| Output per event frame or read | 64 KiB | |
| Input per write | 64 KiB | |
| Scrollback the window saves per terminal | 64 KiB and 4,000 lines | |
| OSC 52 clipboard copy | 256 KiB | [Terminal concepts](../concepts/terminals.md#reporting-state) |
| Quiet time before `block wait` treats a silent terminal as idle | 3 s (`--quiet`) | |

## Agents

| Limit | Value | Notes |
| --- | --- | --- |
| Sessions per workspace | 8, forks included | [Agent behavior](agents.md) |
| Side questions per session | 8; a ninth closes the oldest idle one | |
| How long the explorer remembers agent reads and edits | 15 minutes | |
| Messages that wait in a session | 20 | |
| Attachments on a message | 32, a picture up to 5 MiB, uncommitted changes up to 200 KiB | |
| Files in the change review | 1,000 of up to 1 MiB each; text kept for going back, 32 MiB | |
| Events kept of a session | 4,000, pieces of one reply joined | |
| An agent with nothing to do | stops after 45 minutes; the next message starts it again | |
| A new session's agent without a first message | stops after 15 minutes | |

## Packages

| Limit | Value | Notes |
| --- | --- | --- |
| A call on a package block | 30 s for its answer, 1 MiB per line | [Packages](../concepts/packages.md) |
| Package blocks per workspace | 32 | |
| Git install | 2 minutes, shallow clone | |
| Opener priority | -1000 to 1000 | [Openers](../concepts/openers.md) |

## Window, daemon and connections

| Limit | Value | Notes |
| --- | --- | --- |
| Reconnect backoff | 500 ms doubling to 15 s | [Connection and restore](connection-and-restore.md) |
| Diff tabs restored | 16 | |
| Client-command queue | the last 256 commands; unclaimed after 30 s | [Protocol](../architecture/protocol.md#client-commands) |
| `show_buffer` text | 1 MiB | |
| Dock layout kept on the daemon | 1 MiB | |
| Explorer selection reported to the daemon | 1,000 paths | |
| Language server request timeout | 3 s, or the server's `timeout_ms` (100 to 120,000) | [Language servers](language-servers.md) |
| Language server automatic restarts | 3 in any 60 s (after 250 ms, 500 ms, 1 s) | |
| Environment activation per tool | 5 s | [Trust](../concepts/trust.md#environment-activation) |
| SSH tunnel start | 15 s | [Ports](ports.md) |
| Editor macro | 32 commands | |
| Daemon memory sample | every 2 s | [The daemon](../architecture/daemon.md#lifecycle) |
