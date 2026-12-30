#!/bin/sh
# Runs a command on a virtual X display of its own:
#
#   scripts/on-display.sh 1440x900 <command> [arguments]
set -eu

size=$1
shift
work=$(mktemp -d)
mkfifo "$work/number"
Xvfb -displayfd 3 -screen 0 "${size}x24" -nolisten tcp 3>"$work/number" >"$work/log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true; rm -rf "$work"' EXIT
# Xvfb writes the number of the display it took once it is ready, or ends.
if ! read -r number < "$work/number"; then
  cat "$work/log" >&2
  exit 1
fi
DISPLAY=:$number "$@"
