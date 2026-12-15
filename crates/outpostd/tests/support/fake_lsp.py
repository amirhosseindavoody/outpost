#!/usr/bin/env python3
import json
import os
import pathlib
import sys
import time

workspace = pathlib.Path.cwd()
server = pathlib.Path(sys.argv[0]).name
pid = os.getpid()
documents = {}
first_character = {
    "start": {"line": 0, "character": 0},
    "end": {"line": 0, "character": 1},
}
diagnostic = {
    "message": "fake diagnostic λ", "range": first_character,
    "severity": 2, "source": "fixture", "code": "F001", "data": {"fix": True},
}


def record(event, **data):
    with (workspace / "lsp-events").open("a", encoding="utf-8") as log:
        log.write(json.dumps(dict(event=event, server=server, pid=pid,
                                  time=time.monotonic_ns(), **data)) + "\n")


def read():
    header = sys.stdin.buffer.readline()
    if not header:
        return None
    name, length = header.split(b":", 1)
    assert name.lower() == b"content-length"
    assert sys.stdin.buffer.readline() == b"\r\n"
    return json.loads(sys.stdin.buffer.read(int(length)))


def frame(**message):
    body = json.dumps(dict(jsonrpc="2.0", **message), ensure_ascii=False).encode()
    return b"content-length: %d\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n" % len(body) + body


def send(*messages):
    payload = b"".join(messages)
    # Split a header across writes and send the remaining frames together.
    sys.stdout.buffer.write(payload[:7])
    sys.stdout.buffer.flush()
    time.sleep(0.002)
    sys.stdout.buffer.write(payload[7:])
    sys.stdout.buffer.flush()


record("start")
while (message := read()) is not None:
    method = message.get("method")
    request_id = message.get("id")
    params = message.get("params")
    if method == "initialize":
        record("initialize", uri=params["rootUri"], folders=params["workspaceFolders"])
        if (workspace / "crash-on-initialize").exists():
            sys.exit(41)
        if (workspace / "hang-on-initialize").exists():
            time.sleep(30)
        send(frame(id=request_id, result={"capabilities": {
            "textDocumentSync": 1, "hoverProvider": True, "definitionProvider": True,
            "documentFormattingProvider": True, "codeActionProvider": {"resolveProvider": True},
        }}))
    elif method == "initialized":
        record("initialized")
    elif method == "textDocument/didOpen":
        doc = params["textDocument"]
        documents[doc["uri"]] = doc["text"]
        record("open", language=doc["languageId"], text=doc["text"])
        send(frame(method="textDocument/publishDiagnostics", params={
            "uri": doc["uri"], "version": doc["version"], "diagnostics": [diagnostic],
        }))
    elif method == "textDocument/didChange":
        documents[params["textDocument"]["uri"]] = params["contentChanges"][0]["text"]
    elif method == "textDocument/hover":
        send(frame(id="fake-config", method="workspace/configuration", params={"items": [{"section": "fake"}]}),
             frame(id=request_id, result={"contents": documents[params["textDocument"]["uri"]]}))
    elif method == "textDocument/formatting":
        assert params["options"] == {"tabSize": 4, "insertSpaces": True}
        uri = params["textDocument"]["uri"]
        assert uri in documents
        send(frame(id=request_id, result=[{"range": first_character, "newText": server}]))
    elif method == "textDocument/definition":
        uri = params["textDocument"]["uri"]
        if params["position"]["character"] == 0:
            result = {"uri": uri, "range": first_character}
        else:
            target = uri.rsplit("/", 1)[0] + "/helper%20%23.py"
            result = [{"targetUri": target, "targetRange": first_character, "targetSelectionRange": first_character}]
        send(frame(id=request_id, result=result))
    elif method == "textDocument/codeAction":
        uri = params["textDocument"]["uri"]
        if "only" in params["context"]:
            assert params["context"] == {"only": ["source.organizeImports"], "diagnostics": []}
            assert params["range"] == {"start": first_character["start"], "end": first_character["start"]}
            result = []
            if documents[uri].startswith("import sys\nimport os\n"):
                result.append({
                    "title": "Organize Imports", "kind": "source.organizeImports",
                    "data": {"uri": uri},
                })
        else:
            assert params["range"] == first_character
            assert params["context"]["diagnostics"] == [diagnostic]
            result = [{
                "title": "Fix F001", "kind": "quickfix", "isPreferred": True,
                "edit": {"changes": {uri: [{"range": first_character, "newText": "V"}]}},
            }]
        send(frame(id=request_id, result=result))
    elif method == "codeAction/resolve":
        assert params["kind"] == "source.organizeImports"
        uri = params["data"]["uri"]
        assert uri in documents
        params["edit"] = {"documentChanges": [{
            "textDocument": {"uri": uri, "version": None},
            "edits": [{
                "range": {"start": first_character["start"], "end": {"line": 2, "character": 0}},
                "newText": "import os\nimport sys\n",
            }],
        }]}
        send(frame(id=request_id, result=params))
    elif request_id == "fake-config":
        assert message["result"] == [None]
        record("configuration")
    elif method == "shutdown":
        record("shutdown")
        if not (workspace / "ignore-shutdown").exists():
            send(frame(id=request_id, result=None))
    elif method == "exit":
        record("exit")
        if not (workspace / "ignore-shutdown").exists():
            break
