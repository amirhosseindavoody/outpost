#!/usr/bin/env bash
# Saves a PNG of the whole virtual display into $DBG_OUT (or the current
# folder), for a Linux debug session command: "$DBG_TOOLS/screenshot.sh" app
set -euo pipefail
name=${1:-screen}
folder=${DBG_OUT:-$PWD}
import -display "${DISPLAY:-:99}" -window root "$folder/$name.png"
echo "screenshot $name.png ($(identify -format '%wx%h' "$folder/$name.png"))"
