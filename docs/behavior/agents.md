# Agent sessions

## Starting a session

The new session offers the agents from the daemon config and says which of them the host has.

- **Missing**: a card offers to install it. outpost can download GitHub Copilot itself, at a version it knows, into its own cache folder (`$XDG_CACHE_HOME/outpost/agents`). For other agents it shows their own install command and runs it in a terminal. Nothing is installed without your press.
- **Installed**: in a trusted workspace the daemon connects to the agent at once, so its modes, models and commands are there before you write. In a restricted workspace an agent connects with its first message, and GitHub Copilot not until you trust the workspace.
- **Signed out**: a card offers the agent's own sign-in, in a terminal tab. The session goes on when it is done.

The session's title comes from your first message, or from the agent when it gives one. Your choice of mode, model and effort is remembered for each agent.

A workspace holds at most **8 sessions**, forks included. Side questions don't count.

## While it runs

- Replies, thoughts, the plan and tool calls stream into the transcript as the agent sends them.
- **Stop** cancels the current turn. The session stays, and you can send another prompt.
- A message you send during a turn waits in a queue and goes when the turn is done. Ctrl+Enter, or **Stop and send now** on a waiting message, stops the turn and sends it. Stopping keeps the queue and sends nothing from it until you do.
- A question of the agent waits for your answer, as a permission request does. **Skip** tells the agent that you didn't answer.
- A turn that failed keeps its message: **Try again** sends it once more.
- **End agent session** on a session row ends that session and its agent process.
- The daemon fills in generic ACP tool titles from the tool's location and arguments, showing workspace-relative paths and line numbers when the agent sends them.

## Permission requests

When an agent asks before a step, the session's state becomes **blocked**, and:

- the session shows the request with the agent's options (for example **Allow once** and **Reject**);
- every other window and view of the workspace, and a window that has the workspace loaded out of sight, shows a bar at the top with the request and its options (a window that is showing the session shows the request there instead);
- the Agents icon in the activity bar gets a dot;
- `outpost block call workspace prompts` lists it, and `outpost block call agent:<id> answer` can answer it.

The first answer wins; the daemon refuses later answers to the same request.

![A permission request in the prompt bar and in the session](../images/agent-permission.png)

### Desktop notifications

When a request still waits about two seconds after it came and no outpost window has the focus, the desktop shows it as a notification.

- It has up to three of the agent's options as buttons, those for this one time first (**Allow once**, **Reject**, then **Always allow**). A press answers the request.
- A press on the notification itself opens the session.
- Either press brings the window to the front: Native Shell does that for every notification.
- A request of more than 160 characters, or of several lines, has no buttons, since desktops cut a long text. Press the notification to read all of it.
- Before it answers, the window asks the daemon for the request again. If another window, the CLI or a restart of the agent ended it, nothing is answered and the window says so, also when the agent has since asked something else under the same number.
- The notification goes away when the request is answered anywhere, or when you come back to the window.
- Several windows on one computer show a request once. Windows may hand a press to another outpost window; that one passes it on.

**Settings ▸ Local ▸ Interface ▸ Agent notifications** (`notifications.agents` in `client.json`) turns them off. On Linux they need a notification service with buttons, which GNOME, KDE and most others have; without buttons the notification shows alone, and without a service there is none. On macOS the system asks once whether outpost may show notifications.

## Keeping and undoing changes

The daemon reads a file when the agent says it will change it, and again when the change is done. Until you settle them, those changes wait in the review.

- **Keep** takes a change, a file or everything out of the review. The files stay as they are.
- **Undo** writes the text from before. It removes a file that the agent made, and brings back one it deleted.
- **Undo file changes from here** on one of your messages returns the files to how they were before that message. It first says which files. A file that changed after the agent's work stays as it is, and so does one with unsaved edits.

The review covers what the agent does with its editing tools. Files that a command of the agent writes are not in it.

## The window closes, or the daemon restarts

Closing the view or the window doesn't stop the session; reopening it shows the transcript, including what happened meanwhile.

A daemon restart stops the agent process and keeps the transcript. The session shows as stopped. Your next prompt starts the agent again, and the daemon resumes the agent's own session when it can (ACP `session/resume` or `session/load`, or the resume options of Codex and Claude Code). When it can't, it starts a fresh agent session and sends a short part of the saved conversation as context.

## Forks

- **Fork conversation** copies the whole conversation. If the agent is still working, the copy leaves out the running turn and puts its message in the new session's message box.
- **Fork from here** under one of your messages copies what came before it and puts that message in the new box, to edit and send again.
- **Continue with another agent** makes a fork for a different agent.
- A fork starts with no agent process; its first message starts one and sends the copied conversation as context, as after a restart.
- A fork keeps its parent's title until you send its first message, which then names it.

## Side questions

- A side question runs in its own agent process, given a copy of the conversation so far, even while the main agent works. Its answer shows in a panel above the message box and never joins the main conversation.
- Follow-ups in the panel continue the same side question; **Side question** again starts a new one.
- A session keeps up to **8 side questions**; a ninth closes the oldest one that isn't answering. Earlier ones stay in the side column.

## What the explorer shows

The daemon remembers, in memory, every file each session read or edited in the last **15 minutes**, from its tool calls. The explorer marks those files and the folders where running sessions work. See [the explorer](../ui/explorer.md#agent-marks).

## Sessions in other workspaces

The Agents view lists the sessions of every workspace on every machine that the window is connected to:

1. **Waiting for you**: every session that asks something, the longest wait first, each with the name of its workspace and machine.
2. The open workspace's other sessions, then those of each other workspace that has some, by machine and name.

Opening a session from another workspace switches the window to that workspace first, because attaching, prompting and closing need the session's own workspace. **This workspace** in the "…" menu lists only the open one's; the window remembers the choice.

Each machine is asked every two seconds over its own connection, so a slow one delays only its own sessions. The window doesn't connect to a machine for this: one that it has not opened a folder on since it started is missing from the list. This computer is in it whenever its daemon runs.

The same sessions also show as

- a dot on the row of their workspace in [the list of workspaces](../ui/sidebar.md#workspaces), while one waits for you or works;
- lines in the **Activity** list, whose count in the status bar has the waiting and failed ones of every workspace;
- the bar at the top of the window, for a request of a workspace that is loaded in the window. It names the workspace, and its buttons answer without going there.
