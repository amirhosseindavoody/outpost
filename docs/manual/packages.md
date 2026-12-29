---
title: Packages
summary: Add themes, languages, views and tools to outpost.
---

A package adds functions to outpost. For example, a package can add a theme, colors for a language, a view for a type of file, or a command.

> [!CAUTION]
> A package can run programs on the host. Install only packages that you trust.

## Install a package

1. Open **Settings**.
2. Click **Local** and then **Packages**.
3. Click **Browse**.
4. Click **Install** beside a package.
5. Read the question and click **Install**.

![The list of official packages](images/packages-browse.webp)

The list has these official packages:

| Package | What it adds |
| --- | --- |
| **More languages** | Colors for Verilog-A, Verilog, VHDL, SPICE, Lua, R, Julia, MATLAB, Nix, Dockerfiles and Makefiles |
| **Marks for notes to self** | Colors for `TODO`, `FIXME`, `HACK` and `XXX` |
| **Four themes** | Harbor, Ember, Linen and High contrast |

## Install a package from a different source

1. Click **Add from a Git URL, a folder or a ZIP** (the plus symbol).
2. Type the address of a Git repository, or the path of a folder or a ZIP file on the host.
3. If it is necessary, type a branch or a tag.
4. Click **Install**.
5. Read the question and click **Install** again.

## Set a package to on or off

![The packages of a workspace, each with a switch](images/packages.webp)

Use the switch beside a package to set it to on or off for this workspace.

A package runs only in a [trusted](workspaces.md#trust-a-workspace) workspace. If a package cannot run on the host, the list tells you what is missing.

## Update or remove a package

- When there is a new version, an arrow shows beside the package. Click it to update the package.
- To remove a package, click **Remove**. This also removes its settings.

## Use a package

A package can show in these places:

- As a tab in the dock. Use the command **Open** and the name in the palette.
- As a section below the explorer.
- As the view for a type of file.
- As a command in the palette, with or without a shortcut.

![A notes board from a package, in the dock and in the sidebar](images/package-view.webp "The example package Demo Notes shows .note files as a board.")

## Make a package

A package is a folder with a file `outpost.json`. The page [Packages](https://github.com/amirhosseindavoody/outpost/blob/main/docs/concepts/packages.md) tells you how to write one. The folder [docs/examples/packages](https://github.com/amirhosseindavoody/outpost/tree/main/docs/examples/packages) has examples that you can copy.
