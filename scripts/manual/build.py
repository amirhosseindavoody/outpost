#!/usr/bin/env python3
"""Makes the website's manual from docs/manual.

    scripts/manual/build.py OUT       # writes OUT/index.html and a page for each chapter
    scripts/manual/build.py --update  # writes the lists of shortcuts and commands again, from the code
    scripts/manual/build.py --check   # what CI runs: the lists, the links, the pictures and the language

It needs Python 3 alone. scripts/publish-site.sh calls it with the version of
the release, so the chapters say {{version}} and never a number.
"""

import html
import json
import re
import shutil
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
REPO = HERE.parent.parent
SOURCE = REPO / "docs" / "manual"
SITE = "https://amirhosseindavoody.github.io/outpost/"

# The order of the chapters. The lists at the end have letters.
CHAPTERS = ["index", "about", "install", "window", "open", "find", "edit", "preview", "folders", "git", "terminal",
            "agents", "remote", "workspaces", "code", "settings", "packages", "command-line", "problems"]
LISTS = ["shortcuts", "commands", "settings-files", "files", "limits"]


class Problem(Exception):
    pass


def slug(text):
    text = re.sub(r"<[^>]+>|[`*]", "", text).lower()
    return re.sub(r"[^\w\- ]", "", text).strip().replace(" ", "-")


def picture_size(path):
    """The width and height in a WebP file's header."""
    data = path.read_bytes()[:40]
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise Problem(f"{path.name} is not a WebP picture")
    if data[12:16] == b"VP8L":
        bits = struct.unpack("<I", data[21:25])[0]
        return (bits & 0x3FFF) + 1, (bits >> 14 & 0x3FFF) + 1
    if data[12:16] == b"VP8X":
        return int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1
    return tuple(size & 0x3FFF for size in struct.unpack("<HH", data[26:30]))


class Chapter:
    def __init__(self, name):
        self.name = name
        text = (SOURCE / f"{name}.md").read_text(encoding="utf-8")
        front, self.text = re.match(r"---\n(.*?)\n---\n(.*)", text, re.S).groups()
        self.about = dict(line.split(": ", 1) for line in front.splitlines())
        self.title = self.about["title"]
        self.mark = "" if name == "index" else str(CHAPTERS.index(name)) if name in CHAPTERS else "ABCDEFG"[LISTS.index(name)]
        self.headings = []  # (level, id, text)
        self.sections = []  # for the search: [id, heading, words]

    @property
    def nav(self):
        return self.about.get("nav", self.title)

    @property
    def url(self):
        return "./" if self.name == "index" else f"{self.name}.html"


class Writer:
    """Turns the Markdown of one chapter into HTML. It knows what the manual uses and refuses the rest."""

    def __init__(self, chapter, manual, version):
        self.chapter, self.manual, self.version = chapter, manual, version
        self.words = []

    def inline(self, text):
        kept = []

        def keep(value):
            kept.append(value)
            return f"\x00{len(kept) - 1}\x00"

        text = re.sub(r"`([^`]+)`", lambda m: keep(f"<code>{html.escape(m[1], quote=False)}</code>"), text)
        text = re.sub(r"<kbd>([^<]+)</kbd>", lambda m: keep(self.keys(m[1])), text)
        text = html.escape(text, quote=False)
        text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", lambda m: f'<a href="{html.escape(self.link(m[2]))}">{m[1]}</a>', text)
        text = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", text)
        if "**" in text or "](" in text:
            raise Problem(f"{self.chapter.name}: cannot read: {text}")
        while "\x00" in text:
            text = re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m[1])], text)
        return text.replace("{{version}}", html.escape(self.version))

    @staticmethod
    def keys(text):
        parts = [part for part in re.split(r"(?<=[^+])\+", text) if part]
        return '<span class="keys">' + "+".join(f"<kbd>{html.escape(part)}</kbd>" for part in parts) + "</span>"

    def link(self, target):
        if re.match(r"https://", target):
            return target
        file, _, anchor = target.partition("#")
        name = file.removesuffix(".md") if file else self.chapter.name
        if name not in self.manual.chapters:
            raise Problem(f"{self.chapter.name}: no chapter for the link {target}")
        self.manual.links.append((self.chapter.name, name, anchor))
        url = "" if not file else self.manual.chapters[name].url
        return url + (f"#{anchor}" if anchor else "") or "./"

    def plain(self, rendered):
        text = html.unescape(re.sub(r"<[^>]+>", "", rendered)).strip()
        if text:
            self.words.append(text)

    def body(self):
        out = self.blocks(self.chapter.text.strip("\n").split("\n"))
        return "\n".join(out)

    def blocks(self, lines):
        out, i = [], 0
        while i < len(lines):
            line = lines[i]
            if not line.strip() or line.startswith("<!--"):
                i += 1
            elif line.startswith("```"):
                end = next(j for j in range(i + 1, len(lines)) if lines[j].startswith("```"))
                code = "\n".join(lines[i + 1:end])
                out.append(f'<pre tabindex="0"><code>{html.escape(code, quote=False)}</code></pre>')
                self.words.append(code)
                i = end + 1
            elif match := re.match(r"(#{2,4}) (.+)", line):
                level, text = len(match[1]), match[2]
                rendered, anchor = self.inline(text), slug(text)
                if any(anchor == other for _, other, _ in self.chapter.headings):
                    raise Problem(f"{self.chapter.name}: two headings give #{anchor}")
                self.chapter.headings.append((level, anchor, rendered))
                self.section(anchor, re.sub(r"<[^>]+>", "", rendered))
                out.append(f'<h{level} id="{anchor}">{rendered}<a class="anchor" href="#{anchor}" aria-label="Link to this section"></a></h{level}>')
                i += 1
            elif line.startswith("|"):
                end = next((j for j in range(i, len(lines)) if not lines[j].startswith("|")), len(lines))
                out.append(self.table(lines[i:end]))
                i = end
            elif line.startswith("> "):
                end = next((j for j in range(i, len(lines)) if not lines[j].startswith(">")), len(lines))
                kind = re.match(r"> \[!(NOTE|TIP|CAUTION|WARNING)\]$", line)
                if not kind:
                    raise Problem(f"{self.chapter.name}: a quote needs a kind: {line}")
                inner = self.blocks([part[2:] for part in lines[i + 1:end]])
                out.append(f'<div class="note {kind[1].lower()}" role="note"><p class="note-kind">{kind[1].capitalize()}</p>{"".join(inner)}</div>')
                i = end
            elif match := re.match(r'!\[([^\]]+)\]\((images/[\w-]+\.webp)(?: "([^"]+)")?\)$', line):
                out.append(self.picture(*match.groups()))
                i += 1
            elif re.match(r"(- |\d+\. )", line):
                ordered = line[0] != "-"
                items = []
                while i < len(lines) and (match := re.match(r"\d+\. (.+)" if ordered else r"- (.+)", lines[i])):
                    items.append(self.inline(match[1]))
                    self.plain(items[-1])
                    i += 1
                if i < len(lines) and lines[i].startswith(" "):
                    raise Problem(f"{self.chapter.name}: a list item goes on: {lines[i]}")
                tag = "ol" if ordered else "ul"
                out.append(f"<{tag}>" + "".join(f"<li>{item}</li>" for item in items) + f"</{tag}>")
            elif line.startswith((" ", "#", "<", "!")):
                raise Problem(f"{self.chapter.name}: cannot read: {line}")
            else:
                end = next((j for j in range(i, len(lines)) if not lines[j].strip()), len(lines))
                rendered = self.inline(" ".join(lines[i:end]))
                self.plain(rendered)
                out.append(f"<p>{rendered}</p>")
                i = end
        return out

    def table(self, lines):
        rows = [[cell.strip() for cell in re.split(r"(?<!\\)\|", line.strip("|"))] for line in lines]
        if not all(re.fullmatch(r"-+", cell) for cell in rows[1]) or len({len(row) for row in rows}) != 1:
            raise Problem(f"{self.chapter.name}: a table is not regular: {lines[0]}")
        head = "".join(f'<th scope="col">{self.inline(cell)}</th>' for cell in rows[0])
        body = []
        for row in rows[2:]:
            cells = [self.inline(cell.replace("\\|", "|")) for cell in row]
            self.plain(" ".join(cells))
            body.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")
        return f'<div class="table" tabindex="0"><table><thead><tr>{head}</tr></thead><tbody>{"".join(body)}</tbody></table></div>'

    def picture(self, alt, file, caption):
        path = SOURCE / file
        if not path.is_file():
            raise Problem(f"{self.chapter.name}: no picture {file}")
        self.manual.pictures.add(path.name)
        width, height = (size // 2 for size in picture_size(path))  # taken at twice the size
        text = f"<figcaption>{self.inline(caption)}</figcaption>" if caption else ""
        return (f'<figure><a href="{file}"><img src="{file}" width="{width}" height="{height}" loading="lazy" '
                f'alt="{html.escape(alt)}"></a>{text}</figure>')

    def section(self, anchor, heading):
        if self.chapter.sections:
            self.chapter.sections[-1][2] = " ".join(self.words)
        else:  # the start of the chapter
            self.chapter.sections.append(["", "", " ".join([self.chapter.about["summary"], *self.words])])
        self.words = []
        if heading:
            self.chapter.sections.append([anchor, heading, ""])


PAGE = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>{title}</title>
  <meta name="description" content="{summary}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="{title}">
  <meta property="og:description" content="{summary}">
  <meta property="og:image" content="{site}manual/images/window.webp">
  <meta property="og:url" content="{site}manual/{path}">
  <link rel="canonical" href="{site}manual/{path}">
  <link rel="icon" href="../favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="manual.css">
  <script src="manual.js" defer></script>
</head>
<body>
  <a class="skip-link" href="#content">Skip to the text</a>
  <header class="site-header">
    <a class="brand" href="../"><img src="../favicon.svg" width="26" height="26" alt="">outpost</a>
    <nav aria-label="Website"><ul>
      <li><a href="../#features">Features</a></li>
      <li><a href="../#install">Install</a></li>
      <li><a href="./" aria-current="true">Manual</a></li>
      <li><a href="https://github.com/amirhosseindavoody/outpost">GitHub</a></li>
    </ul></nav>
  </header>
  <div class="layout">
    <aside class="chapters">
      <div class="search" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
        <input id="search" type="search" placeholder="Search the manual" aria-label="Search the manual" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="results" aria-autocomplete="list">
        <kbd aria-hidden="true">/</kbd>
        <div id="results" role="listbox" aria-label="Results" hidden></div>
        <p class="hidden" id="search-status" role="status"></p>
      </div>
      <details class="menu" open>
        <summary>Chapters</summary>
        <nav aria-label="Chapters">{chapters}</nav>
      </details>
    </aside>
    <main id="content" tabindex="-1">
      <article>
        {mark}<h1>{heading}</h1>
        <p class="summary">{summary}</p>
{body}
      </article>
      <nav class="steps" aria-label="Previous and next chapter">{steps}</nav>
      <footer>
        <p>This manual is for outpost {version}.</p>
        <ul>
          <li><a href="outpost-manual.md" download>Download the manual as one Markdown file</a></li>
          <li><a href="https://github.com/amirhosseindavoody/outpost/blob/main/docs/manual/{name}.md">Source of this page</a></li>
          <li><a href="https://github.com/amirhosseindavoody/outpost/issues">Report an error</a></li>
        </ul>
      </footer>
    </main>
    {contents}
  </div>
</body>
</html>
"""


class Manual:
    def __init__(self, version):
        self.version = version
        self.chapters = {name: Chapter(name) for name in [*CHAPTERS, *LISTS]}
        self.links, self.pictures, self.bodies = [], set(), {}
        found = {path.stem for path in SOURCE.glob("*.md")}
        if found != set(self.chapters):
            raise Problem(f"chapters and files differ: {sorted(found ^ set(self.chapters))}")
        for name, chapter in self.chapters.items():
            writer = Writer(chapter, self, version)
            self.bodies[name] = writer.body()
            writer.section("", "")
        for source, name, anchor in self.links:
            if anchor and not any(anchor == other for _, other, _ in self.chapters[name].headings):
                raise Problem(f"{source}: {name}.md has no section #{anchor}")
        unused = {path.name for path in (SOURCE / "images").iterdir()} - self.pictures
        if unused:
            raise Problem(f"no chapter shows these pictures: {sorted(unused)}")

    def nav(self, current):
        here = ' aria-current="page"'

        def group(names):
            return "<ul>" + "".join(
                f'<li><a href="{c.url}"{here if c.name == current else ""}>'
                f'<span>{c.mark}</span>{html.escape(c.nav)}</a></li>' for c in map(self.chapters.get, names)) + "</ul>"
        return group(CHAPTERS) + '<p class="group">Lists</p>' + group(LISTS)

    def page(self, name):
        chapter, order = self.chapters[name], list(self.chapters.values())
        place = order.index(chapter)
        steps = ""
        if place:
            before = order[place - 1]
            steps += f'<a rel="prev" href="{before.url}"><span>Previous</span>{html.escape(before.nav)}</a>'
        if place + 1 < len(order):
            after = order[place + 1]
            steps += f'<a rel="next" href="{after.url}"><span>Next</span>{html.escape(after.nav)}</a>'
        headings = [(anchor, text) for level, anchor, text in chapter.headings if level == 2]
        contents = ""
        if len(headings) > 1:
            contents = ('<aside class="contents"><nav aria-label="On this page"><p>On this page</p><ul>'
                        + "".join(f'<li><a href="#{anchor}">{text}</a></li>' for anchor, text in headings) + "</ul></nav></aside>")
        title = chapter.title if name == "index" else f"{chapter.title} — outpost manual"
        return PAGE.format(
            title=html.escape(title), heading=html.escape(chapter.title), summary=html.escape(chapter.about["summary"]),
            site=SITE, path="" if name == "index" else f"{name}.html", chapters=self.nav(name), body=self.bodies[name],
            steps=steps, contents=contents, version=html.escape(self.version), name=name,
            mark=f'<p class="mark">{"Chapter" if name in CHAPTERS else "List"} {chapter.mark}</p>' if chapter.mark else "")

    def one_file(self):
        """The whole manual as one Markdown file, with links that work in it."""
        parts = [f"# {self.chapters['index'].title}\n\nVersion {self.version}. {SITE}manual/\n"]
        for name, chapter in self.chapters.items():
            text = re.sub(r"<!--.*?-->\n?", "", chapter.text).replace("{{version}}", self.version)
            text = text.replace("](images/", f"]({SITE}manual/images/")

            def link(match):
                target, anchor = match[1], match[2] or ""
                return f"](#{anchor[1:] if anchor else slug(self.heading(target))})"

            text = re.sub(r"\]\(([\w-]+)\.md(#[\w-]+)?\)", link, text)
            text = re.sub(r"^(#+ )", r"#\1", text, flags=re.M)
            parts.append(f"## {self.heading(name)}\n\n{chapter.about['summary']}\n\n{text.strip()}\n")
        return "\n".join(parts)

    def heading(self, name):
        chapter = self.chapters[name]
        return f"{chapter.mark} {chapter.nav}".strip()

    def write(self, out):
        out.mkdir(parents=True, exist_ok=True)
        for name in self.chapters:
            (out / ("index.html" if name == "index" else f"{name}.html")).write_text(self.page(name), encoding="utf-8")
        index = [{"page": c.url, "mark": c.mark, "title": c.nav, "sections": c.sections} for c in self.chapters.values()]
        (out / "search.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (out / "outpost-manual.md").write_text(self.one_file(), encoding="utf-8")
        for file in ("manual.css", "manual.js"):
            shutil.copy(HERE / file, out / file)
        shutil.copytree(SOURCE / "images", out / "images", dirs_exist_ok=True)


def version():
    text = (REPO / "Cargo.toml").read_text()
    return re.search(r'\[workspace\.package\].*?^version = "([^"]+)"', text, re.S | re.M)[1]


def main():
    from lists import update

    if sys.argv[1:] == ["--update"]:
        update(SOURCE, write=True)
    elif sys.argv[1:] == ["--check"]:
        import language
        problems = update(SOURCE, write=False) + language.problems(SOURCE, [*CHAPTERS, *LISTS])
        if problems:
            raise Problem("\n" + "\n".join(problems))
        manual = Manual(version())
        for name in manual.chapters:
            manual.page(name)
        manual.one_file()
        print(f"{len(manual.chapters)} chapters, {len(manual.links)} links and {len(manual.pictures)} pictures are good.")
    elif len(sys.argv) == 2 and not sys.argv[1].startswith("-"):
        Manual(version()).write(Path(sys.argv[1]))
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    try:
        main()
    except Problem as problem:
        raise SystemExit(f"manual: {problem}")
