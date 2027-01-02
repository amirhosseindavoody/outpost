"""The manual's lists of shortcuts and commands, read from the app's own tables."""

import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent
NAMES = {"pagedown": "Page Down", "pageup": "Page Up", "space": "Space", "enter": "Enter"}
# The groups of the shortcuts, by what the action is about.
GROUPS = [
    ("Files and tabs", ["newUntitled", "save", "saveAll", "pinTab", "splitEditorRight", "splitEditorDown",
                        "closeOtherTabs", "closeTabsToRight", "closeSavedTabs", "closeAllTabs"]),
    ("Find and go to", ["quickOpen", "commands", "search", "replaceInFiles", "find", "findNext", "findPrevious",
                        "replace", "queryReplace", "documentSymbols", "workspaceSymbols", "references",
                        "implementation", "navigateBack", "navigateForward"]),
    ("Editor", ["format", "rename", "signatureHelp", "toggleWrap", "toggleMarkdownPreview"]),
    ("Window", ["settings", "explorer", "sourceControl", "toggleSecondSidebar", "refreshExplorer", "gitRefresh", "openFolder", "workspaceNext", "workspacePrevious",
                "zoomIn", "zoomOut", "zoomWindowIn", "zoomWindowOut", "zoomReset"]),
    ("Terminal", ["newTerminal", "splitTerminal", "splitTerminalDown"]),
]
WHERE = {"global": "All parts", "editor": "Editor", "terminal": "Terminal"}


def read(path):
    return (REPO / path).read_text(encoding="utf-8")


def label(key, mac=False):
    words = {"mod": "Cmd" if mac else "Ctrl", "ctrl": "Ctrl", "alt": "Option" if mac else "Alt", "shift": "Shift"}
    parts = [words.get(part) or NAMES.get(part) or part.upper() for part in key.split("+")]
    return f"<kbd>{'+'.join(parts)}</kbd>"


def actions():
    table = read("src/keybindings.ts").split("ACTION_META", 1)[1].split("];", 1)[0]
    return dict(re.findall(r'\{ id: "(\w+)", label: "([^"]+)" \}', table))


def bindings():
    table = read("src/keybindings.ts").split("DEFAULT_KEYBINDINGS", 1)[1].split("];", 1)[0]
    return [(action, key, context) for key, action, context in
            re.findall(r'\{ key: "([^"]+)", action: "(\w+)", context: "(\w+)" \}', table)]


def commands():
    table = read("src/state/commands.ts").split("export const COMMANDS", 1)[1].split("\n];", 1)[0]
    found = []
    for line in table.splitlines():
        if "slot:" in line and "editorActions" in line:
            found += [(id, title, "Editor", "", "") for id, title in
                      re.findall(r'id: "([^"]+)", label: "([^"]+)"', read("src/editorCommands.ts"))]
        elif match := re.search(r'id: "([^"]+)", label: "([^"]+)"', line):
            fields = dict(re.findall(r'(\w+): "([^"]+)"', line))
            found.append((*match.groups(), fields["group"], fields.get("key", ""), fields.get("keyText", "")))
    return found


def table(head, rows):
    lines = [head, ["---"] * len(head), *rows]
    return "\n".join("| " + " | ".join(row) + " |" for row in lines).replace("|  |", "| |").replace("|  |", "| |")


def shortcuts_list():
    names, keys = actions(), bindings()
    grouped = [action for _, group in GROUPS for action in group]
    if sorted(grouped) != sorted(names):
        raise SystemExit(f"manual: put these actions in a group of scripts/manual/lists.py: {sorted(set(grouped) ^ set(names))}")
    parts = []
    for title, group in GROUPS:
        rows = [[names[action], label(key), label(key, mac=True), WHERE[context], f"`{action}`"]
                for action in group for bound, key, context in keys if bound == action]
        parts.append(f"## {title}\n\n" + table(["Action", "Linux and Windows", "macOS", "Where", "Name in settings"], rows))
    return "\n\n".join(parts)


def unbound_list():
    names, bound = actions(), {action for action, _, _ in bindings()}
    return table(["Action", "Name in settings"], [[names[action], f"`{action}`"] for action in names if action not in bound])


def commands_list():
    keys = {action: key for action, key, _ in bindings()}
    groups = {}
    for id, title, group, action, text in commands():
        shortcut = label(keys[action]) if action in keys else f"<kbd>{text}</kbd>" if text else ""
        groups.setdefault(group, []).append([title, shortcut, f"`{id}`"])
    return "\n\n".join(f"## {group}\n\n" + table(["Command", "Shortcut", "ID"], rows) for group, rows in sorted(groups.items()))


LISTS = {"shortcuts": shortcuts_list, "unbound": unbound_list, "commands": commands_list}


def update(source, write):
    """Writes each list between its marks, or names the files that are out of date."""
    old = []
    for path in sorted(source.glob("*.md")):
        text = path.read_text(encoding="utf-8")
        new = re.sub(r"(<!-- generated:(\w+) -->\n).*?(<!-- /generated -->)",
                     lambda match: f"{match[1]}\n{LISTS[match[2]]()}\n\n{match[3]}", text, flags=re.S)
        if new != text:
            old.append(f"docs/manual/{path.name} is out of date: run scripts/manual/build.py --update")
            if write:
                path.write_text(new, encoding="utf-8")
    return old
