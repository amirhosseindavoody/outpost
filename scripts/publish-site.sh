#!/bin/sh
# Builds the website from site/ and docs/manual into a checkout of the gh-pages
# branch and commits it there. It does not push.
#
#   scripts/publish-site.sh PAGES [VIDEO]
#
# PAGES is the checkout of gh-pages. VIDEO is the folder that
# scripts/intro-video/record.py wrote: intro.mp4, poster.jpg and VERSION.
# Without a complete VIDEO the site keeps the video it has. While it has none,
# the page is published without the video's section.
set -eu

pages=${1:?give the checkout of gh-pages}
video=${2:-}
repo=$(cd "$(dirname "$0")/.." && pwd)
pages=$(cd "$pages" && pwd)

if [ ! -f "$pages/index.html" ] || [ ! -e "$pages/.git" ] || [ "$pages" = "$repo" ]; then
  echo "$pages is not a checkout of the gh-pages branch." >&2
  exit 1
fi

# Everything but the video is made from this repository, so files that left it go too.
find "$pages" -mindepth 1 -maxdepth 1 \
  ! -name .git ! -name .nojekyll ! -name CNAME ! -name video -exec rm -rf {} +
cp -R "$repo/site/." "$pages/"
python3 "$repo/scripts/manual/build.py" "$pages/manual"

complete() {
  [ -s "$1/intro.mp4" ] && [ -s "$1/poster.jpg" ] && [ -s "$1/VERSION" ]
}

if [ -n "$video" ] && complete "$video"; then
  mkdir -p "$pages/video"
  cp "$video/intro.mp4" "$video/poster.jpg" "$video/VERSION" "$pages/video/"
  echo "The site gets the video of outpost $(cat "$pages/video/VERSION")."
elif complete "$pages/video"; then
  echo "No new video: the site keeps the one of outpost $(cat "$pages/video/VERSION")."
else
  echo "No video yet: the site goes out without its section."
fi

if complete "$pages/video"; then
  version=$(cat "$pages/video/VERSION")
  case $version in
    *[!A-Za-z0-9.+-]*) echo "'$version' is not a version." >&2; exit 1 ;;
  esac
  sed -e "/<!-- intro-video:start -->/,/<!-- intro-video:end -->/s/VERSION/$version/g" \
    "$pages/index.html" >"$pages/index.html.new"
else
  sed -e '/<!-- intro-video:start -->/,/<!-- intro-video:end -->/d' \
    "$pages/index.html" >"$pages/index.html.new"
fi
mv "$pages/index.html.new" "$pages/index.html"

git -C "$pages" add -A
if git -C "$pages" diff --cached --quiet; then
  echo "The site is already up to date."
else
  git -C "$pages" commit -q -m "Publish site from $(git -C "$repo" rev-parse --short HEAD)"
  git -C "$pages" show --stat --format='%h %s' HEAD
fi
