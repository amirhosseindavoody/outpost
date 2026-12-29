# Status bar and notice bars

## The status bar

![The status bar](../images/ui-status-bar.png)

The left side is about the workspace and the right side about the file on screen. Items appear only when they have something to show, and each one's name shows when you point at it.

| Left | Shows | Click |
| --- | --- | --- |
| Host | A laptop symbol for this computer, or the SSH host's or container's name. When the connection drops, the item is filled with color and says what is happening. | Opens the project switcher |
| Reconnect | While the connection is down | Reconnects now, or starts the server |
| Dev container | The container a workspace runs in, or that it could | Reopens the workspace in it |
| Trust | **Restricted** or **Blocked** | Trust, restrict or block the workspace |
| Branch | The Git branch, with `*` when files have changed | Lists the branches and tags to switch to, the newest first; type a new name to make a branch |
| Sync | Commits to pull and to push, such as `2↓ 1↑` | Pull, push, or show the history |
| Problems | Error and warning counts | Toggles the Problems panel |
| Ports | How many ports programs in terminals listen on | Opens the Ports block |
| Zoom | The zoom, when it isn't 100% | Resets it |

| Right | Shows | Click |
| --- | --- | --- |
| Blame | Who last changed the caret's line and when, such as `Ada, 3 days ago` | Opens that commit |
| Bookmarks and macros, folds, read-only | When the file has any | |
| Cursor | Line and column, and how much is selected | Goes to a line, or `line:column` |
| Indentation | Tabs, or how many spaces, read from the file | |
| Encoding | Such as `UTF-8` | Reopens or saves the file with another encoding |
| Line ending | `LF` or `CRLF` | Changes it |
| Environment | The project environment found in a trusted workspace (such as `.venv` or mise) | |
| Language servers | A braces symbol, colored when one is in trouble | Opens the Language servers panel |
| Language | The language mode of the file | Picks another |
| New version | The version, when a newer one is out | Shows what changed, and on Windows installs it |
| Activity | A bell, with how many items are waiting | Opens the Activity list |

## Notice bars

Bars appear between the title bar and the rest of the window when something needs you, and go away once it's handled.

| Bar | When | Buttons |
| --- | --- | --- |
| Permission request | An agent session waits for approval and isn't the session on screen | The agent's options, **Open session** |
| Link | A program in a terminal opened a link (`$BROWSER` or `outpost open <url>`) | **Open in browser**, **Copy link**, dismiss |
| Notice | Something you may want to know, such as a new listening port | dismiss |
| Daemon upgrade | The SSH host runs another daemon version with clients attached | **Replace and connect**, **Cancel** |
| Error | A request failed | **Retry** and **Show log** for a dev container |
| Trust banner (above the dock) | The workspace is blocked | **Trust**, **Restrict**, **Block** |

![A link from a terminal offered at the top of the window](../images/url-offer.png)

## The Ports block

![The Ports block](../images/ports-block.png)

Each port shows its number, the program, its address and the terminal that started it, with a button to open it in the browser. Point at the row to copy its address, or to stop an SSH tunnel. See [ports and tunnels](../behavior/ports.md).
