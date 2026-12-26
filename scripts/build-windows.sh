#!/bin/sh
# Build the portable Windows client (outpost.exe) on Linux.
#
# It compiles the app bundle with nsh, then cross-compiles windows/ for
# x86_64-pc-windows-msvc with cargo-xwin, which downloads the MSVC CRT and the
# Windows SDK on first use (you accept Microsoft's license for them).
#
# Needs: nsh 0.11.1, cargo-xwin, the x86_64-pc-windows-msvc Rust target, and
# clang-cl, lld-link, llvm-lib and libclang on PATH (set LIBCLANG_PATH if
# libclang is not in a standard place). See docs/building.md.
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
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is not on PATH. See docs/building.md."
done
case $(nsh --version) in
  "nsh 0.11."*) ;;
  *) fail "nsh 0.11 is needed (found: $(nsh --version))." ;;
esac
rustup target list --installed 2>/dev/null | grep -qx "$target" \
  || fail "the Rust target $target is missing. Run: rustup target add $target"

cd "$root"
nsh build --release -o .nsh/out/windows-portable-bundle
cargo xwin build --locked --release --target "$target" --manifest-path windows/Cargo.toml "$@"

exe=$root/windows/target/$target/release/outpost.exe
[ -f "$exe" ] || fail "cargo finished but $exe is missing."
printf '%s\n' "$exe"
