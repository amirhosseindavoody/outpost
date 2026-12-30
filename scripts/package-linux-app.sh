#!/bin/sh
# Builds the Linux desktop app as downloads: a tar.gz, a .deb, an .rpm, an Arch
# package and an AppImage. Each holds the window, `outpost` and `outpostd`.
#
#   scripts/package-linux-app.sh [out folder]      default: dist
#
# `pixi run package-linux-app` has all it needs but dpkg-deb. A format whose tool is missing (dpkg-deb, rpmbuild, zstd,
# mksquashfs) is left out with a word about it; with OUTPOST_ALL_FORMATS=1 that
# is an error. OUTPOST_APP_WINDOW names a window that `nsh package --target
# linux` made already.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
dist=${1:-$root/dist}
mkdir -p "$dist"
dist=$(CDPATH= cd -- "$dist" && pwd)
version=$(awk '$0 == "[workspace.package]" { found = 1; next } found && $1 == "version" { gsub(/"/, "", $3); print $3; exit }' "$root/Cargo.toml")
arch=$(uname -m)
id=com.amirhosseindavoody.outpost
home=https://github.com/amirhosseindavoody/outpost
about="Code editor for folders on this computer, over SSH and in containers"
case $arch in
  x86_64) debarch=amd64 ;;
  aarch64) debarch=arm64 ;;
  *) echo "No desktop app for $arch." >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# The command line and the daemon are static, so that the daemon also runs on
# the older systems it is copied to over SSH.
musl=$arch-unknown-linux-musl
cargo build --locked --release --target "$musl" --bin outpost --bin outpostd --manifest-path "$root/Cargo.toml"
bins=${CARGO_TARGET_DIR:-$root/target}/$musl/release

window=${OUTPOST_APP_WINDOW:-}
if [ -z "$window" ]; then
  (cd "$root" && nsh package --target linux -o "$work/window")
  window=$work/window/outpost
fi

# What every format holds, as it goes under /usr.
tree=$work/tree
mkdir -p "$tree/bin" "$tree/lib/outpost/window" "$tree/share/applications" "$tree/share/icons/hicolor/scalable/apps" "$tree/share/metainfo"
install -m 755 "$bins/outpost" "$bins/outpostd" "$tree/bin/"
install -m 755 "$window/outpost" "$tree/lib/outpost/window/outpost"
cp -R "$window/nsh" "$tree/lib/outpost/window/nsh"
# pixi's compiler writes the folder of its own libraries into what it links.
if command -v patchelf >/dev/null; then patchelf --remove-rpath "$tree/lib/outpost/window/outpost"; fi
cp "$root/assets/app/outpost.svg" "$tree/share/icons/hicolor/scalable/apps/$id.svg"
cat > "$tree/share/applications/$id.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=outpost
Comment=$about
Exec=outpost %f
Icon=$id
StartupWMClass=$id
Terminal=false
Categories=Development;IDE;TextEditor;
MimeType=inode/directory;
EOF
cat > "$tree/share/metainfo/$id.metainfo.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>$id</id>
  <name>outpost</name>
  <summary>$about</summary>
  <metadata_license>CC0-1.0</metadata_license>
  <project_license>MIT</project_license>
  <description><p>outpost opens a folder on this computer, on a server over SSH or in a container, with an editor, terminals, Git and coding agents. Terminals keep running on the host when the window closes.</p></description>
  <launchable type="desktop-id">$id.desktop</launchable>
  <url type="homepage">$home</url>
  <releases><release version="$version" date="$(date -u +%F)"/></releases>
</component>
EOF
chmod -R u=rwX,go=rX "$tree"

checked() { (cd "$dist" && sha256sum "$1" > "$1.sha256") && echo "$dist/$1"; }
missing() {
  if [ "${OUTPOST_ALL_FORMATS:-}" = 1 ]; then echo "$1 is not installed." >&2; exit 1; fi
  echo "$1 is not installed, so there is no $2." >&2
}

name=outpost-desktop-$version-linux-$arch
mkdir "$work/tar"
cp -R "$tree" "$work/tar/$name"
printf '%s\n' "$version" > "$work/tar/$name/VERSION"
tar -C "$work/tar" --owner=0 --group=0 --sort=name -czf "$dist/$name.tar.gz" "$name"
checked "$name.tar.gz"

if command -v dpkg-deb >/dev/null; then
  deb=$work/deb
  mkdir -p "$deb/DEBIAN" "$deb/usr"
  cp -R "$tree/." "$deb/usr/"
  cat > "$deb/DEBIAN/control" <<EOF
Package: outpost-desktop
Version: $version
Section: editors
Priority: optional
Architecture: $debarch
Installed-Size: $(du -sk "$tree" | cut -f1)
Maintainer: outpost <outpost@localhost>
Homepage: $home
Depends: libgtk-4-1, curl
Recommends: git, openssh-client
Provides: outpost
Conflicts: outpost
Replaces: outpost
Description: $about
 The outpost window with its command line and workspace daemon.
EOF
  file=outpost-desktop_${version}_$debarch.deb
  dpkg-deb --root-owner-group --build "$deb" "$dist/$file" >/dev/null
  checked "$file"
else missing dpkg-deb "Debian package"; fi

if command -v rpmbuild >/dev/null; then
  cat > "$work/outpost.spec" <<EOF
Name: outpost-desktop
Version: $version
Release: 1
Summary: $about
License: MIT
URL: $home
Requires: gtk4, curl
Recommends: git, openssh-clients
AutoReqProv: no
%global debug_package %{nil}
%global __strip /bin/true
%global _build_id_links none
%description
The outpost window with its command line and workspace daemon.
%install
mkdir -p %{buildroot}/usr
cp -a $tree/. %{buildroot}/usr/
%files
/usr/bin/outpost
/usr/bin/outpostd
/usr/lib/outpost
/usr/share/applications/$id.desktop
/usr/share/icons/hicolor/scalable/apps/$id.svg
/usr/share/metainfo/$id.metainfo.xml
EOF
  rpmbuild --quiet -bb --define "_topdir $work/rpm" --define "_rpmdir $work/rpms" "$work/outpost.spec"
  file=outpost-desktop-$version-1.$arch.rpm
  cp "$work/rpms/$arch/$file" "$dist/$file"
  checked "$file"
else missing rpmbuild "RPM package"; fi

if command -v zstd >/dev/null; then
  pkg=$work/arch
  mkdir -p "$pkg/usr"
  cp -R "$tree/." "$pkg/usr/"
  cat > "$pkg/.PKGINFO" <<EOF
pkgname = outpost-desktop
pkgver = $version-1
pkgdesc = $about
url = $home
builddate = $(date +%s)
packager = outpost
size = $(du -sb "$tree" | cut -f1)
arch = $arch
license = MIT
conflict = outpost
provides = outpost=$version
depend = gtk4
depend = curl
optdepend = git: source control
optdepend = openssh: folders on other computers
EOF
  file=outpost-desktop-$version-1-$arch.pkg.tar.zst
  tar -C "$pkg" --owner=0 --group=0 --sort=name -cf - .PKGINFO usr | zstd -q -19 -f -o "$dist/$file"
  checked "$file"
else missing zstd "Arch package"; fi

if command -v mksquashfs >/dev/null; then
  # The part of an AppImage that mounts the rest, by its hash.
  case $arch in
    x86_64) sum=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d ;;
    aarch64) sum=00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444 ;;
  esac
  curl -fsSL --retry 3 -o "$work/runtime" "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-$arch"
  echo "$sum  $work/runtime" | sha256sum -c - >/dev/null
  dir=$work/AppDir
  mkdir -p "$dir/usr"
  cp -R "$tree/." "$dir/usr/"
  cp "$tree/share/applications/$id.desktop" "$dir/"
  cp "$tree/share/icons/hicolor/scalable/apps/$id.svg" "$dir/"
  ln -s "$id.svg" "$dir/.DirIcon"
  ln -s usr/bin/outpost "$dir/AppRun"
  mksquashfs "$dir" "$work/squashfs" -root-owned -noappend -comp zstd -quiet -no-progress
  file=$name.AppImage
  cat "$work/runtime" "$work/squashfs" > "$dist/$file"
  chmod 755 "$dist/$file"
  checked "$file"
else missing mksquashfs AppImage; fi
