# Agent Manager

The Agent Manager is two things: the **Agents** view in the sidebar, which lists sessions, and the **session** itself, which opens as a tab in the dock. See [agent sessions](../concepts/agents.md) for what a session is and [agent behavior](../behavior/agents.md) for what happens when.

## Starting a session

Open **Agents** and press **New session** (`+`).

![The new session form with the Mock agent chosen](../images/agent-new-session.png)

The form is one message box. Write what the agent should do, choose under it, and press the round arrow to start:

- **Agent**: the agents the daemon can run on this host. **Configure agents** opens Settings ▸ Daemon ▸ Agents.
- **Model**: for agents that list models, the default or one you pick.
- **Working folder**: where the agent starts; the workspace's own folder unless you type another.

**Open in terminal** in a session's "…" menu runs the agent's own CLI in a terminal instead.

## The session tab

![A session's conversation with three tool calls and the agent's reply](../images/agent-conversation.png)

- **Top row**: symbols for the conversation, **Changes** and **Artifacts**, with counts, then the session's state, and "…" with **Fork conversation**, **Open in terminal** and **Close**. A fork also shows the path from the first session, and **Open the session this was forked from** in "…".
- **Conversation**: your messages, the agent's thoughts (folded), its plan, tool calls as single lines (press one for its input, output or diff) and replies with code blocks and links. Point at one of your messages for **Fork from here**.
- **Message box**: write a follow-up and press the round arrow to send it. While the agent works, the arrow is a square that stops it. The question mark asks a side question beside the conversation.

### Changes

![The Changes tab listing a modified, an added and a deleted file](../images/agent-changes.png)

Every file the agent added, changed, moved or deleted, with line counts. Expand a file to see each of its diffs; **Open file** opens it in the editor.

### Artifacts

![The Artifacts tab with a created file, a code block and a link](../images/agent-artifacts.png)

What the agent made: created files, code blocks from its replies (**Copy code**), web links, your side questions and the session's forks. Click a side question or fork to open it.

### Side questions

![A side question answered in a panel above the message box](../images/agent-side-question.png)

The answer shows in a panel above the message box, marked **Not added to this conversation**, with its own follow-up box. Close it to return to the main conversation; it stays under Artifacts.

### Permission requests

![A permission request in the session, with Allow once and Reject](../images/agent-permission.png)

When the agent asks before a step, its card shows the options. The same request shows in a bar at the top of every window of the workspace, so you can answer it from anywhere:

![The permission bar at the top of the window while a file is open](../images/prompt-bar.png)

While you're in another app, the request shows as a desktop notification with the same answers. See [desktop notifications](../behavior/agents.md#desktop-notifications).

## The Agents view

- **"…"** in the header chooses what to list: this workspace's sessions, every session on the host grouped by workspace, or agent CLIs running in terminals. Opening a session from another workspace switches the window to it.
- Rows show the title, a dot for the state and the age; point at one for the rest and for the button that ends it. Forks nest under their parent and fold with the arrow beside it.

## Ask agent

**Ask agent** in the palette asks a question about the active file without leaving it. The prompt includes the file, the caret and the selection. **Insert answer** puts the answer at the caret or replaces the selection; **Open in Agent Manager** shows the whole session.
