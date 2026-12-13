use crate::{
    buffer::{BufferInspect, BufferMutation, Buffers},
    lsp::decode_file_uri,
    workspace::{DirTreeBackup, Workspace, WorkspaceEntrySnapshot},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{
    BufferRevision, WorkspaceEditBufferUpdate, WorkspaceEditFilePreview, WorkspaceEditKind,
};
use serde_json::Value;
use cap_std::fs::Permissions;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

const MAX_EDIT_STEPS: usize = 2048;
const MAX_DIR_ROLLBACK_BYTES: usize = 4 * 1024 * 1024;
const PROPOSAL_LIMIT: usize = 32;
const PROPOSAL_TTL: Duration = Duration::from_secs(30 * 60);
const BUFFER_LIMIT: usize = 1024 * 1024;

#[derive(Default)]
pub struct Proposals {
    next_id: u64,
    entries: HashMap<String, PendingWorkspaceEdit>,
}

impl Proposals {
    pub fn store(&mut self, edit: PendingWorkspaceEdit) -> Result<String> {
        let now = Instant::now();
        self.entries
            .retain(|_, item| now.saturating_duration_since(item.created_at) < PROPOSAL_TTL);
        while self.entries.len() >= PROPOSAL_LIMIT {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, item)| item.created_at)
                .map(|(id, _)| id.clone());
            match oldest {
                Some(id) => {
                    self.entries.remove(&id);
                }
                None => break,
            }
        }
        self.next_id = self
            .next_id
            .checked_add(1)
            .context("workspace edit proposal IDs exhausted")?;
        let id = format!("edit-{}", self.next_id);
        self.entries.insert(id.clone(), edit);
        Ok(id)
    }

    pub fn take(&mut self, id: &str) -> Result<PendingWorkspaceEdit> {
        let edit = self
            .entries
            .remove(id)
            .with_context(|| format!("workspace edit proposal {id} not found or already closed"))?;
        ensure!(
            Instant::now().saturating_duration_since(edit.created_at) < PROPOSAL_TTL,
            "workspace edit proposal expired; regenerate preview"
        );
        Ok(edit)
    }

    pub fn cancel(&mut self, id: &str) {
        self.entries.remove(id);
    }
}

pub struct PendingWorkspaceEdit {
    created_at: Instant,
    workspace_root: std::path::PathBuf,
    expectations: Vec<InitialExpectation>,
    disk_ops: Vec<DiskOp>,
    buffer_mutations: Vec<BufferMutation>,
    applied_files: Vec<String>,
}

pub struct PreparedWorkspaceEdit {
    pub previews: Vec<WorkspaceEditFilePreview>,
    pub pending: PendingWorkspaceEdit,
}

pub struct PreparedWorkspaceReplace {
    pub previews: Vec<WorkspaceEditFilePreview>,
    pub pending: PendingWorkspaceEdit,
    pub total_matches: u32,
    pub truncated: bool,
}

#[derive(Clone)]
enum InitialExpectation {
    OpenBuffer {
        path: String,
        expected_revision: u64,
    },
    DiskAbsent {
        path: String,
    },
    DiskDirectory {
        path: String,
    },
    DiskFile {
        path: String,
        bytes: Vec<u8>,
    },
}

enum EditStep {
    Create {
        path: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    Rename {
        old_path: String,
        new_path: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    Delete {
        path: String,
        recursive: bool,
        ignore_if_not_exists: bool,
    },
    TextEdits {
        path: String,
        uri: String,
        version: Option<i64>,
        edits: Vec<TextEditSpec>,
    },
}

#[derive(Clone)]
struct TextEditSpec {
    start_line: u32,
    start_char: u32,
    end_line: u32,
    end_char: u32,
    new_text: String,
}

#[derive(Clone)]
struct VirtualEntry {
    kind: WorkspaceEditKind,
    initial_path: Option<String>,
    initial_exists: bool,
    initial_text: String,
    exists: bool,
    is_dir: bool,
    text: String,
    open_buffer: bool,
    dirty_before: bool,
    edited_text: bool,
    edit_count: u32,
}

#[derive(Clone)]
enum DiskOp {
    CreateEmpty {
        path: String,
    },
    Write {
        path: String,
        text: String,
    },
    Rename {
        from: String,
        to: String,
        overwrite: bool,
    },
    Delete {
        path: String,
        recursive: bool,
    },
}

enum DiskUndo {
    RemoveEmptyDirs(Vec<String>),
    RemoveCreatedFile(String),
    RestoreFile {
        path: String,
        bytes: Vec<u8>,
        permissions: Permissions,
    },
    RestoreRename {
        from: String,
        to: String,
        overwritten: Option<(String, Vec<u8>, Permissions)>,
        created_dirs: Vec<String>,
    },
    RestoreDirTree(DirTreeBackup),
}

impl DiskUndo {
    fn rollback(self, workspace: &Workspace) {
        match self {
            Self::RemoveEmptyDirs(dirs) => {
                for dir in dirs.into_iter().rev() {
                    workspace.remove_dir_if_empty(&dir);
                }
            }
            Self::RemoveCreatedFile(path) => {
                let _ = workspace.remove_file(&path);
            }
            Self::RestoreFile {
                path,
                bytes,
                permissions,
            } => {
                let _ = workspace.write_file_bytes(&path, &bytes, false, Some(permissions));
            }
            Self::RestoreRename {
                from,
                to,
                overwritten,
                created_dirs,
            } => {
                let _ = workspace.rename_entry_overwrite(&to, &from, false);
                if let Some((path, bytes, permissions)) = overwritten {
                    let _ = workspace.write_file_bytes(&path, &bytes, true, Some(permissions));
                }
                for dir in created_dirs.into_iter().rev() {
                    workspace.remove_dir_if_empty(&dir);
                }
            }
            Self::RestoreDirTree(backup) => {
                let _ = workspace.create_dir_exact(&backup.root_path, None);
                for (dir, perms) in &backup.dirs {
                    let _ = workspace.create_dir_exact(dir, Some(perms.clone()));
                }
                for (file, bytes, perms) in &backup.files {
                    let _ = workspace.write_file_bytes(file, bytes, false, Some(perms.clone()));
                }
                let _ = workspace.set_entry_permissions(&backup.root_path, backup.root_permissions);
            }
        }
    }
}

/// Validates an LSP `WorkspaceEdit`, checks revisions/documents, and produces a transactional preview.
pub fn prepare_workspace_edit(
    workspace: &Workspace,
    buffers: &Buffers,
    lsp_documents: &HashMap<String, (u64, i64)>,
    edit: &Value,
    known_revisions: &[BufferRevision],
) -> Result<PreparedWorkspaceEdit> {
    let known_map = build_known_revisions(workspace, known_revisions)?;
    let steps = parse_edit_steps(workspace, edit)?;

    let mut expectations = Vec::new();
    let mut loaded: HashSet<String> = HashSet::new();
    let mut entries: HashMap<String, VirtualEntry> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut completed_renames: Vec<VirtualEntry> = Vec::new();
    let mut disk_ops: Vec<DiskOp> = Vec::new();
    let mut dirty_cache_paths: HashSet<String> = HashSet::new();

    for step in steps {
        match step {
            EditStep::Create {
                path,
                overwrite,
                ignore_if_exists,
            } => {
                load_initial(
                    workspace,
                    buffers,
                    &known_map,
                    &path,
                    &mut loaded,
                    &mut expectations,
                    &mut entries,
                    &mut order,
                )?;
                let entry = entries.get_mut(&path).expect("loaded entry");
                dirty_cache_paths.insert(path.clone());
                if entry.exists {
                    ensure!(!entry.is_dir, "cannot create file over directory {path}");
                    ensure!(
                        !entry.dirty_before,
                        "save or discard drafts before modifying {path}"
                    );
                    if overwrite {
                        entry.text.clear();
                        entry.open_buffer = false;
                        disk_ops.push(DiskOp::Write {
                            path: path.clone(),
                            text: String::new(),
                        });
                    } else if ignore_if_exists {
                        continue;
                    } else {
                        bail!("cannot create file {path}: already exists");
                    }
                } else {
                    entry.exists = true;
                    entry.is_dir = false;
                    entry.text.clear();
                    entry.kind = WorkspaceEditKind::Create;
                    disk_ops.push(DiskOp::CreateEmpty { path: path.clone() });
                }
            }
            EditStep::Rename {
                old_path,
                new_path,
                overwrite,
                ignore_if_exists,
            } => {
                if old_path == new_path {
                    continue;
                }
                load_initial(
                    workspace,
                    buffers,
                    &known_map,
                    &old_path,
                    &mut loaded,
                    &mut expectations,
                    &mut entries,
                    &mut order,
                )?;
                load_initial(
                    workspace,
                    buffers,
                    &known_map,
                    &new_path,
                    &mut loaded,
                    &mut expectations,
                    &mut entries,
                    &mut order,
                )?;
                dirty_cache_paths.insert(old_path.clone());
                dirty_cache_paths.insert(new_path.clone());

                let old_exists = entries.get(&old_path).is_some_and(|entry| entry.exists);
                ensure!(old_exists, "cannot rename missing entry {old_path}");
                ensure!(
                    !new_path.starts_with(&format!("{old_path}/")),
                    "cannot move {old_path} into itself"
                );
                let old_dirty = entries
                    .get(&old_path)
                    .is_some_and(|entry| entry.dirty_before);
                ensure!(
                    !old_dirty,
                    "save or discard drafts before modifying {old_path}"
                );
                buffers.ensure_no_drafts_under(workspace, &old_path)?;

                let dest_state = entries.get(&new_path).expect("loaded dest");
                if dest_state.exists {
                    ensure!(
                        !dest_state.is_dir,
                        "cannot overwrite directory {new_path}"
                    );
                    ensure!(
                        !dest_state.dirty_before,
                        "save or discard drafts before modifying {new_path}"
                    );
                    if !overwrite {
                        if ignore_if_exists {
                            continue;
                        }
                        bail!("cannot rename to {new_path}: destination already exists");
                    }
                }

                let mut moved = entries.remove(&old_path).expect("old entry");
                entries.insert(
                    old_path.clone(),
                    VirtualEntry {
                        kind: WorkspaceEditKind::Delete,
                        initial_path: None,
                        initial_exists: false,
                        initial_text: String::new(),
                        exists: false,
                        is_dir: false,
                        text: String::new(),
                        open_buffer: false,
                        dirty_before: false,
                        edited_text: false,
                        edit_count: 0,
                    },
                );
                moved.kind = WorkspaceEditKind::Rename;
                if moved.initial_path.is_none() {
                    moved.initial_path = Some(old_path.clone());
                }
                // Preserve clean-file overwrite vs pure rename semantics for buffer notifications.
                entries.insert(new_path.clone(), moved);
                if !order.iter().any(|item| item == &new_path) {
                    order.push(new_path.clone());
                }
                disk_ops.push(DiskOp::Rename {
                    from: old_path,
                    to: new_path,
                    overwrite,
                });
            }
            EditStep::Delete {
                path,
                recursive,
                ignore_if_not_exists,
            } => {
                load_initial(
                    workspace,
                    buffers,
                    &known_map,
                    &path,
                    &mut loaded,
                    &mut expectations,
                    &mut entries,
                    &mut order,
                )?;
                let entry = entries.get(&path).expect("loaded entry");
                if !entry.exists {
                    if ignore_if_not_exists {
                        continue;
                    }
                    bail!("cannot delete {path}: entry does not exist");
                }
                ensure!(
                    !entry.dirty_before,
                    "save or discard drafts before deleting {path}"
                );
                buffers.ensure_no_drafts_under(workspace, &path)?;
                if entry.is_dir {
                    ensure!(
                        recursive,
                        "cannot delete directory {path} without recursive option"
                    );
                }
                dirty_cache_paths.insert(path.clone());
                let entry_mut = entries.get_mut(&path).expect("loaded entry");
                entry_mut.exists = false;
                entry_mut.is_dir = false;
                entry_mut.text.clear();
                if entry_mut.kind == WorkspaceEditKind::Rename {
                    let mut archived = entry_mut.clone();
                    archived.exists = false;
                    completed_renames.push(archived);
                }
                entry_mut.kind = WorkspaceEditKind::Delete;
                disk_ops.push(DiskOp::Delete { path, recursive });
            }
            EditStep::TextEdits {
                path,
                uri,
                version,
                edits,
            } => {
                if let Some(expected_lsp_version) = version {
                    let &(synced_rev, current_lsp_version) = lsp_documents
                        .get(&uri)
                        .with_context(|| {
                            format!("workspace edit version specified for unopened document {path}")
                        })?;
                    ensure!(
                        current_lsp_version == expected_lsp_version,
                        "stale language server document version for {path}"
                    );
                    if let Some(inspected) = buffers.inspect_for_edit(workspace, &path)? {
                        ensure!(
                            inspected.revision == synced_rev,
                            "buffer revision changed after language server edit for {path}"
                        );
                    }
                }
                load_initial(
                    workspace,
                    buffers,
                    &known_map,
                    &path,
                    &mut loaded,
                    &mut expectations,
                    &mut entries,
                    &mut order,
                )?;
                let entry = entries.get_mut(&path).expect("loaded entry");
                ensure!(entry.exists && !entry.is_dir, "cannot edit missing file {path}");
                let (next_text, count) = apply_text_edits(&entry.text, &edits)
                    .with_context(|| format!("apply edits to {path}"))?;
                entry.text = next_text.clone();
                entry.edit_count = entry.edit_count.saturating_add(count);
                entry.edited_text = true;
                if !entry.open_buffer {
                    dirty_cache_paths.insert(path.clone());
                    disk_ops.push(DiskOp::Write {
                        path,
                        text: next_text,
                    });
                }
            }
        }
    }

    let mut previews = Vec::new();
    let mut applied_files = Vec::new();
    let mut buffer_mutations = Vec::new();
    let mut handled_buffer_paths = HashSet::new();

    // Track renames whose source was originally open cleanly so editor tabs move cleanly.
    let initial_open: HashSet<String> = expectations
        .iter()
        .filter_map(|exp| match exp {
            InitialExpectation::OpenBuffer { path, .. } => Some(path.clone()),
            _ => None,
        })
        .collect();

    for path in &order {
        let Some(entry) = entries.get(path) else {
            continue;
        };
        if entry.initial_path.is_none()
            && entry.initial_exists == entry.exists
            && entry.initial_text == entry.text
        {
            continue;
        }
        let preview = match entry.kind {
            WorkspaceEditKind::Rename => {
                let old_path = entry
                    .initial_path
                    .clone()
                    .unwrap_or_else(|| path.clone());
                if initial_open.contains(&old_path) {
                    handled_buffer_paths.insert(old_path.clone());
                    handled_buffer_paths.insert(path.clone());
                    buffer_mutations.push(BufferMutation::SyncRenamedOpen {
                        old_path: old_path.clone(),
                        new_path: path.clone(),
                    });
                    if entry.edited_text && entry.open_buffer {
                        buffer_mutations.push(BufferMutation::EditOpen {
                            path: path.clone(),
                            text: entry.text.clone(),
                        });
                    }
                }
                applied_files.push(path.clone());
                WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Rename,
                    path: old_path,
                    new_path: Some(path.clone()),
                    old_text: entry.initial_text.clone(),
                    new_text: entry.text.clone(),
                    old_exists: entry.initial_exists,
                    new_exists: entry.exists,
                    open_buffer: entry.open_buffer,
                    dirty_before: entry.dirty_before,
                    edit_count: entry.edit_count,
                }
            }
            WorkspaceEditKind::Create => {
                applied_files.push(path.clone());
                if initial_open.contains(path) {
                    handled_buffer_paths.insert(path.clone());
                    buffer_mutations.push(BufferMutation::RefreshDiskOpen { path: path.clone() });
                }
                WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Create,
                    path: path.clone(),
                    new_path: None,
                    old_text: String::new(),
                    new_text: entry.text.clone(),
                    old_exists: false,
                    new_exists: true,
                    open_buffer: false,
                    dirty_before: false,
                    edit_count: entry.edit_count,
                }
            }
            WorkspaceEditKind::Delete => {
                if !entry.initial_exists {
                    continue;
                }
                applied_files.push(path.clone());
                if initial_open.contains(path) {
                    handled_buffer_paths.insert(path.clone());
                    buffer_mutations.push(BufferMutation::SyncDeletedOpen { path: path.clone() });
                }
                WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Delete,
                    path: path.clone(),
                    new_path: None,
                    old_text: entry.initial_text.clone(),
                    new_text: String::new(),
                    old_exists: true,
                    new_exists: false,
                    open_buffer: entry.open_buffer,
                    dirty_before: entry.dirty_before,
                    edit_count: entry.edit_count,
                }
            }
            WorkspaceEditKind::Edit => {
                applied_files.push(path.clone());
                if entry.open_buffer {
                    handled_buffer_paths.insert(path.clone());
                    buffer_mutations.push(BufferMutation::EditOpen {
                        path: path.clone(),
                        text: entry.text.clone(),
                    });
                } else if initial_open.contains(path) {
                    handled_buffer_paths.insert(path.clone());
                    buffer_mutations.push(BufferMutation::RefreshDiskOpen { path: path.clone() });
                }
                WorkspaceEditFilePreview {
                    kind: WorkspaceEditKind::Edit,
                    path: path.clone(),
                    new_path: None,
                    old_text: entry.initial_text.clone(),
                    new_text: entry.text.clone(),
                    old_exists: entry.initial_exists,
                    new_exists: entry.exists,
                    open_buffer: entry.open_buffer,
                    dirty_before: entry.dirty_before,
                    edit_count: entry.edit_count,
                }
            }
        };
        previews.push(preview);
    }

    for path in dirty_cache_paths {
        if !handled_buffer_paths.contains(&path) {
            buffer_mutations.push(BufferMutation::InvalidateCleanCache { path });
        }
    }

    Ok(PreparedWorkspaceEdit {
        previews,
        pending: PendingWorkspaceEdit {
            created_at: Instant::now(),
            workspace_root: workspace.path().to_owned(),
            expectations,
            disk_ops,
            buffer_mutations,
            applied_files,
        },
    })
}

/// Validates workspace search-and-replace options, computes per-file diffs, and captures revision/disk expectations.
#[allow(clippy::too_many_arguments)]
pub fn prepare_workspace_replace(
    workspace: &Workspace,
    buffers: &Buffers,
    query: &str,
    replacement: &str,
    case_sensitive: bool,
    whole_word: bool,
    regex_mode: bool,
    include: &[String],
    exclude: &[String],
    respect_ignore: bool,
    files: Option<&[String]>,
    known_revisions: &[BufferRevision],
) -> Result<PreparedWorkspaceReplace> {
    const MAX_REPLACE_FILES: usize = 500;
    const MAX_REPLACE_BYTES: usize = 16 * 1024 * 1024;
    ensure!(!replacement.contains('\0'), "replacement must not contain NUL");
    let known_map = build_known_revisions(workspace, known_revisions)?;
    let matcher = crate::search::Matcher::new(query, case_sensitive, whole_word, regex_mode)?;
    let filter = crate::search::PathFilter::new(include, exclude)?;
    let snapshot = buffers.snapshot_workspace(workspace)?;
    let (candidates, mut truncated) = crate::search::collect_candidate_paths(
        workspace,
        &snapshot,
        &filter,
        respect_ignore,
        files,
    )?;

    let mut expectations = Vec::new();
    let mut disk_ops = Vec::new();
    let mut buffer_mutations = Vec::new();
    let mut previews = Vec::new();
    let mut applied_files = Vec::new();
    let mut total_matches = 0u32;
    let mut scanned_bytes = 0usize;

    for path in candidates {
        if previews.len() >= MAX_REPLACE_FILES || scanned_bytes >= MAX_REPLACE_BYTES {
            truncated = true;
            break;
        }
        let open_entry = snapshot.get(&path);
        let known_rev = known_map.get(&path).copied();
        let old_text = if let Some(buf) = open_entry {
            scanned_bytes += buf.text.len();
            buf.text.clone()
        } else {
            let Ok((maybe_text, count, incomplete)) =
                workspace.search_read(&path, MAX_REPLACE_BYTES.saturating_sub(scanned_bytes))
            else {
                continue;
            };
            scanned_bytes += count;
            if incomplete {
                truncated = true;
            }
            let Some(text) = maybe_text else {
                continue;
            };
            text
        };

        let (new_text, edit_count) = matcher.replace_text(&old_text, replacement);
        if edit_count == 0 || new_text == old_text {
            continue;
        }
        ensure!(
            new_text.len() <= BUFFER_LIMIT,
            "replaced text in {path} exceeds 1 MiB"
        );
        ensure!(
            !new_text.contains('\0'),
            "replacement produced NUL byte in {path}"
        );

        let use_open_buffer = known_rev.is_some() || open_entry.is_some_and(|buf| buf.dirty);
        let (open_buffer, dirty_before) = if use_open_buffer {
            let inspected = match open_entry {
                Some(_) => buffers.inspect_open_or_clean(workspace, &path)?,
                None => buffers.inspect_open_or_clean(workspace, &path)?,
            };
            ensure!(
                !inspected.conflict,
                "file {path} changed externally; reload or keep before replacing"
            );
            if let Some(expected) = known_rev {
                ensure!(
                    inspected.revision == expected,
                    "buffer revision changed for {path}; refresh before replacing"
                );
            }
            expectations.push(InitialExpectation::OpenBuffer {
                path: path.clone(),
                expected_revision: inspected.revision,
            });
            buffer_mutations.push(BufferMutation::EditOpen {
                path: path.clone(),
                text: new_text.clone(),
            });
            (true, inspected.dirty)
        } else {
            let WorkspaceEntrySnapshot::File { bytes, .. } =
                workspace.read_entry_snapshot(&path)?
            else {
                continue;
            };
            expectations.push(InitialExpectation::DiskFile {
                path: path.clone(),
                bytes,
            });
            disk_ops.push(DiskOp::Write {
                path: path.clone(),
                text: new_text.clone(),
            });
            buffer_mutations.push(BufferMutation::InvalidateCleanCache { path: path.clone() });
            (false, false)
        };

        total_matches = total_matches.saturating_add(edit_count);
        applied_files.push(path.clone());
        previews.push(WorkspaceEditFilePreview {
            kind: WorkspaceEditKind::Edit,
            path,
            new_path: None,
            old_text,
            new_text,
            old_exists: true,
            new_exists: true,
            open_buffer,
            dirty_before,
            edit_count,
        });
    }

    Ok(PreparedWorkspaceReplace {
        previews,
        pending: PendingWorkspaceEdit {
            created_at: Instant::now(),
            workspace_root: workspace.path().to_owned(),
            expectations,
            disk_ops,
            buffer_mutations,
            applied_files,
        },
        total_matches,
        truncated,
    })
}

impl PendingWorkspaceEdit {
    /// Restricts a pending edit proposal to the explicitly selected `files`.
    pub fn filter_paths(&mut self, workspace: &Workspace, files: &[String]) -> Result<()> {
        let mut selected = HashSet::new();
        for file in files {
            selected.insert(workspace.relative_entry(file)?);
        }
        self.expectations.retain(|exp| match exp {
            InitialExpectation::OpenBuffer { path, .. }
            | InitialExpectation::DiskAbsent { path }
            | InitialExpectation::DiskDirectory { path }
            | InitialExpectation::DiskFile { path, .. } => selected.contains(path),
        });
        self.disk_ops.retain(|op| match op {
            DiskOp::CreateEmpty { path } | DiskOp::Write { path, .. } | DiskOp::Delete { path, .. } => {
                selected.contains(path)
            }
            DiskOp::Rename { from, to, .. } => selected.contains(from) || selected.contains(to),
        });
        self.buffer_mutations.retain(|mut_op| match mut_op {
            BufferMutation::EditOpen { path, .. }
            | BufferMutation::SyncDeletedOpen { path }
            | BufferMutation::RefreshDiskOpen { path }
            | BufferMutation::InvalidateCleanCache { path } => selected.contains(path),
            BufferMutation::SyncRenamedOpen { old_path, new_path } => {
                selected.contains(old_path) || selected.contains(new_path)
            }
        });
        self.applied_files.retain(|path| selected.contains(path));
        ensure!(
            !self.applied_files.is_empty(),
            "select at least one file to replace"
        );
        Ok(())
    }
    /// Re-verifies every open buffer revision and disk snapshot under `buffers`, executes disk ops and buffer updates transactionally, and rolls back completely on failure.
    pub fn execute(
        self,
        workspace: &Workspace,
        buffers: &mut Buffers,
        known_revisions: &[BufferRevision],
    ) -> Result<(Vec<String>, Vec<WorkspaceEditBufferUpdate>)> {
        ensure!(
            workspace.path() == self.workspace_root,
            "workspace edit belongs to another workspace"
        );
        let apply_known = build_known_revisions(workspace, known_revisions)?;
        for (path, expected) in &apply_known {
            let current = buffers.inspect_open_or_clean(workspace, path)?;
            ensure!(
                !current.conflict,
                "file {path} changed externally; reload or keep before applying edit"
            );
            ensure!(
                current.revision == *expected,
                "buffer revision changed for {path}; refresh before applying edit"
            );
        }

        for expectation in &self.expectations {
            match expectation {
                InitialExpectation::OpenBuffer {
                    path,
                    expected_revision,
                } => {
                    if let Some(&apply_rev) = apply_known.get(path) {
                        ensure!(
                            apply_rev == *expected_revision,
                            "buffer revision changed for {path}; refresh before applying edit"
                        );
                    }
                    let current = buffers.inspect_open_or_clean(workspace, path)?;
                    ensure!(
                        !current.conflict,
                        "file {path} changed externally; reload or keep before applying edit"
                    );
                    ensure!(
                        current.revision == *expected_revision,
                        "buffer revision changed for {path}; refresh before applying edit"
                    );
                }
                InitialExpectation::DiskAbsent { path } => {
                    ensure!(
                        matches!(
                            workspace.read_entry_snapshot(path)?,
                            WorkspaceEntrySnapshot::Absent
                        ),
                        "file {path} changed on disk since preview; regenerate edit"
                    );
                }
                InitialExpectation::DiskDirectory { path } => {
                    ensure!(
                        matches!(
                            workspace.read_entry_snapshot(path)?,
                            WorkspaceEntrySnapshot::Directory
                        ),
                        "directory {path} changed on disk since preview; regenerate edit"
                    );
                }
                InitialExpectation::DiskFile { path, bytes } => {
                    let WorkspaceEntrySnapshot::File {
                        bytes: current_bytes,
                        ..
                    } = workspace.read_entry_snapshot(path)?
                    else {
                        bail!("file {path} changed on disk since preview; regenerate edit");
                    };
                    ensure!(
                        &current_bytes == bytes,
                        "file {path} modified on disk since preview; regenerate edit"
                    );
                }
            }
        }

        let mut undo_stack: Vec<DiskUndo> = Vec::new();
        for op in &self.disk_ops {
            if let Err(error) = run_disk_op(workspace, op, &mut undo_stack) {
                for undo in undo_stack.into_iter().rev() {
                    undo.rollback(workspace);
                }
                return Err(error);
            }
        }

        let updates = match buffers.apply_workspace_mutations(workspace, &self.buffer_mutations) {
            Ok(updates) => updates,
            Err(error) => {
                for undo in undo_stack.into_iter().rev() {
                    undo.rollback(workspace);
                }
                return Err(error);
            }
        };

        Ok((self.applied_files, updates))
    }
}

fn run_disk_op(workspace: &Workspace, op: &DiskOp, undo: &mut Vec<DiskUndo>) -> Result<()> {
    match op {
        DiskOp::CreateEmpty { path } => {
            let created_dirs = workspace.ensure_parent_dirs(path)?;
            if !created_dirs.is_empty() {
                undo.push(DiskUndo::RemoveEmptyDirs(created_dirs));
            }
            workspace.write_file_bytes(path, b"", true, None)?;
            undo.push(DiskUndo::RemoveCreatedFile(path.clone()));
            Ok(())
        }
        DiskOp::Write { path, text } => {
            match workspace.read_entry_snapshot(path)? {
                WorkspaceEntrySnapshot::File {
                    bytes, permissions, ..
                } => {
                    workspace.write_file_bytes(path, text.as_bytes(), false, None)?;
                    undo.push(DiskUndo::RestoreFile {
                        path: path.clone(),
                        bytes,
                        permissions,
                    });
                }
                WorkspaceEntrySnapshot::Absent => {
                    let created_dirs = workspace.ensure_parent_dirs(path)?;
                    if !created_dirs.is_empty() {
                        undo.push(DiskUndo::RemoveEmptyDirs(created_dirs));
                    }
                    workspace.write_file_bytes(path, text.as_bytes(), false, None)?;
                    undo.push(DiskUndo::RemoveCreatedFile(path.clone()));
                }
                WorkspaceEntrySnapshot::Directory => {
                    bail!("cannot write text over directory {path}");
                }
            }
            Ok(())
        }
        DiskOp::Rename {
            from,
            to,
            overwrite,
        } => {
            let overwritten = if *overwrite {
                match workspace.read_entry_snapshot(to)? {
                    WorkspaceEntrySnapshot::File {
                        bytes, permissions, ..
                    } => Some((to.clone(), bytes, permissions)),
                    WorkspaceEntrySnapshot::Absent => None,
                    WorkspaceEntrySnapshot::Directory => {
                        bail!("cannot overwrite directory {to}");
                    }
                }
            } else {
                None
            };
            let created_dirs = workspace.ensure_parent_dirs(to)?;
            if let Err(error) = workspace.rename_entry_overwrite(from, to, *overwrite) {
                for dir in created_dirs.into_iter().rev() {
                    workspace.remove_dir_if_empty(&dir);
                }
                return Err(error);
            }
            undo.push(DiskUndo::RestoreRename {
                from: from.clone(),
                to: to.clone(),
                overwritten,
                created_dirs,
            });
            Ok(())
        }
        DiskOp::Delete { path, recursive } => match workspace.read_entry_snapshot(path)? {
            WorkspaceEntrySnapshot::File {
                bytes, permissions, ..
            } => {
                workspace.delete_entry(path)?;
                undo.push(DiskUndo::RestoreFile {
                    path: path.clone(),
                    bytes,
                    permissions,
                });
                Ok(())
            }
            WorkspaceEntrySnapshot::Directory => {
                ensure!(
                    *recursive,
                    "cannot delete directory {path} without recursive option"
                );
                let backup = workspace.backup_dir_tree(path, MAX_DIR_ROLLBACK_BYTES)?;
                workspace.delete_entry(path)?;
                undo.push(DiskUndo::RestoreDirTree(backup));
                Ok(())
            }
            WorkspaceEntrySnapshot::Absent => {
                bail!("cannot delete missing entry {path}")
            }
        },
    }
}

fn build_known_revisions(
    workspace: &Workspace,
    known_revisions: &[BufferRevision],
) -> Result<HashMap<String, u64>> {
    let mut map = HashMap::new();
    for item in known_revisions {
        let normalized = workspace.relative_entry(&item.path)?;
        if let Some(prev) = map.insert(normalized.clone(), item.revision) {
            ensure!(
                prev == item.revision,
                "conflicting buffer revision entries for {normalized}"
            );
        }
    }
    Ok(map)
}

#[allow(clippy::too_many_arguments)]
fn load_initial(
    workspace: &Workspace,
    buffers: &Buffers,
    known_map: &HashMap<String, u64>,
    path: &str,
    loaded: &mut HashSet<String>,
    expectations: &mut Vec<InitialExpectation>,
    entries: &mut HashMap<String, VirtualEntry>,
    order: &mut Vec<String>,
) -> Result<()> {
    if !loaded.insert(path.to_owned()) {
        return Ok(());
    }
    order.push(path.to_owned());

    let known_rev = known_map.get(path).copied();
    let active_draft = buffers.inspect_for_edit(workspace, path)?;
    let use_open_buffer = known_rev.is_some() || active_draft.as_ref().is_some_and(|d| d.dirty);

    if use_open_buffer {
        let inspected: BufferInspect = match active_draft {
            Some(found) => found,
            None => buffers.inspect_open_or_clean(workspace, path)?,
        };
        ensure!(
            !inspected.conflict,
            "file {path} changed externally; reload or keep before applying edit"
        );
        if let Some(expected) = known_rev {
            ensure!(
                inspected.revision == expected,
                "buffer revision changed for {path}; refresh before applying edit"
            );
        }
        expectations.push(InitialExpectation::OpenBuffer {
            path: path.to_owned(),
            expected_revision: inspected.revision,
        });
        let exists = inspected.exists_on_disk || inspected.dirty;
        entries.insert(
            path.to_owned(),
            VirtualEntry {
                kind: WorkspaceEditKind::Edit,
                initial_path: None,
                initial_exists: exists,
                initial_text: inspected.text.clone(),
                exists,
                is_dir: false,
                text: inspected.text,
                open_buffer: true,
                dirty_before: inspected.dirty,
                edited_text: false,
                edit_count: 0,
            },
        );
        return Ok(());
    }

    match workspace.read_entry_snapshot(path)? {
        WorkspaceEntrySnapshot::Absent => {
            expectations.push(InitialExpectation::DiskAbsent {
                path: path.to_owned(),
            });
            entries.insert(
                path.to_owned(),
                VirtualEntry {
                    kind: WorkspaceEditKind::Edit,
                    initial_path: None,
                    initial_exists: false,
                    initial_text: String::new(),
                    exists: false,
                    is_dir: false,
                    text: String::new(),
                    open_buffer: false,
                    dirty_before: false,
                    edited_text: false,
                    edit_count: 0,
                },
            );
        }
        WorkspaceEntrySnapshot::Directory => {
            expectations.push(InitialExpectation::DiskDirectory {
                path: path.to_owned(),
            });
            entries.insert(
                path.to_owned(),
                VirtualEntry {
                    kind: WorkspaceEditKind::Edit,
                    initial_path: None,
                    initial_exists: true,
                    initial_text: String::new(),
                    exists: true,
                    is_dir: true,
                    text: String::new(),
                    open_buffer: false,
                    dirty_before: false,
                    edited_text: false,
                    edit_count: 0,
                },
            );
        }
        WorkspaceEntrySnapshot::File { bytes, text, .. } => {
            expectations.push(InitialExpectation::DiskFile {
                path: path.to_owned(),
                bytes,
            });
            entries.insert(
                path.to_owned(),
                VirtualEntry {
                    kind: WorkspaceEditKind::Edit,
                    initial_path: None,
                    initial_exists: true,
                    initial_text: text.clone(),
                    exists: true,
                    is_dir: false,
                    text,
                    open_buffer: false,
                    dirty_before: false,
                    edited_text: false,
                    edit_count: 0,
                },
            );
        }
    }
    Ok(())
}

fn resolve_edit_uri(workspace: &Workspace, uri: &str) -> Result<String> {
    let raw = decode_file_uri(uri)?;
    workspace.resolve_edit_path(&raw)
}

fn parse_edit_steps(workspace: &Workspace, edit: &Value) -> Result<Vec<EditStep>> {
    let obj = edit
        .as_object()
        .context("workspace edit must be a JSON object")?;
    let mut steps = Vec::new();
    let doc_changes = obj.get("documentChanges").filter(|v| !v.is_null());
    let changes = obj.get("changes").filter(|v| !v.is_null());

    if let Some(doc_changes) = doc_changes {
        if let Some(changes_obj) = changes.and_then(Value::as_object) {
            ensure!(
                changes_obj.is_empty(),
                "workspace edit cannot specify both documentChanges and non-empty changes"
            );
        }
        let items = doc_changes
            .as_array()
            .context("workspace edit documentChanges must be an array")?;
        ensure!(
            items.len() <= MAX_EDIT_STEPS,
            "workspace edit contains too many document change steps"
        );
        for item in items {
            if let Some(kind) = item.get("kind").and_then(Value::as_str) {
                let options = item.get("options").and_then(Value::as_object);
                let bool_opt = |key: &str| {
                    options
                        .and_then(|map| map.get(key))
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                };
                match kind {
                    "create" => {
                        let uri = item
                            .get("uri")
                            .and_then(Value::as_str)
                            .context("CreateFile missing uri")?;
                        steps.push(EditStep::Create {
                            path: resolve_edit_uri(workspace, uri)?,
                            overwrite: bool_opt("overwrite"),
                            ignore_if_exists: bool_opt("ignoreIfExists"),
                        });
                    }
                    "rename" => {
                        let old_uri = item
                            .get("oldUri")
                            .and_then(Value::as_str)
                            .context("RenameFile missing oldUri")?;
                        let new_uri = item
                            .get("newUri")
                            .and_then(Value::as_str)
                            .context("RenameFile missing newUri")?;
                        steps.push(EditStep::Rename {
                            old_path: resolve_edit_uri(workspace, old_uri)?,
                            new_path: resolve_edit_uri(workspace, new_uri)?,
                            overwrite: bool_opt("overwrite"),
                            ignore_if_exists: bool_opt("ignoreIfExists"),
                        });
                    }
                    "delete" => {
                        let uri = item
                            .get("uri")
                            .and_then(Value::as_str)
                            .context("DeleteFile missing uri")?;
                        steps.push(EditStep::Delete {
                            path: resolve_edit_uri(workspace, uri)?,
                            recursive: bool_opt("recursive"),
                            ignore_if_not_exists: bool_opt("ignoreIfNotExists"),
                        });
                    }
                    other => bail!("unsupported workspace edit resource operation: {other}"),
                }
            } else {
                let td = item
                    .get("textDocument")
                    .and_then(Value::as_object)
                    .context("TextDocumentEdit missing textDocument")?;
                let uri = td
                    .get("uri")
                    .and_then(Value::as_str)
                    .context("TextDocumentEdit missing textDocument.uri")?;
                let version = match td.get("version") {
                    None | Some(Value::Null) => None,
                    Some(v) => Some(
                        v.as_i64()
                            .context("TextDocumentEdit textDocument.version must be an integer")?,
                    ),
                };
                let edits_val = item
                    .get("edits")
                    .and_then(Value::as_array)
                    .context("TextDocumentEdit missing edits array")?;
                steps.push(EditStep::TextEdits {
                    path: resolve_edit_uri(workspace, uri)?,
                    uri: uri.to_owned(),
                    version,
                    edits: parse_text_edits(edits_val)?,
                });
            }
        }
        return Ok(steps);
    }

    if let Some(changes) = changes {
        let map = changes
            .as_object()
            .context("workspace edit changes must be an object")?;
        ensure!(
            map.len() <= MAX_EDIT_STEPS,
            "workspace edit touches too many files"
        );
        let mut uris: Vec<&String> = map.keys().collect();
        uris.sort();
        for uri in uris {
            let edits_val = map[uri]
                .as_array()
                .with_context(|| format!("changes[{uri}] must be an array"))?;
            steps.push(EditStep::TextEdits {
                path: resolve_edit_uri(workspace, uri)?,
                uri: uri.to_owned(),
                version: None,
                edits: parse_text_edits(edits_val)?,
            });
        }
    }

    Ok(steps)
}

fn parse_text_edits(raw: &[Value]) -> Result<Vec<TextEditSpec>> {
    let mut specs = Vec::with_capacity(raw.len());
    for item in raw {
        let range = item
            .get("range")
            .and_then(Value::as_object)
            .context("TextEdit missing range")?;
        let start = range
            .get("start")
            .and_then(Value::as_object)
            .context("TextEdit range missing start")?;
        let end = range
            .get("end")
            .and_then(Value::as_object)
            .context("TextEdit range missing end")?;
        let start_line = parse_u32(start.get("line"), "start.line")?;
        let start_char = parse_u32(start.get("character"), "start.character")?;
        let end_line = parse_u32(end.get("line"), "end.line")?;
        let end_char = parse_u32(end.get("character"), "end.character")?;
        let new_text = item
            .get("newText")
            .and_then(Value::as_str)
            .context("TextEdit missing newText")?;
        ensure!(
            !new_text.contains('\0'),
            "TextEdit replacement cannot contain NUL bytes"
        );
        specs.push(TextEditSpec {
            start_line,
            start_char,
            end_line,
            end_char,
            new_text: new_text.to_owned(),
        });
    }
    Ok(specs)
}

fn parse_u32(value: Option<&Value>, label: &str) -> Result<u32> {
    let raw = value
        .and_then(Value::as_u64)
        .with_context(|| format!("invalid {label}"))?;
    u32::try_from(raw).with_context(|| format!("{label} exceeds u32 range"))
}

fn apply_text_edits(text: &str, specs: &[TextEditSpec]) -> Result<(String, u32)> {
    if specs.is_empty() {
        return Ok((text.to_owned(), 0));
    }
    let mut line_starts = vec![0usize];
    for (idx, byte) in text.bytes().enumerate() {
        if byte == b'\n' {
            line_starts.push(idx + 1);
        }
    }

    struct ResolvedEdit<'a> {
        start: usize,
        end: usize,
        order: usize,
        new_text: &'a str,
    }

    let mut resolved = Vec::with_capacity(specs.len());
    for (order, spec) in specs.iter().enumerate() {
        let start = utf16_pos_to_byte(text, &line_starts, spec.start_line, spec.start_char)?;
        let end = utf16_pos_to_byte(text, &line_starts, spec.end_line, spec.end_char)?;
        ensure!(start <= end, "TextEdit range start is after end");
        resolved.push(ResolvedEdit {
            start,
            end,
            order,
            new_text: &spec.new_text,
        });
    }
    resolved.sort_by_key(|edit| (edit.start, edit.end, edit.order));
    for pair in resolved.windows(2) {
        ensure!(
            pair[1].start >= pair[0].end,
            "workspace edit contains overlapping text edits"
        );
    }

    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for edit in &resolved {
        out.push_str(&text[cursor..edit.start]);
        out.push_str(edit.new_text);
        cursor = edit.end;
    }
    out.push_str(&text[cursor..]);
    ensure!(out.len() <= BUFFER_LIMIT, "edited buffer exceeds 1 MiB");
    ensure!(!out.contains('\0'), "edited buffer contains NUL byte");
    let count = u32::try_from(resolved.len()).unwrap_or(u32::MAX);
    Ok((out, count))
}

fn utf16_pos_to_byte(
    text: &str,
    line_starts: &[usize],
    line: u32,
    character: u32,
) -> Result<usize> {
    let line_idx = line as usize;
    ensure!(
        line_idx < line_starts.len(),
        "edit position line {line} out of bounds"
    );
    let line_start = line_starts[line_idx];
    let line_end = if line_idx + 1 < line_starts.len() {
        line_starts[line_idx + 1] - 1
    } else {
        text.len()
    };
    let slice = &text[line_start..line_end];
    let target = character as usize;
    let mut utf16 = 0usize;
    for (byte_offset, ch) in slice.char_indices() {
        if utf16 == target {
            return Ok(line_start + byte_offset);
        }
        let next = utf16 + ch.len_utf16();
        ensure!(
            next <= target,
            "edit character {character} falls inside a UTF-16 surrogate pair"
        );
        utf16 = next;
    }
    if utf16 == target {
        return Ok(line_end);
    }
    Err(anyhow!(
        "edit position ({line}, {character}) exceeds line length"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_edits_support_inserts_and_rollback_checks() {
        let src = "😀 hello\nworld\n";
        let line0 = vec![0usize, "😀 hello\n".len(), src.len()];
        // '😀' is 2 UTF-16 units; character 3 is after "😀 ".
        let pos = utf16_pos_to_byte(src, &line0, 0, 3).unwrap();
        assert_eq!(&src[pos..], "hello\nworld\n");
        let (out, count) = apply_text_edits(
            src,
            &[
                TextEditSpec {
                    start_line: 0,
                    start_char: 3,
                    end_line: 0,
                    end_char: 8,
                    new_text: "hi".into(),
                },
                TextEditSpec {
                    start_line: 1,
                    start_char: 0,
                    end_line: 1,
                    end_char: 5,
                    new_text: "earth".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(count, 2);
        assert_eq!(out, "😀 hi\nearth\n");
        assert!(utf16_pos_to_byte(src, &line0, 0, 1).is_err());
    }
}
