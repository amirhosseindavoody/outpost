use crate::workspace::{FilePage, PageStamp, Workspace};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const PAGE_READ: u32 = 64 * 1024;
const TEXT_LIMIT: usize = 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageRecord {
    pub root: String,
    pub path: String,
    pub offset: u64,
    pub end: u64,
    pub size: u64,
    pub mtime_secs: i64,
    pub mtime_nanos: u32,
    pub text: String,
}

pub struct PageEdit {
    pub offset: u64,
    pub end: u64,
    pub text: String,
    pub size: u64,
    pub mtime_secs: i64,
    pub mtime_nanos: u32,
}

pub struct PageJournal {
    path: PathBuf,
    lock: Mutex<()>,
}

impl PageJournal {
    pub fn open() -> Result<Self> {
        Ok(Self::open_at(&state_dir()?))
    }

    pub fn open_at(dir: &Path) -> Self {
        Self {
            path: dir.join("page-journal.jsonl"),
            lock: Mutex::new(()),
        }
    }

    pub fn latest(&self, root: &Path, path: &str) -> Result<Option<PageRecord>> {
        let _guard = self.lock.lock().unwrap_or_else(|error| error.into_inner());
        let root = root_key(root)?;
        Ok(self
            .read_records()?
            .into_iter()
            .rev()
            .find(|record| record.root == root && record.path == path))
    }

    pub fn append(&self, record: &PageRecord) -> Result<()> {
        ensure!(valid_record(record), "invalid page journal record");
        let _guard = self.lock.lock().unwrap_or_else(|error| error.into_inner());
        let mut line = serde_json::to_vec(record).context("encode page journal")?;
        ensure!(
            !line.contains(&b'\n'),
            "page journal record must be one line"
        );
        line.push(b'\n');
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&self.path)
            .context("append page journal")?;
        file.write_all(&line)?;
        file.sync_all()?;
        Ok(())
    }

    pub fn remove(&self, root: &Path, path: &str) -> Result<()> {
        let _guard = self.lock.lock().unwrap_or_else(|error| error.into_inner());
        let root = root_key(root)?;
        let kept: Vec<_> = self
            .read_records()?
            .into_iter()
            .filter(|record| !(record.root == root && record.path == path))
            .collect();
        if kept.is_empty() {
            return match fs::remove_file(&self.path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(error).context("delete page journal"),
            };
        }
        let mut bytes = Vec::new();
        for record in &kept {
            let mut line = serde_json::to_vec(record).context("encode page journal")?;
            line.push(b'\n');
            bytes.extend(line);
        }
        let temp = self.path.with_extension("jsonl.tmp");
        let write = (|| -> Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&temp)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            fs::rename(&temp, &self.path)?;
            Ok(())
        })();
        if write.is_err() {
            let _ = fs::remove_file(&temp);
        }
        write.context("update page journal")
    }

    fn read_records(&self) -> Result<Vec<PageRecord>> {
        let text = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error).context("read page journal"),
        };
        let mut records = Vec::new();
        for line in text.lines() {
            if line.is_empty() {
                continue;
            }
            if let Ok(record) = serde_json::from_str::<PageRecord>(line)
                && valid_record(&record)
            {
                records.push(record);
            }
        }
        Ok(records)
    }
}

pub fn save_page(
    workspace: &Workspace,
    journal: &PageJournal,
    path: &str,
    edit: &PageEdit,
) -> Result<FilePage> {
    let stamp = workspace.page_stamp(path)?;
    ensure!(same_stamp(&stamp, edit), "file changed on disk");
    let record = record_for(workspace, path, edit)?;
    journal.append(&record)?;
    if workspace.page_stamp(path)? != stamp {
        let _ = journal.remove(workspace.path(), path);
        bail!("file changed on disk");
    }
    workspace.splice_page(path, edit.offset, edit.end, &edit.text)?;
    journal.remove(workspace.path(), path)?;
    workspace.read_page(path, edit.offset, PAGE_READ)
}

pub fn recover_page(workspace: &Workspace, journal: &PageJournal, path: &str) -> Result<FilePage> {
    let Some(record) = journal.latest(workspace.path(), path)? else {
        bail!("no page edit to recover");
    };
    let stamp = workspace.page_stamp(path)?;
    if stamp.size == record.size
        && stamp.mtime_secs == record.mtime_secs
        && stamp.mtime_nanos == record.mtime_nanos
    {
        workspace.splice_page(path, record.offset, record.end, &record.text)?;
        journal.remove(workspace.path(), path)?;
        return workspace.read_page(path, record.offset, PAGE_READ);
    }
    if already_applied(workspace, &record)? {
        journal.remove(workspace.path(), path)?;
        return workspace.read_page(path, record.offset, PAGE_READ);
    }
    bail!("file changed on disk")
}

pub fn discard_page(journal: &PageJournal, root: &Path, path: &str) -> Result<()> {
    journal.remove(root, path)
}

fn already_applied(workspace: &Workspace, record: &PageRecord) -> Result<bool> {
    let bytes = workspace.read_limited(&record.path)?;
    let old_span = usize::try_from(record.end.saturating_sub(record.offset)).unwrap_or(usize::MAX);
    let old_size = usize::try_from(record.size).unwrap_or(usize::MAX);
    let Some(new_len) = old_size
        .checked_sub(old_span)
        .and_then(|rest| rest.checked_add(record.text.len()))
    else {
        return Ok(false);
    };
    let offset = usize::try_from(record.offset).unwrap_or(usize::MAX);
    let text = record.text.as_bytes();
    Ok(bytes.len() == new_len
        && offset <= bytes.len()
        && bytes.get(offset..offset + text.len()) == Some(text))
}

fn record_for(workspace: &Workspace, path: &str, edit: &PageEdit) -> Result<PageRecord> {
    Ok(PageRecord {
        root: root_key(workspace.path())?,
        path: path.to_owned(),
        offset: edit.offset,
        end: edit.end,
        size: edit.size,
        mtime_secs: edit.mtime_secs,
        mtime_nanos: edit.mtime_nanos,
        text: edit.text.clone(),
    })
}

fn same_stamp(stamp: &PageStamp, edit: &PageEdit) -> bool {
    stamp.size == edit.size
        && stamp.mtime_secs == edit.mtime_secs
        && stamp.mtime_nanos == edit.mtime_nanos
}

fn valid_record(record: &PageRecord) -> bool {
    !record.root.is_empty()
        && !record.path.is_empty()
        && !record.path.contains('\0')
        && !record.text.contains('\0')
        && record.text.len() <= TEXT_LIMIT
        && record.offset <= record.end
}

fn root_key(root: &Path) -> Result<String> {
    root.to_str()
        .context("workspace path must be UTF-8")
        .map(str::to_owned)
}

fn state_dir() -> Result<PathBuf> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(".local/state"))
        })
        .context("XDG_STATE_HOME or HOME is required for page recovery")?;
    fs::create_dir_all(&state).context("create state directory")?;
    let dir = state.join("outpost");
    match DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error).context("create private state directory"),
    }
    let metadata = fs::symlink_metadata(&dir)?;
    ensure!(
        metadata.is_dir()
            && metadata.uid() == rustix::process::geteuid().as_raw()
            && metadata.mode() & 0o077 == 0,
        "{} must be a private directory owned by the daemon user",
        dir.display()
    );
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, SystemTime};

    fn edit_from(page: &FilePage, text: &str) -> PageEdit {
        PageEdit {
            offset: page.offset,
            end: page.next_offset,
            text: text.to_owned(),
            size: page.size,
            mtime_secs: page.mtime_secs,
            mtime_nanos: page.mtime_nanos,
        }
    }

    #[test]
    fn save_page_splices_the_range_and_deletes_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        fs::write(dir.path().join("a.txt"), b"aaaMIDDLEZZZ").unwrap();
        let page = workspace.read_page("a.txt", 3, 64).unwrap();
        save_page(&workspace, &journal, "a.txt", &edit_from(&page, "NEW")).unwrap();
        assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), b"aaaNEW");
        assert!(!journal.path.exists());
    }

    #[test]
    fn save_page_rejects_a_changed_file_and_skips_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        fs::write(dir.path().join("a.txt"), b"abcdefghij").unwrap();
        let page = workspace.read_page("a.txt", 0, 64).unwrap();
        fs::write(dir.path().join("a.txt"), b"abcdefghijX").unwrap();
        let error = save_page(&workspace, &journal, "a.txt", &edit_from(&page, "ZZ"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("changed"), "{error}");
        assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), b"abcdefghijX");
        assert!(journal.latest(workspace.path(), "a.txt").unwrap().is_none());
        assert!(!journal.path.exists());
    }

    #[test]
    fn save_page_rejects_the_same_size_when_mtime_changes() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        let path = dir.path().join("a.txt");
        fs::write(&path, b"abcdefghij").unwrap();
        let page = workspace.read_page("a.txt", 0, 64).unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() + Duration::from_secs(3600))
            .unwrap();
        let error = save_page(&workspace, &journal, "a.txt", &edit_from(&page, "ZZ"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("changed"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), b"abcdefghij");
        assert!(!journal.path.exists());
    }

    #[test]
    fn journal_recovery_splices_a_pending_edit_and_deletes_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        fs::write(dir.path().join("a.txt"), b"aaaMIDDLEZZZ").unwrap();
        let page = workspace.read_page("a.txt", 3, 64).unwrap();
        assert_eq!(page.text, "MIDDLEZZZ");
        let edit = edit_from(&page, "NEW");
        journal
            .append(&record_for(&workspace, "a.txt", &edit).unwrap())
            .unwrap();
        assert!(journal.path.exists());
        recover_page(&workspace, &journal, "a.txt").unwrap();
        assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), b"aaaNEW");
        assert!(journal.latest(workspace.path(), "a.txt").unwrap().is_none());
        assert!(!journal.path.exists());
    }

    #[test]
    fn journal_recovery_drops_an_edit_that_is_already_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        fs::write(dir.path().join("a.txt"), b"aaaMIDDLEZZZ").unwrap();
        let page = workspace.read_page("a.txt", 3, 64).unwrap();
        let edit = edit_from(&page, "NEW");
        workspace
            .splice_page("a.txt", edit.offset, edit.end, &edit.text)
            .unwrap();
        journal
            .append(&record_for(&workspace, "a.txt", &edit).unwrap())
            .unwrap();
        recover_page(&workspace, &journal, "a.txt").unwrap();
        assert_eq!(fs::read(dir.path().join("a.txt")).unwrap(), b"aaaNEW");
        assert!(!journal.path.exists());
    }

    #[test]
    fn a_failed_splice_keeps_the_journal_for_the_next_open() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let workspace = Workspace::open(dir.path().to_str().unwrap()).unwrap();
        let journal = PageJournal::open_at(state.path());
        let path = dir.path().join("a.txt");
        fs::write(&path, b"abcdefghij").unwrap();
        let page = workspace.read_page("a.txt", 0, 64).unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o444);
        fs::set_permissions(&path, permissions).unwrap();
        let error = save_page(&workspace, &journal, "a.txt", &edit_from(&page, "ZZ"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("read-only"), "{error}");
        assert!(journal.latest(workspace.path(), "a.txt").unwrap().is_some());
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o644);
        fs::set_permissions(&path, permissions).unwrap();
        recover_page(&workspace, &journal, "a.txt").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"ZZ");
        assert!(!journal.path.exists());
    }
}
