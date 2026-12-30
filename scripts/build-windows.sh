#!/bin/sh
# Build the portable Windows client (outpost.exe) on Linux.
#
# It compiles the app bundle with nsh, then cross-compiles windows/ for
# x86_64-pc-windows-msvc with cargo-xwin and Microsoft's C runtime and Windows
# SDK. `pixi run build-windows` has everything it needs; see docs/building.md.
#
# Writes windows/target/x86_64-pc-windows-msvc/release/outpost.exe.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
target=x86_64-pc-windows-msvc

fail() {
  echo "build-windows: $*" >&2
  exit 1
}

for tool in nsh cargo cargo-xwin clang-cl lld-link llvm-lib; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not on PATH. Run: pixi run build-windows"
done
case $(nsh --version) in
  "nsh 0.12."*) ;;
  *) fail "nsh 0.12 is needed (found: $(nsh --version))." ;;
esac
[ -d "$(rustc --print sysroot)/lib/rustlib/$target/lib" ] || fail "the Rust target $target is missing."

cd "$root"
nsh build --release -o .nsh/out/windows-portable-bundle
cargo xwin build --locked --release --target "$target" --manifest-path windows/Cargo.toml "$@"

exe=$root/windows/target/$target/release/outpost.exe
[ -f "$exe" ] || fail "cargo finished but $exe is missing."
printf '%s\n' "$exe"
