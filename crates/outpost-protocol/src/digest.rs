//! The bytes a package's digest covers. The daemon checks what it downloaded
//! with them, and `cargo xtask packages` writes the official list with them,
//! so both must feed a hash the same.

use std::io;
use std::path::Path;

/// Feeds `hash` every file of the package at `dir` but `.git`, in the order
/// of their paths: the path, whether the file runs, its length and its bytes.
/// A link is refused, since it could point outside the package.
pub fn package_bytes(dir: &Path, hash: &mut dyn FnMut(&[u8])) -> io::Result<()> {
    let mut files = Vec::new();
    collect(dir, "", &mut files)?;
    files.sort();
    for name in files {
        let path = dir.join(&name);
        let bytes = std::fs::read(&path)?;
        hash(name.as_bytes());
        hash(&[0, u8::from(runs(&path)?)]);
        hash(&(bytes.len() as u64).to_le_bytes());
        hash(&bytes);
    }
    Ok(())
}

fn collect(dir: &Path, prefix: &str, files: &mut Vec<String>) -> io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| io::Error::other("a file name isn't UTF-8"))?;
        if name == ".git" {
            continue;
        }
        let path = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        if kind.is_dir() {
            collect(&entry.path(), &format!("{path}/"), files)?;
        } else if kind.is_file() {
            files.push(path);
        } else {
            return Err(io::Error::other(format!("{path} is not a plain file")));
        }
    }
    Ok(())
}

#[cfg(unix)]
fn runs(path: &Path) -> io::Result<bool> {
    use std::os::unix::fs::PermissionsExt;
    Ok(std::fs::metadata(path)?.permissions().mode() & 0o100 != 0)
}

#[cfg(not(unix))]
fn runs(_: &Path) -> io::Result<bool> {
    Ok(false)
}
