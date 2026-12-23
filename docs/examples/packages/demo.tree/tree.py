#!/usr/bin/env python3
"""A file explorer that is a package block (see docs/concepts/packages.md).

It knows nothing of outpost's own explorer. It lists folders with the
`files` block's `list`, opens files with the `workspace` block's `open`,
redraws on `file.saved`, and fills the `explorer` role with `reveal` and
`selection`, so `{"roles": {"explorer": "demo.tree/tree"}}` makes Reveal in
Explorer use it."""
import json
import sys
import threading

out_lock = threading.Lock()
pending = {}
pending_lock = threading.Lock()
next_req = [1]
state = {"open": {""}, "selected": None, "listings": {}}
state_lock = threading.Lock()


def send(message):
    with out_lock:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()


def request(target, method, args):
    """Calls another block through the daemon; run it off the reading thread."""
    with pending_lock:
        req = next_req[0]
        next_req[0] += 1
        done = threading.Event()
        pending[req] = [done, None, None]
    send({"type": "call", "req": req, "target": target, "method": method, "args": args})
    done.wait(30)
    with pending_lock:
        _, value, error = pending.pop(req)
    if error:
        raise RuntimeError(error)
    return value or {}


def listing(path):
    entries = request("files", "list", {"path": path or "."}).get("entries", [])
    folders = sorted(e["name"] for e in entries if e.get("kind") == "directory" and not e["name"].startswith("."))
    files = sorted(e["name"] for e in entries if e.get("kind") != "directory" and not e["name"].startswith("."))
    return folders, files


def join(folder, name):
    return f"{folder}/{name}" if folder else name


def nodes(folder):
    with state_lock:
        folders, files = state["listings"].get(folder, ([], []))
        opened = set(state["open"])
        selected = state["selected"]
    out = []
    for name in folders:
        path = join(folder, name)
        node = {"label": name, "icon": "folder-open" if path in opened else "chevron-right", "method": "toggle", "args": {"path": path}}
        if path in opened:
            node["children"] = nodes(path)
        if path == selected:
            node["detail"] = "selected"
        out.append(node)
    for name in files:
        path = join(folder, name)
        node = {"label": name, "icon": "file-text", "method": "open", "args": {"path": path}}
        if path == selected:
            node["detail"] = "selected"
        out.append(node)
    return out


def reload_all():
    with state_lock:
        folders = sorted(state["open"])
    for folder in folders:
        try:
            listed = listing(folder)
        except RuntimeError:
            with state_lock:
                state["open"].discard(folder)
            continue
        with state_lock:
            state["listings"][folder] = listed


def push():
    with state_lock:
        selected = state["selected"]
    send({"type": "view", "tree": {"title": "File tree", "items": [
        {"type": "tree", "nodes": nodes("")},
        {"type": "text", "text": f"Selected: {selected}" if selected else "Nothing selected", "style": "muted"},
    ]}})


def answer(req, method, args):
    try:
        path = (args.get("path") or "").strip("/")
        if method == "open":
            with state_lock:
                state["selected"] = path
            request("workspace", "open", {"path": path})
            value = {"opened": path}
        elif method == "toggle":
            with state_lock:
                if path in state["open"]:
                    state["open"].discard(path)
                else:
                    state["open"].add(path)
                state["selected"] = path
            reload_all()
            value = {"open": path in state["open"]}
        elif method == "reveal":
            parts = path.split("/")
            with state_lock:
                for depth in range(1, len(parts)):
                    state["open"].add("/".join(parts[:depth]))
                state["selected"] = path
            reload_all()
            value = {"revealed": path}
        elif method == "selection":
            with state_lock:
                selected = state["selected"]
            value = {"paths": [selected] if selected else []}
        elif method == "refresh":
            reload_all()
            value = {"refreshed": True}
        else:
            send({"type": "result", "req": req, "error": f"no method {method}"})
            return
        push()
        send({"type": "result", "req": req, "value": value})
    except Exception as failure:  # noqa: BLE001 - report it to the caller
        send({"type": "result", "req": req, "error": str(failure)})


def start():
    reload_all()
    push()


for line in sys.stdin:
    try:
        message = json.loads(line)
    except ValueError:
        continue
    kind = message.get("type")
    if kind == "start":
        threading.Thread(target=start, daemon=True).start()
    elif kind == "call":
        threading.Thread(target=answer, args=(message["req"], message["method"], message.get("args") or {}), daemon=True).start()
    elif kind == "event":
        threading.Thread(target=lambda: (reload_all(), push()), daemon=True).start()
    elif kind == "result":
        with pending_lock:
            slot = pending.get(message.get("req"))
            if slot:
                slot[1] = message.get("value")
                slot[2] = message.get("error")
                slot[0].set()
