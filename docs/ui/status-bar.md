# Status bar and notice bars

## The status bar

![The status bar](../images/ui-status-bar.png)

From left to right; items appear only when they have something to show.

| Item | Shows | Click |
| --- | --- | --- |
| Branch | The Git branch | Opens Source Control |
| Host | **Local**, or the SSH host or container | |
| Zoom | UI and content zoom, when not 100% | |
| Environment | The project environment found in a trusted workspace (such as `.venv` or mise) | |
| Connection | **Connected**, or the reconnect state | **Reconnect now** while it is retrying |
| Dev container | The container a workspace runs in | Container actions |
| Trust | **Restricted** or **Blocked** | Trust, restrict or block the workspace |
| Ports | How many ports programs in terminals listen on | Opens the Ports block |
| Activity | **Activity**, or how many items are waiting | Opens the Activity list |
| Problems | Error and warning counts | Toggles the Problems panel |
| LSP | How many language servers run, or their trouble | Opens the Language servers panel |
| Cursor | Line and column | |
| Language | The language mode of the active file | |
| Folds, read-only | When the file has folds or can't be edited | |
| Encoding, line ending | Such as `UTF-8` and `LF` | |

## Notice bars

Bars appear between the title bar and the rest of the window when something needs you, and go away once it's handled.

| Bar | When | Buttons |
| --- | --- | --- |
| Permission request | An agent session waits for approval and isn't the session on screen | The agent's options, **Open session** |
| Link | A program in a terminal opened a link (`$BROWSER` or `outpost open <url>`) | **Open in browser**, **Copy link**, dismiss |
| Notice | Something you may want to know, such as a new listening port | dismiss |
| Daemon upgrade | The SSH host runs another daemon version with clients attached | **Replace and connect**, **Cancel** |
| Error | A request failed | **Retry** and **Show Log** for a dev container |
| Trust banner (above the dock) | The workspace is blocked | **Trust**, **Restrict**, **Block** |

![A link from a terminal offered at the top of the window](../images/url-offer.png)

## The Ports block

![The Ports block](../images/ports-block.png)

Each port shows its number, the program, its address and the terminal that started it, with **Open in browser** and **Copy address**, and **Stop** for an SSH tunnel. See [ports and tunnels](../behavior/ports.md).
