"""Checks the manual's English against the main rules of Simplified Technical English (ASD-STE100),
and that each name in bold is a name that the app shows.

The rules here: short sentences, one word for one meaning, no contractions, no semicolons,
no "-ing" forms, and no passive with "by". It doesn't hold the whole STE dictionary, so
a text that passes can still have a word that the dictionary doesn't approve.
"""

import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent
STEP_WORDS, TEXT_WORDS, SENTENCES = 20, 25, 6

# Words that STE doesn't approve, and what this manual says in their place.
WORDS = {
    "should": "must, or an instruction", "may": "can", "might": "can", "could": "can", "would": "(simple present)", "shall": "must",
    "ought": "must", "ensure": "make sure", "verify": "make sure", "check": "examine, or make sure", "confirm": "make sure",
    "need": "is necessary", "needs": "is necessary", "required": "necessary", "require": "is necessary", "requires": "is necessary",
    "allow": "let", "allows": "lets", "enable": "set to on", "enables": "set to on", "enabled": "on", "disable": "set to off", "disabled": "off",
    "whether": "if", "however": "but", "therefore": "thus", "hence": "thus", "since": "because", "while": "when", "whilst": "when",
    "upon": "on", "onto": "to", "via": "with", "utilize": "use", "obtain": "get", "perform": "do", "begin": "start", "begins": "starts",
    "terminate": "stop", "quit": "close", "exit": "close", "choose": "select", "pick": "select", "hit": "press", "push": "press", "tap": "click",
    "hover": "point at", "switch to": "go to", "fix": "correct", "fixes": "corrections", "wrong": "incorrect", "broken": "defective",
    "several": "some", "various": "different", "numerous": "many", "lots": "many", "etc": "(give the full list)", "e.g": "for example", "i.e": "that is",
    "simply": "(remove)", "just": "only", "easily": "(remove)", "easy": "(remove)", "please": "(remove)", "very": "(remove)", "really": "(remove)",
    "quite": "(remove)", "actually": "(remove)", "now": "at this time", "currently": "at this time", "already": "before", "yet": "at this time",
    "besides": "also", "moreover": "also", "furthermore": "also", "instead": "in its place", "rather": "(change the sentence)", "like": "such as",
    "about to": "(simple future)", "in order to": "to", "due to": "because of", "as well as": "and", "a lot": "many", "make use of": "use",
    "directory": "folder", "directories": "folders", "tick": "set", "untick": "clear", "erase": "delete", "grab": "drag", "launch": "start",
    "display": "show", "displays": "shows", "appear": "show", "appears": "shows", "toggle": "show or hide", "revert": "discard",
}
# The dictionary has these with a meaning that some sentences here use, or they are technical names.
APPROVED_IN = [r"set the switch", r"commits? to push", r"pull and push", r"Push a key, or push", r"push the", r"to pull and to push",
               r"display language", r"very large file", r"daily check", r"check box", r"already there", r"exit code"]
ING = {"during", "string", "strings", "nothing", "something", "missing", "setting", "settings", "heading", "headings", "string", "warning",
       "warnings", "encoding", "coding", "keybinding", "keybindings", "ring", "rings", "bring", "staging", "ending", "building", "using", "meaning"}
NOT_APP_NAMES = {"The desktop app", "The daemon", "Allow once", "Applications", "System Settings", "Privacy & Security", "Remote Login", "Bold", "Workspace", "×", "−", "+", "▷"}


def sentences(text):
    text = re.sub(r"(\d)\.(\d)", r"\1·\2", text)
    return [part for part in re.split(r"(?<=[.?!:])\s+", text) if re.search(r"\w", part)]


def bare(text):
    """The text without code, keys, links and names in bold, which each count as one word."""
    text = re.sub(r"`[^`]+`|<kbd>[^<]+</kbd>|\*\*[^*]+\*\*", "Name", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    return text.replace("*", "").replace("{{version}}", "1")


def pieces(text):
    """Each heading, step, cell, note and paragraph, with its kind and its line."""
    code = False
    for number, line in enumerate(text.split("\n"), 1):
        if line.startswith("```"):
            code = not code
        if code or not line.strip() or line.startswith(("```", "<!--", "---")) or re.match(r"> \[!|\|[ -|]+\|$", line):
            continue
        line = line.removeprefix("> ")
        if match := re.match(r"(title|nav|summary): (.+)", line):
            yield number, "text", match[2]
        elif line.startswith("#"):
            yield number, "heading", line.lstrip("# ")
        elif line.startswith("|"):
            for cell in line.strip("|").split(" | "):
                yield number, "cell", cell.strip()
        elif match := re.match(r"(\d+\.|-) (.+)", line):
            yield number, "step" if match[1] != "-" else "text", match[2]
        elif match := re.match(r'!\[([^\]]+)\]\([^ )]+(?: "([^"]+)")?\)', line):
            yield from ((number, "text", part) for part in match.groups() if part)
        else:
            yield number, "text", line


def app_names():
    files = [REPO / "App.tsx", *(REPO / "src").rglob("*.ts"), *(REPO / "src").rglob("*.tsx"), *(REPO / "packages").glob("*/outpost.json"),
             REPO / "packages" / "official.json"]
    return "\n".join(path.read_text(encoding="utf-8") for path in files if ".test." not in path.name and "/locales/" not in str(path)
                     or path.name == "en.ts")


def problems(source, names):
    found, app = [], app_names()
    for name in names:
        text = (source / f"{name}.md").read_text(encoding="utf-8")
        text = re.sub(r"<!-- generated:.*?<!-- /generated -->", lambda match: "\n" * match[0].count("\n"), text, flags=re.S)
        for number, kind, piece in pieces(text):
            def say(problem, where):
                found.append(f"docs/manual/{name}.md:{number}: {problem}: {where}")

            for label in re.findall(r"\*\*([^*]+)\*\*", piece):
                if label not in NOT_APP_NAMES and not re.search(rf"[\"'`>]{re.escape(label)}(?:\.\.\.|…| \{{\w+\}})?[\"'`<]|\n\s*{re.escape(label)}\n", app):
                    say("the app has no such name", label)
            plain = bare(piece)
            parts = sentences(plain)
            if len(parts) > SENTENCES:
                say(f"{len(parts)} sentences in one paragraph", plain[:60])
            for part in parts:
                count = len(re.findall(r"[\w’'./-]*\w", part))
                limit = STEP_WORDS if kind == "step" else TEXT_WORDS
                if count > limit:
                    say(f"{count} words in a sentence, more than {limit}", part)
                if ";" in part:
                    say("a semicolon", part)
                if re.search(r"\b(is|are|was|were|be) \w+ed by\b", part):
                    say("a passive", part)
                for word in re.findall(r"\b\w+['’](?:t|re|ll|ve|d|s)\b", part):
                    if not word.endswith("s") or word.lower().replace("’", "'") in ("it's", "that's", "there's", "let's"):
                        say("a contraction", word)
                excused = part
                for pattern in APPROVED_IN:
                    excused = re.sub(pattern, "", excused, flags=re.I)
                for word in re.findall(r"[A-Za-z]+", excused):
                    if word.lower() in WORDS and " " not in word:
                        say(f"“{word}” is not a word of this manual, say “{WORDS[word.lower()]}”", part)
                    if word.lower().endswith("ing") and word.lower() not in ING:
                        say("an -ing form", f"{word} | {part}")
                for phrase in (phrase for phrase in WORDS if " " in phrase):
                    if re.search(rf"\b{phrase}\b", excused, re.I):
                        say(f"say “{WORDS[phrase]}”", part)
    return found
