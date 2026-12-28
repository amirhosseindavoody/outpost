//! Which commit last changed each line of a file.

use super::{git_command, has_head, relative_path, repository_prefix, validate};
use crate::workspace::Workspace;
use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{GitBlameCommit, GitBlameLines, GitReply};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::Stdio;

/// The longest text blamed: what an ordinary editor tab holds.
const TEXT_LIMIT: usize = 1024 * 1024;
/// Git writes a header for every line, so its output is longer than the text.
const OUTPUT_LIMIT: u64 = 32 * 1024 * 1024;

/// Blames `path` as it is on disk, or as `text` when that is given.
pub fn blame(workspace: &Workspace, path: &str, text: Option<&str>) -> Result<GitReply> {
    let Some(prefix) = repository_prefix(workspace)? else {
        bail!("open a Git repository first");
    };
    validate(path)?;
    ensure!(
        text.is_none_or(|text| text.len() <= TEXT_LIMIT),
        "blame stops at 1 MiB"
    );
    if !has_head(workspace)? {
        return Ok(GitReply::Blame {
            commits: Vec::new(),
            lines: Vec::new(),
        });
    }
    let mut args = vec!["blame", "--incremental"];
    if text.is_some() {
        args.extend(["--contents", "-"]);
    }
    args.extend(["--", path]);
    let mut child = git_command(workspace.path(), args)
        .stdin(if text.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("launch Git")?;
    let stdin = child.stdin.take();
    let mut stdout = child.stdout.take().context("capture Git stdout")?;
    let mut bytes = Vec::new();
    std::thread::scope(|scope| {
        // Git reads the text before it writes, but a pipe holds little, so
        // the two go side by side.
        if let (Some(mut stdin), Some(text)) = (stdin, text) {
            scope.spawn(move || stdin.write_all(text.as_bytes()));
        }
        stdout
            .by_ref()
            .take(OUTPUT_LIMIT + 1)
            .read_to_end(&mut bytes)
    })?;
    if bytes.len() as u64 > OUTPUT_LIMIT {
        let _ = child.kill();
        let _ = child.wait();
        bail!("this file has too much history to blame");
    }
    drop(stdout);
    let output = child.wait_with_output().context("wait for Git")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("no such path") {
            // A new file: nothing in it is committed.
            return Ok(GitReply::Blame {
                commits: Vec::new(),
                lines: Vec::new(),
            });
        }
        bail!("Git: {}", stderr.trim());
    }
    let (commits, lines) = parse(&String::from_utf8_lossy(&bytes), path, &prefix)?;
    Ok(GitReply::Blame { commits, lines })
}

/// Reads `git blame --incremental`: a header per run of lines, then the
/// commit's details the first time that commit shows, then `filename`.
fn parse(
    raw: &str,
    path: &str,
    prefix: &Path,
) -> Result<(Vec<GitBlameCommit>, Vec<GitBlameLines>)> {
    let mut commits: Vec<GitBlameCommit> = Vec::new();
    let mut known: HashMap<String, usize> = HashMap::new();
    let mut lines: Vec<GitBlameLines> = Vec::new();
    let mut open: Option<GitBlameLines> = None;
    for line in raw.lines() {
        let (word, rest) = line.split_once(' ').unwrap_or((line, ""));
        let Some(run) = open else {
            let mut numbers = rest.split(' ').skip(1);
            let mut number = || numbers.next().and_then(|part| part.parse::<u32>().ok());
            let (Some(start), Some(count)) = (number(), number()) else {
                bail!("unexpected output from git blame");
            };
            let commit = *known.entry(word.to_owned()).or_insert_with(|| {
                commits.push(GitBlameCommit {
                    sha: word.to_owned(),
                    author: String::new(),
                    date_unix: 0,
                    summary: String::new(),
                    original_path: None,
                });
                commits.len() - 1
            });
            open = Some(GitBlameLines {
                start: start.saturating_sub(1),
                count,
                commit: u32::try_from(commit).context("too many commits")?,
            });
            continue;
        };
        let commit = &mut commits[run.commit as usize];
        match word {
            "author" => commit.author = rest.to_owned(),
            "author-time" => commit.date_unix = rest.parse().unwrap_or(0),
            "summary" => commit.summary = rest.to_owned(),
            "filename" => {
                commit.original_path =
                    relative_path(rest.as_bytes(), prefix).filter(|old| old != path);
                lines.push(run);
                open = None;
            }
            _ => {}
        }
    }
    lines.sort_by_key(|run| run.start);
    // Neighbours of one commit are one run to whoever draws them.
    lines.dedup_by(|next, last| {
        let joins = next.commit == last.commit && last.start + last.count == next.start;
        if joins {
            last.count += next.count;
        }
        joins
    });
    Ok((commits, lines))
}

#[cfg(test)]
mod tests {
    use super::super::tests::{git, write};
    use super::*;

    fn runs(reply: &GitReply) -> Vec<(u32, u32, String)> {
        let GitReply::Blame { commits, lines } = reply else {
            panic!("not a blame: {reply:?}");
        };
        lines
            .iter()
            .map(|run| {
                let summary = commits[run.commit as usize].summary.clone();
                (run.start, run.count, summary)
            })
            .collect()
    }

    #[test]
    fn names_the_commit_behind_every_line() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git(root, &["init", "-b", "main"]);
        write(root, "src/old.rs", "one\ntwo\nthree\n");
        git(root, &["add", "."]);
        git(root, &["commit", "-m", "Start"]);
        git(root, &["mv", "src/old.rs", "src/new.rs"]);
        git(root, &["commit", "-m", "Rename"]);
        write(root, "src/new.rs", "one\n2\nthree\n");
        git(root, &["commit", "-am", "Change two"]);

        let workspace = Workspace::open(root.to_str().unwrap()).unwrap();
        let reply = blame(&workspace, "src/new.rs", None).unwrap();
        assert_eq!(
            runs(&reply),
            vec![
                (0, 1, "Start".into()),
                (1, 1, "Change two".into()),
                (2, 1, "Start".into()),
            ]
        );
        let GitReply::Blame { commits, .. } = &reply else {
            unreachable!()
        };
        let start = commits.iter().find(|c| c.summary == "Start").unwrap();
        assert_eq!(start.author, "Dev");
        assert!(start.date_unix > 0);
        assert_eq!(start.original_path.as_deref(), Some("src/old.rs"));

        // Unsaved text: what is new belongs to no commit.
        let edited = blame(&workspace, "src/new.rs", Some("one\nnew\n2\nthree\n")).unwrap();
        let GitReply::Blame { commits, lines } = &edited else {
            unreachable!()
        };
        assert_eq!(lines.len(), 4);
        assert!(
            commits[lines[1].commit as usize]
                .sha
                .bytes()
                .all(|b| b == b'0')
        );

        // The workspace is a folder of the repository.
        let nested = Workspace::open(root.join("src").to_str().unwrap()).unwrap();
        assert_eq!(runs(&blame(&nested, "new.rs", None).unwrap()).len(), 3);

        write(root, "fresh.rs", "x\n");
        assert_eq!(runs(&blame(&workspace, "fresh.rs", None).unwrap()), vec![]);
        assert!(blame(&workspace, "../x", None).is_err());
    }
}
