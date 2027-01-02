#!/usr/bin/env python3
"""Measures the Linux window the way a person sees it: from outside, by what is
on the screen.

    scripts/measure-window.py <outpost> [--json out.json] [--check]

Runs on a display of its own (Xvfb), with a home of its own. `<outpost>` is the
command line of a packaged app (bin/outpost of the tar.gz). --check fails when a
number is over its budget. The display has no graphics card, so every frame is
drawn by the processor: a real screen is quicker.
"""

import argparse
import ctypes
import json
import os
import pathlib
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time

# What is measured, its unit, and the most it may be on a CI computer.
BUDGETS = {
    "start": ("Start to a drawn window", "ms", 3000),
    "ready": ("Start to the folder's files on screen", "ms", 4000),
    "memory": ("Memory of the window, a folder open", "MB", 260),
    "memory_100mb": ("Memory of the window, a 100 MB file open too", "MB", 330),
    "open_1gb": ("Opening a 1 GB file", "ms", 3000),
    "key": ("Key press to the letter on screen", "ms", 80),
    "wheel": ("Wheel to the moved text on screen", "ms", 80),
    "visit": ("Another folder, the first visit", "ms", 600),
    "switch": ("Another folder that was visited before", "ms", 200),
    "memory_8": ("Memory of the window, eight folders open", "MB", 500),
}


class Screen:
    """The few X calls this needs, without a package for them."""

    class Image(ctypes.Structure):
        _fields_ = [
            ("width", ctypes.c_int), ("height", ctypes.c_int), ("xoffset", ctypes.c_int),
            ("format", ctypes.c_int), ("data", ctypes.POINTER(ctypes.c_char)),
            ("byte_order", ctypes.c_int), ("bitmap_unit", ctypes.c_int),
            ("bitmap_bit_order", ctypes.c_int), ("bitmap_pad", ctypes.c_int),
            ("depth", ctypes.c_int), ("bytes_per_line", ctypes.c_int),
        ]

    def __init__(self, name):
        self.x = ctypes.CDLL("libX11.so.6")
        self.test = ctypes.CDLL("libXtst.so.6")
        self.x.XOpenDisplay.restype = ctypes.c_void_p
        self.x.XDefaultRootWindow.restype = ctypes.c_ulong
        self.x.XGetImage.restype = ctypes.POINTER(self.Image)
        self.x.XStringToKeysym.restype = ctypes.c_ulong
        self.display = ctypes.c_void_p(self.x.XOpenDisplay(name.encode()))
        if not self.display:
            raise SystemExit(f"cannot open the display {name}")
        self.root = ctypes.c_ulong(self.x.XDefaultRootWindow(self.display))

    def grab(self, x, y, width, height):
        image = self.x.XGetImage(self.display, self.root, x, y, width, height, ctypes.c_ulong(0xFFFFFFFF), 2)
        found = ctypes.string_at(image.contents.data, image.contents.bytes_per_line * height)
        self.x.XDestroyImage(image)
        return found

    def move(self, x, y):
        self.test.XTestFakeMotionEvent(self.display, -1, x, y, ctypes.c_ulong(0))
        self.x.XFlush(self.display)

    def button(self, number):
        for down in (1, 0):
            self.test.XTestFakeButtonEvent(self.display, number, down, ctypes.c_ulong(0))
        self.x.XFlush(self.display)

    def key(self, *names):
        """Presses the last of `names` while the others are down."""
        codes = [self.x.XKeysymToKeycode(self.display, ctypes.c_ulong(self.x.XStringToKeysym(name.encode()))) for name in names]
        for down in (1, 0):
            for code in codes if down else reversed(codes):
                self.test.XTestFakeKeyEvent(self.display, code, down, ctypes.c_ulong(0))
        self.x.XFlush(self.display)

    def changed(self, place, before, timeout=10):
        """Milliseconds until the pixels of `place` differ from `before`."""
        start = time.perf_counter()
        while time.perf_counter() - start < timeout:
            if self.grab(*place) != before:
                return (time.perf_counter() - start) * 1000
        raise SystemExit(f"nothing changed at {place} in {timeout} s")

    def settled(self, place, quiet=0.4, timeout=20):
        """Waits until the pixels of `place` stay the same for `quiet` seconds."""
        start = last = time.perf_counter()
        before = self.grab(*place)
        while time.perf_counter() - last < quiet:
            if time.perf_counter() - start > timeout:
                raise SystemExit(f"{place} does not settle")
            time.sleep(0.02)
            now = self.grab(*place)
            if now != before:
                before, last = now, time.perf_counter()
        return before


def memory(pid):
    """The process's own share of the memory in use, in MB."""
    text = pathlib.Path(f"/proc/{pid}/smaps_rollup").read_text()
    return next(int(line.split()[1]) for line in text.splitlines() if line.startswith("Pss:")) / 1024


def window_process(root):
    """The window among the processes that `root` started."""
    children = {}
    for entry in pathlib.Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                fields = (entry / "stat").read_text().rsplit(")", 1)[1].split()
                children.setdefault(int(fields[1]), []).append(int(entry.name))
            except OSError:
                pass
    pending = [root]
    while pending:
        pid = pending.pop()
        if os.path.realpath(f"/proc/{pid}/exe").endswith("window/outpost"):
            return pid
        pending += children.get(pid, [])
    raise SystemExit("the window's process is gone")


def main():
    options = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    options.add_argument("outpost")
    options.add_argument("--json")
    options.add_argument("--check", action="store_true")
    options.add_argument("--picture", help="save what the screen shows at the end here (needs ImageMagick)")
    given = options.parse_args()

    home = pathlib.Path(tempfile.mkdtemp(prefix="outpost-measure-"))
    folder = home / "project"
    (folder / "src").mkdir(parents=True)
    for index in range(20):
        (folder / f"file{index:02}.rs").write_text("fn main() {}\n" * 40)
    (folder / "typing.txt").write_text("line of text\n" * 3000)
    line = b"2026-12-29 12:00:00 INFO request served in 12 ms, 200 OK, user 4711, path /a/b/c\n"
    with open(folder / "a100.log", "wb") as file:
        file.write(line * (100_000_000 // len(line)))
    with open(folder / "a1000.log", "wb") as file:
        for _ in range(10):
            file.write(line * (100_000_000 // len(line)))
    # Seven more folders in the list of workspaces, whose files have names of their own.
    folders = [folder]
    for number in range(1, 8):
        folders.append(home / f"folder{number}")
        folders[-1].mkdir()
        for index in range(5 + number):
            (folders[-1] / f"{'abcdefg'[number - 1] * 12}{index}.rs").write_text("fn main() {}\n" * 40)
    (home / ".local/state/outpost").mkdir(parents=True)
    (home / ".local/state/outpost/state.json").write_text(json.dumps({"workspaceRail": [{"name": path.name, "target": str(path)} for path in folders]}))
    (home / ".config/outpost").mkdir(parents=True)
    (home / ".config/outpost/client.json").write_text(json.dumps({"welcomed": True, "updates": {"check": False}}))
    (home / "run").mkdir(mode=0o700)
    name = ":87"
    env = {key: value for key, value in os.environ.items() if not key.startswith(("XDG_", "OUTPOST_"))}
    env |= {"HOME": str(home), "XDG_RUNTIME_DIR": str(home / "run"), "DISPLAY": name, "GTK_A11Y": "none", "GSK_RENDERER": "cairo"}

    server = subprocess.Popen(["Xvfb", name, "-screen", "0", "1200x800x24"], stderr=subprocess.DEVNULL)
    results = {}
    app = None
    try:
        time.sleep(1)
        screen = Screen(name)
        everything = (0, 0, 1200, 800)

        def start():
            empty = screen.settled(everything, quiet=0.3)
            began = time.perf_counter()
            process = subprocess.Popen(["dbus-run-session", "--", given.outpost, str(folder)], env=env,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            screen.changed(everything, empty, timeout=60)
            drawn = (time.perf_counter() - began) * 1000
            # The files show below the explorer's title, in one go.
            place = (90, 120, 150, 300)
            while len(set(screen.grab(*place))) < 12:
                if time.perf_counter() - began > 60:
                    raise SystemExit("no files showed")
            return process, drawn, (time.perf_counter() - began) * 1000

        def stop(process):
            os.killpg(process.pid, signal.SIGTERM)
            process.wait()
            time.sleep(1)

        # The first start reads the programs from the disk and starts the daemon.
        starts = []
        for turn in range(4):
            app, drawn, ready = start()
            time.sleep(2)
            if turn:
                starts.append((drawn, ready))
            if turn < 3:
                stop(app)
        results["start"] = statistics.median(drawn for drawn, _ in starts)
        results["ready"] = statistics.median(ready for _, ready in starts)
        window = window_process(app.pid)
        results["memory"] = memory(window)

        text = (360, 80, 780, 500)

        def show(path):
            before = screen.settled(text)
            began = time.perf_counter()
            subprocess.run([given.outpost, "open", str(folder / path)], env=env, check=True, stdout=subprocess.DEVNULL)
            screen.changed(text, before, timeout=60)
            took = (time.perf_counter() - began) * 1000
            screen.settled(text)
            return took

        results["open_1gb"] = show("a1000.log")
        show("a100.log")
        results["memory_100mb"] = memory(window)

        show("typing.txt")
        screen.move(600, 300)
        screen.button(1)
        time.sleep(0.6)
        # The caret blinks, so a letter counts once text beside it changed: each
        # one lands on a line of its own part of the screen.
        keys = []
        for index in range(40):
            before = screen.settled(text, quiet=0.05, timeout=3) if index % 8 == 0 else screen.grab(*text)
            time.sleep(0.03)
            before = screen.grab(*text)
            screen.key("abcdefgh"[index % 8])
            keys.append(screen.changed(text, before))
            time.sleep(0.05)
        results["key"] = statistics.median(keys)
        screen.move(700, 400)
        time.sleep(0.5)
        wheels = []
        for index in range(40):
            before = screen.grab(*text)
            screen.button(5 if index % 20 < 10 else 4)
            wheels.append(screen.changed(text, before))
            time.sleep(0.25)
        results["wheel"] = statistics.median(wheels)

        files = (90, 120, 150, 300)

        def next_folder():
            before = screen.settled(files)
            screen.key("Control_L", "Alt_L", "Next")
            return screen.changed(files, before)

        results["visit"] = statistics.median([next_folder() for _ in folders[1:]])
        next_folder()
        results["switch"] = statistics.median([next_folder() for _ in range(2 * len(folders))])
        time.sleep(1)
        results["memory_8"] = memory(window)
        if given.picture:
            subprocess.run(["import", "-display", name, "-window", "root", given.picture], check=False)
    finally:
        if app and app.poll() is None:
            os.killpg(app.pid, signal.SIGTERM)
        subprocess.run(["pkill", "-f", f"^{os.path.dirname(os.path.realpath(given.outpost))}/outpostd --socket"], check=False)
        server.terminate()
        shutil.rmtree(home, ignore_errors=True)

    over = []
    for key, value in results.items():
        title, unit, budget = BUDGETS[key]
        shown = f"{value:.1f}" if value < 20 else f"{value:.0f}"
        print(f"{title:<48} {shown:>7} {unit:<3} (at most {budget})")
        if value > budget:
            over.append(title)
    if given.json:
        pathlib.Path(given.json).write_text(json.dumps(results, indent=2) + "\n")
    if given.check and over:
        sys.exit("Over budget: " + ", ".join(over))


if __name__ == "__main__":
    main()
