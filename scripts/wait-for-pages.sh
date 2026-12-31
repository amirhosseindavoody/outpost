#!/bin/sh
# Waits until GitHub Pages has built the commit given of the gh-pages branch and
# it is live. A push made with a workflow's own token doesn't always start a
# Pages build, so this asks for one when none has started after a minute. Asking
# at once would build the website twice.
#
#   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo scripts/wait-for-pages.sh COMMIT
set -eu

commit=${1:?give the commit of gh-pages}
builds=repos/${GITHUB_REPOSITORY:?}/pages/builds

latest() {
  gh api "$builds/latest" --jq '.commit + " " + .status + " " + (.error.message // "")'
}

i=0
while [ "$i" -lt 80 ]; do
  state=$(latest || true)
  case $state in
    "$commit built"*) echo "The website is live at $commit."; exit 0 ;;
    "$commit errored"*) echo "GitHub Pages could not build it: $state" >&2; exit 1 ;;
  esac
  case $i,$state in
    4,"$commit "*) ;;
    4,*)
      gh api -X POST "$builds" --jq '"asked for a build: " + .status' ||
        echo "Pages took no request for a build; the push may have started one." ;;
  esac
  i=$((i + 1))
  sleep "${WAIT_SECONDS:-15}"
done
echo "GitHub Pages has not finished after 20 minutes. Last state: $state" >&2
exit 1
