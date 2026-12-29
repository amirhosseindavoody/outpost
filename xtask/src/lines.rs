//! The limit on how long a source file may be. Files that were longer when
//! the limit came are listed in `lines.txt` with the length they had: they may
//! shrink, not grow, and leave the list once they fit.

use anyhow::{Context, Result};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::Command;

const LIMIT: usize = 1500;
const LIST: &str = "xtask/lines.txt";

pub fn check(root: &Path, update: bool) -> Result<bool> {
    let listed = parse(&fs::read_to_string(root.join(LIST)).context(LIST)?)?;
    let sizes = sizes(root)?;
    if update {
        let kept: String = listed
            .iter()
            .filter_map(|(path, limit)| {
                let lines = (*sizes.get(path)?).min(*limit);
                (lines > LIMIT).then(|| format!("{lines} {path}\n"))
            })
            .collect();
        fs::write(root.join(LIST), kept)?;
    }
    let problems = problems(&sizes, &listed);
    for problem in &problems {
        println!("{problem}");
    }
    if problems.is_empty() {
        println!(
            "{} source files, {} still over {LIMIT} lines",
            sizes.len(),
            sizes.values().filter(|lines| **lines > LIMIT).count()
        );
    }
    Ok(problems.is_empty())
}

fn parse(text: &str) -> Result<BTreeMap<String, usize>> {
    text.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            let (lines, path) = line.split_once(' ').context("a line is `<lines> <path>`")?;
            Ok((path.to_owned(), lines.parse()?))
        })
        .collect()
}

fn problems(sizes: &BTreeMap<String, usize>, listed: &BTreeMap<String, usize>) -> Vec<String> {
    sizes
        .iter()
        .filter_map(|(path, lines)| {
            let limit = listed.get(path).copied().unwrap_or(LIMIT);
            (*lines > limit).then(|| {
                format!("{path} has {lines} lines, over its limit of {limit}: move a part of it to a module of its own")
            })
        })
        .collect()
}

/// The lines of every source file Git tracks, tests apart: a long test file
/// is a list, not a tangle.
fn sizes(root: &Path) -> Result<BTreeMap<String, usize>> {
    let output = Command::new("git")
        .args(["ls-files", "-z", "*.rs", "*.ts", "*.tsx"])
        .current_dir(root)
        .output()
        .context("list the files with Git")?;
    let paths = String::from_utf8(output.stdout)?;
    let mut sizes = BTreeMap::new();
    for path in paths.split('\0').filter(|path| !path.is_empty()) {
        if path.contains("/tests/") || path.contains(".test.") || path.contains(".live.") {
            continue;
        }
        let text = fs::read_to_string(root.join(path)).with_context(|| path.to_owned())?;
        sizes.insert(path.to_owned(), text.lines().count());
    }
    Ok(sizes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_listed_file_may_shrink_and_a_new_one_may_not_pass_the_limit() {
        let map = |pairs: &[(&str, usize)]| {
            pairs
                .iter()
                .map(|(path, lines)| (path.to_string(), *lines))
                .collect::<BTreeMap<_, _>>()
        };
        let listed = map(&[("big.rs", 3000)]);
        assert!(problems(&map(&[("big.rs", 2999), ("new.rs", LIMIT)]), &listed).is_empty());
        let found = problems(&map(&[("big.rs", 3001), ("new.rs", LIMIT + 1)]), &listed);
        assert_eq!(found.len(), 2);
        assert_eq!(parse("3000 big.rs\n").unwrap(), listed);
    }
}
