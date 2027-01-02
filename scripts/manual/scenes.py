"""The scenes of the manual's pictures, in the order they run. See pictures.py."""

import os
import subprocess
import time

import quay
from desktop import run

# Where the rest of the picture is empty.
TALL = {"log": 230, "hex": 420, "table": 440}
HIDE_TERMINALS = 'if (app.shows("id:terminal-more")) await app.press("id:toggle-panel"); await app.wait(400);'
NOTES_BOARD = 'await app.waitUntil(() => says("3 notes"), { timeout: 20_000 });'


def start(c):
    c.do('await app.waitFor("id:entry-README.md", { timeout: 60_000 }); await app.wait(1500);')
    c.shot("dashboard")
    c.do('await app.press("id:status-trust"); await app.wait(600);')
    c.shot("trust-menu", box=(0, -190, 560, 190))
    c.do('await app.chooseMenuItem("Trust workspace"); await app.wait(2000);')
    c.do('await command("Set up theme"); await app.waitFor("id:welcome"); await app.wait(600);')
    c.shot("first-start", "id:welcome", pad=16)
    c.do('await app.press("id:welcome-start"); await app.wait(500);')


def window(c):
    c.do('await file("tides.py"); await app.press("id:new-terminal"); await app.waitUntil(() => says("harbour $"), { timeout: 30_000 });')
    c.send(c.term(), "python3 main.py")
    time.sleep(20)  # the language servers start
    c.shot("window")
    c.numbers("window-parts", [("id:project-switcher", 1, 1.1), ("id:top-command-trigger", 2, 0.9), ("id:activity-bar", 3, 0.5),
                               ("id:sidebar-panel", 4, 0.75), ("id:file-view", 5, 0.75), ("id:terminal-dock", 6, 0.75), ("id:status-bar", 7, 0.4), ("id:second-sidebar", 8, 0.5)])
    c.shot("status-left", box=(0, -28, 300, 28))
    c.shot("status-right", box=(-470, -28, 470, 28))
    c.do('await app.press("id:project-switcher"); await app.waitFor("id:workspace-rail"); await app.wait(600);')
    c.shot("workspace-menu", box=(0, 0, 460, 400))
    c.do('await app.keyboard.press("Escape");')
    # A real drag that Escape ends, so the views stay where they are.
    c.point("id:view-icon-git")
    run("xdotool", "mousedown", 1)
    run("xdotool", "mousemove_relative", 20, 10)
    c.point("id:view-section-explorer", 0.35, 0.7)
    run("xdotool", "mousemove_relative", 4, 2)
    c.shot("move-view", box=(0, 0, 460, 700))
    c.key("Escape")
    run("xdotool", "mouseup", 1)
    c.away()


def palette(c):
    c.do('await app.press("id:toggle-panel"); await app.press("id:top-command-trigger"); await app.waitFor("id:palette-query");'
         'await app.type("id:palette-query", "split");')
    c.shot("palette", "id:command-palette", pad=16)
    c.do('await app.keyboard.press("Escape"); await app.keyboard.press("mod+p"); await app.waitFor("id:palette-query");'
         'await app.type("id:palette-query", "tide");')
    c.shot("quick-open", "id:command-palette", pad=16)
    c.do('await app.keyboard.press("Escape");')
    c.goto("tides.py", 1, 1)
    c.key("ctrl+shift+o")
    c.do('await app.waitFor("id:palette-query"); await app.wait(1500);')
    c.shot("symbols", "id:command-palette", pad=16)
    c.do('await app.keyboard.press("Escape");')


def tabs(c):
    c.do('await file("report.py"); await app.press("id:open-settings"); await app.waitFor("id:editor-tab-block:settings");'
         'await app.dragAndHold("id:editor-tab-block:settings", { x: 520, y: 260 });')
    c.shot("drop-target")
    c.do('await app.drop(); await app.wait(600);')
    c.shot("split")
    c.do('await command("Close all tabs");')


def find(c):
    c.do('await file("tides.py");')
    c.goto("tides.py", 1, 1)
    c.key("ctrl+f")
    c.do('await app.waitFor("id:find-query"); await app.type("id:find-query", "height");')
    c.shot("find", "id:editor-find-bar", "id:file-view", tall=420)
    c.do('await app.press("id:find-close");')
    c.goto("tides.py", 1, 1)
    c.key("ctrl+shift+h")
    c.do('await app.waitFor("id:find-replace-input");'
         'await app.type("id:find-replace-input", "level"); await app.waitFor("id:query-replace-review"); await app.wait(500);')
    c.shot("replace-review", "id:editor-find-bar", "id:file-view", tall=420)
    c.do('await app.press("id:query-replace-cancel");')
    c.do('await app.keyboard.press("mod+shift+f"); await app.waitFor("id:ws-search-query"); await app.type("id:ws-search-query", "highest");'
         'await app.keyboard.press("Enter"); await app.wait(2000);')
    c.shot("search", box=(0, 0, 720, 520))
    c.do('await app.keyboard.press("mod+shift+r"); await app.waitFor("id:ws-replace-input"); await app.type("id:ws-replace-input", "best_of");'
         'await app.press("id:ws-replace-preview-btn"); await app.wait(2500);')
    c.shot("replace-preview")
    c.do('await app.press("id:ws-replace-cancel"); await app.press("id:ws-replace-toggle"); await app.press("id:tab-explorer");')


def edit(c):
    c.do('await command("Close all tabs"); await file("main.py");')
    c.goto("main.py", 5, 12)
    c.do('for (let i = 0; i < 4; i++) await command("Select next occurrence"); await app.wait(800);')
    c.shot("cursors", "id:file-view", tall=230)
    c.do('await app.keyboard.press("Escape"); await file("src/theme.css");')
    c.goto("src/theme.css", 3, 11)
    c.do('await command("Change the color at the cursor"); await app.waitFor("id:color-panel"); await app.wait(500);')
    c.shot("color", "id:file-view", "id:color-panel", tall=330)
    c.do('await app.keyboard.press("Escape"); await file("tides.py"); await app.press("id:status-encoding"); await app.wait(600);')
    c.shot("encoding", box=(-460, -170, 460, 170))
    c.do('await app.closeMenu();')
    # A program changes the file under an edit that is not saved.
    c.do('await file("docs/notes.md");')
    c.goto("docs/notes.md", 3, 1)
    c.type("Ask the pilot first. ")
    time.sleep(1)
    notes = c.project / "docs" / "notes.md"
    old = notes.read_text()
    notes.write_text("# Notes\n\nThe tide table updates every hour.\n")
    c.do('await app.waitFor("id:file-conflict", { timeout: 15_000 });')
    c.shot("disk-conflict", "id:file-conflict", "id:file-view", tall=170)
    c.do('await app.press("id:reload-file"); await app.wait(800);')
    notes.write_text(old)
    time.sleep(1)


def preview(c):
    c.do('await command("Close all tabs"); await file("docs/guide.md"); await command("Open Markdown preview to the side"); await app.wait(3000);')
    c.shot("markdown")
    c.do('await command("Close all tabs");')
    for name, path in (("table", "data/readings.csv"), ("spreadsheet", "data/berths.xlsx"), ("picture", "docs/harbour.png"),
                       ("pdf", "docs/rules.pdf"), ("word", "docs/rules.docx"), ("log", "data/build.log"), ("hex", "data/gauge.bin")):
        c.do(f'await file("{path}"); await app.wait(1500);')
        c.shot(name, "id:editor-dock", tall=TALL.get(name))
    c.do('await file("data/charts.zip"); for (const folder of ["basin", "channel"]) await app.press(`id:archive-viewer >> text:${folder}`); await app.wait(500);')
    c.shot("archive", "id:editor-dock", tall=290)
    c.do('await command("Close all tabs");')


def explorer(c):
    c.do('if (!app.shows("id:entry-docs/guide.md")) await app.press("id:entry-docs"); await app.waitFor("id:entry-docs/guide.md");'
         'await app.rightClick("id:entry-docs/guide.md"); await app.wait(700);')
    c.shot("explorer-menu", box=(0, 0, 560, 720))
    c.do('await app.closeMenu(); await app.press("id:tab-tours"); await app.waitFor("id:tour-start-0"); await app.press("id:tour-start-0"); await app.wait(1500);')
    c.shot("tour")
    c.do('await app.press("id:tour-stop"); await app.press("id:tab-explorer"); await command("Close all tabs");')


def code(c):
    report = c.project / "report.py"
    good = report.read_text()
    report.write_text(quay.harbour.REPORT_WITH_PROBLEMS)
    c.do('await file("report.py"); await app.wait(6000); await app.press("id:status-problems"); await app.waitFor("id:problems-panel");')
    c.shot("problems", "id:editor-dock", "id:problems-panel")
    c.do('await app.press("id:close-problems");')
    report.write_text(good)
    c.do('await app.wait(3000);')
    c.hover("highest", 11, 6)
    c.shot("hover", "id:editor-dock", tall=360)
    c.away()
    c.goto("report.py", 11, 20)
    c.do('await command("Find references"); await app.waitFor("id:lsp-locations-panel", { timeout: 15_000 }); await app.wait(800);')
    c.shot("references", "id:editor-dock", "id:lsp-locations-panel")
    c.do('await app.keyboard.press("Escape"); await app.press("id:status-lsp"); await app.waitFor("id:lsp-servers-panel"); await app.wait(800);')
    c.shot("language-servers", "id:lsp-servers-panel", pad=8)
    c.do('await app.press("id:close-servers");')
    c.do('await app.press("id:close-locations");')
    c.goto("report.py", 11, 31)
    c.key("Return")
    c.type("best.")
    time.sleep(3)
    c.shot("completion", "id:editor-dock", tall=420)
    c.key("Escape", *["ctrl+z"] * 12)
    c.do('await command("Close all tabs"); if (app.shows("id:close-discard")) await app.press("id:close-discard");')


def git(c):
    c.do('await app.press("id:tab-source-control"); await app.waitFor("id:source-control-panel"); await app.wait(2500);')
    c.shot("source-control", box=(0, 0, 420, 720))
    c.do('await app.press("id:sc-open-changes:file:main.py"); await app.waitFor("id:diff-pane"); await app.press("id:toggle-sidebar"); await app.wait(1000);')
    c.shot("diff", "id:diff-pane", tall=190)
    c.do('await command("Git: Open all changes"); await app.waitFor("id:changes-pane"); await app.wait(1200);')
    c.shot("all-changes", "id:changes-pane", tall=420)
    c.do('await app.press("id:toggle-sidebar"); await app.press("id:status-branch"); await app.waitFor("id:palette-query"); await app.wait(600);')
    c.shot("branches", "id:command-palette", pad=16)
    c.do('await app.keyboard.press("Escape"); await command("Git: Show history"); await app.waitFor("id:git-history"); await app.wait(1500);')
    commit = subprocess.run(["git", "-C", c.project, "rev-parse", "--short", ":/Report the day"], check=True, capture_output=True, text=True).stdout.strip()
    c.do(f'await app.press("id:git-history-commit-{commit}"); await app.wait(1500);')
    c.shot("history", "id:git-history", tall=430)
    c.do('await command("Close all tabs"); await app.press("id:tab-explorer"); await file("tides.py"); await command("Git: Show or hide who wrote each line"); await app.wait(2000);')
    c.goto("tides.py", 28, 5)
    c.shot("blame", "id:editor-dock", tall=470)
    c.do('await command("Git: Show or hide who wrote each line"); await command("Close all tabs");')


def terminal(c):
    c.do('await command("Close all tabs"); await file("report.py"); if (!app.shows("id:terminal-more")) await app.press("id:toggle-panel"); await app.wait(500);'
         'await app.press("id:terminal-more"); await app.chooseMenuItem("Split right"); await app.wait(2500);')
    c.send(c.term(0), "clear; python3 report.py")
    c.send(c.term(1), "clear; git log --oneline -4")
    c.shot("terminal")
    c.do('await app.press("id:terminal-more"); await app.wait(700);')
    c.shot("terminal-menu", box=(-330, -600, 540, 600))
    c.do('await app.closeMenu(); await command("Run: New configuration"); await app.waitFor("id:run-form"); await app.wait(500);')
    c.fill("id:run-title", "Tests")
    c.fill("id:run-command", "python3 -m unittest")
    c.shot("run-configuration", "id:run-form", pad=16)
    c.do('await app.press("id:run-cancel");')
    c.send(c.term(1), "clear; python3 -m http.server 8000")
    c.do('await app.waitFor("id:status-ports", { timeout: 60_000 }); await app.press("id:status-ports"); await app.waitFor("id:port-8000"); await app.press("id:close-server-banner"); await app.wait(800);')
    c.shot("ports", "id:editor-dock", tall=150)
    c.send(c.term(0), r"printf '\033]7501;blocked;Approve the migration?\007'")
    c.do('await app.press("id:status-activity"); await app.waitFor("id:activity-list"); await app.wait(800);')
    c.shot("activity", "id:editor-dock", tall=200)
    c.send(c.term(0), r"printf '\033]7501;idle\007'; clear")
    c.send(c.term(0), "outpost open https://example.com/tides &")
    c.do('await app.waitFor("id:url-offer", { timeout: 30_000 }); await app.wait(500);')
    c.shot("link", box=(0, 0, 1120, 72))
    c.do('await app.press("id:url-offer-dismiss"); await command("Close all tabs");')


def agents(c):
    c.do(HIDE_TERMINALS)
    # Without the list of workspaces there is room for a session's side column.
    c.size(1200, 720)
    c.do("""await app.press("id:toggle-second-sidebar"); await app.press("id:tab-agents");
        await app.waitFor("id:agent-new-session", { timeout: 20_000 }); await app.press("id:agent-new-session");
        await app.type("id:agent-prompt", "Cover highest() with tests"); await app.wait(600);""")
    c.shot("agent-new")
    c.do('await app.press("id:agent-start"); await app.waitUntil(() => says("python3 -m unittest"), { timeout: 40_000 });')
    c.shot("agent-session")
    c.do('await app.press("id:tab-explorer"); if (!app.shows("id:entry-docs/notes.md")) await app.press("id:entry-docs"); await app.wait(1500);')
    c.shot("agent-marks", box=(0, 0, 420, 560))
    c.do('await app.press("id:tab-agents"); await app.press("id:agent-tab-changes"); await app.waitFor("id:agent-change-docs/notes.md"); await app.wait(500);')
    c.shot("agent-changes")
    c.do("""await app.press("id:agent-tab-changes"); await app.press("id:agent-attach"); await app.chooseMenuItem("Side question");
        await ask("What does highest() do on an empty day?");
        await app.waitUntil(() => says("nothing to choose from"), { timeout: 30_000 });""")
    c.shot("agent-side-question")
    c.do("""await app.press("id:agent-side-close"); await app.press("id:agent-session-more");
        await app.chooseMenuItem("Fork conversation");
        await app.waitFor("id:agent-breadcrumb", { timeout: 20_000 }); await ask("Run the tests");
        await app.waitFor("id:agent-permission-option-allow-once", { timeout: 30_000 });""")
    c.shot("agent-permission")
    c.do('await app.press("id:agent-permission-option-allow-once"); await app.wait(3000);')
    c.notification("agent-notification", "Run the tests", "Run the tests")
    c.do('await app.press("id:tab-explorer"); await file("tides.py"); await app.waitFor("id:prompt-bar", { timeout: 15_000 }); await app.wait(600);')
    c.shot("agent-permission-bar", box=(0, 0, 1120, 180))
    c.do('await app.press("id:prompt-option-allow-once"); await app.press("id:tab-agents"); await app.wait(3000);')
    c.shot("agent-forks", box=(0, 0, 420, 260))
    c.do('await app.press("id:toggle-second-sidebar"); await app.press("id:tab-explorer"); await command("Close all tabs");')
    c.size(1120, 720)


def settings(c):
    c.do(HIDE_TERMINALS)
    c.do('await app.press("id:open-settings"); await app.waitFor("id:settings-view"); await app.press("id:settings-category-editor"); await app.wait(500);')
    c.shot("settings", "id:editor-dock")
    c.do('await app.press("id:settings-category-interface"); await app.wait(400);')
    c.shot("settings-interface", "id:editor-dock", tall=330)
    c.do('await app.press("id:settings-category-modules"); await app.wait(400);')
    c.shot("settings-parts", "id:editor-dock")
    c.do('await app.press("id:settings-category-keybindings"); await app.press("id:settings-kb-key"); await app.wait(300); await app.keyboard.press("mod+shift+l"); await app.wait(500);')
    c.shot("keybindings", "id:editor-dock")
    c.do('await app.press("id:settings-category-packages"); await app.wait(1500);')
    c.shot("packages", "id:editor-dock")
    c.do('await app.press("text:Browse"); await app.wait(4000);')
    c.shot("packages-browse", "id:editor-dock", tall=470)
    c.do('await command("Close all tabs"); await file("data/watch.note"); ' + NOTES_BOARD)
    c.shot("package-view")
    c.do('await command("Close all tabs");')


def open_file(c):
    """Needs a folder /srv/boats with some files."""
    c.do(HIDE_TERMINALS + 'await app.keyboard.press("ctrl+o"); await app.waitFor("id:folder-picker-open", { timeout: 20_000 });'
         'await app.type("id:folder-picker-input", "/srv/boats/"); await app.waitFor("id:folder-picker-file-fleet.py"); await app.wait(500);')
    c.shot("open-file", "id:folder-picker", pad=12)
    c.key("Escape")


def remote(c):
    """Needs a host that `ssh pier` reaches without a question, with a project in /srv/boats and some folders
    beside it, and with an agent in its daemon's settings that asks before it runs a command (`outpostd --agent-mock acp`)."""
    c.do(HIDE_TERMINALS)
    c.do('await app.press("id:workspace-list-add"); await app.waitFor("id:folder-picker-machine-pier"); await app.wait(500);')
    c.shot("machine-picker", "id:folder-picker", pad=12)
    c.do('await app.press("id:folder-picker-machine-pier"); await app.waitFor("id:folder-picker-open", { timeout: 90_000 });'
         'await app.type("id:folder-picker-input", "/srv/"); await app.waitFor("id:folder-picker-folder-boats"); await app.wait(500);')
    c.shot("folder-picker", "id:folder-picker", pad=12)
    c.do('await app.press("id:folder-picker-folder-boats"); await app.waitUntil(() => app.value("id:folder-picker-input") === "/srv/boats/"); await app.press("id:folder-picker-open");'
         'await app.waitFor("id:entry-fleet.py", { timeout: 90_000 }); await app.wait(2000); await file("fleet.py");'
         'if (!app.shows("id:terminal-more")) await app.press("id:toggle-panel"); await app.press("id:new-terminal"); await app.wait(3000);', timeout=120)
    c.type("python3 fleet.py")
    c.key("Return")
    c.shot("remote")
    c.do("""await app.press("id:tab-agents"); await app.press("id:agent-new-session"); await app.type("id:agent-prompt", "Count the sails");
        await app.wait(600); await app.press("id:agent-start"); await app.waitFor("id:agent-permission-option-allow-once", { timeout: 30_000 });
        await app.press("id:workspace-list-open-harbour"); await app.waitFor("id:entry-tides.py", { timeout: 30_000 });
        await app.press("id:tab-agents"); await app.waitFor("id:agent-waiting", { timeout: 10_000 });""")
    c.shot("agents-all", "id:agent-manager", tall=220)


def hosts(c):
    c.do('await app.press("id:project-switcher"); await app.press("id:workspace-select-harbour"); await app.waitFor("id:entry-tides.py", { timeout: 30_000 }); await app.wait(1500);' + HIDE_TERMINALS +
         'await command("Open another workspace beside this one"); await app.chooseMenuItem("boats"); await app.wait(4000);'
         'if (app.shows("id:close-server-banner")) await app.press("id:close-server-banner");')
    c.shot("two-hosts")
    c.do('await command("Close all tabs");')


def dark(c):
    c.do(HIDE_TERMINALS)
    c.restart(theme="Dark")
    c.do('await app.waitFor("id:entry-tides.py", { timeout: 60_000 }); await app.wait(1500);' + HIDE_TERMINALS + 'await file("tides.py"); await app.wait(8000);')
    c.shot("dark")
    c.restart(theme="Light")


def resume(c):
    serve = c.project / "serve"
    serve.write_text("#!/bin/sh\nprintf '\\033]7577;./serve\\007'\necho 'The tide page is at port 8000.'\n")
    serve.chmod(0o755)
    c.do('await command("Close all tabs"); if (!app.shows("id:terminal-more")) await app.press("id:toggle-panel"); await app.wait(800);')
    for _ in c.terms():
        c.do('await app.press("id:terminal-more"); await app.chooseMenuItem("Close terminal"); await app.wait(700);')
    c.do('if (!app.shows("text:harbour $")) await app.press("id:new-terminal"); await app.wait(2500);')
    c.send(c.term(), "./serve", 4)
    c.restart()  # with a new daemon, too
    c.do('await app.waitFor("text:Resume", { timeout: 40_000 }); await app.wait(1500);')
    c.shot("resume", "id:terminal-dock", tall=170)
    serve.unlink()


def conflict(c):
    """The last one: the language servers keep the errors of the merge after it."""
    c.do(HIDE_TERMINALS)
    quay.conflict(c.project)
    c.do('await file("tides.py"); await app.waitFor("id:merge-conflict-bar", { timeout: 20_000 }); await app.wait(800);')
    c.goto("tides.py", 34, 1)
    c.shot("conflict", "id:editor-dock", "id:merge-conflict-bar", tall=440)
    c.do('await command("Close all tabs");')
    quay.after_conflict(c.project)
    time.sleep(2)


SCENES = {name: scene for name, scene in list(globals().items()) if not name.startswith("_") and callable(scene) and getattr(scene, "__module__", "") == __name__}
