use crate::workspace::Workspace;
use anyhow::{Context, Result, ensure};
use ignore::{DirEntry, Walk, WalkBuilder};
use outpost_protocol::{Response, SearchMatch};
use std::collections::BinaryHeap;
use std::path::Path;

const MAX_QUERY: usize = 512;
const MAX_RESULTS: usize = 200;
const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_PATH: usize = 4096;
const SNIPPET_CHARS: usize = 240;

fn walk(root: &Path) -> Walk {
    WalkBuilder::new(root)
        .hidden(false)
        .parents(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let excluded = [".git", "node_modules", "vendor", "target", "build", "dist"];
            !(entry.file_type().is_some_and(|kind| kind.is_dir())
                && excluded.iter().any(|name| entry.file_name() == *name))
        })
        .build()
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

fn validate(query: &str, limit: u16) -> Result<usize> {
    ensure!(query.len() <= MAX_QUERY, "search query is too long");
    ensure!(
        !query.contains(['\0', '\n', '\r']),
        "search query must be a single line"
    );
    let limit = usize::from(limit);
    ensure!(
        (1..=MAX_RESULTS).contains(&limit),
        "result limit must be between 1 and {MAX_RESULTS}"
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
    let limit = validate(query, limit)?;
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
    for (index, entry) in walk(workspace.path()).enumerate() {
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
    let limit = validate(query, limit)?;
    ensure!(!query.is_empty(), "search query cannot be empty");
    let mut matches = Vec::new();
    let mut total_bytes = 0;
    let mut truncated = false;
    'entries: for (index, entry) in walk(workspace.path()).enumerate() {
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
