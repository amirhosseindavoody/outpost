//! Programs that tests write and then start.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// Writes the program `text` to `path`, from another process. Were it written
/// here, a program that another test starts at that moment would hold the open
/// file for an instant, and Linux refuses to start a file that is open for
/// writing ("Text file busy").
pub fn write_program(path: &Path, text: &str) {
    let mut writer = Command::new("/bin/sh")
        .args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"])
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    writer.stdin.take().unwrap().write_all(text.as_bytes()).unwrap();
    assert!(writer.wait().unwrap().success(), "write {}", path.display());
}
