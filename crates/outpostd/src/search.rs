use crate::{buffer::BufferInspect, workspace::Workspace};
use anyhow::{Context, Result, ensure};
use globset::{Glob, GlobSet, GlobSetBuilder};
use outpost_protocol::{Response, SearchMatch, WorkspaceSearchMatch};
use regex::{Regex, RegexBuilder};
use std::collections::{BinaryHeap, HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_QUERY: usize = 512;
const MAX_RESULTS: usize = 500;
const MAX_LEGACY_RESULTS: usize = 200;
/// Files past this size are left out of a search, which then says so.
const MAX_FILE: usize = 16 * 1024 * 1024;
/// A replace edits files the way the editor does, so its limit is a buffer's.
const MAX_REPLACE_FILE: usize = 1024 * 1024;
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
    /// The same pattern over a whole text, to skip lines it can't match.
    /// None when the pattern anchors to the text rather than to a line.
    scan: Option<Regex>,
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
        let build = |whole_text: bool| {
            RegexBuilder::new(&pattern)
                .case_insensitive(!case_sensitive)
                .multi_line(whole_text)
                .crlf(whole_text)
                .size_limit(2 * 1024 * 1024)
                .build()
        };
        let compiled = build(false).context("invalid search pattern")?;
        let anchored = ["\\A", "\\z", "(?"].iter().any(|part| pattern.contains(part));
        Ok(Self {
            regex: compiled,
            scan: (!anchored).then(|| build(true).ok()).flatten(),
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

    /// The lines of `text` that may hold a match, numbered from 0. Lines the
    /// pattern can't match are skipped without a look at each.
    pub fn lines<'a>(&'a self, text: &'a str) -> impl Iterator<Item = (usize, &'a str)> {
        let mut at = 0;
        let mut number = 0;
        std::iter::from_fn(move || {
            if at >= text.len() {
                return None;
            }
            if let Some(scan) = &self.scan {
                let found = scan.find_at(text, at)?.start();
                // A match of nothing after the last line break has no line.
                if found >= text.len() {
                    return None;
                }
                number += memchr::memchr_iter(b'\n', &text.as_bytes()[at..found]).count();
                at = memchr::memrchr(b'\n', &text.as_bytes()[..found]).map_or(0, |end| end + 1);
            }
            let end = memchr::memchr(b'\n', &text.as_bytes()[at..]).map_or(text.len(), |len| at + len);
            let line = &text[at..end];
            let line = line.strip_suffix('\r').unwrap_or(line);
            let this = (number, line);
            at = end + 1;
            number += 1;
            Some(this)
        })
    }

    pub fn find_in_line<'a>(&'a self, line: &'a str) -> Vec<(usize, usize)> {
        self.regex
            .find_iter(line)
            .filter(|m| m.start() < m.end() && self.matches_boundaries(line, m.start(), m.end()))
            .map(|m| (m.start(), m.end()))
            .collect()
    }

    /// Whether a replace in `text` would find something.
    fn matches(&self, text: &str) -> bool {
        self.regex
            .find_iter(text)
            .any(|m| m.start() < m.end() && self.matches_boundaries(text, m.start(), m.end()))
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
    let files = crate::files::list(workspace.path(), true);
    let blocks: Vec<&[String]> = files.paths.chunks(4096).collect();
    let (ranked, _) = crate::files::in_order(
        &blocks,
        &AtomicBool::new(false),
        usize::MAX,
        |paths| best_of(paths, &query, limit),
        |_| 0,
    );
    let mut truncated = files.truncated;
    let mut best = Vec::new();
    for (matches, more) in ranked {
        truncated |= more;
        best.extend(matches);
    }
    best.sort_unstable();
    truncated |= best.len() > limit;
    best.truncate(limit);
    let paths = best.into_iter().map(|(_, _, path)| path.to_owned()).collect();
    Ok(Response::QuickOpenResults { paths, truncated })
}

/// The `limit` best matches among `paths`, and whether there were more.
fn best_of<'a>(
    paths: &'a [String],
    query: &str,
    limit: usize,
) -> (Vec<(u8, usize, &'a str)>, bool) {
    let mut best = BinaryHeap::new();
    let mut more = false;
    for path in paths {
        if let Some((rank, distance)) = score(path, query) {
            best.push((rank, distance, path.as_str()));
            if best.len() > limit {
                best.pop();
                more = true;
            }
        }
    }
    (best.into_vec(), more)
}

fn snippet(line: &str, byte_index: usize) -> String {
    let position = line[..byte_index].chars().count();
    let start = position.saturating_sub(SNIPPET_CHARS / 2);
    line.chars().skip(start).take(SNIPPET_CHARS).collect()
}

/// Plain, case-sensitive search of the files on disk.
pub fn workspace_search(workspace: &Workspace, query: &str, limit: u16) -> Result<Response> {
    let limit = validate(query, limit, MAX_LEGACY_RESULTS)?;
    let matcher = Matcher::new(query, true, false, false)?;
    let files = crate::files::list(workspace.path(), true);
    let search = Search {
        workspace,
        matcher: &matcher,
        buffers: &HashMap::new(),
        limit,
    };
    let (matches, truncated) = search.run(&files.paths, &AtomicBool::new(false));
    Ok(Response::WorkspaceSearchResults {
        matches: matches
            .into_iter()
            .map(|found| SearchMatch {
                path: found.path,
                line: found.line,
                column: found.column,
                snippet: found.snippet,
            })
            .collect(),
        truncated: truncated || files.truncated,
    })
}

/// One search over a list of files, in their order.
struct Search<'a> {
    workspace: &'a Workspace,
    matcher: &'a Matcher,
    /// Open files: what is searched is their text in the editor.
    buffers: &'a HashMap<String, BufferInspect>,
    limit: usize,
}

impl Search<'_> {
    /// The first matches in `paths`, and whether there may be more.
    fn run(&self, paths: &[String], canceled: &AtomicBool) -> (Vec<WorkspaceSearchMatch>, bool) {
        let (found, complete) = crate::files::in_order(
            paths,
            canceled,
            // One more than fits tells "all of them" from "cut off".
            self.limit + 1,
            |path| self.file(path),
            |(matches, _)| matches.len(),
        );
        let mut truncated = !complete;
        let mut all = Vec::new();
        for (matches, incomplete) in found {
            truncated |= incomplete;
            all.extend(matches);
        }
        truncated |= all.len() > self.limit;
        all.truncate(self.limit);
        (all, truncated)
    }

    /// The matches in one file, and whether it was too large to read.
    fn file(&self, path: &str) -> (Vec<WorkspaceSearchMatch>, bool) {
        if let Some(buffer) = self.buffers.get(path) {
            return (self.text(path, &buffer.text, Some(buffer.dirty)), false);
        }
        match self.workspace.search_read(path, MAX_FILE) {
            Ok((Some(text), _, _)) => (self.text(path, &text, None), false),
            Ok((None, _, incomplete)) => (Vec::new(), incomplete),
            // Gone since it was listed, or not ours to read.
            Err(_) => (Vec::new(), false),
        }
    }

    /// `open` is whether the file is open in an editor, and has unsaved edits.
    fn text(&self, path: &str, text: &str, open: Option<bool>) -> Vec<WorkspaceSearchMatch> {
        let mut matches = Vec::new();
        for (line_index, line) in self.matcher.lines(text) {
            for (start, end) in self.matcher.find_in_line(line) {
                if matches.len() > self.limit {
                    return matches;
                }
                matches.push(WorkspaceSearchMatch {
                    path: path.to_owned(),
                    line: (line_index + 1) as u64,
                    column: (line[..start].encode_utf16().count() + 1) as u64,
                    match_len: line[start..end].encode_utf16().count() as u64,
                    snippet: snippet(line, start),
                    open_buffer: open.is_some(),
                    dirty: open.unwrap_or(false),
                });
            }
        }
        matches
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

    let files = crate::files::list(workspace.path(), options.respect_ignore);
    let mut paths: Vec<String> = files
        .paths
        .iter()
        .filter(|path| filter.matches(path))
        .cloned()
        .collect();
    // Unsaved files count too, also when they are new or ignored.
    let mut unsaved: Vec<String> = buffers
        .iter()
        .filter(|(path, buffer)| {
            buffer.dirty && filter.matches(path) && files.paths.binary_search(path).is_err()
        })
        .map(|(path, _)| path.clone())
        .collect();
    unsaved.sort_unstable();
    paths.append(&mut unsaved);

    let search = Search {
        workspace,
        matcher: &matcher,
        buffers,
        limit,
    };
    let (matches, truncated) = search.run(&paths, &guard.canceled);
    let canceled = guard.canceled.load(Ordering::Relaxed);
    Ok(Response::WorkspaceSearchQueryResults {
        search_id,
        matches,
        truncated: !canceled && (truncated || files.truncated),
        canceled,
    })
}

/// The files a replace has to look at: `selected_files` when given, else the
/// files under `filter` that hold a match.
pub fn collect_candidate_paths(
    workspace: &Workspace,
    buffers: &HashMap<String, BufferInspect>,
    matcher: &Matcher,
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

    let files = crate::files::list(workspace.path(), respect_ignore);
    let mut paths: Vec<String> = files
        .paths
        .iter()
        .filter(|path| filter.matches(path))
        .cloned()
        .collect();
    paths.extend(
        buffers
            .iter()
            .filter(|(path, buffer)| {
                buffer.dirty && filter.matches(path) && files.paths.binary_search(path).is_err()
            })
            .map(|(path, _)| path.clone()),
    );
    paths.sort();
    let (matched, _) = crate::files::in_order(
        &paths,
        &AtomicBool::new(false),
        usize::MAX,
        |path| match buffers.get(path) {
            Some(buffer) => (matcher.matches(&buffer.text), false),
            None => match workspace.search_read(path, MAX_REPLACE_FILE) {
                Ok((Some(text), _, _)) => (matcher.matches(&text), false),
                Ok((None, _, incomplete)) => (false, incomplete),
                Err(_) => (false, false),
            },
        },
        |_| 0,
    );
    let skipped = matched.iter().any(|(_, incomplete)| *incomplete);
    let matched = matched.into_iter().map(|(found, _)| found);
    let paths = paths
        .into_iter()
        .zip(matched)
        .filter_map(|(path, found)| found.then_some(path))
        .collect();
    Ok((paths, files.truncated || skipped))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a look at every line finds, which skipping lines must not change.
    fn slow(matcher: &Matcher, text: &str) -> Vec<(usize, usize, usize)> {
        text.lines()
            .enumerate()
            .flat_map(|(at, line)| {
                matcher
                    .find_in_line(line)
                    .into_iter()
                    .map(move |(start, end)| (at, start, end))
            })
            .collect()
    }

    #[test]
    fn skipping_lines_finds_what_looking_at_each_line_finds() {
        let texts = [
            "",
            "\n",
            "foo",
            "foo\nbar\nfoo bar\n",
            "one\r\nfoo\r\n\r\n  foo\r\n",
            "ünï foo\n\n\nfoofoo\nend foo",
            "a\n b\nc \n\nab",
        ];
        for pattern in [
            "foo", "^foo", "foo$", "^$", "o+", "\\s+", "a\\s+b", "[^x]*", "\\bfoo\\b", "\\Afoo", "(?i)FOO", "b?",
        ] {
            let matcher = Matcher::new(pattern, true, false, true).unwrap();
            for text in texts {
                let fast: Vec<_> = matcher
                    .lines(text)
                    .flat_map(|(at, line)| {
                        matcher
                            .find_in_line(line)
                            .into_iter()
                            .map(move |(start, end)| (at, start, end))
                    })
                    .collect();
                assert_eq!(fast, slow(&matcher, text), "{pattern:?} in {text:?}");
            }
        }
    }
}
