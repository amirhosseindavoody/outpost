//! The Linux desktop app as a download: one folder holds the command line, the
//! daemon and the window, and `usr/` in a package or an AppImage has the same
//! shape:
//!
//! ```text
//! bin/outpost  bin/outpostd  lib/outpost/window/outpost  share/…
//! ```
//!
//! A Mac app has them where macOS wants them:
//!
//! ```text
//! Contents/MacOS/outpost (the window)
//! Contents/Resources/bin/outpost, outpostd, outpostd-linux-<processor>
//! ```

use crate::update::{Cleanup, download_named, extract, set_executable};
use anyhow::{Context, Result, bail, ensure};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

const DAEMON: &str = if cfg!(windows) { "outpostd.exe" } else { "outpostd" };
const WINDOW: &str = "lib/outpost/window";
/// The folders of a copy that belong to outpost alone, and the programs.
const PARTS: [&str; 3] = ["bin/outpostd", "lib/outpost", "bin/outpost"];

/// The window that came with the command line `program`, if one did.
pub fn window_of(program: &Path) -> Option<PathBuf> {
    let folder = folder_of(program)?;
    let window = if cfg!(target_os = "macos") {
        folder.parent()?.join("MacOS/outpost")
    } else {
        folder.join(WINDOW).join("outpost")
    };
    (window != program && window.is_file()).then_some(window)
}

/// The command line that came with the window `window`.
pub fn program_of(window: &Path) -> Option<PathBuf> {
    let folder = if cfg!(target_os = "macos") {
        window.parent()?.parent()?.join("Resources")
    } else {
        window.ancestors().nth(4)?.to_path_buf()
    };
    let program = folder.join("bin/outpost");
    (window_of(&program)? == window).then_some(program)
}

/// The running program. macOS tells of the link that it was started by, which
/// lies beside none of the others.
pub fn this_program() -> std::io::Result<PathBuf> {
    let program = env::current_exe()?;
    if cfg!(target_os = "macos") { fs::canonicalize(program) } else { Ok(program) }
}

/// Links `outpost` from a folder where terminals look for programs, for the
/// downloads that no installer puts there. Returns the link, or the program
/// itself where terminals find it already.
#[cfg(unix)]
pub fn install_command(program: &Path) -> Result<PathBuf> {
    let target = match image_of(program) {
        Some(image) => image,
        None if program.parent().is_some_and(on_path) => return Ok(program.to_path_buf()),
        None => program.to_path_buf(),
    };
    let own = PathBuf::from(env::var_os("HOME").context("HOME is not set")?).join(".local/bin");
    let everyone = Path::new("/usr/local/bin");
    if cfg!(target_os = "macos") && let Ok(link) = link_command(&target, everyone) {
        return Ok(link);
    }
    fs::create_dir_all(&own).with_context(|| format!("create {}", own.display()))?;
    link_command(&target, &own)
}

/// Whether terminals look for programs in `folder`, as far as this program knows.
pub fn on_path(folder: &Path) -> bool {
    let path = outpost_protocol::local::login_path().map(ToOwned::to_owned).or_else(|| env::var_os("PATH"));
    path.is_some_and(|path| env::split_paths(&path).any(|known| known == folder))
}

#[cfg(unix)]
fn link_command(target: &Path, folder: &Path) -> Result<PathBuf> {
    let link = folder.join("outpost");
    let there = fs::symlink_metadata(&link);
    ensure!(
        there.is_err() || there.is_ok_and(|file| file.is_symlink()),
        "{} is another copy of outpost. Remove it first",
        link.display()
    );
    let new = folder.join(format!(".outpost-{}", std::process::id()));
    std::os::unix::fs::symlink(target, &new).with_context(|| format!("write in {}", folder.display()))?;
    fs::rename(&new, &link).with_context(|| format!("write {}", link.display()))?;
    Ok(link)
}

/// The program `name` that came with the running one: beside it, or in the
/// Resources of the Mac app whose window is running.
pub fn companion(name: &str) -> Option<PathBuf> {
    let program = this_program().ok()?;
    [program.with_file_name(name), program.with_file_name("../Resources/bin").join(name)]
        .into_iter()
        .find(|path| path.is_file())
}

/// The daemon for this computer that came with the running program. Windows
/// can't replace a program that runs, so there an update must not meet it: it
/// gets a copy.
pub fn own_daemon() -> Option<PathBuf> {
    if !cfg!(windows) {
        return companion("outpostd");
    }
    let daemon = companion(DAEMON)?;
    let data = env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
    keep_daemon(&daemon, &data.join("outpost").join("daemon").join(crate::RELEASE)).ok()
}

fn folder_of(program: &Path) -> Option<&Path> {
    program.parent()?.parent()
}

/// The AppImage file that `program` runs from. The variable alone doesn't say
/// so: a terminal opened from an AppImage has it too.
fn image_of(program: &Path) -> Option<PathBuf> {
    let mounted = env::var_os("APPDIR").map(PathBuf::from)?;
    let image = env::var_os("APPIMAGE").map(PathBuf::from)?;
    (program.starts_with(mounted) && image.is_file()).then_some(image)
}

/// The daemon to start beside `program`. An AppImage is gone from the disk
/// when its window closes and the daemon carries on, so it gets a copy.
pub fn daemon_of(program: &Path) -> Result<Option<PathBuf>> {
    let daemon = program.with_file_name("outpostd");
    if !daemon.is_file() {
        return Ok(None);
    }
    if image_of(program).is_none() {
        return Ok(Some(daemon));
    }
    let data = env::var_os("XDG_DATA_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .context("HOME is not set")?;
    keep_daemon(&daemon, &data.join("outpost").join(crate::RELEASE)).map(Some)
}

fn keep_daemon(daemon: &Path, folder: &Path) -> Result<PathBuf> {
    let copy = folder.join(DAEMON);
    let size = |path: &Path| fs::metadata(path).map(|file| file.len()).ok();
    if size(&copy) != size(daemon) {
        fs::create_dir_all(folder).with_context(|| format!("create {}", folder.display()))?;
        let part = folder.join(format!("{}.{DAEMON}", std::process::id()));
        fs::copy(daemon, &part).with_context(|| format!("copy outpostd to {}", folder.display()))?;
        set_executable(&part)?;
        fs::rename(&part, &copy)?;
    }
    Ok(copy)
}

/// The Mac app that `program` is part of.
fn app_of(program: &Path) -> Option<PathBuf> {
    program.ancestors().nth(4).filter(|app| app.extension().is_some_and(|name| name == "app")).map(Path::to_path_buf)
}

/// Whether [`update`] can replace the copy that `program` is part of: not one
/// that a system's package holds, or that lies where the user can't write.
pub fn can_update(program: &Path) -> bool {
    let folder = if let Some(image) = image_of(program) {
        image.parent().map(Path::to_path_buf)
    } else if cfg!(target_os = "macos") {
        app_of(program).and_then(|app| Some(app.parent()?.to_path_buf()))
    } else {
        folder_of(program).filter(|folder| *folder != Path::new("/usr")).map(Path::to_path_buf)
    };
    folder.is_some_and(|folder| new_folder(&folder).map(Cleanup).is_ok())
}

/// Opens `target` with the copy that `program` is part of, once the process
/// `running` has ended.
#[cfg(unix)]
pub fn open_after(program: &Path, target: &str, running: u32) -> Result<()> {
    use std::process::{Command, Stdio};
    let mut command = Command::new("sh");
    command.args(["-c", r#"while kill -0 "$1" 2>/dev/null; do sleep 0.1; done; shift; exec "$@""#, "sh"]);
    command.arg(running.to_string());
    command.arg(image_of(program).unwrap_or_else(|| program.to_path_buf()));
    command.args(Some(target).filter(|target| !target.is_empty()));
    // These belong to the version that closes.
    for name in ["OUTPOST_DAEMON", "APPDIR", "APPIMAGE", "ARGV0"] {
        command.env_remove(name);
    }
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    command.spawn().context("start outpost again")?;
    Ok(())
}

/// Replaces the copy that `program` is part of with the latest release, and
/// returns its version.
pub fn update(manifest: &str, program: &Path) -> Result<String> {
    let arch = env::consts::ARCH;
    if let Some(image) = image_of(program) {
        let beside = image.parent().context("the AppImage has no folder")?;
        let hold = Cleanup(new_folder(beside)?);
        let (version, new) = download_named(manifest, "outpost-desktop-", &format!("-linux-{arch}.AppImage"), &hold.0)?;
        set_executable(&new)?;
        fs::rename(&new, &image).with_context(|| format!("replace {}", image.display()))?;
        return Ok(version);
    }
    if cfg!(target_os = "macos") {
        return update_app(manifest, &app_of(program).context("find outpost.app")?);
    }
    let folder = folder_of(program).context("find outpost's folder")?;
    if folder == Path::new("/usr") {
        bail!("outpost was installed as a package. Install the new package from https://github.com/amirhosseindavoody/outpost/releases/latest");
    }
    // Beside what it replaces, so that putting it in place is a rename.
    let hold = Cleanup(new_folder(folder)?);
    let (version, archive) = download_named(manifest, "outpost-desktop-", &format!("-linux-{arch}.tar.gz"), &hold.0)?;
    let unpacked = hold.0.join("new");
    fs::create_dir(&unpacked)?;
    extract(&archive, &unpacked, 4096)?;
    let new = unpacked.join(format!("outpost-desktop-{version}-linux-{arch}"));
    replace(folder, &new, &hold.0.join("old"))?;
    Ok(version)
}

/// Replaces the Mac app `app` with the one in the latest disk image.
fn update_app(manifest: &str, app: &Path) -> Result<String> {
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x86_64" };
    let beside = app.parent().context("the app has no folder")?;
    let hold = Cleanup(new_folder(beside)?);
    let (version, image) = download_named(manifest, "outpost-desktop-", &format!("-macos-{arch}.dmg"), &hold.0)?;
    let (mounted, new, old) = (hold.0.join("image"), hold.0.join("new.app"), hold.0.join("old.app"));
    run("hdiutil", &["attach".as_ref(), "-quiet".as_ref(), "-nobrowse".as_ref(), "-readonly".as_ref(), "-mountpoint".as_ref(), mounted.as_ref(), image.as_ref()])?;
    let copied = run("ditto", &[mounted.join("outpost.app").as_ref(), new.as_ref()]);
    run("hdiutil", &["detach".as_ref(), "-quiet".as_ref(), "-force".as_ref(), mounted.as_ref()])?;
    copied?;
    ensure!(new.join("Contents/MacOS/outpost").is_file(), "the disk image has no outpost.app");
    fs::rename(app, &old).with_context(|| format!("move {} aside", app.display()))?;
    if let Err(error) = fs::rename(&new, app) {
        let _ = fs::rename(&old, app);
        return Err(error).with_context(|| format!("replace {}", app.display()));
    }
    Ok(version)
}

fn run(program: &str, arguments: &[&std::ffi::OsStr]) -> Result<()> {
    let output = std::process::Command::new(program).args(arguments).output().with_context(|| format!("run {program}"))?;
    ensure!(output.status.success(), "{program} failed: {}", String::from_utf8_lossy(&output.stderr).trim());
    Ok(())
}

fn new_folder(beside: &Path) -> Result<PathBuf> {
    let folder = beside.join(format!(".outpost-update-{}", std::process::id()));
    fs::create_dir(&folder).with_context(|| format!("write in {}", beside.display()))?;
    Ok(folder)
}

/// Moves the parts of `folder` to `old` and those of `new` in, or puts the old
/// ones back when a part won't move.
fn replace(folder: &Path, new: &Path, old: &Path) -> Result<()> {
    for part in PARTS {
        ensure!(new.join(part).exists(), "the download has no {part}");
    }
    fs::create_dir(old)?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    let result = (|| -> Result<()> {
        for (index, part) in PARTS.iter().enumerate() {
            let place = folder.join(part);
            let aside = old.join(index.to_string());
            if place.exists() {
                fs::rename(&place, &aside).with_context(|| format!("move {} aside", place.display()))?;
                moved.push((aside, place.clone()));
            }
            fs::rename(new.join(part), &place).with_context(|| format!("replace {}", place.display()))?;
        }
        Ok(())
    })();
    if result.is_err() {
        for (index, (aside, place)) in moved.iter().enumerate().rev() {
            let _ = fs::rename(place, old.join(format!("failed-{index}")));
            let _ = fs::rename(aside, place);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update::temp_dir;

    fn copy_of(folder: &Path, text: &str) {
        for part in ["bin/outpost", "bin/outpostd", "lib/outpost/window/outpost"] {
            let path = folder.join(part);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
    }

    #[test]
    fn an_update_replaces_the_programs_and_the_window_together() {
        let hold = Cleanup(temp_dir("desktop").unwrap());
        let folder = hold.0.join("here");
        copy_of(&folder, "old");
        fs::write(folder.join("bin/mine"), "kept").unwrap();
        fs::write(folder.join("lib/outpost/window/gone"), "old").unwrap();
        let program = folder.join("bin/outpost");
        if cfg!(target_os = "linux") {
            assert_eq!(window_of(&program), Some(folder.join("lib/outpost/window/outpost")));
        }

        let new = hold.0.join("new");
        copy_of(&new, "new");
        replace(&folder, &new, &hold.0.join("old")).unwrap();
        for part in ["bin/outpost", "bin/outpostd", "lib/outpost/window/outpost"] {
            assert_eq!(fs::read_to_string(folder.join(part)).unwrap(), "new");
        }
        assert!(!folder.join("lib/outpost/window/gone").exists());
        assert_eq!(fs::read_to_string(folder.join("bin/mine")).unwrap(), "kept");

        let broken = hold.0.join("broken");
        copy_of(&broken, "broken");
        fs::remove_file(broken.join("bin/outpost")).unwrap();
        assert!(replace(&folder, &broken, &hold.0.join("older")).is_err());
        assert_eq!(fs::read_to_string(&program).unwrap(), "new");
    }

    #[test]
    fn a_daemon_is_copied_out_of_an_appimage_once_per_version() {
        let hold = Cleanup(temp_dir("keep-daemon").unwrap());
        let daemon = hold.0.join("outpostd");
        fs::write(&daemon, "daemon").unwrap();
        let folder = hold.0.join("data/1.0");
        let copy = keep_daemon(&daemon, &folder).unwrap();
        assert_eq!(fs::read_to_string(&copy).unwrap(), "daemon");
        fs::write(&copy, "DAEMON").unwrap();
        assert_eq!(fs::read_to_string(keep_daemon(&daemon, &folder).unwrap()).unwrap(), "DAEMON");
    }

    /// A copy of the app in the shape its downloads have on this system.
    #[cfg(unix)]
    fn app_in(folder: &Path, text: &str) -> PathBuf {
        if cfg!(target_os = "macos") {
            let contents = folder.join("outpost.app/Contents");
            for part in ["MacOS/outpost", "Resources/bin/outpost", "Resources/bin/outpostd"] {
                fs::create_dir_all(contents.join(part).parent().unwrap()).unwrap();
                fs::write(contents.join(part), text).unwrap();
            }
            return contents.join("MacOS/outpost");
        }
        copy_of(folder, text);
        folder.join("lib/outpost/window/outpost")
    }

    #[cfg(unix)]
    #[test]
    fn a_window_replaces_the_copy_it_belongs_to() {
        let hold = Cleanup(temp_dir("window-update").unwrap());
        let window = app_in(&hold.0.join("here"), "old");
        let program = program_of(&window).unwrap();
        assert_eq!(window_of(&program).as_deref(), Some(window.as_path()));
        assert!(can_update(&program));
        assert_eq!(program_of(&hold.0.join("elsewhere/outpost")), None);

        let files = hold.0.join("files");
        let name = if cfg!(target_os = "macos") {
            app_in(&files, "new");
            format!("outpost-desktop-9.1.0-macos-{}.dmg", if cfg!(target_arch = "aarch64") { "arm64" } else { "x86_64" })
        } else {
            let folder = format!("outpost-desktop-9.1.0-linux-{}", env::consts::ARCH);
            app_in(&files.join(&folder), "new");
            format!("{folder}.tar.gz")
        };
        let archive = hold.0.join(&name);
        if cfg!(target_os = "macos") {
            run("hdiutil", &["create".as_ref(), "-quiet".as_ref(), "-srcfolder".as_ref(), files.as_ref(), archive.as_ref()]).unwrap();
        } else {
            let folder = name.trim_end_matches(".tar.gz");
            run("tar", &["-C".as_ref(), files.as_ref(), "-czf".as_ref(), archive.as_ref(), folder.as_ref()]).unwrap();
        }
        let digest = crate::update::sha256(&fs::read(&archive).unwrap());
        fs::write(hold.0.join(format!("{name}.sha256")), format!("{digest}  {name}\n")).unwrap();
        let place = format!("file://{}", hold.0.display());
        let assets = [name.clone(), format!("{name}.sha256")]
            .map(|name| serde_json::json!({ "name": name, "browser_download_url": format!("{place}/{name}") }));
        fs::write(hold.0.join("latest.json"), serde_json::json!({ "tag_name": "v9.1.0", "assets": assets }).to_string()).unwrap();

        assert_eq!(update(&format!("{place}/latest.json"), &program).unwrap(), "9.1.0");
        for part in [&window, &program, &program.with_file_name("outpostd")] {
            assert_eq!(fs::read_to_string(part).unwrap(), "new");
        }
        let left: Vec<_> = fs::read_dir(hold.0.join("here")).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        assert!(!left.iter().any(|name| name.to_string_lossy().starts_with(".outpost-update")), "{left:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_the_command_follows_the_copy_that_made_it_last() {
        let hold = Cleanup(temp_dir("link-command").unwrap());
        for copy in ["one", "two"] {
            let link = link_command(&hold.0.join(copy), &hold.0).unwrap();
            assert_eq!(fs::read_link(&link).unwrap(), hold.0.join(copy));
        }
        fs::remove_file(hold.0.join("outpost")).unwrap();
        fs::write(hold.0.join("outpost"), "a program").unwrap();
        assert!(link_command(&hold.0.join("one"), &hold.0).is_err());
        assert_eq!(fs::read_to_string(hold.0.join("outpost")).unwrap(), "a program");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_new_copy_opens_once_the_old_window_has_ended() {
        use std::process::Command;
        let hold = Cleanup(temp_dir("open-after").unwrap());
        app_in(&hold.0, "");
        let (program, opened) = (hold.0.join("bin/outpost"), hold.0.join("opened"));
        fs::write(&program, format!("#!/bin/sh\necho \"$1\" > '{}'\n", opened.display())).unwrap();
        set_executable(&program).unwrap();
        let mut window = Command::new("sleep").arg("60").spawn().unwrap();
        open_after(&program, "lab:/a folder", window.id()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(400));
        assert!(!opened.exists());
        window.kill().unwrap();
        window.wait().unwrap();
        for _ in 0..100 {
            if fs::read_to_string(&opened).is_ok_and(|target| target == "lab:/a folder\n") { return; }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        panic!("the new copy didn't open the folder");
    }

    #[test]
    fn a_command_line_alone_has_no_window() {
        let hold = Cleanup(temp_dir("no-window").unwrap());
        assert_eq!(window_of(&hold.0.join("bin/outpost")), None);
    }
}
