---
title: Commands
summary: All commands in the palette, with their shortcuts and their IDs for scripts.
---

Press <kbd>Ctrl+Shift+P</kbd> to open the command palette. Type a part of the name to find a command.

The ID is for scripts. The command `outpost run <id>` runs the command in the window. See [Command line](command-line.md#run-a-command-of-the-palette).

The palette also shows your [saved commands](terminal.md#save-a-command), the commands of [packages](packages.md) and the commands for a [dev container](remote.md#use-a-dev-container).

<!-- generated:commands -->

## Agents

| Command | Shortcut | ID |
| --- | --- | --- |
| Ask agent | | `ask-agent` |
| Insert answer | | `insert-answer` |

## Appearance

| Command | Shortcut | ID |
| --- | --- | --- |
| Increase content zoom | <kbd>Ctrl+=</kbd> | `zoom-content-in` |
| Decrease content zoom | <kbd>Ctrl+-</kbd> | `zoom-content-out` |
| Increase UI zoom | <kbd>Ctrl+Shift+=</kbd> | `zoom-ui-in` |
| Decrease UI zoom | <kbd>Ctrl+Shift+-</kbd> | `zoom-ui-out` |
| Reset zoom | <kbd>Ctrl+0</kbd> | `zoom-reset` |
| Select Theme | | `select-theme` |
| Select Display Language | | `select-display-language` |

## Daemon

| Command | Shortcut | ID |
| --- | --- | --- |
| Server status | | `server-status` |
| Stop server | | `server-stop` |
| Restart server | | `server-restart` |
| Reload daemon config | | `daemon-reload` |

## Diagnostics

| Command | Shortcut | ID |
| --- | --- | --- |
| Toggle Problems | | `problems` |

## Editor

| Command | Shortcut | ID |
| --- | --- | --- |
| Format Document | <kbd>Alt+Shift+F</kbd> | `format` |
| Organize Imports | | `organize-imports` |
| Add cursor above | | `editor-add-cursor-above` |
| Add cursor below | | `editor-add-cursor-below` |
| Select next occurrence | | `editor-select-next` |
| Select all occurrences | | `editor-select-all-occurrences` |
| Expand selection | | `editor-expand-selection` |
| Shrink selection | | `editor-shrink-selection` |
| Split selection into lines | | `editor-split-lines` |
| Toggle line comment | | `editor-toggle-comment` |
| Toggle block comment | | `editor-toggle-block-comment` |
| Go to matching bracket | | `editor-matching-bracket` |
| Move line up | | `editor-move-line-up` |
| Move line down | | `editor-move-line-down` |
| Duplicate line | | `editor-duplicate-line` |
| Delete line | | `editor-delete-line` |
| Join lines | | `editor-join-lines` |
| Sort lines ascending | | `editor-sort-lines` |
| Transform to uppercase | | `editor-uppercase` |
| Transform to lowercase | | `editor-lowercase` |
| Indent line | | `editor-indent` |
| Outdent line | | `editor-outdent` |
| Fold | | `editor-fold` |
| Unfold | | `editor-unfold` |
| Fold all | | `editor-fold-all` |
| Unfold all | | `editor-unfold-all` |
| Toggle bookmark | | `editor-bookmark` |
| Next bookmark | | `editor-bookmark-next` |
| Previous bookmark | | `editor-bookmark-previous` |
| Start macro recording | | `editor-macro-start` |
| Stop macro recording | | `editor-macro-stop` |
| Play macro | | `editor-macro-play` |
| Vim: Turn Vim keys on or off | | `toggle-vim` |
| Toggle whitespace | | `editor-toggle-whitespace` |
| Toggle indent guides | | `editor-toggle-guides` |
| Toggle current line highlight | | `editor-toggle-active-line` |
| Toggle ruler at column 80 | | `editor-toggle-ruler` |
| Toggle read-only view | | `editor-toggle-readonly` |
| Rename symbol | <kbd>F2</kbd> | `rename` |
| Show code actions | <kbd>Ctrl+.</kbd> | `code-actions` |
| Show signature help | <kbd>Ctrl+Shift+Space</kbd> | `signature-help` |
| Toggle word wrap | <kbd>Alt+Z</kbd> | `wrap` |
| Change Language Mode | | `change-language-mode` |
| Open active file with… | | `open-with` |
| Change the color at the cursor | | `pick-color` |

## Encoding

| Command | Shortcut | ID |
| --- | --- | --- |
| Reload as UTF-8 | | `editor-reload-utf8` |
| Reload as UTF-16 LE | | `editor-reload-utf16le` |
| Reload as UTF-16 BE | | `editor-reload-utf16be` |
| Reload as Latin-1 | | `editor-reload-latin1` |
| Save as UTF-8 | | `editor-save-utf8` |
| Save as UTF-8 with BOM | | `editor-save-utf8-bom` |
| Save as UTF-16 LE | | `editor-save-utf16le` |
| Save as UTF-16 BE | | `editor-save-utf16be` |
| Save as Latin-1 | | `editor-save-latin1` |
| Set line ending to LF | | `editor-eol-lf` |
| Set line ending to CRLF | | `editor-eol-crlf` |
| Set line ending to CR | | `editor-eol-cr` |

## Explorer

| Command | Shortcut | ID |
| --- | --- | --- |
| Refresh explorer | | `refresh` |
| Cut explorer selection | | `explorer-cut` |
| Paste explorer cut | | `explorer-paste` |
| Open a new explorer | | `new-explorer` |
| Open another workspace beside this one | | `open-host` |
| Reveal active file | | `reveal-active-file` |
| Filter explorer | | `filter-explorer` |

## File

| Command | Shortcut | ID |
| --- | --- | --- |
| Save file | <kbd>Ctrl+S</kbd> | `save` |
| Save all files | <kbd>Ctrl+Shift+S</kbd> | `save-all` |
| New untitled file | <kbd>Ctrl+N</kbd> | `new-untitled` |

## Git

| Command | Shortcut | ID |
| --- | --- | --- |
| Refresh Source Control | | `git-refresh` |
| Git: Switch branch | | `git-switch` |
| Git: Open all changes | | `git-changes` |
| Git: Show or hide who wrote each line | | `git-blame` |
| Git: New worktree | | `git-new-worktree` |
| Git: Pull | | `git-pull` |
| Git: Push | | `git-push` |
| Git: Show history | | `git-history` |
| Git: Show file history | | `git-file-history` |

## LSP

| Command | Shortcut | ID |
| --- | --- | --- |
| Language servers | | `lsp-servers` |
| Restart language server | | `lsp-restart` |
| LSP: Show or hide type and parameter hints | | `toggle-inlay-hints` |

## Markdown

| Command | Shortcut | ID |
| --- | --- | --- |
| Toggle Markdown preview | <kbd>Ctrl+Shift+M</kbd> | `markdown-preview` |
| Open Markdown preview to the side | | `markdown-split` |
| Toggle Markdown contents | | `markdown-contents` |

## Navigation

| Command | Shortcut | ID |
| --- | --- | --- |
| Quick open | <kbd>Ctrl+P</kbd> | `quick-open` |
| Find references | <kbd>Shift+F12</kbd> | `references` |
| Go to Definition | <kbd>F12</kbd> | `definition` |
| Go to implementation | <kbd>Ctrl+F12</kbd> | `implementation` |
| Go to symbol in editor | <kbd>Ctrl+Shift+O</kbd> | `document-symbols` |
| Go to symbol in workspace | <kbd>Ctrl+T</kbd> | `workspace-symbols` |
| Navigate back | <kbd>Alt+[</kbd> | `navigate-back` |
| Navigate forward | <kbd>Alt+]</kbd> | `navigate-forward` |

## Packages

| Command | Shortcut | ID |
| --- | --- | --- |
| Show Packages | | `packages` |

## Preferences

| Command | Shortcut | ID |
| --- | --- | --- |
| Open Settings | <kbd>Ctrl+,</kbd> | `settings` |
| Updates: Look for a new version | | `check-updates` |
| Terminal command: Install outpost | | `install-command` |
| Updates: Show what's new in this version | | `whats-new` |
| Preferences: Set up theme, language and parts | | `welcome` |

## Run

| Command | Shortcut | ID |
| --- | --- | --- |
| Run: Current file | | `run-current-file` |
| Run: New configuration | | `new-run-configuration` |
| Run: Open the configurations file | | `open-run-configurations` |

## Search

| Command | Shortcut | ID |
| --- | --- | --- |
| Search in files | | `search` |
| Search in workspace | <kbd>Ctrl+Shift+F</kbd> | `workspace-search` |
| Replace in files | <kbd>Ctrl+Shift+R</kbd> | `workspace-replace` |
| Search: Move between the sidebar and a dialog | | `search-place` |
| Find in file | <kbd>Ctrl+F</kbd> | `editor-find` |
| Replace in file | <kbd>Ctrl+Alt+F</kbd> | `editor-replace` |
| Query replace in file | <kbd>Ctrl+Shift+H</kbd> | `editor-query-replace` |

## Tabs

| Command | Shortcut | ID |
| --- | --- | --- |
| Pin or unpin tab | | `pin-tab` |
| Split editor right | | `editor-split-right` |
| Split editor down | | `editor-split-down` |
| Close other tabs | | `close-other-tabs` |
| Close tabs to the right | | `close-tabs-right` |
| Close saved tabs | | `close-saved-tabs` |
| Close all tabs | | `close-all-tabs` |

## Terminal

| Command | Shortcut | ID |
| --- | --- | --- |
| New terminal | <kbd>Ctrl+Shift+T</kbd> | `terminal` |
| Split terminal right | | `terminal-split-right` |
| Split terminal down | | `terminal-split-down` |
| Find in terminal scrollback | | `terminal-find` |
| Toggle terminal keyboard capture | | `terminal-capture` |
| Send terminal selection | | `terminal-send` |
| Toggle terminal output follow | | `terminal-follow` |
| Restart terminal | | `terminal-restart` |

## Tours

| Command | Shortcut | ID |
| --- | --- | --- |
| Tours: Open | | `tours-open` |

## View

| Command | Shortcut | ID |
| --- | --- | --- |
| Show Explorer | <kbd>Ctrl+B</kbd> | `explorer` |
| Show Source Control | <kbd>Ctrl+Shift+G</kbd> | `source-control` |
| Show Agents | | `agents` |
| Show Workspaces | | `workspaces` |
| Toggle second sidebar | <kbd>Ctrl+Alt+B</kbd> | `toggle-second-sidebar` |
| Reset the places of the views | | `reset-views` |
| Dashboard: Open | | `dashboard-open` |

## Workspaces

| Command | Shortcut | ID |
| --- | --- | --- |
| Workspace: Open a folder | <kbd>Ctrl+O</kbd> | `open-folder` |
| Workspace: Add a machine | | `add-machine` |
| Workspace: Next | <kbd>Ctrl+Alt+Page Down</kbd> | `workspace-next` |
| Workspace: Previous | <kbd>Ctrl+Alt+Page Up</kbd> | `workspace-previous` |

<!-- /generated -->
