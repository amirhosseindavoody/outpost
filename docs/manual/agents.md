---
title: Agents
summary: Give work to a coding agent, give it permission, examine its changes, and copy a session.
---

An agent is a program that writes code for you. outpost shows the work of the agent in a tab. It does not include an agent. You install the agent and sign in to it.

outpost can use these agents:

| Agent | Command that must be on the host |
| --- | --- |
| Claude Code | `claude` |
| Codex | `codex` |
| Cursor | `agent` or `cursor-agent` |
| Gemini | `gemini` |
| GitHub Copilot | `copilot` |

## Prepare an agent

1. Install the program of the agent on the host.
2. Sign in to the agent in a terminal.
3. Trust the workspace. Some agents, such as GitHub Copilot, start only in a trusted workspace.

## Start a session

1. Click **Agents** in the activity bar.
2. Click **New session** (the plus symbol).
3. Type the task for the agent.
4. Select the agent and the model below the box.
5. Click the arrow.

![The form for a new session](images/agent-new.webp)

The session opens as a tab. A workspace can have 8 sessions at the same time.

## Read a session

![A session with the steps and the answer of the agent](images/agent-session.webp)

The session shows your messages, the steps of the agent and its answers. Click a step to see its data.

| Tab | What it shows |
| --- | --- |
| **Conversation** | All messages and steps |
| **Changes** | Each file that the agent changed |
| **Artifacts** | New files, code, links, side questions and forks |

To send a new message, type it in the box and click the arrow. To stop the agent, click the square.

## Give permission to an agent

For some steps, the agent must have your permission. Then the session stops and asks you.

1. Read the step.
2. Click **Allow once** to permit it, or click **Reject**.

![An agent asks for permission to run a command](images/agent-permission.webp)

If the session is not open, the question shows in a bar at the top of the window. You can answer it there.

![The question in a bar at the top of the window](images/agent-permission-bar.webp)

If you work in a different application, the question shows as a notification on your desktop. The notification has the same buttons. When you click a button, outpost gives your answer to the agent and the window comes to the front.

![The question as a notification on the desktop](images/agent-notification.webp)

On some Linux desktops, the notification has one more button with the symbol ✓. This button does not permit the step. It opens the session.

If the question is long, the notification has no buttons. Click the notification to read the full question in the session.

To stop these notifications, set **Agent notifications** to off. See [Settings](settings.md#change-the-look-of-the-window).

> [!CAUTION]
> Read each step before you permit it. An agent can change files and run commands on the host.

## Examine the changes

1. Click **Changes** in the session.
2. Click the arrow beside a file to see its changes.
3. Click **Open file** to open the file in the editor.

![The files that the agent changed](images/agent-changes.webp)

The explorer also shows a mark on each file that an agent read or changed. See [Read the colors and marks](folders.md#read-the-colors-and-marks).

## Ask a side question

A side question does not go into the conversation. The agent answers and continues its work at the same time.

1. Click **Side question** (the question mark) beside the message box.
2. Type the question.
3. Click the arrow.

![The answer to a side question in a panel](images/agent-side-question.webp)

## Copy a session

A fork is a copy of a session. Use it to try a different solution and keep the first one.

- To copy all of the conversation, click **More** and select **Fork conversation**.
- To copy a part, point at one of your messages and click **Fork from here**.

The list shows the forks below their session.

![A session and its fork in the list](images/agent-forks.webp)

## Ask about the open file

1. Select some code.
2. Select **Ask agent** in the command palette.
3. Type your question.
4. Click the name of an agent.
5. Click **Insert answer** to put the answer in the file.

## See the sessions of all workspaces

1. Click **More** (the three dots) at the top of **Agents**.
2. Select **All workspaces**.

If you open a session of a different workspace, the window goes to that workspace.

## End a session

Point at the session in the list and click **End agent session**.

If you close only the tab, the session continues.

## Let an agent control outpost

An agent can open terminals and files in outpost and read their text. To teach it how to do this:

1. Open **Settings**.
2. Click **Daemon** and then **Coding Agents**.
3. Set **Teach agents to use outpost** to on.

The [guide for agents](https://github.com/amirhosseindavoody/outpost/blob/main/docs/agents/SKILL.md) shows the commands.

## Add an agent

You can add other agents that use the Agent Client Protocol (ACP). See [Daemon settings](settings-files.md#daemon-settings).
