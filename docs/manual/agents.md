---
title: Agents
summary: Give work to a coding agent, give it permission, examine its changes, and copy a session.
---

An agent is a program that writes code for you. outpost shows the work of the agent in a tab. It does not include an agent. outpost can help you to install an agent and sign in to it.

outpost can use these agents:

| Agent | Command that must be on the host |
| --- | --- |
| Claude Code | `claude` |
| Codex | `codex` |
| Cursor | `agent` or `cursor-agent` |
| Gemini | `gemini` |
| GitHub Copilot | `copilot` |

The agent must be on the host: the computer that has the workspace.

## Prepare an agent

1. Trust the workspace. In a workspace without trust, GitHub Copilot does not start.
2. Click **Agents** in the activity bar.
3. Click **New session** (the plus symbol).
4. Select the agent below the box.
5. If a card shows **Install**, click it. Wait until the installation is complete.
6. If a card shows **Sign in**, click it. Then do the steps that the terminal shows.

![A card that installs GitHub Copilot](images/agent-install.webp)

outpost downloads GitHub Copilot into its own folder. Your system does not change. For a different agent, outpost shows the command that installs it and runs the command in a terminal.

outpost does not install an agent before you click **Install**.

## Start a session

1. Click **Agents** in the activity bar.
2. Click **New session** (the plus symbol).
3. Type the task for the agent.
4. Select the agent, the mode and the model below the box.
5. Press Enter or click the arrow.

![The form for a new session](images/agent-new.webp)

The session opens as a tab. A workspace can have 8 sessions at the same time.

## Read a session

![A session with the steps and the answer of the agent](images/agent-session.webp)

The session shows your messages, the steps of the agent and its answers. One line can contain many steps. Click the line to see the steps. Click a step to see its data.

The column on the right shows more data: the plan, the changed files, the code and links from the answers, and your side questions. To show or hide the column, click the symbol with the two panels at the top of the session.

To find a word in the session, press Ctrl+F. On a Mac, press Command+F.

## Send a message to the agent

Type the message in the box and press Enter.

- To add a file, type `@` and a part of the file name. Then select the file.
- To use a command of the agent, type `/`. Then select the command.
- To add the selected code, the changes in Git or the problems of the file, click the plus symbol.
- To add a picture, copy it and paste it into the box.
- To add a part of an answer, select the text and click the quotation mark.

You can send a message when the agent works. The message waits above the box, and the agent gets it after the current work. To stop the work and send the message immediately, press Ctrl+Enter.

To stop the agent, click the square.

## Give permission to an agent

For some steps, the agent must have your permission. Then the session stops and asks you.

1. Read the step.
2. Click **Allow once** to permit it, or click **Reject**.

![An agent asks for permission to run a command](images/agent-permission.webp)

If the session is not open, the question shows in a bar at the top of the window. You can answer it there. The bar also shows questions from other workspaces that are loaded in the window.

![The question in a bar at the top of the window](images/agent-permission-bar.webp)

If you work in a different application, the question shows as a notification on your desktop. The notification has the same buttons. When you click a button, outpost gives your answer to the agent and the window comes to the front.

![The question as a notification on the desktop](images/agent-notification.webp)

On some Linux desktops, the notification has one more button with the symbol ✓. This button does not permit the step. It opens the session.

If the question is long, the notification has no buttons. Click the notification to read the full question in the session.

To stop these notifications, set **Agent notifications** to off. See [Settings](settings.md#change-the-look-of-the-window).

> [!CAUTION]
> Read each step before you permit it. An agent can change files and run commands on the host.

Some agents also ask you questions. Select or type your answer and click **Answer**. To continue without an answer, click **Skip**.

## Examine the changes

1. Click the numbers at the top of the session. They show how many lines the agent added and removed.
2. Read each change.
3. To keep a change, click the ✓ symbol.
4. To remove a change, click the arrow that points to the left. The file then contains the text from before.

![The files that the agent changed](images/agent-changes.webp)

The two buttons at the top of the list keep or remove all changes.

To remove all file changes that came after one of your messages, point at the message and click **Undo file changes from here**. outpost shows the names of the files before it changes them.

> [!NOTE]
> This list contains only the changes that the agent made itself. It does not contain files that changed because of a command.

The explorer also shows a mark on each file that an agent read or changed. See [Read the colors and marks](folders.md#read-the-colors-and-marks).

## Ask a side question

A side question does not go into the conversation. The agent answers and continues its work at the same time.

1. Click the plus symbol in the message box and select **Side question**.
2. Type the question.
3. Press Enter.

![The answer to a side question in a panel](images/agent-side-question.webp)

## Copy a session

A fork is a copy of a session. Use it to try a different solution and keep the first one.

- To copy all of the conversation, click **More** and select **Fork conversation**.
- To copy a part, point at one of your messages and click **Fork from here**.

To give the conversation to a different agent, click **More** and select **Continue with another agent**.

The list shows the forks below their session.

![A session and its fork in the list](images/agent-forks.webp)

## Ask about the open file

1. Select some code.
2. Select **Ask agent** in the command palette.
3. Type your question.
4. Click the name of an agent.
5. Click **Insert answer** to put the answer in the file.

## See the sessions of all workspaces

**Agents** shows the sessions of all your workspaces, on all computers that outpost is connected to. The sessions that wait for your answer are at the top, below **Waiting for you**.

![The sessions of two workspaces](images/agents-all.webp "Each workspace has its own group.")

If you open a session of a different workspace, the window goes to that workspace.

In the list of workspaces, a dot shows that an agent works or waits for you in that workspace.

To see only the sessions of the open workspace:

1. Click **More** (the three dots) at the top of **Agents**.
2. Select **This workspace**.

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
