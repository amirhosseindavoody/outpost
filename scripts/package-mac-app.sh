#!/bin/sh
# Builds outpost.app for the processor of this Mac, a disk image with it, and a
# tar.gz with the command line and the daemon alone.
#
#   scripts/package-mac-app.sh [out folder]      default: dist
#
# OUTPOST_LINUX_DAEMONS names a folder with outpostd-linux-x86_64 and
# outpostd-linux-aarch64, which go to Linux hosts over SSH and into containers.
# Without them the app downloads the one it needs from this version's release.
# OUTPOST_MAC_SIGN is a signing identity; without it the app is signed for
# running on this Mac only (ad hoc), and macOS asks before the first start.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
dist=${1:-$root/dist}
mkdir -p "$dist"
dist=$(CDPATH= cd -- "$dist" && pwd)
version=$(awk '$0 == "[workspace.package]" { found = 1; next } found && $1 == "version" { gsub(/"/, "", $3); print $3; exit }' "$root/Cargo.toml")
arch=$(uname -m)
sign=${OUTPOST_MAC_SIGN:--}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

cargo build --locked --release --bin outpost --bin outpostd --manifest-path "$root/Cargo.toml"
bins=${CARGO_TARGET_DIR:-$root/target}/release
(cd "$root" && nsh package --target macos --sign - --icon assets/app/outpost-mac.png -o "$work")
app=$work/outpost.app

# The command line and the daemon, then the seals from the inside out.
mkdir -p "$app/Contents/Resources/bin"
cp "$bins/outpost" "$bins/outpostd" "$app/Contents/Resources/bin/"
if [ -n "${OUTPOST_LINUX_DAEMONS:-}" ]; then
  for linux in x86_64 aarch64; do
    install -m 755 "$OUTPOST_LINUX_DAEMONS/outpostd-linux-$linux" "$app/Contents/Resources/bin/"
  done
fi
if [ "$sign" = - ]; then hardened=; else hardened="--options runtime --timestamp"; fi
# shellcheck disable=SC2086
for part in "$app/Contents/Resources/bin/outpost" "$app/Contents/Resources/bin/outpostd" "$app"; do
  codesign --force $hardened --sign "$sign" "$part"
done
codesign --verify --strict "$app"

image=$work/image
mkdir "$image"
cp -R "$app" "$image/"
ln -s /Applications "$image/Applications"
name=outpost-desktop-$version-macos-$arch.dmg
rm -f "$dist/$name"
hdiutil create -quiet -volname outpost -srcfolder "$image" -format UDZO "$dist/$name"
(cd "$dist" && shasum -a 256 "$name" > "$name.sha256")
echo "$dist/$name"

# The command line and the daemon alone, for a Mac that others reach over SSH.
case $arch in arm64) triple=aarch64-apple-darwin ;; *) triple=$arch-apple-darwin ;; esac
name=outpost-$version-$triple
mkdir "$work/$name"
cp "$app/Contents/Resources/bin/outpost" "$app/Contents/Resources/bin/outpostd" "$root/scripts/install.sh" "$root/scripts/uninstall.sh" "$work/$name/"
printf '%s\n' "$version" > "$work/$name/VERSION"
(cd "$work/$name" && shasum -a 256 outpost outpostd VERSION install.sh uninstall.sh > SHA256SUMS)
tar -C "$work" -czf "$dist/$name.tar.gz" "$name"
(cd "$dist" && shasum -a 256 "$name.tar.gz" > "$name.tar.gz.sha256")
echo "$dist/$name.tar.gz"
