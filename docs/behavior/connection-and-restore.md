# Connection, reconnect and restore

## The connection drops

When a daemon connection of a workspace fails (end of file, a broken pipe, a socket error), the window:

1. drops that workspace's connections and pauses editor and terminal requests and the event stream;
2. shows **Reconnecting** in the status bar and retries with exponential backoff from 500 ms up to 15 s (**Reconnect now** retries at once);
3. on reconnect, pushes unsaved edits back to the daemon for each file whose disk copy hasn't changed. If a file changed on disk meanwhile, the local draft is kept and marked stale, and you choose which to keep (see [files and saving](files-and-saving.md#conflicts));
4. reattaches terminals from the byte offset it had, so output that arrived meanwhile replays.

Terminals and agent sessions keep running on the daemon the whole time.

Every workspace that is [loaded](#switching-workspaces) from the same machine loses it at once. One of them asks for it, the one on screen if it is there, so that a password or a code is asked once. The others connect when the machine answers.

## The window closes

Nothing on the daemon stops. The next window on the same workspace restores, from `state.json`:

- the open tabs, the pinned tabs and the active one;
- the dock layout: groups, splits and which blocks are in them (falling back to the copy the daemon keeps, so a second window starts like the first);
- the explorer folder and the sidebar tab and width;
- the terminal panel's splits and which shell each pane shows;
- up to 16 diff tabs.

Where the views of the sidebars are, which are folded, and the width of the second sidebar are saved once for all workspaces, so [the list of workspaces](../ui/sidebar.md#workspaces) stays where it is when you switch.

`outpost --restore` reopens the last target.

## Switching workspaces

The window keeps the workspaces you visit loaded. A workspace out of sight keeps its connections, tabs, caret, scroll places, unsaved text and terminals, and goes on hearing of changed files and of its agents. Going back to it only shows it, and the keyboard is where it was. Nothing connects, and the slowness of the link to its machine doesn't matter.

- **The first visit** connects and restores what was saved for that workspace. The workspace you come from stays on screen, and works, until the new folder is there. If it can't be opened, or its machine has a daemon that has to be replaced first, you stay where you are and the window says so.
- **Eight workspaces stay loaded.** A ninth unloads the one that was away longest: its edits go to the daemon, its connections close, and its terminals and agents go on there. The next visit restores it as a first visit does. One whose edits conflict stays loaded.
- **Only the workspace on screen has the keyboard**, and only that one looks for new ports and for what agents touched. A link that a program in another one wants to open is offered on screen, and a file that `outpost open` shows in another one is named in the bar at the top. What an agent in another one asks shows there too, with the name of its workspace, and can be answered without going there.
- **Stopping or restarting the server** counts for every loaded workspace on that machine.
- Closing the window unloads all of them. The next window starts with the one that was last on screen.

## The daemon restarts

A daemon restart (a crash, `outpost restart`, a reboot of the host) ends every PTY and agent process. Afterwards:

- each terminal pane starts a new shell and shows the saved scrollback above it (at most 64 KiB and 4000 lines per terminal, kept by the window). A program that registered a resume command with OSC 7577 gets a **Resume** bar in the new shell; nothing runs until you press it;
- agent sessions show as stopped with their transcripts. The next prompt starts the agent again and resumes its own session when the agent supports it; otherwise the daemon sends a short part of the saved conversation as context;
- unsaved drafts come back from the daemon's checkpoints, and journaled edits to large files can be recovered or discarded.

## The daemon on an SSH host is a different version

The protocol handshake is strict, so the window installs a matching daemon first. If an older daemon is running with clients attached, the window asks **Replace the running daemon on …?** before it replaces it, because replacing it disconnects those clients and closes their terminals. **Cancel** leaves the host alone.

The same goes for this computer. An update leaves the old daemon running with its terminals. If it speaks another protocol, the window asks to replace the daemon on this computer when it opens a local folder, and `outpost stop` and `outpost restart` end it by its process, since it takes no request from the new version.

## Stop, restart, reload

| Action | Effect |
| --- | --- |
| `outpost reload` or Save in Settings | Re-reads the daemon config. New shells and changed language servers use it; nothing restarts. |
| `outpost restart` | Stops the daemon, waits for its lock, starts a new one. As a daemon restart above. |
| `outpost stop` | Shuts down language servers, removes the socket, exits. The next client starts a new daemon. |
