# Agent sessions

## Starting a session

The new-session form offers the agents from the daemon config whose command the daemon can run on that host. Some agents (GitHub Copilot) start only in a trusted workspace. The first prompt starts the agent process on the daemon; the session's title comes from that prompt.

A workspace holds at most **8 sessions**, forks included. Side questions don't count.

## While it runs

- Replies, thoughts, the plan and tool calls stream into the transcript as the agent sends them.
- **Stop** cancels the current turn. The session stays, and you can send another prompt.
- **End agent session** on a session row ends that session and its agent process.
- The daemon fills in generic ACP tool titles from the tool's location and arguments, showing workspace-relative paths and line numbers when the agent sends them.

## Permission requests

When an agent asks before a step, the session's state becomes **blocked**, and:

- the session shows the request with the agent's options (for example **Allow once** and **Reject**);
- every other window and view of the workspace shows a bar at the top with the request and its options (a window that is showing the session shows the request there instead);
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

## The window closes, or the daemon restarts

Closing the view or the window doesn't stop the session; reopening it shows the transcript, including what happened meanwhile.

A daemon restart stops the agent process and keeps the transcript. The session shows as stopped. Your next prompt starts the agent again, and the daemon resumes the agent's own session when it can (ACP `session/resume` or `session/load`, or the resume options of Codex and Claude Code). When it can't, it starts a fresh agent session and sends a short part of the saved conversation as context.

## Forks

- **Fork conversation** copies the whole conversation. If the agent is still working, the copy leaves out the running turn and puts its message in the new session's message box.
- **Fork from here** under one of your messages copies what came before it and puts that message in the new box, to edit and send again.
- A fork starts with no agent process; its first message starts one and sends the copied conversation as context, as after a restart.
- A fork keeps its parent's title until you send its first message, which then names it.

## Side questions

- A side question runs in its own agent process, given a copy of the conversation so far, even while the main agent works. Its answer shows in a panel above the message box and never joins the main conversation.
- Follow-ups in the panel continue the same side question; **Side question** again starts a new one.
- A session keeps up to **8 side questions**; a ninth closes the oldest one that isn't answering. Earlier ones stay listed under **Artifacts**.

## What the explorer shows

The daemon remembers, in memory, every file each session read or edited in the last **15 minutes**, from its tool calls. The explorer marks those files and the folders where running sessions work. See [the explorer](../ui/explorer.md#agent-marks).

## Sessions in other workspaces

**All workspaces** lists every session on the host, grouped by workspace. Opening a session from another workspace switches the window to that workspace first, because attaching, prompting and closing need the session's own workspace. The list reloads when any session on the host changes status.
