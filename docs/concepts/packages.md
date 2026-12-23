# Packages

A **package** is a folder whose `outpost.json` lists block kinds, and nothing else. Each kind becomes part of the [block registry](blocks.md#the-block-registry) as `<package id>/<kind>`, and each block of it runs as its own program on the workspace's host. That program keeps its own state, pushes what it wants to show whenever it likes, answers calls on its methods, and calls other blocks the same way an agent does. Outpost needs no new code to host it.

## Where packages come from

| Folder | Loads |
| --- | --- |
| `<config dir>/packages/<id>/` on the host | In every trusted workspace. |
| `<workspace>/.outpost/packages/<id>/` | In that workspace, once it is trusted. A workspace package hides a user package with the same id. |

Package blocks run only in trusted workspaces, because their programs run in the workspace's root. The folder's name must be the package's id.

## A manifest

```json
{
  "outpost": 2,
  "id": "dev.outpost.counter",
  "name": "Counter",
  "version": "1.0.0",
  "requires": ["program:python3"],
  "blocks": [
    {
      "kind": "counter",
      "title": "Counter",
      "show": "view",
      "run": ["python3", "${package}/counter.py"],
      "methods": [
        { "name": "increment", "description": "Adds one.", "input_schema": { "type": "object" } }
      ]
    }
  ]
}
```

- `show` is `view` (the block pushes a view that the window draws in the dock) or `none` (a service with no pane that runs in the background).
- `run` is the program and its arguments; `${package}` is the package's folder.
- `methods` are what callers can call, with JSON schemas. Every block also has `view` and `close`, which the daemon answers itself, and its kind has `new`.
- `requires` lists `protocol:<n>`, `program:<name>`, `os:<name>` or `client:<feature>`. A package whose requirements aren't met doesn't run.

`docs/examples/packages/dev.outpost.counter` is a complete package. Copy it into `<config dir>/packages/` to try it: **Open Counter** in the palette starts one in the dock.

## How a block talks

A block's program reads and writes JSON lines on stdin and stdout. What it writes to stderr is kept as its log, and the last lines show in the dock when the program stops.

| From the daemon | Meaning |
| --- | --- |
| `{"type":"start","id","kind","params","root"}` | The first line: the block's id and what `new` was given. |
| `{"type":"call","req":n,"method","args"}` | Someone called a method. Answer with a `result` for the same `req`. |
| `{"type":"result","req":n,"value"}` or `{…,"error"}` | The answer to a call the block made. |
| `{"type":"event","topic","data","seq"}` | Something happened in the workspace that the block subscribed to. |

| From the block | Meaning |
| --- | --- |
| `{"type":"result","req":n,"value"}` or `{…,"error"}` | The answer to a call on it. |
| `{"type":"view","tree":{…}}` | What to show, at any time. |
| `{"type":"title","title"}`, `{"type":"activity","activity"}` | Its tab title, and `idle`, `working`, `blocked`, `error` or `done`. |
| `{"type":"call","req":n,"target","method","args"}` | Calls a method on any block, such as `files` `list` or `editor:src/main.rs` `selection`. |
| `{"type":"new","req":n,"kind","args"}` | Starts a block. |
| `{"type":"list","req":n}` | The workspace's blocks. |
| `{"type":"batch","req":n,"calls":[{target, method, args}, …]}` | Several calls at once; the result is one `{value}` or `{error}` per call. |
| `{"type":"subscribe","topics":[…]}` | The events to receive from now on, replacing the manifest's `subscribe`. |

### Events

A block hears about the workspace without anyone calling it. List the topics in the kind's `"subscribe"`, or send `subscribe` later: `file.saved`, `selection.changed`, `agent.status`, `agent.touched`, `terminal.activity`, `terminal.exit`, `block.opened`, `block.closed` and `layout.changed`. Scripts and agents follow the same events with `outpost events --topic file.saved,agent.status`.

### The dock

The window serves a `dock` block, so a block can arrange what the user sees: `dock` `list`, `open` (`id`, with `place` `tab`, `right` or `below`, and `beside`), `focus`, `close`, and `swap` (`id`, `into`), which shows a block in another's place. The block that is swapped out keeps running out of sight, and `open` or another swap shows it again.

A block's own calls go through the daemon's socket like any other client's, so a block can do nothing that `outpost block` can't. A call on a block waits 30 seconds for its answer. A program that waits on a call while it reads its stdin on the same thread can't answer calls in the meantime, so run calls on another thread.

## A view

A view is `{"title"?, "items": [...]}`. An item is one of:

| Item | Fields |
| --- | --- |
| `text` | `text`, `style` (`body`, `heading`, `muted`, `code`) |
| `markdown` | `text` |
| `code` | `text`, `language` |
| `list` | `items`: strings or `{label, detail?, method?, args?}` |
| `table` | `columns`, `rows` |
| `tree` | `nodes`: `{label, detail?, icon?, children?, method?, args?}` |
| `input` | `name`, `label?`, `value?`, `placeholder?` |
| `button` | `label`, `method`, `args?`, `primary?` |
| `toolbar` | `items`: buttons |
| `image` | `path` |

A button, or a list or tree row with a `method`, calls that method with its `args` and `inputs`, what the inputs hold by name. The window draws a new view when the block pushes one. Items the window doesn't know are left out.

## Limits

At most 32 package blocks run in one workspace. A line is at most 1 MiB, and the daemon keeps a block's last 200 log lines. A package lists at most 32 block kinds of at most 64 methods each.
