---
title: Install and start
summary: Install outpost on Linux, Windows or macOS, open the first folder, and keep outpost up to date.
---

## Before you install

Your computer must have one of these systems:

| System | What is necessary |
| --- | --- |
| Linux | A system from 2024 or later with GTK 4, such as Ubuntu 24.04, Debian 13 or Fedora 40 |
| Windows | 64-bit Windows on an x86 or ARM processor |
| macOS | macOS 11 or later on Apple silicon or Intel |

> [!NOTE]
> The files do not have a signature at this time. Thus macOS and Windows can show a message when you start outpost for the first time.

## Install outpost

### On Windows

1. Open PowerShell.
2. Paste this line and press <kbd>Enter</kbd>:

```powershell
irm https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.ps1 | iex
```

The script downloads outpost and examines the file for errors. Then it adds the `outpost` command to your terminals.

You can also download an installer from the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest). Use the file that ends in `-setup.exe` to install outpost for you. Use the file that ends in `.msi` to install it for all users.

### On macOS

1. Open the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest).
2. Download the file that ends in `macos-arm64.dmg` for Apple silicon. For Intel, download the file that ends in `macos-x86_64.dmg`.
3. Open the file.
4. Drag outpost to **Applications**.
5. Open outpost.

macOS blocks the first start. To permit it, open **System Settings**, then **Privacy & Security**, and permit outpost.

### On Linux

Download the file for your system from the [releases page](https://github.com/amirhosseindavoody/outpost/releases/latest). The name starts with `outpost-desktop`.

| System | File | Command to install it |
| --- | --- | --- |
| Debian, Ubuntu | `.deb` | `sudo apt install ./outpost-desktop_*.deb` |
| Fedora | `.rpm` | `sudo dnf install ./outpost-desktop-*.rpm` |
| Arch | `.pkg.tar.zst` | `sudo pacman -U outpost-desktop-*.pkg.tar.zst` |
| Other systems | `.AppImage` | `chmod +x outpost-desktop-*.AppImage`, then start the file |

> [!NOTE]
> The file `install.sh` installs only the command and the daemon. Use it on a Linux server that has no screen. See [Remote hosts](remote.md).

## Open a folder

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

See [Open a folder from the window](workspaces.md#open-a-folder-from-the-window).

## Set up outpost

At the first start, outpost asks for three things: a theme, a language and the parts that you use.

![The page of the first start, with a theme, a language and the parts](images/first-start.webp "You can change all of these later.")

1. Select a theme.
2. Select a language for the window.
3. Set the switch of each part that you do not use to off.
4. Click **Start**.

A new theme and a new language show the next time you start outpost.

To see this page again, open the [command palette](window.md#use-the-command-palette) and select **Preferences: Set up theme, language and parts**.

## Trust your folder

A new workspace is **Restricted**. You can read files, edit files and use terminals. But outpost does not start the tools of the project, such as language servers and packages.

If you know the source of the project, trust it:

1. Click **Restricted** at the bottom of the window.
2. Select **Trust workspace**.

![The trust menu above the status bar](images/trust-menu.webp)

> [!CAUTION]
> Trust a workspace only if you know its source. A trusted project can start programs on your computer.

See [Trust a workspace](workspaces.md#trust-a-workspace) for more data.

## Install the terminal command

The packages for Linux and the installers for Windows add the `outpost` command. The AppImage, the `.tar.gz` file and the macOS app do not.

To add the command, open the command palette and select **Terminal command: Install outpost**.

## Update outpost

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

## Remove outpost

1. Close outpost.
2. Stop the daemon with `outpost stop`.
3. Remove the program in the usual way for your system.

If you used `install.sh`, remove the files `outpost` and `outpostd` from `~/.local/bin`.

outpost does not remove your settings. To remove them, delete the folders in [Files and folders](files.md).
