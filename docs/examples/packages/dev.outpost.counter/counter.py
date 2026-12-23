#!/usr/bin/env python3
"""A package block (see docs/concepts/packages.md): it keeps its own state,
pushes a view whenever the state changes, answers calls on its methods, and
calls other blocks through the daemon, all as JSON lines on stdin/stdout."""
import json
import sys
import threading

out_lock = threading.Lock()
pending = {}
pending_lock = threading.Lock()
next_req = [1]
state = {"id": "", "count": 0, "blocks": [], "files": []}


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


def view():
    others = [b for b in state["blocks"] if b.get("id") != state["id"]]
    return {
        "title": f"Counter: {state['count']}",
        "items": [
            {"type": "markdown", "text": "A **package block**. It runs as its own program and talks to the other blocks."},
            {"type": "text", "text": f"Count: {state['count']}", "style": "heading"},
            {"type": "toolbar", "items": [
                {"type": "button", "label": "Add one", "method": "increment", "primary": True},
                {"type": "button", "label": "Reset", "method": "reset"},
                {"type": "button", "label": "Refresh", "method": "refresh"},
            ]},
            {"type": "text", "text": "Blocks in this workspace (press one to focus it)", "style": "muted"},
            {"type": "list", "items": [
                {"label": b.get("id", ""), "detail": b.get("title", ""), "method": "focus", "args": {"id": b.get("id", "")}}
                for b in others
            ]},
            {"type": "text", "text": "Top folder", "style": "muted"},
            {"type": "tree", "nodes": [
                {"label": e["name"], "children": [{"label": "…"}] if e.get("kind") == "directory" else []}
                for e in state["files"]
            ]},
        ],
    }


def push():
    send({"type": "view", "tree": view()})
    send({"type": "activity", "activity": "idle"})


def refresh():
    blocks = request("list")
    state["blocks"] = blocks.get("value") or []
    files = request("call", target="files", method="list", args={"path": ""})
    state["files"] = (files.get("value") or {}).get("entries", [])[:50]
    push()


def answer(req, value=None, error=None):
    if error is not None:
        send({"type": "result", "req": req, "error": error})
    else:
        send({"type": "result", "req": req, "value": value or {}})


def on_call(message):
    req, method, args = message["req"], message.get("method"), message.get("args") or {}
    if method == "increment":
        state["count"] += 1
        push()
        answer(req, {"count": state["count"]})
    elif method == "reset":
        state["count"] = 0
        push()
        answer(req, {"count": 0})
    elif method == "count":
        answer(req, {"count": state["count"]})
    elif method == "focus":
        result = request("call", target=str(args.get("id", "")), method="focus", args={})
        if "error" in result:
            answer(req, error=result["error"])
        else:
            answer(req, result.get("value"))
    elif method == "refresh":
        refresh()
        answer(req, {"refreshed": True})
    else:
        answer(req, error=f"no method {method}")


for line in sys.stdin:
    try:
        message = json.loads(line)
    except ValueError:
        continue
    kind = message.get("type")
    if kind == "start":
        state["id"] = message.get("id", "")
        push()
        threading.Thread(target=refresh, daemon=True).start()
    elif kind == "call":
        threading.Thread(target=on_call, args=(message,), daemon=True).start()
    elif kind == "result":
        with pending_lock:
            entry = pending.get(message.get("req"))
            if entry:
                entry[1] = message
                entry[0].set()
