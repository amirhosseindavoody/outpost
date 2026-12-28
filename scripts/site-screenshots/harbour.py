"""The harbour project of the intro video, further along: more files, a history and open changes."""

import json
import math
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE.parent / "intro-video"))
import workspace  # noqa: E402

HIGHEST = '''

def highest(tides: list[Tide]) -> Tide:
    """The highest tide of the day."""
    return max(tides, key=lambda tide: tide.height_m)
'''

REPORT = '''"""The morning report for the harbour office."""

from pathlib import Path

import tides


def report(path: Path) -> str:
    """The day's best tide, as one line of text."""
    day = tides.parse(path.read_text())
    best = tides.highest(day)
    return f"{path.stem}: {best.hour:02d}:00, {best.height_m} m"


if __name__ == "__main__":
    print(report(Path("data/tides.csv")))
'''

# report.py in the middle of an edit, with something for each language server.
REPORT_WITH_PROBLEMS = '''"""The morning report for the harbour office."""

import json
from pathlib import Path

import tides


def report(path: Path) -> str:
    """The day's best tide, as one line of text."""
    day = tides.parse(path.read_text())
    best = tides.highest(day)
    height: int = best.height_m
    return f"{path.stem}: {best.hour:02d}:00, {height} m"


if __name__ == "__main__":
    print(report(Path("data/tides.csv")))
'''


def readings():
    """A gauge reading every hour from January to June, with springs and neaps."""
    lines = ["date,time,station,height_m,wind_kn"]
    days = [(month, day) for month, count in enumerate((31, 28, 31, 30, 31, 30), 1) for day in range(1, count + 1)]
    for hour in range(len(days) * 24):
        month, day = days[hour // 24]
        height = 1.6 + math.cos(hour * 2 * math.pi / 12.42) * (0.9 + 0.35 * math.cos(hour * 2 * math.pi / 354))
        wind = 11 + 6 * math.sin(hour / 17) + 3 * math.sin(hour / 5)
        lines.append(f"2026-{month:02d}-{day:02d},{hour % 24:02d}:00,North Pier,{height:.2f},{wind:.0f}")
    return "\n".join(lines) + "\n"


def make(work):
    """Makes the project and outpost's settings afresh in `work` and returns the project's folder."""
    project, config = workspace.make(work), work / "home" / "config" / "outpost"

    def write(name, text):
        (project / name).parent.mkdir(parents=True, exist_ok=True)
        (project / name).write_text(text)

    def git(*command):
        subprocess.run(["git", "-C", project, "-c", "user.name=Demo", "-c", "user.email=demo@example.com",
                        *command], check=True, capture_output=True)

    def commit(message):
        git("add", "-A")
        git("commit", "-qm", message)

    write("data/readings.csv", readings())
    write("data/old-table.txt", "hour height\n3 1.2\n9 2.6\n")
    commit("Add the gauge's readings")
    git("switch", "-qc", "charts")
    with zipfile.ZipFile(project / "data" / "charts.zip", "w", zipfile.ZIP_DEFLATED) as charts:
        for name, text in {
            "README.txt": "Charts of the harbour, surveyed in spring.\n" * 6,
            "basin/north-pier.svg": "<svg/>\n" * 900, "basin/south-quay.svg": "<svg/>\n" * 700,
            "channel/entrance.svg": "<svg/>\n" * 1200, "soundings/spring.csv": "x,y,depth_m\n" * 2400,
        }.items():
            charts.writestr(zipfile.ZipInfo(name, (2026, 5, 4, 9, 0, 0)), text, zipfile.ZIP_DEFLATED)
    commit("Add the spring charts")
    git("switch", "-q", "main")
    for package in ("demo.notes", "demo.format", "demo.tree"):
        shutil.copytree(REPO / "docs" / "examples" / "packages" / package, project / ".outpost" / "packages" / package,
                        ignore=shutil.ignore_patterns("__pycache__"))
    write("data/watch.note", "Check the gauge's battery\nCall the pilot about Friday's 2.6 m tide\nMove the buoy at the south quay\n")
    commit("Keep the watch's notes")
    git("merge", "-q", "--no-ff", "-m", "Merge the spring charts", "charts")
    git("tag", "v0.1.0")
    origin = work / "origin.git"
    shutil.rmtree(origin, ignore_errors=True)
    subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
    git("remote", "add", "origin", origin)
    git("push", "-qu", "origin", "main")
    write("tides.py", workspace.FILES["tides.py"] + HIGHEST)
    write("report.py", REPORT)
    commit("Report the day's best tide")

    write("README.md", workspace.FILES["README.md"] + "\nThe morning report is `python3 report.py`.\n")
    write("docs/gauge.md", "# The gauge\n\nIt sends a reading every hour.\n")
    main = workspace.FILES["main.py"] + 'print(f"Best: {tides.highest(today).hour:02d}:00")\n'
    write("main.py", main)

    (config / "client.json").write_text("{}")
    # The terminal is named after the folder, as most systems' own prompts do it.
    (work / "bashrc").write_text(workspace.SHELL.replace('PS1="', 'PS1="\\[\\e]0;\\W\\a\\]'))
    settings = json.loads((config / "config.json").read_text())
    settings["agents"] = [{"name": "Demo agent", "command": str(HERE / "agent.py")}]
    (config / "config.json").write_text(json.dumps(settings))
    return project
