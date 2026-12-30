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

fn remap_child(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.to_owned());
    }
    let prefix = format!("{from}/");
    path.strip_prefix(&prefix)
        .map(|rest| format!("{to}/{rest}"))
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
    encoding: String,
    bom: bool,
    eol: String,
    read_only: bool,
    lossy: bool,
    format_dirty: bool,
}

fn buffer_from_disk(
    path: String,
    disk: Option<crate::textfile::DiskText>,
    revision: u64,
) -> Buffer {
    let mut buffer = utf8_buffer(
        path,
        false,
        disk.as_ref()
            .map(|item| item.text.clone())
            .unwrap_or_default(),
        disk.as_ref().map(|item| item.text.clone()),
        revision,
        false,
    );
    if let Some(item) = disk.as_ref() {
        buffer.apply_disk(item);
    }
    buffer
}

fn buffer_from_draft(
    path: String,
    untitled: bool,
    draft: Draft,
    disk: Option<&crate::textfile::DiskText>,
) -> Buffer {
    let mut buffer = utf8_buffer(
        path,
        untitled,
        draft.text,
        if untitled { None } else { draft.baseline },
        draft.revision,
        false,
    );
    buffer.encoding = if draft.encoding.is_empty() {
        "utf-8".into()
    } else {
        draft.encoding
    };
    buffer.bom = draft.bom;
    buffer.eol = if draft.eol.is_empty() {
        "lf".into()
    } else {
        draft.eol
    };
    buffer.lossy = draft.lossy;
    buffer.format_dirty = draft.format_dirty;
    if let Some(item) = disk {
        buffer.read_only = item.read_only;
    }
    buffer
}

fn utf8_buffer(
    path: String,
    untitled: bool,
    text: String,
    baseline: Option<String>,
    revision: u64,
    conflict: bool,
) -> Buffer {
    Buffer {
        path,
        untitled,
        text,
        baseline,
        revision,
        conflict,
        encoding: "utf-8".into(),
        bom: false,
        eol: "lf".into(),
        read_only: false,
        lossy: false,
        format_dirty: false,
    }
}

impl Buffer {
    fn dirty(&self) -> bool {
        let text_dirty = if self.untitled {
            !self.text.is_empty()
        } else {
            self.baseline.as_deref() != Some(self.text.as_str())
        };
        text_dirty || self.format_dirty
    }

    fn apply_disk(&mut self, disk: &crate::textfile::DiskText) {
        self.encoding = disk.encoding.clone();
        self.bom = disk.bom;
        self.eol = disk.eol.clone();
        self.lossy = disk.lossy;
        self.read_only = disk.read_only;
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
            self.format_dirty = false;
            return Ok(());
        }
        let disk = workspace.buffer_read(&self.path)?;
        let disk_text = disk.as_ref().map(|item| item.text.clone());
        match action {
            BufferRefreshAction::Check if self.dirty() => {
                self.conflict = disk_text.as_deref() != self.baseline.as_deref();
                if let Some(item) = &disk {
                    self.read_only = item.read_only;
                }
            }
            BufferRefreshAction::Check | BufferRefreshAction::Reload => {
                let replace = disk_text.as_deref() != self.baseline.as_deref()
                    || matches!(action, BufferRefreshAction::Reload);
                if replace {
                    let text = disk_text.clone().unwrap_or_default();
                    if self.text != text {
                        self.revision = self
                            .revision
                            .checked_add(1)
                            .context("buffer revision exhausted")?;
                        self.text = text;
                    }
                    self.baseline = disk_text;
                    self.format_dirty = false;
                    if let Some(item) = &disk {
                        self.apply_disk(item);
                    } else {
                        self.read_only = false;
                    }
                } else if let Some(item) = &disk {
                    self.read_only = item.read_only;
                    if !self.format_dirty {
                        self.apply_disk(item);
                    }
                }
                self.conflict = false;
            }
            BufferRefreshAction::Keep => {
                self.baseline = disk_text;
                if let Some(item) = &disk {
                    self.read_only = item.read_only;
                    if !self.format_dirty {
                        self.apply_disk(item);
                    }
                } else {
                    self.read_only = false;
                }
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
            encoding: self.encoding.clone(),
            bom: self.bom,
            eol: self.eol.clone(),
            read_only: self.read_only,
            lossy: self.lossy,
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

    /// The text of the buffer at `path`, when `revision` is its latest.
    pub fn text_at(&self, workspace: &Workspace, path: &str, revision: u64) -> Result<String> {
        let buffer = self.get(workspace, path)?;
        ensure!(buffer.revision == revision, "buffer revision changed");
        Ok(buffer.text)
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
                return Ok(buffer_from_draft(path, true, draft, None));
            }
            return Ok(utf8_buffer(path, true, String::new(), None, 0, false));
        }
        let disk = workspace.buffer_read(&path)?;
        if let Some(draft) = self.checkpoints.load(workspace.path(), false, &path)? {
            let same_text =
                disk.as_ref().map(|item| item.text.as_str()) == Some(draft.text.as_str());
            if !same_text || draft.format_dirty {
                return Ok(buffer_from_draft(path, false, draft, disk.as_ref()));
            }
            self.checkpoints.remove(workspace.path(), false, &path)?;
            return Ok(buffer_from_disk(path, disk, draft.revision));
        }
        Ok(buffer_from_disk(path, disk, 0))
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
                encoding: buffer.encoding.clone(),
                bom: buffer.bom,
                eol: buffer.eol.clone(),
                lossy: buffer.lossy,
                format_dirty: buffer.format_dirty,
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
                root == workspace.path()
                    && !buffer.untitled
                    && path_covers(&path, name)
                    && buffer.dirty()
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

    /// Drops open buffers and drafts under `path`.
    pub fn discard_under(&mut self, workspace: &Workspace, path: &str) -> Result<()> {
        let path = workspace.relative_entry(path)?;
        let root = workspace.path().to_owned();
        let names: Vec<String> = self
            .open
            .iter()
            .filter_map(|((open_root, name), buffer)| {
                if open_root == &root && !buffer.untitled && path_covers(&path, name) {
                    Some(name.clone())
                } else {
                    None
                }
            })
            .collect();
        for name in names {
            self.checkpoints.remove(&root, false, &name)?;
            self.open.remove(&(root.clone(), name));
        }
        let drafts = self.checkpoints.list(&root)?;
        for name in drafts {
            if !is_untitled(&name) && path_covers(&path, &name) {
                self.checkpoints.remove(&root, false, &name)?;
            }
        }
        Ok(())
    }

    /// Moves open buffers and drafts from `from` onto `to`.
    pub fn relocate(&mut self, workspace: &Workspace, from: &str, to: &str) -> Result<()> {
        let from = workspace.relative_entry(from)?;
        let to = workspace.relative_entry(to)?;
        let root = workspace.path().to_owned();
        let mut pairs: Vec<(String, String)> = Vec::new();
        for ((open_root, name), buffer) in &self.open {
            if open_root == &root
                && !buffer.untitled
                && let Some(next) = remap_child(name, &from, &to)
            {
                pairs.push((name.clone(), next));
            }
        }
        for name in self.checkpoints.list(&root)? {
            if is_untitled(&name) {
                continue;
            }
            if let Some(next) = remap_child(&name, &from, &to)
                && !pairs.iter().any(|(old, _)| old == &name)
            {
                pairs.push((name, next));
            }
        }
        for (old, next) in pairs {
            if let Some(mut buffer) = self.open.remove(&(root.clone(), old.clone())) {
                buffer.path = next.clone();
                self.open.insert((root.clone(), next.clone()), buffer);
            }
            if let Some(mut draft) = self.checkpoints.load(&root, false, &old)? {
                self.checkpoints.remove(&root, false, &old)?;
                draft.path = next.clone();
                self.checkpoints.save(&draft)?;
            }
        }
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
        ensure!(!buffer.read_only, "file is read-only");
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

    /// Applies an edit delta. The answer leaves out the text the client
    /// already holds.
    pub fn patch(
        &mut self,
        workspace: &Workspace,
        path: &str,
        revision: u64,
        patches: &[outpost_protocol::patch::TextPatch],
        digest: u64,
    ) -> Result<Response> {
        let buffer = self.get(workspace, path)?;
        ensure!(
            buffer.revision == revision,
            "buffer revision changed; refresh before editing"
        );
        ensure!(
            outpost_protocol::patch::digest(&buffer.text) == digest,
            "buffer text differs from the patched text"
        );
        let text = outpost_protocol::patch::apply(&buffer.text, patches)
            .context("patch span is outside the buffer text")?;
        match self.edit(workspace, path, revision, text)? {
            Response::Buffer {
                path,
                revision,
                dirty,
                conflict,
                exists,
                encoding,
                bom,
                eol,
                read_only,
                lossy,
                ..
            } => Ok(Response::BufferPatched {
                path,
                revision,
                dirty,
                conflict,
                exists,
                encoding,
                bom,
                eol,
                read_only,
                lossy,
            }),
            other => Ok(other),
        }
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
        if let Some(disk) = workspace.buffer_read(&buffer.path)? {
            buffer.read_only = disk.read_only;
        }
        ensure!(!buffer.read_only, "file is read-only");
        if buffer.dirty() {
            let bytes = crate::textfile::encode_text(
                &buffer.text,
                &buffer.encoding,
                buffer.bom,
                &buffer.eol,
            )?;
            workspace.write_file_bytes(&buffer.path, &bytes, buffer.baseline.is_none(), None)?;
            buffer.baseline = Some(buffer.text.clone());
            buffer.format_dirty = false;
            buffer.lossy = false;
        }
        self.store(workspace, buffer)
    }

    pub fn reload_as(
        &mut self,
        workspace: &Workspace,
        path: &str,
        revision: u64,
        encoding: &str,
    ) -> Result<Response> {
        let mut buffer = self.get(workspace, path)?;
        ensure!(
            !buffer.untitled,
            "choose a file path before reloading an encoding"
        );
        ensure!(
            buffer.revision == revision,
            "buffer revision changed; refresh before editing"
        );
        let disk = workspace
            .buffer_read_encoding(&buffer.path, Some(encoding))?
            .context("file is not on disk")?;
        if buffer.text != disk.text {
            buffer.revision = buffer
                .revision
                .checked_add(1)
                .context("buffer revision exhausted")?;
            buffer.text = disk.text.clone();
        }
        buffer.baseline = Some(disk.text.clone());
        buffer.apply_disk(&disk);
        buffer.format_dirty = false;
        buffer.conflict = false;
        self.store(workspace, buffer)
    }

    pub fn set_format(
        &mut self,
        workspace: &Workspace,
        path: &str,
        revision: u64,
        encoding: Option<String>,
        bom: Option<bool>,
        eol: Option<String>,
    ) -> Result<Response> {
        let mut buffer = self.get(workspace, path)?;
        buffer.update(workspace, BufferRefreshAction::Check)?;
        ensure!(
            buffer.revision == revision,
            "buffer revision changed; refresh before editing"
        );
        ensure!(
            !buffer.conflict,
            "file changed externally; reload or keep the draft before saving"
        );
        ensure!(!buffer.read_only, "file is read-only");
        let mut changed = false;
        if let Some(encoding) = encoding {
            let next = crate::textfile::normalize_encoding(&encoding)?;
            changed |= buffer.encoding != next;
            buffer.encoding = next;
        }
        if let Some(bom) = bom {
            changed |= buffer.bom != bom;
            buffer.bom = bom;
        }
        if let Some(eol) = eol {
            let next = crate::textfile::normalize_eol(&eol)?;
            changed |= buffer.eol != next;
            buffer.eol = next;
        }
        if changed {
            buffer.format_dirty = true;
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
            let conflict = buffer.dirty() && disk_body(&disk) != buffer.baseline.as_deref();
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
            if disk_body(&disk) == Some(draft.text.as_str()) && !draft.format_dirty {
                return Ok(None);
            }
            let dirty =
                draft.baseline.as_deref() != Some(draft.text.as_str()) || draft.format_dirty;
            let conflict = dirty && disk_body(&disk) != draft.baseline.as_deref();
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
            text: disk
                .as_ref()
                .map(|item| item.text.clone())
                .unwrap_or_default(),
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
            let conflict = buffer.dirty() && disk_body(&disk) != buffer.baseline.as_deref();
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
                    ensure!(!buffer.read_only, "file is read-only");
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
                    let encoding = buffer.encoding.clone();
                    let bom = buffer.bom;
                    let eol = buffer.eol.clone();
                    let read_only = buffer.read_only;
                    let lossy = buffer.lossy;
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
                        encoding,
                        bom,
                        eol,
                        read_only,
                        lossy,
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
                    let text = disk
                        .as_ref()
                        .map(|item| item.text.clone())
                        .unwrap_or_default();
                    let encoding = disk
                        .as_ref()
                        .map(|item| item.encoding.clone())
                        .unwrap_or_else(|| "utf-8".into());
                    let bom = disk.as_ref().is_some_and(|item| item.bom);
                    let eol = disk
                        .as_ref()
                        .map(|item| item.eol.clone())
                        .unwrap_or_else(|| "lf".into());
                    let read_only = disk.as_ref().is_some_and(|item| item.read_only);
                    let lossy = disk.as_ref().is_some_and(|item| item.lossy);
                    let exists = disk.is_some();
                    let buffer = buffer_from_disk(new_path.clone(), disk, rev);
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
                        exists,
                        deleted: false,
                        encoding,
                        bom,
                        eol,
                        read_only,
                        lossy,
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
                        encoding: "utf-8".into(),
                        bom: false,
                        eol: "lf".into(),
                        read_only: false,
                        lossy: false,
                    });
                }
                BufferMutation::RefreshDiskOpen { path } => {
                    let disk = read_optional_disk_text(workspace, path)?;
                    let key = (workspace.path().to_owned(), path.clone());
                    let prev_rev = self.open.get(&key).map_or(0, |b| b.revision);
                    let rev = prev_rev
                        .checked_add(1)
                        .context("buffer revision exhausted")?;
                    let text = disk
                        .as_ref()
                        .map(|item| item.text.clone())
                        .unwrap_or_default();
                    let encoding = disk
                        .as_ref()
                        .map(|item| item.encoding.clone())
                        .unwrap_or_else(|| "utf-8".into());
                    let bom = disk.as_ref().is_some_and(|item| item.bom);
                    let eol = disk
                        .as_ref()
                        .map(|item| item.eol.clone())
                        .unwrap_or_else(|| "lf".into());
                    let read_only = disk.as_ref().is_some_and(|item| item.read_only);
                    let lossy = disk.as_ref().is_some_and(|item| item.lossy);
                    let exists = disk.is_some();
                    let buffer = buffer_from_disk(path.clone(), disk, rev);
                    self.open.insert(key, buffer);
                    self.checkpoints.remove(workspace.path(), false, path)?;
                    updates.push(WorkspaceEditBufferUpdate {
                        path: path.clone(),
                        old_path: None,
                        text,
                        revision: rev,
                        dirty: false,
                        conflict: false,
                        exists,
                        deleted: false,
                        encoding,
                        bom,
                        eol,
                        read_only,
                        lossy,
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

fn disk_body(disk: &Option<crate::textfile::DiskText>) -> Option<&str> {
    disk.as_ref().map(|item| item.text.as_str())
}

fn read_optional_disk_text(
    workspace: &Workspace,
    path: &str,
) -> Result<Option<crate::textfile::DiskText>> {
    workspace.buffer_read(path)
}
