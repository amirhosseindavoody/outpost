# Build from source

## Prerequisites

You need Git and [pixi](https://pixi.sh). `pixi.toml` describes everything else: pixi gets the compilers, GTK and the other tools from [conda-forge](https://conda-forge.org), in the versions that `pixi.lock` holds, and keeps them in `.pixi/` in your checkout. Nothing is installed for the whole computer, with the exceptions [below](#what-pixi-doesnt-bring).

## Build and run

```sh
git clone https://github.com/amirhosseindavoody/outpost
cd outpost
pixi run start /path/to/project
```

That gets the tools, builds `outpost` and `outpostd` in `target/debug/`, and opens the folder. The first time takes many minutes, because it also builds Native Shell and the window. After that only what you changed is built.

| Command | What it does |
| --- | --- |
| `pixi run build` | Builds `outpost` and `outpostd` |
| `pixi run test` | Runs every test. `test-crates`, `test-native` and `test-app` run a part. |
| `pixi run lint` | Runs every check that isn't a test: Clippy, the app's types, the length of files, the manual |
| `pixi task list` | Lists every task with a line about it |
| `pixi shell` | Opens a shell with the tools on PATH, for a command that is no task, such as `cargo test one_test` |

What you write after a task's name goes to its command, so `pixi run start --restore` works. A task runs in the root of the checkout, so give paths from there or whole ones.

CI runs the same tasks, so a check that fails there fails on your computer in the same way.

### What pixi doesn't bring

When pixi activates an environment it runs `scripts/pixi/activate.sh`, or `activate.bat` on Windows. That calls `scripts/pixi/setup.py`, which looks for the things below and installs what is missing. With everything there this takes a tenth of a second. It also makes the two files that GTK's package leaves to a script of its own, so you can ignore pixi's warning about "post-link scripts". pixi shows only "activating environment" meanwhile, so `setup.py` writes a line of its own to the terminal before it installs something, and keeps the installer's output in `.pixi/tools/<name>.log`.

| What | For | Where it goes |
| --- | --- | --- |
| [Native Shell](https://nsh.dev) (`nsh`), in the version that `ext/outpost-native/Cargo.toml` names | Every environment that builds | `.pixi/tools`, built with `cargo install`. That takes about 10 minutes on Linux and up to 40 on Windows. |
| [Jason Lee's Cargo](https://github.com/huacnlee/cargo), in the version that `setup.py` names | Every environment that builds, but not on CI and not on Windows on ARM | `.pixi/tools/fast-cargo`. See [below](#the-faster-cargo). |
| Rust's standard library for static Linux programs (musl) | `package` | The environment itself, from `static.rust-lang.org` |
| cargo-xwin, and Microsoft's C runtime and Windows SDK | `windows` | `.pixi/tools`. The download accepts [Microsoft's license](https://go.microsoft.com/fwlink/?LinkId=2086102). |
| Microsoft's Visual Studio Build Tools | Every build on Windows | The whole computer, with `winget`. Windows asks for your permission. Installing them accepts [Microsoft's license](https://visualstudio.microsoft.com/license-terms/). |
| Apple's Command Line Tools | Every build on macOS | The whole computer. Apple's installer opens and shows its license. Run the command again when it is done. |
| ffmpeg, openbox, wmctrl, X tools and a pointer theme | `screen` | The whole computer. `setup.py` shows the `apt-get` command and stops, because it needs your password. |

These aren't installed for you: `dpkg-deb`, which only Debian and its relatives have and without which the Linux scripts leave out the `.deb` files, and LibreOffice, which a few of the manual's pictures need.

### The faster Cargo

Builds on your computer run with [a fork of Cargo](https://github.com/huacnlee/cargo) by Jason Lee, who also develops Native Shell. It keeps what it built for every checkout of the repository, so the first build in a new worktree or clone takes what an older one has. Your own `cargo`, outside pixi, stays as it is.

Seconds for the same builds one after another, on 4 cores with Rust 1.101:

| | conda-forge's Cargo | The fork |
| --- | ---: | ---: |
| First checkout: the programs, every test program and Clippy | 211 | 138 |
| The same in a second worktree | 208 | 29 |
| Native Shell, for a second worktree | 625 | 6 |
| After a small edit in the daemon | 2.3 | 2.5 |
| After a small edit in the protocol, which everything uses | 4.5 | 4.3 |
| After undoing that edit | 4.3 | 0.4 |
| Disk space for both worktrees, without Native Shell | 11.2 GB | 3.7 GB |

What is different from the usual Cargo:

- Everything it compiles goes to `~/.cargo/targets`, which it keeps under a size limit by itself. The finished programs are in `target/` as before. A program that nobody built for a day can go from there; build again and it is back. So can what the usual Cargo wrote to `target/`, for example for a rust-analyzer that you started outside pixi.
- After you undo a change or switch back to a branch, it takes the earlier build.
- Development builds have line numbers in backtraces but no names of variables for a debugger. For those, set `CARGO_PROFILE_DEV_DEBUG=2`.

To build with conda-forge's Cargo, set `OUTPOST_CARGO=stock`. Setting `CARGO_TARGET_DIR`, which the fork ignores, does that too. CI and the releases always do: a runner starts with nothing to share, and its cache holds what the usual Cargo writes. `setup.py` also goes on with that Cargo when it can't download the other one or that one doesn't run, as on a Linux older than Ubuntu 22.04, and tries again a day later. To take a newer release, change its version and the five checksums in `setup.py`; the release's `SHA256SUMS` file has them.

### The environments

A task runs in the environment it belongs to, which pixi makes the first time.

| Environment | On | For |
| --- | --- | --- |
| `default` | Linux, macOS, Windows | Building and testing |
| `package` | Linux | The [downloads](#desktop-app-downloads) |
| `windows` | Linux on x86_64 | [`outpost.exe`, built on Linux](#build-the-windows-client-on-linux) |
| `screen` | Linux | The [intro video](intro-video.md), the website's pictures and the [manual's](user-manual.md#the-pictures) |
| `lite` | Linux, macOS, Windows | Tasks that build nothing, such as checking the manual |

On x86_64 the app is built with GTK 4.14, the oldest version it runs on, so a call that is too new fails to build. conda-forge has only newer ones for ARM64.

To add a tool, put it in `pixi.toml` and run `pixi lock`. To take newer versions of everything, run `pixi update`. Commit `pixi.lock` with either.

## The `outpost` command

```sh
./target/debug/outpost /path/to/project
./target/debug/outpost ssh user@host:/path/to/project
./target/debug/outpost --restore
```

Run these in `pixi shell`, or as `pixi run start …`, which builds first: the window of a development build is built and started with `nsh`.

- **Local:** Pass a workspace path, or omit the path to open the current directory. `outpost` starts the desktop application with `nsh run` from the repository checkout (`OUTPOST_APP_DIR`). It uses the sibling `outpostd` binary (`OUTPOST_DAEMON`).
- **SSH:** The client uses your OpenSSH keys and host keys, and shows in the window what OpenSSH asks. On Linux x86-64 or ARM64, it installs a matching `outpostd` to `~/.local/share/outpost/bin/outpostd`. The server needs a readable `/proc/locks` but no Perl. It asks before it replaces an active daemon. When you cross-build, set `OUTPOST_DAEMON_ARTIFACT` to the Linux `outpostd` binary, or put the binary at `~/.cache/outpost/outpostd-<version>-linux-<x86_64|aarch64>`.
- **Restore:** `outpost --restore` reopens your last workspace, tabs, splits, active file, explorer folder, and terminal sessions from `state.json`.

## CLI commands

These are commands of the Linux `outpost`. The Windows `outpost.exe` takes only a target to open, `--version` and `--help`.

Daemon commands target the local daemon by default. To target a remote host, pass `ssh <[user@]host[:path] | name>` or `[user@]host`.

```sh
outpost status [ssh <target>]   # Show daemon PID, version, protocol, uptime, and sessions
outpost open [--wait] <file[:line[:col]]>  # Open a file in a local window; `file line col` works too. GIT_EDITOR="outpost open --wait"
outpost open <folder>  # Add a folder to the open window's workspaces and show it; `outpost -a <folder>` is the same
outpost run <action-id>                    # Run an action in a local window
outpost show [--title T]                   # Show stdin text in a local window
outpost stop [ssh <target>]     # Stop the daemon
outpost restart [ssh <target>]  # Restart the daemon (e.g. after rebuilding outpostd)
outpost reload [ssh <target>]   # Reload daemon config.json without restarting outpostd
outpost update [ssh <target>]  # Download the latest release, check SHA256, and replace the binaries
outpost remotes                 # List saved SSH remotes from remotes.json
outpost --list [ssh] <target>   # Print the workspace root and entries without opening a window
outpost devcontainer up|rebuild|down|status|open [path]  # Start, rebuild, stop, show, or open the dev container for a local path
```

On a host that has only `outpostd` (one the Windows client or an SSH connection set up), the terminals in outpost have `outpost open`, `run`, and `show` on PATH. From any other shell there, run `outpostd open`, `run`, or `show`. They reach the window that is connected to that host's daemon.

Save named SSH targets in `remotes.json`, such as `{"lab": "dev@host:~/project"}`. Connect to a saved target with `outpost ssh lab`.

## Speed and size checks

```sh
pixi run bench                    # builds the daemon with optimizations and measures it against budgets
pixi run bench --files N          # the same with another number of source files (default 50,000)
pixi run measure-window <outpost> # measures the packaged Linux window; see performance.md
pixi run check-lines              # checks that no source file is longer than its limit
pixi run check-lines --update     # lowers the limits of files that got shorter
```

`bench` makes a workspace of its own under `target/`, starts a daemon with folders of its own, and prints each number beside its budget: starting, Quick Open, search, how fast a window hears of a changed file, a terminal's echo, a 256 MB file, and memory. CI runs it on every pull request and fails when a number is over. The budgets, in `xtask/src/bench.rs`, are about three times what a four-core GitHub runner measured, so they catch something that became several times slower. If a change can affect speed, put the numbers from before and after in its pull request.

`lines` keeps source files under 1,500 lines. The files that were longer when the limit came are listed in `xtask/lines.txt` with the length they had: they may shrink and may not grow. Tests don't count.

## Config and state files

| Purpose | Host | Default path | Env override |
| --- | --- | --- | --- |
| Local UI & keybindings | Client | `~/.config/outpost/client.json` (`%APPDATA%\outpost\client.json` on Windows) | `OUTPOST_CLIENT_CONFIG` |
| Saved SSH remotes | Client | `~/.config/outpost/remotes.json` (`%APPDATA%\outpost\remotes.json` on Windows) | None |
| Session state | Client | `~/.local/state/outpost/state.json` (`%LOCALAPPDATA%\outpost\state.json` on Windows) | `OUTPOST_STATE_FILE` |
| Daemon shell, LSP, agents | Daemon | `~/.config/outpost/config.json` | `OUTPOST_CONFIG` |
| Workspace UI overrides | Daemon | `<workspace>/.outpost/settings.json` | None |

On Linux, `$XDG_CONFIG_HOME` and `$XDG_STATE_HOME` override `~/.config` and `~/.local/state`. You can also edit settings and keybindings in the application under **Settings** (`Ctrl+,`). If a configured shell fails to start, `outpostd` falls back to `$SHELL` and then `/bin/sh`. `outpostd` rejects executable settings (`terminal.shell`, `terminal.args`, `lsp`) in `<workspace>/.outpost/settings.json`.

## Language servers

The daemon installs pinned language servers when a matching file opens in a trusted workspace. Its cache is `$XDG_CACHE_HOME/outpost/lsp/<name>/<version>/` or `~/.cache/outpost/lsp/<name>/<version>/`. The Windows manifest uses `%LOCALAPPDATA%` as the cache root. The Windows desktop client connects to a Unix daemon. The daemon host needs `curl`, `tar` and `gzip` for managed installs. The daemon unpacks ZIP releases itself. Managed clangd on Linux ARM64 also needs xz support in `tar` and downloads the upstream LLVM toolchain archive to extract clangd and its headers.

On Linux x86-64, rust-analyzer uses its musl build if the host has `/lib/ld-musl-x86_64.so.1`. Otherwise, it uses the GNU build, which needs glibc 2.28 or later. Rust formatting also needs `rustfmt` on the daemon host.

In daemon `config.json`, each `lsp.servers` entry can set `enabled`, `path`, and `preferPath`. A disabled entry takes precedence over the other settings. An explicit path wins over PATH lookup. A relative path is resolved from the workspace root. With `preferPath`, a missing executable on the daemon's PATH falls back to the managed release. Omit these fields for the managed default. Existing custom `command` values still work. An explicit list replaces the default list. Built-in entries can omit everything except `name`.

```json
{
  "lsp": {
    "servers": [
      {"name": "tombi"},
      {"name": "ruff", "preferPath": true},
      {"name": "ty", "enabled": false},
      {"name": "clangd", "path": "/opt/llvm/bin/clangd"},
      {"name": "rust-analyzer"},
      {"name": "json"}
    ]
  }
}
```

Run `outpost reload` to apply file changes. The existing Language Servers panel reports install progress and failures.

JSON and JSONC use standalone [light-json-lsp](https://github.com/libkakashi/light-json-lsp) on Linux and macOS. The Windows manifest falls back to the bundled VS Code JSON language server from `@t1ckbase/vscode-langservers-extracted`. It places both the pinned package and a pinned Node executable in the same cache entry.

## Portable Windows client

On Windows the window and its client are one program, `outpost.exe`, with the daemon for folders of the computer itself beside it.

```powershell
pixi run start C:/path/to/project
```

`pixi run build` builds `windows\target\<target>\release\outpost.exe`, and `pixi run build-daemon` builds `outpostd.exe` and puts it beside that. `pixi run start` does both and opens the folder. `<target>` is `x86_64-pc-windows-msvc`, or `aarch64-pc-windows-msvc` on an ARM64 computer.

These builds, and CI's checks, leave out link-time optimization (LTO), which `windows/Cargo.toml` asks for: with it, each build after an edit takes 6 minutes instead of half a minute. The downloads have it. To build `outpost.exe` as in a release, set `CARGO_PROFILE_RELEASE_LTO=thin`.

### Build the Windows client on Linux

```sh
pixi run build-windows
```

`scripts/build-windows.sh` builds the same `outpost.exe` on Linux. It runs `nsh build`, then cross-compiles `windows/` with [cargo-xwin](https://github.com/rust-cross/cargo-xwin). The first time, pixi's environment gets Microsoft's C runtime and Windows SDK, which accepts [Microsoft's license](https://go.microsoft.com/fwlink/?LinkId=2086102) for them.

The script prints the path of `windows/target/x86_64-pc-windows-msvc/release/outpost.exe`. Copy it to Windows and run it there.

The client embeds the app bundle's assets (icons and fonts). `windows/build.rs` reads them from `.nsh/out/windows-portable-bundle/assets`, and the client unpacks them once per build into `%LOCALAPPDATA%\outpost\assets\<hash>`.

## Release archive

`scripts/package.sh` builds `outpost` and `outpostd` for this computer. It writes a tar.gz archive and a SHA256 file. The archive contains `install.sh` and `uninstall.sh`. When `dpkg-deb` is on PATH, the script also writes a `.deb` package. When Rust's standard library for `x86_64-unknown-linux-musl` or `aarch64-unknown-linux-musl` is there, as in pixi's `package` environment, the script also builds static musl binaries for that target. It does not need `musl-gcc` for that build. The aarch64 build links with `ld.lld` and the musl C library shipped with Rust. It does not build the desktop app. `scripts/package-windows.sh` writes a zip of `outpost.exe` when that file already exists.

The archive does not contain the desktop app; the scripts in the next section package that.

1. Run `pixi run package`.
2. Read each archive path that the script prints.
3. Check the `.sha256` file next to the archive.
4. Extract the archive.
5. Run `./install.sh --prefix` with the prefix you want. Pass `--from` when the script is not in the archive directory.
6. Run `uninstall.sh --prefix` from the archive, or `scripts/uninstall.sh --prefix`, to remove the binaries.

The install script checks `SHA256SUMS` before it copies files. The uninstall script removes only `bin/outpost` and `bin/outpostd`. It does not remove settings or session state. A `.deb` package installs both binaries in `/usr/bin`. Remove that package with `dpkg -r outpost`. Set `OUTPOST_APP_DIR` to the app directory before you start the desktop app.

## Desktop app downloads

| Task | Runs on | Makes |
| --- | --- | --- |
| `pixi run package-linux-app` | Linux, for its own processor | tar.gz, .deb, .rpm, Arch package, AppImage |
| `pixi run package-mac-app` | macOS, for its own processor | a disk image with `outpost.app` |
| `pixi run package-windows` | Linux on x86_64, from an `outpost.exe` that Windows built | zip, setup program (NSIS), MSI (x86_64) |

The first two run `nsh package` for the window and add the command line and the daemon. In every Linux format the files have one shape: `bin/outpost`, `bin/outpostd` and `lib/outpost/window/`, under `/usr` in a package. `outpost` looks for the window beside itself, so the same program opens it from all of them; see `crates/outpost/src/desktop.rs`. An AppImage is gone from the disk once it closes, while the daemon goes on, so the daemon is copied to `~/.local/share/outpost/<version>` first.

`OUTPOST_ALL_FORMATS=1` makes a missing tool an error instead of a format left out. pixi's `package` environment has all of them but `dpkg-deb`.

CI builds all of them but the Windows zip and installers on x86_64 and ARM64, installs the .deb, opens the window from it, from the AppImage and from the Mac disk image, runs the daemon's tests on macOS, and measures the Linux window (see [how fast outpost is](performance.md)). It does that for a pull request that touches the packaging, for a release, and when you run it by hand; see [what runs on GitHub](#what-runs-on-github).

`scripts/store-files.sh <dist> <out>` writes a Homebrew cask, a Scoop manifest, winget manifests and an Arch PKGBUILD for a release. The release workflow keeps them as the artifact `store-files`. Handing them in is the maintainer's to do, since each store wants to know who publishes under a name.

macOS opens an app without a warning only when it is signed with a Developer ID certificate and notarized by Apple, which needs a paid Apple Developer account. Set `OUTPOST_MAC_SIGN` to the certificate's name to sign with it; notarizing is a step to add then.

## What runs on GitHub

| Workflow | Runs for | Does |
| --- | --- | --- |
| CI (`ci.yml`) | Every pull request and every push to `main` | Checks and tests on Linux and Windows, with an `outpost.exe` that has no LTO |
| | A pull request that touches the packaging, a release, a run by hand | Also builds, installs and opens the downloads for Linux, macOS and Windows on both processors |
| Release (`release.yml`) | A run by hand, or a `v*` tag | Has CI build the files, publishes them, then runs the next one |
| Intro video and website (`intro-video.yml`) | A release, a run by hand | Films the [intro video](intro-video.md) and publishes the website |
| | A pull request that touches the recorder, the manual or the site | Films and builds the site, and publishes nothing |
| Debug session (`windows-debug.yml`) | `scripts/windows-debug.sh` and `scripts/linux-debug.sh` | Keeps a [live runner](windows-debug.md) to try the app on |

The job "See what to build" in `ci.yml` has the list of files that count as packaging. A push to `main` tests what its pull request tested already, and leaves the build caches there: GitHub gives a pull request only the caches of `main` and its own.

GitHub adds one of its own, "pages build and deployment", which puts the `gh-pages` branch online. The Actions tab also lists workflows whose file is gone for as long as it has runs of them.

## Update a published release

`outpost update` downloads the latest GitHub release for this computer. It checks the SHA256 sum. It replaces `outpost` and `outpostd` in the directory of the current binary. The replace uses a temporary file and `rename`, so one name never points at a partial file. `outpost update ssh <host>` also installs that `outpostd` on the host. It uses the same SSH install path as a normal daemon upgrade. It asks before it stops a running daemon.

The window updates itself too. A few seconds after it opens, and once a day after that, it asks GitHub for the latest release; when there is a newer one, its version shows in the status bar. Pressing it shows the release notes and **Update and restart**, which downloads the new version, checks it and puts it in place:

| System | What is replaced |
| --- | --- |
| Windows | `outpost.exe` and the daemons beside it. The old ones are kept as `.outpost.exe.old` and so on until the next start. |
| Linux | The AppImage file, or the programs and the window of the folder from the tar.gz |
| macOS | `outpost.app`, with the one in the new disk image |

The button is missing where the user can't write: a .deb, .rpm or Arch package under `/usr`, an MSI in `Program Files`, or an app that still runs from its disk image. The release page opens from there. On Linux and macOS a small `sh` waits for the old window to end and opens the new copy. **Check for updates** and **What's new** in the command palette do the same by hand, and `updates.check` in the settings turns the asking off. The first start of a new version shows its notes once.

Downloads use `curl` and honor the proxy variables that curl reads, such as `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`. Archives are unpacked with `tar`. On Windows that is the `tar.exe` that ships in `System32`, which reads zip files, so no Python is needed.

### A portable copy on Windows

Make a folder called `data` beside `outpost.exe` and that copy keeps its settings, window state and downloads there, so it can move with a USB stick or a synced folder. Without the folder they are kept in your user profile. Your SSH keys and configuration stay where SSH keeps them.

### A portable copy on Windows

Make a folder called `data` beside `outpost.exe` and that copy keeps its settings, window state and downloads there, so it can move with a USB stick or a synced folder. Without the folder they are kept in your user profile. Your SSH keys and configuration stay where SSH keeps them.

Publish these files with the release:

- `outpost-<version>-<target>.tar.gz` and `outpost-<version>-<target>.tar.gz.sha256`
- `outpost_<version>_<arch>.deb` for Debian and Ubuntu
- `outpost-<version>-<target>.zip`, `-setup.exe` and `.msi` for Windows
- the `outpost-desktop-…` files for Linux and macOS

Each has a `.sha256` file beside it.

`<target>` is a Rust target triple, such as `x86_64-unknown-linux-gnu`. The `.sha256` file is the output of `sha256sum`.

`.github/workflows/release.yml` publishes a release. Raise the version in its [five files](../AGENTS.md#versions), merge that to `main`, then open the Actions tab, pick Release and press Run workflow with the tag, such as `v0.6.0`. Pushing a `v*` tag runs it too. The workflow checks that the tag matches `Cargo.toml` and that no release by that name exists. It has CI build the files on every system. Then it makes the Windows zip and installers, checks that every file is there and matches its `.sha256` file, and creates the tag and the GitHub release with all of them.

After the release is out, the same run records the intro video of the new version and publishes the website with it. See [The intro video](intro-video.md).

### Signed updates (needs your key)

A SHA256 file proves that a download is complete, not who built it: anyone who can replace the archive can replace its `.sha256` file too. A signature closes that gap. The code for it is in place and waits for a key, which is the maintainer's to create and keep:

1. Run `pixi run xtask update-key ~/outpost-update-key` on your own computer. It writes the private key to that file, outside the repository, and the public key to `crates/outpost/update-key.pub`.
2. Add the text of the private key file as the repository secret `OUTPOST_UPDATE_KEY`, and keep a copy somewhere safe.
3. Commit `crates/outpost/update-key.pub`.

From then on the release workflow signs each archive (an Ed25519 signature of its name and SHA256, in a `.sig` file beside it) and stops when the secret is missing. A version built with the public key takes no update without a matching signature, both in the window and in `outpost update`. While `update-key.pub` is empty, updates are checked against the `.sha256` file alone. If the private key is lost, people have to install once more by hand, from a version with a new key.

This says nothing to Windows itself: SmartScreen and Smart App Control look for an Authenticode certificate, which is the next section.

### Sign the Windows client

`scripts/sign-windows.sh` signs `outpost.exe` on Linux with [Jsign](https://github.com/ebourg/jsign) and Azure Artifact Signing (formerly Trusted Signing). A self-signed certificate does not satisfy Smart App Control; the certificate must come from a trusted CA, which Artifact Signing provides.

1. Create an Artifact Signing account and a public-trust certificate profile in Azure. Microsoft validates your identity first. As of 2026 individual developers must be in the United States or Canada; organizations can apply from more regions.
2. Give the identity that signs the "Certificate Profile Signer" role on the profile.
3. Sign a local build:

```sh
export OUTPOST_SIGN_ENDPOINT=weu.codesigning.azure.net  # your account's region
export OUTPOST_SIGN_ACCOUNT=<account> OUTPOST_SIGN_PROFILE=<profile>
az login
pixi run build-windows && ./scripts/sign-windows.sh
```

For releases, set the repository variables `OUTPOST_SIGN_ENDPOINT`, `OUTPOST_SIGN_ACCOUNT` and `OUTPOST_SIGN_PROFILE`, and the secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and `AZURE_CLIENT_SECRET` for a service principal with that role. The `publish` job then signs `outpost.exe` before it zips it. Without `OUTPOST_SIGN_ACCOUNT` the step is skipped.

GitHub's artifact attestations (`actions/attest-build-provenance`) are a lighter first step: they record which workflow built a file, and `gh attestation verify` checks it, but `outpost update` would still need a check of its own.

## Verify

Run these before you open a pull request. CI runs the same tasks:

```sh
pixi run lint
pixi run test
```
