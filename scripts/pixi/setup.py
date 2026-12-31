#!/usr/bin/env python3
"""Installs what outpost's development environments need and pixi's packages lack.

pixi runs this each time it activates an environment (activate.sh, activate.bat).
It looks first and is done in a moment when nothing is missing. What it installs
goes under .pixi/ in the checkout, so deleting that folder takes it away again.
Two things belong to the system and can't go there: Microsoft's build tools on
Windows and Apple's on macOS. See docs/building.md.

    scripts/pixi/setup.py <environment>
"""

import hashlib
import io
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
TOOLS = ROOT / ".pixi" / "tools"
CARGO_XWIN = "0.25.0"
# https://github.com/huacnlee/cargo: its release, and the SHA-256 of each archive.
FAST_CARGO = "0.103.0-6"
FAST_CARGO_ARCHIVES = {
    ("linux", "x86_64"): ("x86_64-unknown-linux-gnu.tar.gz", "f372e8a1bc0b8d2839c3c3f43684de81d153ee3c33952767cb12abe127fe06ec"),
    ("linux", "aarch64"): ("aarch64-unknown-linux-gnu.tar.gz", "2b3d75ad820ff5968b0a817e7973ab2d94338662b6231d1746abf0edb4d53766"),
    ("darwin", "x86_64"): ("x86_64-apple-darwin.tar.gz", "71d9ed26988b67a7c606bfed6353c1646a8502f98036ec259a8c243f168c0843"),
    ("darwin", "arm64"): ("aarch64-apple-darwin.tar.gz", "b3770f5ae0032577c6e66fb33902a81a467628c81a53099709d48daea47fe71a"),
    ("win32", "AMD64"): ("x86_64-pc-windows-msvc.zip", "e96d8cd6e8a645958285b177d366fc4d23904552387fa59f13eb9e7da36509fd"),
}


class Missing(Exception):
    """Something that is not here and could not be installed, and what to do about it."""


def say(text):
    """pixi keeps what an activation prints to itself, so this goes to the terminal too."""
    print(text, file=sys.stderr)
    try:
        with open("CON" if os.name == "nt" else "/dev/tty", "w") as terminal:
            terminal.write(f"\r\x1b[2K{text}\n")
    except OSError:
        pass


def run(name, *command, **options):
    """Runs an installer with its output in a log, which is shown when it fails."""
    log = TOOLS / f"{name}.log"
    with log.open("w") as output:
        done = subprocess.run([str(word) for word in command], stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, **options)
    if done.returncode:
        last = "\n".join(log.read_text(errors="replace").splitlines()[-15:])
        raise Missing(f"{last}\nInstalling {name} failed. The whole log is {log}.")


def answer(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def installed_by_cargo(name, version):
    """Whether `cargo install --root .pixi/tools` has put this version there."""
    try:
        return f'"{name} {version} (' in (TOOLS / ".crates2.json").read_text()
    except FileNotFoundError:
        return False


class FastCargo:
    """Jason Lee's Cargo, which keeps what it built for the next checkout.

    The activation scripts put its folder on PATH, except on CI and when
    OUTPOST_CARGO is `stock`. All it does is save time, so a computer that it
    isn't made for, or can't download it, builds with conda-forge's Cargo.
    """

    folder = TOOLS / "fast-cargo"
    stamp = folder / ".outpost-version"
    failed = folder / ".outpost-failed"

    def present(self):
        if (sys.platform, platform.machine()) not in FAST_CARGO_ARCHIVES:
            return True
        if self.stamp.is_file() and self.stamp.read_text() == FAST_CARGO:
            return True
        # Not each time again, but a day later.
        return self.failed.is_file() and time.time() - self.failed.stat().st_mtime < 86400

    def install(self):
        name, wanted = FAST_CARGO_ARCHIVES[sys.platform, platform.machine()]
        self.folder.mkdir(parents=True, exist_ok=True)
        # An older one must not go on under the new one's name.
        self.stamp.unlink(missing_ok=True)
        try:
            archive = fetch(f"https://github.com/huacnlee/cargo/releases/download/v{FAST_CARGO}/cargo-{FAST_CARGO}-{name}")
        except Missing as problem:
            return self.go_without(problem)
        if hashlib.sha256(archive).hexdigest() != wanted:
            raise Missing(f"cargo-{FAST_CARGO}-{name} is not the file that scripts/pixi/setup.py expects.")
        program = self.folder / ("cargo.exe" if os.name == "nt" else "cargo")
        if name.endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(archive)) as packed:
                content = packed.read(program.name)
        else:
            with tarfile.open(fileobj=io.BytesIO(archive)) as packed:
                content = packed.extractfile(program.name).read()
        # Tried, then put in place at once: another terminal may be building with the old one.
        fresh = self.folder / f"new-{program.name}"
        fresh.write_bytes(content)
        fresh.chmod(0o755)
        try:
            answer(str(fresh), "--version")
        except (OSError, subprocess.CalledProcessError):
            fresh.unlink()
            return self.go_without("Jason Lee's Cargo doesn't run on this system, which may be too old for it.")
        fresh.replace(program)
        self.failed.unlink(missing_ok=True)
        self.stamp.write_text(FAST_CARGO)

    def go_without(self, problem):
        say(f"{problem}\nGoing on without it, so building in a new checkout takes longer.")
        self.failed.touch()


class GtkFiles:
    """The files that GTK's package makes with a script after it is installed, which pixi doesn't run.

    Without the compiled settings GTK ends the app when it opens a file dialog.
    """

    def __init__(self):
        self.prefix = Path(os.environ["CONDA_PREFIX"])
        self.package = " ".join(sorted(file.name for file in (self.prefix / "conda-meta").glob("gtk4-*.json")))
        self.stamp = self.prefix / "share/glib-2.0/schemas/.outpost-version"

    def present(self):
        return self.stamp.is_file() and self.stamp.read_text() == self.package

    def install(self):
        run("gtk-settings", self.prefix / "bin/glib-compile-schemas", self.stamp.parent)
        run("gtk-icons", self.prefix / "bin/gtk4-update-icon-cache", "-f", "-t", self.prefix / "share/icons/hicolor")
        self.stamp.write_text(self.package)


class NativeShell:
    """The nsh command, in the version that the app is built with."""

    def __init__(self):
        manifest = (ROOT / "ext/outpost-native/Cargo.toml").read_text()
        self.version = re.search(r'^nsh-core = "=([^"]+)"', manifest, re.M)[1]

    def present(self):
        return installed_by_cargo("nsh-cli", self.version)

    def install(self):
        say(f"Building Native Shell {self.version}, once for this checkout. It takes about 10 minutes on Linux, up to 40 on Windows.")
        run("nsh-cli", "cargo", "install", f"nsh-cli@={self.version}", "--locked", "--root", TOOLS)


class MuslTarget:
    """Rust's standard library for static Linux programs, which conda-forge doesn't have."""

    def __init__(self, target):
        self.target = target
        self.sysroot = Path(answer("rustc", "--print", "sysroot"))
        self.version = answer("rustc", "--version").split()[1]
        self.folder = self.sysroot / "lib/rustlib" / target
        self.stamp = self.folder / ".outpost-version"

    def present(self):
        return self.stamp.is_file() and self.stamp.read_text() == self.version

    def install(self):
        say(f"Getting Rust {self.version}'s standard library for {self.target}.")
        name = f"rust-std-{self.version}-{self.target}"
        url = f"https://static.rust-lang.org/dist/{name}.tar.xz"
        archive = fetch(url)
        wanted = fetch(f"{url}.sha256").decode().split()[0]
        if hashlib.sha256(archive).hexdigest() != wanted:
            raise Missing(f"{url} does not match its .sha256 file.")
        shutil.rmtree(self.folder, ignore_errors=True)
        inside = f"{name}/rust-std-{self.target}/"
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            members = [member for member in tar if member.name.startswith(f"{inside}lib/")]
            for member in members:
                member.name = member.name.removeprefix(inside)
            tar.extractall(self.sysroot, members, filter="data")
        self.stamp.write_text(self.version)


class CargoXwin:
    """cargo-xwin, and Microsoft's libraries that it builds the Windows client with on Linux."""

    libraries = TOOLS / "xwin"
    stamp = libraries / ".outpost-version"

    def present(self):
        return installed_by_cargo("cargo-xwin", CARGO_XWIN) and self.stamp.is_file() and self.stamp.read_text() == CARGO_XWIN

    def install(self):
        if not installed_by_cargo("cargo-xwin", CARGO_XWIN):
            say(f"Building cargo-xwin {CARGO_XWIN}.")
            run("cargo-xwin", "cargo", "install", f"cargo-xwin@={CARGO_XWIN}", "--locked", "--root", TOOLS)
        say("Downloading Microsoft's C runtime and Windows SDK. "
            "This accepts their license: https://go.microsoft.com/fwlink/?LinkId=2086102")
        run("windows-sdk", TOOLS / "bin/cargo-xwin", "xwin", "cache", "xwin",
            env={**os.environ, "XWIN_CACHE_DIR": str(self.libraries)})
        self.stamp.write_text(CARGO_XWIN)


class VisualStudio:
    """Microsoft's linker and Windows SDK. They install for the whole computer."""

    def present(self):
        folder = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Microsoft Visual Studio/Installer"
        if not (folder / "vswhere.exe").is_file():
            return False
        arch = "ARM64" if platform.machine() == "ARM64" else "x86.x64"
        found = subprocess.run(
            [folder / "vswhere.exe", "-products", "*", "-property", "installationPath",
             "-requires", f"Microsoft.VisualStudio.Component.VC.Tools.{arch}"],
            capture_output=True, text=True)
        return bool(found.stdout.strip())

    def install(self):
        say("Installing Microsoft's Visual Studio Build Tools, for the whole computer. Windows asks for your permission. "
            "This accepts their license: https://visualstudio.microsoft.com/license-terms/")
        arch = " --add Microsoft.VisualStudio.Component.VC.Tools.ARM64" if platform.machine() == "ARM64" else ""
        try:
            run("visual-studio", "winget", "install", "--exact", "--id", "Microsoft.VisualStudio.2022.BuildTools", "--source", "winget",
                "--accept-package-agreements", "--accept-source-agreements", "--override",
                f"--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools{arch} --includeRecommended")
        except Missing:
            # The installer also ends with an error when Windows wants to restart later.
            if not self.present():
                raise


class AppleTools:
    """Apple's compiler and SDK. Apple's own window installs them and asks about its license."""

    def present(self):
        return subprocess.run(["xcode-select", "-p"], capture_output=True).returncode == 0

    def install(self):
        subprocess.run(["xcode-select", "--install"], capture_output=True)
        raise Missing("outpost needs Apple's Command Line Tools. Their installer has opened: "
                      "finish it, then run this command again.")


class ScreenTools:
    """What films the window and moves it. It comes from the Linux distribution."""

    commands = ("ffmpeg", "openbox", "wmctrl", "xdpyinfo", "xsetroot", "xwininfo")

    def present(self):
        return all(shutil.which(command) for command in self.commands)

    def install(self):
        raise Missing(
            "Filming the window needs a few programs that pixi can't bring, and installing them needs your password:\n"
            "  sudo apt-get install -y ffmpeg openbox wmctrl x11-utils x11-xserver-utils dmz-cursor-theme")


def fetch(url):
    try:
        with urllib.request.urlopen(url, timeout=60) as answer:
            return answer.read()
    except OSError as error:
        raise Missing(f"Could not download {url}: {error}") from error


def needed(environment):
    if environment == "lite":
        return
    # First, so that it builds the rest.
    if os.environ.get("OUTPOST_FAST_CARGO"):
        yield FastCargo()
    if sys.platform == "win32":
        yield VisualStudio()
    if sys.platform == "darwin":
        yield AppleTools()
    if sys.platform == "linux":
        yield GtkFiles()
    if environment == "package" and sys.platform == "linux":
        if platform.machine() == "x86_64":
            yield MuslTarget("x86_64-unknown-linux-musl")
        yield MuslTarget("aarch64-unknown-linux-musl")
    if environment == "windows":
        yield CargoXwin()
    if environment == "screen":
        yield ScreenTools()
    yield NativeShell()


def lock(file):
    """Waits until no other pixi command installs. The system lets go of it when this ends."""
    if os.name == "nt":
        import msvcrt
        import time
        while True:
            try:
                return msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                time.sleep(1)
    import fcntl
    fcntl.flock(file, fcntl.LOCK_EX)


def main(environment):
    if all(tool.present() for tool in needed(environment)):
        return
    TOOLS.mkdir(parents=True, exist_ok=True)
    with (TOOLS / ".lock").open("w") as file:
        lock(file)
        for tool in needed(environment):
            if not tool.present():
                tool.install()


if __name__ == "__main__":
    try:
        main(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("PIXI_ENVIRONMENT_NAME", "default"))
    except Missing as problem:
        sys.exit(str(problem))
