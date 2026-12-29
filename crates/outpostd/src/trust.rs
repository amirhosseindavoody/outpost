#![allow(clippy::disallowed_methods, reason = "writes which folders are trusted")]

use anyhow::{Context, Result};
use outpost_protocol::TrustChoice;
use std::collections::{BTreeMap, HashMap};
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{ChildStdout, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const ACTIVATION_TIMEOUT: Duration = Duration::from_secs(5);
const ACTIVATION_OUTPUT_LIMIT: usize = 1024 * 1024;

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
    read_map()
        .get(key)
        .copied()
        .unwrap_or(TrustChoice::Restricted)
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
    if poetry_project(root) {
        return EnvironmentReport {
            kind: "poetry",
            path: None,
            applicable: false,
        };
    }
    if pipenv_project(root) {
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

/// What a program started for the workspace gets on top of the daemon's
/// environment; an error when the workspace is blocked.
pub fn workspace_env(workspace: &crate::workspace::Workspace) -> Result<Vec<(String, String)>> {
    let choice = choice_for(workspace.path());
    if choice == TrustChoice::Blocked {
        anyhow::bail!("workspace is blocked");
    }
    Ok(terminal_env(workspace.path(), choice))
}

pub fn terminal_env(root: &Path, choice: TrustChoice) -> Vec<(String, String)> {
    let path = env::var_os("PATH");
    load_terminal_env(root, choice, path.as_deref(), ACTIVATION_TIMEOUT)
}

type Environment = Vec<(String, String)>;

/// [`terminal_env`] of a workspace, kept for a minute since some tools take a
/// while to say it.
pub fn kept_env(root: &Path) -> Environment {
    static KEPT: LazyLock<Mutex<HashMap<PathBuf, (Instant, Environment)>>> =
        LazyLock::new(Mutex::default);
    const AGE: Duration = Duration::from_secs(60);
    if let Some((read, environment)) = KEPT.lock().unwrap().get(root)
        && read.elapsed() < AGE
    {
        return environment.clone();
    }
    let environment = terminal_env(root, choice_for(root));
    let mut kept = KEPT.lock().unwrap();
    kept.retain(|_, (read, _)| read.elapsed() < AGE);
    kept.insert(root.to_owned(), (Instant::now(), environment.clone()));
    environment
}

fn load_terminal_env(
    root: &Path,
    choice: TrustChoice,
    path_var: Option<&OsStr>,
    timeout: Duration,
) -> Vec<(String, String)> {
    if choice != TrustChoice::Trusted {
        return Vec::new();
    }
    let mut pairs = venv_env(root);
    for (program, args) in tool_venv_commands(root) {
        let Some(output) = run_on_path(root, program, args, path_var, timeout) else {
            continue;
        };
        let Some((venv, bin)) = venv_from_tool_output(root, &output) else {
            continue;
        };
        pairs = assign_venv(pairs, &venv, &bin);
    }
    for (program, args) in activation_commands(root) {
        let Some(output) = run_on_path(root, program, args, path_var, timeout) else {
            continue;
        };
        pairs = merge_env(pairs, parse_env_json(&output));
    }
    pairs
}

fn poetry_project(root: &Path) -> bool {
    root.join("poetry.lock").is_file()
        || file_contains(&root.join("pyproject.toml"), "[tool.poetry]")
}

fn pipenv_project(root: &Path) -> bool {
    root.join("Pipfile").is_file()
}

fn tool_venv_commands(root: &Path) -> Vec<(&'static str, &'static [&'static str])> {
    let mut commands: Vec<(&'static str, &'static [&'static str])> = Vec::new();
    if pipenv_project(root) {
        commands.push(("pipenv", &["--venv"]));
    }
    if poetry_project(root) {
        commands.push(("poetry", &["env", "info", "--path"]));
    }
    commands
}

fn venv_from_tool_output(root: &Path, output: &str) -> Option<(PathBuf, PathBuf)> {
    let text = output.trim();
    if text.is_empty() || text.contains('\0') || text.contains('\n') || text.contains('\r') {
        return None;
    }
    let raw = PathBuf::from(text);
    let venv = if raw.is_absolute() {
        raw
    } else {
        root.join(raw)
    };
    if !venv.is_dir() {
        return None;
    }
    let bin = venv_bin_dir(&venv)?;
    Some((venv, bin))
}

fn assign_venv(pairs: Vec<(String, String)>, venv: &Path, bin: &Path) -> Vec<(String, String)> {
    let Some(path) = prepend_to(bin, path_from_pairs(&pairs)) else {
        return pairs;
    };
    merge_env(
        pairs,
        vec![
            ("VIRTUAL_ENV".to_owned(), venv.display().to_string()),
            ("PATH".to_owned(), path),
        ],
    )
}

fn path_from_pairs(pairs: &[(String, String)]) -> Option<String> {
    pairs
        .iter()
        .find(|(key, _)| key == "PATH")
        .map(|(_, value)| value.clone())
}

fn prepend_to(bin: &Path, current: Option<String>) -> Option<String> {
    let mut parts = vec![bin.to_owned()];
    if let Some(path) = current {
        parts.extend(env::split_paths(&path));
    } else if let Some(path) = env::var_os("PATH") {
        parts.extend(env::split_paths(&path));
    }
    env::join_paths(parts).ok()?.into_string().ok()
}

fn venv_env(root: &Path) -> Vec<(String, String)> {
    let Some(bin) = venv_bin(root) else {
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

fn activation_commands(root: &Path) -> Vec<(&'static str, &'static [&'static str])> {
    let mut commands: Vec<(&'static str, &'static [&'static str])> = Vec::new();
    if root.join("mise.toml").is_file() || root.join(".mise.toml").is_file() {
        commands.push(("mise", &["env", "--json"]));
    }
    if root.join(".envrc").is_file() {
        commands.push(("direnv", &["export", "json"]));
    }
    commands
}

fn parse_env_json(text: &str) -> Vec<(String, String)> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let Some(object) = value.as_object() else {
        return Vec::new();
    };
    let mut pairs = Vec::new();
    for (key, value) in object {
        let Some(text) = value.as_str() else {
            continue;
        };
        if !valid_env_name(key) || text.contains('\0') {
            continue;
        }
        pairs.push((key.clone(), text.to_owned()));
    }
    pairs
}

fn merge_env(base: Vec<(String, String)>, extra: Vec<(String, String)>) -> Vec<(String, String)> {
    let mut merged = base;
    for (key, value) in extra {
        if let Some(existing) = merged.iter_mut().find(|(name, _)| name == &key) {
            existing.1 = value;
        } else {
            merged.push((key, value));
        }
    }
    merged
}

fn valid_env_name(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() || first == '_' => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn find_on_path(program: &str, path_var: Option<&OsStr>) -> Option<PathBuf> {
    if program.is_empty() || program.contains('/') || program.contains('\0') {
        return None;
    }
    let path_var = path_var?;
    env::split_paths(path_var).find_map(|dir| crate::host::program(&dir.join(program)))
}

fn run_on_path(
    cwd: &Path,
    program: &str,
    args: &[&str],
    path_var: Option<&OsStr>,
    timeout: Duration,
) -> Option<String> {
    let binary = find_on_path(program, path_var)?;
    let mut child = Command::new(&binary)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let reader = thread::spawn(move || read_limited(stdout, ACTIVATION_OUTPUT_LIMIT));
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    };
    let bytes = reader.join().ok()??;
    if !status.success() {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn read_limited(mut input: ChildStdout, limit: usize) -> Option<Vec<u8>> {
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        match input.read(&mut chunk) {
            Ok(0) => return Some(buf),
            Ok(count) => {
                if buf.len().saturating_add(count) > limit {
                    return None;
                }
                buf.extend_from_slice(&chunk[..count]);
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

fn venv_bin(root: &Path) -> Option<PathBuf> {
    venv_bin_dir(&root.join(".venv"))
}

fn venv_bin_dir(venv: &Path) -> Option<PathBuf> {
    for name in ["bin", "Scripts"] {
        let path = venv.join(name);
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
    prepend_to(bin, None)
}

fn trust_path() -> Option<PathBuf> {
    crate::shell::config_dir().map(|dir| dir.join("workspace-trust.json"))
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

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
        fs::write(
            poetry.join("pyproject.toml"),
            "[tool.poetry]\nname='demo'\n",
        )
        .unwrap();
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

    fn write_exe(path: &Path, body: &str) {
        fs::write(path, body).unwrap();
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(path, permissions).unwrap();
    }

    fn env_value<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        pairs
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn parses_string_variables_and_ignores_other_json() {
        let pairs = parse_env_json(
            r#"{"FOO":"bar","EMPTY":"","N":1,"DROP":null,"BAD KEY":"x","1NO":"y","OK":"z","NEST":{"A":"b"}}"#,
        );
        assert_eq!(
            pairs,
            vec![
                ("EMPTY".into(), "".into()),
                ("FOO".into(), "bar".into()),
                ("OK".into(), "z".into()),
            ]
        );
        assert!(parse_env_json("not json").is_empty());
        assert!(parse_env_json("[\"FOO\"]").is_empty());
        assert!(parse_env_json(r#"{"BAD":"a\u0000b"}"#).is_empty());
    }

    #[test]
    fn merges_variables_and_keeps_later_values() {
        let merged = merge_env(
            vec![
                ("PATH".into(), "/usr/bin".into()),
                ("VIRTUAL_ENV".into(), "/work/.venv".into()),
            ],
            vec![
                ("PATH".into(), "/opt/bin".into()),
                ("FOO".into(), "1".into()),
            ],
        );
        assert_eq!(env_value(&merged, "PATH"), Some("/opt/bin"));
        assert_eq!(env_value(&merged, "VIRTUAL_ENV"), Some("/work/.venv"));
        assert_eq!(env_value(&merged, "FOO"), Some("1"));
        assert_eq!(merged.len(), 3);
    }

    #[test]
    fn activation_waits_five_seconds() {
        assert_eq!(ACTIVATION_TIMEOUT, Duration::from_secs(5));
    }

    #[test]
    fn trusted_workspace_merges_mise_then_direnv() {
        let root = scratch("activate");
        let bin = scratch("activate-bin");
        fs::write(root.join("mise.toml"), "").unwrap();
        fs::write(root.join(".envrc"), "").unwrap();
        write_exe(
            &bin.join("mise"),
            "#!/bin/sh\n[ \"$1\" = env ] && [ \"$2\" = --json ] && [ -f mise.toml ] || exit 1\nprintf '%s' '{\"FROM\":\"mise\",\"PATH\":\"/mise/bin\"}'\n",
        );
        write_exe(
            &bin.join("direnv"),
            "#!/bin/sh\n[ \"$1\" = export ] && [ \"$2\" = json ] && [ -f .envrc ] || exit 1\nprintf '%s' '{\"FROM\":\"direnv\",\"EXTRA\":\"yes\"}'\n",
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert_eq!(env_value(&pairs, "FROM"), Some("direnv"));
        assert_eq!(env_value(&pairs, "EXTRA"), Some("yes"));
        assert_eq!(env_value(&pairs, "PATH"), Some("/mise/bin"));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
    }

    #[test]
    fn dot_mise_toml_loads_when_mise_is_on_path() {
        let root = scratch("dot-mise");
        let bin = scratch("dot-mise-bin");
        fs::write(root.join(".mise.toml"), "").unwrap();
        write_exe(
            &bin.join("mise"),
            "#!/bin/sh\n[ -f .mise.toml ] || exit 1\nprintf '%s' '{\"TOOL\":\"mise\"}'\n",
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert_eq!(env_value(&pairs, "TOOL"), Some("mise"));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
    }

    #[test]
    fn restricted_and_blocked_workspaces_do_not_run_tools() {
        let root = scratch("guard");
        let bin = scratch("guard-bin");
        let marker = root.join("ran");
        fs::write(root.join(".envrc"), "").unwrap();
        fs::write(root.join("mise.toml"), "").unwrap();
        fs::write(root.join("Pipfile"), "").unwrap();
        fs::write(root.join("pyproject.toml"), "[tool.poetry]\nname='demo'\n").unwrap();
        let script = format!(
            "#!/bin/sh\ntouch '{}'\nprintf '%s' '{{}}'\n",
            marker.display()
        );
        write_exe(&bin.join("direnv"), &script);
        write_exe(&bin.join("mise"), &script);
        write_exe(&bin.join("pipenv"), &script);
        write_exe(&bin.join("poetry"), &script);
        let path = env::join_paths([&bin]).unwrap();
        for choice in [TrustChoice::Restricted, TrustChoice::Blocked] {
            let pairs = load_terminal_env(&root, choice, Some(&path), Duration::from_secs(5));
            assert!(pairs.is_empty(), "{choice:?}");
            assert!(!marker.exists(), "{choice:?}");
        }
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
    }

    #[test]
    fn a_missing_or_failed_tool_is_ignored() {
        let root = scratch("ignore");
        let bin = scratch("ignore-bin");
        fs::create_dir_all(root.join(".venv/bin")).unwrap();
        fs::write(root.join(".envrc"), "").unwrap();
        write_exe(
            &bin.join("direnv"),
            "#!/bin/sh\nprintf '%s' '{\"FOO\":\"no\"}'\nexit 1\n",
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert!(env_value(&pairs, "VIRTUAL_ENV").unwrap().ends_with(".venv"));
        assert!(env_value(&pairs, "PATH").unwrap().contains(".venv"));
        assert!(env_value(&pairs, "FOO").is_none());

        let bare = scratch("missing-tool");
        let marker = bare.join("ran");
        fs::write(bare.join(".envrc"), "").unwrap();
        write_exe(
            &bin.join("direnv"),
            &format!(
                "#!/bin/sh\ntouch '{}'\nprintf '%s' '{{\"FOO\":\"1\"}}'\n",
                marker.display()
            ),
        );
        let elsewhere = scratch("elsewhere");
        let other = env::join_paths([&elsewhere]).unwrap();
        let empty = load_terminal_env(
            &bare,
            TrustChoice::Trusted,
            Some(&other),
            Duration::from_secs(5),
        );
        assert!(empty.is_empty());
        assert!(!marker.exists());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
        let _ = fs::remove_dir_all(&bare);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_slow_tool_is_stopped_and_ignored() {
        let root = scratch("slow");
        let bin = scratch("slow-bin");
        fs::write(root.join(".envrc"), "").unwrap();
        write_exe(&bin.join("direnv"), "#!/bin/sh\nexec sleep 30\n");
        let path = env::join_paths([&bin]).unwrap();
        let started = Instant::now();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_millis(200),
        );
        assert!(pairs.is_empty());
        assert!(started.elapsed() < Duration::from_secs(3));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
    }

    fn path_prefix(pairs: &[(String, String)]) -> &str {
        env_value(pairs, "PATH").unwrap().split(':').next().unwrap()
    }

    #[test]
    fn trusted_workspace_loads_pipenv_venv() {
        let root = scratch("pipenv-load");
        let bin = scratch("pipenv-load-bin");
        let venv = scratch("pipenv-load-venv");
        fs::create_dir_all(venv.join("bin")).unwrap();
        fs::write(root.join("Pipfile"), "").unwrap();
        write_exe(
            &bin.join("pipenv"),
            &format!(
                "#!/bin/sh\n[ \"$1\" = --venv ] || exit 1\nprintf '%s\\n' '{}'\n",
                venv.display()
            ),
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert_eq!(env_value(&pairs, "VIRTUAL_ENV"), venv.to_str());
        assert_eq!(path_prefix(&pairs), venv.join("bin").to_str().unwrap());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
        let _ = fs::remove_dir_all(&venv);
    }

    #[test]
    fn trusted_workspace_loads_poetry_env() {
        let root = scratch("poetry-load");
        let bin = scratch("poetry-load-bin");
        let venv = scratch("poetry-load-venv");
        fs::create_dir_all(venv.join("bin")).unwrap();
        fs::write(root.join("pyproject.toml"), "[tool.poetry]\nname='demo'\n").unwrap();
        write_exe(
            &bin.join("poetry"),
            &format!(
                "#!/bin/sh\n[ \"$1\" = env ] && [ \"$2\" = info ] && [ \"$3\" = --path ] || exit 1\nprintf '%s\\n' '{}'\n",
                venv.display()
            ),
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert_eq!(env_value(&pairs, "VIRTUAL_ENV"), venv.to_str());
        assert_eq!(path_prefix(&pairs), venv.join("bin").to_str().unwrap());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
        let _ = fs::remove_dir_all(&venv);
    }

    #[test]
    fn poetry_overrides_pipenv_and_keeps_a_local_venv_when_tools_fail() {
        let root = scratch("py-both");
        let bin = scratch("py-both-bin");
        let pipenv_venv = scratch("py-both-pipenv");
        let poetry_venv = scratch("py-both-poetry");
        fs::create_dir_all(pipenv_venv.join("bin")).unwrap();
        fs::create_dir_all(poetry_venv.join("bin")).unwrap();
        fs::write(root.join("Pipfile"), "").unwrap();
        fs::write(root.join("poetry.lock"), "").unwrap();
        write_exe(
            &bin.join("pipenv"),
            &format!("#!/bin/sh\nprintf '%s\\n' '{}'\n", pipenv_venv.display()),
        );
        write_exe(
            &bin.join("poetry"),
            &format!("#!/bin/sh\nprintf '%s\\n' '{}'\n", poetry_venv.display()),
        );
        let path = env::join_paths([&bin]).unwrap();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert_eq!(env_value(&pairs, "VIRTUAL_ENV"), poetry_venv.to_str());
        let path_value = env_value(&pairs, "PATH").unwrap();
        assert!(path_value.starts_with(poetry_venv.join("bin").to_str().unwrap()));
        assert!(path_value.contains(pipenv_venv.join("bin").to_str().unwrap()));

        fs::create_dir_all(root.join(".venv/bin")).unwrap();
        write_exe(&bin.join("poetry"), "#!/bin/sh\nexit 1\n");
        write_exe(
            &bin.join("pipenv"),
            "#!/bin/sh\nprintf '%s\\n' '/missing/venv'\n",
        );
        let fallback = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_secs(5),
        );
        assert!(
            env_value(&fallback, "VIRTUAL_ENV")
                .unwrap()
                .ends_with(".venv")
        );
        assert!(env_value(&fallback, "PATH").unwrap().contains(".venv"));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
        let _ = fs::remove_dir_all(&pipenv_venv);
        let _ = fs::remove_dir_all(&poetry_venv);
    }

    #[test]
    fn a_slow_or_missing_pipenv_or_poetry_is_ignored() {
        let root = scratch("py-ignore");
        let bin = scratch("py-ignore-bin");
        let marker = root.join("ran");
        fs::write(root.join("Pipfile"), "").unwrap();
        fs::write(root.join("poetry.lock"), "").unwrap();
        write_exe(
            &bin.join("pipenv"),
            &format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.display()),
        );
        write_exe(&bin.join("poetry"), "#!/bin/sh\nexec sleep 30\n");
        let path = env::join_paths([&bin]).unwrap();
        let started = Instant::now();
        let pairs = load_terminal_env(
            &root,
            TrustChoice::Trusted,
            Some(&path),
            Duration::from_millis(200),
        );
        assert!(pairs.is_empty());
        assert!(marker.exists());
        assert!(started.elapsed() < Duration::from_secs(3));

        let quiet = scratch("py-missing");
        fs::write(quiet.join("Pipfile"), "").unwrap();
        let elsewhere = scratch("py-missing-path");
        let other = env::join_paths([&elsewhere]).unwrap();
        let empty = load_terminal_env(
            &quiet,
            TrustChoice::Trusted,
            Some(&other),
            Duration::from_secs(5),
        );
        assert!(empty.is_empty());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&bin);
        let _ = fs::remove_dir_all(&quiet);
        let _ = fs::remove_dir_all(&elsewhere);
    }
}
