#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
version=$(awk '
  $0 == "[workspace.package]" { found = 1; next }
  found && $1 == "version" { gsub(/"/, "", $3); print $3; exit }
' "$root/Cargo.toml")
if [ -z "$version" ]; then
  echo "Cannot read the workspace version." >&2
  exit 1
fi

if [ -n "${OUTPOST_PACKAGE_TARGET:-}" ]; then
  triple=$OUTPOST_PACKAGE_TARGET
else
  triple=$(rustc -vV | awk '/^host: / { print $2 }')
fi
if [ -z "$triple" ]; then
  echo "Cannot read the Rust host target." >&2
  exit 1
fi

if [ -n "${OUTPOST_PACKAGE_BIN_DIR:-}" ]; then
  bindir=$OUTPOST_PACKAGE_BIN_DIR
else
  cargo build --locked --release --bin outpost --bin outpostd --manifest-path "$root/Cargo.toml"
  bindir=$root/target/release
fi

for name in outpost outpostd; do
  if [ ! -f "$bindir/$name" ]; then
    echo "Missing $bindir/$name." >&2
    exit 1
  fi
done

name="outpost-$version-$triple"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$name"
cp "$bindir/outpost" "$bindir/outpostd" "$stage/$name/"
printf '%s\n' "$version" > "$stage/$name/VERSION"
(
  cd "$stage/$name"
  sha256sum outpost outpostd VERSION > SHA256SUMS
)

dist=${OUTPOST_PACKAGE_DIST:-$root/dist}
mkdir -p "$dist"
archive="$dist/$name.tar.gz"
tar -C "$stage" -czf "$archive" "$name"
(
  cd "$dist"
  sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
)
printf '%s\n' "$archive"
