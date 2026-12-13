use anyhow::{Context, Result, ensure};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions, OpenOptionsExt},
};
use outpost_protocol::{Entry, EntryKind};
use rustix::fs::OFlags;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::{env, fs};

const FILE_LIMIT: usize = 1024 * 1024;
const ENTRY_LIMIT: usize = 4096;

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
