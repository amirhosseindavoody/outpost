"""The harbour project that the intro video works on, and outpost's settings for it."""

import json
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent

FILES = {
    "tides.py": '''"""Tide tables for the harbour."""

from dataclasses import dataclass


@dataclass
class Tide:
    """One reading from the tide gauge."""

    hour: int
    height_m: float


def parse(text: str) -> list[Tide]:
    """Reads `hour,height` lines from the gauge's table."""
    tides = []
    for line in text.splitlines():
        hour, height = line.split(",")
        tides.append(Tide(int(hour), float(height)))
    return tides


def high_tides(tides: list[Tide]) -> list[Tide]:
    """The tides above two metres, when the boats can go out."""
    return [tide for tide in tides if tide.height_m > 2.0]
''',
    "main.py": '''from pathlib import Path

import tides

today = tides.parse(Path("data/tides.csv").read_text())
for tide in tides.high_tides(today):
    print(f"{tide.hour:02d}:00  {tide.height_m:.1f} m")
''',
    "data/tides.csv": "3,1.2\n9,2.6\n15,0.9\n21,2.4\n",
    "README.md": '''# Harbour tides

Reads the harbour's tide table and says when the boats can go out.

## Run it

    python3 main.py
''',
    "docs/notes.md": "# Notes\n\nThe tide table updates every morning.\n",
    "pyproject.toml": '[project]\nname = "harbour"\nversion = "0.1.0"\nrequires-python = ">=3.10"\n',
    ".gitignore": "__pycache__/\n",
}

# A short prompt, so that the terminal shows the command and not the runner's path.
SHELL = 'PS1="\\[\\e[1;34m\\]\\W\\[\\e[0m\\] \\$ "\n'

SETTINGS = {"appearance": {"uiZoom": 125, "contentZoom": 135}}


def make(work):
    """Makes the project and the settings afresh in `work` and returns the project's folder."""
    project, home = work / "harbour", work / "home"
    # home/cache stays: it holds the built desktop app and the language servers.
    for folder in (project, home / "config", home / "state", home / "data"):
        shutil.rmtree(folder, ignore_errors=True)
    for name, text in FILES.items():
        file = project / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
    git = ["git", "-C", str(project), "-c", "user.name=Demo", "-c", "user.email=demo@example.com"]
    subprocess.run([*git, "-c", "init.defaultBranch=main", "init", "-q"], check=True)
    subprocess.run([*git, "add", "-A"], check=True)
    subprocess.run([*git, "commit", "-qm", "Start the harbour tool"], check=True)

    config = home / "config" / "outpost"
    config.mkdir(parents=True)
    (config / "client.json").write_text(json.dumps(SETTINGS))
    rc = work / "bashrc"
    rc.write_text(SHELL)
    (config / "config.json").write_text(json.dumps({
        "terminal": {"shell": "/bin/bash", "args": ["--rcfile", str(rc)]},
        "agents": [{"name": "Demo agent", "command": "python3", "args": [str(HERE / "demo_agent.py")]}],
    }))
    return project
