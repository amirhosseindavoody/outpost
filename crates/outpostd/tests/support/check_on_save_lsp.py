#!/usr/bin/env python3
"""A language server that reports findings the way rust-analyzer does.

It answers `textDocument/diagnostic` with what it finds in the open text itself
("native" in the text), and publishes what its checker finds in the files on disk
("broken" in a file). The checker runs once at startup, then after each save.
"""
import json
import pathlib
import sys

workspace = pathlib.Path.cwd()
save = json.loads(sys.argv[1])
open_documents = {}
reported = set()
# Requests still to cancel, as after a save changes what the server knows.
cancel = 0


def send(**message):
    body = json.dumps(dict(jsonrpc="2.0", **message)).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
    sys.stdout.buffer.flush()


def read():
    length = 0
    while (line := sys.stdin.buffer.readline().strip()):
        name, value = line.split(b":", 1)
        if name.lower() == b"content-length":
            length = int(value)
    return json.loads(sys.stdin.buffer.read(length)) if length else None


def findings(text, word, source):
    return [
        {"message": f"{word}: {line}", "source": source, "severity": 1,
         "range": {"start": {"line": number, "character": 0}, "end": {"line": number, "character": 1}}}
        for number, line in enumerate(text.splitlines()) if word in line
    ]


def check():
    global reported
    found = {path.as_uri(): findings(path.read_text(), "broken", "checker") for path in workspace.glob("*.py")}
    broken = {uri for uri, items in found.items() if items}
    for uri in broken | reported:
        params = {"uri": uri, "diagnostics": found.get(uri, [])}
        if uri in open_documents:
            params["version"] = open_documents[uri][0]
        send(method="textDocument/publishDiagnostics", params=params)
    reported = broken


while (message := read()) is not None:
    method, params = message.get("method"), message.get("params")
    if method == "initialize":
        sync = {"openClose": True, "change": 1}
        if save is not None:
            sync["save"] = save
        send(id=message["id"], result={"capabilities": {
            "textDocumentSync": sync,
            "diagnosticProvider": {"interFileDependencies": True, "workspaceDiagnostics": False},
        }})
    elif method == "initialized":
        check()
    elif method == "textDocument/didOpen":
        document = params["textDocument"]
        open_documents[document["uri"]] = (document["version"], document["text"])
    elif method == "textDocument/didChange":
        document = params["textDocument"]
        open_documents[document["uri"]] = (document["version"], params["contentChanges"][0]["text"])
    elif method == "textDocument/didSave":
        # The server must have the saved text before it hears about the save.
        text = open_documents[params["textDocument"]["uri"]][1]
        with (workspace / "saves").open("a") as log:
            log.write(json.dumps({"document": text, "text": params.get("text")}) + "\n")
        cancel = 2
        check()
    elif method == "textDocument/diagnostic":
        text = open_documents[params["textDocument"]["uri"]][1]
        if cancel:
            cancel -= 1
            send(id=message["id"], error={"code": -32802, "message": "server cancelled the request",
                                          "data": {"retriggerRequest": True}})
            continue
        send(id=message["id"], result={"kind": "full", "items": findings(text, "native", "server")})
    elif method == "shutdown":
        send(id=message["id"], result=None)
    elif method == "exit":
        break
