#!/usr/bin/env bash
# Drive a live GitHub Actions Ubuntu runner with a virtual display, one bash
# command at a time. Same commands as scripts/windows-debug.sh; see
# docs/windows-debug.md.
DEBUG_OS=linux exec "$(dirname "$0")/windows-debug.sh" "$@"
