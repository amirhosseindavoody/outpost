//! The scripts that pack the downloads, which run on Linux and macOS.

#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn run(script: &str, dir: &Path, env: &[(&str, &str)]) -> std::process::Output {
    let mut command = Command::new("sh");
    command
        .arg(repo_root().join("scripts").join(script))
        .current_dir(dir);
    for (key, value) in env {
        command.env(key, value);
    }
    command.output().expect("run script")
}

fn write_payload(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("outpost"), b"client-binary").unwrap();
    fs::write(dir.join("outpostd"), b"daemon-binary").unwrap();
}

#[test]
fn package_scripts_check_sums_install_and_remove_only_those_files() {
    let unique = std::process::id();
    let root = std::env::temp_dir().join(format!("outpost-package-{unique}"));
    let _ = fs::remove_dir_all(&root);
    let bins = root.join("bins");
    let dist = root.join("dist");
    let prefix = root.join("prefix");
    write_payload(&bins);
    fs::create_dir_all(&prefix).unwrap();
    fs::write(prefix.join("keep.txt"), b"keep").unwrap();

    let packaged = run(
        "package.sh",
        &root,
        &[
            ("OUTPOST_PACKAGE_BIN_DIR", bins.to_str().unwrap()),
            ("OUTPOST_PACKAGE_DIST", dist.to_str().unwrap()),
            ("OUTPOST_PACKAGE_TARGET", "x86_64-unknown-linux-gnu"),
        ],
    );
    assert!(
        packaged.status.success(),
        "{}",
        String::from_utf8_lossy(&packaged.stderr)
    );
    let archive = String::from_utf8(packaged.stdout).unwrap();
    let archive = archive.trim();
    assert!(archive.ends_with(&format!(
        "outpost-{VERSION}-x86_64-unknown-linux-gnu.tar.gz"
    )));
    let check = Command::new("sha256sum")
        .arg("-c")
        .arg(format!("{archive}.sha256"))
        .current_dir(&dist)
        .status()
        .unwrap();
    assert!(check.success());

    let extract = root.join("extract");
    fs::create_dir_all(&extract).unwrap();
    let unpacked = Command::new("tar")
        .args(["-xzf", archive, "-C"])
        .arg(&extract)
        .status()
        .unwrap();
    assert!(unpacked.success());
    let from = extract.join(format!("outpost-{VERSION}-x86_64-unknown-linux-gnu"));
    assert!(from.join("install.sh").is_file());
    assert!(from.join("uninstall.sh").is_file());

    let installed = Command::new("sh")
        .arg(repo_root().join("scripts/install.sh"))
        .arg("--from")
        .arg(&from)
        .arg("--prefix")
        .arg(&prefix)
        .output()
        .unwrap();
    assert!(
        installed.status.success(),
        "{}",
        String::from_utf8_lossy(&installed.stderr)
    );
    assert_eq!(
        fs::read(prefix.join("bin/outpost")).unwrap(),
        b"client-binary"
    );
    assert_eq!(
        fs::read(prefix.join("bin/outpostd")).unwrap(),
        b"daemon-binary"
    );
    let record = fs::read_to_string(prefix.join("share/outpost/installed.txt")).unwrap();
    assert!(record.contains(&format!("version {VERSION}")));
    assert_eq!(fs::read(prefix.join("keep.txt")).unwrap(), b"keep");

    let from_archive = Command::new("sh")
        .arg(from.join("install.sh"))
        .arg("--prefix")
        .arg(root.join("from-archive"))
        .output()
        .unwrap();
    assert!(
        from_archive.status.success(),
        "{}",
        String::from_utf8_lossy(&from_archive.stderr)
    );
    assert_eq!(
        fs::read(root.join("from-archive/bin/outpost")).unwrap(),
        b"client-binary"
    );

    if Command::new("dpkg-deb")
        .arg("--version")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
    {
        let deb = dist.join(format!("outpost_{VERSION}_amd64.deb"));
        assert!(deb.is_file(), "missing {}", deb.display());
        let info = Command::new("dpkg-deb")
            .args(["-f"])
            .arg(&deb)
            .args(["Package", "Version", "Architecture"])
            .output()
            .unwrap();
        let text = String::from_utf8(info.stdout).unwrap();
        assert!(text.contains("outpost"), "{text}");
        assert!(text.contains(VERSION), "{text}");
        assert!(text.contains("amd64"), "{text}");
        let contents = String::from_utf8(
            Command::new("dpkg-deb")
                .arg("-c")
                .arg(&deb)
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        assert!(contents.contains("usr/bin/outpost"));
        assert!(contents.contains("usr/bin/outpostd"));
        let sum = Command::new("sha256sum")
            .arg("-c")
            .arg(dist.join(format!("outpost_{VERSION}_amd64.deb.sha256")))
            .current_dir(&dist)
            .status()
            .unwrap();
        assert!(sum.success());
    }

    fs::write(from.join("outpost"), b"tampered").unwrap();
    let rejected = Command::new("sh")
        .arg(repo_root().join("scripts/install.sh"))
        .arg("--from")
        .arg(&from)
        .arg("--prefix")
        .arg(root.join("other"))
        .output()
        .unwrap();
    assert!(!rejected.status.success());
    assert!(!root.join("other/bin/outpost").exists());

    let removed = Command::new("sh")
        .arg(repo_root().join("scripts/uninstall.sh"))
        .arg("--prefix")
        .arg(&prefix)
        .status()
        .unwrap();
    assert!(removed.success());
    assert!(!prefix.join("bin/outpost").exists());
    assert!(!prefix.join("bin/outpostd").exists());
    assert!(!prefix.join("share/outpost/installed.txt").exists());
    assert_eq!(fs::read(prefix.join("keep.txt")).unwrap(), b"keep");

    let again = Command::new("sh")
        .arg(repo_root().join("scripts/uninstall.sh"))
        .arg("--prefix")
        .arg(&prefix)
        .status()
        .unwrap();
    assert!(!again.success());

    fs::create_dir_all(prefix.join("share/outpost")).unwrap();
    fs::write(
        prefix.join("share/outpost/installed.txt"),
        "bin/../keep.txt\n",
    )
    .unwrap();
    let refused = Command::new("sh")
        .arg(repo_root().join("scripts/uninstall.sh"))
        .arg("--prefix")
        .arg(&prefix)
        .status()
        .unwrap();
    assert!(!refused.success());
    assert_eq!(fs::read(prefix.join("keep.txt")).unwrap(), b"keep");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn package_script_names_the_aarch64_musl_archive_for_update() {
    let root = std::env::temp_dir().join(format!("outpost-package-arm64-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let bins = root.join("bins");
    let dist = root.join("dist");
    write_payload(&bins);
    let packaged = run(
        "package.sh",
        &root,
        &[
            ("OUTPOST_PACKAGE_BIN_DIR", bins.to_str().unwrap()),
            ("OUTPOST_PACKAGE_DIST", dist.to_str().unwrap()),
            ("OUTPOST_PACKAGE_TARGET", "aarch64-unknown-linux-musl"),
        ],
    );
    assert!(
        packaged.status.success(),
        "{}",
        String::from_utf8_lossy(&packaged.stderr)
    );
    let archive = String::from_utf8(packaged.stdout).unwrap();
    let archive = archive.trim();
    assert!(
        archive.ends_with(&format!(
            "outpost-{VERSION}-aarch64-unknown-linux-musl.tar.gz"
        )),
        "{archive}"
    );
    assert!(Path::new(&format!("{archive}.sha256")).is_file());
    assert!(!dist.join(format!("outpost_{VERSION}_arm64.deb")).exists());
    let extract = root.join("extract");
    fs::create_dir_all(&extract).unwrap();
    assert!(
        Command::new("tar")
            .args(["-xzf", archive, "-C"])
            .arg(&extract)
            .status()
            .unwrap()
            .success()
    );
    let from = extract.join(format!("outpost-{VERSION}-aarch64-unknown-linux-musl"));
    assert!(from.join("install.sh").is_file());
    assert!(from.join("outpostd").is_file());
    assert!(from.join("SHA256SUMS").is_file());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn package_script_reports_a_missing_binary() {
    let root = std::env::temp_dir().join(format!("outpost-package-missing-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("bins")).unwrap();
    let output = run(
        "package.sh",
        &root,
        &[
            (
                "OUTPOST_PACKAGE_BIN_DIR",
                root.join("bins").to_str().unwrap(),
            ),
            ("OUTPOST_PACKAGE_DIST", root.join("dist").to_str().unwrap()),
            ("OUTPOST_PACKAGE_TARGET", "x86_64-unknown-linux-gnu"),
        ],
    );
    assert!(!output.status.success());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn windows_script_zips_a_portable_client_when_the_exe_exists() {
    let root = std::env::temp_dir().join(format!("outpost-windows-zip-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let exe = root.join("outpost.exe");
    fs::write(&exe, b"MZ-fake-client").unwrap();
    fs::write(root.join("outpostd.exe"), b"MZ-fake-daemon").unwrap();
    let daemon = root.join("outpostd");
    fs::write(&daemon, b"\x7fELF-fake-daemon").unwrap();
    let dist = root.join("dist");
    let output = Command::new("sh")
        .arg(repo_root().join("scripts/package-windows.sh"))
        .env_remove("OUTPOST_ALL_FORMATS")
        .env("OUTPOST_WINDOWS_EXE", &exe)
        .env("OUTPOST_WINDOWS_DAEMON", &daemon)
        .env("OUTPOST_PACKAGE_DIST", &dist)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let zip = String::from_utf8(output.stdout).unwrap();
    // Installers follow on lines of their own where their tools are.
    let zip = zip.lines().next().unwrap_or_default();
    assert!(
        zip.ends_with(&format!("outpost-{VERSION}-x86_64-pc-windows-msvc.zip")),
        "{zip}"
    );
    let names = Command::new("python3")
        .args([
            "-c",
            "import sys, zipfile; print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))",
            zip,
        ])
        .output()
        .unwrap();
    let names = String::from_utf8(names.stdout).unwrap();
    assert!(names.contains("outpost.exe"), "{names}");
    // One daemon for this computer, and one for the Linux hosts it connects to.
    assert!(names.lines().any(|name| name == "outpostd.exe"), "{names}");
    assert!(names.lines().any(|name| name == "outpostd"), "{names}");
    assert!(names.contains("VERSION"), "{names}");
    let version = Command::new("python3")
        .args([
            "-c",
            "import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read('VERSION'))",
            zip,
        ])
        .output()
        .unwrap();
    assert_eq!(version.stdout, format!("{VERSION}\n").into_bytes());
    let sum = Command::new("sha256sum")
        .arg("-c")
        .arg(Path::new(zip).with_extension("zip.sha256"))
        .current_dir(&dist)
        .status()
        .unwrap();
    assert!(sum.success());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn windows_script_explains_when_the_exe_is_missing() {
    let root = std::env::temp_dir().join(format!("outpost-windows-missing-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let output = Command::new("sh")
        .arg(repo_root().join("scripts/package-windows.sh"))
        .env("OUTPOST_WINDOWS_EXE", root.join("missing.exe"))
        .env("OUTPOST_PACKAGE_DIST", root.join("dist"))
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("link.exe"), "{stderr}");
    let _ = fs::remove_dir_all(&root);
}
