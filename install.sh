#!/bin/sh
# Install the latest outpost command line and daemon on Linux or macOS.
#
#   curl -fsSL https://raw.githubusercontent.com/amirhosseindavoody/outpost/main/install.sh | sh
#
# It downloads the archive for this machine from GitHub Releases,
# checks it against its .sha256 file, and installs `outpost` and `outpostd` into
# $PREFIX/bin (default ~/.local/bin) with the archive's own install.sh.
#
# Settings, as environment variables:
#   OUTPOST_VERSION  a release tag such as v0.6.0 (default: the latest release)
#   OUTPOST_LIBC     musl (default) or gnu, on Linux
#   PREFIX           install prefix (default: ~/.local)
set -eu

repo=amirhosseindavoody/outpost
prefix=${PREFIX:-$HOME/.local}
libc=${OUTPOST_LIBC:-musl}

fail() {
  echo "outpost install: $*" >&2
  exit 1
}

command -v curl >/dev/null 2>&1 || fail "curl is not installed."
command -v tar >/dev/null 2>&1 || fail "tar is not installed."
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | awk '{ print $1 }'; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | awk '{ print $1 }'; }
else
  fail "sha256sum or shasum is needed to check the download."
fi

case $(uname -s) in
  Linux) system=unknown-linux-$libc ;;
  Darwin) system=apple-darwin ;;
  *) fail "this script installs the Linux and macOS releases. On Windows, use install.ps1." ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *) fail "there is no release for $(uname -m) yet. Build from source instead: see docs/building.md." ;;
esac
case $libc in
  musl | gnu) ;;
  *) fail "OUTPOST_LIBC must be musl or gnu, not '$libc'." ;;
esac

tag=${OUTPOST_VERSION:-}
if [ -z "$tag" ]; then
  # GitHub redirects /releases/latest to /releases/tag/<tag>.
  url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest") \
    || fail "could not reach GitHub to find the latest release."
  tag=${url##*/}
fi
case $tag in
  v[0-9]*) ;;
  *) fail "could not find the latest release (got '$tag')." ;;
esac
case ${tag#v} in
  *[!A-Za-z0-9._+-]*) fail "the release tag '$tag' is not a safe version." ;;
esac
version=${tag#v}

name="outpost-$version-$arch-$system"
base="https://github.com/$repo/releases/download/$tag"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT TERM

echo "Downloading outpost $version ($arch-$system)..." >&2
curl -fsSL --retry 3 -o "$tmp/$name.tar.gz" "$base/$name.tar.gz" \
  || fail "could not download $base/$name.tar.gz."
curl -fsSL --retry 3 -o "$tmp/$name.tar.gz.sha256" "$base/$name.tar.gz.sha256" \
  || fail "could not download $base/$name.tar.gz.sha256."

expected=$(awk '{ print $1; exit }' "$tmp/$name.tar.gz.sha256")
actual=$(sha256 "$tmp/$name.tar.gz")
[ -n "$expected" ] && [ "$expected" = "$actual" ] \
  || fail "the SHA256 of $name.tar.gz does not match its .sha256 file. Nothing was installed."

tar -xzf "$tmp/$name.tar.gz" -C "$tmp"
[ -f "$tmp/$name/install.sh" ] || fail "the archive has no install.sh."
sh "$tmp/$name/install.sh" --from "$tmp/$name" --prefix "$prefix" >/dev/null

echo "Installed outpost $version into $prefix/bin." >&2
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *) echo "Add $prefix/bin to your PATH to run outpost, for example in ~/.profile:
  export PATH=\"$prefix/bin:\$PATH\"" >&2 ;;
esac
