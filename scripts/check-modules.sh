#!/bin/sh
# Fails when two TypeScript modules differ only by case. Windows and macOS
# resolve imports without regard to case, so ./src/foo would find Foo.tsx there.
set -eu

cd "$(dirname "$0")/.."
clashes=$(git ls-files '*.ts' '*.tsx' | sed -E 's/\.tsx?$//' | tr 'A-Z' 'a-z' | sort | uniq -d)
if [ -n "$clashes" ]; then
  echo "Module names that differ only by case: $clashes" >&2
  exit 1
fi
