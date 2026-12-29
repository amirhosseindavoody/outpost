---
name: outpost-blocks
description: Drive an outpost workspace from a terminal it started: list its terminals and agent sessions, read what a terminal shows, type into it, read files, and open files or run palette commands in the outpost window.
---

# Working with outpost blocks

Every terminal outpost starts has `outpost` on its `PATH`, pointed at the
workspace (`OUTPOST_ROOT`), and `OUTPOST_BLOCK` says which block you run in,
such as `terminal:<id>` or `agent:<id>`. The workspace is made of blocks: its terminals,
its agent sessions, its files and the outpost window. Each block has methods
with JSON schemas for what they take and return.

## Look first

```sh
outpost api list                # every kind of block and its methods
outpost api describe terminal   # one kind, with input and output schemas
outpost api roles               # jobs such as explorer or viewer, and the kinds that fill them
outpost block list              # the blocks open now: id, activity, title
```

Activity is `idle`, `working`, `blocked`, `error` or `done`. A `blocked`
agent session is waiting for someone to approve a step.

## Terminals

```sh
id=$(outpost block new terminal '{"rows":30,"cols":100}')
outpost block call "$id" send '{"text":"cargo test\r"}'
outpost block call "$id" snapshot '{"lines":40}' --raw   # what it shows, as plain text
outpost block call "$id" read '{"offset":0}'             # raw output and the next offset
outpost block call "$id" close
```

A program in a terminal can report its own state with OSC 7501, which the
outpost window shows in its Activity list:

```sh
printf '\033]7501;working\007'
printf '\033]7501;blocked;Approve the migration?\007'
printf '\033]7501;done;All tests pass\007'
```

A long-running program can also register how to start it again with OSC 7577.
If the shell is lost, for example because the daemon restarted, the window
shows the command in the new shell and runs it in the same directory when the
user presses Resume. Send an empty command when the program exits normally:

```sh
printf '\033]7577;claude --resume %s\007' "$session"
printf '\033]7577;cwd=/root/project/app;npm run dev\007'
printf '\033]7577;\007'   # nothing to resume
```

## Working beside other agents

Open a terminal or an agent session next to your own, wait until it is done,
then read what it did. `--beside` uses `$OUTPOST_BLOCK`, the block you run in,
and the window shows the new block in a group to its right. `--show` shows it
without placing it.

```sh
id=$(outpost block new terminal --beside)
outpost block send "$id" 'cargo test' --submit       # types the line and presses Enter
outpost block wait "$id"                              # until its output settles
outpost block call "$id" snapshot '{"lines":40}' --raw

id=$(outpost block new agent '{"agent":"Codex","prompt":"Review src/lib.rs"}' --beside)
outpost block wait "$id" --for done,blocked --timeout 900
outpost block call "$id" transcript '{"after":0}'
```

`block wait` prints the id and the state it stopped on. It waits for a busy
block to reach `idle`, `done`, `blocked` or `error` (or the states you name with
`--for`). A terminal whose program reports nothing counts as idle once its
output has been quiet for `--quiet` seconds (3 by default). It prints `closed`
when the block goes away, and fails after `--timeout` seconds.

## Agent sessions

```sh
id=$(outpost block new agent '{"agent":"Claude Code","prompt":"Tidy the README"}')
outpost block call "$id" status
outpost block call "$id" transcript '{"after":0}'
outpost block call "$id" prompt '{"text":"Now add a changelog"}'
```

When a session asks for permission, every outpost window of the workspace shows
the question, and you can answer it from the CLI too. The first answer wins:

```sh
outpost block call workspace prompts                                  # what sessions wait on
outpost block call "$id" answer '{"request":"7","option":"allow-once"}'
outpost block call "$id" answer '{"request":"7"}'                     # decline
```

## Files and the window

```sh
outpost block call files list '{"path":"src"}'
outpost block call files read '{"path":"README.md"}'
outpost block call files selection      # what the user selected in the explorer
outpost block call files touched        # files agent sessions read or edited lately
outpost block call workspace open '{"path":"src/main.rs","line":12}'
outpost block call workspace run '{"action":"open-settings"}'
```

`workspace run` takes the id of a command in the window's palette.

## What the window shows

The window serves blocks of its own: every file open in the editor (`editor:<path>`), viewers (`table:`, `image:`, `hex:`, `ansi:`, `archive:`, `pdf:`, `word:`, `sheet:`, `large:` and the path), diffs, explorers in the dock, and `settings`, `history`, `ports`. They show in `outpost block list` while the window has them open, and calls on them go to the window, so they need one open on the workspace.

```sh
outpost block call editor:src/main.rs text        # the buffer, unsaved edits included
outpost block call editor:src/main.rs selection   # carets and selected text, 1-based
outpost block call editor:src/main.rs goto '{"line":40}'
outpost block call editor:src/main.rs save
outpost block call table:data/cities.csv describe
outpost block call settings close
outpost block call dock list                                   # the dock's tabs, and blocks a swap hid
outpost block call dock open '{"id":"terminal:3","place":"right"}'
outpost block call dock swap '{"id":"agent:2","into":"terminal:3"}'   # terminal 3 keeps running
```

Several calls in one go, each answered even if one fails:

```sh
outpost block batch '[{"id":"files","method":"selection"},{"id":"workspace","method":"prompts"}]'
```

To react instead of polling, follow the workspace's events as JSON lines:

```sh
outpost events --topic file.saved,agent.status
```

## Package blocks

Packages add block kinds named `<package>/<kind>`, such as `dev.outpost.counter/counter`. `outpost api list` shows them with their methods. Each block runs as its own program:

```sh
id=$(outpost block new dev.outpost.counter/counter --show)
outpost block call "$id" increment
outpost block call "$id" view      # the view it pushed last, its title, activity and log
outpost block call "$id" close
```

