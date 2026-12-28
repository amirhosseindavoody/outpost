//! Branches and tags, and switching between branches.

use super::{git, git_output, require_work_tree};
use crate::workspace::Workspace;
use anyhow::{Result, bail, ensure};
use outpost_protocol::{GitBranch, GitBranchKind, GitReply};

/// How many names are listed, the newest commits first.
const LIMIT: usize = 2000;

pub fn branches(workspace: &Workspace) -> Result<GitReply> {
    require_work_tree(workspace.path())?;
    let count = format!("--count={}", LIMIT + 1);
    let raw = git(
        workspace,
        [
            "for-each-ref",
            "--sort=-committerdate",
            count.as_str(),
            "--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(symref)%1f%(HEAD)\
             %1f%(worktreepath)%1f%(upstream:short)%1f%(upstream:track,nobracket)\
             %1f%(committerdate:unix)%1f%(*committerdate:unix)%1f%(subject)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )?;
    let raw = String::from_utf8_lossy(&raw);
    let mut branches: Vec<GitBranch> = raw.lines().filter_map(parse).collect();
    let truncated = raw.lines().count() > LIMIT;
    branches.truncate(LIMIT);
    Ok(GitReply::Branches {
        current: current(workspace)?,
        branches,
        truncated,
    })
}

/// The branch HEAD is on, one without commits included.
fn current(workspace: &Workspace) -> Result<Option<String>> {
    let output = git_output(workspace.path(), ["symbolic-ref", "-q", "--short", "HEAD"])?;
    let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok((output.status.success() && !name.is_empty()).then_some(name))
}

fn parse(line: &str) -> Option<GitBranch> {
    let mut fields = line.splitn(11, '\x1f');
    let mut field = || fields.next();
    let refname = field()?;
    let (sha, peeled, symref) = (field()?, field()?, field()?);
    let (head, worktree, upstream, track) = (field()?, field()?, field()?, field()?);
    let (date, peeled_date, summary) = (field()?, field()?, field()?);
    // `origin/HEAD` only points at another name in the list.
    if !symref.is_empty() {
        return None;
    }
    let (kind, name) = if let Some(name) = refname.strip_prefix("refs/heads/") {
        (GitBranchKind::Local, name)
    } else if let Some(name) = refname.strip_prefix("refs/remotes/") {
        (GitBranchKind::Remote, name)
    } else {
        (GitBranchKind::Tag, refname.strip_prefix("refs/tags/")?)
    };
    let is_current = head == "*";
    let (ahead, behind) = track_counts(track);
    Some(GitBranch {
        name: name.to_owned(),
        kind,
        // An annotated tag is an object of its own; its commit is what counts.
        sha: if peeled.is_empty() { sha } else { peeled }.to_owned(),
        summary: summary.to_owned(),
        date_unix: date
            .parse()
            .or_else(|_| peeled_date.parse())
            .unwrap_or_default(),
        is_current,
        elsewhere: !is_current && !worktree.is_empty(),
        upstream: (!upstream.is_empty()).then(|| upstream.to_owned()),
        ahead,
        behind,
    })
}

/// Reads `ahead 2, behind 1`; `gone` and nothing at all are zeros.
fn track_counts(track: &str) -> (u32, u32) {
    let count = |word: &str| {
        track
            .split(", ")
            .find_map(|part| part.strip_prefix(word)?.trim().parse().ok())
            .unwrap_or(0)
    };
    (count("ahead"), count("behind"))
}

fn check_name(workspace: &Workspace, name: &str) -> Result<()> {
    ensure!(
        !name.starts_with('-') && !name.contains(['\0', '\n']),
        "invalid branch name"
    );
    let output = git_output(workspace.path(), ["check-ref-format", "--branch", name])?;
    ensure!(output.status.success(), "invalid branch name: {name}");
    Ok(())
}

fn has_ref(workspace: &Workspace, name: &str) -> Result<bool> {
    let output = git_output(workspace.path(), ["show-ref", "--verify", "--quiet", name])?;
    Ok(output.status.success())
}

/// Checks out `name`. A remote branch gets a local one that follows it, or
/// the local one it already has.
pub fn switch(
    workspace: &Workspace,
    name: &str,
    create: bool,
    from: Option<&str>,
) -> Result<GitReply> {
    require_work_tree(workspace.path())?;
    check_name(workspace, name)?;
    let mut branch = name.to_owned();
    if create {
        let mut args = vec!["switch", "--create", name];
        if let Some(from) = from {
            super::validate_rev(from)?;
            args.extend(["--no-track", from]);
        }
        git(workspace, args)?;
    } else if has_ref(workspace, &format!("refs/heads/{name}"))? {
        git(workspace, ["switch", "--no-guess", name])?;
    } else if has_ref(workspace, &format!("refs/remotes/{name}"))? {
        let Some((_, local)) = name.split_once('/') else {
            bail!("invalid branch name: {name}");
        };
        if has_ref(workspace, &format!("refs/heads/{local}"))? {
            git(workspace, ["switch", "--no-guess", local])?;
        } else {
            git(workspace, ["switch", "--create", local, "--track", name])?;
        }
        branch = local.to_owned();
    } else if has_ref(workspace, &format!("refs/tags/{name}"))? {
        git(workspace, ["switch", "--detach", name])?;
    } else {
        bail!("no branch named {name}");
    }
    Ok(GitReply::Switch { branch })
}

#[cfg(test)]
mod tests {
    use super::super::tests::{git, write};
    use super::*;

    fn list(workspace: &Workspace) -> (Option<String>, Vec<GitBranch>) {
        let GitReply::Branches {
            current, branches, ..
        } = branches(workspace).unwrap()
        else {
            unreachable!()
        };
        (current, branches)
    }

    #[test]
    fn lists_and_switches_branches() {
        let dir = tempfile::tempdir().unwrap();
        let (origin, clone) = (dir.path().join("origin"), dir.path().join("clone"));
        std::fs::create_dir(&origin).unwrap();
        git(&origin, &["init", "-b", "main"]);
        let unborn = Workspace::open(origin.to_str().unwrap()).unwrap();
        assert_eq!(list(&unborn), (Some("main".into()), vec![]));
        write(&origin, "a", "1\n");
        git(&origin, &["add", "."]);
        git(&origin, &["commit", "-m", "First"]);
        git(&origin, &["tag", "-a", "v1", "-m", "One"]);
        git(&origin, &["branch", "feature/tree"]);
        git(dir.path(), &["clone", "-q", "origin", "clone"]);
        write(&clone, "a", "2\n");
        git(&clone, &["commit", "-am", "Second"]);
        git(&clone, &["worktree", "add", "-b", "side", "../side"]);

        let workspace = Workspace::open(clone.to_str().unwrap()).unwrap();
        let (current, all) = list(&workspace);
        assert_eq!(current.as_deref(), Some("main"));
        let find = |name: &str| all.iter().find(|b| b.name == name).unwrap();
        let main = find("main");
        assert!(main.is_current && !main.elsewhere);
        assert_eq!((main.ahead, main.behind), (1, 0));
        assert_eq!(main.upstream.as_deref(), Some("origin/main"));
        assert_eq!(main.summary, "Second");
        assert!(find("side").elsewhere);
        assert_eq!(find("origin/feature/tree").kind, GitBranchKind::Remote);
        assert_eq!(find("v1").sha, find("origin/main").sha);
        assert!(find("v1").date_unix > 0);
        assert!(all.iter().all(|b| !b.name.ends_with("HEAD")));

        let go =
            |name: &str, create: bool, from: Option<&str>| switch(&workspace, name, create, from);
        // A remote branch gets a local one that follows it.
        let GitReply::Switch { branch } = go("origin/feature/tree", false, None).unwrap() else {
            unreachable!()
        };
        assert_eq!(branch, "feature/tree");
        let (current, all) = list(&workspace);
        assert_eq!(current.as_deref(), Some("feature/tree"));
        let tree = all.iter().find(|b| b.is_current).unwrap();
        assert_eq!(tree.upstream.as_deref(), Some("origin/feature/tree"));

        go("fix", true, Some("main")).unwrap();
        assert_eq!(list(&workspace).0.as_deref(), Some("fix"));
        go("v1", false, None).unwrap();
        assert_eq!(list(&workspace).0, None);
        go("main", false, None).unwrap();

        // Git's own words when a switch would lose changes.
        write(&clone, "a", "unsaved\n");
        let refused = go("feature/tree", false, None).unwrap_err().to_string();
        assert!(refused.contains("would be overwritten"), "{refused}");
        assert!(go("side", false, None).is_err());
        assert!(go("nothing", false, None).is_err());
        assert!(go("--orphan", true, None).is_err());
        assert!(go("a b", true, None).is_err());
    }
}
