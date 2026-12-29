#!/bin/sh
set -eu

prefix=${PREFIX:-$HOME/.local}
from=

while [ $# -gt 0 ]; do
  case $1 in
    --prefix)
      prefix=$2
      shift 2
      ;;
    --from)
      from=$2
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$from" ]; then
  from=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
fi

if [ -z "$from" ] || [ -z "$prefix" ]; then
  echo "Usage: install.sh [--from DIR] [--prefix DIR]" >&2
  exit 2
fi

cd "$from"
if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS >/dev/null; else shasum -a 256 -c SHA256SUMS >/dev/null; fi
version=$(tr -d '\r\n' < VERSION)
case $version in
  ""|*[!A-Za-z0-9._-]*)
    echo "VERSION is not a safe version string." >&2
    exit 1
    ;;
esac

mkdir -p "$prefix/bin" "$prefix/share/outpost"
cp outpost outpostd "$prefix/bin/"
chmod 755 "$prefix/bin/outpost" "$prefix/bin/outpostd"
cat > "$prefix/share/outpost/installed.txt" <<EOF
version $version
bin/outpost
bin/outpostd
EOF
printf '%s\n' "$prefix"
