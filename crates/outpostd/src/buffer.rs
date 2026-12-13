use crate::{
    checkpoint::{Checkpoints, Draft},
    workspace::Workspace,
};
use anyhow::{Context, Result, ensure};
use outpost_protocol::{BufferRefreshAction, Response};
use std::collections::HashMap;
use std::path::PathBuf;

const BUFFER_LIMIT: usize = 1024 * 1024;

pub fn is_untitled(path: &str) -> bool {
    path.strip_prefix("untitled:").is_some_and(|id| {
        !id.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

fn path_covers(root: &str, candidate: &str) -> bool {
    candidate == root
        || candidate
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

pub struct Buffers {
    checkpoints: Checkpoints,
    open: HashMap<(PathBuf, String), Buffer>,
}

#[derive(Clone, PartialEq, Eq)]
struct Buffer {
    path: String,
    untitled: bool,
    text: String,
    baseline: Option<String>,
    revision: u64,
    conflict: bool,
}

impl Buffer {
    fn dirty(&self) -> bool {
        if self.untitled {
            !self.text.is_empty()
        } else {
            self.baseline.as_deref() != Some(&self.text)
        }
    }

    fn update(&mut self, workspace: &Workspace, action: BufferRefreshAction) -> Result<()> {
        if self.untitled {
            if action == BufferRefreshAction::Reload && !self.text.is_empty() {
                self.revision = self
                    .revision
                    .checked_add(1)
                    .context("buffer revision exhausted")?;
                self.text.clear();
            }
            self.baseline = None;
            self.conflict = false;
            return Ok(());
        }
        let disk = workspace.buffer_read(&self.path)?;
        match action {
            BufferRefreshAction::Check if self.dirty() => {
                self.conflict = disk != self.baseline;
            }
            BufferRefreshAction::Check | BufferRefreshAction::Reload => {
                if disk != self.baseline || matches!(action, BufferRefreshAction::Reload) {
                    let text = disk.clone().unwrap_or_default();
                    if self.text != text {
                        self.revision = self
                            .revision
                            .checked_add(1)
                            .context("buffer revision exhausted")?;
                        self.text = text;
                    }
                    self.baseline = disk;
                }
                self.conflict = false;
            }
            BufferRefreshAction::Keep => {
                self.baseline = disk;
                self.conflict = false;
            }
        }
        Ok(())
    }

    fn response(&self) -> Response {
        Response::Buffer {
            path: self.path.clone(),
            text: self.text.clone(),
            revision: self.revision,
            dirty: self.dirty(),
            conflict: self.conflict,
            exists: self.baseline.is_some(),
        }
    }
}

impl Buffers {
    pub fn new() -> Result<Self> {
        Ok(Self {
            checkpoints: Checkpoints::new()?,
            open: HashMap::new(),
        })
    }

    fn get(&self, workspace: &Workspace, path: &str) -> Result<Buffer> {
        let untitled = if path.starts_with("untitled:") {
            ensure!(is_untitled(path), "invalid untitled buffer identifier");
            true
        } else {
            false
        };
        let path = if untitled {
            path.to_owned()
        } else {
            workspace.buffer_path(path)?
        };
        let key = (workspace.path().to_owned(), path.clone());
        if let Some(buffer) = self.open.get(&key)
            && buffer.untitled == untitled
        {
            return Ok(buffer.clone());
        }
        if untitled {
            if let Some(draft) = self.checkpoints.load(workspace.path(), true, &path)? {
                return Ok(Buffer {
                    path,
                    untitled: true,
                    text: draft.text,
                    baseline: None,
                    revision: draft.revision,
                    conflict: false,
                });
            }
            return Ok(Buffer {
                path,
                untitled: true,
                text: String::new(),
                baseline: None,
                revision: 0,
                conflict: false,
            });
        }
        let disk = workspace.buffer_read(&path)?;
        if let Some(draft) = self.checkpoints.load(workspace.path(), false, &path)? {
            if disk.as_deref() != Some(draft.text.as_str()) {
                return Ok(Buffer {
                    path,
                    untitled: false,
                    text: draft.text,
                    baseline: draft.baseline,
                    revision: draft.revision,
                    conflict: false,
                });
            }
            self.checkpoints.remove(workspace.path(), false, &path)?;
            return Ok(Buffer {
                path,
                untitled: false,
                text: draft.text,
                baseline: disk,
                revision: draft.revision,
                conflict: false,
            });
        }
        Ok(Buffer {
            path,
            untitled: false,
            text: disk.clone().unwrap_or_default(),
            baseline: disk,
            revision: 0,
            conflict: false,
        })
    }

    fn store(&mut self, workspace: &Workspace, buffer: Buffer) -> Result<Response> {
        let key = (workspace.path().to_owned(), buffer.path.clone());
        if self.open.get(&key) == Some(&buffer) {
            return Ok(buffer.response());
        }
        if buffer.dirty() && !(buffer.baseline.is_none() && buffer.text.is_empty()) {
            self.checkpoints.save(&Draft {
                root: workspace.path().to_owned(),
                path: buffer.path.clone(),
                untitled: buffer.untitled,
                text: buffer.text.clone(),
                baseline: buffer.baseline.clone(),
                revision: buffer.revision,
            })?;
        } else {
            self.checkpoints
                .remove(workspace.path(), buffer.untitled, &buffer.path)?;
        }
        let response = buffer.response();
        self.open.insert(key, buffer);
        Ok(response)
    }

    pub fn ensure_no_drafts_under(&self, workspace: &Workspace, path: &str) -> Result<()> {
        let path = workspace.relative_entry(path)?;
        ensure!(
            !self.open.iter().any(|((root, name), buffer)| {
                root == workspace.path() && !buffer.untitled && path_covers(&path, name) && buffer.dirty()
            }),
            "save or discard drafts before modifying this entry"
        );
        ensure!(
            !self
                .checkpoints
                .list(workspace.path())?
                .iter()
                .any(|name| !is_untitled(name) && path_covers(&path, name)),
            "save or discard drafts before modifying this entry"
        );
        Ok(())
    }

    pub fn forget_under(&mut self, workspace: &Workspace, path: &str) -> Result<()> {
        let path = workspace.relative_entry(path)?;
        let root = workspace.path();
        self.open.retain(|(open_root, name), buffer| {
            open_root != root || buffer.untitled || !path_covers(&path, name)
        });
        Ok(())
    }

    pub fn open(&mut self, workspace: &Workspace, path: &str) -> Result<Response> {
        let mut buffer = self.get(workspace, path)?;
        buffer.update(workspace, BufferRefreshAction::Check)?;
        self.store(workspace, buffer)
    }

    pub fn drafts(&self, workspace: &Workspace) -> Result<Response> {
        Ok(Response::BufferDrafts {
            paths: self.checkpoints.list(workspace.path())?,
        })
    }

    pub fn edit(
        &mut self,
        workspace: &Workspace,
        path: &str,
        revision: u64,
        text: String,
    ) -> Result<Response> {
        ensure!(text.len() <= BUFFER_LIMIT, "buffer is larger than 1 MiB");
        ensure!(!text.contains('\0'), "binary content cannot be edited");
        let mut buffer = self.get(workspace, path)?;
        buffer.update(workspace, BufferRefreshAction::Check)?;
        ensure!(
            buffer.revision == revision,
            "buffer revision changed; refresh before editing"
        );
        if buffer.text != text {
            buffer.revision = buffer
                .revision
                .checked_add(1)
                .context("buffer revision exhausted")?;
            buffer.text = text;
        }
        self.store(workspace, buffer)
    }

    pub fn save(&mut self, workspace: &Workspace, path: &str, revision: u64) -> Result<Response> {
        let mut buffer = self.get(workspace, path)?;
        ensure!(
            !buffer.untitled,
            "choose a file path before saving an untitled buffer"
        );
        buffer.update(workspace, BufferRefreshAction::Check)?;
        ensure!(
            buffer.revision == revision,
            "buffer revision changed; refresh before saving"
        );
        ensure!(
            !buffer.conflict,
            "file changed externally; reload or keep the draft before saving"
        );
        if buffer.dirty() {
            workspace.buffer_save(&buffer.path, &buffer.text, buffer.baseline.is_none())?;
            buffer.baseline = Some(buffer.text.clone());
        }
        self.store(workspace, buffer)
    }

    pub fn refresh(
        &mut self,
        workspace: &Workspace,
        path: &str,
        action: BufferRefreshAction,
        revision: Option<u64>,
    ) -> Result<Response> {
        let mut buffer = self.get(workspace, path)?;
        if action != BufferRefreshAction::Check {
            ensure!(
                revision == Some(buffer.revision),
                "buffer revision changed; refresh before resolving conflict"
            );
        }
        buffer.update(workspace, action)?;
        self.store(workspace, buffer)
    }
}
