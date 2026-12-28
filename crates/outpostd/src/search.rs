use crate::{buffer::BufferInspect, workspace::Workspace};
use anyhow::{Context, Result, ensure};
use globset::{Glob, GlobSet, GlobSetBuilder};
use ignore::{DirEntry, Walk, WalkBuilder};
use outpost_protocol::{Response, SearchMatch, WorkspaceSearchMatch};
use regex::{Regex, RegexBuilder};
use std::collections::{BinaryHeap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_QUERY: usize = 512;
const MAX_RESULTS: usize = 500;
const MAX_LEGACY_RESULTS: usize = 200;
const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_PATH: usize = 4096;
const MAX_GLOBS: usize = 64;
const MAX_GLOB_LEN: usize = 256;
const MAX_CANCELED_HISTORY: usize = 256;
const SNIPPET_CHARS: usize = 240;

#[derive(Default)]
pub struct SearchRegistry {
    inner: Mutex<SearchRegistryInner>,
}

#[derive(Default)]
struct SearchRegistryInner {
    active: HashMap<String, Arc<AtomicBool>>,
    pending_cancels: VecDeque<String>,
}

pub struct SearchGuard<'a> {
    registry: Option<&'a SearchRegistry>,
    id: Option<String>,
    pub canceled: Arc<AtomicBool>,
}

impl Drop for SearchGuard<'_> {
    fn drop(&mut self) {
        if let (Some(registry), Some(id)) = (self.registry, self.id.as_deref())
            && let Ok(mut inner) = registry.inner.lock()
        {
            inner.active.remove(id);
        }
    }
}

impl SearchRegistry {
    pub fn register<'a>(&'a self, search_id: Option<&str>) -> Result<SearchGuard<'a>> {
        let Some(id) = search_id else {
            return Ok(SearchGuard {
                registry: None,
                id: None,
                canceled: Arc::new(AtomicBool::new(false)),
            });
        };
        ensure!(
            !id.is_empty() && id.len() <= 128 && !id.contains('\0'),
            "invalid search identifier"
        );
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("search registry unavailable"))?;
        let pre_canceled =
            if let Some(pos) = inner.pending_cancels.iter().position(|item| item == id) {
                inner.pending_cancels.remove(pos);
                true
            } else {
                false
            };
        let canceled = Arc::new(AtomicBool::new(pre_canceled));
        inner.active.insert(id.to_owned(), Arc::clone(&canceled));
        Ok(SearchGuard {
            registry: Some(self),
            id: Some(id.to_owned()),
            canceled,
        })
    }

    pub fn cancel(&self, search_id: &str) -> Result<()> {
        ensure!(
            !search_id.is_empty() && search_id.len() <= 128 && !search_id.contains('\0'),
            "invalid search identifier"
        );
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("search registry unavailable"))?;
        if let Some(flag) = inner.active.get(search_id) {
            flag.store(true, Ordering::Relaxed);
        } else {
            if !inner.pending_cancels.iter().any(|item| item == search_id) {
                if inner.pending_cancels.len() >= MAX_CANCELED_HISTORY {
                    inner.pending_cancels.pop_front();
                }
                inner.pending_cancels.push_back(search_id.to_owned());
            }
        }
        Ok(())
    }
}

pub struct SearchOptions<'a> {
    pub query: &'a str,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    pub include: &'a [String],
    pub exclude: &'a [String],
    pub respect_ignore: bool,
}

pub struct Matcher {
    regex: Regex,
    whole_word: bool,
    regex_mode: bool,
}

impl Matcher {
    pub fn new(
        query: &str,
        case_sensitive: bool,
        whole_word: bool,
        regex_mode: bool,
    ) -> Result<Self> {
        ensure!(!query.is_empty(), "search query cannot be empty");
        ensure!(query.len() <= MAX_QUERY, "search query is too long");
        ensure!(
            !query.contains(['\0', '\n', '\r']),
            "search query must be a single line"
        );
        let pattern = if regex_mode {
            query.to_owned()
        } else {
            regex::escape(query)
        };
        let compiled = RegexBuilder::new(&pattern)
            .case_insensitive(!case_sensitive)
            .size_limit(2 * 1024 * 1024)
            .build()
            .context("invalid search pattern")?;
        Ok(Self {
            regex: compiled,
            whole_word,
            regex_mode,
        })
    }

    fn matches_boundaries(&self, haystack: &str, start: usize, end: usize) -> bool {
        if !self.whole_word {
            return true;
        }
        let matched = &haystack[start..end];
        let first_word = matched.chars().next().is_some_and(is_word_char);
        let last_word = matched.chars().next_back().is_some_and(is_word_char);
        if first_word
            && haystack[..start]
                .chars()
                .next_back()
                .is_some_and(is_word_char)
        {
            return false;
        }
        if last_word && haystack[end..].chars().next().is_some_and(is_word_char) {
            return false;
        }
        true
    }

    pub fn find_in_line<'a>(&'a self, line: &'a str) -> Vec<(usize, usize)> {
        self.regex
            .find_iter(line)
            .filter(|m| m.start() < m.end() && self.matches_boundaries(line, m.start(), m.end()))
            .map(|m| (m.start(), m.end()))
            .collect()
    }

    pub fn replace_text(&self, text: &str, replacement: &str) -> (String, u32) {
        let mut out = String::with_capacity(text.len());
        let mut last = 0;
        let mut count = 0u32;
        for caps in self.regex.captures_iter(text) {
            let Some(m) = caps.get(0) else {
                continue;
            };
            if m.start() == m.end() || !self.matches_boundaries(text, m.start(), m.end()) {
                continue;
            }
            out.push_str(&text[last..m.start()]);
            if self.regex_mode {
                caps.expand(replacement, &mut out);
            } else {
                out.push_str(replacement);
            }
            last = m.end();
            count = count.saturating_add(1);
        }
        if count == 0 {
            return (text.to_owned(), 0);
        }
        out.push_str(&text[last..]);
        (out, count)
    }
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

pub struct PathFilter {
    include: Option<GlobSet>,
    exclude: Option<GlobSet>,
}

impl PathFilter {
    pub fn new(include: &[String], exclude: &[String]) -> Result<Self> {
        Ok(Self {
            include: compile_globs(include)?,
            exclude: compile_globs(exclude)?,
        })
    }

    pub fn matches(&self, path: &str) -> bool {
        if let Some(exclude) = &self.exclude
            && exclude.is_match(path)
        {
            return false;
        }
        if let Some(include) = &self.include
            && !include.is_match(path)
        {
            return false;
        }
        true
    }
}

fn compile_globs(patterns: &[String]) -> Result<Option<GlobSet>> {
    let cleaned: Vec<String> = patterns
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    if cleaned.is_empty() {
        return Ok(None);
    }
    ensure!(
        cleaned.len() <= MAX_GLOBS,
        "at most {MAX_GLOBS} glob patterns are supported"
    );
    let mut builder = GlobSetBuilder::new();
    for raw in cleaned {
        ensure!(raw.len() <= MAX_GLOB_LEN, "glob pattern is too long");
        ensure!(!raw.contains('\0'), "glob pattern must not contain NUL");
        let normalized = raw.trim_start_matches("./").trim_start_matches('/');
        ensure!(!normalized.is_empty(), "glob pattern cannot be empty");
        let pattern = if normalized.ends_with('/') {
            format!("{normalized}**")
        } else {
            normalized.to_owned()
        };
        builder.add(Glob::new(&pattern).with_context(|| format!("invalid glob {raw}"))?);
        if !pattern.contains('/') && !pattern.starts_with("**/") {
            let nested = format!("**/{pattern}");
            builder.add(Glob::new(&nested).with_context(|| format!("invalid glob {raw}"))?);
        }
    }
    Ok(Some(builder.build().context("compile glob filter")?))
}

/// Folders no search, file list or watch goes into, whatever the ignore rules.
const SKIPPED: [&str; 6] = [".git", "node_modules", "vendor", "target", "build", "dist"];

/// What counts as a workspace's files, in one place: search, Quick Open,
/// replace and the watcher all walk by these rules.
pub fn workspace_rules(builder: &mut WalkBuilder, respect_ignore: bool) {
    builder
        .hidden(false)
        .parents(false)
        .require_git(false)
        .follow_links(false)
        .ignore(respect_ignore)
        .git_ignore(respect_ignore)
        .git_global(respect_ignore)
        .git_exclude(respect_ignore)
        .filter_entry(|entry| {
            entry.depth() == 0
                || !(entry.file_type().is_some_and(|kind| kind.is_dir())
                    && SKIPPED.iter().any(|name| entry.file_name() == *name))
        });
}

/// Whether the rules leave out `path`, relative to `root`.
pub fn ignored(root: &Path, path: &Path, is_dir: bool) -> bool {
    if is_dir && path.iter().any(|part| SKIPPED.iter().any(|name| part == *name)) {
        return true;
    }
    let folder = path.parent().unwrap_or(Path::new(""));
    crate::workspace::ignore_matcher(root, folder)
        .is_ok_and(|rules| rules.matched_path_or_any_parents(path, is_dir).is_ignore())
}

fn walk_with_ignore(root: &Path, respect_ignore: bool) -> Walk {
    let mut builder = WalkBuilder::new(root);
    workspace_rules(&mut builder, respect_ignore);
    builder.sort_by_file_path(|a, b| a.cmp(b)).build()
}

fn relative_file(root: &Path, entry: &DirEntry) -> Option<String> {
    if !entry.file_type()?.is_file() {
        return None;
    }
    let path = entry.path().strip_prefix(root).ok()?.to_str()?;
    if path.len() > MAX_PATH {
        return None;
    }
    Some(path.to_owned())
}

fn validate(query: &str, limit: u16, max_limit: usize) -> Result<usize> {
    ensure!(query.len() <= MAX_QUERY, "search query is too long");
    ensure!(
        !query.contains(['\0', '\n', '\r']),
        "search query must be a single line"
    );
    let limit = usize::from(limit);
    ensure!(
        (1..=max_limit).contains(&limit),
        "result limit must be between 1 and {max_limit}"
    );
    Ok(limit)
}

fn score(path: &str, query: &str) -> Option<(u8, usize)> {
    let path = path.to_lowercase();
    let filename = path.rsplit('/').next().unwrap_or(&path);
    if query.is_empty() {
        return Some((6, path.len()));
    }
    if path == query {
        return Some((0, 0));
    }
    if filename == query {
        return Some((1, path.len()));
    }
    if path.starts_with(query) {
        return Some((2, path.len()));
    }
    if filename.starts_with(query) {
        return Some((3, path.len()));
    }
    if let Some(index) = path.find(query) {
        return Some((4, index));
    }
    let mut chars = query.chars();
    let mut next = chars.next();
    let mut first = None;
    for (index, ch) in path.chars().enumerate() {
        if Some(ch) == next {
            first.get_or_insert(index);
            next = chars.next();
            if next.is_none() {
                return Some((5, index - first.unwrap_or(index)));
            }
        }
    }
    None
}

pub fn quick_open(workspace: &Workspace, query: &str, limit: u16) -> Result<Response> {
    let limit = validate(query, limit, MAX_LEGACY_RESULTS)?;
    let query = if Path::new(query).is_absolute() {
        Path::new(query)
            .strip_prefix(workspace.path())
            .ok()
            .and_then(Path::to_str)
            .unwrap_or(query)
    } else {
        query.strip_prefix("./").unwrap_or(query)
    }
    .to_lowercase();
    let mut best = BinaryHeap::new();
    let mut truncated = false;
    for (index, entry) in walk_with_ignore(workspace.path(), true).enumerate() {
        if index >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let entry = entry.context("walk workspace")?;
        let Some(path) = relative_file(workspace.path(), &entry) else {
            continue;
        };
        if let Some((rank, distance)) = score(&path, &query) {
            best.push((rank, distance, path));
            if best.len() > limit {
                best.pop();
                truncated = true;
            }
        }
    }
    let paths = best
        .into_sorted_vec()
        .into_iter()
        .map(|(_, _, path)| path)
        .collect();
    Ok(Response::QuickOpenResults { paths, truncated })
}

fn snippet(line: &str, byte_index: usize) -> String {
    let position = line[..byte_index].chars().count();
    let start = position.saturating_sub(SNIPPET_CHARS / 2);
    line.chars().skip(start).take(SNIPPET_CHARS).collect()
}

pub fn workspace_search(workspace: &Workspace, query: &str, limit: u16) -> Result<Response> {
    let limit = validate(query, limit, MAX_LEGACY_RESULTS)?;
    ensure!(!query.is_empty(), "search query cannot be empty");
    let mut matches = Vec::new();
    let mut total_bytes = 0;
    let mut truncated = false;
    'entries: for (index, entry) in walk_with_ignore(workspace.path(), true).enumerate() {
        if index >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let entry = entry.context("walk workspace")?;
        let Some(path) = relative_file(workspace.path(), &entry) else {
            continue;
        };
        let Ok((text, count, incomplete)) = workspace.search_read(&path, MAX_BYTES - total_bytes)
        else {
            continue;
        };
        total_bytes += count;
        truncated |= incomplete;
        if total_bytes > MAX_BYTES {
            break;
        }
        let Some(text) = text else {
            continue;
        };
        for (line_index, line) in text.lines().enumerate() {
            for (byte_index, _) in line.match_indices(query) {
                if matches.len() == limit {
                    truncated = true;
                    break 'entries;
                }
                matches.push(SearchMatch {
                    path: path.clone(),
                    line: (line_index + 1) as u64,
                    column: (line[..byte_index].encode_utf16().count() + 1) as u64,
                    snippet: snippet(line, byte_index),
                });
            }
        }
    }
    Ok(Response::WorkspaceSearchResults { matches, truncated })
}

struct SearchCursor<'a> {
    matcher: &'a Matcher,
    limit: usize,
    canceled: &'a AtomicBool,
    matches: Vec<WorkspaceSearchMatch>,
    truncated: bool,
}

impl SearchCursor<'_> {
    fn scan_text(&mut self, path: &str, text: &str, open_buffer: bool, dirty: bool) -> bool {
        for (line_index, line) in text.lines().enumerate() {
            if self.canceled.load(Ordering::Relaxed) {
                return true;
            }
            for (start_byte, end_byte) in self.matcher.find_in_line(line) {
                if self.matches.len() >= self.limit {
                    self.truncated = true;
                    return false;
                }
                let column = (line[..start_byte].encode_utf16().count() + 1) as u64;
                let match_len = line[start_byte..end_byte].encode_utf16().count() as u64;
                self.matches.push(WorkspaceSearchMatch {
                    path: path.to_owned(),
                    line: (line_index + 1) as u64,
                    column,
                    match_len,
                    snippet: snippet(line, start_byte),
                    open_buffer,
                    dirty,
                });
            }
        }
        false
    }
}

pub fn workspace_search_query(
    workspace: &Workspace,
    registry: &SearchRegistry,
    buffers: &HashMap<String, BufferInspect>,
    search_id: Option<String>,
    options: SearchOptions<'_>,
    limit: u16,
) -> Result<Response> {
    let limit = validate(options.query, limit, MAX_RESULTS)?;
    let matcher = Matcher::new(
        options.query,
        options.case_sensitive,
        options.whole_word,
        options.regex,
    )?;
    let filter = PathFilter::new(options.include, options.exclude)?;
    let guard = registry.register(search_id.as_deref())?;

    let mut cursor = SearchCursor {
        matcher: &matcher,
        limit,
        canceled: &guard.canceled,
        matches: Vec::new(),
        truncated: false,
    };
    let mut visited = HashSet::new();
    let mut total_bytes = 0usize;
    let mut was_canceled = guard.canceled.load(Ordering::Relaxed);

    if !was_canceled {
        for (index, entry) in walk_with_ignore(workspace.path(), options.respect_ignore).enumerate()
        {
            if guard.canceled.load(Ordering::Relaxed) {
                was_canceled = true;
                break;
            }
            if index >= MAX_ENTRIES {
                cursor.truncated = true;
                break;
            }
            let entry = entry.context("walk workspace")?;
            let Some(path) = relative_file(workspace.path(), &entry) else {
                continue;
            };
            if !filter.matches(&path) {
                continue;
            }
            visited.insert(path.clone());
            if let Some(buffer) = buffers.get(&path) {
                if cursor.scan_text(&path, &buffer.text, true, buffer.dirty) {
                    was_canceled = true;
                    break;
                }
                if cursor.matches.len() >= limit {
                    break;
                }
                continue;
            }
            let Ok((text, count, incomplete)) =
                workspace.search_read(&path, MAX_BYTES - total_bytes)
            else {
                continue;
            };
            total_bytes += count;
            cursor.truncated |= incomplete;
            if total_bytes > MAX_BYTES {
                break;
            }
            let Some(text) = text else {
                continue;
            };
            if cursor.scan_text(&path, &text, false, false) {
                was_canceled = true;
                break;
            }
            if cursor.matches.len() >= limit {
                break;
            }
        }
    }

    if !was_canceled && cursor.matches.len() < limit {
        let mut extra_buffers: Vec<_> = buffers
            .iter()
            .filter(|(path, buf)| !visited.contains(*path) && buf.dirty && filter.matches(path))
            .collect();
        extra_buffers.sort_by_key(|(a, _)| *a);
        for (path, buffer) in extra_buffers {
            if guard.canceled.load(Ordering::Relaxed) {
                was_canceled = true;
                break;
            }
            if cursor.scan_text(path, &buffer.text, true, buffer.dirty) {
                was_canceled = true;
                break;
            }
            if cursor.matches.len() >= limit {
                break;
            }
        }
    }

    Ok(Response::WorkspaceSearchQueryResults {
        search_id,
        matches: cursor.matches,
        truncated: cursor.truncated,
        canceled: was_canceled,
    })
}

/// Lists candidate workspace-relative paths matching `filter` (and optional explicit file subset).
pub fn collect_candidate_paths(
    workspace: &Workspace,
    buffers: &HashMap<String, BufferInspect>,
    filter: &PathFilter,
    respect_ignore: bool,
    selected_files: Option<&[String]>,
) -> Result<(Vec<String>, bool)> {
    if let Some(files) = selected_files {
        let mut normalized = Vec::new();
        let mut seen = HashSet::new();
        for file in files {
            let rel = workspace.relative_entry(file)?;
            if filter.matches(&rel) && seen.insert(rel.clone()) {
                normalized.push(rel);
            }
        }
        return Ok((normalized, false));
    }

    let mut paths = Vec::new();
    let mut seen = HashSet::new();
    let mut truncated = false;
    for (index, entry) in walk_with_ignore(workspace.path(), respect_ignore).enumerate() {
        if index >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let entry = entry.context("walk workspace")?;
        let Some(path) = relative_file(workspace.path(), &entry) else {
            continue;
        };
        if filter.matches(&path) && seen.insert(path.clone()) {
            paths.push(path);
        }
    }
    for (path, buf) in buffers {
        if buf.dirty && filter.matches(path) && seen.insert(path.clone()) {
            paths.push(path.clone());
        }
    }
    paths.sort();
    Ok((paths, truncated))
}
