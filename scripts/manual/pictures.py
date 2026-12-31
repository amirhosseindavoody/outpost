#!/usr/bin/env python3
"""Takes the pictures in docs/manual/images from the real desktop app.

    scripts/manual/pictures.py OUT             # all of them
    scripts/manual/pictures.py OUT search git  # only these scenes
    scripts/manual/pictures.py OUT --keep git  # on the app that an earlier run with --keep left open

It needs what scripts/site-screenshots/take.py needs, and python-docx, openpyxl,
LibreOffice, poppler, cwebp, openbox, xterm and xfce4-notifyd. The X display must
be 2600x1800 or larger, because the app runs at twice its size. Look at every
picture before you commit it.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "site-screenshots"), str(HERE.parent / "intro-video")]
WORK = Path(os.environ.setdefault("DBG_WORK", str(Path(tempfile.gettempdir()) / "outpost-manual")))
os.environ.setdefault("DISPLAY", ":98")
os.environ.setdefault("DBG_START_MINUTES", "35")
os.environ["GDK_SCALE"] = "2"

import quay  # noqa: E402
import take  # noqa: E402
from desktop import TOOLS, App, run  # noqa: E402

SCALE, SCREEN = 2, (2600, 1800)


class Camera:
    def __init__(self, out, keep):
        self.out, self.project = out, WORK / "harbour"
        if not (keep and (WORK / "running").exists()):
            self.project = quay.make(WORK)
            with open(WORK / "start.log", "a") as log:
                subprocess.run([TOOLS / "app.sh", "start", self.project], stdout=log, stderr=log, check=True)
            (WORK / "running").touch()
        self.app = App(WORK)
        self.size(1120, 720)

    def do(self, body, timeout=60):
        return self.app.ask(take.HELPERS + body, timeout)

    def size(self, width, height):
        """Sets the size of the window, in the app's own pixels."""
        window = self.app.window()[0]
        run("xdotool", "windowsize", window, width * SCALE, height * SCALE)
        # At the bottom of the screen, the menus of the status bar open above it.
        run("xdotool", "windowmove", window, 0, SCREEN[1] - height * SCALE)
        run("xdotool", "mousemove", 2599, 1799)
        time.sleep(1.2)

    def point(self, selector, dx=0.5, dy=0.5):
        """Puts the real pointer on an element."""
        place = self.app.ask(f"await app.waitFor({json.dumps(selector)}); return app.layout({json.dumps(selector)});")
        _, x, y = self.app.window()
        run("xdotool", "mousemove", round(x + (place["x"] + place["width"] * dx) * SCALE),
            round(y + (place["y"] + place["height"] * dy) * SCALE))
        time.sleep(0.8)

    def away(self):
        run("xdotool", "mousemove", 2599, 1799)
        time.sleep(0.3)

    def restart(self, **settings):
        """Starts the app again, with these settings changed in client.json."""
        file = WORK / "home" / "config" / "outpost" / "client.json"
        file.write_text(json.dumps({**json.loads(file.read_text()), **settings}))
        run(TOOLS / "app.sh", "stop")
        run(TOOLS / "app.sh", "start", self.project)
        self.app = App(WORK)
        self.size(1120, 720)

    def cli(self, *arguments):
        """Runs the outpost command on the project, as a terminal in outpost does."""
        home = WORK / "home"
        done = subprocess.run([TOOLS.parent.parent / "target" / "debug" / "outpost", *arguments], cwd=self.project,
                              capture_output=True, text=True, check=True, timeout=60,
                              env={**os.environ, "OUTPOST_ROOT": str(self.project), "XDG_CONFIG_HOME": str(home / "config"),
                                   "XDG_STATE_HOME": str(home / "state"), "XDG_CACHE_HOME": str(home / "cache"),
                                   "XDG_DATA_HOME": str(home / "data")})
        return done.stdout

    def terms(self):
        """The ids of the terminals."""
        return [line.split()[0] for line in self.cli("block", "list").splitlines() if line.startswith("terminal:")]

    def term(self, index=0):
        return self.terms()[index]

    def send(self, terminal, line, wait=1.5):
        self.cli("block", "send", terminal, line, "--submit")
        time.sleep(wait)

    def goto(self, path, line, column):
        """Opens a file and puts the cursor there."""
        self.cli("block", "call", f"editor:{path}", "goto", json.dumps({"line": line, "column": column}))
        # A real click gives the text the focus that real keys need.
        self.point("id:file-view", 0.8, 0.5)
        run("xdotool", "windowfocus", self.app.window()[0])
        run("xdotool", "click", 1)
        time.sleep(0.5)
        self.away()
        self.cli("block", "call", f"editor:{path}", "goto", json.dumps({"line": line, "column": column}))
        time.sleep(0.5)

    def type(self, text):
        """Types with real keys, so that the app does all that it does for a person."""
        window = self.app.window()[0]
        run("xdotool", "windowfocus", window)
        run("xdotool", "type", "--delay", 60, "--", text)

    def fill(self, selector, text):
        """Puts `text` in a box in place of what it holds."""
        self.point(selector)
        run("xdotool", "windowfocus", self.app.window()[0])
        run("xdotool", "click", 1)
        self.away()
        self.key("ctrl+a")
        self.type(text)

    def key(self, *keys):
        """Presses real keys, such as ctrl+f, in what has the focus."""
        run("xdotool", "windowfocus", self.app.window()[0])
        run("xdotool", "key", "--delay", 80, *keys)
        time.sleep(0.6)

    def hover(self, word, line, hints):
        """Rests the real pointer on a word of the open file until its description shows.
        `hints` is the width of the hints before it, in letters."""
        text = self.do('return app.layout("id:file-view");')
        lines = json.loads(self.cli("block", "call", "editor:report.py", "text"))
        lines = lines["text"] if isinstance(lines, dict) else lines
        column = lines.split("\n")[line - 1].index(word) + 2 + hints
        _, x, y = self.app.window()
        run("xdotool", "mousemove", round(x + (text["x"] + 52 + column * 7.8) * SCALE), round(y + (text["y"] + (line - 0.5) * 20) * SCALE))
        self.app.wait_for("id:lsp-hover")

    def shot(self, name, *areas, pad=0, box=None, tall=None):
        """A picture of the window, or of the part that holds `areas` (selectors) or `box`
        (x, y, width, height in the app's pixels, negative from the right or bottom).
        A box may go past the right side of the window, where a menu does. `tall` cuts the picture off below that height."""
        time.sleep(0.7)
        _, x, y = self.app.window()
        whole = self.app.ask('return { width: 0, ...app.layout("id:status-bar") };')
        width, height = whole["width"], whole["y"] + whole["height"]
        left, top, right, bottom = 0, 0, width, height
        if areas:
            places = self.app.ask(f"return {json.dumps(areas)}.map((area) => app.layout(area));")
            if not all(places):
                raise RuntimeError(f"{name}: no place for {[a for a, p in zip(areas, places) if not p]}")
            left = max(0, min(p["x"] for p in places) - pad)
            top = max(0, min(p["y"] for p in places) - pad)
            right = min(width, max(p["x"] + p["width"] for p in places) + pad)
            bottom = min(height, max(p["y"] + p["height"] for p in places) + pad)
        if box:
            left, top = (box[0] if box[0] >= 0 else width + box[0]), (box[1] if box[1] >= 0 else height + box[1])
            right, bottom = left + box[2], min(height, top + box[3])
        if tall:
            bottom = min(bottom, top + tall)
        crop = f"{round((right - left) * SCALE)}x{round((bottom - top) * SCALE)}+{round(x + left * SCALE)}+{round(y + top * SCALE)}"
        png = WORK / f"{name}.png"
        run("import", "-window", "root", "-crop", crop, "+repage", "-strip", png)
        run("cwebp", "-quiet", "-lossless", "-z", "9", png, "-o", self.out / f"{name}.webp")
        print(name, flush=True)

    def notification(self, name, session, words):
        """The notification that comes when the agent of `session` asks for permission while another window
        has the keyboard. xfce4-notifyd draws it."""
        # Only a window manager tells the app that it is no longer in front.
        manager = subprocess.Popen(["openbox"], stderr=subprocess.DEVNULL)
        time.sleep(1)
        other = subprocess.Popen(["xterm", "-geometry", "20x4+0+0"], stderr=subprocess.DEVNULL)
        try:
            run("xdotool", "search", "--sync", "--onlyvisible", "--class", "xterm", "windowactivate", "--sync")
            time.sleep(0.5)
            # Not with a press in the app, which would bring its window forward.
            agent = next(line.split()[0] for line in self.cli("block", "list").splitlines() if line.endswith(session))
            self.cli("block", "call", agent, "prompt", json.dumps({"text": words}))
            window = subprocess.run(["xdotool", "search", "--sync", "--onlyvisible", "--class", "xfce4-notifyd"],
                                    check=True, capture_output=True, text=True, timeout=60).stdout.split()[0]
            time.sleep(1.5)
            png = WORK / f"{name}.png"
            run("import", "-window", window, "-strip", png)
            run("cwebp", "-quiet", "-lossless", "-z", "9", png, "-o", self.out / f"{name}.webp")
            print(name, flush=True)
        finally:
            other.terminate()
            manager.terminate()
            self.size(1120, 720)

    def numbers(self, name, marks):
        """The last picture of the window with a number on each part."""
        places = self.app.ask(f"return {json.dumps([mark[0] for mark in marks])}.map((mark) => app.layout(mark));")
        draw = []
        for place, (_, number, across) in zip(places, marks):
            x = (place["x"] + place["width"] * across) * SCALE
            y = (place["y"] + min(place["height"] / 2, 190)) * SCALE
            draw += ["-fill", "#416fd2", "-stroke", "white", "-strokewidth", "3", "-draw", f"circle {x},{y} {x + 26},{y}",
                     "-stroke", "none", "-fill", "white", "-draw", f"text {x - 9.5},{y + 12} '{number}'"]
        png = WORK / f"{name}.png"
        run("convert", WORK / "window.png", "-font", "DejaVu-Sans-Bold", "-pointsize", "33", *draw, png)
        run("cwebp", "-quiet", "-lossless", "-z", "9", png, "-o", self.out / f"{name}.webp")
        print(name, flush=True)


from scenes import SCENES  # noqa: E402


def main():
    keep = "--keep" in sys.argv
    out, *only = [argument for argument in sys.argv[1:] if argument != "--keep"]
    out = Path(out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    if not keep:
        (WORK / "running").unlink(missing_ok=True)
    try:
        camera = Camera(out, keep)
        run("xsetroot", "-solid", "#f2f2f5")  # what shows behind a menu that is wider than the window
        for name, scene in SCENES.items():
            if not only or name in only:
                scene(camera)
    finally:
        if not keep:
            subprocess.run([TOOLS / "app.sh", "stop"], capture_output=True)
            (WORK / "running").unlink(missing_ok=True)


if __name__ == "__main__":
    main()
