# Outpost's agents and Athas's, compared

Athas ([github.com/athasdev/athas](https://github.com/athasdev/athas)) read at commit `e3f041f`: its Copilot integration, `crates/agent_ui` and the pictures on its site. Status comes from reading the code, not from a side-by-side run. Athas is AGPL-3.0 and outpost is MIT, so outpost takes ideas, structure and behavior only: no Athas code, icons, texts or pictures.

Both start Copilot the same way, as `copilot --acp`, and speak the Agent Client Protocol (ACP) with it. What Athas did better was everything around that.

## Taken over, most useful first

| # | Athas's idea | In outpost now |
| --- | --- | --- |
| 1 | The app installs Copilot itself, at a version it knows | A card offers it when `copilot` is missing. The daemon downloads GitHub's own npm package at a pinned version and checksum into outpost's cache folder, only on a press. Other agents show their install command and run it in a terminal on a press. |
| 2 | Sign-in is a step in the app, not an error | An agent that wants an account shows how to sign in. Its own sign-in runs in a terminal tab, and the session goes on when that is done. |
| 3 | An agent connects before the first message | The new session shows the agent's real modes, models and commands before you write, and starts at once. |
| 4 | Mode, model and effort in the message box | Small choices in the box, from what the agent offers. outpost remembers the last choice for each agent. |
| 5 | Runs of steps fold into one line | "Read 2 files, ran 1 command", which opens to its steps, and each step to its command, output and diff. |
| 6 | Requests sit above the message box, with what they would do | A permission shows its command or its diff. |
| 7 | An agent's questions are forms | Choices, switches and text fields, answered or skipped. |
| 8 | A side column whose boxes show only when they have something to say | Plan, changes, context, code, links, side questions, forks and place. |
| 9 | Changes beside the conversation, kept or undone one by one | By change, by file or all at once. Going back to a message puts the files back too. |
| 10 | Messages wait while the agent works | They queue above the box. Send one now, take it back, or remove it. |
| 11 | A failed turn says what to do next | Try again, sign in, trust the workspace or install, next to the reason. |
| 12 | `@` for files and `/` for the agent's commands | Both, with a list under the cursor. |
| 13 | Attachments | Files, the selection, uncommitted changes, problems and pasted pictures. |
| 14 | The plan the agent works down | Folded above the message box while it works, then in the side column. |
| 15 | How full the context is | A ring in the box, and the numbers in the side column. |
| 16 | One client for every ACP agent | One path for Copilot, Cursor, Gemini, OpenCode, and the ACP adapters of Claude Code and Codex. |
| 17 | Another agent goes on with a conversation | **Continue with another agent** in a session's menu. |
| 18 | Search, quoting and renaming | Find in the conversation, quote a passage into the box, and rename from the title. |

## Kept outpost's way

| Athas's way | Why outpost differs |
| --- | --- |
| Agents run in the window's process, or on its workspace server | They run in the daemon on the code's host, so a session survives a closed window and a dropped connection. |
| Claude Code and Codex run through ACP adapters | outpost talks to the two CLIs themselves, so nothing else has to be installed. The adapters are in the list for who wants them. |

Forks as a tree, side questions, answers from any window and the explorer's marks were outpost's already, and stay.

## Left out

| Athas has | Why not |
| --- | --- |
| Copilot's remaining allowance for the month | Athas reads it from an address that its own code calls undocumented. outpost uses documented interfaces only. |
| Claude's and Codex's plan limits | They come from the agents' saved credentials, which outpost doesn't read. |
| An agent of its own, with hosted models and keys | outpost runs the agents you have. |
| Sandboxes for agents | A large piece of work of its own. Workspace trust and the agents' own permissions stay the gate. |
| A skills shop, voice input and an ACP inspector | Not about working with an agent in a session. |
| Suggested next messages | They add a hidden instruction to your message. |
| Files and terminals that the agent asks the editor for | Copilot uses its own. The daemon reads the files before and after instead. |
| `@` for another session | A fork or **Continue with another agent** covers it. |
