# Agent sessions

An **agent session** is a coding agent run by the daemon in a workspace, shown in a native chat view instead of a terminal. The daemon starts the agent, speaks its protocol, keeps the transcript and answers its permission requests with what you choose.

## Supported agents

| Agent | Command | How the daemon talks to it |
| --- | --- | --- |
| Claude Code | `claude` | `stream-json`; `claude-code-acp` uses ACP |
| Codex | `codex` | `codex exec --json` |
| Cursor | `agent` or `cursor-agent` | ACP |
| Gemini | `gemini` | ACP |
| GitHub Copilot | `copilot --acp` | ACP (only in a trusted workspace) |

The list comes from the `agents` array in the daemon config, or a default list when it is unset. Each entry has `name` and `command`, and optionally `args`, `backend` (`acp`, `codex`, `claude` or `cursor`) and `models`. On SSH and container workspaces the new-session form only offers agents whose command the remote daemon can run.

### Setting up an agent

Install the agent's CLI on the workspace host and sign in there; outpost runs it as the daemon's user. For GitHub Copilot, for example: run `npm install -g @github/copilot` and `copilot login` on the host, and trust the workspace. You can then type a Copilot model id, or pick one from the list Copilot reported in an earlier session.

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
- **Changes** and **Artifacts**: lists built from the tool calls: every file the agent added, changed, moved or deleted, and what it made (new files, code blocks, links, side questions, forks).

## Forks and side questions

- A **fork** copies a session's conversation into a new session, either all of it or up to one of your messages. It starts with no agent process; its first message starts one and sends the copied conversation as context. Forks form a tree under the session they came from.
- A **side question** asks something about the session without adding it to the conversation. It runs in a separate agent process with a copy of the conversation so far, even while the main agent is working, and keeps its own follow-ups.

## Sessions belong to a workspace

A session belongs to the workspace it started in. The Agents sidebar lists the current workspace's sessions, or every session on the host with **All workspaces**. Opening one from another workspace switches the window to that workspace first.

## What agents see of outpost

An agent runs as a block (`agent:<session>`) with `OUTPOST_BLOCK` set, and outpost is on its `PATH`. It can:

- read and drive other blocks with `outpost block …`, including starting a terminal or another agent beside itself and waiting for it (see the [agent guide](../agents/SKILL.md));
- ask which files the user has selected in the explorer (the `files` block's `selection` method);
- open files or run palette commands in your window (`outpost open`, `outpost run`).

The explorer shows the other direction: what agents read and edited. See [the explorer](../ui/explorer.md#agent-marks).

## Teaching agents about outpost

**Settings ▸ Daemon ▸ Agents ▸ Teach agents to use outpost** installs a stub skill and a session hook for Claude Code, Codex, OpenCode and Pi on the daemon's host. An agent started there then reads [the agent guide](../agents/SKILL.md) through `outpost __skill`, and its session start tells it which block it runs in. Turning the switch off removes only outpost's files and hook.
