use crate::{
    checkpoint::{Checkpoints, Draft},
    workspace::Workspace,
};
use anyhow::{Context, Result, ensure};
use outpost_protocol::{BufferRefreshAction, Response, WorkspaceEditBufferUpdate};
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

    /// Inspects buffer state (in memory, checkpoint, or disk) without mutating `Buffers` or requiring existing parent dirs on absent targets.
    pub fn inspect_for_edit(
        &self,
        workspace: &Workspace,
        normalized_path: &str,
    ) -> Result<Option<BufferInspect>> {
        let key = (workspace.path().to_owned(), normalized_path.to_owned());
        if let Some(buffer) = self.open.get(&key) {
            let disk = read_optional_disk_text(workspace, normalized_path)?;
            let conflict = buffer.dirty() && disk != buffer.baseline;
            return Ok(Some(BufferInspect {
                text: buffer.text.clone(),
                revision: buffer.revision,
                dirty: buffer.dirty(),
                conflict,
                exists_on_disk: disk.is_some(),
            }));
        }
        if let Some(draft) = self
            .checkpoints
            .load(workspace.path(), false, normalized_path)?
        {
            let disk = read_optional_disk_text(workspace, normalized_path)?;
            if disk.as_deref() == Some(draft.text.as_str()) {
                return Ok(None);
            }
            let dirty = draft.baseline.as_deref() != Some(draft.text.as_str());
            let conflict = dirty && disk != draft.baseline;
            return Ok(Some(BufferInspect {
                text: draft.text,
                revision: draft.revision,
                dirty,
                conflict,
                exists_on_disk: disk.is_some(),
            }));
        }
        Ok(None)
    }

    /// Opens or reads the live revision of a clean buffer when tracked as an open editor tab.
    pub fn inspect_open_or_clean(
        &self,
        workspace: &Workspace,
        normalized_path: &str,
    ) -> Result<BufferInspect> {
        if let Some(inspected) = self.inspect_for_edit(workspace, normalized_path)? {
            return Ok(inspected);
        }
        let disk = read_optional_disk_text(workspace, normalized_path)?;
        Ok(BufferInspect {
            text: disk.clone().unwrap_or_default(),
            revision: 0,
            dirty: false,
            conflict: false,
            exists_on_disk: disk.is_some(),
        })
    }

    /// Snapshots open buffers and persisted dirty workspace drafts keyed by workspace-relative path.
    pub fn snapshot_workspace(
        &self,
        workspace: &Workspace,
    ) -> Result<HashMap<String, BufferInspect>> {
        let mut out = HashMap::new();
        for ((root, path), buffer) in &self.open {
            if root != workspace.path() || buffer.untitled {
                continue;
            }
            let disk = read_optional_disk_text(workspace, path)?;
            let conflict = buffer.dirty() && disk != buffer.baseline;
            out.insert(
                path.clone(),
                BufferInspect {
                    text: buffer.text.clone(),
                    revision: buffer.revision,
                    dirty: buffer.dirty(),
                    conflict,
                    exists_on_disk: disk.is_some(),
                },
            );
        }
        for path in self.checkpoints.list(workspace.path())? {
            if is_untitled(&path) || out.contains_key(&path) {
                continue;
            }
            if let Some(inspected) = self.inspect_for_edit(workspace, &path)? {
                out.insert(path, inspected);
            }
        }
        Ok(out)
    }

    /// Applies open-buffer mutations and clean-cache updates atomically, rolling back `Buffers` and draft checkpoints on error.
    pub fn apply_workspace_mutations(
        &mut self,
        workspace: &Workspace,
        mutations: &[BufferMutation],
    ) -> Result<Vec<WorkspaceEditBufferUpdate>> {
        let root = workspace.path().to_owned();
        let mut snapshots: Vec<(String, Option<Buffer>, Option<Draft>)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for mutation in mutations {
            for path in mutation.paths() {
                if seen.insert(path.to_owned()) {
                    let key = (root.clone(), path.to_owned());
                    let prev_open = self.open.get(&key).cloned();
                    let prev_draft = self.checkpoints.load(workspace.path(), false, path)?;
                    snapshots.push((path.to_owned(), prev_open, prev_draft));
                }
            }
        }

        let result = self.commit_workspace_mutations(workspace, mutations);
        if result.is_err() {
            for (path, prev_open, prev_draft) in snapshots.into_iter().rev() {
                let key = (root.clone(), path.clone());
                if let Some(buffer) = prev_open {
                    self.open.insert(key, buffer);
                } else {
                    self.open.remove(&key);
                }
                if let Some(draft) = prev_draft {
                    let _ = self.checkpoints.save(&draft);
                } else {
                    let _ = self.checkpoints.remove(workspace.path(), false, &path);
                }
            }
        }
        result
    }

    fn commit_workspace_mutations(
        &mut self,
        workspace: &Workspace,
        mutations: &[BufferMutation],
    ) -> Result<Vec<WorkspaceEditBufferUpdate>> {
        let mut updates = Vec::new();
        for mutation in mutations {
            match mutation {
                BufferMutation::EditOpen { path, text } => {
                    ensure!(text.len() <= BUFFER_LIMIT, "buffer is larger than 1 MiB");
                    ensure!(!text.contains('\0'), "binary content cannot be edited");
                    let mut buffer = self.get(workspace, path)?;
                    buffer.update(workspace, BufferRefreshAction::Check)?;
                    ensure!(
                        !buffer.conflict,
                        "file changed externally; reload or keep the draft before editing"
                    );
                    if &buffer.text != text {
                        buffer.revision = buffer
                            .revision
                            .checked_add(1)
                            .context("buffer revision exhausted")?;
                        buffer.text = text.clone();
                    }
                    let dirty = buffer.dirty();
                    let exists = buffer.baseline.is_some();
                    let conflict = buffer.conflict;
                    let rev = buffer.revision;
                    let canonical_path = buffer.path.clone();
                    let updated_text = buffer.text.clone();
                    self.store(workspace, buffer)?;
                    updates.push(WorkspaceEditBufferUpdate {
                        path: canonical_path,
                        old_path: None,
                        text: updated_text,
                        revision: rev,
                        dirty,
                        conflict,
                        exists,
                        deleted: false,
                    });
                }
                BufferMutation::SyncRenamedOpen { old_path, new_path } => {
                    let disk = read_optional_disk_text(workspace, new_path)?;
                    let old_key = (workspace.path().to_owned(), old_path.clone());
                    let prev_rev = self.open.get(&old_key).map_or(0, |b| b.revision);
                    self.open.remove(&old_key);
                    self.checkpoints.remove(workspace.path(), false, old_path)?;
                    let rev = prev_rev
                        .checked_add(1)
                        .context("buffer revision exhausted")?;
                    let text = disk.clone().unwrap_or_default();
                    let buffer = Buffer {
                        path: new_path.clone(),
                        untitled: false,
                        text: text.clone(),
                        baseline: disk.clone(),
                        revision: rev,
                        conflict: false,
                    };
                    self.open
                        .insert((workspace.path().to_owned(), new_path.clone()), buffer);
                    self.checkpoints.remove(workspace.path(), false, new_path)?;
                    updates.push(WorkspaceEditBufferUpdate {
                        path: new_path.clone(),
                        old_path: Some(old_path.clone()),
                        text,
                        revision: rev,
                        dirty: false,
                        conflict: false,
                        exists: disk.is_some(),
                        deleted: false,
                    });
                }
                BufferMutation::SyncDeletedOpen { path } => {
                    let key = (workspace.path().to_owned(), path.clone());
                    let prev_rev = self.open.get(&key).map_or(0, |b| b.revision);
                    self.open.remove(&key);
                    self.checkpoints.remove(workspace.path(), false, path)?;
                    updates.push(WorkspaceEditBufferUpdate {
                        path: path.clone(),
                        old_path: None,
                        text: String::new(),
                        revision: prev_rev.saturating_add(1),
                        dirty: false,
                        conflict: false,
                        exists: false,
                        deleted: true,
                    });
                }
                BufferMutation::RefreshDiskOpen { path } => {
                    let disk = read_optional_disk_text(workspace, path)?;
                    let key = (workspace.path().to_owned(), path.clone());
                    let prev_rev = self.open.get(&key).map_or(0, |b| b.revision);
                    let rev = prev_rev
                        .checked_add(1)
                        .context("buffer revision exhausted")?;
                    let text = disk.clone().unwrap_or_default();
                    let buffer = Buffer {
                        path: path.clone(),
                        untitled: false,
                        text: text.clone(),
                        baseline: disk.clone(),
                        revision: rev,
                        conflict: false,
                    };
                    self.open.insert(key, buffer);
                    self.checkpoints.remove(workspace.path(), false, path)?;
                    updates.push(WorkspaceEditBufferUpdate {
                        path: path.clone(),
                        old_path: None,
                        text,
                        revision: rev,
                        dirty: false,
                        conflict: false,
                        exists: disk.is_some(),
                        deleted: false,
                    });
                }
                BufferMutation::InvalidateCleanCache { path } => {
                    let key = (workspace.path().to_owned(), path.clone());
                    if self.open.get(&key).is_some_and(|b| !b.dirty()) {
                        self.open.remove(&key);
                    }
                    self.checkpoints.remove(workspace.path(), false, path)?;
                }
            }
        }
        Ok(updates)
    }
}

pub struct BufferInspect {
    pub text: String,
    pub revision: u64,
    pub dirty: bool,
    pub conflict: bool,
    pub exists_on_disk: bool,
}

pub enum BufferMutation {
    EditOpen { path: String, text: String },
    SyncRenamedOpen { old_path: String, new_path: String },
    SyncDeletedOpen { path: String },
    RefreshDiskOpen { path: String },
    InvalidateCleanCache { path: String },
}

impl BufferMutation {
    fn paths(&self) -> Vec<&str> {
        match self {
            Self::EditOpen { path, .. }
            | Self::SyncDeletedOpen { path }
            | Self::RefreshDiskOpen { path }
            | Self::InvalidateCleanCache { path } => vec![path.as_str()],
            Self::SyncRenamedOpen { old_path, new_path } => {
                vec![old_path.as_str(), new_path.as_str()]
            }
        }
    }
}

fn read_optional_disk_text(workspace: &Workspace, path: &str) -> Result<Option<String>> {
    match workspace.read_entry_snapshot(path)? {
        crate::workspace::WorkspaceEntrySnapshot::Absent => Ok(None),
        crate::workspace::WorkspaceEntrySnapshot::File { text, .. } => Ok(Some(text)),
        crate::workspace::WorkspaceEntrySnapshot::Directory => {
            anyhow::bail!("only regular files can be edited")
        }
    }
}
