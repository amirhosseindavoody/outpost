#!/bin/sh
# A tiny full-screen program: a package block that shows in a terminal.
i=0
while [ $i -lt 600 ]; do
  printf '\033[2J\033[H\033[1;36mDemo Notes clock\033[0m\n\n  %s\n\n  block: %s\n  tick %s\n' "$(date +%H:%M:%S)" "$OUTPOST_BLOCK" "$i"
  i=$((i+1)); sleep 1
done
