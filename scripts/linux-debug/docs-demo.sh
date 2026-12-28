#!/usr/bin/env bash
# Sets up the demo workspace that ci/live/docs-screenshots.live.tsx takes the
# docs/images screenshots from, on a Linux debug session (docs/windows-debug.md):
#
#   "$DBG_TOOLS/app.sh" checkout main && "$DBG_TOOLS/app.sh" build
#   "$DBG_TOOLS/docs-demo.sh"           # makes the workspace, starts the app and a helper
#   "$DBG_TOOLS/docs-demo.sh" helper    # only the helper, for an app that is already running
#   "$DBG_TOOLS/app.sh" drive ci/live/docs-screenshots.live.tsx
#
# The workspace has a small Git history with uncommitted changes, the demo
# package, the edge-case fixtures and a mock agent named "Mock". The helper
# runs outside the window: it types into the first terminal the window opens,
# and once the agent screenshots are done it has that terminal report a
# blocked state (OSC 7501), listen on a port and open a link.
set -euo pipefail

tools=$(cd "$(dirname "$0")" && pwd)
work=${DBG_WORK:-/tmp/linux-debug-work}
repo=$work/outpost
[ -e "$repo/.git" ] || repo=$(git -C "$tools" rev-parse --show-toplevel)
dir=$work/docsdemo
shots=/tmp/live/docs

export XDG_CONFIG_HOME=$work/home/config XDG_STATE_HOME=$work/home/state XDG_CACHE_HOME=$work/home/cache XDG_DATA_HOME=$work/home/data
cli=$repo/target/debug/outpost

# The helper: drives the window's terminals with the outpost CLI.
helper() {
nohup bash -c '
  cli=$1 dir=$2 shots=$3
  cd "$dir"
  export OUTPOST_ROOT=$dir
  term=""
  for i in $(seq 1 600); do
    term=$("$cli" block list 2>/dev/null | awk "\$1 ~ /^terminal:/ { print \$1; exit }") || true
    [ -n "$term" ] && break
    sleep 1
  done
  sleep 3
  "$cli" block send "$term" "PS1=\"\\W \\$ \"; clear" --submit
  sleep 1
  "$cli" block send "$term" "git log --oneline --decorate -3 && ls" --submit
  until [ -f "$shots/explorer-agent-marks.png" ]; do sleep 2; done
  "$cli" block send "$term" "clear; python3 -m http.server 8765 >/dev/null 2>&1 &" --submit
  sleep 2
  "$cli" block send "$term" "printf %b \"\\033]7501;blocked;Approve the migration?\\007\"" --submit
  sleep 8
  "$cli" block send "$term" "outpost open https://example.com/docs" --submit
' _ "$cli" "$dir" "$shots" >"$work/docs-helper.log" 2>&1 &
echo "helper started (log: $work/docs-helper.log)"
}

if [ "${1:-}" = helper ]; then helper; exit 0; fi

"$tools/app.sh" stop
rm -rf "$dir" "$dir.git" "$work/home" "$shots"
mkdir -p "$shots" "$XDG_CONFIG_HOME/outpost"
"$tools/app.sh" demo "$dir" >/dev/null

cd "$dir"
cat >src/tides.py <<'PY'
"""Tide tables for the harbour."""

from dataclasses import dataclass


@dataclass
class Tide:
    hour: int
    height_m: float


def high_tides(tides: list[Tide]) -> list[Tide]:
    """The tides above two metres."""
    return [tide for tide in tides if tide.height_m > 2.0]
PY
mkdir -p docs
printf '# Notes\n\nThe tide table updates every morning.\n' >docs/notes.md
printf 'An old file the agent moves.\n' >old.txt
git add -A
git -c user.name=Demo -c user.email=demo@example.com commit -qm "Start the demo"
# A remote that has the first commit only, so that the status bar has a commit to push.
git init -q --bare "$dir.git"
git remote add origin "$dir.git"
git push -q -u origin main
printf '\nRun `cargo run` to try it.\n' >>README.md
git add README.md
git -c user.name=Demo -c user.email=demo@example.com commit -qm "Say how to run the demo"
git tag v0.1.0
printf '\nSee docs/notes.md for the tide table.\n' >>README.md
printf 'pub fn greeting() -> &'"'"'static str {\n    "hello"\n}\n' >src/lib.rs
cp "$repo/docs/fixtures/edge-cases/sample.zip" "$repo/docs/fixtures/edge-cases/colors.log" data/
mkdir -p .outpost/packages
cp -r "$repo/docs/examples/packages/demo.notes" .outpost/packages/
printf 'buy milk\ncall the plumber\n' >data/todo.note
# A package whose requirement the host lacks, to show it greyed out.
mkdir -p .outpost/packages/demo.graph
cat >.outpost/packages/demo.graph/outpost.json <<'JSON'
{ "outpost": 2, "id": "demo.graph", "name": "Graph view", "version": "0.1.0",
  "description": "Draws the module graph with Graphviz", "requires": ["program:dot-not-installed"],
  "blocks": [{ "kind": "graph", "title": "Module graph", "show": "terminal", "run": ["dot-not-installed", "-V"] }] }
JSON

cat >"$XDG_CONFIG_HOME/outpost/config.json" <<JSON
{ "agents": [{ "name": "Mock", "command": "$repo/target/debug/outpostd", "args": ["--agent-mock", "acp"] }] }
JSON

"$tools/app.sh" start "$dir"
helper
