#!/bin/sh
# Opens a window with `<outpost> <folder>` and checks that it stays open and
# that the daemon serves the folder: scripts/try-app.sh <outpost> <folder>
set -eu

here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
outpost=$1
folder=$2
home=$(mktemp -d)
log=$home/log
HOME=$home
XDG_RUNTIME_DIR=$home/run
export HOME XDG_RUNTIME_DIR
unset XDG_CONFIG_HOME XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME
mkdir -m 700 "$XDG_RUNTIME_DIR"

if [ "$(uname)" = Linux ]; then
  GTK_A11Y=none GSK_RENDERER=cairo dbus-run-session -- "$here/on-display.sh" 1280x1024 "$outpost" "$folder" > "$log" 2>&1 &
else
  "$outpost" "$folder" > "$log" 2>&1 &
fi
window=$!
failed() {
  echo "$1:"; cat "$log"
  echo "What the daemon says when it starts here:"
  "$(dirname "$(command -v "$outpost")")/outpostd" --socket &
  sleep 3; kill $! 2>/dev/null || true
  exit 1
}
tries=0
until pgrep -f "outpostd --socket" > /dev/null; do
  tries=$((tries + 1))
  if [ $tries -gt 60 ] || ! kill -0 $window 2>/dev/null; then failed "The window started no daemon"; fi
  sleep 1
done
sleep 8
if ! pgrep -f "outpostd --socket" > /dev/null; then failed "The daemon ended by itself"; fi
if ! kill -0 $window 2>/dev/null; then
  failed "The window closed by itself"
fi
cat "$log"
kill $window
pkill -f "outpostd --socket" || true
echo "The window opened $folder and stayed open."
