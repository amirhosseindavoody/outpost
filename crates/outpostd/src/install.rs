//! Final step of a daemon upgrade, run by the freshly uploaded binary itself
//! so the host needs no extra tools (it used to need Perl).

#![allow(clippy::disallowed_methods, reason = "writes the daemon itself")]

use anyhow::{Context, Result, bail, ensure};
use crate::host::{Careful, Private};
use std::fs;
use std::path::Path;

/// Takes the daemon lock without blocking, then moves `source` over
/// `destination` while holding it, so a daemon that starts meanwhile can't
/// keep running the old binary unnoticed.
pub fn install(lock: &Path, source: &Path, destination: &Path) -> Result<()> {
    let file = fs::OpenOptions::new()
        // Windows locks only a file that is open for reading or writing it all.
        .read(true)
        .append(true)
        .create(true)
        .private()
        .no_follow()
        .open(lock)
        .context("Cannot open daemon lock")?;
    let metadata = file.metadata().context("Cannot open daemon lock")?;
    ensure!(
        metadata.is_file() && crate::host::is_own(&metadata),
        "Daemon lock must be a regular file owned by the daemon user"
    );
    match file.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => {
            bail!("Daemon started during installation; confirmation required")
        }
        Err(fs::TryLockError::Error(error)) => return Err(error).context("Cannot lock daemon lock"),
    }
    fs::rename(source, destination).context("Cannot install daemon")?;
    Ok(())
}

pub fn main(args: &[String]) -> Result<()> {
    match args {
        [lock, source, destination] => {
            install(Path::new(lock), Path::new(source), Path::new(destination))
        }
        _ => bail!("usage: outpostd --install-into <lock> <source> <destination>"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("outpostd-install-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn moves_the_binary_while_holding_the_lock() {
        let dir = dir("ok");
        fs::write(dir.join("new"), "new").unwrap();
        fs::write(dir.join("outpostd"), "old").unwrap();
        install(&dir.join("lock"), &dir.join("new"), &dir.join("outpostd")).unwrap();
        assert_eq!(fs::read_to_string(dir.join("outpostd")).unwrap(), "new");
        assert!(!dir.join("new").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_while_a_daemon_holds_the_lock() {
        let dir = dir("held");
        fs::write(dir.join("new"), "new").unwrap();
        fs::write(dir.join("outpostd"), "old").unwrap();
        let held = fs::File::create(dir.join("lock")).unwrap();
        held.try_lock().unwrap();
        let error =
            install(&dir.join("lock"), &dir.join("new"), &dir.join("outpostd")).unwrap_err();
        assert!(
            error.to_string().contains("confirmation required"),
            "{error:#}"
        );
        assert_eq!(fs::read_to_string(dir.join("outpostd")).unwrap(), "old");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_symlinked_lock() {
        let dir = dir("symlink");
        fs::write(dir.join("new"), "new").unwrap();
        fs::write(dir.join("elsewhere"), "untouched").unwrap();
        std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join("lock")).unwrap();
        assert!(install(&dir.join("lock"), &dir.join("new"), &dir.join("outpostd")).is_err());
        assert!(!dir.join("outpostd").exists());
        assert_eq!(
            fs::read_to_string(dir.join("elsewhere")).unwrap(),
            "untouched"
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
