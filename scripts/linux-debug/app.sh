#!/usr/bin/env bash
# Builds and runs the outpost desktop app on a Linux debug session's virtual
# display, and drives it with nsh test --attach. Every run uses its own config
# and state folders under $DBG_WORK/home, so nothing carries over from the
# runner's own files.
#
#   "$DBG_TOOLS/app.sh" build              # cargo build --locked
#   "$DBG_TOOLS/app.sh" demo [DIR]         # makes a small project at DIR (default $DBG_WORK/demo)
#   "$DBG_TOOLS/app.sh" start [DIR]        # starts outpost on DIR and waits for its window
#   "$DBG_TOOLS/app.sh" drive FILE.tsx     # runs a test file against the running app
#   "$DBG_TOOLS/app.sh" check              # nsh check and nsh test, as CI runs them
#   "$DBG_TOOLS/app.sh" log                # the app's log so far
#   "$DBG_TOOLS/app.sh" stop
set -euo pipefail

repo=${GITHUB_WORKSPACE:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}
work=${DBG_WORK:-/tmp/linux-debug-work}
home=$work/home
mkdir -p "$home/config" "$home/state" "$home/cache" "$home/data"
export XDG_CONFIG_HOME=$home/config XDG_STATE_HOME=$home/state XDG_CACHE_HOME=$home/cache XDG_DATA_HOME=$home/data
export DISPLAY=${DISPLAY:-:99}
export PATH="$HOME/.cargo/bin:$HOME/.nsh/bin:$PATH"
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
    convert -size 160x100 gradient:'#416fd2-#f7c948' "$dir/data/dunes.png" 2>/dev/null || true
    [ -d "$dir/.git" ] || git -C "$dir" -c init.defaultBranch=main init -q
    echo "$dir"
}

case ${1:-} in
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
        pkill -f "nsh run $repo" 2>/dev/null || true
        nohup dbus-run-session -- ./target/debug/outpost "$dir" >"$work/app.log" 2>&1 &
        echo $! >"$work/app.pid"
        for i in $(seq 1 1800); do
            if xdotool search --onlyvisible --name outpost >/dev/null 2>&1; then
                echo "outpost window is up after $((i / 2))s"
                sleep 3
                exit 0
            fi
            sleep 0.5
        done
        echo "no outpost window after 15 minutes; log:" >&2
        tail -50 "$work/app.log" >&2
        exit 1
        ;;
    drive)
        shift
        nsh test --attach "$@"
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
        pkill -f "nsh run $repo" 2>/dev/null || true
        pkill -x outpostd 2>/dev/null || true
        ;;
    *)
        sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
        exit 2
        ;;
esac
