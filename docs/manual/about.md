---
title: About outpost
summary: What outpost is, the words that it uses, and how to read this manual.
---

outpost is a program to write software. It has two parts:

- **The desktop app** shows the window. It runs on your computer.
- **The daemon** does the work. It runs on the computer that has your files.

The daemon keeps your terminals, your agent sessions and your edits. Thus they stay when you close the window or when you lose the network.

outpost is free software with the MIT license. You can read the source code on [GitHub](https://github.com/amirhosseindavoody/outpost).

![The outpost window with the explorer, a Python file and a terminal](images/window.webp "The outpost window with a small Python project.")

## Words to know

| Word | What it means |
| --- | --- |
| Workspace | One folder that is open in outpost. A window shows one workspace at a time. |
| Host | The computer that has the workspace. It can be your computer or a different computer. |
| Daemon | The program on the host that does the work. Its name is `outpostd`. |
| Dock | The center of the window. Files and other views open there as tabs. |
| Block | One view in the window, such as a file, a terminal or an agent session. |
| Agent | A program that writes code for you, such as Claude Code or Codex. |
| Package | A folder that adds functions to outpost. |
| Palette | The box that finds commands and files by name. |

## How to read this manual

**Bold** text is a name that you see in the window. `This type` shows text that you type, a file name or a setting.

These words tell you what to do:

| Word | What to do |
| --- | --- |
| Click | Move the pointer to an item and press the left mouse button one time. |
| Right-click | Move the pointer to an item and press the right mouse button. |
| Point at | Move the pointer to an item and do not press a button. |
| Press | Push a key, or push two or more keys together. |
| Drag | Hold the left mouse button and move the pointer. |

The shortcuts in the text are for Linux and Windows. On macOS, use <kbd>Cmd</kbd> when you see <kbd>Ctrl</kbd>. The chapter [Shortcuts](shortcuts.md) shows the keys for each system.

Many buttons are small symbols. Point at a symbol to see its name. Point at a row or a tab to see more buttons.

This manual uses Simplified Technical English. The sentences are short, and each word has one meaning.
