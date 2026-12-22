# Terminals

A terminal in outpost is a PTY that the **daemon** runs, not the window. The window attaches to it, draws it and sends keys. That is why a terminal keeps running when you close the window, lose the network or switch workspaces, and why a second window shows the same terminal.

## Where terminals show

- **The terminal panel** under the dock holds terminals as tabs and splits (right or down). It opens with **New terminal** and collapses when it has none.
- **The dock**: a terminal's menu has **Move to Editor Area**, which makes it a `block:terminal:<pty>` tab beside files; **Move to Panel** sends it back. A terminal a script opens with `outpost block new terminal --show` opens in the dock.

![A terminal moved into the dock, with its Move to Panel button](../images/terminal-in-dock.png)

## What a terminal gets

The shell comes from the daemon config (`terminal.shell` and `terminal.args`), never from the workspace. It starts in the workspace root, with `OUTPOST=1`, `OUTPOST_ROOT`, `OUTPOST_BLOCK=terminal:<id>`, `outpost` on `PATH` and `BROWSER` pointed at the window. In a trusted workspace it also gets the project's environment (see [trust](trust.md#environment-activation)).

## Reporting state

Programs talk back to outpost through OSC escape sequences, which the window and the daemon read before the terminal draws them:

| Sequence | Effect |
| --- | --- |
| OSC 0 / OSC 2 | Sets the tab title. |
| OSC 7 | Sets the terminal's directory (otherwise the daemon follows the shell through `/proc`). |
| OSC 52 | Copies up to 256 KiB to the clipboard. Reads are not answered. |
| OSC 7501 | Reports a state: `idle`, `working`, `blocked`, `error` or `done`, with an optional message. It shows as a dot on the tab, in the **Activity** list, and in `outpost block list`. The daemon reads it too, so it works with no window open. |
| OSC 7577 | Registers a command to resume the program if its shell is lost, such as after a daemon restart. The window offers a **Resume** button in the new shell. An empty command clears it. |

```sh
printf '\033]7501;blocked;Approve the migration?\007'
printf '\033]7577;cwd=/srv/app;npm run dev\007'
```

## Scripting terminals

Every terminal is a block that the CLI can drive:

```sh
id=$(outpost block new terminal --beside)
outpost block send "$id" 'cargo test' --submit
outpost block wait "$id"
outpost block call "$id" snapshot '{"lines":40}' --raw
```

See the [agent guide](../agents/SKILL.md) for every method, and [terminal behavior](../behavior/terminals.md) for scrollback, restarts and limits.
