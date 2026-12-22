# Behavior

What outpost does in the situations that matter: the network drops, two windows edit one file, the daemon restarts, an agent asks for permission, an extension hangs. Each page states the rule, then the details and numbers.

| Page | Answers |
| --- | --- |
| [Connection, reconnect and restore](connection-and-restore.md) | What happens when the connection drops, the window closes, or the daemon restarts or is upgraded. |
| [Files, buffers and saving](files-and-saving.md) | How edits reach disk, what happens when the file changes underneath you, encodings, large files, explorer operations. |
| [Terminals](terminals.md) | Persistence, scrollback, restarts, resume, activity and keyboard capture. |
| [Agent sessions](agents.md) | Lifecycle, approvals, restarts and resume, forks and side questions, the limits per workspace. |
| [Extensions](extensions.md) | When extension programs run, their limits, keys and requirements. |
| [Language servers](language-servers.md) | Install, sharing, crashes and shutdown. |
| [Ports and tunnels](ports.md) | Which ports show up and how they open locally and over SSH. |
| [Limits](limits.md) | Every size, count and timeout in one table. |

The rule behind most of these pages: the daemon owns the state and the window can always rebuild itself from it. See the [architecture overview](../architecture/README.md#who-owns-what).
