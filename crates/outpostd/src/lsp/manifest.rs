//! Pinned upstream release assets. SHA-256 values come from the publisher's
//! checksum files or the digest on the GitHub release asset.

#[derive(Clone, Copy)]
pub(super) enum Archive {
    TarGz,
    TarXz(&'static [&'static str]),
    Zip,
    Gzip,
    Binary,
}

#[derive(Clone, Copy)]
pub(super) struct Asset {
    pub url: &'static str,
    pub archive: Archive,
    pub sha256: &'static str,
}

#[derive(Clone, Copy)]
pub(super) struct Release {
    pub version: &'static str,
    pub asset: Asset,
    pub executable: &'static str,
    /// An additional package and its entry point when the executable is a runtime.
    pub script: Option<(Asset, &'static str)>,
}

#[derive(Clone, Copy)]
pub(super) enum Target {
    LinuxX64,
    LinuxArm64,
    MacX64,
    MacArm64,
    WindowsX64,
}

impl Target {
    pub fn current() -> Option<Self> {
        match (std::env::consts::OS, std::env::consts::ARCH) {
            ("linux", "x86_64") => Some(Self::LinuxX64),
            ("linux", "aarch64") => Some(Self::LinuxArm64),
            ("macos", "x86_64") => Some(Self::MacX64),
            ("macos", "aarch64") => Some(Self::MacArm64),
            ("windows", "x86_64") => Some(Self::WindowsX64),
            _ => None,
        }
    }
}

macro_rules! github {
    ($repo:expr, $tag:literal, $file:expr, $archive:expr, $sha:literal) => {
        Asset {
            url: concat!(
                "https://github.com/",
                $repo,
                "/releases/download/",
                $tag,
                "/",
                $file
            ),
            archive: $archive,
            sha256: $sha,
        }
    };
}

macro_rules! astral {
    ($name:literal, $version:literal, $target:expr, [$lx:literal, $la:literal, $mx:literal, $ma:literal, $wx:literal]) => {{
        macro_rules! unix {
            ($triple:literal, $sha:literal) => {
                Release {
                    version: $version,
                    asset: github!(
                        concat!("astral-sh/", $name),
                        $version,
                        concat!($name, "-", $triple, ".tar.gz"),
                        Archive::TarGz,
                        $sha
                    ),
                    executable: concat!($name, "-", $triple, "/", $name),
                    script: None,
                }
            };
        }
        match $target {
            Target::LinuxX64 => unix!("x86_64-unknown-linux-musl", $lx),
            Target::LinuxArm64 => unix!("aarch64-unknown-linux-musl", $la),
            Target::MacX64 => unix!("x86_64-apple-darwin", $mx),
            Target::MacArm64 => unix!("aarch64-apple-darwin", $ma),
            Target::WindowsX64 => Release {
                version: $version,
                asset: github!(
                    concat!("astral-sh/", $name),
                    $version,
                    concat!($name, "-x86_64-pc-windows-msvc.zip"),
                    Archive::Zip,
                    $wx
                ),
                executable: concat!($name, ".exe"),
                script: None,
            },
        }
    }};
}

/// Agents, which live in a folder of their own beside the language servers.
pub(super) const AGENTS: [&str; 1] = ["copilot"];

pub(super) fn lookup(name: &str, target: Target) -> Option<Release> {
    Some(match name {
        "copilot" => copilot(target),
        "ty" => astral!(
            "ty",
            "1.4.0",
            target,
            [
                "80ec879076c2c97f33c19f22600ea3a60bc9bf631703beb4d17bfbb8fea7cb01",
                "ed89cfcc99dad10d147f4c5213232ceff1a8a4add2186dbde65ff560a16f27ac",
                "39d5c84b3e09f443fa3af7b2a5440d53169c40e13252fdbfd8fe8920031aad6b",
                "da95ca55f223889a881a1626369d627649fb89295bef5e9116ee866011f7e316",
                "978f7b9323fca20230151fd412d38a385222dc17c7c643552f6c8be4a583359f"
            ]
        ),
        "ruff" => astral!(
            "ruff",
            "0.17.7",
            target,
            [
                "f1be1196d663ca7cb4809fdb9fa1739987e6b4bde5a34b3b699d489199cdc212",
                "884bfa9e9b31a667ea92354a9ed8726db026202dd7e4acc8796c705c288793e9",
                "bc02f80afc48d0ff3d07c1eab066901f5119283eda815a315ac0c6cfbfb604a3",
                "85eeaf4bebec0a151e030f923096612a2a4eb6b55c676a8842f407ad2fac5ccf",
                "e19951c2aaa3df1a94259d2f56e02e3e7eeffa4d275c094b559d1adf9dd0d7a1"
            ]
        ),
        "tombi" => tombi(target),
        "clangd" => clangd(target),
        "rust-analyzer" => rust_analyzer(target),
        "json" => json(target),
        _ => return None,
    })
}

fn tombi(target: Target) -> Release {
    // No separate upstream checksum file. GitHub release asset digests.
    macro_rules! unix {
        ($triple:literal, $sha:literal) => {
            (
                github!(
                    "tombi-toml/tombi",
                    "v1.12.0",
                    concat!("tombi-cli-1.12.0-", $triple, ".tar.gz"),
                    Archive::TarGz,
                    $sha
                ),
                concat!("tombi-cli-1.12.0-", $triple, "/tombi"),
            )
        };
    }
    let (asset, executable) = match target {
        Target::LinuxX64 => unix!(
            "x86_64-unknown-linux-musl",
            "54dc0e8041b5e0cf4e8ad51687789a88c251cc478f299899bf0d2a2a7dc9b474"
        ),
        Target::LinuxArm64 => unix!(
            "aarch64-unknown-linux-musl",
            "cddbe3a4cf0ca32e1ad92041d5db28f27feb4403c784aca53e25bae5245179b3"
        ),
        Target::MacX64 => unix!(
            "x86_64-apple-darwin",
            "52c17958abb5a445fd9d06544d4c0c617e927c753cd010b7feb55609003d6a17"
        ),
        Target::MacArm64 => unix!(
            "aarch64-apple-darwin",
            "84b81a11b2ad176496d8e244aab65cc92643ca873d500d8e6a83052250e0c15a"
        ),
        Target::WindowsX64 => (
            github!(
                "tombi-toml/tombi",
                "v1.12.0",
                "tombi-cli-1.12.0-x86_64-pc-windows-msvc.zip",
                Archive::Zip,
                "9e58fccae8a9af1d293ab905cc12cfa3a019c6ba6cdd70af8ac8ec6ccc3ea2a3"
            ),
            "tombi.exe",
        ),
    };
    Release {
        version: "1.12.0",
        asset,
        executable,
        script: None,
    }
}

fn clangd(target: Target) -> Release {
    // No separate upstream SHA-256 file. GitHub release asset digests.
    macro_rules! zip {
        ($os:literal, $sha:literal) => {
            github!(
                "clangd/clangd",
                "23.1.0",
                concat!("clangd-", $os, "-23.1.0.zip"),
                Archive::Zip,
                $sha
            )
        };
    }
    let (asset, executable) = match target {
        Target::LinuxX64 => (
            zip!(
                "linux",
                "e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd"
            ),
            "clangd_23.1.0/bin/clangd",
        ),
        // clangd publishes a standalone Linux ZIP for x86-64. On ARM64 use
        // LLVM's official toolchain archive and keep clangd and its headers.
        Target::LinuxArm64 => (
            github!(
                "llvm/llvm-project",
                "llvmorg-23.1.0",
                "LLVM-23.1.0-Linux-ARM64.tar.xz",
                Archive::TarXz(&[
                    "LLVM-23.1.0-Linux-ARM64/bin/clangd",
                    "LLVM-23.1.0-Linux-ARM64/lib/clang"
                ]),
                "cfb31bfc713ef453248bf5bd026312f838ad6c52c25623e987cb6a340f3050d4"
            ),
            "LLVM-23.1.0-Linux-ARM64/bin/clangd",
        ),
        Target::MacX64 | Target::MacArm64 => (
            zip!(
                "mac",
                "1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253"
            ),
            "clangd_23.1.0/bin/clangd",
        ),
        Target::WindowsX64 => (
            zip!(
                "windows",
                "23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810"
            ),
            "clangd_23.1.0/bin/clangd.exe",
        ),
    };
    Release {
        version: "23.1.0",
        asset,
        executable,
        script: None,
    }
}

/// GitHub publishes each computer's program as an npm package of its own, which
/// needs no Node. The digests are of the registry's files, checked against the
/// SHA-512 that the registry lists.
fn copilot(target: Target) -> Release {
    macro_rules! package {
        ($platform:literal, $program:literal, $sha:literal) => {
            Release {
                version: "1.0.129",
                asset: Asset {
                    url: concat!(
                        "https://registry.npmjs.org/@github/copilot-",
                        $platform,
                        "/-/copilot-",
                        $platform,
                        "-1.0.129.tgz"
                    ),
                    archive: Archive::TarGz,
                    sha256: $sha,
                },
                executable: $program,
                script: None,
            }
        };
    }
    match target {
        Target::LinuxX64 => package!(
            "linux-x64",
            "package/copilot",
            "5ba0ebcdd6c60e35137f17396b1dd7eaf9d1c00cd86e0b9b98295c2e1ddf903a"
        ),
        Target::LinuxArm64 => package!(
            "linux-arm64",
            "package/copilot",
            "1bc81a192e5f7088b878f95cd77d26c937cad449d034f970d8ee8a1ba36eb4a4"
        ),
        Target::MacX64 => package!(
            "darwin-x64",
            "package/copilot",
            "234e512739fba36c3c13c59a67427e0f41f38bc879a12ef6a369a59ed0b74748"
        ),
        Target::MacArm64 => package!(
            "darwin-arm64",
            "package/copilot",
            "46fadf38f617932319e431219628286cef58d66be912ce45e7bc7e0becbc7b16"
        ),
        Target::WindowsX64 => package!(
            "win32-x64",
            "package/copilot.exe",
            "4398ba6d3be99b9f89f189dbf779dd8da9d8f0677e4a2d8a734e590ad069e0d6"
        ),
    }
}

fn rust_analyzer(target: Target) -> Release {
    // No separate upstream checksum file. GitHub release asset digests.
    macro_rules! asset {
        ($triple:literal, $suffix:literal, $archive:expr, $sha:literal) => {
            github!(
                "rust-lang/rust-analyzer",
                "2026-12-14",
                concat!("rust-analyzer-", $triple, $suffix),
                $archive,
                $sha
            )
        };
    }
    // The choice depends on the host loader, even for a static outpostd.
    let linux_x64_gnu = matches!(target, Target::LinuxX64)
        && !std::path::Path::new("/lib/ld-musl-x86_64.so.1").is_file();
    let (asset, executable) = match target {
        Target::LinuxX64 if linux_x64_gnu => (
            asset!(
                "x86_64-unknown-linux-gnu",
                ".gz",
                Archive::Gzip,
                "44c2436c03cc11c5d937bcb6724f7af28ee82912bc8dfd40d93d552b4f683584"
            ),
            "rust-analyzer",
        ),
        Target::LinuxX64 => (
            asset!(
                "x86_64-unknown-linux-musl",
                ".gz",
                Archive::Gzip,
                "dc427e51e74f25cce25411423e98f218b7eba837b7e31d40bbacc4e0e43ee51c"
            ),
            "rust-analyzer",
        ),
        Target::LinuxArm64 => (
            asset!(
                "aarch64-unknown-linux-gnu",
                ".gz",
                Archive::Gzip,
                "f09f3e77c07f928b9dc8d56589fb33104f8fe0a4c2a7ea8cf3984d33f3f34058"
            ),
            "rust-analyzer",
        ),
        Target::MacX64 => (
            asset!(
                "x86_64-apple-darwin",
                ".gz",
                Archive::Gzip,
                "558f50537c3852ca9f911c08fbc9252def05aedfa45f9c0ad641e93b4eab04db"
            ),
            "rust-analyzer",
        ),
        Target::MacArm64 => (
            asset!(
                "aarch64-apple-darwin",
                ".gz",
                Archive::Gzip,
                "ee92f8dc78d46b0e8929d18da8184f40f6e839c009a7bc1b64a3d4ad00ee9e4f"
            ),
            "rust-analyzer",
        ),
        Target::WindowsX64 => (
            asset!(
                "x86_64-pc-windows-msvc",
                ".zip",
                Archive::Zip,
                "257bd90f70144fd737bd05bce8a465e4935b1dbf9765bfbc451147de65f6e7e5"
            ),
            "rust-analyzer.exe",
        ),
    };
    Release {
        // Give the two Linux x86-64 builds separate cache entries.
        version: if linux_x64_gnu {
            "2026-12-14-gnu"
        } else {
            "2026-12-14"
        },
        asset,
        executable,
        script: None,
    }
}

fn json(target: Target) -> Release {
    // light-json-lsp handles schema diagnostics, navigation and formatting
    // as a standalone binary on Linux and macOS. It has no Windows release.
    // No standalone upstream checksum file. GitHub release asset digests.
    macro_rules! binary {
        ($target:literal, $sha:literal) => {
            github!(
                "libkakashi/light-json-lsp",
                "v0.1.0",
                concat!("light-json-lsp-", $target, ".tar.gz"),
                Archive::TarGz,
                $sha
            )
        };
    }
    let asset = match target {
        Target::LinuxX64 => binary!(
            "x86_64-linux",
            "a07498ccb5c8ab6aa9402dcb2c998811dd7d26c99ea26d00b4e5f72aab85c1dd"
        ),
        Target::LinuxArm64 => binary!(
            "aarch64-linux",
            "b4ecbce6fcdeeec263e400f9cb4d95439931e681f70c51047a67f183f79a49d6"
        ),
        Target::MacX64 => binary!(
            "x86_64-macos",
            "1b053b1cb6e14ae56eeda14c52273cd7ca8219ed323d4decd59981050049e312"
        ),
        Target::MacArm64 => binary!(
            "aarch64-macos",
            "80e4b8bfb0ceb9e2d1374ac4b5b9e4eee2146e5d019c559a53cb2e159fb779e4"
        ),
        Target::WindowsX64 => {
            // The bundled VS Code server needs only Node. Install both in
            // the cache, using Node's SHASUMS256 and a locally computed SHA-256
            // for the npm package (npm publishes SHA-512 integrity).
            return Release {
                version: "2.0.6-node22.24.0",
                asset: Asset {
                    url: "https://nodejs.org/dist/v22.24.0/win-x64/node.exe",
                    archive: Archive::Binary,
                    sha256: "f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825",
                },
                executable: "node.exe",
                script: Some((
                    Asset {
                        url: "https://registry.npmjs.org/@t1ckbase/vscode-langservers-extracted/-/vscode-langservers-extracted-2.0.6.tgz",
                        archive: Archive::TarGz,
                        sha256: "f829abfe8c0efa2cf8d9355cf83fda61252550811abc7dd807b1285612ba88c6",
                    },
                    "package/bin/json.js",
                )),
            };
        }
    };
    Release {
        version: "0.1.0",
        asset,
        executable: "light-json-lsp",
        script: None,
    }
}
