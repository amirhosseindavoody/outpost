#!/usr/bin/env bash
# Drive a live GitHub Actions Windows runner, one PowerShell command at a time.
# As scripts/linux-debug.sh it drives an Ubuntu runner with a virtual display
# instead, one bash command at a time.
#
#   scripts/windows-debug.sh start [--minutes N] [--idle N]
#   scripts/windows-debug.sh run [--timeout S] [-f FILE | -] [COMMAND...]
#   scripts/windows-debug.sh shot [NAME]
#   scripts/windows-debug.sh put LOCAL_FILE [NAME]
#   scripts/windows-debug.sh status
#   scripts/windows-debug.sh stop
#
# The session lives on the branch claude/windows-debug (claude/linux-debug).
# Commands and their output go through it, and the repository is public: never
# send secrets. Needs git with push access to the repository, and jq. See
# docs/windows-debug.md.
set -euo pipefail

os=${DEBUG_OS:-windows}
case $os in
    windows) ext=ps1 ;;
    linux) ext=sh ;;
    *) echo "debug: DEBUG_OS must be windows or linux" >&2; exit 2 ;;
esac
name=$os-debug
io=.$name
remote=${WINDOWS_DEBUG_REMOTE:-origin}
branch=${WINDOWS_DEBUG_BRANCH:-claude/$name}
root=$(git rev-parse --show-toplevel)
common=$(git rev-parse --path-format=absolute --git-common-dir)
tree=${WINDOWS_DEBUG_TREE:-$common/$name}
out=${WINDOWS_DEBUG_OUT:-$root/target/$name}
poll=${WINDOWS_DEBUG_POLL:-3}

die() { echo "$name: $*" >&2; exit 2; }
note() { echo "$name: $*" >&2; }
g() { git -C "$tree" "$@"; }

branch_exists() { git ls-remote --exit-code --heads "$remote" "$branch" >/dev/null 2>&1; }

# Brings the local copy of the session branch up to date. Fails once the runner
# has deleted the branch, which it does when the session ends.
sync() {
    [ -d "$tree" ] || attach
    g fetch -q "$remote" "+refs/heads/$branch:refs/$name/remote" 2>/dev/null || return 1
    g rebase -q refs/$name/remote >/dev/null
}

attach() {
    branch_exists || die "no session is running (start one with: $0 start)"
    git worktree prune
    git fetch -q "$remote" "+refs/heads/$branch:refs/$name/remote"
    git worktree add -q --detach "$tree" refs/$name/remote
}

publish() {
    g add -A -- $io
    g diff --cached --quiet && return 0
    g commit -q -m "$1"
    local i
    for i in 1 2 3 4 5 6 7 8; do
        g push -q "$remote" "HEAD:refs/heads/$branch" >/dev/null 2>&1 && return 0
        sleep "$i"
        sync || die "the session branch is gone; the session has ended"
    done
    die "could not push to $branch"
}

status_field() { jq -r ".$1 // empty" "$tree/$io/status.json" 2>/dev/null || true; }

cmd_start() {
    local minutes=60 idle=30
    while [ $# -gt 0 ]; do
        case $1 in
            --minutes) minutes=$2; shift 2 ;;
            --idle) idle=$2; shift 2 ;;
            *) die "unknown option $1" ;;
        esac
    done
    branch_exists && die "the branch $branch exists, so a session is already running or starting; see: $0 status"
    git show HEAD:.github/workflows/windows-debug.yml 2>/dev/null | grep -q "claude/$name" ||
        die "HEAD has no .github/workflows/windows-debug.yml for $os; start from a commit that has it"

    if [ -d "$tree" ]; then git worktree remove --force "$tree"; fi
    git worktree prune
    git worktree add -q --detach "$tree" HEAD
    mkdir -p "$tree/$io"
    jq -n --argjson m "$minutes" --argjson i "$idle" --arg at "$(date -u +%FT%TZ)" \
        '{minutes: $m, idle_minutes: $i, requested_at: $at}' >"$tree/$io/start.json"
    g add $io/start.json
    g commit -q -m "$name: start a session"
    local pushed
    pushed=$(g push -q "$remote" "HEAD:refs/heads/$branch" 2>&1) || die "could not push $branch: $pushed"
    note "asked GitHub for a $os runner; waiting for it to be ready"

    local waited=0
    while [ $waited -lt 900 ]; do
        sleep 5; waited=$((waited + 5))
        sync || die "the session branch disappeared before the runner was ready"
        if [ "$(status_field state)" = ready ]; then
            note "ready after ${waited}s: $(status_field image), until $(status_field deadline)"
            note "run: $(status_field run_url)"
            return 0
        fi
    done
    die "no runner after 15 minutes; check the repository's Actions tab"
}

cmd_run() {
    local timeout=300 file="" script
    while [ $# -gt 0 ]; do
        case $1 in
            --timeout) timeout=$2; shift 2 ;;
            -f) file=$2; shift 2 ;;
            -) file=/dev/stdin; shift ;;
            --) shift; break ;;
            *) break ;;
        esac
    done
    if [ -n "$file" ]; then script=$(cat "$file"); else script="$*"; fi
    [ -n "$script" ] || die "no command given"

    sync || die "no session is running"
    [ "$(status_field state)" = ready ] || die "the session is not ready (state: $(status_field state) $(status_field reason))"

    local id
    id=$(date -u +%Y%m%dT%H%M%SZ)-$(printf %04x $((RANDOM)))
    mkdir -p "$tree/$io/cmd"
    printf '# timeout: %s\n%s\n' "$timeout" "$script" >"$tree/$io/cmd/$id.$ext"
    publish "$name: command $id"

    local result="$tree/$io/out/$id/result.json" limit=$((timeout + 180)) start=$SECONDS
    until [ -f "$result" ]; do
        [ $((SECONDS - start)) -lt $limit ] || die "no result for $id after ${limit}s"
        sleep "$poll"
        if ! sync; then die "the session ended before $id finished"; fi
        if [ "$(status_field state)" = stopped ] && [ ! -f "$result" ]; then
            die "the session stopped ($(status_field reason)) before $id ran"
        fi
    done

    mkdir -p "$out"
    rm -rf "${out:?}/$id"
    cp -r "$tree/$io/out/$id" "$out/$id"
    cat "$out/$id/stdout.txt" 2>/dev/null || true
    if [ -s "$out/$id/stderr.txt" ]; then cat "$out/$id/stderr.txt" >&2; fi
    local extra
    extra=$(cd "$out/$id" && ls | grep -v -x -e stdout.txt -e stderr.txt -e result.json || true)
    [ -z "$extra" ] || note "files from $id in $out/$id: $(echo $extra)"
    note "$id took $(jq -r .seconds "$result")s on the runner, $((SECONDS - start))s in all"
    if [ "$(jq -r .timed_out "$result")" = true ]; then die "$id timed out after ${timeout}s"; fi
    local code
    code=$(jq -r '.exit_code // 1' "$result")
    if [ "$code" -ge 0 ] 2>/dev/null && [ "$code" -le 255 ]; then return "$code"; fi
    note "$id exited with $code"
    return 1
}

cmd_shot() {
    local shot=${1:-screen}
    if [ "$os" = linux ]; then
        cmd_run --timeout 60 "\"\$DBG_TOOLS/screenshot.sh\" '$shot'"
    else
        cmd_run --timeout 60 "& \"\$env:DBG_TOOLS/screenshot.ps1\" '$shot'"
    fi
}

cmd_put() {
    local src=$1 dest=${2:-$(basename "$1")}
    [ -f "$src" ] || die "no file $src"
    sync || die "no session is running"
    mkdir -p "$tree/$io/in"
    cp "$src" "$tree/$io/in/$dest"
    publish "$name: file $dest"
    note "commands can read it as \$DBG_IN/$dest"
}

cmd_status() {
    if ! sync; then echo "no session is running"; return 1; fi
    cat "$tree/$io/status.json" 2>/dev/null || echo '{"state": "starting"}'
    echo "commands sent: $(ls "$tree/$io/cmd" 2>/dev/null | wc -l), finished: $(ls "$tree/$io/out" 2>/dev/null | wc -l)"
}

cmd_stop() {
    sync || { note "no session is running"; return 0; }
    date -u +%FT%TZ >"$tree/$io/stop"
    publish "$name: stop"
    local waited=0
    while [ $waited -lt 180 ] && branch_exists; do sleep 5; waited=$((waited + 5)); done
    if branch_exists; then
        note "asked the runner to stop; the branch is still there after 3 minutes"
    else
        note "the session has ended and its branch is deleted"
        git worktree remove --force "$tree" 2>/dev/null || true
    fi
}

case ${1:-} in
    start) shift; cmd_start "$@" ;;
    run) shift; cmd_run "$@" ;;
    shot) shift; cmd_shot "$@" ;;
    put) shift; cmd_put "$@" ;;
    status) cmd_status ;;
    stop) cmd_stop ;;
    *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
