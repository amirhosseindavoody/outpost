#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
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
export OUTPOST_PACKAGE_DIST=$dist
target_root=${CARGO_TARGET_DIR:-$root/target}

cleanup() {
  rm -rf "$stage"
  if [ -n "${debroot:-}" ]; then
    rm -rf "$debroot"
  fi
}

write_deb() {
  triple=$1
  payload=$2
  if ! command -v dpkg-deb >/dev/null 2>&1; then
    echo "dpkg-deb is not installed. Skip the .deb package." >&2
    return 0
  fi
  case $triple in
    x86_64-unknown-linux-gnu) debarch=amd64 ;;
    aarch64-unknown-linux-gnu) debarch=arm64 ;;
    *)
      echo "No Debian architecture for $triple. Skip the .deb package." >&2
      return 0
      ;;
  esac
  debroot=$(mktemp -d)
  if ! (
    mkdir -p "$debroot/DEBIAN" "$debroot/usr/bin"
    cp "$payload/outpost" "$payload/outpostd" "$debroot/usr/bin/"
    chmod 755 "$debroot/usr/bin/outpost" "$debroot/usr/bin/outpostd"
    cat > "$debroot/DEBIAN/control" <<EOF
Package: outpost
Version: $version
Section: utils
Priority: optional
Architecture: $debarch
Maintainer: Outpost <outpost@localhost>
Description: Code editor client and workspace daemon
 outpost opens a workspace. outpostd serves files, Git, and terminals.
EOF
    dpkg-deb --root-owner-group --build "$debroot" "$dist/outpost_${version}_${debarch}.deb" >/dev/null
  ); then
    return 1
  fi
  rm -rf "$debroot"
  debroot=
  (
    cd "$dist"
    sha256sum "outpost_${version}_${debarch}.deb" > "outpost_${version}_${debarch}.deb.sha256"
  )
}

package_bindir() (
  set -eu
  triple=$1
  bindir=$2
  for bin in outpost outpostd; do
    if [ ! -f "$bindir/$bin" ]; then
      echo "Missing $bindir/$bin." >&2
      exit 1
    fi
  done
  name="outpost-$version-$triple"
  stage=$(mktemp -d)
  debroot=
  trap cleanup EXIT
  mkdir -p "$stage/$name"
  cp "$bindir/outpost" "$bindir/outpostd" "$stage/$name/"
  chmod 755 "$stage/$name/outpost" "$stage/$name/outpostd"
  # pixi's compiler writes the folder of its own libraries into what it links.
  for bin in outpost outpostd; do
    if [ -n "$(patchelf --print-rpath "$stage/$name/$bin" 2>/dev/null)" ]; then
      patchelf --remove-rpath "$stage/$name/$bin"
    fi
  done
  cp "$root/scripts/install.sh" "$root/scripts/uninstall.sh" "$stage/$name/"
  chmod 755 "$stage/$name/install.sh" "$stage/$name/uninstall.sh"
  printf '%s\n' "$version" > "$stage/$name/VERSION"
  (
    cd "$stage/$name"
    sha256sum outpost outpostd VERSION install.sh uninstall.sh > SHA256SUMS
  )
  archive="$dist/$name.tar.gz"
  tar -C "$stage" -czf "$archive" "$name"
  (
    cd "$dist"
    sha256sum "$name.tar.gz" > "$name.tar.gz.sha256"
  )
  write_deb "$triple" "$stage/$name"
  printf '%s\n' "$archive"
)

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
  package_bindir "$triple" "$OUTPOST_PACKAGE_BIN_DIR"
else
  cargo build --locked --release --bin outpost --bin outpostd --manifest-path "$root/Cargo.toml"
  package_bindir "$triple" "$target_root/release"
  if [ -z "${OUTPOST_PACKAGE_TARGET:-}" ]; then
    for musl in x86_64-unknown-linux-musl aarch64-unknown-linux-musl; do
      if [ -d "$(rustc --print sysroot)/lib/rustlib/$musl/lib" ]; then
        echo "Building static musl binaries for $musl." >&2
        cargo build --locked --release --target "$musl" --bin outpost --bin outpostd --manifest-path "$root/Cargo.toml"
        package_bindir "$musl" "$target_root/$musl/release"
      fi
    done
  fi
fi

sh "$root/scripts/package-windows.sh" >&2
