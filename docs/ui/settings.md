# Settings

Settings opens as a tab in the dock (`Ctrl+,` or the gear at the bottom of the activity bar), so it can sit beside a file. It edits the three [settings scopes](../concepts/settings.md).

![Settings, Local scope, Editor category](../images/settings-local-editor.png)

- **Scope tabs**: **Local** (your machine), **Daemon** (the workspace host) and **Workspace** (this root).
- The braces button opens the scope's file as text, and shows which file that is when you point at it. **Save** writes the form.
- **Categories** on the left change with the scope.

| Scope | Categories |
| --- | --- |
| Local | Editor, Terminal, Explorer, Interface, Keybindings, Packages |
| Daemon | Terminal (shell), Agents, Language servers, Packages |
| Workspace | Editor, Terminal, Explorer, Packages |

## Interface

![Interface settings: animation and pane style](../images/settings-interface.png)

**Animation** (Snappy, Natural, Off) and **Panes** (Comfortable cards or Compact). See [the dock](dock.md#look).

**Smooth scrolling** (`appearance.smoothScrolling`, off at first) makes the notches of a mouse wheel run together in one glide, in every pane: editors, terminals, lists, previews and diffs. How much that changes depends on the system. On macOS a notch lands at once without it. On Windows each notch glides by itself without it, so a quick turn moves in jerks. On Linux a turn glides either way, and only a wheel that reports parts of a notch moves differently. Nothing glides while animations are off in the system's settings. Touchpads and touchscreens already scroll smoothly and don't change. Programs that take the wheel themselves, such as `less` or `vim` in a terminal, still move by lines.

## Workspace overrides

![Workspace scope: Inherit, On or Off for each editor setting](../images/settings-workspace.png)

Each workspace setting can **Inherit** the Local value or override it with **On** or **Off**.

## Daemon ▸ Agents

![Daemon agents: the agents list and Teach agents to use outpost](../images/settings-daemon-agents.png)

**Agent definitions** is the `agents` list in JSON. **Teach agents to use outpost** installs or removes the stub skill and session hook for Claude Code, Codex, OpenCode and Pi on the daemon's host, and shows each agent's status. See [agent sessions](../concepts/agents.md#teaching-agents-about-outpost).

## Packages

![The Packages category with Install from Git and a package this host can't run](../images/settings-packages.png)

- **Reload packages** reads the manifests again.
- **Install from Git** takes a repository URL and an optional branch or tag; the window asks before the daemon installs it.
- Each package has a switch for this workspace, its source (workspace or user) and version, the keys it binds, the services it runs in the background, its settings form, and **Remove** if it was installed from Git.
- A package that can't run is greyed out with the reason. See [packages](../concepts/packages.md).

## Keybindings

![Recording a keystroke in the Keybindings category](../images/settings-keybindings.png)

Click the **Keystroke** box and press the keys: the first keystroke is recorded instead of running its command. To change it, click the box again: Backspace clears it and Escape keeps it. Then pick an action and a focus context (global, editor or terminal) and press **Add rule**, or **Unbind** to turn the key off. See [keybindings](../concepts/settings.md#keybindings).
