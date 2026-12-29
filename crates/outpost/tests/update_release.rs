use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

fn scratch(label: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let id = N.fetch_add(1, Ordering::Relaxed);
    let path =
        std::env::temp_dir().join(format!("outpost-upd-{label}-{}-{id}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    path
}

fn file_url(path: &Path) -> String {
    let text = path.display().to_string().replace('\\', "/");
    assert!(!text.contains('"'), "{text}");
    format!("file://{text}")
}

struct Server(std::process::Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn serve(dir: &Path) -> (Server, u16) {
    let script = r#"
import socketserver
from http.server import SimpleHTTPRequestHandler
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        return
with socketserver.TCPServer(("127.0.0.1", 0), Quiet) as httpd:
    print(httpd.server_address[1], flush=True)
    httpd.serve_forever()
"#;
    let mut child = Command::new("python3")
        .arg("-c")
        .arg(script)
        .current_dir(dir)
        .env("PYTHONUNBUFFERED", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        let n = stdout.read(&mut byte).expect("read server port");
        assert_eq!(n, 1, "update server exited");
        if byte[0] == b'\n' {
            break;
        }
        line.push(byte[0]);
        assert!(line.len() < 16, "bad server port");
    }
    let port = String::from_utf8(line).unwrap().trim().parse().unwrap();
    (Server(child), port)
}

/// A program's name in this computer's releases.
fn program(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// Packs `files`, by name and content, as releases for this computer are.
fn pack(archive: &Path, folder: &str, files: &[(&str, &[u8])]) {
    let script = r#"
import io, sys, tarfile, zipfile
path, folder, names = sys.argv[1], sys.argv[2], sys.argv[3:]
files = [(name.split("=", 1)[0], bytes.fromhex(name.split("=", 1)[1])) for name in names]
if path.endswith(".zip"):
    with zipfile.ZipFile(path, "w") as archive:
        for name, body in files:
            archive.writestr(name, body)
else:
    with tarfile.open(path, "w:gz") as archive:
        for name, body in files:
            info = tarfile.TarInfo(folder + name)
            info.size = len(body)
            archive.addfile(info, io.BytesIO(body))
"#;
    let files = files.iter().map(|(name, body)| {
        let body: String = body.iter().map(|byte| format!("{byte:02x}")).collect();
        format!("{name}={body}")
    });
    let status = Command::new("python3")
        .args(["-c", script, archive.to_str().unwrap(), folder])
        .args(files)
        .status()
        .unwrap();
    assert!(status.success());
}

fn archive_name(version: &str, triple: &str) -> String {
    let kind = if triple.contains("windows") { "zip" } else { "tar.gz" };
    format!("outpost-{version}-{triple}.{kind}")
}

fn write_archive(dir: &Path, version: &str, triple: &str, client: &[u8], daemon: &[u8]) -> String {
    let folder = format!("outpost-{version}-{triple}");
    let archive_name = archive_name(version, triple);
    let number = format!("{version}\n");
    let mut files = vec![("VERSION", number.as_bytes())];
    let (outpost, outpostd) = (program("outpost"), program("outpostd"));
    files.extend([(outpost.as_str(), client), (outpostd.as_str(), daemon)]);
    if cfg!(windows) {
        // The daemon for Linux hosts comes with it.
        files.push(("outpostd", b"linux-daemon"));
    }
    pack(&dir.join(&archive_name), &format!("{folder}/"), &files);
    let sum = Command::new("sha256sum")
        .arg(&archive_name)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        sum.status.success(),
        "{}",
        String::from_utf8_lossy(&sum.stderr)
    );
    fs::write(dir.join(format!("{archive_name}.sha256")), &sum.stdout).unwrap();
    archive_name
}

fn manifest(dir: &Path, archive_name: &str, base: &str) -> PathBuf {
    let sum_name = format!("{archive_name}.sha256");
    let body = format!(
        r#"{{"tag_name":"vtest","assets":[{{"name":"{archive_name}","browser_download_url":"{base}/{archive_name}"}},{{"name":"{sum_name}","browser_download_url":"{base}/{sum_name}"}}]}}"#
    );
    let path = dir.join("latest.json");
    fs::write(&path, body).unwrap();
    path
}

#[test]
fn update_command_installs_a_local_http_release() {
    let triple = outpost::update::host_triple().unwrap();
    let root = scratch("http");
    let archive = write_archive(&root, "0.9.1", triple, b"new-client", b"new-daemon");
    let (server, port) = serve(&root);
    let manifest = manifest(&root, &archive, &format!("http://127.0.0.1:{port}"));
    let bin = scratch("bin");
    fs::write(bin.join(program("outpost")), b"old-client").unwrap();
    fs::write(bin.join(program("outpostd")), b"old-daemon").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_outpost"))
        .arg("update")
        .env("OUTPOST_UPDATE_MANIFEST", &manifest)
        .env("OUTPOST_UPDATE_BIN_DIR", &bin)
        .output()
        .unwrap();
    drop(server);
    assert!(
        output.status.success(),
        "stdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.contains("Updated outpost 0.9.1"), "{stdout}");
    assert_eq!(fs::read(bin.join(program("outpost"))).unwrap(), b"new-client");
    assert_eq!(fs::read(bin.join(program("outpostd"))).unwrap(), b"new-daemon");
    assert!(!bin.join(format!(".{}.new", program("outpost"))).exists());
    assert!(!bin.join(format!(".{}.new", program("outpostd"))).exists());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&bin);
}

#[test]
fn update_rejects_a_bad_checksum_and_keeps_the_old_binaries() {
    let triple = outpost::update::host_triple().unwrap();
    let root = scratch("sum");
    let archive_name = write_archive(&root, "0.9.2", triple, b"new-client", b"new-daemon");
    let archive = root.join(&archive_name);
    let mut bytes = fs::read(&archive).unwrap();
    bytes[0] ^= 0xff;
    fs::write(&archive, bytes).unwrap();
    let manifest = manifest(&root, &archive_name, &file_url(&root));
    let bin = scratch("sum-bin");
    fs::write(bin.join(program("outpost")), b"old-client").unwrap();
    fs::write(bin.join(program("outpostd")), b"old-daemon").unwrap();
    let error = outpost::update::apply_release(&file_url(&manifest), &bin, triple).unwrap_err();
    let text = format!("{error:#}");
    assert!(text.contains("SHA256"), "{text}");
    assert_eq!(fs::read(bin.join(program("outpost"))).unwrap(), b"old-client");
    assert_eq!(fs::read(bin.join(program("outpostd"))).unwrap(), b"old-daemon");
    assert!(!bin.join(format!(".{}.new", program("outpost"))).exists());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&bin);
}

#[test]
fn update_rejects_an_archive_that_escapes_its_directory() {
    let triple = outpost::update::host_triple().unwrap();
    let root = scratch("escape");
    let escape = format!("outpost-escape-{}", std::process::id());
    let archive_name = archive_name("9.9.9", triple);
    let archive = root.join(&archive_name);
    let member = format!("../{escape}");
    pack(&archive, "", &[(&member, b"escaped")]);
    let sum = Command::new("sha256sum")
        .arg(&archive_name)
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(sum.status.success());
    fs::write(root.join(format!("{archive_name}.sha256")), &sum.stdout).unwrap();
    let manifest = manifest(&root, &archive_name, &file_url(&root));
    let bin = scratch("escape-bin");
    let error = outpost::update::apply_release(&file_url(&manifest), &bin, triple).unwrap_err();
    let text = format!("{error:#}");
    assert!(
        text.contains("not safe") || text.contains("cannot list") || text.contains("unsafe"),
        "{text}"
    );
    assert!(!std::env::temp_dir().join(&escape).exists(), "{text}");
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&bin);
}

#[test]
fn update_installs_a_windows_zip_for_that_target() {
    let triple = "x86_64-pc-windows-msvc";
    let root = scratch("zip");
    let archive_name = format!("outpost-0.9.3-{triple}.zip");
    let archive = root.join(&archive_name);
    let status = Command::new("python3")
        .args([
            "-c",
            "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n    z.writestr('outpost.exe', b'MZ-new')\n    z.writestr('outpostd.exe', b'MZ-daemon')\n    z.writestr('outpostd', b'ELF-new')\n    z.writestr('VERSION', '0.9.3\\n')\n",
            archive.to_str().unwrap(),
        ])
        .status()
        .unwrap();
    assert!(status.success());
    let sum = Command::new("sha256sum")
        .arg(&archive_name)
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(
        sum.status.success(),
        "{}",
        String::from_utf8_lossy(&sum.stderr)
    );
    fs::write(root.join(format!("{archive_name}.sha256")), &sum.stdout).unwrap();
    let manifest = manifest(&root, &archive_name, &file_url(&root));
    let bin = scratch("zip-bin");
    fs::write(bin.join("outpost.exe"), b"MZ-old").unwrap();
    let updated = outpost::update::apply_release(&file_url(&manifest), &bin, triple).unwrap();
    assert_eq!(updated.version, "0.9.3");
    assert_eq!(fs::read(bin.join("outpost.exe")).unwrap(), b"MZ-new");
    // The daemons for this computer and for SSH hosts have to be of the same version.
    assert_eq!(fs::read(bin.join("outpostd.exe")).unwrap(), b"MZ-daemon");
    assert_eq!(fs::read(bin.join("outpostd")).unwrap(), b"ELF-new");
    assert!(!bin.join(".outpost.exe.new").exists());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&bin);
}

#[test]
fn help_lists_the_update_command() {
    let output = Command::new(env!("CARGO_BIN_EXE_outpost"))
        .arg("--help")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("outpost update"));
}
