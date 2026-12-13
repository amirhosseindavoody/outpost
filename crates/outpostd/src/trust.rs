use anyhow::{Context, Result};
use outpost_protocol::TrustChoice;
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct EnvironmentReport {
    pub kind: &'static str,
    pub path: Option<PathBuf>,
    pub applicable: bool,
}

static TRUST_IO: Mutex<()> = Mutex::new(());

pub fn choice_for(root: &Path) -> TrustChoice {
    let Some(key) = root.to_str() else {
        return TrustChoice::Restricted;
    };
    let _guard = TRUST_IO.lock().unwrap_or_else(|error| error.into_inner());
    read_map().get(key).copied().unwrap_or(TrustChoice::Restricted)
}

pub fn set_choice(root: &Path, choice: TrustChoice) -> Result<()> {
    let key = root
        .to_str()
        .context("workspace path must be UTF-8")?
        .to_owned();
    let path = trust_path().context("workspace trust file is unavailable")?;
    let _guard = TRUST_IO.lock().unwrap_or_else(|error| error.into_inner());
    let mut map = read_map();
    map.insert(key, choice);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string(&map)?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, text)?;
    fs::rename(temporary, path)?;
    Ok(())
}

pub fn is_trusted(root: &Path) -> bool {
    choice_for(root) == TrustChoice::Trusted
}

pub fn detect(root: &Path) -> EnvironmentReport {
    if let Some(path) = venv_bin(root) {
        return EnvironmentReport {
            kind: "venv",
            path: Some(path),
            applicable: true,
        };
    }
    if root.join("poetry.lock").is_file() || file_contains(&root.join("pyproject.toml"), "[tool.poetry]") {
        return EnvironmentReport {
            kind: "poetry",
            path: None,
            applicable: false,
        };
    }
    if root.join("Pipfile").is_file() {
        return EnvironmentReport {
            kind: "pipenv",
            path: None,
            applicable: false,
        };
    }
    if root.join("mise.toml").is_file() || root.join(".mise.toml").is_file() {
        return EnvironmentReport {
            kind: "mise",
            path: None,
            applicable: false,
        };
    }
    if root.join(".envrc").is_file() {
        return EnvironmentReport {
            kind: "direnv",
            path: None,
            applicable: false,
        };
    }
    EnvironmentReport {
        kind: "none",
        path: None,
        applicable: false,
    }
}

pub fn terminal_env(root: &Path, choice: TrustChoice) -> Vec<(String, String)> {
    if choice != TrustChoice::Trusted {
        return Vec::new();
    }
    let report = detect(root);
    let Some(bin) = report.path.filter(|_| report.applicable) else {
        return Vec::new();
    };
    let mut pairs = vec![(
        "VIRTUAL_ENV".to_owned(),
        bin.parent()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
    )];
    if let Some(path) = prepend_path(&bin) {
        pairs.push(("PATH".to_owned(), path));
    }
    pairs
}

fn venv_bin(root: &Path) -> Option<PathBuf> {
    for name in ["bin", "Scripts"] {
        let path = root.join(".venv").join(name);
        if path.is_dir() {
            return Some(path);
        }
    }
    None
}

fn file_contains(path: &Path, needle: &str) -> bool {
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut bytes = [0_u8; 65_536];
    let Ok(count) = file.read(&mut bytes) else {
        return false;
    };
    String::from_utf8_lossy(&bytes[..count]).contains(needle)
}

fn prepend_path(bin: &Path) -> Option<String> {
    let mut parts = vec![bin.to_owned()];
    if let Some(path) = env::var_os("PATH") {
        parts.extend(env::split_paths(&path));
    }
    env::join_paths(parts).ok()?.into_string().ok()
}

fn trust_path() -> Option<PathBuf> {
    if let Some(config) = env::var_os("OUTPOST_CONFIG") {
        return Path::new(&config)
            .parent()
            .map(|dir| dir.join("workspace-trust.json"));
    }
    let base = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| {
            env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|home| home.is_absolute())
                .map(|home| home.join(".config"))
        })?;
    Some(base.join("outpost/workspace-trust.json"))
}

fn read_map() -> BTreeMap<String, TrustChoice> {
    let Some(path) = trust_path() else {
        return BTreeMap::new();
    };
    let Ok(text) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let path = env::temp_dir().join(format!("outpost-trust-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn prefers_a_local_venv_over_other_markers() {
        let root = scratch("venv");
        fs::write(root.join("poetry.lock"), "").unwrap();
        fs::write(root.join(".envrc"), "use flake").unwrap();
        fs::create_dir_all(root.join(".venv/bin")).unwrap();
        let report = detect(&root);
        assert_eq!(report.kind, "venv");
        assert!(report.applicable);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_poetry_pipenv_mise_and_direnv_without_running_them() {
        let poetry = scratch("poetry");
        fs::write(poetry.join("pyproject.toml"), "[tool.poetry]\nname='demo'\n").unwrap();
        assert_eq!(detect(&poetry).kind, "poetry");
        assert!(!detect(&poetry).applicable);

        let pipenv = scratch("pipenv");
        fs::write(pipenv.join("Pipfile"), "").unwrap();
        assert_eq!(detect(&pipenv).kind, "pipenv");

        let mise = scratch("mise");
        fs::write(mise.join(".mise.toml"), "").unwrap();
        assert_eq!(detect(&mise).kind, "mise");

        let direnv = scratch("direnv");
        fs::write(direnv.join(".envrc"), "").unwrap();
        assert_eq!(detect(&direnv).kind, "direnv");

        let _ = fs::remove_dir_all(poetry);
        let _ = fs::remove_dir_all(pipenv);
        let _ = fs::remove_dir_all(mise);
        let _ = fs::remove_dir_all(direnv);
    }
}
