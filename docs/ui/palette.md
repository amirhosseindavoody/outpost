# Command palette and Quick Open

One overlay does several jobs. Open it from the command search in the title bar or with a key.

| Mode | Key | Lists |
| --- | --- | --- |
| **Commands** | `Ctrl+Shift+P` | Every built-in action, package commands, workspace commands and dev container actions, each with its group and key. |
| **Quick Open** | `Ctrl+P` | Files in the workspace, ranked by how well the path matches. |
| **Symbols in the file** | `Ctrl+Shift+O` | The active file's symbols from its language server. |
| **Symbols in the workspace** | `Ctrl+T` | Symbols across the workspace. |

![The command palette filtered to terminal commands](../images/palette.png)

Type to filter, use the arrow keys to move, Enter to run and Escape to close. The footer shows the keys and the number of results.

![Quick Open matching "main"](../images/quick-open.png)

## Where commands come from

Built-in commands are one table in `src/state/commands.ts`, grouped as Navigation, Search, File, Editor, Encoding, Tabs, Terminal, Explorer, View, Git, Agents, Daemon, LSP, Markdown, Appearance, Workspaces, Run and Tours. The same ids work from a terminal: `outpost run <id>` runs one in the window, and `outpost block call workspace run '{"action":"<id>"}'` does the same through the block API.

The palette also lists:

- **Package commands** (methods a package lists with a palette title), and an **Open <block>** entry for each package kind that opens in the dock.
- **[Run configurations](terminal.md#run-configurations)** from `.outpost/commands.json`, which run in a terminal.
- **Dev container** actions for a local workspace with a dev container config.
- Small **Emacs** and **Vim** command sets.
