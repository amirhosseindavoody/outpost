# Terminals

## They keep running

The daemon owns each workspace PTY. Closing the window, losing the network or switching to another workspace detaches the view; the shell and whatever it runs carry on. The daemon keeps the last 1 MiB of each terminal's output, and a window that attaches again replays from the byte offset it last saw. If its offset has already fallen out of that history, the window shows how many bytes it skipped.

Two windows on one workspace show the same terminals, and typing in either reaches the same shell.

## The window's copy of the scrollback

The window also saves each terminal's scrollback in `state.json`, at most 64 KiB and 4000 lines, with its title, directory and whether it was following output. After a daemon restart, when the old process is gone, the window starts a new shell and shows the saved scrollback above it.

## Resume after a lost shell

A program can register how to start it again with OSC 7577 (for example `claude --resume <id>` or `cwd=/srv/app;npm run dev`). When its shell is lost, the new shell shows a **Resume** bar with the command. Nothing runs until you press **Resume**; **Dismiss** forgets it. An empty OSC 7577 clears the registration when the program exits normally.

![The Resume bar after a daemon restart](../images/terminal-resume.png)

## Reported state and the Activity list

A program that prints OSC 7501 with `idle`, `working`, `blocked`, `error` or `done` (and an optional message):

- shows a colored dot on its tab;
- appears in the **Activity** list, opened from the status bar, grouped by state, with blocked items counted as waiting;
- is visible to `outpost block list` and `outpost block wait`, because the daemon reads OSC 7501 itself, even with no window open.

A terminal that exits reports `done`. A terminal whose program reports nothing counts as idle for `block wait` once its output has been quiet for 3 seconds (`--quiet` changes that).

![The Activity list with a blocked terminal](../images/activity-block.png)

## Keyboard and selection

- Selecting text copies it on release. `Ctrl+Shift+V` pastes, including in bracketed-paste mode. `Ctrl+C` interrupts when the terminal has focus.
- **Keyboard capture** sends every key to the shell, including the app's own shortcuts; `Escape` leaves capture.
- `Ctrl+click` on a path (with `:line:col`, `path(line,col)`, `#L10C2` or a `file://` URI) opens it in the editor.
- **Find** searches the saved scrollback and lists matches; next and previous select them.
- **Hold output** keeps new text from scrolling the view until you choose **Follow output**.
- Programs on the alternate screen get mouse reports (modes 1000, 1002, 1003, SGR) and wheel events; **Select text** turns mouse reporting off so you can select.

## Restart and close

**Restart** replaces an exited shell in the same tab. Closing a tab ends its shell on the daemon. A blocked workspace starts no terminals at all (see [trust](../concepts/trust.md)).

## Programs that listen on ports

A program started from a workspace terminal that listens on a TCP port appears in the status bar's port count and the Ports block. See [ports and tunnels](ports.md).
