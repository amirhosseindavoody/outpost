# Extensions

## When extension programs run

| Contribution | Runs when | Limits |
| --- | --- | --- |
| Command | You pick it in the palette or press its key. | Stops after 30 seconds or 1 MiB of output. |
| Sidebar section | The explorer shows it, and when you press its refresh button. | As commands. |
| Form block | It opens, and whenever a button calls one of its methods; each call runs the program once with `{"method","args"}` on stdin and reads one JSON value. | Trusted workspaces only. |
| Tui block | It opens, in a terminal tab in the dock, with `OUTPOST_BLOCK` (and `OUTPOST_BLOCK_PATH` when an opener opened it on a file). | Trusted workspaces only. |
| Event handler | An agent session's status changes, a terminal reports a state or exits, or a file is saved. The event arrives as one JSON object on stdin. | Runs with or without a window. Stops after 30 seconds; at most 8 run at once. |

Every program runs in the workspace root, on the daemon's host, with the extension's settings as `OUTPOST_SETTING_<KEY>` (a switch as `1` or `0`) and its folder as `OUTPOST_EXTENSION_DIR`. `${extension}` in a `run` list is replaced by that folder.

## What stops an extension

- **Not trusted**: a workspace extension doesn't load until the workspace is trusted, and no extension's blocks run in an untrusted workspace.
- **Turned off** for this workspace in Settings ▸ Extensions.
- **A broken manifest**: the extension shows in the list with the error.
- **Missing requirements**: `requires` names something the host or window lacks (a program on `PATH`, an operating system, a protocol version, a window feature). Its commands, blocks and handlers don't run, and Settings greys it out with what is missing, rather than letting it fail when used.

![An extension greyed out with the requirement it misses](../images/settings-extension-requires.png)

## Keys

An extension's keybinding runs one of its commands. The window never gives an extension a key that outpost or you already bind, so installing one can't take over a shortcut you use.

## Installing from Git

**Settings ▸ Extensions ▸ Install from Git** asks before it installs. The daemon then:

- clones the URL (https, ssh or `user@host:path`) shallowly, with no submodules and no hooks, in at most 2 minutes; `file:` and `ext:` transports are refused;
- reads the id from its `extension.json` and moves it into the host's user extensions folder, dropping `.git` and recording the URL and commit;
- refuses an id that is already there, unless you update an extension that was itself installed from a URL;
- turns it on for the current workspace.

Uninstall removes only extensions installed this way, with their settings.

## Settings and secrets

The form under an extension's row edits its settings. Values are saved on the daemon's host in `extension-settings/<id>.json`, readable by the daemon's user only. Secrets are never sent back to the window: the form only shows whether each one is set.
