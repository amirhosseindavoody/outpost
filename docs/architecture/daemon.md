# The daemon

`outpostd` owns everything about a workspace that should survive a closed window. It runs on Linux, macOS and Windows, as the user who owns the code. What differs between them is in `crates/outpostd/src/host.rs`: private files, programs, process groups and how a path is written. On Windows a terminal is a ConPTY with PowerShell (or `terminal.shell`), and the daemon can't tell which folder its shell moved to: links in it are looked up from the workspace's root.

## Starting and finding it

| Mode | What it does |
| --- | --- |
| `outpostd` or `outpostd --socket` | Listens on `outpostd.sock` in the runtime folder. |
| `outpostd --multiplex` | The SSH gateway: joins each channel of a window's one connection to the socket, starting the daemon if it isn't running (`bridge.rs`). |
| `outpostd --stdio` | One connection over standard input and output, for scripts and tests. |
| `outpostd open`, `run`, `show`, `block`, `events` | The same client commands as the `outpost` CLI, for hosts that only have the daemon. |
| `outpostd --version` | Prints the version and the protocol number. |

The runtime folder is `$OUTPOST_RUNTIME_DIR`, else `$XDG_RUNTIME_DIR/outpost`, else `/tmp/outpost-<uid>`. It must be a private folder owned by the daemon's user (mode `0700`), or the daemon refuses to use it. It holds the socket, the `outpostd.lock` file and, after a clean stop, `memory.log`.

The lock is taken when the daemon starts and held until it exits. A second daemon waits for it, so two clients that start at the same moment get one daemon. `outpost restart` waits for the lock to be released before it starts the replacement.

## What it keeps

Per connection: the open workspace and that connection's own terminals.

Per workspace root, shared by every connection to it:

- **Buffers**, with revisions, the encoding and line ending each file had, and checkpoints of unsaved drafts in the state folder. See [files and saving](../behavior/files-and-saving.md).
- **Workspace PTYs**, each with its last 1 MiB of output and the state its program reported with OSC 7501. See [terminals](../concepts/terminals.md).
- **Language servers**: one process per server per root. See [language servers](../behavior/language-servers.md).
- **Agent sessions** and their transcripts, plus the files each session read or edited in the last 15 minutes. See [agent sessions](../concepts/agents.md).
- **The trust choice** for the root. See [trust](../concepts/trust.md).
- **The dock layout** a window last saved, so another window can start from it.
- **The explorer selection** a window last reported, for agents that ask what the user selected.

For the whole daemon: its configuration file, the package blocks it runs, the client-command queue (the last 256 commands that `outpost open`, `run` and `show` posted), and the event pulse.

## Watching the workspace

`watch.rs` reads inotify on one thread per workspace, shared by every event stream of it, and stops when the last one closes. It watches the folders the ignore rules leave in, plus the files in `.git` that say what is checked out and staged. What happened within 60 ms becomes one batch: files, folders whose entries changed, whether the repository moved, or `rescan` when notices were lost. A stream that falls behind gets the batches it missed as one, so a slow connection never queues work. The daemon runs Git with `GIT_OPTIONAL_LOCKS=0`, because a status that rewrote the index would wake the watch again.

## How it pushes changes

PTY readers, language-server readers, agent sessions and the client-command queue all wake one shared pulse. Each subscribed connection wakes on it, collects what changed since its last pass, and writes events. The pass also runs once a second as a backstop. Bursts coalesce: lots of output becomes a few larger frames. See [the event stream](protocol.md#the-event-stream).

## The block registry

The daemon describes its workspace as blocks: `terminal:<id>`, `agent:<id>`, `files` and `workspace`, plus package blocks. Each kind lists its methods with JSON Schemas for their input and output, and `block_call` checks arguments against the schema before it runs a method. That is what lets a script or an agent in a terminal drive the workspace with `outpost block …` without a window. See [blocks](../concepts/blocks.md).

## Programs it starts

Every terminal shell and agent session the daemon starts in a workspace gets:

- `OUTPOST=1`, `OUTPOST_ROOT` (the workspace root) and `OUTPOST_BLOCK` (its own block id, such as `terminal:3`).
- `outpost` on `PATH`, pointed at this workspace.
- `BROWSER` set to a script that shows links in the window, unless `BROWSER` is already set.

Package programs get their settings as `OUTPOST_SETTING_<KEY>` and their folder as `OUTPOST_PACKAGE_DIR`. In a trusted workspace, new terminals also get the project's environment: `.venv/bin`, mise, direnv, pipenv or poetry. See [trust](../concepts/trust.md).

## Lifecycle

- `outpost status` reports the PID, version, protocol, uptime, active sessions and config path.
- `outpost reload` re-reads the config: new shells and changed language servers use it at once.
- `outpost stop` shuts down language servers, removes the socket and exits.
- The daemon samples its resident memory every 2 seconds and writes the peak and average to `memory.log` when it stops cleanly.

A restart ends every PTY and agent process. The window starts new shells and shows the saved scrollback above them, and agent sessions resume on the next prompt. See [connection and restore](../behavior/connection-and-restore.md).
