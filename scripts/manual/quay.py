"""The harbour project of the website's screenshots, with a file for each chapter of the manual."""

import json
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "site-screenshots"), str(HERE.parent / "intro-video")]
import harbour  # noqa: E402

GUIDE = """# Harbour guide

Read this guide before you go out. The tide table is in [tides.csv](../data/tides.csv).

> [!WARNING]
> The entrance is closed when the wind is more than **30 knots**.

| Boat | Draught | Lowest tide |
| --- | ---: | ---: |
| Petrel | 1.4 m | 1.9 m |
| Heron | 2.1 m | 2.6 m |

- [x] Read the gauge
- [ ] Call the pilot

The tide $h$ at the time $t$ is:

$$
h(t) = h_0 + a \\cos\\left(\\frac{2\\pi t}{12.42}\\right)
$$

```mermaid
flowchart LR
  Gauge --> Table --> Report
  Table --> Alarm
```

## The quay

![The harbour in the morning](harbour.png)
"""

HARBOUR_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">


<rect width="960" height="300" fill="#f7d6ab"/><circle cx="700" cy="230" r="46" fill="#fff3d6"/>
<path d="M0 300 150 190 280 270 420 160 610 300Z" fill="#a98f8b"/><path d="M380 300 560 220 760 280 960 210V300Z" fill="#8f7b80"/>
<rect y="300" width="960" height="240" fill="#4a83a8"/><path d="M620 300h160v14H620z" fill="#fff3d6" opacity=".6"/>
<path d="M0 360h330v22H0z" fill="#5b4a42"/><path d="M40 382h14v90H40zM150 382h14v80h-14zM270 382h14v70h-14z" fill="#463831"/>
<path d="M250 250h34v110h-34z" fill="#f4f1ea"/><path d="M250 280h34v22h-34z" fill="#c4483c"/><path d="M244 236h46v16h-46z" fill="#33393f"/>
<path d="M430 420h170l-26 40H458z" fill="#c4483c"/><path d="M512 420V270l78 134z" fill="#f4f1ea"/><path d="M504 420V292l-52 112z" fill="#e2dccf"/>
<path d="M700 400h110l-18 28H716z" fill="#33566e"/><path d="M752 400v-92l48 82z" fill="#f4f1ea"/>
<g stroke="#8fb9d3" stroke-width="3" opacity=".6"><path d="M360 500h90M640 470h70M820 500h90M560 330h50M80 510h110"/></g></svg>
"""

LOG = (
    "\x1b[1m$ make report\x1b[0m\n"
    "\x1b[36minfo\x1b[0m  read 4 tides from data/tides.csv\n"
    "\x1b[33mwarn\x1b[0m  the gauge at North Pier sent no wind speed\n"
    "\x1b[32mok\x1b[0m    test_picks_the_highest_tide\n"
    "\x1b[32mok\x1b[0m    test_one_reading\n"
    "\x1b[31mfail\x1b[0m  test_empty_day: max() arg is an empty sequence\n"
    "\x1b[1;31m1 of 3 tests failed\x1b[0m\n"
)

COMMANDS = [
    {"id": "report", "title": "Morning report", "command": "python3 report.py"},
    {"id": "serve", "title": "Show the tables", "command": "python3 -m http.server 8000", "cwd": "data"},
]

TOUR = {
    "title": "How the report works",
    "steps": [
        {"file": "tides.py", "line": 17, "description": "`parse` reads the table from the gauge."},
        {"file": "tides.py", "line": 32, "description": "`highest` finds the best tide of the day."},
        {"file": "report.py", "line": 8, "description": "`report` writes the line for the office."},
    ],
}


def convert(*arguments):
    subprocess.run([str(argument) for argument in arguments], check=True, capture_output=True)


def documents(project, work):
    """A Word file, a PDF and a spreadsheet, made with python-docx, openpyxl and LibreOffice."""
    import docx
    import openpyxl

    letter = docx.Document()
    letter.add_heading("Harbour rules", 0)
    letter.add_paragraph("These rules are for all boats in the harbour.")
    letter.add_heading("Speed", 1)
    letter.add_paragraph("The maximum speed is 4 knots.")
    letter.add_heading("The quay", 1)
    for rule in ("Tie the boat to two rings.", "Do not block the stairs.", "Tell the office before you go."):
        letter.add_paragraph(rule, style="List Bullet")
    table = letter.add_table(rows=1, cols=2, style="Table Grid")
    table.rows[0].cells[0].text, table.rows[0].cells[1].text = "Place", "Depth"
    for place, depth in (("North Pier", "4.2 m"), ("South Quay", "2.8 m"), ("Entrance", "6.0 m")):
        cells = table.add_row().cells
        cells[0].text, cells[1].text = place, depth
    letter.save(project / "docs" / "rules.docx")
    convert("soffice", "--headless", "--convert-to", "pdf", "--outdir", project / "docs", project / "docs" / "rules.docx")

    book = openpyxl.Workbook()
    berths = book.active
    berths.title = "Berths"
    berths.append(["Berth", "Boat", "Owner", "Length (m)", "Fee"])
    for row in (["A1", "Petrel", "Ada", 9.5, 120], ["A2", "Heron", "Grace", 14.2, 185],
                ["A3", "Tern", "Edsger", 7.8, 98], ["B1", "Gannet", "Barbara", 11.0, 142]):
        berths.append(row)
    fees = book.create_sheet("Fees")
    fees.append(["Length", "Fee for each metre"])
    fees.append(["Less than 10 m", 12.5])
    book.save(project / "data" / "berths.xlsx")


def make(work):
    """Makes the project and outpost's settings afresh in `work` and returns the project's folder."""
    project = harbour.make(work)

    def write(name, text):
        (project / name).parent.mkdir(parents=True, exist_ok=True)
        (project / name).write_text(text)

    def git(*command, check=True):
        subprocess.run(["git", "-C", project, "-c", "user.name=Ada", "-c", "user.email=ada@example.com",
                        *command], check=check, capture_output=True)

    write("docs/guide.md", GUIDE)
    write("docs/harbour.svg", HARBOUR_SVG)
    convert("convert", "-background", "none", project / "docs" / "harbour.svg", project / "docs" / "harbour.png")
    write("data/build.log", LOG)
    (project / "data" / "gauge.bin").write_bytes(b"GAUGE\x01\x02\x00" + bytes((i * 37 + i // 7) % 256 for i in range(2040)))
    write(".outpost/commands.json", json.dumps(COMMANDS, indent=2) + "\n")
    write(".tours/report.json", json.dumps(TOUR, indent=2) + "\n")
    write("src/theme.css", ":root {\n  --sea: #2d5a7d;\n  --sand: #f6c58f;\n  --buoy: #c4483c;\n}\n\nheader {\n  color: var(--sea);\n}\n")
    documents(project, work)
    git("add", "docs", "data", "src", ".outpost", ".tours")
    git("reset", "-q", "docs/gauge.md")
    git("commit", "-qm", "Add the harbour guide and the rules")
    git("branch", "summer-times")
    spread(project, work)
    return project


# Each commit's author and its age in days, so that the pictures of the history show a history.
AGES = {"Start the harbour tool": ("Ada", 42), "Add the gauge's readings": ("Ada", 35), "Add the spring charts": ("Grace", 30),
        "Keep the watch's notes": ("Grace", 21), "Merge the spring charts": ("Ada", 20), "Report the day's best tide": ("Grace", 6),
        "Add the harbour guide and the rules": ("Ada", 2)}


def spread(project, work):
    """Gives the commits their authors and dates. The files stay as they are."""
    def git(*command, **options):
        return subprocess.run(["git", "-C", project, *command], check=True, capture_output=True, **options).stdout

    lines, now = git("fast-export", "--all").split(b"\n"), int(time.time())
    for index, line in enumerate(lines):
        if line.startswith(b"committer "):
            size = int(lines[index + 1].split()[1])
            message = b"\n".join(lines[index + 2:])[:size].decode().strip()
            who, days = AGES[message]
            stamp = f"{who} <{who.lower()}@example.com> {now - days * 86400 - 3600} +0000".encode()
            lines[index - 1], lines[index] = b"author " + stamp, b"committer " + stamp
    git("fast-import", "--force", "--quiet", input=b"\n".join(lines))
    git("push", "-qf", "origin", "v0.1.0^{commit}:refs/heads/main")


def conflict(project):
    """Leaves a merge that stopped on tides.py, for the picture of the merge bar."""
    git = ["git", "-C", str(project), "-c", "user.name=Ada", "-c", "user.email=ada@example.com"]
    source = project / "tides.py"
    subprocess.run([*git, "stash", "-u"], check=True, capture_output=True)
    subprocess.run([*git, "switch", "-qc", "deep-boats"], check=True, capture_output=True)
    text = source.read_text()
    source.write_text(text.replace("above two metres, when", "above 2.4 metres, when").replace("> 2.0]", "> 2.4]"))
    subprocess.run([*git, "commit", "-qam", "Keep the deep boats in"], check=True, capture_output=True)
    subprocess.run([*git, "switch", "-q", "main"], check=True, capture_output=True)
    source.write_text(text.replace("above two metres, when", "above 2.2 metres, when").replace("> 2.0]", "> 2.2]"))
    subprocess.run([*git, "commit", "-qam", "Use the new limit"], check=True, capture_output=True)
    subprocess.run([*git, "merge", "deep-boats"], capture_output=True)


def after_conflict(project):
    git = ["git", "-C", str(project)]
    subprocess.run([*git, "merge", "--abort"], check=True, capture_output=True)
    subprocess.run([*git, "reset", "-q", "--hard", "HEAD~1"], check=True, capture_output=True)
    subprocess.run([*git, "branch", "-qD", "deep-boats"], check=True, capture_output=True)
    subprocess.run([*git, "stash", "pop"], check=True, capture_output=True)
