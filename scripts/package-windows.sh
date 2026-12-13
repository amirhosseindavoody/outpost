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

python3 - "$exe" "$zip" "$version" <<'PY'
import sys
import zipfile

exe, zip_path, version = sys.argv[1:]
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(exe, "outpost.exe")
    archive.writestr("VERSION", version + "\n")
PY

(
  cd "$dist"
  sha256sum "$name.zip" > "$name.zip.sha256"
)
printf '%s\n' "$zip"
