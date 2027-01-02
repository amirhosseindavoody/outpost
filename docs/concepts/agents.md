# Agent sessions

An **agent session** is a coding agent run by the daemon in a workspace, shown in a native chat view instead of a terminal. The daemon starts the agent, speaks its protocol, keeps the transcript and answers its permission requests with what you choose.

## Supported agents

| Agent | Command | How the daemon talks to it |
| --- | --- | --- |
| Claude Code | `claude` | `stream-json`; `claude-agent-acp` uses ACP |
| Codex | `codex` | `codex exec --json`; `codex-acp` uses ACP |
| Cursor | `agent` or `cursor-agent` | ACP |
| Gemini | `gemini` | ACP |
| GitHub Copilot | `copilot --acp` | ACP (only in a trusted workspace) |
| OpenCode | `opencode acp` | ACP |

The list comes from the `agents` array in the daemon config, or a default list when it is unset. Each entry has `name` and `command`, and optionally `args`, `backend` (`acp`, `codex`, `claude` or `cursor`) and `models`. The agents run on the workspace's host, so a remote workspace uses the agents of the remote host.

### Setting up an agent

Choose the agent in a new session. If the host doesn't have it, or it is signed out, a card under the message box offers the next step: **Install**, then **Sign in**. outpost downloads GitHub Copilot itself; the other agents run their own install command in a terminal. An agent that is on the host's `PATH` already needs no installing. See [starting a session](../behavior/agents.md#starting-a-session).

```json
{
  "agents": [
    { "name": "Cursor", "command": "agent", "backend": "acp", "models": ["composer"] }
  ]
}
```

## Parts of a session

- **Transcript**: your prompts, the agent's replies and thoughts, its plan, and **tool calls** (reads, edits, commands) with their diffs and output.
- **Permission requests**: when the agent asks before a step, the session waits as *blocked* until someone picks an option. Every window of the workspace shows the request, in the session or in a bar at the top, and any of them (or `outpost block call agent:<id> answer`) can answer it.
- **Questions**: an agent can ask you something in the middle of its work, as a small form. Its turn waits for the answer.
- **Options**: the modes, models, effort levels and permissions that the agent offers.
- **Changes**: every file the agent added, changed, moved or deleted. You keep or undo each change.
- **Side column**: what else there is to know: the plan, how full the context is, code and links from the replies, side questions and forks.

## Forks and side questions

- A **fork** copies a session's conversation into a new session, either all of it or up to one of your messages. It starts with no agent process; its first message starts one and sends the copied conversation as context. Forks form a tree under the session they came from.
- A **side question** asks something about the session without adding it to the conversation. It runs in a separate agent process with a copy of the conversation so far, even while the main agent is working, and keeps its own follow-ups.

## Sessions belong to a workspace

A session belongs to the workspace it started in. The Agents sidebar lists the sessions of every workspace on every connected machine, the ones that wait for you on top, or only the current workspace's with **This workspace**. Opening one from another workspace switches the window to that workspace first.

## What agents see of outpost

An agent runs as a block (`agent:<session>`) with `OUTPOST_BLOCK` set, and outpost is on its `PATH`. It can:

- read and drive other blocks with `outpost block …`, including starting a terminal or another agent beside itself and waiting for it (see the [agent guide](../agents/SKILL.md));
- ask which files the user has selected in the explorer (the `files` block's `selection` method);
- open files or run palette commands in your window (`outpost open`, `outpost run`).

The explorer shows the other direction: what agents read and edited. See [the explorer](../ui/explorer.md#agent-marks).

## Teaching agents about outpost

**Settings ▸ Daemon ▸ Agents ▸ Teach agents to use outpost** installs a stub skill and a session hook for Claude Code, Codex, OpenCode and Pi on the daemon's host. An agent started there then reads [the agent guide](../agents/SKILL.md) through `outpost __skill`, and its session start tells it which block it runs in. Turning the switch off removes only outpost's files and hook.
