//! Named SSH destinations from the client's user configuration.

use crate::{Target, remote_parts};
use anyhow::{Context, Result, ensure};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

pub fn load() -> Result<BTreeMap<String, String>> {
    let directory = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            cfg!(windows)
                .then(|| env::var_os("APPDATA"))
                .flatten()
                .map(PathBuf::from)
        })
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")));
    let Some(directory) = directory else {
        return Ok(BTreeMap::new());
    };
    let path = directory.join("outpost/remotes.json");
    match fs::read(&path) {
        Ok(contents) => {
            serde_json::from_slice(&contents).with_context(|| format!("parse {}", path.display()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error).with_context(|| format!("read {}", path.display())),
    }
}

/// The hosts that `remotes.json` and the user's OpenSSH settings name, without
/// patterns, in the order of the files.
pub fn hosts() -> Vec<String> {
    let mut found: Vec<String> = load()
        .unwrap_or_default()
        .values()
        .filter(|destination| !destination.starts_with("container:"))
        .filter_map(|destination| remote_parts(destination).map(|(host, _)| host.to_owned()))
        .collect();
    let home = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE").filter(|_| cfg!(windows)));
    if let Some(home) = home {
        let folder = PathBuf::from(home).join(".ssh");
        config_hosts(&folder, &folder.join("config"), 0, &mut found);
    }
    let mut seen = BTreeSet::new();
    found.retain(|host| seen.insert(host.clone()));
    found
}

/// Adds the hosts of one OpenSSH settings file and of those it includes.
fn config_hosts(folder: &Path, file: &Path, depth: usize, found: &mut Vec<String>) {
    let Ok(text) = fs::read_to_string(file) else { return };
    for line in text.lines() {
        let line = line.trim();
        let Some((word, rest)) = line.split_once(|letter: char| letter.is_whitespace() || letter == '=') else {
            continue;
        };
        let names = rest.trim_matches(|letter: char| letter.is_whitespace() || letter == '=').split_whitespace();
        let names = names.map(|name| name.trim_matches('"'));
        if word.eq_ignore_ascii_case("host") {
            found.extend(names.filter(|name| !name.contains(['*', '?', '!'])).map(str::to_owned));
        } else if word.eq_ignore_ascii_case("include") && depth < 4 {
            for name in names {
                let name = name.strip_prefix("~/.ssh/").unwrap_or(name);
                let path = folder.join(name);
                // `config.d/*` is the pattern that people use.
                let Some(within) = name.strip_suffix('*').map(|rest| folder.join(rest)) else {
                    config_hosts(folder, &path, depth + 1, found);
                    continue;
                };
                let mut files: Vec<_> = fs::read_dir(&within)
                    .map(|entries| entries.filter_map(|entry| Some(entry.ok()?.path())).collect())
                    .unwrap_or_default();
                files.sort();
                for file in files {
                    config_hosts(folder, &file, depth + 1, found);
                }
            }
        }
    }
}

pub(crate) fn lookup(remotes: &BTreeMap<String, String>, name: &str) -> Result<Target> {
    let destination = remotes
        .get(name)
        .with_context(|| format!("unknown saved remote {name:?}"))?;
    if destination.starts_with("container:") {
        return Target::parse(destination);
    }
    let (host, path) =
        remote_parts(destination).context("saved remote must use [user@]host:path")?;
    ensure!(!path.contains('\0'), "remote path contains a NUL byte");
    Target::ssh(host, path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_hosts_of_ssh_settings_and_of_the_files_they_include() {
        let folder = env::temp_dir().join(format!("outpost-ssh-hosts-{}", std::process::id()));
        fs::create_dir_all(folder.join("config.d")).unwrap();
        fs::write(
            folder.join("config"),
            "Include config.d/*\n# Host old\nHost lab \"build\" lab\n  HostName 10.0.0.2\nHost *.example.com !bad *\nhost=pier\nInclude config\n",
        )
        .unwrap();
        fs::write(folder.join("config.d/work"), "Host work\n\tUser dev\n").unwrap();
        let mut found = Vec::new();
        config_hosts(&folder, &folder.join("config"), 4, &mut found);
        assert_eq!(found, ["lab", "build", "lab", "pier"]);
        found.clear();
        config_hosts(&folder, &folder.join("config"), 3, &mut found);
        assert_eq!(found[..2], ["work", "lab"]);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn resolves_named_remotes_without_expanding_the_remote_path() {
        let remotes = BTreeMap::from([
            ("lab".into(), "dev@[::1]:~/my project".into()),
            ("local".into(), "./foo".into()),
            ("invalid".into(), "-bad:project".into()),
            ("box".into(), "container:devbox:/workspaces/app".into()),
        ]);
        assert_eq!(
            lookup(&remotes, "lab").unwrap(),
            Target::Ssh {
                host: "dev@[::1]".into(),
                path: "~/my project".into()
            }
        );
        assert_eq!(
            lookup(&remotes, "box").unwrap(),
            Target::Container {
                container: "devbox".into(),
                path: "/workspaces/app".into()
            }
        );
        assert!(lookup(&remotes, "other").is_err());
        assert!(lookup(&remotes, "local").is_err());
        assert!(lookup(&remotes, "invalid").is_err());
    }
}
