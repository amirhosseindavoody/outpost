#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
triple=${OUTPOST_WINDOWS_TARGET:-x86_64-pc-windows-msvc}
case $triple in
  x86_64-*) msiarch=x64 ;;
  # wixl makes no ARM64 MSI, so there the setup program and the ZIP are it.
  aarch64-*) msiarch= ;;
  *) echo "No Windows client for $triple." >&2; exit 1 ;;
esac
exe=${OUTPOST_WINDOWS_EXE:-$root/windows/target/$triple/release/outpost.exe}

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
name="outpost-$version-$triple"
zip=$dist/$name.zip

# The daemon for folders of this computer and of Windows hosts.
own=${OUTPOST_WINDOWS_OWN_DAEMON:-$(dirname "$exe")/outpostd.exe}
if [ ! -f "$own" ]; then own=$root/target/$triple/release/outpostd.exe; fi
if [ ! -f "$own" ]; then
  echo "No outpostd.exe for $triple. Set OUTPOST_WINDOWS_OWN_DAEMON." >&2
  if [ -z "${OUTPOST_WINDOWS_EXE:-}" ]; then exit 0; fi
  exit 1
fi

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

# Signed when the keys for it are there; see scripts/sign-windows.sh.
sign() { if [ -n "${OUTPOST_SIGN_ACCOUNT:-}" ]; then sh "$root/scripts/sign-windows.sh" "$1" >&2; fi; }
sign "$exe"
sign "$own"

python3 - "$exe" "$own" "$daemon" "$zip" "$version" <<'PY'
import sys
import zipfile

exe, own, daemon, zip_path, version = sys.argv[1:]
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(exe, "outpost.exe")
    archive.write(own, "outpostd.exe")
    archive.write(daemon, "outpostd")
    archive.writestr("VERSION", version + "\n")
PY

(
  cd "$dist"
  sha256sum "$name.zip" > "$name.zip.sha256"
)
printf '%s\n' "$zip"

# The installers, where their tools are: NSIS for one person, MSI for a computer
# that an administrator sets up. OUTPOST_ALL_FORMATS=1 makes a missing tool an
# error.
missing() {
  if [ "${OUTPOST_ALL_FORMATS:-}" = 1 ]; then echo "$1 is not installed." >&2; exit 1; fi
  echo "$1 is not installed, so there is no $2." >&2
}
files=$tmp/files
mkdir "$files"
cp "$exe" "$files/outpost.exe"
cp "$own" "$files/outpostd.exe"
cp "$daemon" "$files/outpostd"
cp "$root/LICENSE" "$files/LICENSE.txt"
icon=$root/assets/app/outpost.ico

if command -v makensis >/dev/null; then
  setup=outpost-$version-$triple-setup.exe
  makensis -V2 "-DVERSION=$version" "-DFILES=$files" "-DICON=$icon" "-DOUT=$dist/$setup" "$root/packaging/windows/outpost.nsi" >&2
  sign "$dist/$setup"
  (cd "$dist" && sha256sum "$setup" > "$setup.sha256")
  printf '%s\n' "$dist/$setup"
else missing makensis "installer"; fi

if [ -z "$msiarch" ]; then :
elif command -v wixl >/dev/null && command -v msibuild >/dev/null; then
  msi=outpost-$version-$triple.msi
  rm -f "$dist/$msi"
  wixl -a "$msiarch" -D "VERSION=$version" -D "FILES=$files" -D "ICON=$icon" -o "$dist/$msi" "$root/packaging/windows/outpost.wxs"
  printf 'Environment\tName\tValue\tComponent_\r\ns72\tl255\tL255\ts72\r\nEnvironment\tEnvironment\r\nPath\t=-*PATH\t[~];[INSTALLDIR]\tProgram\r\n' > "$tmp/Environment.idt"
  msibuild "$dist/$msi" -i "$tmp/Environment.idt"
  msibuild "$dist/$msi" \
    -q 'INSERT INTO `InstallExecuteSequence` (`Action`, `Sequence`) VALUES ('"'RemoveEnvironmentStrings'"', 3300)' \
    -q 'INSERT INTO `InstallExecuteSequence` (`Action`, `Sequence`) VALUES ('"'WriteEnvironmentStrings'"', 5200)'
  sign "$dist/$msi"
  (cd "$dist" && sha256sum "$msi" > "$msi.sha256")
  printf '%s\n' "$dist/$msi"
else missing wixl "MSI"; fi
