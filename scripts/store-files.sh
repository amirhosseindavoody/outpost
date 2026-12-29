#!/bin/sh
# Writes what package stores ask for: a Homebrew cask, a Scoop manifest, winget
# manifests and an Arch PKGBUILD, for a release whose files are in <dist>.
#
#   scripts/store-files.sh <dist> <out folder>
#
# They are ready to hand in; doing that is up to whoever owns the project's
# name there. See docs/building.md.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
dist=$1
out=$2
version=$(awk '$0 == "[workspace.package]" { found = 1; next } found && $1 == "version" { gsub(/"/, "", $3); print $3; exit }' "$root/Cargo.toml")
home=https://github.com/amirhosseindavoody/outpost
files=$home/releases/download/v$version
about="Code editor for folders on this computer, over SSH and in containers"

sum() {
  [ -s "$dist/$1.sha256" ] || { echo "Missing $dist/$1.sha256." >&2; exit 1; }
  cut -d' ' -f1 "$dist/$1.sha256"
}
upper() { sum "$1" | tr 'a-f' 'A-F'; }

mkdir -p "$out/homebrew" "$out/scoop" "$out/winget" "$out/arch"

cat > "$out/homebrew/outpost.rb" <<EOF
cask "outpost" do
  arch arm: "arm64", intel: "x86_64"

  version "$version"
  sha256 arm:   "$(sum "outpost-desktop-$version-macos-arm64.dmg")",
         intel: "$(sum "outpost-desktop-$version-macos-x86_64.dmg")"

  url "$home/releases/download/v#{version}/outpost-desktop-#{version}-macos-#{arch}.dmg"
  name "outpost"
  desc "$about"
  homepage "$home"

  app "outpost.app"
  binary "#{appdir}/outpost.app/Contents/Resources/bin/outpost"

  zap trash: ["~/.config/outpost", "~/.local/state/outpost", "~/.cache/outpost"]
end
EOF

x64=outpost-$version-x86_64-pc-windows-msvc
arm=outpost-$version-aarch64-pc-windows-msvc
cat > "$out/scoop/outpost.json" <<EOF
{
  "version": "$version",
  "description": "$about",
  "homepage": "$home",
  "license": "MIT",
  "architecture": {
    "64bit": { "url": "$files/$x64.zip", "hash": "$(sum "$x64.zip")" },
    "arm64": { "url": "$files/$arm.zip", "hash": "$(sum "$arm.zip")" }
  },
  "bin": "outpost.exe",
  "shortcuts": [["outpost.exe", "outpost"]],
  "checkver": "github",
  "autoupdate": {
    "architecture": {
      "64bit": { "url": "$home/releases/download/v\$version/outpost-\$version-x86_64-pc-windows-msvc.zip" },
      "arm64": { "url": "$home/releases/download/v\$version/outpost-\$version-aarch64-pc-windows-msvc.zip" }
    },
    "hash": { "url": "\$url.sha256" }
  }
}
EOF

id=amirhosseindavoody.outpost
cat > "$out/winget/$id.yaml" <<EOF
PackageIdentifier: $id
PackageVersion: $version
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.9.0
EOF
cat > "$out/winget/$id.installer.yaml" <<EOF
PackageIdentifier: $id
PackageVersion: $version
InstallerType: nullsoft
Scope: user
UpgradeBehavior: install
Installers:
  - Architecture: x64
    InstallerUrl: $files/$x64-setup.exe
    InstallerSha256: $(upper "$x64-setup.exe")
  - Architecture: arm64
    InstallerUrl: $files/$arm-setup.exe
    InstallerSha256: $(upper "$arm-setup.exe")
ManifestType: installer
ManifestVersion: 1.9.0
EOF
cat > "$out/winget/$id.locale.en-US.yaml" <<EOF
PackageIdentifier: $id
PackageVersion: $version
PackageLocale: en-US
Publisher: outpost
PackageName: outpost
PackageUrl: $home
License: MIT
LicenseUrl: $home/blob/main/LICENSE
ShortDescription: $about
ManifestType: defaultLocale
ManifestVersion: 1.9.0
EOF

cat > "$out/arch/PKGBUILD" <<EOF
pkgname=outpost-desktop-bin
pkgver=$version
pkgrel=1
pkgdesc="$about"
arch=(x86_64 aarch64)
url="$home"
license=(MIT)
depends=(gtk4 curl)
optdepends=('git: source control' 'openssh: folders on other computers')
provides=(outpost outpost-desktop)
conflicts=(outpost outpost-desktop)
options=(!strip)
source_x86_64=("$files/outpost-desktop-\$pkgver-linux-x86_64.tar.gz")
source_aarch64=("$files/outpost-desktop-\$pkgver-linux-aarch64.tar.gz")
sha256sums_x86_64=($(sum "outpost-desktop-$version-linux-x86_64.tar.gz"))
sha256sums_aarch64=($(sum "outpost-desktop-$version-linux-aarch64.tar.gz"))

package() {
  cd "outpost-desktop-\$pkgver-linux-\$CARCH"
  mkdir -p "\$pkgdir/usr"
  cp -a bin lib share "\$pkgdir/usr/"
}
EOF
echo "$out"
