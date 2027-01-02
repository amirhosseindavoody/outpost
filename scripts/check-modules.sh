#!/bin/sh
# Fails when two TypeScript modules differ only by case. Windows and macOS
# resolve imports without regard to case, so ./src/foo would find Foo.tsx there.
# Fails too when one asks the daemon without naming the workspace it asks for.
set -eu

cd "$(dirname "$0")/.."
clashes=$(git ls-files '*.ts' '*.tsx' | sed -E 's/\.tsx?$//' | tr 'A-Z' 'a-z' | sort | uniq -d)
if [ -n "$clashes" ]; then
  echo "Module names that differ only by case: $clashes" >&2
  exit 1
fi

unbound=$(git grep -lE 'import (type )?\{[^}]*\b(WorkspaceHost|BufferEdits)\b[^}]*\} from "outpost-native"' -- '*.ts' '*.tsx' | grep -v '^src/host\.ts$' || true)
if [ -n "$unbound" ]; then
  echo "Use useHost() of src/host.ts in place of WorkspaceHost and BufferEdits: $unbound" >&2
  exit 1
fi
