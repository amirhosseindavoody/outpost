//! New releases of outpost itself: looking for one, putting it in place, and
//! noticing on the first start afterwards that there is something new to read.

use crate::config::{client_state_path, private_folder};
use nsh_core::prelude::*;
use outpost::{RELEASE, desktop, release, update};
use serde_json::{Value, json};
use std::{env, fs, path::PathBuf, sync::OnceLock};

/// New releases of outpost.
#[module]
pub struct Releases;

#[module]
impl Releases {
    /// The latest release and what changed in it.
    pub async fn latest() -> Result<String, String> {
        blocking(latest).await.map_err(|error| error.to_string())?
    }

    /// The release this window is, and what changed in it.
    pub async fn notes() -> Result<String, String> {
        blocking(current).await.map_err(|error| error.to_string())?
    }

    /// Puts the latest release in place of this program, for the next start.
    pub async fn install() -> Result<(), String> {
    if let Some(program) = copy() {
        return desktop::update(&manifest(), &program).map(|_| ()).map_err(|error| format!("{error:#}"));
    }
        blocking(install).await.map_err(|error| error.to_string())?
    }

    /// Has the release that `install` put in place open `target` once this
    /// window has ended, and says whether it will: elsewhere the window
    /// restarts itself.
    pub fn open_after(target: String) -> Result<bool, String> {
        open_after(&target)
    }

    /// Lets terminals find `outpost`, and says where it is and whether they
    /// look there.
    pub fn install_command() -> Result<String, String> {
        install_command()
    }

    /// Whether this is the first start since an update. Asking remembers the version.
    pub fn just_updated() -> bool {
    copy();
        just_updated()
    }
}

fn manifest() -> String {
    env::var("OUTPOST_UPDATE_MANIFEST")
        .ok()
        .filter(|url| !url.is_empty())
        .unwrap_or_else(|| update::RELEASE_MANIFEST.to_owned())
}

/// The command line that came with this window on Linux and macOS. An update
/// replaces the whole copy that both are part of, and Linux then tells of this
/// window's old place, so the first answer is kept.
fn copy() -> Option<PathBuf> {
    static COPY: OnceLock<Option<PathBuf>> = OnceLock::new();
    COPY.get_or_init(|| {
        if cfg!(windows) {
            return None;
        }
        desktop::program_of(&desktop::this_program().ok()?)
    })
    .clone()
}

/// The program that an update replaces on Windows, where the client is one file.
fn program() -> Option<PathBuf> {
    let program = env::current_exe().ok()?;
    (cfg!(windows) && program.file_name()? == "outpost.exe" && writable(program.parent()?)).then_some(program)
}

/// An MSI puts the program where only an administrator can change it.
fn writable(folder: &std::path::Path) -> bool {
    let probe = folder.join(format!(".outpost-{}", std::process::id()));
    let made = fs::write(&probe, "").is_ok();
    let _ = fs::remove_file(probe);
    made
}

fn described(found: release::Release) -> String {
    json!({
        "current": RELEASE,
        "version": found.version,
        "newer": release::newer(&found.version, RELEASE),
        "notes": found.notes,
        "page": found.page,
        "installable": program().is_some() || copy().is_some_and(|program| desktop::can_update(&program)),
        // A window that `nsh run` opened, with a command line elsewhere.
        "command": cfg!(target_os = "linux") && copy().is_none(),
    })
    .to_string()
}

fn latest() -> Result<String, String> {
    release::latest(&manifest()).map(described).map_err(|error| format!("{error:#}"))
}

/// The release this window is.
fn current() -> Result<String, String> {
    release::of_version(&manifest(), RELEASE).map(described).map_err(|error| format!("{error:#}"))
}

/// Puts the latest release in place of this program. It runs from the next start.
fn install() -> Result<(), String> {
    if let Some(program) = copy() {
        return desktop::update(&manifest(), &program).map(|_| ()).map_err(|error| format!("{error:#}"));
    }
    let program = program().ok_or("This window can't replace itself. Run `outpost update` in a terminal.")?;
    let folder = program.parent().ok_or("The program has no folder")?;
    update::host_triple()
        .and_then(|triple| update::apply_release(&manifest(), folder, triple))
        .map(|_| ())
        .map_err(|error| format!("{error:#}"))
}

#[cfg(unix)]
fn open_after(target: &str) -> Result<bool, String> {
    let Some(program) = copy() else { return Ok(false) };
    desktop::open_after(&program, target, std::process::id()).map(|()| true).map_err(|error| format!("{error:#}"))
}

#[cfg(unix)]
fn install_command() -> Result<String, String> {
    let program = copy().ok_or("This window came with no command line.")?;
    let link = desktop::install_command(&program).map_err(|error| format!("{error:#}"))?;
    // A Mac app isn't told of the shell's PATH, which has this one.
    let found = link.parent().is_some_and(|folder| desktop::on_path(folder) || folder == std::path::Path::new("/usr/local/bin"));
    Ok(json!({ "path": link, "folder": link.parent(), "found": found }).to_string())
}

#[cfg(windows)]
fn install_command() -> Result<String, String> {
    Err("The installer puts outpost on PATH.".to_owned())
}

#[cfg(windows)]
fn open_after(_: &str) -> Result<bool, String> {
    Ok(false)
}

/// Whether this is the first start of a newer version than the last one that ran.
fn just_updated() -> bool {
    copy();
    if let Some(program) = program() {
        update::clear_replaced(&program);
        update::clear_replaced(&program.with_file_name("outpostd"));
        update::clear_replaced(&program.with_file_name("outpostd.exe"));
    }
    client_state_path().is_some_and(|state| updated_since(&state.with_file_name("version.json"), RELEASE))
}

fn updated_since(file: &std::path::Path, version: &str) -> bool {
    let known = fs::read_to_string(file).ok().and_then(|text| {
        serde_json::from_str::<Value>(&text).ok()?["version"].as_str().map(str::to_owned)
    });
    if known.as_deref() != Some(version) {
        if let Some(folder) = file.parent() {
            let _ = private_folder(folder);
        }
        let _ = fs::write(file, json!({ "version": version }).to_string());
    }
    known.is_some_and(|known| release::newer(version, &known))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_start_after_an_update_is_noticed_once() {
        let folder = env::temp_dir().join(format!("outpost-version-{}", std::process::id()));
        let file = folder.join("version.json");
        assert!(!updated_since(&file, "0.11.0"), "a first launch has nothing new to it");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&folder).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700, "the daemon keeps drafts there only when it is private");
        }
        assert!(!updated_since(&file, "0.11.0"));
        assert!(updated_since(&file, "0.12.0"));
        assert!(!updated_since(&file, "0.12.0"));
        assert!(!updated_since(&file, "0.11.0"), "going back is no update");
        fs::remove_dir_all(folder).unwrap();
    }
}
