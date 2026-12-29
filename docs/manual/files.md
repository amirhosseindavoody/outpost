---
title: Files and folders
summary: Where outpost keeps its settings and its data.
---

## Files on your computer

| Data | Linux and macOS | Windows |
| --- | --- | --- |
| Local settings | `~/.config/outpost/client.json` | `%APPDATA%\outpost\client.json` |
| Your themes | `~/.config/outpost/themes` | `%APPDATA%\outpost\themes` |
| Short names of hosts | `~/.config/outpost/remotes.json` | `%APPDATA%\outpost\remotes.json` |
| Tabs and layout of each workspace | `~/.local/state/outpost/state.json` | `%LOCALAPPDATA%\outpost\state.json` |

## Files on the host

If the workspace is on your computer, your computer is the host.

| Data | Linux and macOS |
| --- | --- |
| Daemon settings | `~/.config/outpost/config.json` |
| Trust of each workspace | `~/.config/outpost/workspace-trust.json` |
| Packages | `~/.config/outpost/packages` |
| Settings of the packages | `~/.config/outpost/package-settings` |
| Changes that you did not save | `~/.local/state/outpost` |
| Agent sessions | `~/.local/state/outpost/agents` |
| Language servers | `~/.cache/outpost/lsp` |
| The daemon on a remote host | `~/.local/share/outpost/bin/outpostd` |

## Files in the workspace

| File | What it holds |
| --- | --- |
| `.outpost/settings.json` | Settings for this workspace |
| `.outpost/commands.json` | Saved commands |
| `.outpost/packages` | Packages for this workspace |
| `.tours` or `.outpost/tours` | Code tours |

You can commit these files. Then all persons on the project have the same settings.

## Use different folders

| Variable | What it changes |
| --- | --- |
| `XDG_CONFIG_HOME` | The folder for settings, `~/.config` at the start |
| `XDG_STATE_HOME` | The folder for data, `~/.local/state` at the start |
| `XDG_CACHE_HOME` | The folder for downloads, `~/.cache` at the start |
| `OUTPOST_CLIENT_CONFIG` | The file for local settings |
| `OUTPOST_CONFIG` | The file for daemon settings |

### A portable copy on Windows

Make a folder with the name `data` beside `outpost.exe`. Then this copy keeps its settings and its data in that folder. You can move the two together, for example on a USB drive.
