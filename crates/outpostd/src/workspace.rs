use anyhow::{Context, Result, ensure};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions, OpenOptionsExt},
};
use outpost_protocol::{Entry, EntryKind};
use rustix::fs::OFlags;
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::{env, fs};

const FILE_LIMIT: usize = 1024 * 1024;
const ENTRY_LIMIT: usize = 4096;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub struct Workspace {
    path: PathBuf,
    dir: Dir,
}

impl Workspace {
    pub fn open(path: &str) -> Result<Self> {
        let input = Path::new(path);
        let path = if input.is_absolute() {
            input.to_owned()
        } else {
            let home =
                env::var_os("HOME").context("HOME is required for a relative workspace path")?;
            PathBuf::from(home).join(input.strip_prefix("~").unwrap_or(input))
        };
        let path = fs::canonicalize(&path)
            .with_context(|| format!("open workspace {}", path.display()))?;
        let dir = Dir::open_ambient_dir(&path, ambient_authority())
            .with_context(|| format!("open workspace directory {}", path.display()))?;
        Ok(Self { path, dir })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn search_read(
        &self,
        path: &str,
        remaining: usize,
    ) -> Result<(Option<String>, usize, bool)> {
        let file = self.dir.open_with(
            file_path(path)?,
            OpenOptions::new()
                .read(true)
                .custom_flags((OFlags::NONBLOCK | OFlags::NOCTTY).bits() as i32),
        )?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "only regular files can be searched");
        if metadata.len() > FILE_LIMIT as u64 {
            return Ok((None, 0, true));
        }
        let limit = remaining.min(FILE_LIMIT);
        let mut bytes = Vec::new();
        file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        let count = bytes.len();
        if count > limit {
            return Ok((None, count, true));
        }
        if bytes.contains(&0) {
            return Ok((None, count, false));
        }
        Ok((String::from_utf8(bytes).ok(), count, false))
    }

    pub fn resolve_terminal_path(&self, cwd: &Path, path: &str) -> Result<String> {
        ensure!(!path.is_empty(), "terminal path cannot be empty");
        let path = Path::new(path);
        let candidate = if path.is_absolute() {
            path.to_owned()
        } else {
            cwd.join(path)
        };
        let resolved = fs::canonicalize(&candidate)
            .with_context(|| format!("resolve {}", candidate.display()))?;
        let relative = resolved
            .strip_prefix(&self.path)
            .context("terminal path is outside the workspace")?;
        ensure!(resolved.is_file(), "terminal path is not a regular file");
        Ok(relative
            .to_str()
            .context("terminal path must be UTF-8")?
            .to_owned())
    }

    pub fn buffer_path(&self, path: &str) -> Result<String> {
        let path = file_path(path)?;
        let name = path.file_name().context("buffer path must name a file")?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let parent = self
            .dir
            .canonicalize(parent)
            .context("resolve buffer parent directory")?;
        let path = parent.join(name);
        let path = match self.dir.canonicalize(&path) {
            Ok(existing) => existing,
            Err(error) if error.kind() == io::ErrorKind::NotFound => path,
            Err(error) => return Err(error).context("resolve buffer path"),
        };
        let path = path.strip_prefix(".").unwrap_or(&path);
        Ok(path
            .to_str()
            .context("buffer path must be UTF-8")?
            .to_owned())
    }

    pub fn buffer_read(&self, path: &str) -> Result<Option<String>> {
        match self.dir.metadata(path) {
            Ok(metadata) => {
                ensure!(metadata.is_file(), "only regular files can be edited");
                self.read(path).map(Some)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("read buffer {path}")),
        }
    }

    pub fn buffer_save(&self, path: &str, text: &str, create_only: bool) -> Result<()> {
        ensure!(text.len() <= FILE_LIMIT, "file is larger than 1 MiB");
        ensure!(!text.contains('\0'), "binary files cannot be saved");
        let target = file_path(path)?;
        let parent = target.parent().unwrap_or(Path::new(""));
        let mode = match self.dir.metadata(target) {
            Ok(metadata) => {
                ensure!(metadata.is_file(), "only regular files can be saved");
                Some(metadata.permissions())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error).context("inspect buffer before save"),
        };
        let temp = parent.join(format!(
            ".outpost-{}-{}.tmp",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = self
            .dir
            .open_with(&temp, OpenOptions::new().write(true).create_new(true))?;
        let result = (|| -> Result<()> {
            if let Some(permissions) = mode {
                file.set_permissions(permissions)?;
            }
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            if create_only {
                self.dir.hard_link(&temp, &self.dir, target)?;
                let _ = self.dir.remove_file(&temp);
            } else {
                self.dir.rename(&temp, &self.dir, target)?;
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = self.dir.remove_file(&temp);
        }
        result.with_context(|| format!("save buffer {path}"))
    }

    pub fn list(&self, path: &str) -> Result<Vec<Entry>> {
        let path = file_path(path)?;
        let mut entries = Vec::new();
        for (index, entry) in self
            .dir
            .read_dir(path)
            .with_context(|| format!("list {}", path.display()))?
            .enumerate()
        {
            ensure!(
                index < ENTRY_LIMIT,
                "directory exceeds {ENTRY_LIMIT} entries"
            );
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let kind = entry.file_type()?;
            let kind = if kind.is_dir() {
                EntryKind::Directory
            } else if kind.is_file() {
                EntryKind::File
            } else {
                EntryKind::Other
            };
            entries.push(Entry { name, kind });
        }
        entries.sort_unstable_by(|a, b| {
            (a.kind != EntryKind::Directory, &a.name)
                .cmp(&(b.kind != EntryKind::Directory, &b.name))
        });
        Ok(entries)
    }

    pub fn read(&self, path: &str) -> Result<String> {
        let path = file_path(path)?;
        let file = self
            .dir
            .open_with(
                path,
                OpenOptions::new()
                    .read(true)
                    .custom_flags((OFlags::NONBLOCK | OFlags::NOCTTY).bits() as i32),
            )
            .with_context(|| format!("open {}", path.display()))?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "only regular files can be read");
        ensure!(
            metadata.len() <= FILE_LIMIT as u64,
            "file is larger than 1 MiB"
        );
        let mut bytes = Vec::new();
        file.take(FILE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= FILE_LIMIT, "file is larger than 1 MiB");
        ensure!(!bytes.contains(&0), "binary files cannot be viewed");
        String::from_utf8(bytes).context("file is not UTF-8")
    }

    pub fn read_diff_bytes(&self, path: &str, limit: usize) -> Result<Option<(Vec<u8>, bool)>> {
        let path = file_path(path)?;
        ensure!(
            path != Path::new("."),
            "expected a workspace-relative file path"
        );
        let meta = match self.dir.symlink_metadata(path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).with_context(|| format!("inspect {}", path.display())),
        };
        if meta.is_dir() {
            return Ok(None);
        }
        if meta.file_type().is_symlink() {
            let target = self
                .dir
                .read_link_contents(path)
                .with_context(|| format!("read symlink {}", path.display()))?;
            let mut bytes = target.into_os_string().into_vec();
            let truncated = bytes.len() > limit;
            if truncated {
                bytes.truncate(limit);
            }
            return Ok(Some((bytes, truncated)));
        }
        ensure!(meta.is_file(), "only regular files can be diffed");
        let file = self
            .dir
            .open_with(
                path,
                OpenOptions::new()
                    .read(true)
                    .custom_flags((OFlags::NONBLOCK | OFlags::NOCTTY).bits() as i32),
            )
            .with_context(|| format!("open {}", path.display()))?;
        let mut bytes = Vec::new();
        file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        let truncated = bytes.len() > limit;
        if truncated {
            bytes.truncate(limit);
        }
        Ok(Some((bytes, truncated)))
    }

    pub fn remove_file(&self, path: &str) -> Result<()> {
        let path = file_path(path)?;
        ensure!(
            path != Path::new("."),
            "expected a workspace-relative file path"
        );
        self.dir
            .remove_file(path)
            .with_context(|| format!("remove {}", path.display()))
    }
}

fn file_path(path: &str) -> Result<&Path> {
    let path = Path::new(if path.is_empty() { "." } else { path });
    ensure!(
        path.components()
            .all(|part| matches!(part, Component::CurDir | Component::Normal(_))),
        "expected a workspace-relative path without parent components"
    );
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_only_save_preserves_a_concurrently_created_file() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        fs::write(dir.path().join("new.txt"), "other writer").unwrap();
        assert!(workspace.buffer_save("new.txt", "draft", true).is_err());
        assert_eq!(
            fs::read_to_string(dir.path().join("new.txt")).unwrap(),
            "other writer"
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
