#!/bin/sh
# Opens a window with `<outpost> <folder>` and checks that it stays open and
# that the daemon serves the folder: scripts/try-app.sh <outpost> <folder>
set -eu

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
  GTK_A11Y=none GSK_RENDERER=cairo dbus-run-session -- xvfb-run -a "$outpost" "$folder" > "$log" 2>&1 &
else
  "$outpost" "$folder" > "$log" 2>&1 &
fi
window=$!
tries=0
until pgrep -f "outpostd --socket" > /dev/null; do
  tries=$((tries + 1))
  if [ $tries -gt 60 ] || ! kill -0 $window 2>/dev/null; then
    echo "The window started no daemon:"; cat "$log"; exit 1
  fi
  sleep 1
done
sleep 8
if ! kill -0 $window 2>/dev/null; then
  echo "The window closed by itself:"; cat "$log"; exit 1
fi
cat "$log"
kill $window
pkill -f "outpostd --socket" || true
echo "The window opened $folder and stayed open."
