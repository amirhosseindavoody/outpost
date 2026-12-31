#!/usr/bin/env bash
# Builds and runs the outpost desktop app on a Linux debug session's virtual
# display, and drives it with nsh test --attach. Every run uses its own config
# and state folders under $DBG_WORK/home, so nothing carries over from the
# runner's own files.
#
#   "$DBG_TOOLS/app.sh" checkout REF       # checks out a branch or commit of origin to build
#   "$DBG_TOOLS/app.sh" build              # cargo build --locked
#   "$DBG_TOOLS/app.sh" demo [DIR]         # makes a small project at DIR (default $DBG_WORK/demo)
#   "$DBG_TOOLS/app.sh" start [DIR]        # starts outpost on DIR and waits for its window
#   "$DBG_TOOLS/app.sh" drive FILE.tsx     # runs a test file against the running app
#   "$DBG_TOOLS/app.sh" check              # nsh check and nsh test, as CI runs them
#   "$DBG_TOOLS/app.sh" log                # the app's log so far
#   "$DBG_TOOLS/app.sh" stop
set -euo pipefail

session=${GITHUB_WORKSPACE:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}
# The compiler, GTK and Native Shell are in pixi's environment.
[ -n "${PIXI_IN_SHELL:-}" ] || exec pixi run --manifest-path "$session/pixi.toml" "$(realpath "$0")" "$@"
work=${DBG_WORK:-/tmp/linux-debug-work}
# What gets built: a checkout of its own (see checkout) once there is one, so
# that the session's own branch stays clean for the runner; else the session's.
repo=$session
[ -d "$work/outpost/.git" ] || [ -f "$work/outpost/.git" ] && repo=$work/outpost
home=$work/home
mkdir -p "$home/config" "$home/state" "$home/cache" "$home/data"
export XDG_CONFIG_HOME=$home/config XDG_STATE_HOME=$home/state XDG_CACHE_HOME=$home/cache XDG_DATA_HOME=$home/data
export DISPLAY=${DISPLAY:-:99}
cd "$repo"

demo() {
    local dir=${1:-$work/demo}
    mkdir -p "$dir/src" "$dir/data"
    cat >"$dir/README.md" <<'MD'
# Demo project

A small project for trying outpost by hand.
MD
    printf 'fn main() {\n    println!("hello from outpost");\n}\n' >"$dir/src/main.rs"
    printf 'city,country,population\nTokyo,Japan,37400068\nDelhi,India,28514000\nShanghai,China,25582000\n' >"$dir/data/cities.csv"
    printf 'name\tscore\nada\t98\nlinus\t91\n' >"$dir/data/scores.tsv"
    printf '{"name":"outpost","blocks":["editor","files","agent"],"nested":{"depth":2}}' >"$dir/data/minified.json"
    head -c 4096 /dev/urandom >"$dir/data/firmware.bin"
    convert -size 320x200 gradient:'#416fd2-#f7c948' "$dir/data/dunes.png" 2>/dev/null || true
    convert -size 120x80 plasma:fractal "$dir/data/photo.jpg" 2>/dev/null && cp "$dir/data/photo.jpg" "$dir/data/photo.txt" || true
    printf '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="50" fill="#416fd2"/><text x="60" y="68" font-size="22" text-anchor="middle" fill="white">outpost</text></svg>' >"$dir/data/logo.svg"
    ln -sf missing.txt "$dir/data/dangling"
    # A CSV over 1 MiB, to page through.
    awk 'BEGIN { print "city,country,population"; for (i = 1; i <= 60000; i++) printf "City %d,Country %d,%d\n", i, i % 200, 1000 + i * 7 }' >"$dir/data/big.csv"
    head -n 1001 "$dir/data/big.csv" >"$dir/data/cities.csv"
    [ -d "$dir/.git" ] || git -C "$dir" -c init.defaultBranch=main init -q
    echo "$dir"
}

case ${1:-} in
    checkout)
        shift
        ref=${1:?checkout needs a branch or commit}
        git -C "$session" fetch -q origin "$ref"
        sha=$(git -C "$session" rev-parse FETCH_HEAD)
        if [ -e "$work/outpost/.git" ]; then
            git -C "$work/outpost" checkout -q --detach "$sha"
        else
            git -C "$session" worktree add -q --detach "$work/outpost" "$sha"
        fi
        git -C "$work/outpost" log --oneline -1
        ;;
    build)
        cargo build --locked
        ;;
    demo)
        shift; demo "$@"
        ;;
    start)
        shift
        dir=${1:-$work/demo}
        [ -d "$dir" ] || demo "$dir" >/dev/null
        "$0" stop
        # With settings on disk it is no first launch, which would ask first.
        settings=${XDG_CONFIG_HOME:-$HOME/.config}/outpost/client.json
        [ -e "$settings" ] || { mkdir -p "$(dirname "$settings")" && echo '{}' >"$settings"; }
        # The first start builds the desktop app, which takes many minutes.
        limit=${DBG_START_MINUTES:-15}
        nohup dbus-run-session -- ./target/debug/outpost "$dir" >"$work/app.log" 2>&1 &
        echo $! >"$work/app.pid"
        for i in $(seq 1 $((limit * 120))); do
            if win=$(xdotool search --onlyvisible --name outpost 2>/dev/null | head -1) && [ -n "$win" ]; then
                echo "outpost window is up after $((i / 2))s"
                sleep 3
                # With no window manager the first size never reaches the
                # app; set it again so it lays out at the window's size.
                xdotool windowsize "$win" 1200 760
                sleep 1
                exit 0
            fi
            sleep 0.5
        done
        echo "no outpost window after $limit minutes; log:" >&2
        tail -50 "$work/app.log" >&2
        exit 1
        ;;
    drive)
        shift
        mkdir -p /tmp/live
        # Since nsh 0.11, nsh test --attach runs no test files: it takes steps
        # on standard input and puts them inside a test of its own, in a file
        # under .nsh/test that imports expect, open and test. The steps sent
        # here close that test, bring the file's own tests (its paths to
        # App.tsx fit there too) and open one more for the wrapper to close.
        file=${1:?drive needs a test file}
        shift
        [ -f "$file" ] || { echo "no file $file" >&2; exit 2; }
        {
            echo '});'
            grep -v '^import .* from "nsh/test";$' "$file"
            echo 'test("the end of the file", async () => {'
        } | nsh test --attach App.tsx "$@"
        if [ -n "${DBG_OUT:-}" ]; then cp /tmp/live/*.png "$DBG_OUT/" 2>/dev/null || true; rm -f /tmp/live/*.png; fi
        ;;
    check)
        nsh check
        nsh test
        ;;
    log)
        cat "$work/app.log"
        ;;
    stop)
        if [ -f "$work/app.pid" ]; then kill "$(cat "$work/app.pid")" 2>/dev/null || true; fi
        pkill -f "nsh run" 2>/dev/null || true
        pkill -f "target/debug/outpost " 2>/dev/null || true
        pkill -x outpostd 2>/dev/null || true
        for i in $(seq 1 20); do xdotool search --onlyvisible --name outpost >/dev/null 2>&1 || break; sleep 0.5; done
        ;;
    *)
        sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
        exit 2
        ;;
esac
