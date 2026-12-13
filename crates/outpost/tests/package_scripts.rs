use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn run(script: &str, dir: &Path, env: &[(&str, &str)]) -> std::process::Output {
    let mut command = Command::new("sh");
    command.arg(repo_root().join("scripts").join(script)).current_dir(dir);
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
    assert!(packaged.status.success(), "{}", String::from_utf8_lossy(&packaged.stderr));
    let archive = String::from_utf8(packaged.stdout).unwrap();
    let archive = archive.trim();
    assert!(archive.ends_with("outpost-0.5.0-x86_64-unknown-linux-gnu.tar.gz"));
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
    let from = extract.join("outpost-0.5.0-x86_64-unknown-linux-gnu");

    let installed = Command::new("sh")
        .arg(repo_root().join("scripts/install.sh"))
        .arg("--from")
        .arg(&from)
        .arg("--prefix")
        .arg(&prefix)
        .output()
        .unwrap();
    assert!(installed.status.success(), "{}", String::from_utf8_lossy(&installed.stderr));
    assert_eq!(fs::read(prefix.join("bin/outpost")).unwrap(), b"client-binary");
    assert_eq!(fs::read(prefix.join("bin/outpostd")).unwrap(), b"daemon-binary");
    let record = fs::read_to_string(prefix.join("share/outpost/installed.txt")).unwrap();
    assert!(record.contains("version 0.5.0"));
    assert_eq!(fs::read(prefix.join("keep.txt")).unwrap(), b"keep");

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
    fs::write(prefix.join("share/outpost/installed.txt"), "bin/../keep.txt\n").unwrap();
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
fn package_script_reports_a_missing_binary() {
    let root = std::env::temp_dir().join(format!("outpost-package-missing-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("bins")).unwrap();
    let output = run(
        "package.sh",
        &root,
        &[
            ("OUTPOST_PACKAGE_BIN_DIR", root.join("bins").to_str().unwrap()),
            ("OUTPOST_PACKAGE_DIST", root.join("dist").to_str().unwrap()),
            ("OUTPOST_PACKAGE_TARGET", "x86_64-unknown-linux-gnu"),
        ],
    );
    assert!(!output.status.success());
    let _ = fs::remove_dir_all(&root);
}
