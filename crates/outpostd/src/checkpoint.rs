use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::env;
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const CHECKPOINT_LIMIT: u64 = 16 * 1024 * 1024;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize, Deserialize)]
pub struct Draft {
    pub root: PathBuf,
    pub path: String,
    #[serde(default)]
    pub untitled: bool,
    pub text: String,
    pub baseline: Option<String>,
    pub revision: u64,
    #[serde(default = "default_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub bom: bool,
    #[serde(default = "default_eol")]
    pub eol: String,
    #[serde(default)]
    pub lossy: bool,
    #[serde(default)]
    pub format_dirty: bool,
}

fn default_encoding() -> String {
    "utf-8".into()
}

fn default_eol() -> String {
    "lf".into()
}

/// Draft files are named by [`Checkpoints::path`]: 64 lowercase hex digits plus `.json`.
/// The same directory also holds the client's `state.json`, which is not a draft.
fn is_draft_checkpoint_name(name: &std::ffi::OsStr) -> bool {
    let bytes = name.as_bytes();
    let Some(hex) = bytes.strip_suffix(b".json") else {
        return false;
    };
    hex.len() == 64
        && hex
            .iter()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub struct Checkpoints {
    dir: PathBuf,
}

impl Checkpoints {
    pub fn new() -> Result<Self> {
        let state = env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                env::var_os("HOME")
                    .map(PathBuf::from)
                    .filter(|p| p.is_absolute())
                    .map(|p| p.join(".local/state"))
            })
            .context("XDG_STATE_HOME or HOME is required for draft recovery")?;
        fs::create_dir_all(&state).context("create state directory")?;
        let dir = state.join("outpost");
        match DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error).context("create private draft directory"),
        }
        let metadata = fs::symlink_metadata(&dir)?;
        ensure!(
            metadata.is_dir()
                && metadata.uid() == rustix::process::geteuid().as_raw()
                && metadata.mode() & 0o077 == 0,
            "{} must be a private directory owned by the daemon user",
            dir.display()
        );
        Ok(Self { dir })
    }

    fn path(&self, root: &Path, untitled: bool, path: &str) -> PathBuf {
        let mut hash = Sha256::new();
        hash.update(root.as_os_str().as_bytes());
        hash.update([u8::from(untitled)]);
        hash.update(path.as_bytes());
        let name: String = hash
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let name = format!("{name}.json");
        self.dir.join(name)
    }

    fn read(&self, file_path: &Path) -> Result<Option<Draft>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(
                (rustix::fs::OFlags::NOFOLLOW
                    | rustix::fs::OFlags::NONBLOCK
                    | rustix::fs::OFlags::NOCTTY)
                    .bits() as i32,
            )
            .open(file_path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("open draft checkpoint"),
        };
        let metadata = file.metadata()?;
        ensure!(
            metadata.is_file() && metadata.len() <= CHECKPOINT_LIMIT,
            "invalid draft checkpoint"
        );
        let mut bytes = Vec::new();
        file.take(CHECKPOINT_LIMIT + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() as u64 <= CHECKPOINT_LIMIT,
            "draft checkpoint too large"
        );
        let draft: Draft = serde_json::from_slice(&bytes).context("parse draft checkpoint")?;
        ensure!(
            draft.text.len() <= 1024 * 1024
                && !draft.text.contains('\0')
                && draft
                    .baseline
                    .as_ref()
                    .is_none_or(|text| text.len() <= 1024 * 1024 && !text.contains('\0')),
            "invalid draft checkpoint content"
        );
        Ok(Some(draft))
    }

    pub fn load(&self, root: &Path, untitled: bool, path: &str) -> Result<Option<Draft>> {
        let draft = self.read(&self.path(root, untitled, path))?;
        if let Some(draft) = &draft {
            ensure!(
                draft.root == root && draft.untitled == untitled && draft.path == path,
                "draft checkpoint belongs to another file"
            );
        }
        Ok(draft)
    }

    pub fn list(&self, root: &Path) -> Result<Vec<String>> {
        let mut paths = Vec::new();
        for entry in fs::read_dir(&self.dir).context("list draft checkpoints")? {
            let entry = entry?;
            if !is_draft_checkpoint_name(&entry.file_name()) {
                continue;
            }
            let file = entry.path();
            let Some(draft) = self.read(&file)? else {
                continue;
            };
            if draft.root == root && self.path(root, draft.untitled, &draft.path) == file {
                paths.push(draft.path);
            }
        }
        paths.sort();
        Ok(paths)
    }

    pub fn save(&self, draft: &Draft) -> Result<()> {
        let bytes = serde_json::to_vec(draft)?;
        ensure!(
            bytes.len() as u64 <= CHECKPOINT_LIMIT,
            "draft checkpoint too large"
        );
        let temp = self.dir.join(format!(
            ".tmp-{}-{}",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        let result = (|| -> Result<()> {
            file.write_all(&bytes)?;
            file.sync_all()?;
            fs::rename(&temp, self.path(&draft.root, draft.untitled, &draft.path))?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result.context("write draft checkpoint")
    }

    pub fn remove(&self, root: &Path, untitled: bool, path: &str) -> Result<()> {
        match fs::remove_file(self.path(root, untitled, path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("remove draft checkpoint"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_ignores_state_json() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("state.json"), b"{}").unwrap();
        let root = PathBuf::from("/tmp/project");
        let checkpoints = Checkpoints {
            dir: dir.path().to_path_buf(),
        };
        checkpoints
            .save(&Draft {
                root: root.clone(),
                path: "a.txt".into(),
                untitled: false,
                text: "hello".into(),
                baseline: None,
                revision: 1,
                encoding: default_encoding(),
                bom: false,
                eol: default_eol(),
                lossy: false,
                format_dirty: false,
            })
            .unwrap();
        assert_eq!(checkpoints.list(&root).unwrap(), vec!["a.txt".to_string()]);
    }
}
