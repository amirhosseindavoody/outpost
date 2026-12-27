"""A pointer, a keyboard and eyes for the outpost window on an X display.

The pointer and keys are real X input from xdotool, so the video shows what a
person would see. Where things are comes from the running app itself: `App.find`
asks it for the place of an element by its test ID, so a moved button does not
break the recording, only a removed or renamed one does.
"""

import json
import math
import os
import random
import re
import subprocess
import time
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent / "linux-debug"


class SceneError(Exception):
    pass


def run(*command, check=True, **options):
    done = subprocess.run([str(part) for part in command], capture_output=True, text=True, **options)
    if check and done.returncode != 0:
        raise SceneError(f"{' '.join(map(str, command))} failed: {(done.stdout + done.stderr)[-2000:]}")
    return done.stdout


def pause(seconds):
    time.sleep(seconds)


class Mouse:
    def __init__(self):
        self.random = random.Random(7)  # the same small curves in every take

    def at(self):
        x, y = re.findall(r"^[XY]=(\d+)$", run("xdotool", "getmouselocation", "--shell"), re.M)[:2]
        return int(x), int(y)

    def glide(self, x, y):
        """Moves there along a gentle arc, slower at both ends, like a hand."""
        x0, y0 = self.at()
        distance = math.hypot(x - x0, y - y0)
        if distance < 2:
            return
        seconds = min(1.0, 0.28 + distance / 1500)
        bend = self.random.uniform(-0.16, 0.16)
        px = (x0 + x) / 2 - (y - y0) * bend
        py = (y0 + y) / 2 + (x - x0) * bend
        start = time.monotonic()
        while True:
            t = min(1.0, (time.monotonic() - start) / seconds)
            e = t * t * (3 - 2 * t)
            nx = (1 - e) ** 2 * x0 + 2 * (1 - e) * e * px + e * e * x
            ny = (1 - e) ** 2 * y0 + 2 * (1 - e) * e * py + e * e * y
            subprocess.run(["xdotool", "mousemove", str(round(nx)), str(round(ny))], check=True)
            if t >= 1:
                return
            time.sleep(0.012)

    def click(self, button=1):
        pause(0.15)
        run("xdotool", "click", button)
        pause(0.25)


class Keyboard:
    def type(self, text, delay=80):
        for index, line in enumerate(text.split("\n")):
            if index:
                self.press("Return")
            if line:
                run("xdotool", "type", "--delay", delay, "--", line)

    def press(self, *keys):
        for key in keys:
            run("xdotool", "key", key)
            pause(0.12)


class App:
    """The running outpost window."""

    def __init__(self, work):
        self.work = Path(work)
        self.mouse = Mouse()
        self.keys = Keyboard()
        self.queries = 0

    def ask(self, body, timeout=60):
        """Runs `body`, the inside of an async function, against the running
        app and returns what it returns."""
        self.queries += 1
        file = self.work / f"query-{self.queries}.tsx"
        file.write_text(
            'import { open, test } from "nsh/test";\n'
            f'test("query {self.queries}", async () => {{\n'
            '  const app = await open("../../App.tsx");\n'
            "  const says = (words: string) => app.texts().some((text) => text.includes(words));\n"
            f"  const result = await (async () => {{ {body} }})();\n"
            '  console.log("RESULT " + JSON.stringify(result ?? null));\n'
            f"}}, {timeout * 1000});\n"
        )
        try:
            done = subprocess.run([TOOLS / "app.sh", "drive", file], capture_output=True, text=True,
                                  timeout=timeout + 30)
        except subprocess.TimeoutExpired as error:
            raise SceneError(f"no answer to: {body}") from error
        finally:
            file.unlink()
        found = re.findall(r"RESULT (.*)$", done.stdout + done.stderr, re.M)
        if not found:
            raise SceneError(f"{body}\n{(done.stdout + done.stderr)[-1500:]}")
        return json.loads(found[-1])

    def window(self):
        """The window's id and the place of its top left corner."""
        ids = run("xdotool", "search", "--onlyvisible", "--name", "^outpost$").split()
        info = run("xwininfo", "-id", ids[0])
        x = int(re.search(r"Absolute upper-left X:\s+(-?\d+)", info)[1])
        y = int(re.search(r"Absolute upper-left Y:\s+(-?\d+)", info)[1])
        return ids[0], x, y

    def box(self, selector, timeout=20):
        """Waits for an element and returns its x, y, width and height on the screen."""
        place = self.ask(f"await app.waitFor({json.dumps(selector)}, {{ timeout: {timeout * 1000} }});"
                         f"return app.layout({json.dumps(selector)});", timeout + 10)
        if not place:
            raise SceneError(f"{selector} has no place in the window")
        _, x, y = self.window()
        return place["x"] + x, place["y"] + y, place["width"], place["height"]

    def go(self, selector, timeout=20):
        """Moves the pointer to an element and clicks it."""
        x, y, width, height = self.box(selector, timeout)
        self.mouse.glide(round(x + width / 2), round(y + height / 2))
        self.mouse.click()

    def pick(self, label, separators):
        """Moves the pointer to an item of the open native menu and clicks it.
        `separators` is how many lines the menu draws above the item.

        The app knows the menu's items but not where GTK drew them, so their
        places come from Native Shell's menu style: 28 px an item, 9 px a
        separator, and 5 px of border and padding around them."""
        pause(0.6)
        items = [item["label"] for item in self.ask("return app.menu();") or []]
        own, _, _ = self.window()
        windows = [window for window in run("xdotool", "search", "--onlyvisible", "--class", "outpost").split()
                   if window != own]
        if label not in items or not windows:
            raise SceneError(f"no menu with {label}: {items}")
        info = run("xwininfo", "-id", windows[0])
        x, y, width = (int(re.search(rf"{name}:\s+(-?\d+)", info)[1]) for name in
                       ("Absolute upper-left X", "Absolute upper-left Y", "Width"))
        self.mouse.glide(round(x + width * 0.45), y + 5 + items.index(label) * 28 + separators * 9 + 14)
        pause(0.3)
        self.mouse.click()

    def wait_text(self, words, timeout=20):
        self.ask(f"await app.waitUntil(() => says({json.dumps(words)}), {{ timeout: {timeout * 1000} }});", timeout + 10)

    def wait_for(self, selector, timeout=20):
        self.ask(f"await app.waitFor({json.dumps(selector)}, {{ timeout: {timeout * 1000} }});", timeout + 10)

    def wait_gone(self, selector, timeout=20):
        self.ask(f"await app.waitUntil(() => !app.shows({json.dumps(selector)}), {{ timeout: {timeout * 1000} }});", timeout + 10)

    def shows(self, selector):
        return self.ask(f"return app.shows({json.dumps(selector)});")


def screenshot(path):
    run("import", "-display", os.environ["DISPLAY"], "-window", "root", path)
