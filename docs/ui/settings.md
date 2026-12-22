# Settings

Settings opens as a tab in the dock (`Ctrl+,` or the gear at the bottom of the activity bar), so it can sit beside a file. It edits the three [settings scopes](../concepts/settings.md).

![Settings, Local scope, Editor category](../images/settings-local-editor.png)

- **Scope tabs**: **Local** (your machine), **Daemon** (the workspace host) and **Workspace** (this root).
- **Edit JSON** opens the scope's file as text; **Save** writes the form. The line under the tabs shows which file the scope writes.
- **Categories** on the left change with the scope.

| Scope | Categories |
| --- | --- |
| Local | Editor, Terminal, Explorer, Interface, Keybindings, Extensions |
| Daemon | Terminal (shell), Agents, Language servers, Extensions |
| Workspace | Editor, Terminal, Explorer, Extensions |

## Interface

![Interface settings: animation and pane style](../images/settings-interface.png)

**Animation** (Snappy, Natural, Off) and **Panes** (Comfortable cards or Compact). See [the dock](dock.md#look).

## Workspace overrides

![Workspace scope: Inherit, On or Off for each editor setting](../images/settings-workspace.png)

Each workspace setting can **Inherit** the Local value or override it with **On** or **Off**.

## Daemon ▸ Agents

![Daemon agents: the agents list and Teach agents to use outpost](../images/settings-daemon-agents.png)

**Agent definitions** is the `agents` list in JSON. **Teach agents to use outpost** installs or removes the stub skill and session hook for Claude Code, Codex, OpenCode and Pi on the daemon's host, and shows each agent's status. See [agent sessions](../concepts/agents.md#teaching-agents-about-outpost).

## Extensions

![The Extensions category with Install from Git and the demo extension](../images/settings-extensions.png)

- **Reload extensions** reads the manifests again.
- **Install from Git** takes a repository URL and an optional branch or tag; the window asks before the daemon installs it.
- Each extension has a switch for this workspace, its source (workspace or user) and version, its settings form, and **Uninstall** if it was installed from Git.
- An extension that can't run is greyed out with the reason:

![An extension greyed out because a program it needs is missing](../images/settings-extension-requires.png)

## Keybindings

Add a rule from a keystroke, an action id and a focus context (global, editor or terminal), unbind a key, or apply a preset. See [keybindings](../concepts/settings.md#keybindings).
