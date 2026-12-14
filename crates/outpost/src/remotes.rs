//! Named SSH destinations from the client's user configuration.

use crate::{Target, remote_parts};
use anyhow::{Context, Result, ensure};
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::PathBuf;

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
