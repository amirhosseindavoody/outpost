# Outpost user manual

Version 0.16.0. https://amirhosseindavoody.github.io/outpost/manual/

## Where to start

How to use outpost, from the first start to a full list of shortcuts, commands and settings.

This manual tells you how to use outpost 0.16.0 on Linux, Windows and macOS. Each chapter is about one part of the work.

New to outpost? Do these four steps:

1. [Install outpost](#install-outpost).
2. [Open a folder](#open-a-folder).
3. [Learn the parts of the window](#3-the-window).
4. [Open the command palette](#use-the-command-palette). It finds all commands by name.

> [!TIP]
> On the website, press <kbd>/</kbd> to search this manual. You can search for a task, a command, a shortcut or a setting.

### Start

| Task | Where to start |
| --- | --- |
| Install, update or remove outpost | [Install and start](#2-install-and-start) |
| Learn the words that outpost uses | [Words to know](#words-to-know) |
| Learn the parts of the window | [The window](#3-the-window) |
| Let a project run its own tools | [Trust a workspace](#trust-a-workspace) |

### Edit and find

| Task | Where to start |
| --- | --- |
| Open a file quickly | [Open a file by name](#open-a-file-by-name) |
| Put two files side by side | [Put tabs side by side](#put-tabs-side-by-side) |
| Find text in one file | [Find text in a file](#find-text-in-a-file) |
| Find or replace text in all files | [Find text in all files](#find-text-in-all-files) |
| Edit many places at the same time | [Use more than one cursor](#use-more-than-one-cursor) |
| Read a Markdown file as a page | [Read Markdown as a page](#read-markdown-as-a-page) |
| Look at a table, a picture or a PDF | [View other types of files](#7-view-other-types-of-files) |

### Build and work together

| Task | Where to start |
| --- | --- |
| Commit your changes | [Make a commit](#make-a-commit) |
| Run a program | [Terminals](#10-terminals) |
| Give a task to a coding agent | [Agents](#11-agents) |
| Work on a folder on a different computer | [Remote hosts](#12-remote-hosts) |
| Correct errors in your code | [Code help](#14-code-help) |

### Adjust and look up

| Task | Where to start |
| --- | --- |
| Change the theme, the language or a shortcut | [Settings](#15-settings) |
| Add functions to outpost | [Packages](#16-packages) |
| Control outpost from a script | [Command line](#17-command-line) |
| Solve a problem | [Problems and answers](#18-problems-and-answers) |
| Find a shortcut | [Shortcuts](#a-shortcuts) |
| Find a command | [Commands](#b-commands) |
| Find a setting | [Settings files](#c-settings-files) |

## 1 About outpost

What outpost is, the words that it uses, and how to read this manual.

outpost is a program to write software. It has two parts:

- **The desktop app** shows the window. It runs on your computer.
- **The daemon** does the work. It runs on the computer that has your files.

The daemon keeps your terminals, your agent sessions and your edits. Thus they stay when you close the window or when you lose the network.

outpost is free software with the MIT license. You can read the source code on [GitHub](https://github.com/amirhosseindavoody/outpost).

![The outpost window with the explorer, a Python file and a terminal](https://amirhosseindavoody.github.io/outpost/manual/images/window.webp "The outpost window with a small Python project.")

### Words to know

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

### How to read this manual

**Bold** text is a name that you see in the window. `This type` shows text that you type, a file name or a setting.

These words tell you what to do:

| Word | What to do |
| --- | --- |
| Click | Move the pointer to an item and press the left mouse button one time. |
| Right-click | Move the pointer to an item and press the right mouse button. |
| Point at | Move the pointer to an item and do not press a button. |
| Press | Push a key, or push two or more keys together. |
| Drag | Hold the left mouse button and move the pointer. |

The shortcuts in the text are for Linux and Windows. On macOS, use <kbd>Cmd</kbd> when you see <kbd>Ctrl</kbd>. The chapter [Shortcuts](#a-shortcuts) shows the keys for each system.

Many buttons are small symbols. Point at a symbol to see its name. Point at a row or a tab to see more buttons.

This manual uses Simplified Technical English. The sentences are short, and each word has one meaning.

## 2 Install and start

Install outpost on Linux, Windows or macOS, open the first folder, and keep outpost up to date.

### Before you install

Your computer must have one of these systems:

| System | What is necessary |
| --- | --- |
| Linux | A system from 2024 or later with GTK 4, such as Ubuntu 24.04, Debian 13 or Fedora 40 |
| Windows | 64-bit Windows on an x86 or ARM processor |
| macOS | macOS 11 or later on Apple silicon or Intel |

> [!NOTE]
> The files do not have a signature at this time. Thus macOS and Windows can show a message when you start outpost for the first time.

### Install outpost

#### On Windows

1. Open PowerShell.
2. Paste this line and press <kbd>Enter</kbd>:

```powershell
irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex
```

The script downloads outpost and examines the file for errors. Then it adds the `outpost` command to your terminals.

You can also download an installer from the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest). Use the file that ends in `-setup.exe` to install outpost for you. Use the file that ends in `.msi` to install it for all users.

#### On macOS

1. Open the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest).
2. Download the file that ends in `macos-arm64.dmg` for Apple silicon. For Intel, download the file that ends in `macos-x86_64.dmg`.
3. Open the file.
4. Drag outpost to **Applications**.
5. Open outpost.

macOS blocks the first start. To permit it, open **System Settings**, then **Privacy & Security**, and permit outpost.

#### On Linux

Download the file for your system from the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest). The name starts with `outpost-desktop`.

| System | File | Command to install it |
| --- | --- | --- |
| Debian, Ubuntu | `.deb` | `sudo apt install ./outpost-desktop_*.deb` |
| Fedora | `.rpm` | `sudo dnf install ./outpost-desktop-*.rpm` |
| Arch | `.pkg.tar.zst` | `sudo pacman -U outpost-desktop-*.pkg.tar.zst` |
| Other systems | `.AppImage` | `chmod +x outpost-desktop-*.AppImage`, then start the file |

> [!NOTE]
> The file `install.sh` installs only the command and the daemon. Use it on a Linux server that has no screen. See [Remote hosts](#12-remote-hosts).

### Open a folder

outpost works on one folder at a time. This folder is the workspace.

To open a folder from a terminal, type `outpost` and the folder:

```sh
outpost ~/projects/harbour
```

To open the folder that you used last, start outpost from the menu of your system.

To open a different folder from the window:

1. Press <kbd>Ctrl+O</kbd>.
2. Type a part of the name of a folder, or click a folder to go into it.
3. When you are in the correct folder, press <kbd>Enter</kbd>.

See [Open a folder from the window](#open-a-folder-from-the-window).

### Set up outpost

At the first start, outpost asks for three things: a theme, a language and the parts that you use.

![The page of the first start, with a theme, a language and the parts](https://amirhosseindavoody.github.io/outpost/manual/images/first-start.webp "You can change all of these later.")

1. Select a theme.
2. Select a language for the window.
3. Set the switch of each part that you do not use to off.
4. Click **Start**.

A new theme and a new language show the next time you start outpost.

To see this page again, open the [command palette](#use-the-command-palette) and select **Preferences: Set up theme, language and parts**.

### Trust your folder

A new workspace is **Restricted**. You can read files, edit files and use terminals. But outpost does not start the tools of the project, such as language servers and packages.

If you know the source of the project, trust it:

1. Click **Restricted** at the bottom of the window.
2. Select **Trust workspace**.

![The trust menu above the status bar](https://amirhosseindavoody.github.io/outpost/manual/images/trust-menu.webp)

> [!CAUTION]
> Trust a workspace only if you know its source. A trusted project can start programs on your computer.

See [Trust a workspace](#trust-a-workspace) for more data.

### Install the terminal command

The packages for Linux and the installers for Windows add the `outpost` command. The AppImage, the `.tar.gz` file and the macOS app do not.

To add the command, open the command palette and select **Terminal command: Install outpost**.

### Update outpost

outpost looks for a new version one time each day. When there is a new version, its number shows at the bottom right of the window.

1. Click the version number.
2. Read the list of changes.
3. Click **Update and restart**.

To look for a new version immediately, open the command palette and select **Updates: Look for a new version**.

| If you installed outpost with | Do this to update it |
| --- | --- |
| AppImage, `.tar.gz` or `.dmg` | Use **Update and restart** |
| The Windows script, the `.zip` or the `-setup.exe` file | Use **Update and restart** |
| `.deb`, `.rpm`, the Arch package or `.msi` | Download the new file and install it |

> [!CAUTION]
> On Linux and macOS, your terminals stay on the old daemon after an update. The command `outpost restart` starts the new daemon. It also stops all programs in your terminals. Save your work first.

To stop the daily check, open **Settings** and set **Look for updates** to off.

### Remove outpost

1. Close outpost.
2. Stop the daemon with `outpost stop`.
3. Remove the program in the usual way for your system.

If you used `install.sh`, remove the files `outpost` and `outpostd` from `~/.local/bin`.

outpost does not remove your settings. To remove them, delete the folders in [Files and folders](#d-files-and-folders).

## 3 The window

The parts of the window, the command palette, and the size of the text.

![The parts of the window with numbers](https://amirhosseindavoody.github.io/outpost/manual/images/window-parts.webp "The parts of the window.")

| Number | Part | What it does |
| --- | --- | --- |
| 1 | Sidebar button and workspace menu | Shows or hides the sidebar. Opens a different workspace. |
| 2 | Command palette | Finds commands and files by name. |
| 3 | Activity bar | Selects what the sidebar shows. |
| 4 | Sidebar | Shows the explorer, source control, agents or search. |
| 5 | Dock | Shows files and other blocks as tabs. |
| 6 | Terminal panel | Shows your terminals. |
| 7 | Status bar | Shows data about the workspace and the open file. |
| 8 | Second sidebar | Shows the list of workspaces. |

Drag the edge of the sidebar to change its width. Drag the top edge of the terminal panel to change its height.

### Use the command palette

The command palette has all commands. If you do not know where a function is, look here first.

1. Press <kbd>Ctrl+Shift+P</kbd>.
2. Type a part of the name.
3. Press <kbd>↓</kbd> or <kbd>↑</kbd> to select a command.
4. Press <kbd>Enter</kbd>.

![The command palette with the commands for a split](https://amirhosseindavoody.github.io/outpost/manual/images/palette.webp "Type a word to see the commands that have it in their names.")

Press <kbd>Esc</kbd> to close the palette. The chapter [Commands](#b-commands) has a list of all commands.

### Use the activity bar

The activity bar is at the left edge of the window.

| View | What it shows | Shortcut |
| --- | --- | --- |
| **Explorer** | The files and folders of the workspace | <kbd>Ctrl+B</kbd> |
| **Source Control** | Your changes, the commits and the branches | <kbd>Ctrl+Shift+G</kbd> |
| **Agents** | The sessions with coding agents | |
| **Search in workspace** | Text in all files | <kbd>Ctrl+Shift+F</kbd> |
| **Tours** | Guided tours of the code, if the workspace has some | |
| **Workspaces** | All your workspaces. This view is in the second sidebar at first. | |
| **Settings** | The settings, as a tab in the dock | <kbd>Ctrl+,</kbd> |

A number on **Source Control** is the number of changed files. A dot on **Agents** tells you that an agent waits for your answer.

### Go to a different workspace

The second sidebar is at the right edge of the window. It shows all your workspaces. If some are on a different computer, they are in groups, one for each computer.

- Click a workspace to open it in this window.
- Click **Add workspace** (the plus sign) to [open a folder](#open-a-folder-from-the-window) on your computer or on a different one.
- Point at a workspace to see the buttons that edit it or remove it from the list.

Press <kbd>Ctrl+Alt+B</kbd> to show or hide the second sidebar.

### Move a view

You can drag each view of the activity bar to a different place. Drag its icon, or drag the title at the top of the view.

| Where you drop it | What occurs |
| --- | --- |
| On a different view | The two views show together, one above the other. |
| At the right edge of the window | The view goes to the second sidebar. |
| On the activity bar | The view gets its own icon. |
| Between two icons | The icon moves there. |

A blue area shows where the view will go. Press <kbd>Esc</kbd> to stop.

![Source Control on its way to a position below the explorer](https://amirhosseindavoody.github.io/outpost/manual/images/move-view.webp "Drop the view in the blue area.")

When two views show together, click the title of a view to close it or to open it again. Drag the line between the views to change their heights.

To move a view without a drag, right-click its icon or its title and select a place. To put all views back, select **Reset the places of the views** in the same menu.

### Read the status bar

The left side is about the workspace. The right side is about the open file. An item shows only when it has something to tell you.

![The left side of the status bar](https://amirhosseindavoody.github.io/outpost/manual/images/status-left.webp "The left side.")

![The right side of the status bar](https://amirhosseindavoody.github.io/outpost/manual/images/status-right.webp "The right side.")

| Item | What it shows | When you click it |
| --- | --- | --- |
| Host | Your computer, or the name of the remote host | The workspace menu opens |
| **Restricted** or **Blocked** | The trust of the workspace | You can change the trust |
| Branch | The Git branch, with `*` if there are changes | You can go to a different branch |
| Arrows | The number of commits to pull and to push | You can pull and push |
| Problems | The number of errors and warnings | The **Problems** list opens |
| Ports | The ports that your programs use | The **Ports** list opens |
| Name and time | Who changed this line last | The commit opens |
| Line and column | The position of the cursor | You can go to a line |
| Spaces or tabs | The indentation of the file | |
| Encoding | The encoding of the file, such as `UTF-8` | You can change the encoding |
| Line ending | `LF` or `CRLF` | You can change the line ending |
| Braces | The language servers | The list of servers opens |
| Language | The language of the file | You can select a different language |
| Bell | The number of items that wait for you | The **Activity** list opens |

### Use the dashboard

The dashboard shows when no tab is open. It shows your last files, your saved commands, the tours and some shortcuts. Click an item to open it.

![The dashboard with saved commands and shortcuts](https://amirhosseindavoody.github.io/outpost/manual/images/dashboard.webp)

To open the dashboard at any time, select **Dashboard: Open** in the command palette.

### Change the size of the text

You can change the size of the content only, or the size of the full window. The content is the text in the editor, the Markdown page and the terminals.

| Press | On macOS | What it does |
| --- | --- | --- |
| <kbd>Ctrl+=</kbd> | <kbd>Cmd+=</kbd> | Makes the content larger |
| <kbd>Ctrl+-</kbd> | <kbd>Cmd+-</kbd> | Makes the content smaller |
| <kbd>Ctrl+Shift+=</kbd> | <kbd>Cmd+Shift+=</kbd> | Makes the full window larger |
| <kbd>Ctrl+Shift+-</kbd> | <kbd>Cmd+Shift+-</kbd> | Makes the full window smaller |
| <kbd>Ctrl+0</kbd> | <kbd>Cmd+0</kbd> | Sets the two sizes to 100% |

On most keyboards, the key with the equals sign is also the plus key. On Windows, you can also use the plus on the number pad.

Each press changes the size by 10%, from 80% to 200%. The status bar shows a size that is not 100%. Click it there to go back to 100%. outpost keeps the sizes when you close the window.

> [!NOTE]
> The size of the system menus does not change.

To set an accurate size for the text, see [Settings](#change-a-setting).

### Answer a message bar

Sometimes a bar shows below the top edge of the window. It tells you that something waits for you:

- An agent asks for permission. See [Give permission to an agent](#give-permission-to-an-agent).
- A program wants to open a link. See [Open a link from a remote program](#open-a-link-from-a-remote-program).
- A program started to use a port. See [Open a port](#open-a-port).
- An operation failed. Read the message, then click **Retry** if the bar has this button.

Click a button on the bar, or close the bar.

## 4 Open files and move between them

Open files, keep them in tabs, put them side by side, and go back to the last position.

### Open a file from the explorer

1. Press <kbd>Ctrl+B</kbd> to show the explorer.
2. Click a folder to open it.
3. Click a file.

One click opens a temporary tab. Its name is in italic type. The next file that you click replaces this tab.

To keep the tab, click the file two times, press <kbd>Enter</kbd>, or edit the file.

### Open a file by name

1. Press <kbd>Ctrl+P</kbd>.
2. Type a part of the name or of the path.
3. Press <kbd>Enter</kbd> to open the first file in the list.

![Quick open with the word "tide"](https://amirhosseindavoody.github.io/outpost/manual/images/quick-open.webp "Type a part of the name. The best result is at the top.")

The list does not show files that `.gitignore` excludes. It can hold 1,000,000 files.

### Open a file outside the workspace

You can open all files that you can read on the computer of the workspace.

1. Press <kbd>Ctrl+O</kbd>.
2. Type the path, such as `/etc/hosts`.
3. Press <kbd>Enter</kbd> when the file is the first in the list.

![The dialog with the files of a folder](https://amirhosseindavoody.github.io/outpost/manual/images/open-file.webp "The dialog shows the folders first, and then the files.")

The file opens in a tab. The line above the text shows its full path. To see the other files in a folder of this path, click the folder.

These also open files outside the workspace:

- <kbd>F12</kbd> (go to the definition), for example in the library of your language
- A path in the output of a terminal
- The command `outpost open` with a full path

The search, Git and the agents do not use these files. They use only the folder of the workspace.

### Go to a line or a symbol

A symbol is a name in your code, such as a function or a class.

| Task | What to do |
| --- | --- |
| Go to a line | Click the line and column in the status bar. Type a number, such as `40` or `40:12`. |
| Go to a symbol in this file | Press <kbd>Ctrl+Shift+O</kbd>. |
| Go to a symbol in the workspace | Press <kbd>Ctrl+T</kbd>. |
| Go to the definition of a name | Hold <kbd>Ctrl</kbd> and click the name, or press <kbd>F12</kbd>. |
| Go back | Press <kbd>Alt+[</kbd>. |
| Go forward | Press <kbd>Alt+]</kbd>. |

![The list of the symbols in a Python file](https://amirhosseindavoody.github.io/outpost/manual/images/symbols.webp)

### Work with tabs

- To close a tab, click the **×** on the tab.
- To move a tab, drag it along the row of tabs.
- To see all functions of a tab, right-click it.

| Tab menu | What it does |
| --- | --- |
| **Pin tab** | Keeps the tab at the start of the row |
| **Split right**, **Split down** | Shows the tab in a new group |
| **Close Others** | Closes all other tabs |
| **Close to the Right** | Closes the tabs on the right side |
| **Close Saved** | Closes the tabs that have no changes |
| **Close All** | Closes all tabs |

A dot on a tab tells you that the file has changes that you did not save.

If you close such a tab, outpost asks what to do:

| Button | What it does |
| --- | --- |
| **Save** | Saves the file and closes the tab |
| **Keep draft** | Closes the tab and keeps your changes. They show again when you open the file. |
| **Discard draft** | Closes the tab and removes your changes |
| **Cancel** | Does not close the tab |

### Put tabs side by side

The dock can show many groups of tabs at the same time.

1. Drag a tab to an edge of the dock.
2. When the colored area shows the correct position, release the mouse button.

![A tab above the right half of the dock](https://amirhosseindavoody.github.io/outpost/manual/images/drop-target.webp "The colored area shows where the tab will go.")

Files, terminals, settings, agent sessions and all other blocks can go side by side.

![A file and the settings side by side](https://amirhosseindavoody.github.io/outpost/manual/images/split.webp)

Drag the line between two groups to change their size. To close a group, close or move its last tab.

outpost keeps the layout of each workspace. You see the same tabs when you open the workspace again.

### Open a file with a different view

outpost selects a view for each file. For example, a `.csv` file opens as a table. To use a different view:

1. Right-click the file in the explorer.
2. Point at **Open With**.
3. Select a view.

To always use a view for a type of file, use the `openers` setting. See [Settings files](#openers).

## 5 Find and replace

Find text in one file or in all files, and replace it safely.

### Find text in a file

1. Press <kbd>Ctrl+F</kbd>.
2. Type the text.
3. Press <kbd>F3</kbd> to go to the next match.
4. Press <kbd>Shift+F3</kbd> to go to the previous match.

![The find bar above a Python file](https://amirhosseindavoody.github.io/outpost/manual/images/find.webp "The bar shows the number of matches.")

The buttons in the bar change the search:

| Button | What it does |
| --- | --- |
| `Aa` | Makes a difference between large and small letters |
| `ab` | Finds full words only |
| `.*` | Uses a regular expression |
| **Find in selection** | Finds text only in the selected lines |

Press <kbd>Esc</kbd> to close the bar.

### Replace text in a file

1. Press <kbd>Ctrl+Alt+F</kbd>.
2. Type the text to find.
3. Type the new text in the second box.
4. Click **Replace** to change one match, or click **Replace all**.

To examine each match before you change it, click **Review each match**, or press <kbd>Ctrl+Shift+H</kbd>. Then accept or skip each match.

![The bar that asks about each match](https://amirhosseindavoody.github.io/outpost/manual/images/replace-review.webp)

With a regular expression, you can use groups. For example, find `(\w+)_m` and replace it with `$1_metres`.

### Find text in all files

1. Press <kbd>Ctrl+Shift+F</kbd>.
2. Type the text.
3. Press <kbd>Enter</kbd>.
4. Click a result to open the file at that line.

![The search view with results in five files](https://amirhosseindavoody.github.io/outpost/manual/images/search.webp)

To search only some files, click **Choose which files to search** (the three dots). Then type a pattern:

| Box | Example | What it does |
| --- | --- | --- |
| Files to include | `*.py, docs/**` | Searches only these files |
| Files to exclude | `*.test.py` | Does not search these files |

outpost does not search files that `.gitignore` excludes. To search them also, set **Skip ignored files** to off.

You can show the results in two ways. Click **Show the results as a tree** to put them below their folders.

You can also move the search to the center of the window. Click **Move the search to a dialog**.

> [!NOTE]
> One search shows 500 results as a maximum. It does not look in files that are larger than 16 MiB. The results tell you when this occurs.

### Replace text in all files

1. Press <kbd>Ctrl+Shift+R</kbd>.
2. Type the text to find and press <kbd>Enter</kbd>.
3. Type the new text in the second box.
4. Click **Preview**.
5. Read the changes in the new tab.
6. Click **Apply**.

![A preview of the changes in five files](https://amirhosseindavoody.github.io/outpost/manual/images/replace-preview.webp "The preview shows each change before outpost writes it.")

If one file cannot change, outpost changes no files. Thus the workspace does not stay in a half-changed condition.

### Keep files out of the search

To keep files out of the search, the palette and the explorer, add this to `.outpost/settings.json` in the workspace:

```json
{
  "files": { "exclude": ["*.snap", "fixtures/large"] }
}
```

## 6 Edit and save files

Edit with many cursors, fold code, save files, and solve a conflict with the file on the disk.

### Make a new file

1. Press <kbd>Ctrl+N</kbd>.
2. Type your text.
3. Press <kbd>Ctrl+S</kbd>.
4. Type a path for the file and press <kbd>Enter</kbd>.

You can also make a file in the [explorer](#make-a-file-or-a-folder).

### Save a file

| Task | What to do |
| --- | --- |
| Save this file | Press <kbd>Ctrl+S</kbd>. |
| Save all files | Press <kbd>Ctrl+Shift+S</kbd>. |
| Save a copy with a new name | Click **More** (the three dots) above the text and select **Save As…**. |
| Save automatically | Set **Auto-save** to on in the settings. |

outpost keeps a copy of changes that you did not save. If the window closes, your changes show again when you open the file. To see all such files, click **More** and select **Recovered drafts**.

outpost can also change a file each time you save it:

| Setting | What it does |
| --- | --- |
| **Format on save** | Formats the code |
| **Trim trailing whitespace** | Removes spaces at the end of each line |
| **Insert final newline** | Adds an empty line at the end of the file |
| **Organize imports on save** | Sorts the imports |
| **Fix problems on save** | Applies the corrections of the language server |

See [Change a setting](#change-a-setting).

### Use more than one cursor

With more than one cursor, you type the same text in many places at the same time.

![The same word selected in more than one place](https://amirhosseindavoody.github.io/outpost/manual/images/cursors.webp "Each selected word has a cursor. What you type goes to all of them.")

To add a cursor for each place that has the same word:

1. Put the cursor on the word.
2. Open the command palette.
3. Select **Select next occurrence**.
4. Do step 3 again for each place.

To select all places in one step, use **Select all occurrences**.

To add a cursor on the line above or below, use **Add cursor above** or **Add cursor below**.

To select a column of text, hold <kbd>Alt+Shift</kbd> and drag. On Linux, hold <kbd>Ctrl+Alt</kbd> and drag.

To go back to one cursor, click in the text.

### Change lines

These commands are in the command palette:

| Command | What it does |
| --- | --- |
| **Move line up**, **Move line down** | Moves the line |
| **Duplicate line** | Makes a copy of the line below |
| **Delete line** | Removes the line |
| **Join lines** | Puts the next line at the end of this line |
| **Sort lines ascending** | Sorts the selected lines from A to Z |
| **Toggle line comment** | Makes the line a comment, or makes it code again |
| **Transform to uppercase** | Changes the selected text to large letters |

### Fold code

Folded code shows only its first line. Click the arrow at the left of a line to fold the lines below it. Click the arrow again to open them.

To fold all of the file, use **Fold all** in the command palette. To open it, use **Unfold all**.

### See more in the text

| Command | What it does |
| --- | --- |
| **Toggle word wrap** (<kbd>Alt+Z</kbd>) | Puts long lines on more than one row |
| **Toggle whitespace** | Shows spaces and tabs |
| **Toggle indent guides** | Shows vertical lines for the indentation |
| **Toggle ruler at column 80** | Shows a vertical line at column 80 |
| **Toggle bookmark** | Puts a mark on the line |
| **Next bookmark** | Goes to the next mark |

### Change a color

outpost shows a small square before each color in your code.

1. Click the square.
2. Select a color.

![The color panel above a CSS file](https://amirhosseindavoody.github.io/outpost/manual/images/color.webp)

### Record a macro

A macro repeats a sequence of editor commands.

1. Select **Start macro recording** in the command palette.
2. Use the commands that you want to record.
3. Select **Stop macro recording**.
4. Select **Play macro** to do the commands again.

A macro can hold 32 commands.

### Change the encoding or the line ending

The status bar shows the encoding and the line ending of the file.

- To read the file with a different encoding, click the encoding and point at **Reopen with**.
- To write the file with a different encoding, click the encoding and point at **Save with**.
- To change the line ending, click `LF` or `CRLF`.

![The menu for the encoding](https://amirhosseindavoody.github.io/outpost/manual/images/encoding.webp)

outpost can use UTF-8, UTF-16 and Latin-1.

### Solve a conflict with the disk

Sometimes a different program changes a file that you edit. Then a bar shows above the text: **The file changed on disk**.

![The bar tells you that the file changed on the disk](https://amirhosseindavoody.github.io/outpost/manual/images/disk-conflict.webp)

| Button | What it does |
| --- | --- |
| **Compare** | Shows your text and the file on the disk side by side |
| **Reload disk** | Uses the file on the disk and removes your changes |
| **Keep my edits** | Keeps your text. The next save writes it over the file on the disk. |

If you have no changes, outpost loads the new file automatically.

### Edit a very large file

A file that is larger than 1 MiB opens in the large file view. It shows a part of the file at a time. Thus a file of some gigabytes opens immediately.

You can scroll, find text, go to a line, edit and save. Language servers do not work in this view.

### Use Vim keys

If you know Vim, you can use its keys in the editor.

1. Open the command palette.
2. Select **Vim: Turn Vim keys on or off**.

The status bar shows the mode. outpost has the usual modes, motions, text objects, registers and macros, and commands such as `:w` and `:s`. The page [Vim keys](https://github.com/amirhosseindavoody/outpost/blob/main/docs/ui/vim.md) has the full list.

The shortcuts of outpost have priority. For example, <kbd>Ctrl+F</kbd> opens the find bar.

## 7 View other types of files

Markdown, tables, pictures, PDF, Word, spreadsheets, LaTeX, archives, logs and binary files.

outpost selects a view for each type of file. To use a different view, see [Open a file with a different view](#open-a-file-with-a-different-view).

| Type of file | View |
| --- | --- |
| `.md`, `.markdown`, `.mdx` | Text, with a [Markdown page](#read-markdown-as-a-page) |
| `.csv`, `.tsv`, `.psv` | [Table](#read-a-table) |
| `.xlsx`, `.xls`, `.ods` | [Spreadsheet](#read-a-table) |
| PNG, JPEG, GIF, WebP, SVG | [Picture](#look-at-a-picture) |
| `.pdf` | [Pages](#read-a-pdf) |
| `.docx` | [Text of the document](#read-a-word-document) |
| `.tex` | Text, with [LaTeX pages](#read-latex-as-pages) |
| `.zip`, `.jar`, `.tar`, `.tar.gz` | [List of the files](#look-in-an-archive) |
| Logs with terminal colors | [Colored text](#read-a-log-with-colors) |
| Binary files | [Bytes](#look-at-the-bytes-of-a-file) |

### Read Markdown as a page

1. Open a Markdown file.
2. Click **Open Markdown preview to the side** (the two columns) at the right end of the tabs.

![A Markdown file and its page side by side](https://amirhosseindavoody.github.io/outpost/manual/images/markdown.webp "The page changes as you type.")

Press <kbd>Ctrl+Shift+M</kbd> to go from the text to the page and back.

The page shows tables, lists with boxes, pictures, code with colors, math and Mermaid diagrams. Click a box in a list to set it. Click a link to open the file.

**Contents** in the explorer shows the headings of the file. Click a heading to go there.

#### Change the width of the page

Drag the left or the right edge of the page. A small mark shows where each edge is. The page stays in the center of the tab, and each Markdown page uses the same width.

To fill the full tab again, drag the edge to the side of the tab. You can also double-click the edge.

#### Look at a picture in the page

Click a picture or a diagram to make it larger. It opens above the window.

- To zoom, press <kbd>Ctrl+=</kbd> or <kbd>Ctrl+-</kbd>. You can also hold <kbd>Ctrl</kbd> and turn the mouse wheel, or use **−** and **+** at the top.
- To move the picture, drag it.
- To close it, press <kbd>Escape</kbd> or click next to it.

A click on a picture that is a link opens the link. If the link goes to a picture, the picture becomes larger.

#### Write in the page

1. Click **Edit here** (the pencil) at the top right of the page.
2. Type in the page.
3. Click **Back to reading** (the eye) when you complete your work.

Each change goes to the file. The marks of a word, such as `**`, show when the cursor is on the word.

#### Paste a picture

Copy a picture or a screenshot. Then press <kbd>Ctrl+V</kbd> in a Markdown file. outpost saves the picture in the same folder and adds a link to it.

### Read a table

A `.csv` file opens as a table with 200 rows on each page. Use the arrows in the bar to go to the next page. A table can have millions of rows.

![A table with the data of a tide gauge](https://amirhosseindavoody.github.io/outpost/manual/images/table.webp)

A spreadsheet looks almost the same. The tabs at the bottom show the sheets.

![A spreadsheet with two sheets](https://amirhosseindavoody.github.io/outpost/manual/images/spreadsheet.webp)

> [!NOTE]
> A spreadsheet shows the last values that were calculated. You cannot edit it here.

### Look at a picture

![A picture in the picture view](https://amirhosseindavoody.github.io/outpost/manual/images/picture.webp)

- To zoom, hold <kbd>Ctrl</kbd> and turn the mouse wheel. You can also use **−** and **+** in the bar.
- To move the picture, drag it.
- To change between the full size and a size that fits, click the percentage in the bar.

### Read a PDF

The pages show one below the other. The bar shows the page number. You can zoom in the same way as in a picture.

![A PDF with the rules of the harbour](https://amirhosseindavoody.github.io/outpost/manual/images/pdf.webp)

> [!NOTE]
> The host must have the program `poppler`. On Debian and Ubuntu, install it with `sudo apt install poppler-utils`.

### Read a Word document

outpost shows the text of a `.docx` file with its headings, lists, tables and pictures. It does not show the layout of the pages.

![The text of a Word document](https://amirhosseindavoody.github.io/outpost/manual/images/word.webp)

### Read LaTeX as pages

1. Open a `.tex` file.
2. Press <kbd>Ctrl+Shift+M</kbd>.

outpost makes the pages again each time you save. If there is an error, it shows below the pages. Click the error to go to its line.

The host must have `tectonic`, `latexmk` or `pdflatex`. The workspace must be [trusted](#trust-a-workspace).

### Look in an archive

An archive shows its files as folders. outpost does not unpack it.

![The files in a zip archive](https://amirhosseindavoody.github.io/outpost/manual/images/archive.webp)

- Click a text file to read it.
- To copy a file to the folder of the archive, right-click it and select **Extract next to the archive**.

### Read a log with colors

A log file can have the color codes of a terminal. outpost shows the colors and removes the codes.

![A log file with colors](https://amirhosseindavoody.github.io/outpost/manual/images/log.webp)

### Look at the bytes of a file

A file with unknown data opens as bytes. The left column shows the position. The right column shows the bytes that are text. To go to a position, type it in **Go to offset**.

![The bytes of a binary file](https://amirhosseindavoody.github.io/outpost/manual/images/hex.webp)

## 8 Work with files and folders

Make, rename, move and delete files in the explorer, and see what agents changed.

Press <kbd>Ctrl+B</kbd> to show the explorer. It shows changes automatically. For example, a file that a program makes in a terminal shows immediately.

![The explorer with a menu for a file](https://amirhosseindavoody.github.io/outpost/manual/images/explorer-menu.webp)

### Make a file or a folder

1. Click **New file** or **New folder** at the top of the explorer.
2. Type a name.
3. Press <kbd>Enter</kbd>.

You can type a path, such as `docs/images/map.png`. outpost makes the folders that are missing.

To make a file in a specified folder, right-click the folder and select **New file**.

### Rename, move and delete

| Task | What to do |
| --- | --- |
| Rename an item | Right-click it and select **Rename**. |
| Move an item | Drag it to a folder. |
| Move an item with the menu | Right-click it and select **Cut**. Then right-click the folder and select **Paste**. |
| Copy the path | Right-click the item and select **Copy path** or **Copy relative path**. |
| Copy files from your computer | Drag them from your file manager to the explorer. |
| Delete an item | Right-click it and select **Delete**. |

> [!CAUTION]
> **Delete** removes the item from the disk. It does not go to a trash folder.

If a file with the same name is in the folder, outpost asks you to select **Overwrite** or **Skip**.

You cannot rename, move or delete a file that has changes that you did not save. Save the file first.

### Work with more than one item

1. Click **More** (the three dots) at the top of the explorer.
2. Select **Select files**.
3. Click each file.
4. Use the buttons above the list to cut the files, copy their paths or delete them.

To stop, select **Select files** again.

### Change what the explorer shows

Click **More** (the three dots) at the top of the explorer:

| Item | What it does |
| --- | --- |
| **Filter files** | Shows only the names that contain your text |
| **Refresh** | Reads the folders again |
| **Collapse folders** | Closes all folders |
| **Show hidden files** | Shows names that start with a dot |
| **Show ignored files** | Shows files that `.gitignore` excludes |
| **Sort folders first** | Puts the folders before the files |

> [!NOTE]
> Use **Refresh** on a network disk, such as NFS. Such a disk does not tell outpost about changes.

### Read the colors and marks

| Mark | What it means |
| --- | --- |
| `U` and a blue name | The file is new and not in Git |
| `M` and an orange name | The file has changes |
| Dot on a folder | A file in the folder has changes |
| Eye | An agent read the file |
| Pen | An agent changed the file |

The marks of agents go away after 15 minutes.

![The explorer with marks from an agent](https://amirhosseindavoody.github.io/outpost/manual/images/agent-marks.webp)

### Open a second explorer

To see two folders at the same time, right-click a folder and select **Open in New Explorer**. The new explorer opens as a tab in the dock.

To see the files of a different workspace, see [Copy files between hosts](#copy-files-between-hosts).

### Follow a code tour

A tour shows you the code one step at a time. The tours are `.json` files in the folder `.tours`. outpost reads the format of CodeTour.

1. Click **Tours** in the activity bar.
2. Click a tour.
3. Click **Next** to go to the next step.

![A step of a tour and the line that it tells you about](https://amirhosseindavoody.github.io/outpost/manual/images/tour.webp)

## 9 Git

See your changes, make commits, go to a different branch, and solve merge conflicts.

Press <kbd>Ctrl+Shift+G</kbd> to show **Source Control**. It follows your repository. If you use `git` in a terminal, the view changes automatically.

![Source control with changes and the commit graph](https://amirhosseindavoody.github.io/outpost/manual/images/source-control.webp)

### Look at your changes

Click a file in the list to see its changes. The old text is on the left side and the new text is on the right side.

![The changes in one file, side by side](https://amirhosseindavoody.github.io/outpost/manual/images/diff.webp)

| Button | What it does |
| --- | --- |
| **Previous change**, **Next change** | Goes to a change |
| **Edit the file here** | Lets you change the new text |
| **Show in one column** | Shows the old and the new lines together |
| **Open file** | Opens the file in the editor |

To see all changes in one tab, select **Git: Open all changes** in the command palette.

![All changes in one tab](https://amirhosseindavoody.github.io/outpost/manual/images/all-changes.webp)

### Make a commit

1. Point at a file in **Changes**.
2. Click **Stage changes** (the plus symbol). The file moves to **Staged**.
3. Do steps 1 and 2 for each file.
4. Type a message in the box at the top.
5. Press <kbd>Enter</kbd>.

To stage only one part of a file, open its changes. Point at the part and click **Stage this change**.

#### Select files with check boxes

If you do not use the staging area, you can select files with check boxes:

1. Click **More** (the three dots) at the top of the view.
2. Select **Choose files to commit by ticking them**.
3. Set the box of each file that you want in the commit.
4. Type a message and press <kbd>Enter</kbd>.

### Discard a change

1. Point at a file in **Changes**.
2. Click **Discard changes**.
3. Read the question and click **Revert**.

> [!CAUTION]
> You cannot get a discarded change back.

### Pull and push

The status bar shows two numbers, such as `2↓ 1↑`. The first number is the commits to pull. The second number is the commits to push.

Click the numbers. Then select **Pull** or **Push**.

### Go to a different branch

1. Click the branch in the status bar.
2. Type a part of the name.
3. Press <kbd>Enter</kbd>.

To make a new branch, type a new name and select **Create branch**.

![The list of branches](https://amirhosseindavoody.github.io/outpost/manual/images/branches.webp)

**Branches** in the view shows all branches as a tree. Click a branch to see only its commits. Right-click it to compare it with your files.

### Look at the history

**Graph** at the bottom of the view shows the commits of all branches. Click a commit to see its files.

| Task | What to do |
| --- | --- |
| See the full history | Click **More** and select **Show history**. |
| See the history of one file | Open the file. Then select **Git: Show file history** in the command palette. |
| See all changes of a commit | Point at the commit and click **Open every file of this commit in one tab**. |
| Compare a commit with your files | Point at the commit and click **Compare this commit with the working tree**. |

![The history of the repository](https://amirhosseindavoody.github.io/outpost/manual/images/history.webp)

### See who changed a line

The status bar shows who changed the line of the cursor last. Click it to open the commit.

To show this for all lines, select **Git: Show or hide who wrote each line** in the command palette.

![The names of the authors beside the lines](https://amirhosseindavoody.github.io/outpost/manual/images/blame.webp)

### Solve a merge conflict

When a merge stops, the files with a conflict show in the list.

1. Click a file with a conflict.
2. Click **Current**, **Incoming**, **Both** or **Base** in the bar above the text.
3. Go to the next conflict and do step 2 again.
4. Save the file.
5. Stage the file.
6. Make a commit.

![The merge bar above a conflict](https://amirhosseindavoody.github.io/outpost/manual/images/conflict.webp)

### Use worktrees

A worktree is a second folder for the same repository, with a different branch. With worktrees, you can work on two branches at the same time.

1. Select **Git: New worktree** in the command palette.
2. Type the name of the branch.
3. If it is a new branch, set **Create new branch**.
4. Type a path for the folder.
5. Click **Create**.

The workspace menu at the top left shows all worktrees. Click a worktree to go to it.

outpost does not remove a worktree that has changes.

### Work with more than one repository

If the workspace has more than one repository, the view shows the name of one repository. Click the name to select a different one. outpost finds repositories up to four folders below the workspace.

## 10 Terminals

Use terminals, save commands, run a file, and open the ports of your programs.

A terminal runs on the host. It does not stop when you close the window or when the network stops. When you open the workspace again, you see the same terminal.

### Open a terminal

1. Open the command palette.
2. Select **New terminal**.

If a terminal is open, click **New terminal** (the plus symbol) at the right end of its tabs. You can also press <kbd>Ctrl+Shift+T</kbd> in the terminal.

![The terminal panel with two terminals side by side](https://amirhosseindavoody.github.io/outpost/manual/images/terminal.webp)

To show or hide all terminals, click **Toggle terminal** at the top right of the window.

### Put terminals side by side

1. Click **More** (the three dots) at the right end of the tabs.
2. Select **Split right** or **Split down**.

The panel can show four terminals at the same time.

To put a terminal in the dock beside your files, select **Move to Editor Area** in the same menu. **Move to Panel** moves it back.

### Copy, paste and find

| Task | What to do |
| --- | --- |
| Copy text | Select it with the mouse. outpost copies it immediately. |
| Paste text | Press <kbd>Ctrl+Shift+V</kbd>. |
| Stop a program | Press <kbd>Ctrl+C</kbd>. |
| Open a file that a program shows | Hold <kbd>Ctrl</kbd> and click the path. |
| Find text in the output | Click **More** and select **Find in scrollback**. |
| Hold the text in its position | Click **More** and select **Hold output**. |

### Use the menu of the terminal

![The menu of the terminal panel](https://amirhosseindavoody.github.io/outpost/manual/images/terminal-menu.webp)

| Item | What it does |
| --- | --- |
| **Colors** | Sets light or dark colors for the terminals only |
| **Send selected line** | Sends the selected text to the terminal |
| **Send every key to the shell** | Sends the shortcuts of outpost to the program. Press <kbd>Esc</kbd> to stop. |
| **Select text in full-screen programs** | Lets you select text in a program that uses the mouse |
| **Restart shell** | Starts a new shell in the same tab |

### Run a file

An open Python or shell file has the button **Run this file in a terminal** (▷) above its text. Click it to save the file and run it.

### Save a command

If you use a command frequently, save it as a run configuration.

1. Click **More** in the terminal panel.
2. Point at **Run** and select **New run configuration**.
3. Type a name and the command.
4. If it is necessary, type a folder and environment variables.
5. Click **Save**.

![The form for a run configuration](https://amirhosseindavoody.github.io/outpost/manual/images/run-configuration.webp)

To run the command, point at **Run** in the same menu and select its name. The command palette and the dashboard also show it.

outpost keeps these commands in the file `.outpost/commands.json`. Commit this file to give the commands to all persons on the project.

> [!NOTE]
> **Run** works only in a [trusted](#trust-a-workspace) workspace.

### See which programs wait for you

The bell at the right end of the status bar opens the **Activity** list. It shows your terminals and agent sessions in groups. The items that wait for you are at the top.

![The activity list with a program that waits](https://amirhosseindavoody.github.io/outpost/manual/images/activity.webp)

A program can tell outpost its status. For example, this command shows a question in the list:

```sh
printf '\033]7501;blocked;Approve the migration?\007'
```

The status can be `idle`, `working`, `blocked`, `error` or `done`.

### Open a port

When a program in a terminal uses a port, the number of ports shows in the status bar.

1. Click the number.
2. Click **Open in browser** beside the port.

![The list of ports](https://amirhosseindavoody.github.io/outpost/manual/images/ports.webp)

If the workspace is on a remote host, the button is **Forward and open**. outpost makes an SSH tunnel to the port and then opens it on your computer.

### Start a program again

When the daemon stops, all programs in the terminals stop. When you open the workspace again, each terminal shows its old text and starts a new shell.

A program can tell outpost how to start it again. Then the terminal shows a bar with the command. Click **Resume** to run it.

![The bar that starts a program again](https://amirhosseindavoody.github.io/outpost/manual/images/resume.webp)

## 11 Agents

Give work to a coding agent, give it permission, examine its changes, and copy a session.

An agent is a program that writes code for you. outpost shows the work of the agent in a tab. It does not include an agent. outpost can help you to install an agent and sign in to it.

outpost can use these agents:

| Agent | Command that must be on the host |
| --- | --- |
| Claude Code | `claude` |
| Codex | `codex` |
| Cursor | `agent` or `cursor-agent` |
| Gemini | `gemini` |
| GitHub Copilot | `copilot` |

The agent must be on the host: the computer that has the workspace.

### Prepare an agent

1. Trust the workspace. In a workspace without trust, GitHub Copilot does not start.
2. Click **Agents** in the activity bar.
3. Click **New session** (the plus symbol).
4. Select the agent below the box.
5. If a card shows **Install**, click it. Wait until the installation is complete.
6. If a card shows **Sign in**, click it. Then do the steps that the terminal shows.

![A card that installs GitHub Copilot](https://amirhosseindavoody.github.io/outpost/manual/images/agent-install.webp)

outpost downloads GitHub Copilot into its own folder. Your system does not change. For a different agent, outpost shows the command that installs it and runs the command in a terminal.

outpost does not install an agent before you click **Install**.

### Start a session

1. Click **Agents** in the activity bar.
2. Click **New session** (the plus symbol).
3. Type the task for the agent.
4. Select the agent, the mode and the model below the box.
5. Press Enter or click the arrow.

![The form for a new session](https://amirhosseindavoody.github.io/outpost/manual/images/agent-new.webp)

The session opens as a tab. A workspace can have 8 sessions at the same time.

### Read a session

![A session with the steps and the answer of the agent](https://amirhosseindavoody.github.io/outpost/manual/images/agent-session.webp)

The session shows your messages, the steps of the agent and its answers. One line can contain many steps. Click the line to see the steps. Click a step to see its data.

The column on the right shows more data: the plan, the changed files, the code and links from the answers, and your side questions. To show or hide the column, click the symbol with the two panels at the top of the session.

To find a word in the session, press Ctrl+F. On a Mac, press Command+F.

### Send a message to the agent

Type the message in the box and press Enter.

- To add a file, type `@` and a part of the file name. Then select the file.
- To use a command of the agent, type `/`. Then select the command.
- To add the selected code, the changes in Git or the problems of the file, click the plus symbol.
- To add a picture, copy it and paste it into the box.
- To add a part of an answer, select the text and click the quotation mark.

You can send a message when the agent works. The message waits above the box, and the agent gets it after the current work. To stop the work and send the message immediately, press Ctrl+Enter.

To stop the agent, click the square.

### Give permission to an agent

For some steps, the agent must have your permission. Then the session stops and asks you.

1. Read the step.
2. Click **Allow once** to permit it, or click **Reject**.

![An agent asks for permission to run a command](https://amirhosseindavoody.github.io/outpost/manual/images/agent-permission.webp)

If the session is not open, the question shows in a bar at the top of the window. You can answer it there. The bar also shows questions from other workspaces that are loaded in the window.

![The question in a bar at the top of the window](https://amirhosseindavoody.github.io/outpost/manual/images/agent-permission-bar.webp)

If you work in a different application, the question shows as a notification on your desktop. The notification has the same buttons. When you click a button, outpost gives your answer to the agent and the window comes to the front.

![The question as a notification on the desktop](https://amirhosseindavoody.github.io/outpost/manual/images/agent-notification.webp)

On some Linux desktops, the notification has one more button with the symbol ✓. This button does not permit the step. It opens the session.

If the question is long, the notification has no buttons. Click the notification to read the full question in the session.

To stop these notifications, set **Agent notifications** to off. See [Settings](#change-the-look-of-the-window).

> [!CAUTION]
> Read each step before you permit it. An agent can change files and run commands on the host.

Some agents also ask you questions. Select or type your answer and click **Answer**. To continue without an answer, click **Skip**.

### Examine the changes

1. Click the numbers at the top of the session. They show how many lines the agent added and removed.
2. Read each change.
3. To keep a change, click the ✓ symbol.
4. To remove a change, click the arrow that points to the left. The file then contains the text from before.

![The files that the agent changed](https://amirhosseindavoody.github.io/outpost/manual/images/agent-changes.webp)

The two buttons at the top of the list keep or remove all changes.

To remove all file changes that came after one of your messages, point at the message and click **Undo file changes from here**. outpost shows the names of the files before it changes them.

> [!NOTE]
> This list contains only the changes that the agent made itself. It does not contain files that changed because of a command.

The explorer also shows a mark on each file that an agent read or changed. See [Read the colors and marks](#read-the-colors-and-marks).

### Ask a side question

A side question does not go into the conversation. The agent answers and continues its work at the same time.

1. Click the plus symbol in the message box and select **Side question**.
2. Type the question.
3. Press Enter.

![The answer to a side question in a panel](https://amirhosseindavoody.github.io/outpost/manual/images/agent-side-question.webp)

### Copy a session

A fork is a copy of a session. Use it to try a different solution and keep the first one.

- To copy all of the conversation, click **More** and select **Fork conversation**.
- To copy a part, point at one of your messages and click **Fork from here**.

To give the conversation to a different agent, click **More** and select **Continue with another agent**.

The list shows the forks below their session.

![A session and its fork in the list](https://amirhosseindavoody.github.io/outpost/manual/images/agent-forks.webp)

### Ask about the open file

1. Select some code.
2. Select **Ask agent** in the command palette.
3. Type your question.
4. Click the name of an agent.
5. Click **Insert answer** to put the answer in the file.

### See the sessions of all workspaces

**Agents** shows the sessions of all your workspaces, on all computers that outpost is connected to. The sessions that wait for your answer are at the top, below **Waiting for you**.

![The sessions of two workspaces](https://amirhosseindavoody.github.io/outpost/manual/images/agents-all.webp "Each workspace has its own group.")

If you open a session of a different workspace, the window goes to that workspace.

In the list of workspaces, a dot shows that an agent works or waits for you in that workspace.

To see only the sessions of the open workspace:

1. Click **More** (the three dots) at the top of **Agents**.
2. Select **This workspace**.

### End a session

Point at the session in the list and click **End agent session**.

If you close only the tab, the session continues.

### Let an agent control outpost

An agent can open terminals and files in outpost and read their text. To teach it how to do this:

1. Open **Settings**.
2. Click **Daemon** and then **Coding Agents**.
3. Set **Teach agents to use outpost** to on.

The [guide for agents](https://github.com/amirhosseindavoody/outpost/blob/main/docs/agents/SKILL.md) shows the commands.

### Add an agent

You can add other agents that use the Agent Client Protocol (ACP). See [Daemon settings](#daemon-settings).

## 12 Remote hosts

Work on a different computer with SSH, in WSL or in a dev container.

outpost can work on a folder that is on a different computer. The files, the terminals and the language servers stay on that computer. The window is on your computer.

If the network stops, your programs continue. outpost connects again automatically.

### Open a folder on a remote host

outpost uses the `ssh` program of your computer, with your SSH keys and your SSH configuration.

From a terminal:

```sh
outpost ssh ada@pier
```

This opens your home folder on the host. To open a different folder, add it: `outpost ssh ada@pier:/home/ada/harbour`.

From the window:

1. In the list of workspaces, click **Add workspace** (the plus symbol).
2. Type the name of the host, such as `ada@pier`, or click a host in the list. The list shows the hosts of your SSH configuration.
3. Press <kbd>Enter</kbd>. outpost connects to the host and shows its folders.
4. Find the folder and open it. See [Open a folder from the window](#open-a-folder-from-the-window).

![The list of computers](https://amirhosseindavoody.github.io/outpost/manual/images/machine-picker.webp)

![The window with a workspace on a remote host](https://amirhosseindavoody.github.io/outpost/manual/images/remote.webp "The status bar shows the name of the host.")

The first time, outpost installs its daemon on the host. No other steps are necessary.

#### Open more folders on the same host

The host stays in the list of workspaces. To open one more folder on it, point at the name of the host and click its plus symbol.

All folders of a host use the same connection. Thus a new folder opens quickly, and you go from one folder to a different one immediately. A green dot shows that outpost is connected to the host.

To remove a host from the list, point at its name and click the **×**. Its workspaces go from the list also. The files on the host do not change. You cannot remove the host of the workspace that the window shows.

#### The questions of SSH

| What SSH wants | What to do |
| --- | --- |
| Is the key of this new host correct? | Compare the fingerprint with the fingerprint of the host. If they are the same, click **Connect**. outpost asks this one time for each host. |
| Your password | Type your password for the host. |
| The passphrase of your SSH key | Type the passphrase of the key file. |
| A one-time code, or something else | Type what the host wants. |

outpost keeps a password or a passphrase until the window closes. It does not write them to the disk. A window uses one connection for each host, for all the folders on it. Thus outpost asks for a one-time code one time, and again after the connection stops.

If the key of a host changes, outpost does not connect. It shows which line of your `known_hosts` file has the old key.

| Host | What is necessary |
| --- | --- |
| Linux | x86-64 or ARM64 |
| macOS | **Remote Login** must be on in the system settings |
| Windows | The OpenSSH server must be on in the system settings |

> [!CAUTION]
> The daemon on the host must have the same version as the window. If an old daemon runs, outpost asks before it replaces it. The replacement stops all programs in the terminals of that host.

### Give a short name to a host

Write the names in the file `remotes.json` in your settings folder:

```json
{
  "pier": "ada@pier:/home/ada/harbour"
}
```

Then open the folder with `outpost ssh pier`. The command `outpost remotes` shows all names.

### Open a folder in WSL

You can open a folder of a Linux distribution on Windows. An SSH server is not necessary.

1. In the list of workspaces, click **Add workspace**.
2. Click the name of the distribution.
3. Find the folder and open it.

From PowerShell, use `outpost.exe wsl:Ubuntu:/home/ada/harbour`.

### Use a dev container

If the project has a file `.devcontainer/devcontainer.json`, outpost can open it in its container. Docker must be on your computer.

| Command in the palette | What it does |
| --- | --- |
| **Dev Container: Reopen in Container** | Builds the container and opens the project in it |
| **Dev Container: Rebuild** | Builds the container again |
| **Dev Container: Reopen Locally** | Goes back to the folder on your computer |
| **Dev Container: Stop** | Stops the container |
| **Dev Container: Show Log** | Shows the steps of the build |

> [!NOTE]
> This function works only for a workspace on your computer. It does not use Docker Compose.

### Copy files between hosts

1. Add the two workspaces to the workspace menu.
2. Select **Open another workspace beside this one** in the command palette.
3. Select the workspace. Its explorer opens in the dock.
4. Right-click a file and select **Copy to**.

![The explorers of two hosts](https://amirhosseindavoody.github.io/outpost/manual/images/two-hosts.webp)

You can also drag a file from one explorer to the other. outpost does not replace a file that is already there. The maximum for one copy is 2000 files or 1 GiB.

### Open a link from a remote program

A program on the host cannot open a browser on your computer. When it tries, outpost shows the link in a bar.

![The bar with a link from a terminal](https://amirhosseindavoody.github.io/outpost/manual/images/link.webp)

Click **Open in browser** or **Copy link**.

### When the connection stops

The host in the status bar shows **Reconnecting**. outpost tries again automatically. To try immediately, click **Reconnect now**.

You can continue to edit the open files. outpost sends your changes when the connection is back.

See also [Open a port](#open-a-port).

## 13 Workspaces and trust

Go from one workspace to a different one, and control what a project can run.

A window shows one workspace at a time. Each workspace has its own tabs, terminals, agent sessions and trust.

### Go to a different workspace

1. Click the name of the folder at the top left of the window.
2. Click a workspace.

![The workspace menu](https://amirhosseindavoody.github.io/outpost/manual/images/workspace-menu.webp "The menu shows your workspaces and the Git worktrees.")

outpost keeps the first workspace loaded. When you go back to it, it shows immediately. Its tabs, its text and its terminals are as you left them. Its programs and agents continue to run.

One window keeps 8 workspaces loaded. If you open more, outpost closes the workspace that you did not use for the longest time. Its terminals and agents continue to run, and its tabs open again when you go back to it.

You can also press <kbd>Ctrl+Alt+Page Down</kbd> and <kbd>Ctrl+Alt+Page Up</kbd> to go through the list.

### Open a folder from the window

1. Press <kbd>Ctrl+O</kbd>. In a terminal, use **Open a file or folder** in the command palette.
2. Find the folder. The folders that you opened before are at the top of the list.
3. Press <kbd>Enter</kbd> on **Open**.

![The dialog with the folders of a computer](https://amirhosseindavoody.github.io/outpost/manual/images/folder-picker.webp "A branch symbol shows a folder that has a Git repository.")

| To do this | Do this |
| --- | --- |
| Find a folder by its name | Type a part of the name. |
| Go into a folder | Click it, or select it and press <kbd>Enter</kbd>. |
| Open a folder and do not go into it | Select it and press <kbd>Ctrl+Enter</kbd>. |
| Go to the folder above | Click the line with the two dots. |
| Go to a different place | Type the full path, such as `/srv` or `~/projects`. |
| See hidden folders | Type a dot. |
| Use a different computer | Click the name of the computer at the left of the path. See [Remote hosts](#12-remote-hosts). |

The folder becomes a workspace, and its name goes into the list.

You can also open a folder from a terminal in outpost:

```sh
outpost open ~/projects/boats
```

### Change or remove a workspace

Point at the workspace in the list. Then click the pencil or the **×**.

When you remove a workspace from the list, its folder stays on the disk.

### Trust a workspace

A project can contain settings that start programs. Thus outpost does not start them until you trust the workspace.

| Choice | What outpost can do |
| --- | --- |
| **Restricted** | You can read and edit files, use Git, search and use terminals. The tools of the project do not start. This is the choice for each new workspace. |
| Trusted | All functions work. New terminals use the environment of the project. |
| **Blocked** | The same as **Restricted**, but terminals do not start. |

To change the trust:

1. Click **Restricted** or **Blocked** in the status bar.
2. Select **Trust workspace**, **Restrict workspace** or **Block workspace**.

These functions work only in a trusted workspace:

- Language servers and formatters
- Packages
- Run configurations and the button to run a file
- LaTeX pages
- Some agents, such as GitHub Copilot

### The environment of the project

In a trusted workspace, a new terminal uses the tools of the project automatically. outpost knows these tools:

| Tool | What it looks for |
| --- | --- |
| Python virtual environment | `.venv` |
| mise | `mise.toml` or `.mise.toml` |
| direnv | `.envrc` |
| pipenv | `Pipfile` |
| Poetry | `poetry.lock` or `pyproject.toml` |

The status bar shows the environment that outpost found.

### Work with two windows

You can open the same workspace in two windows. The two windows show the same files, terminals and agent sessions. If you type in one window, the text changes in the other window also.

## 14 Code help

Errors, completions, definitions, new names and formatters, with the help of language servers.

A language server is a program that reads your code. It finds errors, completes names and finds definitions. outpost starts the servers on the host.

> [!NOTE]
> Language servers start only in a [trusted](#trust-a-workspace) workspace.

### Which languages have a server

outpost downloads and starts these servers automatically when you open a file:

| Language | Server |
| --- | --- |
| Python | Ruff and ty |
| Rust | rust-analyzer |
| C and C++ | clangd |
| TOML | Tombi |
| JSON | light-json-lsp |

For other languages, install a server on the host. Then select it in the [settings of the workspace](#workspace-settings). outpost knows 19 other servers by name, such as `gopls`, `pyright` and `typescript-language-server`.

Without a server, outpost still shows colors. It also finds definitions and references by name.

### See errors

An error has a line below the text. Point at the text to read the message.

The status bar shows the number of errors and warnings. Click it to open the **Problems** list. Click an item to go to its line.

![A Python file with errors and the problems list](https://amirhosseindavoody.github.io/outpost/manual/images/problems.webp)

### Correct an error

1. Put the cursor on the error.
2. Press <kbd>Ctrl+.</kbd>.
3. Select a correction.

### Use completions

outpost shows a list of names as you type.

- Press <kbd>↓</kbd> or <kbd>↑</kbd> to select a name.
- Press <kbd>Enter</kbd> to use it.
- Press <kbd>Esc</kbd> to close the list.

![The list of completions in a Python file](https://amirhosseindavoody.github.io/outpost/manual/images/completion.webp)

To see the parameters of a function, press <kbd>Ctrl+Shift+Space</kbd>.

### Learn about a name

Point at a name to see its type and its description.

![The description of a Python function](https://amirhosseindavoody.github.io/outpost/manual/images/hover.webp)

| Task | Shortcut |
| --- | --- |
| Go to the definition | <kbd>F12</kbd>, or <kbd>Ctrl</kbd> and click |
| Find all references | <kbd>Shift+F12</kbd> |
| Go to the implementation | <kbd>Ctrl+F12</kbd> |

![The list of references to a function](https://amirhosseindavoody.github.io/outpost/manual/images/references.webp)

### Rename a symbol

1. Put the cursor on the name.
2. Press <kbd>F2</kbd>.
3. Type the new name and press <kbd>Enter</kbd>.
4. If the name is in more than one file, read the preview.
5. Click **Apply**.

### Format a file

Press <kbd>Alt+Shift+F</kbd> to format the file.

outpost uses the formatter that the project has a configuration for, such as Prettier, Black or rustfmt. If there is none, it uses the language server.

To format each time you save, set **Format on save** to on in the settings. To select a formatter for a type of file, see [Settings files](#formatters).

> [!NOTE]
> outpost does not install formatters. The program must be on the host.

### Show or hide type hints

Some servers show types and parameter names beside the code. To show or hide them, select **LSP: Show or hide type and parameter hints** in the command palette.

### Control a language server

1. Click the braces symbol at the right end of the status bar.
2. Click a button to start, stop or restart a server, or to see its log.

![The list of language servers](https://amirhosseindavoody.github.io/outpost/manual/images/language-servers.webp)

If a server stops with an error, outpost starts it again automatically. It tries this three times in one minute.

## 15 Settings

Change settings, shortcuts, themes and the language of the window.

Press <kbd>Ctrl+,</kbd> to open **Settings**. The settings open as a tab, so you can put them beside a file.

![The settings for the editor](https://amirhosseindavoody.github.io/outpost/manual/images/settings.webp)

### Know the three groups

The tabs at the top select where outpost keeps a setting:

| Group | What it controls | Where it is |
| --- | --- | --- |
| **Local** | Your editor, shortcuts, theme and language | Your computer |
| **Daemon** | The shell, the agents and the language servers | The host |
| **Workspace** | Changes for this workspace only | The file `.outpost/settings.json` |

If a setting is in **Local** and in **Workspace**, outpost uses the value in **Workspace**.

### Change a setting

1. Open **Settings**.
2. Select a group at the top.
3. Select a category on the left side.
4. Change the setting.
5. Click **Save**.

To edit the file as text, click **Edit JSON** (the braces). The list [Settings files](#c-settings-files) shows all settings.

### Change a shortcut

1. Open **Settings**.
2. Click **Local** and then **Keybindings**.
3. Click the box **Keystroke**.
4. Press the new keys.
5. Select the action.
6. Select where the shortcut works: in all parts, in the editor or in the terminal.
7. Click **Add rule**.
8. Click **Save**.

![A new shortcut in the settings](https://amirhosseindavoody.github.io/outpost/manual/images/keybindings.webp)

To remove the function of a shortcut, record the keys and click **Unbind**.

### Change the theme

1. Open the command palette.
2. Select **Select Theme**.
3. Select a theme.
4. Close outpost and start it again.

![The outpost window with the dark theme](https://amirhosseindavoody.github.io/outpost/manual/images/dark.webp "The dark theme.")

The package **Four themes** adds more themes. See [Install a package](#install-a-package).

#### Make your own theme

1. Make the folder `themes` in your settings folder.
2. Make a file in it, such as `ocean.json`.
3. Write the colors that you want to change:

```json
{
  "outpost": 1,
  "name": "Ocean",
  "extends": "dark",
  "colors": {
    "background": "#102030",
    "foreground": "#d6e8f5"
  }
}
```

The theme uses the colors of `dark` or `light` for all colors that you do not write.

### Change the language of the window

1. Open the command palette.
2. Select **Select Display Language**.
3. Select English, German, Persian, Simplified Chinese or Traditional Chinese.
4. Close outpost and start it again.

### Change the look of the window

**Settings**, **Local**, **Interface** has these settings:

- **Animation** sets how menus and controls move. The values are **Snappy**, **Natural** and **Off**.
- **Smooth scrolling** sets how the content moves when you turn the mouse wheel. When it is on, the content moves smoothly and does not jump. On Linux, the content moves smoothly without it.
- **Panes** sets the space around the groups in the dock. **Comfortable** shows a gap. **Compact** shows no gap.
- **Agent notifications** sets if outpost asks on your desktop when an agent asks for permission.
- **Look for updates** sets if outpost looks for a new version each day.

![The settings for the look of the window](https://amirhosseindavoody.github.io/outpost/manual/images/settings-interface.webp)

### Set parts to off

If you do not use a part of outpost, set it to off. Its buttons, commands and shortcuts go away, and it does no work.

1. Open **Settings**.
2. Click **Local** and then **Parts**.
3. Set the switch of the part to off.

![The switches for the parts of outpost](https://amirhosseindavoody.github.io/outpost/manual/images/settings-parts.webp)

| Part | What stops |
| --- | --- |
| **Git** | Source control and the names of authors |
| **Terminal** | Terminals and saved commands |
| **Agents** | Agent sessions |
| **SSH** | Folders on other computers |
| **Language servers** | Errors, completions and definitions |
| **Packages** | All packages |

## 16 Packages

Add themes, languages, views and tools to outpost.

A package adds functions to outpost. For example, a package can add a theme, colors for a language, a view for a type of file, or a command.

> [!CAUTION]
> A package can run programs on the host. Install only packages that you trust.

### Install a package

1. Open **Settings**.
2. Click **Local** and then **Packages**.
3. Click **Browse**.
4. Click **Install** beside a package.
5. Read the question and click **Install**.

![The list of official packages](https://amirhosseindavoody.github.io/outpost/manual/images/packages-browse.webp)

The list has these official packages:

| Package | What it adds |
| --- | --- |
| **More languages** | Colors for Verilog-A, Verilog, VHDL, SPICE, Lua, R, Julia, MATLAB, Nix, Dockerfiles and Makefiles |
| **Marks for notes to self** | Colors for `TODO`, `FIXME`, `HACK` and `XXX` |
| **Four themes** | Harbor, Ember, Linen and High contrast |

### Install a package from a different source

1. Click **Add from a Git URL, a folder or a ZIP** (the plus symbol).
2. Type the address of a Git repository, or the path of a folder or a ZIP file on the host.
3. If it is necessary, type a branch or a tag.
4. Click **Install**.
5. Read the question and click **Install** again.

### Set a package to on or off

![The packages of a workspace, each with a switch](https://amirhosseindavoody.github.io/outpost/manual/images/packages.webp)

Use the switch beside a package to set it to on or off for this workspace.

A package runs only in a [trusted](#trust-a-workspace) workspace. If a package cannot run on the host, the list tells you what is missing.

### Update or remove a package

- When there is a new version, an arrow shows beside the package. Click it to update the package.
- To remove a package, click **Remove**. This also removes its settings.

### Use a package

A package can show in these places:

- As a tab in the dock. Use the command **Open** and the name in the palette.
- As a section below the explorer.
- As the view for a type of file.
- As a command in the palette, with or without a shortcut.

![A notes board from a package, in the dock and in the sidebar](https://amirhosseindavoody.github.io/outpost/manual/images/package-view.webp "The example package Demo Notes shows .note files as a board.")

### Make a package

A package is a folder with a file `outpost.json`. The page [Packages](https://github.com/amirhosseindavoody/outpost/blob/main/docs/concepts/packages.md) tells you how to write one. The folder [docs/examples/packages](https://github.com/amirhosseindavoody/outpost/tree/main/docs/examples/packages) has examples that you can copy.

## 17 Command line

Open files and folders, control the window from a script, and control the daemon.

Each terminal in outpost has the command `outpost`. To use it in other terminals, see [Install the terminal command](#install-the-terminal-command).

> [!NOTE]
> On Windows, `outpost.exe` only opens a folder. The other commands work in the terminals of a Linux or macOS host.

### Open a folder

| Command | What it does |
| --- | --- |
| `outpost` | Opens the folder of the terminal |
| `outpost ~/projects/harbour` | Opens a folder |
| `outpost ssh ada@pier` | Opens your home folder on a remote host |
| `outpost ssh ada@pier:/home/ada/harbour` | Opens a folder on a remote host |
| `outpost ssh pier` | Opens a host with a [short name](#give-a-short-name-to-a-host) |
| `outpost --restore` | Opens the last folder again |
| `outpost open <folder>` | Adds a folder to the open window and shows it |

### Open a file in the window

```sh
outpost open report.py
outpost open report.py:12
outpost open report.py:12:5
```

The file can also be [outside the workspace](#open-a-file-outside-the-workspace).

The numbers are the line and the column. You can also write them as separate words: `outpost open report.py 12 5`.

With `--wait`, the command stops until you close the tab. Thus you can use outpost as the editor of Git:

```sh
git config --global core.editor "outpost open --wait"
```

### Show text in the window

`outpost show` reads text from a pipe and shows it in a tab:

```sh
git log --oneline | outpost show --title "Last commits"
```

### Run a command of the palette

`outpost run` runs a command in the window. Use the ID from the list of [commands](#b-commands):

```sh
outpost run git-changes
```

To run a saved command, write `run:` and its ID:

```sh
outpost run run:report
```

### Control the daemon

| Command | What it does |
| --- | --- |
| `outpost status` | Shows the version, the time and the sessions of the daemon |
| `outpost reload` | Reads the daemon settings again |
| `outpost restart` | Stops the daemon and starts it again |
| `outpost stop` | Stops the daemon |
| `outpost update` | Downloads the latest version |
| `outpost remotes` | Shows the short names of your hosts |

For a remote host, add `ssh` and the name of the host: `outpost status ssh pier`.

> [!CAUTION]
> `outpost restart` and `outpost stop` stop all programs in your terminals.

### Control a dev container

```sh
outpost devcontainer up
outpost devcontainer open
outpost devcontainer rebuild
outpost devcontainer status
outpost devcontainer down
```

Each command uses the folder of the terminal. You can also write a path at the end.

### Control blocks from a script

Each view in outpost is a block with a name, such as `terminal:3` or `editor:report.py`. A script or an agent can control it.

| Command | What it does |
| --- | --- |
| `outpost block list` | Shows the open blocks |
| `outpost api list` | Shows all types of blocks and their methods |
| `outpost block new terminal --beside` | Opens a new terminal beside this one |
| `outpost block send <id> 'make' --submit` | Types text in a terminal and presses Enter |
| `outpost block wait <id>` | Waits until the block completes its work |
| `outpost block call <id> snapshot --raw` | Prints the text that a terminal shows |
| `outpost events` | Prints each event of the workspace as JSON |

This script runs the tests in a new terminal and prints the result:

```sh
id=$(outpost block new terminal --beside)
outpost block send "$id" 'python3 -m unittest' --submit
outpost block wait "$id"
outpost block call "$id" snapshot '{"lines":40}' --raw
```

The [guide for agents](https://github.com/amirhosseindavoody/outpost/blob/main/docs/agents/SKILL.md) has more examples.

## 18 Problems and answers

What to do when a function does not work, and how to get help.

### A function is missing

| What you see | What to do |
| --- | --- |
| A button, a view or a command is missing | Its part is off. See [Set parts to off](#set-parts-to-off). |
| Language servers or packages do not start | The workspace is restricted. See [Trust a workspace](#trust-a-workspace). |
| The terminal does not start | The workspace is blocked. Click **Blocked** in the status bar and change the trust. |
| A file does not show in the explorer or in the search | Git excludes the file, or it is hidden. See [Change what the explorer shows](#change-what-the-explorer-shows). |
| The explorer shows old files | Click **More** at the top of the explorer and select **Refresh**. |

### The code has no errors or completions

1. Look at the status bar. If it shows **Restricted**, trust the workspace.
2. Click the braces symbol in the status bar.
3. Look at the status of the server.
4. If the server has an error, open its log.
5. Correct the problem that the log shows.
6. Start the server again.

If the list has no server for your language, see [Which languages have a server](#which-languages-have-a-server).

### The formatter does not work

- Make sure that the workspace is trusted.
- Make sure that the program of the formatter is on the host.
- Make sure that the code has no syntax errors.

### A terminal program does not get my shortcut

outpost uses the shortcut before the program. Click **More** in the terminal panel and select **Send every key to the shell**. Press <kbd>Esc</kbd> to stop this.

### outpost cannot connect to a remote host

1. Open a terminal on your computer.
2. Connect with `ssh` to the same host.
3. If `ssh` shows an error, correct it first.
4. In outpost, click **Retry**.

If the message says that the SSH key of the host is not the same as before, ask the person who controls the host. If the new key is correct, remove the old line from your `known_hosts` file. The message shows where the line is.

To let outpost ask for a password, OpenSSH 8.4 or later is necessary on your computer. On Windows, 8.1 is sufficient. The command `ssh -V` shows the version. With an older version, use an SSH key.

### outpost asks to replace the daemon

The daemon on the host has a different version. Click **Replace and connect** to install the correct version. This stops the programs in the terminals of that host. Click **Cancel** to keep them.

### My shortcut does not work

- Make sure that the shortcut is for the correct part. A shortcut for the editor does not work in the terminal.
- Your system or your window manager can use the same keys. Then outpost does not get them.

### The PDF or LaTeX view shows an error

These views use programs on the host. See [Read a PDF](#read-a-pdf) and [Read LaTeX as pages](#read-latex-as-pages).

### My changes are not in the file

outpost keeps changes that you did not save. Open the file to see them. If you cannot find the file, click **More** above the text and select **Recovered drafts**.

### Get help

If you find an error in outpost, tell us on [GitHub](https://github.com/amirhosseindavoody/outpost/issues). Give this data:

- The version of outpost. The command `outpost --version` shows it.
- Your system, and the system of the host.
- The steps that cause the error.
- The text of the error message.

> [!CAUTION]
> The issues on GitHub are public. Do not write passwords or private code in them.

## A Shortcuts

All shortcuts that outpost has at the start.

You can change each shortcut. See [Change a shortcut](#change-a-shortcut).


### Files and tabs

| Action | Linux and Windows | macOS | Where | Name in settings |
| --- | --- | --- | --- | --- |
| New untitled file | <kbd>Ctrl+N</kbd> | <kbd>Cmd+N</kbd> | All parts | `newUntitled` |
| Save file | <kbd>Ctrl+S</kbd> | <kbd>Cmd+S</kbd> | All parts | `save` |
| Save all files | <kbd>Ctrl+Shift+S</kbd> | <kbd>Cmd+Shift+S</kbd> | All parts | `saveAll` |

### Find and go to

| Action | Linux and Windows | macOS | Where | Name in settings |
| --- | --- | --- | --- | --- |
| Quick open | <kbd>Ctrl+P</kbd> | <kbd>Cmd+P</kbd> | All parts | `quickOpen` |
| Command palette | <kbd>Ctrl+Shift+P</kbd> | <kbd>Cmd+Shift+P</kbd> | All parts | `commands` |
| Search in files | <kbd>Ctrl+Shift+F</kbd> | <kbd>Cmd+Shift+F</kbd> | All parts | `search` |
| Replace in files | <kbd>Ctrl+Shift+R</kbd> | <kbd>Cmd+Shift+R</kbd> | All parts | `replaceInFiles` |
| Find in file | <kbd>Ctrl+F</kbd> | <kbd>Cmd+F</kbd> | Editor | `find` |
| Find next match | <kbd>F3</kbd> | <kbd>F3</kbd> | Editor | `findNext` |
| Find previous match | <kbd>Shift+F3</kbd> | <kbd>Shift+F3</kbd> | Editor | `findPrevious` |
| Replace in file | <kbd>Ctrl+Alt+F</kbd> | <kbd>Cmd+Option+F</kbd> | Editor | `replace` |
| Query replace in file | <kbd>Ctrl+Shift+H</kbd> | <kbd>Cmd+Shift+H</kbd> | Editor | `queryReplace` |
| Go to symbol in editor | <kbd>Ctrl+Shift+O</kbd> | <kbd>Cmd+Shift+O</kbd> | Editor | `documentSymbols` |
| Go to symbol in workspace | <kbd>Ctrl+T</kbd> | <kbd>Cmd+T</kbd> | All parts | `workspaceSymbols` |
| Find references | <kbd>Shift+F12</kbd> | <kbd>Shift+F12</kbd> | Editor | `references` |
| Go to implementation | <kbd>Ctrl+F12</kbd> | <kbd>Cmd+F12</kbd> | Editor | `implementation` |
| Navigate back | <kbd>Alt+[</kbd> | <kbd>Option+[</kbd> | All parts | `navigateBack` |
| Navigate forward | <kbd>Alt+]</kbd> | <kbd>Option+]</kbd> | All parts | `navigateForward` |

### Editor

| Action | Linux and Windows | macOS | Where | Name in settings |
| --- | --- | --- | --- | --- |
| Format document | <kbd>Alt+Shift+F</kbd> | <kbd>Option+Shift+F</kbd> | Editor | `format` |
| Rename symbol | <kbd>F2</kbd> | <kbd>F2</kbd> | Editor | `rename` |
| Show signature help | <kbd>Ctrl+Shift+Space</kbd> | <kbd>Cmd+Shift+Space</kbd> | Editor | `signatureHelp` |
| Toggle word wrap | <kbd>Alt+Z</kbd> | <kbd>Option+Z</kbd> | Editor | `toggleWrap` |
| Toggle Markdown preview | <kbd>Ctrl+Shift+M</kbd> | <kbd>Cmd+Shift+M</kbd> | All parts | `toggleMarkdownPreview` |

### Window

| Action | Linux and Windows | macOS | Where | Name in settings |
| --- | --- | --- | --- | --- |
| Open settings | <kbd>Ctrl+,</kbd> | <kbd>Cmd+,</kbd> | All parts | `settings` |
| Show Explorer | <kbd>Ctrl+B</kbd> | <kbd>Cmd+B</kbd> | All parts | `explorer` |
| Show Source Control | <kbd>Ctrl+Shift+G</kbd> | <kbd>Cmd+Shift+G</kbd> | All parts | `sourceControl` |
| Toggle second sidebar | <kbd>Ctrl+Alt+B</kbd> | <kbd>Cmd+Option+B</kbd> | All parts | `toggleSecondSidebar` |
| Open a file or folder | <kbd>Ctrl+O</kbd> | <kbd>Cmd+O</kbd> | All parts | `openFolder` |
| Workspace: Next | <kbd>Ctrl+Alt+Page Down</kbd> | <kbd>Ctrl+Option+Page Down</kbd> | All parts | `workspaceNext` |
| Workspace: Previous | <kbd>Ctrl+Alt+Page Up</kbd> | <kbd>Ctrl+Option+Page Up</kbd> | All parts | `workspacePrevious` |
| Zoom in: editor and preview | <kbd>Ctrl+=</kbd> | <kbd>Cmd+=</kbd> | All parts | `zoomIn` |
| Zoom out: editor and preview | <kbd>Ctrl+-</kbd> | <kbd>Cmd+-</kbd> | All parts | `zoomOut` |
| Zoom in: whole window | <kbd>Ctrl+Shift+=</kbd> | <kbd>Cmd+Shift+=</kbd> | All parts | `zoomWindowIn` |
| Zoom out: whole window | <kbd>Ctrl+Shift+-</kbd> | <kbd>Cmd+Shift+-</kbd> | All parts | `zoomWindowOut` |
| Reset zoom | <kbd>Ctrl+0</kbd> | <kbd>Cmd+0</kbd> | All parts | `zoomReset` |

### Terminal

| Action | Linux and Windows | macOS | Where | Name in settings |
| --- | --- | --- | --- | --- |
| New terminal | <kbd>Ctrl+Shift+T</kbd> | <kbd>Ctrl+Shift+T</kbd> | Terminal | `newTerminal` |


### Actions without a shortcut

You can add a shortcut for these actions in the settings:


| Action | Name in settings |
| --- | --- |
| Pin or unpin tab | `pinTab` |
| Split editor right | `splitEditorRight` |
| Split editor down | `splitEditorDown` |
| Close other tabs | `closeOtherTabs` |
| Close tabs to the right | `closeTabsToRight` |
| Close saved tabs | `closeSavedTabs` |
| Close all tabs | `closeAllTabs` |
| Split terminal right | `splitTerminal` |
| Split terminal down | `splitTerminalDown` |
| Refresh explorer | `refreshExplorer` |
| Refresh Source Control | `gitRefresh` |


### In the terminal

| Action | Linux and Windows | macOS |
| --- | --- | --- |
| Copy | Select the text | Select the text |
| Paste | <kbd>Ctrl+Shift+V</kbd>, and also <kbd>Ctrl+V</kbd> on Windows | <kbd>Ctrl+Shift+V</kbd> |
| Stop a program | <kbd>Ctrl+C</kbd> | <kbd>Ctrl+C</kbd> |
| Open a path | <kbd>Ctrl</kbd> and click | <kbd>Ctrl</kbd> and click |

## B Commands

All commands in the palette, with their shortcuts and their IDs for scripts.

Press <kbd>Ctrl+Shift+P</kbd> to open the command palette. Type a part of the name to find a command.

The ID is for scripts. The command `outpost run <id>` runs the command in the window. See [Command line](#run-a-command-of-the-palette).

The palette also shows your [saved commands](#save-a-command), the commands of [packages](#16-packages) and the commands for a [dev container](#use-a-dev-container).


### Agents

| Command | Shortcut | ID |
| --- | --- | --- |
| Ask agent | | `ask-agent` |
| Insert answer | | `insert-answer` |

### Appearance

| Command | Shortcut | ID |
| --- | --- | --- |
| Increase content zoom | <kbd>Ctrl+=</kbd> | `zoom-content-in` |
| Decrease content zoom | <kbd>Ctrl+-</kbd> | `zoom-content-out` |
| Increase UI zoom | <kbd>Ctrl+Shift+=</kbd> | `zoom-ui-in` |
| Decrease UI zoom | <kbd>Ctrl+Shift+-</kbd> | `zoom-ui-out` |
| Reset zoom | <kbd>Ctrl+0</kbd> | `zoom-reset` |
| Select Theme | | `select-theme` |
| Select Display Language | | `select-display-language` |

### Daemon

| Command | Shortcut | ID |
| --- | --- | --- |
| Server status | | `server-status` |
| Stop server | | `server-stop` |
| Restart server | | `server-restart` |
| Reload daemon config | | `daemon-reload` |

### Diagnostics

| Command | Shortcut | ID |
| --- | --- | --- |
| Toggle Problems | | `problems` |

### Editor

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

### Encoding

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

### Explorer

| Command | Shortcut | ID |
| --- | --- | --- |
| Refresh explorer | | `refresh` |
| Cut explorer selection | | `explorer-cut` |
| Paste explorer cut | | `explorer-paste` |
| Open a new explorer | | `new-explorer` |
| Open another workspace beside this one | | `open-host` |
| Reveal active file | | `reveal-active-file` |
| Filter explorer | | `filter-explorer` |

### File

| Command | Shortcut | ID |
| --- | --- | --- |
| Save file | <kbd>Ctrl+S</kbd> | `save` |
| Save all files | <kbd>Ctrl+Shift+S</kbd> | `save-all` |
| New untitled file | <kbd>Ctrl+N</kbd> | `new-untitled` |

### Git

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

### LSP

| Command | Shortcut | ID |
| --- | --- | --- |
| Language servers | | `lsp-servers` |
| Restart language server | | `lsp-restart` |
| LSP: Show or hide type and parameter hints | | `toggle-inlay-hints` |

### Markdown

| Command | Shortcut | ID |
| --- | --- | --- |
| Toggle Markdown preview | <kbd>Ctrl+Shift+M</kbd> | `markdown-preview` |
| Open Markdown preview to the side | | `markdown-split` |
| Toggle Markdown contents | | `markdown-contents` |

### Navigation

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

### Packages

| Command | Shortcut | ID |
| --- | --- | --- |
| Show Packages | | `packages` |

### Preferences

| Command | Shortcut | ID |
| --- | --- | --- |
| Open Settings | <kbd>Ctrl+,</kbd> | `settings` |
| Updates: Look for a new version | | `check-updates` |
| Terminal command: Install outpost | | `install-command` |
| Updates: Show what's new in this version | | `whats-new` |
| Preferences: Set up theme, language and parts | | `welcome` |

### Run

| Command | Shortcut | ID |
| --- | --- | --- |
| Run: Current file | | `run-current-file` |
| Run: New configuration | | `new-run-configuration` |
| Run: Open the configurations file | | `open-run-configurations` |

### Search

| Command | Shortcut | ID |
| --- | --- | --- |
| Search in files | | `search` |
| Search in workspace | <kbd>Ctrl+Shift+F</kbd> | `workspace-search` |
| Replace in files | <kbd>Ctrl+Shift+R</kbd> | `workspace-replace` |
| Search: Move between the sidebar and a dialog | | `search-place` |
| Find in file | <kbd>Ctrl+F</kbd> | `editor-find` |
| Replace in file | <kbd>Ctrl+Alt+F</kbd> | `editor-replace` |
| Query replace in file | <kbd>Ctrl+Shift+H</kbd> | `editor-query-replace` |

### Tabs

| Command | Shortcut | ID |
| --- | --- | --- |
| Pin or unpin tab | | `pin-tab` |
| Split editor right | | `editor-split-right` |
| Split editor down | | `editor-split-down` |
| Close other tabs | | `close-other-tabs` |
| Close tabs to the right | | `close-tabs-right` |
| Close saved tabs | | `close-saved-tabs` |
| Close all tabs | | `close-all-tabs` |

### Terminal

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

### Tours

| Command | Shortcut | ID |
| --- | --- | --- |
| Tours: Open | | `tours-open` |

### View

| Command | Shortcut | ID |
| --- | --- | --- |
| Show Explorer | <kbd>Ctrl+B</kbd> | `explorer` |
| Show Source Control | <kbd>Ctrl+Shift+G</kbd> | `source-control` |
| Show Agents | | `agents` |
| Show Workspaces | | `workspaces` |
| Toggle second sidebar | <kbd>Ctrl+Alt+B</kbd> | `toggle-second-sidebar` |
| Reset the places of the views | | `reset-views` |
| Dashboard: Open | | `dashboard-open` |

### Workspaces

| Command | Shortcut | ID |
| --- | --- | --- |
| Open a file or folder | <kbd>Ctrl+O</kbd> | `open-folder` |
| Workspace: Add a machine | | `add-machine` |
| Workspace: Next | <kbd>Ctrl+Alt+Page Down</kbd> | `workspace-next` |
| Workspace: Previous | <kbd>Ctrl+Alt+Page Up</kbd> | `workspace-previous` |

## C Settings files

All settings that you can write in the three settings files.

The [settings](#15-settings) write to three files. You can also edit the files. They use the JSON format.

| Group | File |
| --- | --- |
| Local | `client.json` in your [settings folder](#files-on-your-computer) |
| Daemon | `config.json` in the [settings folder of the host](#files-on-the-host) |
| Workspace | `.outpost/settings.json` in the workspace |

This is an example of `client.json`:

```json
{
  "editor": { "fontSize": 14, "formatOnSave": true, "rulers": [80, 100] },
  "explorer": { "hiddenPatterns": [".git", "*.pyc"] },
  "keybindings": [
    { "key": "mod+k", "action": "commands", "context": "global" }
  ]
}
```

### Local settings

The column **Workspace** tells you if you can also use the setting in `.outpost/settings.json`.

#### Editor

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `editor.fontSize` | `13` | Size of the text, from 8 to 72 | Yes |
| `editor.wordWrap` | `false` | Puts long lines on more than one row | Yes |
| `editor.formatOnSave` | `false` | Formats the file when you save it | Yes |
| `editor.autoSave` | `false` | Saves the file automatically | Yes |
| `editor.trimTrailingWhitespace` | `false` | Removes spaces at the end of lines | Yes |
| `editor.insertFinalNewline` | `false` | Adds an empty line at the end of the file | Yes |
| `editor.showWhitespaces` | `false` | Shows spaces and tabs | Yes |
| `editor.indentGuides` | `true` | Shows vertical lines for the indentation | Yes |
| `editor.rulers` | `[]` | Shows vertical lines at these columns | Yes |
| `editor.inlayHints` | `true` | Shows types and parameter names beside the code | Yes |
| `editor.codeActionsOnSave` | `[]` | Runs these actions when you save, such as `source.organizeImports` | Yes |
| `editor.formatters` | `{}` | Selects a [formatter](#formatters) for a type of file | Yes |
| `editor.colorSwatches` | `true` | Shows a square before each color | No |
| `editor.vim` | `false` | Sets the Vim keys to on | No |

#### Terminal, explorer and Git

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `terminal.fontSize` | Same as the editor | Size of the text, from 8 to 72 | Yes |
| `terminal.theme` | Same as the window | `light` or `dark` colors for terminals only | No |
| `explorer.hiddenPatterns` | `[".git"]` | Names that the explorer does not show | Yes |
| `git.commitWith` | `staged` | `ticked` shows a check box beside each file | No |
| `search.view` | `sidebar` | `dialog` shows the search in the center of the window | No |
| `search.results` | `list` | `tree` shows the results below their folders | No |

#### Window

| Setting | Value at the start | What it does | Workspace |
| --- | --- | --- | --- |
| `appearance.animation` | `snappy` | `natural` or `off` | No |
| `appearance.panes` | `comfortable` | `compact` removes the space around the groups | No |
| `appearance.smoothScrolling` | `false` | The content moves smoothly when you turn the mouse wheel. On Linux, it moves smoothly without this | No |
| `appearance.uiZoom` | `100` | Size of the full window in percent, from 80 to 200 | No |
| `appearance.contentZoom` | `100` | Size of the content in percent: the editor, the Markdown page and the terminals, from 80 to 200 | No |
| `appearance.previewWidth` | | Width of a Markdown page, 240 or more. Without this, the page fills its tab | No |
| `theme` | `light` | Name of the theme | No |
| `locale` | `auto` | Language of the window: `en`, `de`, `fa`, `zh-Hans` or `zh-Hant` | No |
| `notifications.agents` | `true` | Shows a notification when an agent asks for permission | No |
| `updates.check` | `true` | Looks for a new version each day | No |
| `modules` | `{}` | Sets [parts](#parts) to off | No |
| `keybindings` | `[]` | Your [shortcuts](#shortcuts) | No |

#### Files

| Setting | What it does | Workspace |
| --- | --- | --- |
| `openers` | Selects a [view](#openers) for a type of file | Yes |
| `roles` | Selects the package that does a job of outpost, such as the explorer | Yes |
| `files.associations` | Selects a language for a type of file, such as `{"*.inc": "php"}` | Yes |

### Formatters

The name of the setting is the end of the file name. The value is a formatter, `server` for the language server, or `off`.

```json
{
  "editor": { "formatters": { "py": "black", "md": "off" } }
}
```

The formatters are `prettier`, `black`, `ruff`, `gofmt`, `rustfmt`, `clang-format`, `shfmt`, `stylua`, `taplo`, `zig` and `terraform`.

### Openers

```json
{
  "openers": { "*.csv": "dev.outpost.editor" }
}
```

| View | Name for `openers` |
| --- | --- |
| Text editor | `dev.outpost.editor` |
| Table | `dev.outpost.table` |
| Spreadsheet | `dev.outpost.sheet` |
| Picture | `dev.outpost.image` |
| PDF | `dev.outpost.pdf` |
| Word document | `dev.outpost.word` |
| Markdown page | `dev.outpost.markdown` |
| LaTeX pages | `dev.outpost.latex` |
| Archive | `dev.outpost.archive` |
| Log with colors | `dev.outpost.ansi` |
| Large file | `dev.outpost.large` |
| Bytes | `dev.outpost.hex` |

### Shortcuts

Each item in `keybindings` has three values:

| Value | What it is |
| --- | --- |
| `key` | The keys, such as `mod+shift+k`. `mod` is Ctrl on Linux and Windows, and Cmd on macOS. |
| `action` | The name of the action. See [Shortcuts](#a-shortcuts). `null` removes the function of the keys. |
| `context` | `global`, `editor` or `terminal` |

### Parts

```json
{
  "modules": { "agents": false }
}
```

The parts are `git`, `terminal`, `agents`, `ssh`, `lsp` and `packages`.

### Daemon settings

These settings are in `config.json` on the host. A workspace cannot change them, because they start programs.

| Setting | What it does |
| --- | --- |
| `terminal.shell` | The program for new terminals |
| `terminal.args` | The arguments for this program |
| `agents` | The list of [agents](#agents) |
| `lsp.servers` | The list of [language servers](#language-servers) |
| `modules` | Sets `lsp` or `packages` to off for all windows |

After you edit the file, run `outpost reload`.

#### Agents

```json
{
  "agents": [
    { "name": "Claude Code", "command": "claude", "backend": "claude" },
    { "name": "My agent", "command": "my-agent", "args": ["--acp"], "backend": "acp" }
  ]
}
```

| Value | What it is |
| --- | --- |
| `name` | The name in the list |
| `command` | The program of the agent |
| `args` | The arguments of the program |
| `backend` | `acp`, `claude`, `codex` or `cursor` |
| `models` | The names of the models that you can select |

> [!NOTE]
> If you write this list, it replaces the list of outpost. Add each agent that you use.

#### Language servers

```json
{
  "lsp": {
    "servers": [
      { "name": "ruff", "preferPath": true },
      { "name": "ty", "enabled": false },
      { "name": "clangd", "path": "/opt/llvm/bin/clangd" },
      { "name": "rust-analyzer" },
      { "name": "tombi" },
      { "name": "json" }
    ]
  }
}
```

| Value | What it does |
| --- | --- |
| `enabled` | `false` does not start the server |
| `path` | Uses your copy of the server |
| `preferPath` | `true` uses the copy that the host finds first |
| `timeout_ms` | The maximum time for an answer, from 100 to 120000 milliseconds |
| `commandsOnSave` | The commands of the server that can run when you save |

> [!NOTE]
> If you write this list, it replaces the list of outpost. Write the name of each server that you use.

### Workspace settings

These settings are only for `.outpost/settings.json`:

| Setting | What it does |
| --- | --- |
| `files.exclude` | Keeps files out of the search, the palette and the explorer |
| `lsp.select` | Selects the language servers for this project |

```json
{
  "files": { "exclude": ["*.snap", "fixtures/large"] },
  "lsp": {
    "select": {
      "python": ["ruff", "pyright"],
      "typescript": "environment"
    }
  }
}
```

The value `environment` uses the server that the project has in `node_modules` or in its Python environment. outpost asks you before it starts a server that a project selects.

### Saved commands

The file `.outpost/commands.json` holds the [saved commands](#save-a-command):

```json
[
  {
    "id": "serve",
    "title": "Serve",
    "command": "npm run dev",
    "cwd": "web",
    "env": { "PORT": "8080" }
  }
]
```

`cwd` and `env` are optional.

## D Files and folders

Where outpost keeps its settings and its data.

### Files on your computer

| Data | Linux and macOS | Windows |
| --- | --- | --- |
| Local settings | `~/.config/outpost/client.json` | `%APPDATA%\outpost\client.json` |
| Your themes | `~/.config/outpost/themes` | `%APPDATA%\outpost\themes` |
| Short names of hosts | `~/.config/outpost/remotes.json` | `%APPDATA%\outpost\remotes.json` |
| Tabs and layout of each workspace | `~/.local/state/outpost/state.json` | `%LOCALAPPDATA%\outpost\state.json` |

### Files on the host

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

### Files in the workspace

| File | What it holds |
| --- | --- |
| `.outpost/settings.json` | Settings for this workspace |
| `.outpost/commands.json` | Saved commands |
| `.outpost/packages` | Packages for this workspace |
| `.tours` or `.outpost/tours` | Code tours |

You can commit these files. Then all persons on the project have the same settings.

### Use different folders

| Variable | What it changes |
| --- | --- |
| `XDG_CONFIG_HOME` | The folder for settings, `~/.config` at the start |
| `XDG_STATE_HOME` | The folder for data, `~/.local/state` at the start |
| `XDG_CACHE_HOME` | The folder for downloads, `~/.cache` at the start |
| `OUTPOST_CLIENT_CONFIG` | The file for local settings |
| `OUTPOST_CONFIG` | The file for daemon settings |

#### A portable copy on Windows

Make a folder with the name `data` beside `outpost.exe`. Then this copy keeps its settings and its data in that folder. You can move the two together, for example on a USB drive.

## E Limits

The maximum sizes and numbers in outpost.

| Item | Maximum |
| --- | --- |
| File in the text editor | 1 MiB. Larger files open in the [large file view](#edit-a-very-large-file). |
| Items that the explorer shows in one folder | 4096 |
| Files in quick open and in the search | 1,000,000 |
| Results of one search | 500 |
| Size of a file in the search | 16 MiB |
| Picture in the picture view or in Markdown | 32 MiB |
| Files in an archive | 10,000 |
| Workspaces that stay loaded in one window | 8 |
| Changes that outpost shows for one file | 1 MiB of text on each side |
| Folders that outpost follows for changes | 30,000 for each workspace |
| Copy between two hosts | 2000 files or 1 GiB |
| Terminals that show in the panel at the same time | 4 |
| Output that a terminal keeps | 1 MiB |
| Agent sessions | 8 for each workspace |
| Side questions | 8 for each session |
| Commands in a macro | 32 |
| Blocks of packages | 32 for each workspace |

The page [Limits](https://github.com/amirhosseindavoody/outpost/blob/main/docs/behavior/limits.md) has more limits, for example for the protocol.
