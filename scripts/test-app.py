#!/usr/bin/env python3
"""Runs the app's tests side by side, which takes minutes less than `nsh test`.

    python3 scripts/test-app.py [PARTS]

App.test.tsx starts the whole app for each of its tests, and most of a test is
waiting. So its tests go to PARTS runs of their own (8), next to one run for
every other file. Fails when a test fails, or when one of them did not run.
"""

import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

root = Path(__file__).resolve().parent.parent
parts = int(sys.argv[1]) if len(sys.argv) > 1 else 8
big = "App.test.tsx"
names = [
    double or template
    for double, template in re.findall(
        r'^test\(\s*(?:"((?:[^"\\]|\\.)*)"|`([^`$]*)`)', (root / big).read_text(), re.M
    )
]
written = len(re.findall(r"^test\(", (root / big).read_text(), re.M))
if len(names) != written:
    sys.exit(f"{big} has {written} tests, but this script reads the names of {len(names)}.")
names = [name.replace('\\"', '"') for name in names]
found = subprocess.run(
    ["git", "ls-files", "--cached", "--others", "--exclude-standard", "*.test.ts", "*.test.tsx"],
    cwd=root, check=True, capture_output=True, text=True,
).stdout.split("\n")
others = sorted({name for name in found if name and name != big and (root / name).is_file()})

runs = [("the other files", ["nsh", "test", *others])]
for part in range(parts):
    chosen = [word for name in names[part::parts] for word in ("--filter", name)]
    runs.append((f"{big}, part {part + 1}", ["nsh", "test", big, *chosen]))
outputs = tempfile.TemporaryDirectory()
started = []
for title, command in runs:
    output = Path(outputs.name) / f"{len(started)}.txt"
    with output.open("wb") as said_to:
        process = subprocess.Popen(command, cwd=root, stdout=said_to, stderr=subprocess.STDOUT)
    started.append((title, process, output))
    # The first one builds what they all use. Once that is there the others
    # follow one by one: all at once, they slow each other's tests down.
    while len(started) == 1 and process.poll() is None and b"Bundled" not in output.read_bytes():
        time.sleep(0.2)
    time.sleep(2)

failed = False
said = ""
for title, process, output in started:
    process.wait()
    text = output.read_text(encoding="utf-8", errors="replace")
    said += text
    last = next((line for line in reversed(text.splitlines()) if " tests:" in line or " test:" in line), "")
    print(f"{title}: {last.strip() or 'ended early'}", flush=True)
    if process.returncode:
        failed = True
        print(text, flush=True)
missed = [name for name in names if f"› {name} (" not in said]
for name in missed:
    print(f"did not run: {name}")
sys.exit(1 if failed or missed else 0)
