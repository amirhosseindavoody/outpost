//! `files.exclude` of a workspace's settings: files and folders that search,
//! Quick Open and the explorer leave out, whatever the ignore rules say.
//!
//! ```json
//! {"files": {"exclude": ["*.snap", "fixtures/**"]}}
//! ```
//!
//! The object other editors write, `{"**/*.snap": true}`, works too.

use crate::search::PathFilter;
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::path::Path;

pub struct Exclude {
    filter: PathFilter,
    /// The patterns as written, to tell when they changed.
    pub key: String,
}

impl Exclude {
    /// What the workspace at `root` leaves out, if anything. Settings that
    /// can't be read leave out nothing.
    pub fn of(root: &Path) -> Option<Self> {
        if !root.join(".outpost/settings.json").is_file() {
            return None;
        }
        let settings = crate::workspace::Workspace::open(root.to_str()?)
            .and_then(|workspace| workspace.read_workspace_config())
            .ok()?;
        Self::parse(&settings)
    }

    pub fn parse(settings: &str) -> Option<Self> {
        let patterns = patterns(&serde_json::from_str(settings).ok()?).ok()?;
        if patterns.is_empty() {
            return None;
        }
        Some(Self {
            filter: PathFilter::new(&[], &patterns).ok()?,
            key: patterns.join("\n"),
        })
    }

    /// Whether the entry itself is left out. Walks and listings don't go into
    /// a folder that is.
    pub fn leaves_out(&self, path: &str) -> bool {
        !self.filter.matches(path)
    }
}

/// The patterns of `files.exclude`: a list, or an object with those set to true.
fn patterns(settings: &Value) -> Result<Vec<String>> {
    let Some(value) = settings
        .pointer("/files/exclude")
        .filter(|value| !value.is_null())
    else {
        return Ok(Vec::new());
    };
    match value {
        Value::Array(patterns) => patterns
            .iter()
            .map(|pattern| {
                pattern
                    .as_str()
                    .map(str::to_owned)
                    .context("files exclude entries must be strings")
            })
            .collect(),
        Value::Object(patterns) => Ok(patterns
            .iter()
            .filter(|(_, on)| **on == Value::Bool(true))
            .map(|(pattern, _)| pattern.clone())
            .collect()),
        _ => anyhow::bail!("files exclude must be a list of patterns"),
    }
}

/// Refuses settings whose `files` can't be followed.
pub fn validate(settings: &Value) -> Result<()> {
    if let Some(files) = settings.get("files") {
        ensure!(files.is_object(), "files settings must be a JSON object");
    }
    PathFilter::new(&[], &patterns(settings)?).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn both_forms_are_read_and_bad_ones_refused() {
        let list = Exclude::parse(r#"{"files":{"exclude":["*.snap","out/"]}}"#).unwrap();
        assert!(list.leaves_out("a/b.snap") && list.leaves_out("out/x"));
        assert!(!list.leaves_out("src/a.rs"));
        let object = Exclude::parse(r#"{"files":{"exclude":{"**/*.snap":true,"src":false}}}"#);
        let object = object.unwrap();
        assert!(object.leaves_out("a/b.snap") && !object.leaves_out("src"));
        assert!(Exclude::parse("{}").is_none());
        for bad in [
            r#"{"files":[]}"#,
            r#"{"files":{"exclude":"x"}}"#,
            r#"{"files":{"exclude":[3]}}"#,
            r#"{"files":{"exclude":["a{"]}}"#,
        ] {
            assert!(validate(&serde_json::from_str(bad).unwrap()).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_file_list_and_the_explorer_leave_them_out() {
        let temp = tempfile::tempdir().unwrap();
        let root = crate::host::canonicalize(temp.path()).unwrap();
        for folder in ["src", "fixtures/deep", ".outpost"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        for file in ["src/a.rs", "src/a.snap", "fixtures/deep/x"] {
            fs::write(root.join(file), "").unwrap();
        }
        let settings = root.join(".outpost/settings.json");
        fs::write(&settings, r#"{"files":{"exclude":["*.snap","fixtures"]}}"#).unwrap();
        let listed = |respect| crate::files::list(&root, respect).paths.clone();
        assert_eq!(listed(true), [".outpost/settings.json", "src/a.rs"]);
        assert_eq!(listed(false).len(), 4, "the whole folder can still be searched");
        let names = |path: &str| -> Vec<String> {
            let workspace = crate::workspace::Workspace::open(root.to_str().unwrap()).unwrap();
            let entries = workspace.list(path).unwrap();
            entries.into_iter().map(|entry| entry.name).collect()
        };
        assert_eq!(names("."), [".outpost", "src"]);
        assert_eq!(names("src"), ["a.rs"]);
    }
}
