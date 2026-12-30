//! A daemon of an older version, left running by an update.
#![cfg(unix)]

use outpost_protocol::{Request, Response, VERSION, read_frame, write_frame};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use std::{env, fs, thread};

const FOLDER: &str = "OUTPOST_TEST_OLD_DAEMON";

/// Ends the old daemon when the test fails before `outpost stop` did.
struct Ended(Child);

impl Drop for Ended {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Not a test: the old daemon, which `stop_ends_a_daemon_of_another_protocol`
/// starts. It holds the lock, tells its protocol and hears nothing else.
#[test]
fn be_an_old_daemon() {
    let Some(folder) = env::var_os(FOLDER).map(PathBuf::from) else { return };
    let lock = fs::File::create(folder.join("outpostd.lock")).unwrap();
    lock.try_lock().unwrap();
    let listener = UnixListener::bind(folder.join("outpostd.sock")).unwrap();
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        if let Ok(Some(Request::Hello { .. })) = read_frame(&mut stream) {
            let _ = write_frame(&mut stream, &Response::Hello { version: VERSION - 1 });
        }
    }
}

#[test]
fn stop_ends_a_daemon_of_another_protocol() {
    let folder = env::temp_dir().join(format!("outpost-old-{}", std::process::id()));
    fs::create_dir_all(&folder).unwrap();
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
    let old = Command::new(env::current_exe().unwrap())
        .args(["be_an_old_daemon", "--exact"])
        .env(FOLDER, &folder)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut old = Ended(old);
    let deadline = Instant::now() + Duration::from_secs(20);
    while !folder.join("outpostd.sock").exists() {
        assert!(Instant::now() < deadline, "the old daemon didn't start");
        thread::sleep(Duration::from_millis(20));
    }
    let outpost = |word: &str| {
        let output = Command::new(env!("CARGO_BIN_EXE_outpost"))
            .arg(word)
            .env("OUTPOST_RUNTIME_DIR", &folder)
            .output()
            .unwrap();
        (output.status.success(), [output.stdout, output.stderr].concat())
    };

    let (_, status) = outpost("status");
    assert!(String::from_utf8_lossy(&status).contains("does not match client version"));
    let (stopped, told) = outpost("stop");
    assert!(stopped, "{}", String::from_utf8_lossy(&told));
    assert!(!old.0.wait().unwrap().success());
    let (_, told) = outpost("stop");
    assert!(String::from_utf8_lossy(&told).contains("not running"));
    let _ = fs::remove_dir_all(&folder);
}
