---
title: Remote hosts
summary: Work on a different computer with SSH, in WSL or in a dev container.
---

outpost can work on a folder that is on a different computer. The files, the terminals and the language servers stay on that computer. The window is on your computer.

If the network stops, your programs continue. outpost connects again automatically.

## Open a folder on a remote host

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
4. Find the folder and open it. See [Open a folder from the window](workspaces.md#open-a-folder-from-the-window).

![The list of computers](images/machine-picker.webp)

![The window with a workspace on a remote host](images/remote.webp "The status bar shows the name of the host.")

The first time, outpost installs its daemon on the host. No other steps are necessary.

### Open more folders on the same host

The host stays in the list of workspaces. To open one more folder on it, point at the name of the host and click its plus symbol.

All folders of a host use the same connection. Thus a new folder opens quickly, and you go from one folder to a different one immediately. A green dot shows that outpost is connected to the host.

To remove a host from the list, point at its name and click the **×**. Its workspaces go from the list also. The files on the host do not change. You cannot remove the host of the workspace that the window shows.

### The questions of SSH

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

## Give a short name to a host

Write the names in the file `remotes.json` in your settings folder:

```json
{
  "pier": "ada@pier:/home/ada/harbour"
}
```

Then open the folder with `outpost ssh pier`. The command `outpost remotes` shows all names.

## Open a folder in WSL

You can open a folder of a Linux distribution on Windows. An SSH server is not necessary.

1. In the list of workspaces, click **Add workspace**.
2. Click the name of the distribution.
3. Find the folder and open it.

From PowerShell, use `outpost.exe wsl:Ubuntu:/home/ada/harbour`.

## Use a dev container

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

## Copy files between hosts

1. Add the two workspaces to the workspace menu.
2. Select **Open another workspace beside this one** in the command palette.
3. Select the workspace. Its explorer opens in the dock.
4. Right-click a file and select **Copy to**.

![The explorers of two hosts](images/two-hosts.webp)

You can also drag a file from one explorer to the other. outpost does not replace a file that is already there. The maximum for one copy is 2000 files or 1 GiB.

## Open a link from a remote program

A program on the host cannot open a browser on your computer. When it tries, outpost shows the link in a bar.

![The bar with a link from a terminal](images/link.webp)

Click **Open in browser** or **Copy link**.

## When the connection stops

The host in the status bar shows **Reconnecting**. outpost tries again automatically. To try immediately, click **Reconnect now**.

You can continue to edit the open files. outpost sends your changes when the connection is back.

See also [Open a port](terminal.md#open-a-port).
