# Agent Manager

The Agent Manager is two things: the **Agents** view in the sidebar, which lists sessions, and the **session** itself, which opens as a tab in the dock. See [agent sessions](../concepts/agents.md) for what a session is and [agent behavior](../behavior/agents.md) for what happens when.

## Starting a session

Open **Agents** and press **New session** (`+`).

![A new session with its message box, the agent, its mode and its model](../images/agent-new-session.png)

Write what the agent should do and press the round arrow, or Enter. In the box:

- **Agent**: the agents of the daemon config. One with a download symbol is not on the host yet.
- **Mode** and **Model**: what the agent offers, with its permissions and effort levels in the same menus. They show once the agent is connected.
- **Working folder**, under the box: where the agent starts; the workspace's own folder unless you type another.

When something is missing, a card under the box has the next step, such as installing the agent or signing in to it:

![GitHub Copilot is not installed, and a card offers to install it](../images/agent-install.png)

![GitHub Copilot is signed out, and a card offers its sign-in](../images/agent-sign-in.png)

## The session tab

![A session's conversation with its steps in one line, and the side column](../images/agent-conversation.png)

- **Top row**: the title, which you press to rename the session, the changes with their line counts, the side column's button, and "…" with **Find in conversation**, **Fork conversation**, **Continue with another agent**, **Open in terminal** and **Close**. A fork also shows the path from the first session; press a name to open it.
- **Conversation**: your messages, the agent's replies, and between them what it did. Steps fold into one line, such as "Read 2 files, ran 1 command". Press the line for its steps, and a step for its command, output or diff. Point at one of your messages to copy it, undo the file changes from there, or fork from there.
- **Message box**: write a follow-up and press the round arrow. While the agent works, the arrow is a square that stops it, and what you send waits above the box.

Select text in a reply, and a small button quotes it in the message box. Ctrl+F (Command+F on a Mac) finds words in the conversation.

### The message box

- **`@`** finds a file of the workspace and attaches it.
- **`/`** at the start lists the agent's own commands.
- **`+`** adds a file, the editor's selection, the uncommitted changes, the open file's problems or a command, and starts a [side question](#side-questions).
- A picture on the clipboard is attached when you paste it, for an agent that takes pictures.
- The ring shows how full the agent's context is.

### Changes

![The changes beside the conversation, with a button to undo and one to keep each of them](../images/agent-changes.png)

Press the line counts in the top row, or a file in the side column. Each change has **Undo** and **Keep** (the check mark); so has each file, and the whole list. A blue dot in the side column marks a file with changes you haven't settled.

### The side column

It shows a box only when there is something in it: the plan, the changes, the context, code from the replies (press one to copy it), web links, side questions, forks, and the place the agent works in. In a narrow tab the button in the top row opens it in place of the conversation.

### Side questions

![A side question answered in a panel above the message box](../images/agent-side-question.png)

Choose **Side question** in the `+` menu. The answer shows in a panel above the message box, marked **Not added to this conversation**, with its own follow-up box. Close it to return to the main conversation; it stays in the side column.

### Requests and questions

![A permission request above the message box, with Allow once and Reject](../images/agent-permission.png)

When the agent asks before a step, a card above the message box shows the command or the diff with the agent's options. A question of the agent is a card too, with its answers to choose or fields to fill:

![An agent's question with a text field, choices and a switch](../images/agent-question.png)

A permission request also shows in a bar at the top of every window of the workspace, and of a window that has the workspace loaded while another one is on screen, so you can answer it from anywhere:

![The permission bar at the top of the window while a file is open](../images/prompt-bar.png)

While you're in another app, the request shows as a desktop notification with the same answers. See [desktop notifications](../behavior/agents.md#desktop-notifications).

## The Agents view

- **"…"** in the header chooses what to list: the sessions of every workspace on every connected machine, only this workspace's, or agent CLIs running in terminals. The ones that wait for you are on top. Opening a session from another workspace switches the window to it.
- Rows show the title, a dot for the state and the age; point at one for the rest and for the button that ends it. Forks nest under their parent and fold with the arrow beside it.

## Ask agent

**Ask agent** in the palette asks a question about the active file without leaving it. The prompt includes the file, the caret and the selection. **Insert answer** puts the answer at the caret or replaces the selection; **Open in Agent Manager** shows the whole session.
