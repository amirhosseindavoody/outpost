"""What happens in the intro video: one continuous piece of work, step by step.

Each step is a caption and a function. A step waits for what it is there to
show, so a take where something did not happen fails and is not published.
"""

from desktop import pause

STEPS = []

# Until someone presses play, the website shows the window as this step leaves it.
POSTER = "Look through what the first session changed"


# The labels of the two menus the scene uses, down to the item it picks and on
# to the end; None is a separator. See openTrustMenu in App.tsx and
# openEditorMenu in src/FileEditor.tsx.
TRUST_MENU = ["Tools are off", None, "Trust workspace", "Restrict", "Block"]
EDITOR_MENU = ["Fold", "Unfold", "Comment", "Cursor above", "Cursor below", "Next occurrence", None,
               "Find", "Replace", "Query replace", None,
               "Go to Definition", "References", "Implementation", None,
               "Rename", "Code actions", None, "Symbol in editor", "Symbol in workspace", None, "Back", "Forward"]


def step(caption):
    def add(function):
        STEPS.append((caption, function))
        return function
    return add


# The editor draws 13 px text at the content zoom in workspace.SETTINGS.
CHAR, LINE, GUTTER, TOP = 10.53, 27, 64, 0


def spot(app, line, column):
    """The place on the screen of a character in the open file, while it is not scrolled."""
    x, y, _, _ = app.box("id:file-view")
    return round(x + GUTTER + (column - 0.5) * CHAR), round(y + TOP + (line - 0.5) * LINE)


def hover(app, line, column, words):
    """Rests the pointer on a name until the language server's answer shows."""
    app.mouse.glide(*spot(app, line, column))
    app.wait_text(words, 30)
    pause(3)


def click_at(app, line, column):
    app.mouse.glide(*spot(app, line, column))
    app.mouse.click()


@step("outpost, with a small Python project open")
def start(app):
    pause(3)


@step("Trust the workspace, so its language servers can run")
def trust(app):
    app.go("id:status-trust")
    app.pick(TRUST_MENU, "Trust workspace")
    app.wait_gone("id:status-trust")
    pause(1.5)


@step("Hover a name for its type and docs")
def read_main(app):
    app.go("id:entry-main.py")
    app.wait_for("id:file-view")
    pause(1.5)
    hover(app, 6, 21, "when the boats can go out")


@step("Call a function that doesn't exist, and the error shows as you type")
def call_missing(app):
    click_at(app, 5, 40)
    app.keys.press("End", "Return")
    app.keys.type("best = tides.highest(today)")
    pause(1.5)
    hover(app, 6, 17, "has no member")


@step("Go to the definition from the right-click menu")
def definition(app):
    app.mouse.glide(*spot(app, 7, 21))
    pause(0.4)
    app.mouse.click(3)
    app.pick(EDITOR_MENU, "Go to Definition")
    app.wait_for("id:editor-tab-tides.py")
    pause(2)


@step("Write the missing function, with completion and signature help")
def write_function(app):
    x, y, width, height = app.box("id:file-view")
    app.mouse.glide(round(x + width * 0.6), round(y + height * 0.8))
    app.mouse.click()
    app.keys.press("ctrl+End", "Return", "Return")
    app.keys.type("def highest(tides: list[Tide]) -> Tide:\n")
    app.keys.type('"""The highest tide of the day."""\n')
    app.keys.type("return max(tides, key=lambda tide: tide.hei")
    pause(1.8)
    app.keys.press("Return")
    pause(0.8)
    app.keys.press("ctrl+s")
    pause(1.5)


@step("Back in main.py the error is gone, so finish the script")
def finish_main(app):
    app.go("id:editor-tab-main.py")
    pause(1)
    hover(app, 6, 17, "highest tide of the day")
    click_at(app, 8, 30)
    app.keys.press("ctrl+End")
    app.keys.type('print(f"Best tide: {best.hour:02d}:00, {best.height_m} m")')
    pause(0.6)
    app.keys.press("ctrl+s")
    pause(1.2)


@step("Run it in the terminal")
def run_it(app):
    app.go("id:new-terminal")
    app.wait_text("harbour $", 30)
    pause(1)
    app.keys.type("python3 main.py", 100)
    app.keys.press("Return")
    app.wait_text("Best tide: 09:00, 2.6 m")
    pause(2.5)


@step("Preview Markdown beside the file as you type")
def preview(app):
    app.go("id:entry-README.md")
    app.wait_for("id:editor-tab-README.md")
    app.go("id:markdown-open-preview")
    app.wait_for("id:block-preview-README-md")
    pause(1)
    click_at(app, 7, 10)
    app.keys.press("ctrl+End", "Return")
    app.keys.type("## Today\n\nThe best tide is at 09:00, 2.6 m.")
    pause(1.5)
    app.keys.press("ctrl+s")
    pause(1.5)


@step("Start an agent session (this one is a scripted demo agent)")
def agent_one(app):
    app.go("id:tab-agents")
    app.go("id:agent-new-session")
    app.go("id:agent-prompt")
    app.keys.type("Add a test for highest()", 65)
    pause(0.6)
    app.go("id:agent-start")
    app.wait_text("The notes say how to run them", 40)
    pause(3)


@step("A second session keeps working at the same time")
def agent_two(app):
    app.go("id:agent-new-session")
    app.go("id:agent-prompt")
    app.keys.type("Profile the tide parser", 65)
    pause(0.6)
    app.go("id:agent-start")
    app.wait_text("This takes a while", 30)
    pause(3)


@step("A third session asks before it runs a command")
def agent_three(app):
    app.go("id:agent-new-session")
    app.go("id:agent-prompt")
    app.keys.type("Run the tests", 65)
    pause(0.6)
    app.go("id:agent-start")
    app.wait_for("id:agent-permission-option-allow-once", 30)
    pause(3)


@step("Look through what the first session changed")
def review(app):
    app.go("id:agent-live-list >> text:Add a test for highest()")
    app.go("id:agent-tab-changes")
    pause(1.5)
    app.go("id:agent-change-toggle-docs/notes.md")
    pause(3)


@step("Stop the second, and let the third run the tests")
def answer(app):
    app.go("id:agent-live-list >> text:Profile the tide parser")
    pause(1.5)
    app.go("id:agent-stop")
    pause(1.5)
    app.go("id:agent-live-list >> text:Run the tests")
    app.go("id:agent-permission-option-allow-once")
    app.wait_text("Both tests pass", 30)
    pause(3.5)


@step("The explorer marks the files that agents read and changed")
def explorer(app):
    app.go("id:tab-explorer")
    app.wait_for("id:entry-test_tides.py")
    x, y, width, height = app.box("id:entry-tides.py")
    app.mouse.glide(round(x + width * 0.7), round(y + height / 2))
    pause(3)


@step("A server started in the terminal shows up as a port")
def ports(app):
    x, y, width, height = app.box("id:terminal-dock")
    app.mouse.glide(round(x + width * 0.5), round(y + height * 0.7))
    app.mouse.click()
    app.keys.type("python3 -m http.server 8000", 80)
    app.keys.press("Return")
    app.go("id:status-ports", 40)
    app.wait_for("id:port-8000")
    app.mouse.glide(*[round(v) for v in centre(app.box("id:port-8000"))])
    pause(4)


def centre(box):
    x, y, width, height = box
    return x + width / 2, y + height / 2
