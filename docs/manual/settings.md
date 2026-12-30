---
title: Settings
summary: Change settings, shortcuts, themes and the language of the window.
---

Press <kbd>Ctrl+,</kbd> to open **Settings**. The settings open as a tab, so you can put them beside a file.

![The settings for the editor](images/settings.webp)

## Know the three groups

The tabs at the top select where outpost keeps a setting:

| Group | What it controls | Where it is |
| --- | --- | --- |
| **Local** | Your editor, shortcuts, theme and language | Your computer |
| **Daemon** | The shell, the agents and the language servers | The host |
| **Workspace** | Changes for this workspace only | The file `.outpost/settings.json` |

If a setting is in **Local** and in **Workspace**, outpost uses the value in **Workspace**.

## Change a setting

1. Open **Settings**.
2. Select a group at the top.
3. Select a category on the left side.
4. Change the setting.
5. Click **Save**.

To edit the file as text, click **Edit JSON** (the braces). The list [Settings files](settings-files.md) shows all settings.

## Change a shortcut

1. Open **Settings**.
2. Click **Local** and then **Keybindings**.
3. Click the box **Keystroke**.
4. Press the new keys.
5. Select the action.
6. Select where the shortcut works: in all parts, in the editor or in the terminal.
7. Click **Add rule**.
8. Click **Save**.

![A new shortcut in the settings](images/keybindings.webp)

To remove the function of a shortcut, record the keys and click **Unbind**.

## Change the theme

1. Open the command palette.
2. Select **Select Theme**.
3. Select a theme.
4. Close outpost and start it again.

![The outpost window with the dark theme](images/dark.webp "The dark theme.")

The package **Four themes** adds more themes. See [Install a package](packages.md#install-a-package).

### Make your own theme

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

## Change the language of the window

1. Open the command palette.
2. Select **Select Display Language**.
3. Select English, German, Persian, Simplified Chinese or Traditional Chinese.
4. Close outpost and start it again.

## Change the look of the window

**Settings**, **Local**, **Interface** has these settings:

- **Animation** sets how menus and controls move. The values are **Snappy**, **Natural** and **Off**.
- **Smooth scrolling** sets how the content moves when you turn the mouse wheel. When it is on, the content moves smoothly and does not jump. On Linux, the content moves smoothly without it.
- **Panes** sets the space around the groups in the dock. **Comfortable** shows a gap. **Compact** shows no gap.
- **Agent notifications** sets if outpost asks on your desktop when an agent asks for permission.
- **Look for updates** sets if outpost looks for a new version each day.

![The settings for the look of the window](images/settings-interface.webp)

## Set parts to off

If you do not use a part of outpost, set it to off. Its buttons, commands and shortcuts go away, and it does no work.

1. Open **Settings**.
2. Click **Local** and then **Parts**.
3. Set the switch of the part to off.

![The switches for the parts of outpost](images/settings-parts.webp)

| Part | What stops |
| --- | --- |
| **Git** | Source control and the names of authors |
| **Terminal** | Terminals and saved commands |
| **Agents** | Agent sessions |
| **SSH** | Folders on other computers |
| **Language servers** | Errors, completions and definitions |
| **Packages** | All packages |
