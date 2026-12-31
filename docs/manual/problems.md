---
title: Problems and answers
summary: What to do when a function does not work, and how to get help.
---

## A function is missing

| What you see | What to do |
| --- | --- |
| A button, a view or a command is missing | Its part is off. See [Set parts to off](settings.md#set-parts-to-off). |
| Language servers or packages do not start | The workspace is restricted. See [Trust a workspace](workspaces.md#trust-a-workspace). |
| The terminal does not start | The workspace is blocked. Click **Blocked** in the status bar and change the trust. |
| A file does not show in the explorer or in the search | Git excludes the file, or it is hidden. See [Change what the explorer shows](folders.md#change-what-the-explorer-shows). |
| The explorer shows old files | Click **More** at the top of the explorer and select **Refresh**. |

## The code has no errors or completions

1. Look at the status bar. If it shows **Restricted**, trust the workspace.
2. Click the braces symbol in the status bar.
3. Look at the status of the server.
4. If the server has an error, open its log.
5. Correct the problem that the log shows.
6. Start the server again.

If the list has no server for your language, see [Which languages have a server](code.md#which-languages-have-a-server).

## The formatter does not work

- Make sure that the workspace is trusted.
- Make sure that the program of the formatter is on the host.
- Make sure that the code has no syntax errors.

## A terminal program does not get my shortcut

outpost uses the shortcut before the program. Click **More** in the terminal panel and select **Send every key to the shell**. Press <kbd>Esc</kbd> to stop this.

## outpost cannot connect to a remote host

1. Open a terminal on your computer.
2. Connect with `ssh` to the same host.
3. If `ssh` shows an error, correct it first.
4. In outpost, click **Retry**.

If the message says that the SSH key of the host is not the same as before, ask the person who controls the host. If the new key is correct, remove the old line from your `known_hosts` file. The message shows where the line is.

To let outpost ask for a password, OpenSSH 8.4 or later is necessary on your computer. On Windows, 8.1 is sufficient. The command `ssh -V` shows the version. With an older version, use an SSH key.

## outpost asks to replace the daemon

The daemon on the host has a different version. Click **Replace and connect** to install the correct version. This stops the programs in the terminals of that host. Click **Cancel** to keep them.

## My shortcut does not work

- Make sure that the shortcut is for the correct part. A shortcut for the editor does not work in the terminal.
- Your system or your window manager can use the same keys. Then outpost does not get them.

## The PDF or LaTeX view shows an error

These views use programs on the host. See [Read a PDF](preview.md#read-a-pdf) and [Read LaTeX as pages](preview.md#read-latex-as-pages).

## My changes are not in the file

outpost keeps changes that you did not save. Open the file to see them. If you cannot find the file, click **More** above the text and select **Recovered drafts**.

## Get help

If you find an error in outpost, tell us on [GitHub](https://github.com/amirhosseindavoody/outpost/issues). Give this data:

- The version of outpost. The command `outpost --version` shows it.
- Your system, and the system of the host.
- The steps that cause the error.
- The text of the error message.

> [!CAUTION]
> The issues on GitHub are public. Do not write passwords or private code in them.
