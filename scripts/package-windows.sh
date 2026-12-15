#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
exe=${OUTPOST_WINDOWS_EXE:-$root/windows/target/x86_64-pc-windows-msvc/release/outpost.exe}

if [ ! -f "$exe" ]; then
  echo "No portable Windows client at $exe." >&2
  echo "This computer cannot link that client. rustc needs link.exe and the Windows SDK libraries." >&2
  exit 0
fi

version=$(awk '
  $0 == "[workspace.package]" { found = 1; next }
  found && $1 == "version" { gsub(/"/, "", $3); print $3; exit }
' "$root/Cargo.toml")
case $version in
  ""|*[!A-Za-z0-9._+-]*)
    echo "Cannot read a safe workspace version." >&2
    exit 1
    ;;
esac

dist=${OUTPOST_PACKAGE_DIST:-$root/dist}
mkdir -p "$dist"
name="outpost-$version-x86_64-pc-windows-msvc"
zip=$dist/$name.zip

# The client installs a Linux outpostd on the SSH host, and looks for it next
# to outpost.exe. Ship the static musl build: it runs on any x86_64 Linux.
daemon=${OUTPOST_WINDOWS_DAEMON:-}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if [ -z "$daemon" ]; then
  musl=$dist/outpost-$version-x86_64-unknown-linux-musl.tar.gz
  if [ -f "$musl" ]; then
    tar -xzf "$musl" -C "$tmp" "outpost-$version-x86_64-unknown-linux-musl/outpostd"
    daemon=$tmp/outpost-$version-x86_64-unknown-linux-musl/outpostd
  elif [ -f "$root/target/x86_64-unknown-linux-musl/release/outpostd" ]; then
    daemon=$root/target/x86_64-unknown-linux-musl/release/outpostd
  fi
fi
if [ -z "$daemon" ] || [ ! -f "$daemon" ]; then
  # A Windows client found on its own (package.sh after a local build) is
  # optional: skip it. One named in OUTPOST_WINDOWS_EXE (a release) is not.
  if [ -z "${OUTPOST_WINDOWS_EXE:-}" ]; then
    echo "No x86_64 musl outpostd to ship with $exe. Skip the Windows zip." >&2
    exit 0
  fi
  echo "No x86_64 musl outpostd to ship. Set OUTPOST_WINDOWS_DAEMON, or build the musl archive first." >&2
  exit 1
fi

python3 - "$exe" "$daemon" "$zip" "$version" <<'PY'
import sys
import zipfile

exe, daemon, zip_path, version = sys.argv[1:]
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(exe, "outpost.exe")
    archive.write(daemon, "outpostd")
    archive.writestr("VERSION", version + "\n")
PY

(
  cd "$dist"
  sha256sum "$name.zip" > "$name.zip.sha256"
)
printf '%s\n' "$zip"
