# Settings and keybindings

Settings are split across three files by **who should control them**. The Settings form (`Ctrl+,`) edits all three, each under its own scope tab.

| Scope | File | Lives on | Controls |
| --- | --- | --- | --- |
| **Local** | `client.json` | Your machine | Editor and terminal font size, word wrap, format on save, explorer hidden patterns, interface (pane style, animation), keybindings, theme, display language, opener choices, [role](blocks.md#roles) choices, file associations. |
| **Daemon** | `config.json` | The workspace host | The default shell and its arguments, language servers, agents. |
| **Workspace** | `<root>/.outpost/settings.json` | The workspace host | Overrides for one workspace: font sizes, word wrap, explorer hidden patterns, opener choices, [role](blocks.md#roles) choices, file associations. |

The daemon refuses `terminal.shell`, `terminal.args` and `lsp` in a workspace file, whether or not the workspace is trusted. Anything that starts a program is set by the host's user, not by the repository you opened.

The first time outpost starts it asks for a theme, a language and the parts you want. **Preferences: Set up theme, language and parts** in the palette opens the same page later.

## Turning parts off

Settings ▸ Local ▸ Parts has a switch for each part you may not need. A part that is off leaves the window with its buttons, commands and shortcuts, and does no work.

| Part | `modules` name | Off means |
| --- | --- | --- |
| Git | `git` | No Source Control, blame or change marks |
| Terminal | `terminal` | No terminal panel, and no running of commands or scripts |
| Agents | `agents` | No Agents panel |
| SSH | `ssh` | Folders on other computers don't open from the window |
| Language servers | `lsp` | No server is installed or started |
| Packages | `packages` | Packages stay installed, and nothing of theirs runs |

They are kept as `{"modules": {"agents": false}}` in `client.json`. The daemon does the work of the last two, so turning one off also writes `modules` in the daemon config of the folder's host, for every window there.

## Leaving files out

`files.exclude` in the workspace settings keeps files and folders out of search, Quick Open and the explorer, besides what the ignore files name:

```json
{
  "files": { "exclude": ["*.snap", "fixtures/large"] }
}
```

The object that other editors write, `{"**/*.snap": true}`, works too. Turning off **Skip ignored files** in the search looks through them again. `explorer.hiddenPatterns` hides entries in the explorer alone.

Where a setting exists in more than one scope, the workspace value wins over the local one for that workspace. Saving in Settings applies at once; daemon changes reach new shells and changed language servers without a restart (`outpost reload` does the same from a terminal).

![The Local scope of the Settings form](../images/settings-local-editor.png)

See [paths for each file](../architecture/files-on-disk.md) and [the Settings form](../ui/settings.md).

## Keybindings

`keybindings` in `client.json` is a list of rules, each with a `key`, an `action` and a `context`: `global`, `editor` or `terminal`. A key resolves in this order:

1. your rule for the focused context,
2. your global rule,
3. the default for the focused context,
4. the default global rule.

Set `"action": null` to unbind a key. Package keys come after all of these, so a package never takes a key that outpost or you already use.

Some defaults (`mod` is Ctrl on Linux and Windows):

| Key | Action |
| --- | --- |
| `mod+p` | Quick Open |
| `mod+shift+p` | Command palette |
| `mod+shift+f` / `mod+shift+r` | Search in files / Replace in files |
| `mod+,` | Settings |
| `mod+s` / `mod+shift+s` | Save / Save all |
| `mod+b` / `mod+shift+g` | Explorer / Source Control |
| `mod+shift+m` | Go from a Markdown file to its preview and back |
| `mod+=` / `mod+-` | Zoom the content in / out |
| `mod+shift+=` / `mod+shift+-` | Zoom the whole window in / out |
| `mod+0` | Reset both zooms |
| `alt+shift+f` | Format document |
| `f2` | Rename symbol |
| `shift+f12` / `mod+f12` | References / Implementations |
| `mod+shift+o` / `mod+t` | Symbols in the file / in the workspace |
| `alt+[` / `alt+]` | Navigate back / forward |
| `ctrl+shift+t` (in a terminal) | New terminal |
| `ctrl+alt+pagedown` / `pageup` | Next / previous workspace |

The Keybindings category in Settings records a keystroke and adds a rule for it with an action id and a context, unbinds a key, and offers presets. A recorded key is saved with `mod` in place of Ctrl (Command on macOS). Two rules for the same keys are one rule however they are written: on Linux and Windows your `ctrl+p` replaces the default `mod+p`. Keys that the system keeps for itself can't be recorded.

## Zoom

**Content zoom** (`mod+=`, `mod+-`) scales the text of the editor, the Markdown preview with its pictures, and the terminals. **UI zoom** (`mod+shift+=`, `mod+shift+-`) scales the whole window: its bars, lists, dialogs and icons, and the content too, so an editor at a content zoom of 120% in a window at 150% is drawn at 180%. `mod+0` returns both to 100%. They go from 80% to 200% in steps of 10 and are kept as `appearance.contentZoom` and `appearance.uiZoom` in `client.json`. While a picture of a Markdown preview is open large, `mod+=`, `mod+-` and `mod+0` zoom the picture.

Menus that the operating system draws keep its size. Two things depend on the keyboard, because Native Shell names a key by what it types: the number pad's plus zooms the content on Windows and does nothing on Linux and macOS, and on a keyboard with a plus key of its own (German, for one) that key with Ctrl zooms the whole window on Linux and does nothing on macOS. A rule in Settings ▸ Keybindings can give the zooms other keys.

A component takes its sizes from `px(n)` in `src/uiScale.ts`, or from the theme's `space`, `fontSize` and `layout`, and never as a bare number, or it stays the same size when the window is scaled.

## Themes and display language

A theme is a JSON file in `themes/` next to `client.json`. It can extend `light` (the default) or `dark` and override colors:

```json
{
  "outpost": 1,
  "name": "Ocean",
  "extends": "dark",
  "colors": {
    "background": "#102030",
    "foreground": "#d6e8f5",
    "terminal": { "blue": "#5fa8ff", "brightBlack": "#5b7083" }
  }
}
```

`colors.terminal` sets the colors programs in a terminal use: `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`, and the same eight with `bright` in front (`brightBlack`, `brightRed` and so on). `background` and `foreground` in it apply to terminals only; without them a terminal takes the window's. Write them as `#rgb`, `#rrggbb` or `#rrggbbaa`. Colors a theme leaves out come from the theme it extends. The editor's code colors aren't in a theme file: they are the ones for a dark or a light window, whichever suits the theme's `background`, whatever mode the computer is in. The other 240 indexed colors and 24-bit colors stay as the program asks for them.

**Select Theme** picks one. The display language is English, German, Persian, or Simplified or Traditional Chinese: **Select Display Language**, or `locale` in `client.json` (`auto` or a tag such as `de` or `de-AT`). `auto` reads `LC_ALL`, then `LC_MESSAGES`, then `LANG`; Windows, `C`, `POSIX` and languages without a catalog use English. Both take effect after a restart, because the app reads them when it starts.

## File associations

`files.associations` in the local or workspace settings maps file patterns to languages; a workspace entry replaces the same pattern. **Change Language Mode** sets the language of the open file for this session, and a package can add languages of its own.
