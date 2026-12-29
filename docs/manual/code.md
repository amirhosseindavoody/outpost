---
title: Code help
summary: Errors, completions, definitions, new names and formatters, with the help of language servers.
---

A language server is a program that reads your code. It finds errors, completes names and finds definitions. outpost starts the servers on the host.

> [!NOTE]
> Language servers start only in a [trusted](workspaces.md#trust-a-workspace) workspace.

## Which languages have a server

outpost downloads and starts these servers automatically when you open a file:

| Language | Server |
| --- | --- |
| Python | Ruff and ty |
| Rust | rust-analyzer |
| C and C++ | clangd |
| TOML | Tombi |
| JSON | light-json-lsp |

For other languages, install a server on the host. Then select it in the [settings of the workspace](settings-files.md#workspace-settings). outpost knows 19 other servers by name, such as `gopls`, `pyright` and `typescript-language-server`.

Without a server, outpost still shows colors. It also finds definitions and references by name.

## See errors

An error has a line below the text. Point at the text to read the message.

The status bar shows the number of errors and warnings. Click it to open the **Problems** list. Click an item to go to its line.

![A Python file with errors and the problems list](images/problems.webp)

## Correct an error

1. Put the cursor on the error.
2. Press <kbd>Ctrl+.</kbd>.
3. Select a correction.

## Use completions

outpost shows a list of names as you type.

- Press <kbd>↓</kbd> or <kbd>↑</kbd> to select a name.
- Press <kbd>Enter</kbd> to use it.
- Press <kbd>Esc</kbd> to close the list.

![The list of completions in a Python file](images/completion.webp)

To see the parameters of a function, press <kbd>Ctrl+Shift+Space</kbd>.

## Learn about a name

Point at a name to see its type and its description.

![The description of a Python function](images/hover.webp)

| Task | Shortcut |
| --- | --- |
| Go to the definition | <kbd>F12</kbd>, or <kbd>Ctrl</kbd> and click |
| Find all references | <kbd>Shift+F12</kbd> |
| Go to the implementation | <kbd>Ctrl+F12</kbd> |

![The list of references to a function](images/references.webp)

## Rename a symbol

1. Put the cursor on the name.
2. Press <kbd>F2</kbd>.
3. Type the new name and press <kbd>Enter</kbd>.
4. If the name is in more than one file, read the preview.
5. Click **Apply**.

## Format a file

Press <kbd>Alt+Shift+F</kbd> to format the file.

outpost uses the formatter that the project has a configuration for, such as Prettier, Black or rustfmt. If there is none, it uses the language server.

To format each time you save, set **Format on save** to on in the settings. To select a formatter for a type of file, see [Settings files](settings-files.md#formatters).

> [!NOTE]
> outpost does not install formatters. The program must be on the host.

## Show or hide type hints

Some servers show types and parameter names beside the code. To show or hide them, select **LSP: Show or hide type and parameter hints** in the command palette.

## Control a language server

1. Click the braces symbol at the right end of the status bar.
2. Click a button to start, stop or restart a server, or to see its log.

![The list of language servers](images/language-servers.webp)

If a server stops with an error, outpost starts it again automatically. It tries this three times in one minute.
