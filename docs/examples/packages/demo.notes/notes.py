#!/usr/bin/env python3
"""Two package blocks in one program (see docs/concepts/packages.md).

`board` keeps the notes of one .note file and redraws itself when they
change. `recent` sits in the sidebar, lists the workspace's .note files and
counts their notes again whenever a file is saved (it subscribes to
file.saved). Both talk JSON lines on stdin and stdout."""
import json
import os
import sys
import threading

role = sys.argv[1] if len(sys.argv) > 1 else "board"
out_lock = threading.Lock()
pending = {}
pending_lock = threading.Lock()
next_req = [1]
state = {"path": "data/todo.note", "author": os.environ.get("OUTPOST_SETTING_AUTHOR", "me")}


def send(message):
    with out_lock:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()


def request(kind, **fields):
    """A call to the daemon; run it off the reading thread."""
    with pending_lock:
        req = next_req[0]
        next_req[0] += 1
        done = threading.Event()
        pending[req] = [done, None]
    send({"type": kind, "req": req, **fields})
    done.wait(30)
    with pending_lock:
        return pending.pop(req)[1] or {}


def notes(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return [line.rstrip("\n") for line in handle if line.strip()]
    except OSError:
        return []


def note_files():
    found = []
    for folder, dirs, files in os.walk("."):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("node_modules", "target")]
        for name in files:
            if name.endswith(".note"):
                found.append(os.path.relpath(os.path.join(folder, name), "."))
        if len(found) >= 50:
            break
    return sorted(found)


def board_view():
    items = notes(state["path"])
    return {
        "title": f"Notes in {state['path']}",
        "items": [
            {"type": "text", "text": f"{len(items)} notes", "style": "heading"},
            {"type": "list", "items": items},
            {"type": "input", "name": "note", "label": "New note", "placeholder": "Write a note"},
            {"type": "toolbar", "items": [
                {"type": "button", "label": "Add", "method": "add", "primary": True},
                {"type": "button", "label": "Clear", "method": "clear"},
            ]},
            {"type": "text", "text": f"Signed by {state['author']}", "style": "muted"},
        ],
    }


def recent_view():
    files = note_files()
    return {
        "items": [
            {"type": "list", "items": [
                {"label": path, "detail": f"{len(notes(path))} notes", "method": "open", "args": {"path": path}}
                for path in files
            ]} if files else {"type": "text", "text": "No .note files yet", "style": "muted"},
        ],
    }


def push():
    send({"type": "view", "tree": board_view() if role == "board" else recent_view()})


def write_notes(path, lines):
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("".join(line + "\n" for line in lines))


def answer(req, method, args):
    try:
        if role == "board" and method == "add":
            text = (args.get("note") or args.get("inputs", {}).get("note") or "").strip()
            if text:
                write_notes(state["path"], notes(state["path"]) + [f"{text} ({state['author']})"])
            push()
            value = {"count": len(notes(state["path"]))}
        elif role == "board" and method == "clear":
            write_notes(state["path"], [])
            push()
            value = {"count": 0}
        elif role == "board" and method == "summary":
            items = notes(state["path"])
            value = {"text": f"{state['path']}: {len(items)} notes\n\n" + "\n".join(f"- {n}" for n in items)}
        elif role == "recent" and method == "open":
            value = request("call", target="workspace", method="open", args={"path": args.get("path", "")})
        else:
            send({"type": "result", "req": req, "error": f"{role} has no method {method}"})
            return
        send({"type": "result", "req": req, "value": value})
    except Exception as failure:  # noqa: BLE001 - report it to the caller
        send({"type": "result", "req": req, "error": str(failure)})


def refresh_now_and_then():
    # The board writes its file itself, which raises no file.saved, so the
    # sidebar also looks again every few seconds.
    while True:
        threading.Event().wait(5)
        push()


if role == "recent":
    threading.Thread(target=refresh_now_and_then, daemon=True).start()

for line in sys.stdin:
    try:
        message = json.loads(line)
    except ValueError:
        continue
    kind = message.get("type")
    if kind == "start":
        params = message.get("params") or {}
        if role == "board" and params.get("path"):
            state["path"] = params["path"]
        state["author"] = (message.get("settings") or {}).get("author", state["author"])
        push()
    elif kind == "call":
        threading.Thread(target=answer, args=(message["req"], message["method"], message.get("args") or {}), daemon=True).start()
    elif kind == "event":
        push()
    elif kind == "result":
        with pending_lock:
            slot = pending.get(message.get("req"))
            if slot:
                slot[1] = message.get("value")
                slot[0].set()
