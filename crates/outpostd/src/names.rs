//! Definitions and usages by name, for a file that no language server serves:
//! the word under the cursor is looked up in the workspace's files of the same
//! language. It knows how languages declare things, not what a name refers to.

use crate::buffer::{BufferInspect, Buffers};
use crate::workspace::Workspace;
use anyhow::{Result, anyhow, bail};
use outpost_protocol::{LspFeature, LspPosition, LspServerResult, Response};
use regex::Regex;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;

/// The name the answer comes under, where a language server's would be.
pub const SOURCE: &str = "search by name";
const LIMIT: usize = 1000;
const MAX_NAME: usize = 200;
const MAX_FILE: u64 = 2 * 1024 * 1024;

/// Extensions whose files use each other's names.
const FAMILIES: [&[&str]; 7] = [
    &["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "vue", "svelte", "astro"],
    &["c", "h", "cc", "cpp", "cxx", "hpp", "hh", "hxx", "m", "mm", "ino"],
    &["java", "kt", "kts", "scala", "groovy"],
    &["py", "pyi", "pyx"],
    &["sh", "bash", "zsh", "ksh"],
    &["ex", "exs"],
    &["css", "scss", "sass", "less"],
];

/// Words that come right before the name they declare.
const DECLARES: &str = "fn|func|fun|function|def|defp|defn|defmacro|defmodule|sub|proc|class|struct|enum|union|trait|interface|protocol|record|object|type|typedef|newtype|data|module|mod|namespace|package|macro_rules!|#define|const|let|var|val|static|local|(?i:table|view|procedure)";
/// Words that may stand between those and the name.
const BETWEEN: &str = "mut|const|async|static|inline|final|abstract|class|struct|or|replace";
/// Words that look like a type or a call before a bracket, and are neither.
const NOT_BEFORE: &str = "return|if|else|for|while|switch|case|new|await|yield|throw|in|of|not|and|or|assert|print|echo|import|from|use|using|raise|delete|typeof|goto";

/// A language server's reply, or what a search by name finds where none could
/// answer. `asked` is the file, its text, what was asked and where.
pub fn complete(
    reply: Response,
    workspace: &Workspace,
    buffers: &Mutex<Buffers>,
    (path, text, feature, position): (&str, &str, LspFeature, Option<LspPosition>),
) -> Result<Response> {
    let Response::LspResult { revision, servers } = reply else {
        bail!("a language request answers with a result");
    };
    let open = buffers
        .lock()
        .map_err(|_| anyhow!("buffer state unavailable"))?
        .snapshot_workspace(workspace)?;
    let servers = or_by_name(servers, workspace, &open, path, text, feature, position);
    Ok(Response::LspResult { revision, servers })
}

/// `servers`, or when none of them could answer, what a search by name finds.
fn or_by_name(
    servers: Vec<LspServerResult>,
    workspace: &Workspace,
    buffers: &HashMap<String, BufferInspect>,
    path: &str,
    text: &str,
    feature: LspFeature,
    position: Option<LspPosition>,
) -> Vec<LspServerResult> {
    let asked = matches!(feature, LspFeature::Definition | LspFeature::References);
    let (true, Some(position)) = (asked, position) else {
        return servers;
    };
    if servers.iter().any(|server| server.error.is_none()) {
        return servers;
    }
    let Some(name) = word_at(text, position) else {
        return servers;
    };
    let found = locate(workspace, buffers, path, name, feature == LspFeature::Definition);
    if found.is_empty() {
        return servers;
    }
    vec![LspServerResult {
        name: SOURCE.to_owned(),
        result: Some(Value::Array(found)),
        error: None,
    }]
}

/// The name the cursor is in or right after.
fn word_at(text: &str, position: LspPosition) -> Option<&str> {
    let line = text.lines().nth(position.line as usize)?;
    let mut units = 0;
    let at = line
        .char_indices()
        .find(|(_, ch)| {
            units += ch.len_utf16() as u32;
            units > position.character
        })
        .map_or(line.len(), |(index, _)| index);
    let part = |ch: char| ch.is_alphanumeric() || ch == '_' || ch == '$';
    let start = line[..at]
        .char_indices()
        .rev()
        .take_while(|(_, ch)| part(*ch))
        .last()
        .map_or(at, |(index, _)| index);
    let end = line[at..]
        .find(|ch| !part(ch))
        .map_or(line.len(), |index| at + index);
    let name = &line[start..end];
    let usable = !name.is_empty() && name.len() <= MAX_NAME && !name.starts_with(|ch: char| ch.is_ascii_digit());
    usable.then_some(name)
}

fn extension(path: &str) -> Option<&str> {
    let name = path.rsplit('/').next()?;
    name.rsplit_once('.').map(|(_, extension)| extension)
}

/// Whether a file at `other` can use the names of the one at `path`.
fn related(path: &str, other: &str) -> bool {
    if path == other {
        return true;
    }
    let (Some(a), Some(b)) = (extension(path), extension(other)) else {
        return false;
    };
    let family = FAMILIES.iter().find(|family| family.iter().any(|one| one.eq_ignore_ascii_case(a)));
    a.eq_ignore_ascii_case(b)
        || family.is_some_and(|family| family.iter().any(|one| one.eq_ignore_ascii_case(b)))
}

/// How sure a line is to declare the name: less is surer.
struct Declarations([Regex; 3]);

impl Declarations {
    fn new(name: &str) -> Option<Self> {
        let name = regex::escape(name);
        // `\b` alone would take `$` for an end.
        let before = r"(?:^|[^\w$])";
        let after = r"(?:$|[^\w$])";
        let patterns = [
            // `pub async fn name`, `class name`, Go's `func (r *T) name`.
            format!(r"{before}(?:{DECLARES})\s+(?:(?:{BETWEEN})\s+)*(?:\([^)]*\)\s*)?[*&]*({name}){after}"),
            // A body follows: `int name(…) {`, a method, `name() {` of a shell.
            format!(r"^\s*(?:[\w:<>,.&*\[\]@]+\s+)*[*&]*(?:\w+::)*({name})\s*(?:<[^>]*>)?\([^;]*(?:\{{\s*(?:\}}.*|//.*)?|\)\s*(?:const\s*)?)$"),
            // `name = …`, `name := …`, a field `name: …`, a CSS or make rule.
            format!(r"^\s*(?:export\s+|pub(?:\([^)]*\))?\s+|readonly\s+|self\.|this\.|[.])?({name})\s*(?::=|=(?:[^=]|$)|\??:(?:[^:=]|$)|\{{)"),
        ];
        let [a, b, c] = patterns.map(|pattern| Regex::new(&pattern).ok());
        Some(Self([a?, b?, c?]))
    }

    /// Where on the line the name is declared.
    fn on(&self, line: &str, not_before: &Regex) -> Option<(usize, usize)> {
        let start = line.trim_start();
        let comment = ["//", "/*", "* ", "# ", "-- ", ";", "<!--"].iter().any(|mark| start.starts_with(mark));
        if comment || line.len() > 2000 {
            return None;
        }
        self.0.iter().enumerate().find_map(|(rank, pattern)| {
            let found = pattern.captures(line)?.get(1)?;
            // `return name(` calls it, and so does a line that ends after `name(…)`.
            let head = line[..found.start()].trim();
            let call = rank == 1 && (not_before.is_match(head) || (head.is_empty() && !line.trim_end().ends_with(['{', '}'])));
            (!call).then_some((rank, found.start()))
        })
    }
}

fn locate(
    workspace: &Workspace,
    buffers: &HashMap<String, BufferInspect>,
    path: &str,
    name: &str,
    definition: bool,
) -> Vec<Value> {
    let files = crate::files::list(workspace.path(), true);
    let paths: Vec<&String> = files.paths.iter().filter(|other| related(path, other)).collect();
    let (Some(declares), Ok(not_before)) = (Declarations::new(name), Regex::new(&format!(r"\b(?:{NOT_BEFORE})$"))) else {
        return Vec::new();
    };
    let part = |ch: char| ch.is_alphanumeric() || ch == '_' || ch == '$';
    let search = |text: &str| -> Vec<(usize, u32, u32)> {
        if !text.contains(name) {
            return Vec::new();
        }
        let mut found = Vec::new();
        for (index, line) in text.lines().enumerate().filter(|(_, line)| line.contains(name)) {
            let mut add = |rank, start: usize| {
                found.push((rank, index as u32, line[..start].encode_utf16().count() as u32));
            };
            if definition {
                if let Some((rank, start)) = declares.on(line, &not_before) {
                    add(rank, start);
                }
                continue;
            }
            for (start, _) in line.match_indices(name) {
                let whole = !line[..start].ends_with(part) && !line[start + name.len()..].starts_with(part);
                if whole {
                    add(0, start);
                }
            }
        }
        found
    };
    let (found, _) = crate::files::in_order(
        &paths,
        &AtomicBool::new(false),
        // A surer definition may be in a later file.
        if definition { usize::MAX } else { LIMIT },
        |path| match buffers.get(*path) {
            Some(buffer) => search(&buffer.text),
            None => match workspace.search_read(path, MAX_FILE as usize) {
                Ok((Some(text), _, _)) => search(&text),
                _ => Vec::new(),
            },
        },
        Vec::len,
    );
    let best = found.iter().flatten().map(|(rank, ..)| *rank).min().unwrap_or(0);
    let width = name.encode_utf16().count() as u32;
    paths
        .iter()
        .zip(found)
        .flat_map(|(path, found)| found.into_iter().map(move |place| (path, place)))
        .filter(|(_, (rank, ..))| *rank == best)
        .take(LIMIT)
        .filter_map(|(path, (_, line, start))| {
            Some(json!({
                "uri": crate::lsp::file_uri(&workspace.path().join(path)).ok()?,
                "range": {
                    "start": {"line": line, "character": start},
                    "end": {"line": line, "character": start + width},
                },
            }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// `file:line` of what `name` leads to from `path`.
    fn from(files: &[(&str, &str)], path: &str, name: &str, definition: bool) -> Vec<String> {
        let temp = tempfile::tempdir().unwrap();
        let root = crate::host::canonicalize(temp.path()).unwrap();
        for (file, text) in files {
            fs::write(root.join(file), text).unwrap();
        }
        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        locate(&workspace, &HashMap::new(), path, name, definition)
            .iter()
            .map(|place| {
                let file = place["uri"].as_str().unwrap().rsplit('/').next().unwrap().to_owned();
                format!("{file}:{}", place["range"]["start"]["line"].as_u64().unwrap() + 1)
            })
            .collect()
    }

    #[test]
    fn declarations_are_found_across_languages() {
        for (file, text, line) in [
            ("a.rs", "// fn total in words\nlet x = total(1);\npub(crate) async fn total(n: u8) -> u8 {\n", 3),
            ("a.rs", "use a::total;\nmacro_rules! total {\n", 2),
            ("a.py", "x = total(1)\nif total(2):\n    pass\ndef total(n):\n", 4),
            ("a.py", "print(total)\ntotal = 3\n", 2),
            ("a.go", "return total(a)\nfunc (r *Row) total(a int) int {\n", 2),
            ("a.go", "fmt.Println(total)\ntotal := 4\n", 2),
            ("a.ts", "await total(1);\nexport function total(a: number) {\n", 2),
            ("a.ts", "this.total(1);\n  total(a: number): void {\n", 2),
            ("a.ts", "foo(total);\nconst total = 1;\n", 2),
            ("a.c", "  total(1);\nstatic int *total(int a)\n{\n", 2),
            ("a.c", "int b = total;\n#define total 4\n", 2),
            ("A.java", "return total(1);\n  public int total(int a) throws X {\n", 2),
            ("a.sh", "total 1\ntotal() {\n", 2),
            ("a.rb", "puts total\n  def total\n", 2),
            ("a.sql", "select * from total;\nCREATE TABLE total (\n", 2),
        ] {
            assert_eq!(from(&[(file, text)], file, "total", true), [format!("{file}:{line}")], "{text}");
        }
    }

    #[test]
    fn a_surer_line_wins_and_other_languages_stay_out() {
        let files = [
            ("a.tsx", "import { row } from './b';\nrow();\nconst it = { row: 1 };\n"),
            ("b.ts", "export function row() {\n}\n"),
            ("c.py", "def row():\n    pass\n"),
        ];
        assert_eq!(from(&files, "a.tsx", "row", true), ["b.ts:1"]);
        assert_eq!(from(&files, "a.tsx", "row", false), ["a.tsx:1", "a.tsx:2", "a.tsx:3", "b.ts:1"]);
    }

    #[test]
    fn the_word_is_whole_wherever_the_cursor_is_in_it() {
        let text = "é = $row_1.of(2)";
        let at = |character| word_at(text, LspPosition { line: 0, character });
        assert_eq!(at(4), Some("$row_1"));
        assert_eq!(at(7), Some("$row_1"));
        assert_eq!(at(10), Some("$row_1"));
        assert_eq!(at(14), None);
        assert_eq!(at(2), None);
        assert_eq!(word_at(text, LspPosition { line: 3, character: 0 }), None);
    }
}
