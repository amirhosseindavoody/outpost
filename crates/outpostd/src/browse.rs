//! The folders of this computer, for a window that looks for one to open. It
//! needs no open workspace, and names files
//! only when it is asked to.

use anyhow::{Context, Result};
use outpost_protocol::{Folder, Folders};
use std::path::{Path, PathBuf};

/// How many folders, and how many files, one answer names.
const LIMIT: usize = 4096;

/// The folders in `path`, which is absolute or relative to the home folder,
/// and with `with_files` the files too.
pub fn browse(path: &str, with_files: bool) -> Result<Folders> {
    let home = crate::host::home().context("the daemon has no home folder")?;
    let given = Path::new(path);
    let asked: PathBuf = if given.is_absolute() {
        given.to_owned()
    } else {
        home.join(given.strip_prefix("~").unwrap_or(given))
    };
    let folder = crate::host::canonicalize(&asked).with_context(|| format!("open {}", asked.display()))?;
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    for entry in std::fs::read_dir(&folder).with_context(|| format!("list {}", folder.display()))?.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        // A link to a folder opens as one.
        let (is_folder, is_file) = match entry.file_type() {
            Ok(kind) if kind.is_symlink() => (entry.path().is_dir(), entry.path().is_file()),
            Ok(kind) => (kind.is_dir(), kind.is_file()),
            Err(_) => continue,
        };
        if is_folder {
            let repository = entry.path().join(".git").exists();
            folders.push(Folder { name, repository });
        } else if is_file && with_files {
            files.push(name);
        }
    }
    folders.sort_by_cached_key(|folder| (folder.name.to_lowercase(), folder.name.clone()));
    files.sort_by_cached_key(|name| (name.to_lowercase(), name.clone()));
    let truncated = folders.len() > LIMIT || files.len() > LIMIT;
    folders.truncate(LIMIT);
    files.truncate(LIMIT);
    let text = |path: &Path| path.to_str().map(str::to_owned);
    Ok(Folders {
        path: text(&folder).context("the folder's path must be UTF-8")?,
        parent: folder.parent().and_then(text),
        home: crate::host::canonicalize(&home).ok().as_deref().and_then(text),
        folders,
        files,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_folders_and_repositories_and_no_files() {
        let place = tempfile::tempdir().unwrap();
        for folder in ["beta/.git", "Alpha", ".hidden"] {
            std::fs::create_dir_all(place.path().join(folder)).unwrap();
        }
        std::fs::write(place.path().join("file.txt"), "").unwrap();
        let found = browse(place.path().to_str().unwrap(), false).unwrap();
        let names: Vec<_> = found.folders.iter().map(|folder| (folder.name.as_str(), folder.repository)).collect();
        assert_eq!(names, [(".hidden", false), ("Alpha", false), ("beta", true)]);
        assert!(!found.truncated && found.files.is_empty());
        assert_eq!(browse(place.path().to_str().unwrap(), true).unwrap().files, ["file.txt"]);
        let above = browse(found.parent.as_deref().unwrap(), false).unwrap();
        assert!(Path::new(&found.path).starts_with(&above.path));
        assert!(browse(place.path().join("file.txt").to_str().unwrap(), false).is_err());
        assert!(browse(place.path().join("nothing").to_str().unwrap(), false).is_err());
    }

    #[test]
    fn starts_from_home_without_a_path() {
        let home = browse("~", false).unwrap();
        assert_eq!(Some(&home.path), home.home.as_ref());
        assert_eq!(browse("", false).unwrap().path, home.path);
    }
}
