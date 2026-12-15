use crate::{
    buffer::Buffers,
    shell::{ConfigState, Shell},
    workspace::Workspace,
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{Listing, Request, Response, VERSION, local, read_frame, write_frame};
use rustix::fs::{FlockOperation, OFlags};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use std::{env, thread};

struct ServerState {
    started_at: Instant,
    active_sessions: AtomicUsize,
    next_connection: AtomicU64,
    socket_path: PathBuf,
    commands: Mutex<crate::commands::CommandQueue>,
    ptys: Mutex<crate::pty::Sessions>,
    searches: crate::search::SearchRegistry,
    memory: Arc<crate::memory::MemoryMonitor>,
    pages: crate::page::PageJournal,
    lsp: crate::lsp::Pool,
}

impl ServerState {
    fn ptys(&self) -> Result<std::sync::MutexGuard<'_, crate::pty::Sessions>> {
        self.ptys
            .lock()
            .map_err(|_| anyhow!("workspace PTY state unavailable"))
    }

    fn commands(&self) -> Result<std::sync::MutexGuard<'_, crate::commands::CommandQueue>> {
        self.commands
            .lock()
            .map_err(|_| anyhow!("client command queue unavailable"))
    }
}

struct SessionGuard<'a>(&'a AtomicUsize);

impl Drop for SessionGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

pub fn listen() -> Result<()> {
    let dir = local::runtime_dir()?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(dir.join("outpostd.lock"))?;
    match rustix::fs::flock(&lock, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => {}
        Err(rustix::io::Errno::WOULDBLOCK) => return Ok(()),
        Err(error) => return Err(error.into()),
    }

    let config = Arc::new(Mutex::new(ConfigState::load()?));
    let buffers = Arc::new(Mutex::new(Buffers::new()?));
    if let Err(error) = crate::cli::install_shim(&dir) {
        eprintln!("outpost command for terminals unavailable: {error:#}");
    }
    let path = dir.join("outpostd.sock");
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_socket() => fs::remove_file(&path)?,
        Ok(_) => bail!("refusing to replace {}", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let listener = UnixListener::bind(&path).with_context(|| format!("bind {}", path.display()))?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let state = Arc::new(ServerState {
        started_at: Instant::now(),
        active_sessions: AtomicUsize::new(0),
        next_connection: AtomicU64::new(1),
        socket_path: path,
        commands: Mutex::new(crate::commands::CommandQueue::new()),
        ptys: Mutex::new(crate::pty::Sessions::new()),
        searches: crate::search::SearchRegistry::default(),
        memory: crate::memory::MemoryMonitor::start(dir.join("memory.log")),
        pages: crate::page::PageJournal::open()?,
        lsp: crate::lsp::Pool::default(),
    });
    for connection in listener.incoming() {
        let stream = connection?;
        let config = Arc::clone(&config);
        let buffers = Arc::clone(&buffers);
        let state = Arc::clone(&state);
        thread::spawn(move || {
            if let Err(error) = serve(&stream, &stream, &config, &buffers, &state) {
                eprintln!("client disconnected: {error:#}");
            }
        });
    }
    Ok(())
}

pub fn stdio() -> Result<()> {
    let mut socket = local::connect_or_start(env::current_exe()?.as_os_str())?;
    let mut writer = socket.try_clone()?;
    thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut writer);
        let _ = writer.shutdown(Shutdown::Write);
    });

    // Binary frames may contain no newlines, so flush each copy to stdout.
    let mut stdout = io::stdout().lock();
    let mut buffer = [0; 16384];
    loop {
        let size = socket.read(&mut buffer)?;
        if size == 0 {
            return Ok(());
        }
        stdout.write_all(&buffer[..size])?;
        stdout.flush()?;
    }
}

fn serve(
    mut input: impl Read,
    mut output: impl Write + Send,
    config: &Mutex<ConfigState>,
    buffers: &Mutex<Buffers>,
    state: &ServerState,
) -> Result<()> {
    let Some(hello) = read_frame(&mut input)? else {
        return Ok(());
    };
    if let Request::Hello { version } = hello {
        write_frame(&mut output, &Response::Hello { version: VERSION })?;
        if version != VERSION {
            return Ok(());
        }
    } else {
        write_frame(
            &mut output,
            &Response::Error {
                message: "hello is required".into(),
            },
        )?;
        return Ok(());
    }

    state.active_sessions.fetch_add(1, Ordering::Relaxed);
    let _guard = SessionGuard(&state.active_sessions);
    let mut session = Session {
        connection_id: state.next_connection.fetch_add(1, Ordering::Relaxed),
        ..Session::default()
    };
    while let Some(request) = read_frame(&mut input)? {
        if matches!(request, Request::StreamSubscribe) {
            let Some(workspace) = session.workspace.as_ref() else {
                write_frame(
                    &mut output,
                    &Response::Error {
                        message: "open a workspace before subscribing to events".into(),
                    },
                )?;
                continue;
            };
            return crate::stream::run(
                input,
                output,
                crate::stream::Shared {
                    workspace,
                    ptys: &state.ptys,
                    commands: &state.commands,
                    connection_id: session.connection_id,
                },
            );
        }
        let stop = matches!(request, Request::DaemonStop);
        let response = match session.request(request, config, buffers, state) {
            Ok(response) => response,
            Err(error) => Response::Error {
                message: format!("{error:#}"),
            },
        };
        write_frame(&mut output, &response)?;
        if stop && matches!(response, Response::Ok) {
            output.flush()?;
            let _ = fs::remove_file(&state.socket_path);
            state.memory.write_summary();
            std::process::exit(0);
        }
    }
    Ok(())
}

#[derive(Default)]
struct Session {
    connection_id: u64,
    workspace: Option<Workspace>,
    shells: HashMap<u32, Shell>,
    next_id: u32,
    lsp: Option<Arc<Mutex<crate::lsp::Servers>>>,
    proposals: crate::workspace_edit::Proposals,
}

fn read_lsp_config(config: &Mutex<ConfigState>) -> Result<crate::lsp::Config> {
    Ok(config
        .lock()
        .map_err(|_| anyhow!("daemon configuration unavailable"))?
        .config()
        .lsp
        .clone())
}

fn checked_lsp_document(
    workspace: &Workspace,
    buffers: &Mutex<Buffers>,
    config: &Mutex<ConfigState>,
    path: &str,
    revision: u64,
) -> Result<(String, String, crate::lsp::Config)> {
    ensure!(
        !crate::buffer::is_untitled(path),
        "language features require a saved workspace path"
    );
    let snapshot = buffers
        .lock()
        .map_err(|_| anyhow!("buffer state unavailable"))?
        .open(workspace, path)?;
    let Response::Buffer {
        path,
        text,
        revision: current,
        ..
    } = snapshot
    else {
        unreachable!("buffer open always returns a snapshot")
    };
    ensure!(current == revision, "stale language request revision");
    Ok((path, text, read_lsp_config(config)?))
}

fn workspace_trust_response(workspace: &crate::workspace::Workspace) -> Result<Response> {
    let choice = crate::trust::choice_for(workspace.path());
    let report = crate::trust::detect(workspace.path());
    Ok(Response::WorkspaceTrust {
        choice,
        environment: report.kind.to_owned(),
        environment_path: report.path.as_ref().map(|path| path.display().to_string()),
        applied: choice == outpost_protocol::TrustChoice::Trusted && report.applicable,
    })
}

fn page_response(
    path: String,
    page: crate::workspace::FilePage,
    journal: Option<crate::page::PageRecord>,
) -> Response {
    Response::FilePage {
        path,
        offset: page.offset,
        next_offset: page.next_offset,
        eof: page.eof,
        text: page.text,
        size: page.size,
        mtime_secs: page.mtime_secs,
        mtime_nanos: page.mtime_nanos,
        journal: journal.map(|record| outpost_protocol::PageJournalEntry {
            offset: record.offset,
            end: record.end,
            text: record.text,
            size: record.size,
            mtime_secs: record.mtime_secs,
            mtime_nanos: record.mtime_nanos,
        }),
    }
}

fn terminal_environment(workspace: &crate::workspace::Workspace) -> Result<Vec<(String, String)>> {
    let choice = crate::trust::choice_for(workspace.path());
    if choice == outpost_protocol::TrustChoice::Blocked {
        bail!("workspace is blocked");
    }
    Ok(crate::trust::terminal_env(workspace.path(), choice))
}

impl Session {
    fn workspace(&self) -> Result<&Workspace> {
        self.workspace.as_ref().context("open a workspace first")
    }

    /// The language servers this connection's workspace shares with every
    /// other connection that has the same workspace open.
    fn lsp(&self) -> Result<std::sync::MutexGuard<'_, crate::lsp::Servers>> {
        self.lsp
            .as_ref()
            .context("open a workspace first")?
            .lock()
            .map_err(|_| anyhow!("language server state unavailable"))
    }

    fn shell(&mut self, id: u32) -> Result<&mut Shell> {
        self.shells
            .get_mut(&id)
            .with_context(|| format!("unknown terminal {id}"))
    }

    fn request(
        &mut self,
        request: Request,
        config: &Mutex<ConfigState>,
        buffers: &Mutex<Buffers>,
        state: &ServerState,
    ) -> Result<Response> {
        Ok(match request {
            Request::Hello { .. } => bail!("hello is only allowed at connection start"),
            Request::Open { path } => {
                ensure!(
                    self.shells.is_empty(),
                    "close the terminals before changing workspace"
                );
                let workspace = Workspace::open(&path)?;
                let root = workspace
                    .path()
                    .to_str()
                    .context("workspace path must be UTF-8")?
                    .to_owned();
                self.lsp = Some(state.lsp.get(workspace.path()));
                self.workspace = Some(workspace);
                Response::Opened { root }
            }
            Request::List { path } => Response::Listed {
                entries: self.workspace()?.list(&path)?,
            },
            Request::ListMany { paths } => {
                let workspace = self.workspace()?;
                Response::ListedMany {
                    listings: paths
                        .into_iter()
                        .map(|path| match workspace.list(&path) {
                            Ok(entries) => Listing {
                                path,
                                entries: Some(entries),
                                error: None,
                            },
                            Err(error) => Listing {
                                path,
                                entries: None,
                                error: Some(format!("{error:#}")),
                            },
                        })
                        .collect(),
                }
            }
            Request::Read { path } => Response::File {
                text: self.workspace()?.read(&path)?,
            },
            Request::ExplorerRename {
                from,
                to,
                overwrite,
            } => {
                let workspace = self.workspace()?;
                let mut buffers = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                if overwrite {
                    buffers.discard_under(workspace, &to)?;
                } else {
                    buffers.ensure_no_drafts_under(workspace, &to)?;
                }
                if workspace.rename_entry_overwrite(&from, &to, overwrite)? {
                    buffers.relocate(workspace, &from, &to)?;
                }
                Response::Ok
            }
            Request::ExplorerDelete { path } => {
                let workspace = self.workspace()?;
                let mut buffers = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                buffers.ensure_no_drafts_under(workspace, &path)?;
                workspace.delete_entry(&path)?;
                buffers.forget_under(workspace, &path)?;
                Response::Ok
            }
            Request::ExplorerCreate { path, directory } => {
                self.workspace()?.create_entry(&path, directory)?;
                Response::Ok
            }
            Request::DaemonStatus => Response::DaemonStatus {
                pid: std::process::id(),
                version: env!("CARGO_PKG_VERSION").into(),
                protocol_version: VERSION,
                uptime_secs: state.started_at.elapsed().as_secs(),
                active_sessions: state.active_sessions.load(Ordering::Relaxed) as u32,
                config_path: config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .path(),
            },
            Request::DaemonStop => Response::Ok,
            Request::DaemonConfig => {
                let config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::DaemonConfigUpdate { json } => {
                let mut config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                config.update(json)?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::DaemonReload => {
                let mut config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?;
                config.reload()?;
                Response::DaemonConfig {
                    path: config.path(),
                    json: config.json().to_owned(),
                }
            }
            Request::WorkspaceConfig => {
                let workspace = self.workspace()?;
                Response::WorkspaceConfig {
                    path: workspace.workspace_config_path(),
                    json: workspace.read_workspace_config()?,
                }
            }
            Request::WorkspaceTrust => workspace_trust_response(self.workspace()?)?,
            Request::WorkspaceTrustSet { choice } => {
                let root = self.workspace()?.path().to_owned();
                crate::trust::set_choice(&root, choice)?;
                if choice != outpost_protocol::TrustChoice::Trusted {
                    *self.lsp()? = crate::lsp::Servers::default();
                }
                workspace_trust_response(self.workspace()?)?
            }
            Request::WorkspaceConfigUpdate { json } => {
                let workspace = self.workspace()?;
                Response::WorkspaceConfig {
                    path: workspace.workspace_config_path(),
                    json: workspace.write_workspace_config(&json)?,
                }
            }
            Request::GitStatus => {
                let status = crate::git::status(self.workspace()?)?;
                Response::GitStatus {
                    repo: status.repo,
                    branch: status.branch,
                    entries: status.entries,
                }
            }
            Request::GitDiff { path } => {
                let diff = crate::git::diff(self.workspace()?, &path)?;
                Response::GitDiff {
                    path: diff.path,
                    old_text: diff.old_text,
                    new_text: diff.new_text,
                    old_exists: diff.old_exists,
                    new_exists: diff.new_exists,
                    binary: diff.binary,
                    truncated: diff.truncated,
                }
            }
            Request::GitStage { path } => {
                crate::git::stage(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitUnstage { path } => {
                crate::git::unstage(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitRevert { path } => {
                crate::git::revert(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitRemoveUntracked { path } => {
                crate::git::remove_untracked(self.workspace()?, &path)?;
                Response::Ok
            }
            Request::GitCommit { message } => {
                crate::git::commit(self.workspace()?, &message)?;
                Response::Ok
            }
            Request::GitPull => Response::GitOp {
                summary: crate::git::pull(self.workspace()?)?,
            },
            Request::GitPush => Response::GitOp {
                summary: crate::git::push(self.workspace()?)?,
            },
            Request::GitWorktreeList => Response::GitWorktrees {
                worktrees: crate::worktree::list(self.workspace()?)?,
            },
            Request::GitWorktreeAdd {
                path,
                branch,
                create_branch,
                base,
            } => Response::GitWorktrees {
                worktrees: crate::worktree::add(
                    self.workspace()?,
                    &path,
                    &branch,
                    create_branch,
                    base.as_deref(),
                )?,
            },
            Request::GitWorktreeRemove { path } => Response::GitWorktrees {
                worktrees: crate::worktree::remove(self.workspace()?, &path)?,
            },
            Request::GitLog { path, limit } => {
                let (entries, has_more) =
                    crate::git::log(self.workspace()?, path.as_deref(), limit)?;
                Response::GitLog { entries, has_more }
            }
            Request::GitGraph { limit, skip } => {
                let limit = usize::from(limit.unwrap_or(200).clamp(1, 500));
                let skip = usize::try_from(skip.unwrap_or(0)).unwrap_or(usize::MAX);
                let (rows, has_more) = crate::git::graph(self.workspace()?.path(), limit, skip)?;
                Response::GitGraph { rows, has_more }
            }
            Request::GitCommitShow { rev } => {
                let (commit, message, files) = crate::git::commit_show(self.workspace()?, &rev)?;
                Response::GitCommitDetails {
                    commit,
                    message,
                    files,
                }
            }
            Request::GitDiffBetween {
                path,
                base,
                target,
                context_path,
            } => {
                let diff = crate::git::diff_between(
                    self.workspace()?,
                    &path,
                    base,
                    target,
                    context_path.as_deref(),
                )?;
                Response::GitDiff {
                    path: diff.path,
                    old_text: diff.old_text,
                    new_text: diff.new_text,
                    old_exists: diff.old_exists,
                    new_exists: diff.new_exists,
                    binary: diff.binary,
                    truncated: diff.truncated,
                }
            }
            Request::GitApplyHunk {
                path,
                patch,
                action,
            } => {
                crate::git::apply_hunk(self.workspace()?, &path, &patch, action)?;
                Response::Ok
            }
            Request::GitConflictStages { path } => {
                let stages = crate::git::conflict_stages(self.workspace()?, &path)?;
                Response::GitConflictContents {
                    path: stages.path,
                    conflicted: stages.conflicted,
                    base: stages.base,
                    current: stages.current,
                    incoming: stages.incoming,
                    binary: stages.binary,
                    truncated: stages.truncated,
                }
            }
            Request::QuickOpen { query, limit } => {
                crate::search::quick_open(self.workspace()?, &query, limit)?
            }
            Request::WorkspaceSearch { query, limit } => {
                crate::search::workspace_search(self.workspace()?, &query, limit)?
            }
            Request::WorkspaceSearchQuery {
                search_id,
                query,
                limit,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
            } => {
                let workspace = self.workspace()?;
                let snapshot = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?
                    .snapshot_workspace(workspace)?;
                crate::search::workspace_search_query(
                    workspace,
                    &state.searches,
                    &snapshot,
                    search_id,
                    crate::search::SearchOptions {
                        query: &query,
                        case_sensitive,
                        whole_word,
                        regex,
                        include: &include,
                        exclude: &exclude,
                        respect_ignore,
                    },
                    limit,
                )?
            }
            Request::WorkspaceSearchCancel { search_id } => {
                state.searches.cancel(&search_id)?;
                Response::Ok
            }
            Request::WorkspaceReplacePreview {
                query,
                replacement,
                case_sensitive,
                whole_word,
                regex,
                include,
                exclude,
                respect_ignore,
                files,
                known_revisions,
            } => {
                let workspace = self.workspace()?;
                let guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let prepared = crate::workspace_edit::prepare_workspace_replace(
                    workspace,
                    &guard,
                    &query,
                    &replacement,
                    case_sensitive,
                    whole_word,
                    regex,
                    &include,
                    &exclude,
                    respect_ignore,
                    files.as_deref(),
                    &known_revisions,
                )?;
                let proposal_id = self.proposals.store(prepared.pending)?;
                Response::WorkspaceReplacePreviewed {
                    proposal_id,
                    files: prepared.previews,
                    total_matches: prepared.total_matches,
                    truncated: prepared.truncated,
                }
            }
            Request::WorkspaceReplaceApply {
                proposal_id,
                known_revisions,
                files,
            } => {
                let mut proposal = self.proposals.take(&proposal_id)?;
                let workspace = self.workspace()?;
                if let Some(files) = files {
                    proposal.filter_paths(workspace, &files)?;
                }
                let mut guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let (applied_files, updates) =
                    proposal.execute(workspace, &mut guard, &known_revisions)?;
                Response::WorkspaceReplaceApplied {
                    proposal_id,
                    applied_files,
                    buffers: updates,
                }
            }
            Request::WorkspaceReplaceCancel { proposal_id } => {
                self.proposals.cancel(&proposal_id);
                Response::Ok
            }
            Request::LspWorkspaceDiagnostics => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                if !crate::trust::is_trusted(workspace.path()) {
                    *self.lsp()? = crate::lsp::Servers::default();
                    Response::LspWorkspaceDiagnostics {
                        reports: Vec::new(),
                    }
                } else {
                    self.lsp()?.workspace_diagnostics(workspace)?
                }
            }
            Request::LspResolve { uri } => Response::LspResolved {
                path: crate::lsp::resolve_uri(self.workspace()?, &uri)?,
            },
            Request::LspResolveMany { uris } => Response::LspResolvedMany {
                paths: crate::lsp::resolve_uris(self.workspace()?, &uris)?,
            },
            Request::LspWorkspaceSymbols { query, language } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                self.lsp()?.workspace_symbols(
                    workspace,
                    &lsp_config,
                    &query,
                    language.as_deref(),
                )?
            }
            Request::LspRequest {
                path,
                language,
                revision,
                feature,
                position,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.request(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    feature,
                    position,
                )?
            }
            Request::LspPrepareRename {
                path,
                language,
                revision,
                position,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.prepare_rename(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    position,
                )?
            }
            Request::LspRename {
                path,
                language,
                revision,
                position,
                new_name,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.rename(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    position,
                    new_name,
                )?
            }
            Request::LspCodeActions {
                path,
                language,
                revision,
                start,
                end,
                diagnostics,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let (path, text, lsp_config) =
                    checked_lsp_document(workspace, buffers, config, &path, revision)?;
                self.lsp()?.code_actions(
                    workspace,
                    &lsp_config,
                    path,
                    language,
                    text,
                    revision,
                    start,
                    end,
                    diagnostics,
                )?
            }
            Request::LspCodeActionResolve { server, action } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                self.lsp()?
                    .code_action_resolve(workspace, &lsp_config, server, action)?
            }
            Request::LspExecuteCommand {
                server,
                command,
                arguments,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                self.lsp()?.execute_command(
                    workspace,
                    &lsp_config,
                    buffers,
                    server,
                    command,
                    arguments,
                    known_revisions,
                )?
            }
            Request::LspWorkspaceEditPreview {
                title,
                edit,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_docs = self.lsp()?.document_versions();
                let guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let prepared = crate::workspace_edit::prepare_workspace_edit(
                    workspace,
                    &guard,
                    &lsp_docs,
                    &edit,
                    &known_revisions,
                )?;
                let proposal_id = self.proposals.store(prepared.pending)?;
                Response::LspWorkspaceEditPreviewed {
                    proposal_id,
                    title: title.unwrap_or_else(|| "Workspace edit".into()),
                    files: prepared.previews,
                }
            }
            Request::LspWorkspaceEditApply {
                proposal_id,
                known_revisions,
            } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let proposal = self.proposals.take(&proposal_id)?;
                let mut guard = buffers
                    .lock()
                    .map_err(|_| anyhow!("buffer state unavailable"))?;
                let (applied_files, updates) =
                    proposal.execute(workspace, &mut guard, &known_revisions)?;
                Response::LspWorkspaceEditApplied {
                    proposal_id,
                    applied_files,
                    buffers: updates,
                }
            }
            Request::LspWorkspaceEditCancel { proposal_id } => {
                self.proposals.cancel(&proposal_id);
                Response::Ok
            }
            Request::LspServerStatus => {
                let _ = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                Response::LspServerStatuses {
                    servers: self.lsp()?.statuses(&lsp_config)?,
                }
            }
            Request::LspServerLogs { server, tail } => {
                let _ = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                Response::LspServerLogEntries {
                    entries: self.lsp()?.logs(&lsp_config, &server, tail)?,
                    server,
                }
            }
            Request::LspServerControl { server, action } => {
                let workspace = self.workspace.as_ref().context("open a workspace first")?;
                let lsp_config = read_lsp_config(config)?;
                Response::LspServerStatuses {
                    servers: self
                        .lsp()?
                        .control(workspace, &lsp_config, &server, action)?,
                }
            }
            Request::FilePage {
                path,
                offset,
                limit,
            } => {
                let workspace = self.workspace()?;
                let page = workspace.read_page(&path, offset, limit)?;
                let journal = state.pages.latest(workspace.path(), &path)?;
                page_response(path, page, journal)
            }
            Request::FilePageSave {
                path,
                offset,
                end,
                size,
                mtime_secs,
                mtime_nanos,
                text,
            } => {
                let workspace = self.workspace()?;
                let page = crate::page::save_page(
                    workspace,
                    &state.pages,
                    &path,
                    &crate::page::PageEdit {
                        offset,
                        end,
                        text,
                        size,
                        mtime_secs,
                        mtime_nanos,
                    },
                )?;
                let journal = state.pages.latest(workspace.path(), &path)?;
                page_response(path, page, journal)
            }
            Request::FilePageRecover { path } => {
                let workspace = self.workspace()?;
                let page = crate::page::recover_page(workspace, &state.pages, &path)?;
                let journal = state.pages.latest(workspace.path(), &path)?;
                page_response(path, page, journal)
            }
            Request::FilePageDiscard { path } => {
                let workspace = self.workspace()?;
                crate::page::discard_page(&state.pages, workspace.path(), &path)?;
                Response::Ok
            }
            Request::BufferOpen { path } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .open(self.workspace()?, &path)?,
            Request::BufferDrafts => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .drafts(self.workspace()?)?,
            Request::BufferEdit {
                path,
                revision,
                text,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .edit(self.workspace()?, &path, revision, text)?,
            Request::BufferPatch {
                path,
                revision,
                start,
                end,
                text,
                digest,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .patch(
                    self.workspace()?,
                    &path,
                    revision,
                    (start, end),
                    &text,
                    digest,
                )?,
            Request::BufferSave { path, revision } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .save(self.workspace()?, &path, revision)?,
            Request::BufferReloadAs {
                path,
                revision,
                encoding,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .reload_as(self.workspace()?, &path, revision, &encoding)?,
            Request::BufferSetFormat {
                path,
                revision,
                encoding,
                bom,
                eol,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .set_format(self.workspace()?, &path, revision, encoding, bom, eol)?,
            Request::BufferRefresh {
                path,
                action,
                revision,
            } => buffers
                .lock()
                .map_err(|_| anyhow!("buffer state unavailable"))?
                .refresh(self.workspace()?, &path, action, revision)?,
            Request::TerminalSpawn { rows, cols } => {
                ensure!(self.shells.len() < 16, "terminal limit reached");
                let id = self.next_id;
                let next_id = id.checked_add(1).context("terminal IDs exhausted")?;
                let spawn_config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .config()
                    .clone();
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let (shell, program) = Shell::spawn(workspace, &spawn_config, rows, cols, &extra)?;
                self.shells.insert(id, shell);
                self.next_id = next_id;
                Response::TerminalSpawned { id, shell: program }
            }
            Request::TerminalWrite { id, data } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                self.shell(id)?.write(&data)?;
                Response::Ok
            }
            Request::TerminalRead { id } => self.shell(id)?.read()?,
            Request::TerminalExchange { id, data, size } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                let shell = self.shell(id)?;
                if let Some(size) = size {
                    shell.resize(size.rows, size.cols)?;
                }
                if !data.is_empty() {
                    shell.write(&data)?;
                }
                let Response::TerminalOutput { data, dropped, eof } = shell.read()? else {
                    unreachable!("shell read always returns terminal output")
                };
                Response::TerminalUpdate {
                    data,
                    dropped,
                    eof,
                    cwd: shell
                        .cwd()?
                        .to_str()
                        .context("terminal cwd must be UTF-8")?
                        .to_owned(),
                }
            }
            Request::TerminalCwd { id } => Response::TerminalCwd {
                path: self
                    .shell(id)?
                    .cwd()?
                    .to_str()
                    .context("terminal cwd must be UTF-8")?
                    .to_owned(),
            },
            Request::TerminalResolve { id, path } => {
                let cwd = self.shell(id)?.cwd()?.to_owned();
                Response::TerminalResolved {
                    path: self.workspace()?.resolve_terminal_path(&cwd, &path)?,
                }
            }
            Request::TerminalResize { id, rows, cols } => {
                self.shell(id)?.resize(rows, cols)?;
                Response::Ok
            }
            Request::TerminalClose { id } => {
                self.shells
                    .remove(&id)
                    .ok_or_else(|| anyhow!("unknown terminal {id}"))?;
                Response::Ok
            }
            Request::PtyList => Response::PtyList {
                sessions: state.ptys()?.list(self.workspace()?)?,
            },
            Request::PtySpawn { agent, size } => {
                let config = config
                    .lock()
                    .map_err(|_| anyhow!("daemon configuration unavailable"))?
                    .config()
                    .clone();
                let workspace = self.workspace()?;
                let extra = terminal_environment(workspace)?;
                let session = state
                    .ptys()?
                    .spawn(workspace, &config, agent, size, &extra)?;
                crate::events::pulse();
                Response::PtySpawned { session }
            }
            Request::PtyExchange {
                id,
                offset,
                data,
                size,
            } => {
                ensure!(data.len() <= 65536, "terminal input must fit in 64 KiB");
                let shell = state.ptys()?.get(self.workspace()?, &id)?;
                let mut shell = shell
                    .lock()
                    .map_err(|_| anyhow!("workspace PTY unavailable"))?;
                if let Some(size) = size {
                    shell.resize(size.rows, size.cols)?;
                }
                if !data.is_empty() {
                    shell.write(&data)?;
                }
                shell.read_from(offset)?
            }
            Request::PtyResolve { id, path } => {
                let workspace = self.workspace()?;
                let shell = state.ptys()?.get(workspace, &id)?;
                let mut shell = shell
                    .lock()
                    .map_err(|_| anyhow!("workspace PTY unavailable"))?;
                Response::TerminalResolved {
                    path: workspace.resolve_terminal_path(shell.cwd()?, &path)?,
                }
            }
            Request::PtyClose { id } => {
                let shell = state.ptys()?.remove(self.workspace()?, &id)?;
                drop(shell);
                crate::events::pulse();
                Response::Ok
            }
            Request::ClientCommandPost { root, command } => {
                let id = state.commands()?.post(root, command)?;
                crate::events::pulse();
                Response::ClientCommandQueued { id }
            }
            Request::ClientCommandPoll { after } => {
                let root = self
                    .workspace()?
                    .path()
                    .to_str()
                    .context("workspace path must be UTF-8")?;
                Response::ClientCommands {
                    commands: state.commands()?.poll(after, self.connection_id, root),
                }
            }
            Request::ClientCommandDone { id, result } => {
                state.commands()?.done(id, result)?;
                Response::Ok
            }
            Request::ClientCommandStatus { id } => {
                let status = state.commands()?.status(id)?;
                Response::ClientCommandState {
                    done: status.done,
                    claimed: status.claimed,
                    result: status.result,
                }
            }
            Request::ListExtensions | Request::ReloadExtensions => {
                let workspace = self.workspace()?;
                Response::Extensions {
                    entries: crate::extensions::list(workspace.path())?,
                }
            }
            Request::SetExtensionEnabled { id, enabled } => {
                let workspace = self.workspace()?;
                Response::Extensions {
                    entries: crate::extensions::set_enabled(workspace.path(), &id, enabled)?,
                }
            }
            Request::RunExtensionCommand { extension, command } => {
                let workspace = self.workspace()?;
                let output =
                    crate::extensions::run_command(workspace.path(), &extension, &command)?;
                Response::ExtensionRun {
                    exit_code: output.exit_code,
                    stdout: output.stdout,
                    stderr: output.stderr,
                }
            }
            Request::RunExtensionSidebar { extension, sidebar } => {
                let workspace = self.workspace()?;
                let output =
                    crate::extensions::run_sidebar(workspace.path(), &extension, &sidebar)?;
                Response::ExtensionRun {
                    exit_code: output.exit_code,
                    stdout: output.stdout,
                    stderr: output.stderr,
                }
            }
            Request::StreamSubscribe
            | Request::StreamPtyAttach { .. }
            | Request::StreamPtyDetach { .. }
            | Request::StreamPtyInput { .. }
            | Request::StreamWatchCommands { .. } => {
                bail!("stream requests need a connection subscribed with stream_subscribe")
            }
        })
    }
}
