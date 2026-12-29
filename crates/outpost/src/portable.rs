//! A `data` folder beside the program keeps everything the client writes, so
//! that a copy on a stick or in a synced folder brings its settings along.

use std::path::{Path, PathBuf};

/// The folder, when someone made one.
pub fn data_folder(program: &Path) -> Option<PathBuf> {
    let folder = program.parent()?.join("data");
    folder.is_dir().then_some(folder)
}

/// The variables that put settings, state and downloads in `data`. One that is
/// set already stays: it was set on purpose.
pub fn variables(data: &Path, is_set: impl Fn(&str) -> bool) -> Vec<(&'static str, PathBuf)> {
    [("XDG_CONFIG_HOME", "config"), ("XDG_STATE_HOME", "state"), ("XDG_CACHE_HOME", "cache")]
        .into_iter()
        .filter(|(name, _)| !is_set(name))
        .map(|(name, folder)| (name, data.join(folder)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_data_folder_beside_the_program_holds_what_the_client_writes() {
        let folder = std::env::temp_dir().join(format!("outpost-portable-{}", std::process::id()));
        let program = folder.join("outpost.exe");
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(data_folder(&program), None);
        std::fs::create_dir(folder.join("data")).unwrap();
        let data = data_folder(&program).unwrap();
        assert_eq!(
            variables(&data, |name| name == "XDG_STATE_HOME"),
            [("XDG_CONFIG_HOME", data.join("config")), ("XDG_CACHE_HOME", data.join("cache"))]
        );
        std::fs::remove_dir_all(folder).unwrap();
    }
}
