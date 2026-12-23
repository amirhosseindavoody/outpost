#!/usr/bin/env python3
"""A formatter block (see docs/concepts/blocks.md#roles): Format Document on
a .note or .txt file calls its `format` method with the file's text and
uses the text it returns."""
import json
import sys


def tidy(text):
    lines = [line.rstrip() for line in text.split("\n")]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines) + "\n" if lines else ""


for line in sys.stdin:
    message = json.loads(line)
    if message.get("type") != "call":
        continue
    if message.get("method") == "format":
        reply = {"type": "result", "req": message["req"], "value": {"text": tidy(message.get("args", {}).get("text", ""))}}
    else:
        reply = {"type": "result", "req": message["req"], "error": f"no method {message.get('method')}"}
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
