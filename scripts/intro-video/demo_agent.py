#!/usr/bin/env python3
"""The agent in the intro video: a script, not a model.

It speaks the Agent Client Protocol on stdin and stdout, so outpost runs it as
it runs a real agent. It knows three requests about the harbour project. It
really writes the test and the notes, and it really runs the tests once it is
allowed to. The profiling is only for show, a session that keeps working until
someone stops it.
"""

import json
import subprocess
import sys
import threading
import time
from pathlib import Path

TEST_FILE = '''import unittest

import tides


class HighestTest(unittest.TestCase):
    def test_picks_the_highest_tide(self):
        day = tides.parse("3,1.2\\n9,2.6\\n15,0.9")
        self.assertEqual(tides.highest(day).hour, 9)

    def test_one_reading(self):
        self.assertEqual(tides.highest(tides.parse("4,1.0")).hour, 4)
'''

NOTES = '''
## Tests

`python3 -m unittest` checks the highest tide of a day.
'''

chosen = {"mode": "agent", "model": "demo"}
CHOICES = [("mode", "Mode", {"agent": "Agent", "plan": "Plan"}), ("model", "Model", {"demo": "Demo model", "small": "Small demo model"})]

out_lock = threading.Lock()
cancelled = threading.Event()
answered = threading.Event()
answer = {}
cwd = Path.cwd()


def send(message):
    with out_lock:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        sys.stdout.flush()


def update(update_kind, /, **fields):
    send({"method": "session/update",
          "params": {"sessionId": "demo", "update": {"sessionUpdate": update_kind, **fields}}})


def options():
    return [{"type": "select", "id": id, "name": name, "category": id, "currentValue": chosen[id],
             "options": [{"value": value, "name": shown} for value, shown in choices.items()]}
            for id, name, choices in CHOICES]


def think(text):
    update("agent_thought_chunk", content={"type": "text", "text": text})


def say(text):
    """Writes a reply a few words at a time, as a model's reply arrives."""
    words = text.split(" ")
    for i in range(0, len(words), 2):
        if cancelled.is_set():
            return
        chunk = " ".join(words[i:i + 2])
        update("agent_message_chunk",
               content={"type": "text", "text": chunk + (" " if i + 2 < len(words) else "")})
        time.sleep(0.05)


def tool(id, title, kind, path=None, wait=0.6, **done):
    where = [{"path": path}] if path else []
    update("tool_call", toolCallId=id, title=title, kind=kind, status="in_progress", locations=where)
    cancelled.wait(wait)
    update("tool_call_update", toolCallId=id, locations=where,
           status="failed" if cancelled.is_set() else "completed", **done)


def add_test():
    think("The function to test is in tides.py.")
    tool("read", "Read tides.py", "read", "tides.py")
    test = cwd / "test_tides.py"
    test.write_text(TEST_FILE)
    tool("test", "Write test_tides.py", "edit", "test_tides.py", content=[
        {"type": "diff", "path": "test_tides.py", "oldText": None, "newText": TEST_FILE}])
    notes = cwd / "docs" / "notes.md"
    old = notes.read_text()
    notes.write_text(old + NOTES)
    tool("notes", "Edit docs/notes.md", "edit", "docs/notes.md", content=[
        {"type": "diff", "path": "docs/notes.md", "oldText": old, "newText": old + NOTES}])
    say("I added two tests for `highest` in [test_tides.py](test_tides.py): a normal day, "
        "and a day with one reading. The notes say how to run them.")


def profile():
    think("Timing the parser on larger and larger tables.")
    say("I'm timing `parse` on larger and larger tide tables. This takes a while.")
    for step in range(1, 200):
        if cancelled.is_set():
            return
        tool(f"time-{step}", f"Time parse on {step * 10},000 lines", "execute", wait=4)


def run_tests():
    command = "python3 -m unittest -v"
    say("I'll run the project's tests.")
    update("tool_call", toolCallId="tests", title=command, kind="execute", status="pending",
           rawInput={"command": command})
    answered.clear()
    send({"id": 9000, "method": "session/request_permission", "params": {
        "sessionId": "demo",
        "toolCall": {"toolCallId": "tests", "title": command, "kind": "execute", "status": "pending"},
        "options": [{"optionId": "allow-once", "name": "Allow once", "kind": "allow_once"},
                    {"optionId": "reject-once", "name": "Reject", "kind": "reject_once"}]}})
    answered.wait()
    if cancelled.is_set() or answer.get("optionId") != "allow-once":
        update("tool_call_update", toolCallId="tests", status="failed")
        return
    run = subprocess.run(command.split(), cwd=cwd, capture_output=True, text=True)
    output = (run.stdout + run.stderr).strip()
    update("tool_call_update", toolCallId="tests",
           status="completed" if run.returncode == 0 else "failed",
           content=[{"type": "content", "content": {"type": "text", "text": output}}])
    if run.returncode == 0:
        say("Both tests pass.")
    else:
        say("The tests fail:\n\n```\n" + output + "\n```")


def turn(id, text):
    text = text.rsplit("\nCurrent user message:\n", 1)[-1].lower()
    if "add a test" in text:
        add_test()
    elif "profile" in text:
        profile()
    elif "run the tests" in text:
        run_tests()
    else:
        say("I'm the scripted agent from outpost's intro video, so I only know its three requests.")
    update("usage_update", used=21_000, size=128_000)
    send({"id": id, "result": {"stopReason": "cancelled" if cancelled.is_set() else "end_turn"}})


def main():
    global cwd
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            continue
        method, id, params = message.get("method"), message.get("id"), message.get("params") or {}
        if method is None:
            if id == 9000:
                answer.clear()
                answer.update((message.get("result") or {}).get("outcome") or {})
                answered.set()
        elif method == "initialize":
            send({"id": id, "result": {"protocolVersion": 1, "agentCapabilities": {}, "authMethods": []}})
        elif method == "session/new":
            cwd = Path(params.get("cwd") or cwd)
            send({"id": id, "result": {"sessionId": "demo", "configOptions": options()}})
        elif method == "session/set_config_option":
            chosen[params["configId"]] = params["value"]
            send({"id": id, "result": {"configOptions": options()}})
        elif method == "session/prompt":
            cancelled.clear()
            text = "\n".join(part.get("text", "") for part in params.get("prompt", []))
            threading.Thread(target=turn, args=(id, text), daemon=True).start()
        elif method == "session/cancel":
            cancelled.set()
            answered.set()
        elif id is not None:
            send({"id": id, "error": {"code": -32601, "message": "method not found"}})


if __name__ == "__main__":
    main()
