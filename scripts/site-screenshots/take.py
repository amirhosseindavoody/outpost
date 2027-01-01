#!/usr/bin/env python3
"""Takes the pictures in site/screenshots from the real desktop app.

    scripts/site-screenshots/take.py OUT                  # all of them
    scripts/site-screenshots/take.py OUT palette ports-block   # only these; the scenes still all run

It needs what the intro video's recorder needs (docs/intro-video.md) and an X
display of at least 1400x900 in $DISPLAY. Look at every picture before you
commit it.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "intro-video")]
WORK = Path(os.environ.setdefault("DBG_WORK", str(Path(tempfile.gettempdir()) / "outpost-intro-video")))
os.environ.setdefault("DISPLAY", ":99")
os.environ.setdefault("DBG_START_MINUTES", "35")

import harbour  # noqa: E402
from desktop import TOOLS, App, run  # noqa: E402

# Steps that several pictures share, for the code that runs inside the app.
HELPERS = """
  const command = async (name: string) => {
    await app.press("id:top-command-trigger");
    await app.waitFor("id:palette-query");
    await app.type("id:palette-query", name);
    await app.wait(300);
    await app.keyboard.press("Enter");
    await app.wait(500);
  };
  const file = async (path: string) => {
    if (!app.shows("id:explorer-tree")) await app.press("id:tab-explorer");
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (!app.shows(`id:entry-${parts.slice(0, i + 1).join("/")}`)) await app.press(`id:entry-${parts.slice(0, i).join("/")}`);
      await app.waitFor(`id:entry-${parts.slice(0, i + 1).join("/")}`);
    }
    await app.press(`id:entry-${path}`);
    await app.wait(1500);
  };
  // Nothing tells the explorer and Git about files that change on disk.
  const refresh = async () => {
    await app.press("id:tab-source-control");
    await app.press("id:sc-refresh");
    await app.wait(1500);
    await app.press("id:tab-explorer");
    await app.press("id:explorer-view-options");
    await app.chooseMenuItem("Refresh");
    await app.wait(1000);
  };
  const ask = async (words: string) => {
    await app.type("id:agent-follow-up", words);
    await app.press("id:agent-send");
  };
"""


class Studio:
    def __init__(self, out, only):
        self.out, self.only = out, only
        self.project = harbour.make(WORK)
        with open(WORK / "start.log", "a") as log:
            subprocess.run([TOOLS / "app.sh", "start", self.project], stdout=log, stderr=log, check=True)
        self.app = App(WORK)
        self.rest()

    def do(self, body, timeout=60):
        return self.app.ask(HELPERS + body, timeout)

    def rest(self):
        """Puts the pointer where it hovers nothing: outside the window."""
        run("xdotool", "mousemove", 1439, 899)

    def size(self, width, height):
        run("xdotool", "windowsize", self.app.window()[0], width, height)
        time.sleep(1.5)

    def shot(self, name):
        if self.only and name not in self.only:
            return
        time.sleep(1)
        run("import", "-window", self.app.window()[0], "-strip", self.out / f"{name}.png")
        print(name, flush=True)


def window(s):
    s.do("""await app.waitFor("id:entry-README.md", { timeout: 60_000 });
        await app.press("id:status-trust"); await app.chooseMenuItem("Trust workspace"); await app.wait(1500);
        await file("tides.py"); await app.press("id:new-terminal");
        await app.waitUntil(() => says("harbour $"), { timeout: 30_000 });""")
    s.app.keys.type("git log --oneline -3 && python3 main.py\n", 20)
    s.app.wait_text("Best: 09:00")
    time.sleep(20)  # the language servers start
    s.shot("ui-window")


def source_control(s):
    s.do('await app.press("id:tab-source-control"); await app.waitFor("id:source-control-panel"); await app.wait(2500);')
    s.shot("sidebar-source-control")
    s.do('await app.press("id:tab-explorer");')


def palette(s):
    s.do('await app.press("id:top-command-trigger"); await app.waitFor("id:palette-query");'
         'await app.type("id:palette-query", "terminal");')
    s.shot("palette")
    s.do('await app.keyboard.press("Escape");')


def viewers(s):
    s.do('await app.press("id:toggle-panel"); await file("data/readings.csv");')
    s.shot("viewer-table")
    s.do("""await file("data/charts.zip");
        for (const folder of ["basin", "channel", "soundings"]) await app.press(`id:archive-viewer >> text:${folder}`);
        await app.wait(500);""")
    s.shot("viewer-archive")
    s.do('await file("data/watch.note"); await app.waitUntil(() => says("3 notes"), { timeout: 20_000 });')
    s.shot("package-notes-board")


def settings(s):
    s.do('await command("Close all tabs"); await file("report.py"); await app.press("id:open-settings");'
         'await app.waitFor("id:editor-tab-block:settings"); await app.press("id:settings-category-packages");'
         'await app.wait(1500);')
    s.shot("settings-packages")
    s.do('await app.press("id:settings-category-editor");'
         'await app.dragAndHold("id:editor-tab-block:settings", { x: 560, y: 300 }); await app.drop();')
    s.shot("dock-split")


def agents(s):
    # Without the list of workspaces there is room for a session's side column.
    s.do("""await command("Close all tabs"); await app.press("id:toggle-second-sidebar"); await app.press("id:tab-agents");
        await app.waitFor("id:agent-new-session", { timeout: 20_000 }); await app.press("id:agent-new-session");
        await app.type("id:agent-prompt", "Cover highest() with tests"); await app.press("id:agent-start");
        await app.waitUntil(() => says("python3 -m unittest"), { timeout: 40_000 });""")
    s.shot("agent-conversation")
    s.do('await app.press("id:agent-tab-changes"); await app.waitFor("id:agent-change-docs/notes.md");')
    s.shot("agent-changes")
    s.do("""await app.press("id:agent-tab-changes"); await app.press("id:agent-attach"); await app.chooseMenuItem("Side question");
        await ask("What does highest() do on an empty day?");
        await app.waitUntil(() => says("nothing to choose from"), { timeout: 30_000 });""")
    s.shot("agent-side-question")
    s.do("""await app.press("id:agent-side-close"); await app.press("id:agent-session-more");
        await app.chooseMenuItem("Fork conversation");
        await app.waitFor("id:agent-breadcrumb", { timeout: 20_000 }); await ask("Run the tests");
        await app.waitFor("id:agent-permission-option-allow-once", { timeout: 30_000 });""")
    s.shot("agent-permission")
    s.do("""await app.press("id:agent-permission-option-allow-once");
        await app.waitUntil(() => says("Both tests pass"), { timeout: 30_000 });""")
    s.shot("agent-fork-tree")
    s.do('await app.press("id:toggle-second-sidebar"); await refresh(); await app.waitFor("id:entry-test_tides.py");'
         'await file("docs/notes.md"); await file("tides.py");')
    s.shot("explorer-agent-marks")


def ports(s):
    s.do('await app.press("id:toggle-panel"); await app.wait(800);')
    x, y, width, height = s.app.box("id:terminal-dock")
    s.app.mouse.glide(round(x + width / 2), round(y + height * 0.7))
    s.app.mouse.click()
    s.rest()
    s.app.keys.type("clear\n", 20)
    time.sleep(1)
    s.app.keys.type("python3 -m http.server 8000\n", 20)
    s.do('await app.waitFor("id:status-ports", { timeout: 60_000 }); await app.press("id:status-ports");'
         'await app.waitFor("id:port-8000");')
    s.shot("ports-block")


def language_servers(s):
    report = s.project / "report.py"
    report.write_text(harbour.REPORT_WITH_PROBLEMS)
    s.size(1400, 900)
    s.do('await command("Close all tabs"); await refresh(); await file("report.py"); await app.wait(6000);'
         'await app.press("id:status-problems"); await app.waitFor("id:problems-panel");')
    s.shot("lsp-lint")
    s.do('await app.press("id:close-problems");')
    # The word "highest" in line 12; a line is 20 px high.
    x, y, _, _ = s.app.box("id:file-view")
    s.app.mouse.glide(x + 218, round(y + 11.5 * 20))
    s.app.wait_for("id:lsp-hover")
    s.shot("lsp-hover")
    s.rest()
    s.size(1200, 760)
    s.do('await command("Close all tabs");')
    report.write_text(harbour.REPORT)
    # The servers read the mended file, so that the later pictures count no problems.
    s.do('await refresh(); await file("report.py"); await app.wait(5000);')


SCENES = [window, source_control, palette, viewers, settings, language_servers, agents, ports]


def main():
    out, only = Path(sys.argv[1]).resolve(), sys.argv[2:]
    out.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    try:
        studio = Studio(out, only)
        for scene in SCENES:
            scene(studio)
    finally:
        subprocess.run([TOOLS / "app.sh", "stop"], capture_output=True)


if __name__ == "__main__":
    main()
