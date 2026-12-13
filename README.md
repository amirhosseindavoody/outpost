# outpost

outpost is an open-source agentic development environment with a native desktop app and a headless daemon. The first milestone opens local or SSH workspaces in a file explorer and read-only code viewer. The daemon also exposes PTY sessions through its protocol.

![Outpost on Linux showing the workspace explorer and a Rust source file in the read-only viewer](docs/screenshot.png)

## Run from source

Install Rust and [Native Shell 0.9.0](https://nsh.dev/docs/installation.md). For the Linux desktop, install GTK 4.14 or newer development headers, Clang, and pkgconf (`libgtk-4-dev clang pkgconf` on Debian or Ubuntu). Add `nsh` to your path.

```sh
export PATH="$HOME/.nsh/bin:$PATH"
cargo build --locked
./target/debug/outpost /path/to/project
./target/debug/outpost ssh user@host:/path/to/project
```

For SSH, build or copy the matching Linux `outpostd` onto the server's noninteractive `PATH` and set up OpenSSH key or agent authentication. The client starts or reuses that daemon. Either command accepts `--list` before the target to print the root directory without opening a window.

The daemon's default shell comes from `~/.config/outpost/config.json` (or `$XDG_CONFIG_HOME/outpost/config.json`). For example, `{"terminal":{"shell":"/usr/bin/fish","args":[]}}` selects fish on the daemon host. If the configured executable cannot start, outpost tries `$SHELL` and then `/bin/sh`. Restart the daemon to reload the file.

## Portable Windows client

From a Windows checkout with Native Shell 0.9.0 and the MSVC Rust toolchain, build the embedded client and use it with a Linux daemon over OpenSSH.

```powershell
nsh build --release -o .nsh/out/windows-portable-bundle
cargo build --locked --release --target x86_64-pc-windows-msvc --manifest-path windows/Cargo.toml
.\windows\target\x86_64-pc-windows-msvc\release\outpost.exe ssh user@host:/path/to/project
```

## Verify

```sh
nsh check
nsh test
cargo build --locked
cargo test --locked
```

See the [roadmap](docs/ROADMAP.md), [design](docs/DESIGN.md), and [protocol](docs/PROTOCOL.md).
