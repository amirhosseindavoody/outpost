#!/usr/bin/env python3
"""The scripted agent in the website's screenshots: the intro video's, with other lines."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "intro-video"))
import demo_agent as demo  # noqa: E402


def cover_highest():
    demo.tool("read", "Read tides.py", "read", "tides.py", wait=0.2)
    (demo.cwd / "test_tides.py").write_text(demo.TEST_FILE)
    demo.tool("test", "Write test_tides.py", "edit", "test_tides.py", wait=0.2, content=[
        {"type": "diff", "path": "test_tides.py", "oldText": None, "newText": demo.TEST_FILE}])
    notes = demo.cwd / "docs" / "notes.md"
    old = notes.read_text()
    notes.write_text(old + demo.NOTES)
    demo.tool("notes", "Edit docs/notes.md", "edit", "docs/notes.md", wait=0.2, content=[
        {"type": "diff", "path": "docs/notes.md", "oldText": old, "newText": old + demo.NOTES}])
    (demo.cwd / "data" / "old-table.txt").unlink()
    demo.tool("table", "Delete data/old-table.txt", "delete", "data/old-table.txt", wait=0.2)
    demo.say("`highest` has two tests now: a normal day, and a day with one reading. The [notes](docs/notes.md) "
             "say how to run them, and the old table that nothing read is gone.\n\n"
             "```sh\npython3 -m unittest\n```")


def turn(id, text):
    if text.startswith("You are answering a side question"):
        demo.say("It raises a `ValueError`, because `max` has nothing to choose from.")
    elif "cover highest" in text.rsplit("\nCurrent user message:\n", 1)[-1].lower():
        cover_highest()
    else:
        return run(id, text)  # "Run the tests" is one of the video's
    demo.update("usage_update", used=34_000, size=128_000)
    demo.send({"id": id, "result": {"stopReason": "end_turn"}})


def say(text):
    talk(text.replace("Both tests pass.", "Both tests pass.\n\nAn empty day is still open: `highest` can't answer that one."))


run, demo.turn = demo.turn, turn
talk, demo.say = demo.say, say
if __name__ == "__main__":
    demo.main()
