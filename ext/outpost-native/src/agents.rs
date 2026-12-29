//! Which agent programs this computer has, for the agent picker.

pub(crate) fn agent_mock_enabled() -> bool {
    mock_requested(std::env::var("OUTPOST_AGENT_MOCK").ok().as_deref()) || cfg!(debug_assertions)
}

fn mock_requested(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim),
        Some("1") | Some("true") | Some("yes") | Some("on")
    )
}

pub(crate) fn command_visible(command: &str, path_env: Option<&std::ffi::OsStr>) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return false;
    }
    let path = std::path::Path::new(trimmed);
    if path.is_absolute() || trimmed.contains('/') || trimmed.contains('\\') {
        return is_executable(path);
    }
    let Some(path_env) = path_env else {
        return false;
    };
    std::env::split_paths(path_env).any(|dir| is_executable(&dir.join(trimmed)))
}

fn is_executable(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{command_visible, mock_requested};

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn mock_request_accepts_the_on_switches_only() {
        assert!(mock_requested(Some("1")));
        assert!(mock_requested(Some(" true ")));
        assert!(mock_requested(Some("yes")));
        assert!(mock_requested(Some("on")));
        assert!(!mock_requested(Some("0")));
        assert!(!mock_requested(Some("")));
        assert!(!mock_requested(None));
    }

    #[cfg(unix)]
    #[test]
    fn command_visible_finds_an_executable_on_path_and_absolute_files() {
        use std::fs;
        let temp = std::env::temp_dir().join(format!("outpost-agent-path-{}", std::process::id()));
        let _ = fs::remove_dir_all(&temp);
        fs::create_dir_all(&temp).unwrap();
        let bin = temp.join("mock-agent");
        fs::write(&bin, b"#!/bin/sh\n").unwrap();
        let mut permissions = fs::metadata(&bin).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&bin, permissions).unwrap();
        let missed = temp.join("not-executable");
        fs::write(&missed, b"nope").unwrap();

        assert!(command_visible("mock-agent", Some(temp.as_os_str())));
        assert!(!command_visible("missing", Some(temp.as_os_str())));
        assert!(command_visible(bin.to_str().unwrap(), None));
        assert!(!command_visible(missed.to_str().unwrap(), None));
        assert!(!command_visible("  ", Some(temp.as_os_str())));
        let _ = fs::remove_dir_all(&temp);
    }
}
