use anyhow::{Context, Result, bail, ensure};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions, Permissions},
};
use ignore::gitignore::GitignoreBuilder;
use outpost_protocol::{
    ContentKind, Entry, EntryKind, FS_RANGE_LIMIT, FS_SNIFF_BYTES, FsKind, FsStat, sniff,
};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;
use std::fs;

const FILE_LIMIT: usize = 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageStamp {
    pub size: u64,
    pub mtime_secs: i64,
    pub mtime_nanos: u32,
}

const ENTRY_LIMIT: usize = 4096;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// The ignore rules that apply in `dir`, relative to `root`.
pub fn ignore_matcher(root: &Path, dir: &Path) -> Result<ignore::gitignore::Gitignore> {
    let mut builder = GitignoreBuilder::new(root);
    let exclude = root.join(".git/info/exclude");
    if exclude.is_file() {
        let _ = builder.add(exclude);
    }
    let root_ignore = root.join(".gitignore");
    if root_ignore.is_file() {
        let _ = builder.add(root_ignore);
    }
    if dir != Path::new(".") && !dir.as_os_str().is_empty() {
        let mut cursor = PathBuf::new();
        for component in dir.components() {
            if !matches!(component, Component::Normal(_)) {
                continue;
            }
            cursor.push(component);
            let file = root.join(&cursor).join(".gitignore");
            if file.is_file() {
                let _ = builder.add(file);
            }
        }
    }
    builder.build().context("read gitignore rules")
}

pub struct Workspace {
    path: PathBuf,
    dir: Dir,
    /// Files outside the folder may be named too, by their full path.
    outside: bool,
}

impl Workspace {
    pub fn open(path: &str) -> Result<Self> {
        let input = Path::new(path);
        let path = if input.is_absolute() {
            input.to_owned()
        } else {
            let home =
                crate::host::home().context("HOME is required for a relative workspace path")?;
            home.join(input.strip_prefix("~").unwrap_or(input))
        };
        let path = crate::host::canonicalize(&path)
            .with_context(|| format!("open workspace {}", path.display()))?;
        let dir = Dir::open_ambient_dir(&path, ambient_authority())
            .with_context(|| format!("open workspace directory {}", path.display()))?;
        Ok(Self { path, dir, outside: false })
    }

    /// Lets the requests that come through this hold of the workspace name any
    /// file of the computer by its full path, to read and edit it. That is for
    /// the window of a person: agents, packages and edits of many files at once
    /// stay in the folder. Returns what held before.
    pub fn allow_outside(&mut self, allow: bool) -> bool {
        std::mem::replace(&mut self.outside, allow)
    }

    /// For a full path: the folder it is in, held like a workspace, and its name there.
    fn elsewhere(&self, path: &str) -> Result<Option<(Self, String)>> {
        let full = Path::new(path);
        if !self.outside || !full.is_absolute() {
            return Ok(None);
        }
        let name = full.file_name().and_then(|name| name.to_str()).context("the path must name a file")?;
        let parent = full.parent().context("the path must name a file")?;
        let parent = Self::open(parent.to_str().context("the path must be UTF-8")?)?;
        Ok(Some((parent, name.to_owned())))
    }

    /// A file by what the workspace calls it: relative to its folder, and by
    /// the full path outside of it. `full` has its links followed.
    fn name_of(&self, full: &Path) -> Result<String> {
        match full.strip_prefix(&self.path) {
            Ok(relative) => crate::host::text(relative),
            Err(_) if self.outside => crate::host::text(full),
            Err(_) => bail!("{} is outside the workspace", full.display()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Reads a file to search it: its text, its size, and whether it was left
    /// out for being larger than `limit`. A binary file has no text.
    pub fn search_read(&self, path: &str, limit: usize) -> Result<(Option<String>, usize, bool)> {
        let file = self.dir.open_with(
            file_path(path)?,
            &crate::host::reading(),
        )?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "only regular files can be searched");
        if metadata.len() > limit as u64 {
            return Ok((None, 0, true));
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize + 1);
        file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        let count = bytes.len();
        if count > limit {
            return Ok((None, count, true));
        }
        if memchr::memchr(0, &bytes).is_some() {
            return Ok((None, count, false));
        }
        Ok((String::from_utf8(bytes).ok(), count, false))
    }

    /// A file or folder with its links followed, if this hold may read it.
    pub fn real_path(&self, path: &str) -> Result<PathBuf> {
        let full = crate::host::canonicalize(self.path.join(path)).with_context(|| format!("no file {path}"))?;
        self.name_of(&full)?;
        Ok(full)
    }

    pub fn resolve_terminal_path(&self, cwd: &Path, path: &str) -> Result<String> {
        ensure!(!path.is_empty(), "terminal path cannot be empty");
        let path = Path::new(path);
        let candidate = if path.is_absolute() {
            path.to_owned()
        } else {
            cwd.join(path)
        };
        let resolved = crate::host::canonicalize(&candidate)
            .with_context(|| format!("resolve {}", candidate.display()))?;
        let name = self.name_of(&resolved)?;
        ensure!(resolved.is_file(), "terminal path is not a regular file");
        Ok(name)
    }

    pub fn buffer_path(&self, path: &str) -> Result<String> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            let full = folder.path.join(name);
            let full = match crate::host::canonicalize(&full) {
                Ok(existing) => existing,
                Err(error) if error.kind() == io::ErrorKind::NotFound => full,
                Err(error) => return Err(error).context("resolve buffer path"),
            };
            if let Ok(metadata) = fs::metadata(&full) {
                ensure!(metadata.is_file(), "only regular files can be edited");
            }
            return self.name_of(&full);
        }
        // A link in the workspace may lead out of it.
        if self.outside
            && let Ok(full) = self.real_path(file_path(path)?.to_str().context("the path must be UTF-8")?)
            && !full.starts_with(&self.path)
        {
            return self.buffer_path(&crate::host::text(&full)?);
        }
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
        // Except on Linux, resolving a path opens it, and opening a named pipe
        // waits for a writer.
        if let Ok(metadata) = self.dir.metadata(&path) {
            ensure!(
                metadata.is_file() || metadata.is_dir(),
                "only regular files can be edited"
            );
        }
        let path = match self.dir.canonicalize(&path) {
            Ok(existing) => existing,
            Err(error) if error.kind() == io::ErrorKind::NotFound => path,
            Err(error) => return Err(error).context("resolve buffer path"),
        };
        let path = path.strip_prefix(".").unwrap_or(&path);
        crate::host::text(path)
    }

    pub fn buffer_read(&self, path: &str) -> Result<Option<crate::textfile::DiskText>> {
        self.buffer_read_encoding(path, None)
    }

    pub fn buffer_read_encoding(
        &self,
        path: &str,
        encoding: Option<&str>,
    ) -> Result<Option<crate::textfile::DiskText>> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.buffer_read_encoding(&name, encoding);
        }
        match self.dir.metadata(path) {
            Ok(metadata) => {
                ensure!(metadata.is_file(), "only regular files can be edited");
                let read_only = crate::host::is_read_only(&metadata.permissions());
                let bytes = self.read_bytes(path)?;
                let mut decoded = crate::textfile::decode_bytes(&bytes, encoding)?;
                decoded.read_only = read_only;
                Ok(Some(decoded))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error).with_context(|| format!("read buffer {path}")),
        }
    }

    fn read_bytes(&self, path: &str) -> Result<Vec<u8>> {
        let path = file_path(path)?;
        let file = self
            .dir
            .open_with(
                path,
                &crate::host::reading(),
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
        Ok(bytes)
    }

    /// Opens a regular file of any size to read by range: the handle, its size and
    /// modification time, and whether it is read-only.
    pub fn open_large(&self, path: &str) -> Result<(std::fs::File, PageStamp, bool)> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.open_large(&name);
        }
        let file = self
            .dir
            .open_with(
                file_path(path)?,
                &crate::host::reading(),
            )
            .with_context(|| format!("open {path}"))?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "only regular files can be read");
        let read_only = crate::host::is_read_only(&metadata.permissions());
        let (mtime_secs, mtime_nanos) = mtime_parts(metadata.modified())?;
        let stamp = PageStamp {
            size: metadata.len(),
            mtime_secs,
            mtime_nanos,
        };
        Ok((file.into_std(), stamp, read_only))
    }

    /// The size and modification time of a regular file of any size.
    pub fn large_stamp(&self, path: &str) -> Result<PageStamp> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.large_stamp(&name);
        }
        let metadata = self
            .dir
            .symlink_metadata(file_path(path)?)
            .with_context(|| format!("inspect {path}"))?;
        ensure!(
            !metadata.file_type().is_symlink() && metadata.is_file(),
            "only regular files can be saved"
        );
        let (mtime_secs, mtime_nanos) = mtime_parts(metadata.modified())?;
        Ok(PageStamp {
            size: metadata.len(),
            mtime_secs,
            mtime_nanos,
        })
    }

    /// Replaces a regular file with what `write` puts in a temporary file beside it,
    /// keeping its permissions.
    pub fn rewrite_file(
        &self,
        path: &str,
        write: impl FnOnce(&mut std::fs::File) -> Result<()>,
    ) -> Result<()> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.rewrite_file(&name, write);
        }
        let rel = file_path(path)?;
        let metadata = self
            .dir
            .symlink_metadata(rel)
            .with_context(|| format!("inspect {path}"))?;
        ensure!(
            !metadata.file_type().is_symlink() && metadata.is_file(),
            "only regular files can be saved"
        );
        ensure!(
            !crate::host::is_read_only(&metadata.permissions()),
            "file is read-only"
        );
        let parent = rel.parent().unwrap_or(Path::new(""));
        let temp = parent.join(format!(
            ".outpost-{}-{}.tmp",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let file = self
            .dir
            .open_with(&temp, OpenOptions::new().write(true).create_new(true))?;
        let result = (|| -> Result<()> {
            file.set_permissions(metadata.permissions())?;
            let mut file = file.into_std();
            write(&mut file)?;
            file.sync_all()?;
            self.dir.rename(&temp, &self.dir, rel)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = self.dir.remove_file(&temp);
        }
        result.with_context(|| format!("save {path}"))
    }

    /// Writes `bytes` to a workspace-relative regular file atomically, preserving or applying `permissions`.
    pub fn write_file_bytes(
        &self,
        path: &str,
        bytes: &[u8],
        create_only: bool,
        permissions: Option<Permissions>,
    ) -> Result<()> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.write_file_bytes(&name, bytes, create_only, permissions);
        }
        ensure!(bytes.len() <= FILE_LIMIT, "file is larger than 1 MiB");
        self.write_atomic(file_path(path)?, bytes, create_only, permissions)
            .with_context(|| format!("write file {path}"))
    }

    fn write_atomic(
        &self,
        target: &Path,
        bytes: &[u8],
        create_only: bool,
        explicit_permissions: Option<Permissions>,
    ) -> Result<()> {
        let parent = target.parent().unwrap_or(Path::new(""));
        let mode = match self.dir.symlink_metadata(target) {
            Ok(metadata) => {
                ensure!(
                    !metadata.file_type().is_symlink() && metadata.is_file(),
                    "only regular files can be saved"
                );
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
            if let Some(permissions) = explicit_permissions.or(mode) {
                file.set_permissions(permissions)?;
            }
            file.write_all(bytes)?;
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
        result
    }

    pub fn list(&self, path: &str) -> Result<Vec<Entry>> {
        let path = file_path(path)?;
        let matcher = ignore_matcher(&self.path, path)?;
        let exclude = crate::exclude::Exclude::of(&self.path);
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
            let child = if path == Path::new(".") {
                PathBuf::from(&name)
            } else {
                path.join(&name)
            };
            let excluded = exclude.as_ref().zip(crate::host::text(&child).ok());
            if excluded.is_some_and(|(exclude, child)| exclude.leaves_out(&child)) {
                continue;
            }
            let ignored = matcher
                .matched_path_or_any_parents(&child, kind == EntryKind::Directory)
                .is_ignore();
            entries.push(Entry {
                name,
                kind,
                ignored,
            });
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
                &crate::host::reading(),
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

    /// Stats `path` and sniffs its first bytes. Follows a symlink that stays in
    /// the workspace, and reports one whose target is missing or outside it
    /// as a broken link instead of failing.
    pub fn stat(&self, path: &str) -> Result<FsStat> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return Ok(FsStat { path: path.to_owned(), ..folder.stat(&name)? });
        }
        let rel = file_path(path)?;
        let link = self
            .dir
            .symlink_metadata(rel)
            .with_context(|| format!("stat {}", rel.display()))?;
        let symlink_target = if link.file_type().is_symlink() {
            self.dir
                .read_link_contents(rel)
                .ok()
                .map(|target| target.to_string_lossy().into_owned())
        } else {
            None
        };
        let metadata = match self.dir.metadata(rel) {
            Ok(metadata) => metadata,
            Err(_) if symlink_target.is_some() => {
                if self.outside
                    && let Ok(full) = self.real_path(path)
                    && let Some((folder, name)) = self.elsewhere(&crate::host::text(&full)?)?
                {
                    return Ok(FsStat { path: path.to_owned(), symlink_target, ..folder.stat(&name)? });
                }
                return Ok(FsStat {
                    path: path.to_owned(),
                    kind: FsKind::BrokenLink,
                    size: 0,
                    modified_ms: None,
                    symlink_target,
                    content: ContentKind::Empty,
                    mime: None,
                    encoding: None,
                    escapes: false,
                });
            }
            Err(error) => return Err(error).with_context(|| format!("stat {}", rel.display())),
        };
        let modified_ms = metadata
            .modified()
            .ok()
            .map(|time| time.into_std())
            .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_millis() as u64);
        let kind = if metadata.is_dir() {
            FsKind::Directory
        } else if metadata.is_file() {
            FsKind::File
        } else {
            FsKind::Other
        };
        let (content, mime, encoding, escapes) = if kind == FsKind::File {
            let head = self.read_range(path, 0, FS_SNIFF_BYTES as u64)?.0;
            let (content, mime, encoding) = sniff(&head);
            let escapes = content == ContentKind::Text && head.contains(&0x1b);
            (content, mime, encoding, escapes)
        } else {
            (ContentKind::Empty, None, None, false)
        };
        Ok(FsStat {
            path: path.to_owned(),
            kind,
            size: metadata.len(),
            modified_ms,
            symlink_target,
            content,
            mime: mime.map(str::to_owned),
            encoding: encoding.map(str::to_owned),
            escapes,
        })
    }

    /// Reads at most `len` bytes (and at most `FS_RANGE_LIMIT`) of a regular
    /// file from `offset`; returns them, the file's size, and whether the read
    /// reached its end.
    pub fn read_range(&self, path: &str, offset: u64, len: u64) -> Result<(Vec<u8>, u64, bool)> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.read_range(&name, offset, len);
        }
        use std::io::{Seek, SeekFrom};
        let rel = file_path(path)?;
        ensure!(
            rel != Path::new("."),
            "expected a workspace-relative file path"
        );
        let mut file = self
            .dir
            .open_with(
                rel,
                &crate::host::reading(),
            )
            .with_context(|| format!("open {}", rel.display()))?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "only regular files can be read");
        let size = metadata.len();
        let len = len.min(FS_RANGE_LIMIT);
        if offset >= size || len == 0 {
            return Ok((Vec::new(), size, offset >= size));
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::with_capacity(len.min(size - offset) as usize);
        file.take(len).read_to_end(&mut bytes)?;
        let eof = offset + bytes.len() as u64 >= size;
        Ok((bytes, size, eof))
    }

    /// Opens a regular workspace file for reading, as a plain `File` for a
    /// reader that needs one (an archive).
    pub fn open_regular(&self, path: &str) -> Result<std::fs::File> {
        if let Some((folder, name)) = self.elsewhere(path)? {
            return folder.open_regular(&name);
        }
        let rel = file_path(path)?;
        ensure!(
            rel != Path::new("."),
            "expected a workspace-relative file path"
        );
        let file = self
            .dir
            .open_with(
                rel,
                &crate::host::reading(),
            )
            .with_context(|| format!("open {}", rel.display()))?;
        ensure!(file.metadata()?.is_file(), "only regular files can be read");
        Ok(file.into_std())
    }

    /// Writes `data` (at most `FS_RANGE_LIMIT`) into a regular file at
    /// `offset`. With `create`, makes the file and the folders above it and
    /// fails when the path exists; without, the file must exist.
    pub fn write_range(&self, path: &str, offset: u64, data: &[u8], create: bool) -> Result<()> {
        use std::io::{Seek, SeekFrom, Write};
        ensure!(
            data.len() as u64 <= FS_RANGE_LIMIT,
            "write at most {FS_RANGE_LIMIT} bytes at a time"
        );
        let rel = self.relative_entry(path)?;
        if create {
            ensure!(offset == 0, "a new file starts at offset 0");
            self.ensure_parent_dirs(&rel)?;
        }
        let (parent, name) = self.entry_parent(&rel)?;
        let mut options = crate::host::changing();
        if create {
            options.create_new(true);
        }
        let mut file = parent
            .open_with(&name, &options)
            .with_context(|| format!("open {rel} for writing"))?;
        ensure!(
            file.metadata()?.is_file(),
            "only regular files can be written"
        );
        file.seek(SeekFrom::Start(offset))?;
        file.write_all(data)
            .with_context(|| format!("write {rel}"))?;
        Ok(())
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
            let mut bytes = target.into_os_string().into_encoded_bytes();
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
                &crate::host::reading(),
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

    pub fn workspace_config_path(&self) -> String {
        crate::host::lossy(&self.path.join(".outpost/settings.json"))
    }

    pub fn read_workspace_config(&self) -> Result<String> {
        let dir = match self.dir.symlink_metadata(".outpost") {
            Ok(meta) => {
                ensure!(
                    !meta.file_type().is_symlink() && meta.is_dir(),
                    ".outpost must be a directory"
                );
                self.dir
                    .open_dir(".outpost")
                    .context("open .outpost directory")?
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok("{}".to_owned());
            }
            Err(error) => return Err(error).context("inspect .outpost directory"),
        };
        let meta = match dir.symlink_metadata("settings.json") {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok("{}".to_owned());
            }
            Err(error) => return Err(error).context("inspect .outpost/settings.json"),
        };
        ensure!(
            !meta.file_type().is_symlink() && meta.is_file(),
            ".outpost/settings.json must be a regular file"
        );
        ensure!(
            meta.len() <= FILE_LIMIT as u64,
            ".outpost/settings.json exceeds 1 MiB"
        );
        let file = dir
            .open_with(
                "settings.json",
                &crate::host::reading(),
            )
            .context("open .outpost/settings.json")?;
        let mut bytes = Vec::new();
        file.take(FILE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() <= FILE_LIMIT,
            ".outpost/settings.json exceeds 1 MiB"
        );
        let text = String::from_utf8(bytes).context(".outpost/settings.json is not UTF-8")?;
        validate_workspace_config(&text)?;
        Ok(text)
    }

    pub fn write_workspace_config(&self, json: &str) -> Result<String> {
        validate_workspace_config(json)?;
        let dir = match self.dir.symlink_metadata(".outpost") {
            Ok(meta) => {
                ensure!(
                    !meta.file_type().is_symlink() && meta.is_dir(),
                    ".outpost must be a directory"
                );
                self.dir
                    .open_dir(".outpost")
                    .context("open .outpost directory")?
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                self.dir
                    .create_dir(".outpost")
                    .context("create .outpost directory")?;
                self.dir
                    .open_dir(".outpost")
                    .context("open .outpost directory")?
            }
            Err(error) => return Err(error).context("inspect .outpost directory"),
        };
        match dir.symlink_metadata("settings.json") {
            Ok(meta) => ensure!(
                !meta.file_type().is_symlink() && meta.is_file(),
                ".outpost/settings.json must be a regular file"
            ),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).context("inspect .outpost/settings.json"),
        }
        let temp = format!(
            ".settings-{}-{}.tmp",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        );
        let mut file = dir
            .open_with(&temp, OpenOptions::new().write(true).create_new(true))
            .context("create temporary workspace settings")?;
        let result = (|| -> Result<()> {
            file.write_all(json.as_bytes())?;
            file.sync_all()?;
            dir.rename(&temp, &dir, "settings.json")?;
            Ok(())
        })();
        if result.is_err() {
            let _ = dir.remove_file(&temp);
        }
        result.context("save .outpost/settings.json")?;
        Ok(json.to_owned())
    }

    /// Workspace-relative path with `.` removed and no `..` components.
    pub fn relative_entry(&self, input: &str) -> Result<String> {
        let path = file_path(input)?;
        let mut parts = Vec::new();
        for component in path.components() {
            if let Component::Normal(part) = component {
                parts.push(
                    part.to_str()
                        .context("workspace entry must be UTF-8")?
                        .to_owned(),
                );
            }
        }
        ensure!(!parts.is_empty(), "path must name a workspace entry");
        Ok(parts.join("/"))
    }

    fn entry_parent(&self, input: &str) -> Result<(Dir, std::ffi::OsString)> {
        let path = file_path(input)?;
        let name = path
            .file_name()
            .context("path must name a workspace entry")?;
        let parent = path.parent().unwrap_or(Path::new(""));
        let dir = self.dir.open_dir(if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        })?;
        Ok((dir, name.to_owned()))
    }

    pub fn delete_entry(&self, path: &str) -> Result<()> {
        let path = self.relative_entry(path)?;
        let (parent, name) = self.entry_parent(&path)?;
        let metadata = parent.symlink_metadata(&name)?;
        if metadata.is_dir() {
            parent
                .remove_dir_all(&name)
                .with_context(|| format!("delete {path}"))?;
        } else {
            parent
                .remove_file(&name)
                .with_context(|| format!("delete {path}"))?;
        }
        Ok(())
    }

    /// Creates an empty file or folder at `path`, and any missing folders above it.
    /// Fails when `path` already exists.
    pub fn create_entry(&self, path: &str, directory: bool) -> Result<()> {
        let path = self.relative_entry(path)?;
        self.ensure_parent_dirs(&path)?;
        let (parent, name) = self.entry_parent(&path)?;
        if directory {
            parent
                .create_dir(&name)
                .with_context(|| format!("create folder {path}"))?;
        } else {
            parent
                .open_with(&name, OpenOptions::new().write(true).create_new(true))
                .with_context(|| format!("create file {path}"))?;
        }
        Ok(())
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

    /// Resolves an existing or future path inside the workspace, rejecting symlinks and escapes.
    pub fn resolve_edit_path(&self, candidate: &Path) -> Result<String> {
        ensure!(
            candidate.is_absolute(),
            "workspace edit path must be absolute"
        );
        let mut prefix = PathBuf::new();
        for component in candidate.components() {
            prefix.push(component);
            if matches!(component, Component::Normal(_)) {
                match fs::symlink_metadata(&prefix) {
                    Ok(meta) => ensure!(
                        !meta.file_type().is_symlink(),
                        "workspace edit path cannot traverse symlinks"
                    ),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => break,
                    Err(error) => return Err(error).context("inspect workspace edit path"),
                }
            }
        }
        let mut suffix: Vec<String> = Vec::new();
        let mut cursor = candidate;
        loop {
            match crate::host::canonicalize(cursor) {
                Ok(existing) => {
                    let base = existing
                        .strip_prefix(&self.path)
                        .context("workspace edit path is outside the workspace")?;
                    let mut parts: Vec<String> = base
                        .components()
                        .filter_map(|c| match c {
                            Component::Normal(part) => part.to_str().map(str::to_owned),
                            _ => None,
                        })
                        .collect();
                    suffix.reverse();
                    parts.extend(suffix);
                    ensure!(!parts.is_empty(), "workspace edit path must name an entry");
                    return Ok(parts.join("/"));
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let name = cursor
                        .file_name()
                        .and_then(|part| part.to_str())
                        .context("invalid workspace edit file name")?;
                    ensure!(
                        name != "." && name != "..",
                        "invalid workspace edit path component"
                    );
                    suffix.push(name.to_owned());
                    cursor = cursor
                        .parent()
                        .context("workspace edit path is outside the workspace")?;
                }
                Err(error) => return Err(error).context("resolve workspace edit path"),
            }
        }
    }

    /// Inspects a workspace entry without following symlinks and reads regular files up to 1 MiB.
    pub fn read_entry_snapshot(&self, path: &str) -> Result<WorkspaceEntrySnapshot> {
        let rel = file_path(path)?;
        let meta = match self.dir.symlink_metadata(rel) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(WorkspaceEntrySnapshot::Absent);
            }
            Err(error) => return Err(error).with_context(|| format!("inspect {path}")),
        };
        ensure!(
            !meta.file_type().is_symlink(),
            "workspace edit cannot modify symlink {path}"
        );
        if meta.is_dir() {
            return Ok(WorkspaceEntrySnapshot::Directory);
        }
        ensure!(
            meta.is_file(),
            "workspace edit only supports regular files and directories"
        );
        ensure!(meta.len() <= FILE_LIMIT as u64, "file is larger than 1 MiB");
        let file = self
            .dir
            .open_with(
                rel,
                &crate::host::reading(),
            )
            .with_context(|| format!("open {path}"))?;
        let mut bytes = Vec::new();
        file.take(FILE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= FILE_LIMIT, "file is larger than 1 MiB");
        ensure!(!bytes.contains(&0), "binary files cannot be edited");
        let text = String::from_utf8(bytes.clone()).context("file is not UTF-8")?;
        Ok(WorkspaceEntrySnapshot::File {
            bytes,
            text,
            permissions: meta.permissions(),
        })
    }

    /// Ensures parent directories for `path` exist and returns those newly created for rollback.
    pub fn ensure_parent_dirs(&self, path: &str) -> Result<Vec<String>> {
        let rel = file_path(path)?;
        let Some(parent) = rel.parent().filter(|p| !p.as_os_str().is_empty()) else {
            return Ok(Vec::new());
        };
        let mut current = PathBuf::new();
        let mut created = Vec::new();
        for part in parent.components() {
            let Component::Normal(name) = part else {
                continue;
            };
            current.push(name);
            match self.dir.symlink_metadata(&current) {
                Ok(meta) => {
                    ensure!(
                        !meta.file_type().is_symlink() && meta.is_dir(),
                        "parent {} must be a directory",
                        current.display()
                    );
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    self.dir
                        .create_dir(&current)
                        .with_context(|| format!("create directory {}", current.display()))?;
                    created.push(crate::host::lossy(&current));
                }
                Err(error) => return Err(error).context("inspect parent directory"),
            }
        }
        Ok(created)
    }

    /// Creates an empty directory at `path` (recreating during rollback).
    pub fn create_dir_exact(&self, path: &str, permissions: Option<Permissions>) -> Result<()> {
        let rel = file_path(path)?;
        self.dir
            .create_dir(rel)
            .with_context(|| format!("create directory {path}"))?;
        if let Some(perms) = permissions {
            self.dir.set_permissions(rel, perms)?;
        }
        Ok(())
    }

    /// Sets permissions on an existing workspace-relative directory or file.
    pub fn set_entry_permissions(&self, path: &str, permissions: Permissions) -> Result<()> {
        self.dir
            .set_permissions(file_path(path)?, permissions)
            .with_context(|| format!("set permissions on {path}"))
    }

    /// Removes `path` directory if empty during rollback.
    pub fn remove_dir_if_empty(&self, path: &str) {
        if let Ok(rel) = file_path(path) {
            let _ = self.dir.remove_dir(rel);
        }
    }

    /// Lists files and subdirectories under `path` recursively (without following symlinks) for rollback backup.
    pub fn backup_dir_tree(&self, path: &str, max_total_bytes: usize) -> Result<DirTreeBackup> {
        let root_meta = self.dir.symlink_metadata(file_path(path)?)?;
        ensure!(
            !root_meta.file_type().is_symlink() && root_meta.is_dir(),
            "{path} is not a directory"
        );
        let mut backup = DirTreeBackup {
            root_path: path.to_owned(),
            root_permissions: root_meta.permissions(),
            dirs: Vec::new(),
            files: Vec::new(),
        };
        let mut total_bytes = 0usize;
        let mut stack = vec![path.to_owned()];
        while let Some(dir_rel) = stack.pop() {
            let dir_handle = self
                .dir
                .open_dir(file_path(&dir_rel)?)
                .with_context(|| format!("open {dir_rel}"))?;
            for (idx, entry) in dir_handle.entries()?.enumerate() {
                ensure!(idx < ENTRY_LIMIT, "directory {dir_rel} exceeds entry limit");
                let entry = entry?;
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("non-UTF-8 entry under {dir_rel}"))?;
                let child_rel = format!("{dir_rel}/{name}");
                let meta = entry.metadata()?;
                ensure!(
                    !meta.file_type().is_symlink(),
                    "cannot backup symlink {child_rel}"
                );
                if meta.is_dir() {
                    backup.dirs.push((child_rel.clone(), meta.permissions()));
                    stack.push(child_rel);
                } else if meta.is_file() {
                    ensure!(
                        meta.len() <= FILE_LIMIT as u64,
                        "file {child_rel} exceeds size limit"
                    );
                    let file = entry.open()?;
                    let mut bytes = Vec::new();
                    file.take(FILE_LIMIT as u64 + 1).read_to_end(&mut bytes)?;
                    total_bytes = total_bytes
                        .checked_add(bytes.len())
                        .context("directory backup exceeds size limit")?;
                    ensure!(
                        total_bytes <= max_total_bytes,
                        "directory tree exceeds rollback limit"
                    );
                    backup.files.push((child_rel, bytes, meta.permissions()));
                } else {
                    anyhow::bail!("unsupported entry type at {child_rel}");
                }
            }
        }
        backup.dirs.sort_by_key(|(dir, _)| dir.matches('/').count());
        Ok(backup)
    }

    /// Renames `from` to `to`, optionally replacing an existing target file.
    pub fn rename_entry_overwrite(&self, from: &str, to: &str, overwrite: bool) -> Result<bool> {
        let from = self.relative_entry(from)?;
        let to = self.relative_entry(to)?;
        if from == to {
            return Ok(false);
        }
        ensure!(
            !to.starts_with(&format!("{from}/")),
            "cannot move an entry into itself"
        );
        let (source, source_name) = self.entry_parent(&from)?;
        let (target, target_name) = self.entry_parent(&to)?;
        crate::host::move_entry((&source, &source_name), (&target, &target_name), overwrite)
            .context("rename workspace entry")?;
        Ok(true)
    }
}

pub enum WorkspaceEntrySnapshot {
    Absent,
    Directory,
    File {
        bytes: Vec<u8>,
        text: String,
        permissions: Permissions,
    },
}

pub struct DirTreeBackup {
    pub root_path: String,
    pub root_permissions: Permissions,
    pub dirs: Vec<(String, Permissions)>,
    pub files: Vec<(String, Vec<u8>, Permissions)>,
}

fn mtime_parts(modified: io::Result<cap_std::time::SystemTime>) -> Result<(i64, u32)> {
    let modified = modified.context("read file mtime")?.into_std();
    match modified.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(duration) => Ok((
            i64::try_from(duration.as_secs()).context("file mtime is out of range")?,
            duration.subsec_nanos(),
        )),
        Err(error) => {
            let duration = error.duration();
            let secs = i64::try_from(duration.as_secs()).context("file mtime is out of range")?;
            Ok((-secs, duration.subsec_nanos()))
        }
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

fn validate_workspace_config(json: &str) -> Result<()> {
    ensure!(json.len() <= FILE_LIMIT, "workspace settings exceed 1 MiB");
    ensure!(
        !json.contains('\0'),
        "workspace settings must not contain NUL bytes"
    );
    let value: serde_json::Value =
        serde_json::from_str(json).context("invalid workspace settings JSON")?;
    let obj = value
        .as_object()
        .context("workspace settings must be a JSON object")?;
    // A project may pick among the servers outpost knows, which the person
    // allows first (see lsp/select.rs), but never say what to run.
    let picks_only = obj.get("lsp").is_none_or(|lsp| {
        lsp.as_object()
            .is_some_and(|lsp| lsp.keys().all(|key| key == "select"))
    });
    ensure!(
        picks_only,
        "language servers cannot be configured in workspace settings, only picked with lsp.select; use daemon settings"
    );
    ensure!(
        !obj.contains_key("agents"),
        "agents cannot be configured in workspace settings; use daemon settings"
    );
    if let Some(terminal) = obj.get("terminal") {
        let terminal = terminal
            .as_object()
            .context("terminal settings must be a JSON object")?;
        ensure!(
            !terminal.contains_key("shell") && !terminal.contains_key("args"),
            "terminal shell and args cannot be configured in workspace settings; use daemon settings"
        );
        if let Some(size) = terminal.get("fontSize")
            && !size.is_null()
        {
            let size = size
                .as_f64()
                .context("terminal fontSize must be a number")?;
            ensure!(
                size.is_finite() && (8.0..=72.0).contains(&size),
                "terminal fontSize must be between 8 and 72"
            );
        }
    }
    if let Some(editor) = obj.get("editor") {
        let editor = editor
            .as_object()
            .context("editor settings must be a JSON object")?;
        if let Some(size) = editor.get("fontSize")
            && !size.is_null()
        {
            let size = size.as_f64().context("editor fontSize must be a number")?;
            ensure!(
                size.is_finite() && (8.0..=72.0).contains(&size),
                "editor fontSize must be between 8 and 72"
            );
        }
        if let Some(wrap) = editor.get("wordWrap")
            && !wrap.is_null()
        {
            ensure!(wrap.is_boolean(), "editor wordWrap must be a boolean");
        }
        if let Some(format) = editor.get("formatOnSave")
            && !format.is_null()
        {
            ensure!(format.is_boolean(), "editor formatOnSave must be a boolean");
        }
        for key in [
            "autoSave",
            "trimTrailingWhitespace",
            "insertFinalNewline",
            "showWhitespaces",
            "indentGuides",
        ] {
            if let Some(value) = editor.get(key)
                && !value.is_null()
            {
                ensure!(value.is_boolean(), "editor {key} must be a boolean");
            }
        }
        if let Some(rulers) = editor.get("rulers")
            && !rulers.is_null()
        {
            let rulers = rulers
                .as_array()
                .context("editor rulers must be an array")?;
            ensure!(
                rulers.len() <= 16,
                "editor rulers may contain at most 16 columns"
            );
            for ruler in rulers {
                let ruler = ruler
                    .as_u64()
                    .context("editor rulers must be column numbers")?;
                ensure!(
                    (1..=1000).contains(&ruler),
                    "editor rulers must be between 1 and 1000"
                );
            }
        }
    }
    crate::exclude::validate(&value)?;
    if let Some(explorer) = obj.get("explorer") {
        let explorer = explorer
            .as_object()
            .context("explorer settings must be a JSON object")?;
        if let Some(patterns) = explorer.get("hiddenPatterns")
            && !patterns.is_null()
        {
            let patterns = patterns
                .as_array()
                .context("explorer hiddenPatterns must be an array")?;
            ensure!(
                patterns.len() <= 256,
                "explorer hiddenPatterns may contain at most 256 patterns"
            );
            for pattern in patterns {
                let pattern = pattern
                    .as_str()
                    .context("explorer hiddenPatterns entries must be strings")?;
                ensure!(
                    !pattern.contains('\0'),
                    "explorer hiddenPatterns entries must not contain NUL"
                );
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn edge_case_fixtures_are_sniffed_as_documented() {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/fixtures/edge-cases");
        let dir = tempfile::tempdir().unwrap();
        for entry in fs::read_dir(&fixtures).unwrap() {
            let entry = entry.unwrap();
            fs::copy(entry.path(), dir.path().join(entry.file_name())).unwrap();
        }
        std::os::unix::fs::symlink("missing.txt", dir.path().join("dangling")).unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let stat = |name: &str| workspace.stat(name).unwrap();
        let summary = |name: &str| {
            let stat = stat(name);
            (
                stat.content,
                stat.mime.clone(),
                stat.encoding.clone(),
                stat.escapes,
            )
        };
        assert_eq!(summary("photo.txt").0, ContentKind::Image);
        assert_eq!(summary("photo.txt").1.as_deref(), Some("image/png"));
        assert_eq!(summary("truncated.png").0, ContentKind::Image);
        let colors = summary("colors.log");
        assert_eq!(colors.0, ContentKind::Text);
        assert!(colors.3, "colors.log holds escape codes");
        assert_eq!(summary("nul-in-text.txt").0, ContentKind::Binary);
        // Not UTF-8 and no BOM: outpost does not guess a legacy encoding.
        assert_eq!(summary("latin1.txt").0, ContentKind::Binary);
        for name in ["crlf.txt", "bom.txt"] {
            let (content, _, _, escapes) = summary(name);
            assert_eq!(content, ContentKind::Text, "{name}");
            assert!(!escapes, "{name}");
        }
        assert_eq!(summary("empty.txt").0, ContentKind::Empty);
        assert_eq!(summary("sample.zip").0, ContentKind::Archive);
        let (members, _) = crate::archive::list(
            workspace.open_regular("sample.zip").unwrap(),
            crate::archive::Format::Zip,
        )
        .unwrap();
        assert!(members.iter().any(|entry| entry.path == "escape.txt"));
        assert!(members.iter().all(|entry| !entry.path.contains("..")));
        let dangling = stat("dangling");
        assert_eq!(dangling.kind, FsKind::BrokenLink);
        assert_eq!(dangling.symlink_target.as_deref(), Some("missing.txt"));
    }

    #[cfg(unix)]
    #[test]
    fn stat_sniffs_content_over_the_file_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("notes.txt"), "hello\n").unwrap();
        fs::write(root.join("picture.txt"), b"\xff\xd8\xff\xe0\x00\x10JFIF").unwrap();
        fs::write(root.join("firmware.bin"), [0u8, 1, 2, 3, 0xfe]).unwrap();
        fs::write(root.join("colors.log"), "\x1b[31mred\x1b[0m\n").unwrap();
        fs::write(root.join("empty"), "").unwrap();
        fs::create_dir(root.join("src")).unwrap();
        std::os::unix::fs::symlink("missing.txt", root.join("dangling")).unwrap();
        std::os::unix::fs::symlink("notes.txt", root.join("alias")).unwrap();
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();

        let text = workspace.stat("notes.txt").unwrap();
        assert_eq!(
            (text.kind, text.content, text.size),
            (FsKind::File, ContentKind::Text, 6)
        );
        assert_eq!(text.encoding.as_deref(), Some("utf-8"));
        assert!(text.modified_ms.is_some());
        let image = workspace.stat("picture.txt").unwrap();
        assert_eq!(
            (image.content, image.mime.as_deref()),
            (ContentKind::Image, Some("image/jpeg"))
        );
        assert_eq!(
            workspace.stat("firmware.bin").unwrap().content,
            ContentKind::Binary
        );
        let escapes = workspace.stat("colors.log").unwrap();
        assert_eq!(escapes.content, ContentKind::Text);
        assert!(escapes.escapes);
        assert_eq!(workspace.stat("empty").unwrap().content, ContentKind::Empty);
        assert_eq!(workspace.stat("src").unwrap().kind, FsKind::Directory);
        let dangling = workspace.stat("dangling").unwrap();
        assert_eq!(dangling.kind, FsKind::BrokenLink);
        assert_eq!(dangling.symlink_target.as_deref(), Some("missing.txt"));
        let alias = workspace.stat("alias").unwrap();
        assert_eq!(
            (alias.kind, alias.content),
            (FsKind::File, ContentKind::Text)
        );
        assert_eq!(alias.symlink_target.as_deref(), Some("notes.txt"));
        assert!(workspace.stat("../etc/passwd").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn write_range_creates_then_appends_and_stays_in_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("target.bin"),
            dir.path().join("link.bin"),
        )
        .unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        workspace
            .write_range("in/new.bin", 0, b"hello ", true)
            .unwrap();
        workspace
            .write_range("in/new.bin", 6, b"world", false)
            .unwrap();
        assert_eq!(
            fs::read(dir.path().join("in/new.bin")).unwrap(),
            b"hello world"
        );
        assert!(
            workspace
                .write_range("in/new.bin", 0, b"again", true)
                .is_err()
        );
        assert!(
            workspace
                .write_range("missing.bin", 0, b"x", false)
                .is_err()
        );
        assert!(
            workspace
                .write_range("../escape.bin", 0, b"x", true)
                .is_err()
        );
        assert!(workspace.write_range("link.bin", 0, b"x", false).is_err());
        assert!(!outside.path().join("target.bin").exists());
        let too_big = vec![0u8; FS_RANGE_LIMIT as usize + 1];
        assert!(workspace.write_range("big.bin", 0, &too_big, true).is_err());
    }

    #[test]
    fn read_range_pages_through_a_binary_file() {
        let dir = tempfile::tempdir().unwrap();
        let bytes: Vec<u8> = (0..=255u8).cycle().take(1000).collect();
        fs::write(dir.path().join("data.bin"), &bytes).unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let (first, size, eof) = workspace.read_range("data.bin", 0, 16).unwrap();
        assert_eq!((first.as_slice(), size, eof), (&bytes[..16], 1000, false));
        let (last, _, eof) = workspace.read_range("data.bin", 990, 64).unwrap();
        assert_eq!((last.as_slice(), eof), (&bytes[990..], true));
        let (past, _, eof) = workspace.read_range("data.bin", 5000, 10).unwrap();
        assert!(past.is_empty() && eof);
        assert!(workspace.read_range(".", 0, 10).is_err());
        let (capped, _, _) = workspace.read_range("data.bin", 0, u64::MAX).unwrap();
        assert_eq!(capped.len(), 1000);
    }

    #[test]
    fn create_only_save_preserves_a_concurrently_created_file() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        fs::write(dir.path().join("new.txt"), "other writer").unwrap();
        assert!(
            workspace
                .write_file_bytes("new.txt", b"draft", true, None)
                .is_err()
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("new.txt")).unwrap(),
            "other writer"
        );
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn editor_view_settings_reject_bad_rulers() {
        assert!(
            validate_workspace_config(
                r#"{"editor":{"showWhitespaces":true,"indentGuides":false,"rulers":[80,120]}}"#
            )
            .is_ok()
        );
        assert!(validate_workspace_config(r#"{"editor":{"rulers":[0]}}"#).is_err());
        assert!(validate_workspace_config(r#"{"editor":{"showWhitespaces":"yes"}}"#).is_err());
    }
}
