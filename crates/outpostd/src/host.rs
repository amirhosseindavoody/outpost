//! What the daemon asks of its computer where Windows differs from Linux and macOS:
//! private files, programs, process groups and how a path is written.

#![allow(clippy::disallowed_methods, reason = "writes moves between folders for the rest")]

use anyhow::{Context, Result, ensure};
use std::ffi::OsStr;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

fn absolute(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute())
}

/// The user's home folder.
pub fn home() -> Option<PathBuf> {
    absolute("HOME").or_else(|| absolute("USERPROFILE").filter(|_| cfg!(windows)))
}

/// `$XDG_CONFIG_HOME`, `~/.config` or `%APPDATA%`.
pub fn config_home() -> Option<PathBuf> {
    absolute("XDG_CONFIG_HOME").or_else(|| own_place("APPDATA", ".config"))
}

/// `$XDG_CACHE_HOME`, `~/.cache` or `%LOCALAPPDATA%`.
pub fn cache_home() -> Option<PathBuf> {
    absolute("XDG_CACHE_HOME").or_else(|| own_place("LOCALAPPDATA", ".cache"))
}

fn own_place(windows: &str, other: &str) -> Option<PathBuf> {
    if cfg!(windows) { absolute(windows) } else { Some(home()?.join(other)) }
}

/// The daemon's private state directory: `outpost` in `$XDG_STATE_HOME`,
/// `~/.local/state` or `%LOCALAPPDATA%`.
pub fn state_dir() -> Result<PathBuf> {
    let state = absolute("XDG_STATE_HOME")
        .or_else(|| own_place("LOCALAPPDATA", ".local/state"))
        .context("XDG_STATE_HOME or HOME is required for the daemon's own files")?;
    fs::create_dir_all(&state).context("create state directory")?;
    let dir = state.join("outpost");
    private_dir(&dir)?;
    // The window keeps its own state there too, and may have made it.
    #[cfg(unix)]
    if fs::symlink_metadata(&dir).is_ok_and(|found| found.is_dir() && is_own(&found)) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    ensure!(
        is_private(&dir)?,
        "{} must be a private directory owned by the daemon user",
        dir.display()
    );
    Ok(dir)
}

/// Makes `path` a folder only this user can open, unless it is there.
pub fn private_dir(path: &Path) -> Result<()> {
    match DirBuilder::new().private().create(path) {
        Err(error) if error.kind() != io::ErrorKind::AlreadyExists => {
            Err(error).with_context(|| format!("create {}", path.display()))
        }
        _ => Ok(()),
    }
}

/// A path as the window writes it: with `/`, on every computer.
pub fn text(path: &Path) -> Result<String> {
    Ok(shown(path.to_str().context("the path must be UTF-8")?))
}

/// [`text`], with a stand-in for what isn't UTF-8.
pub fn lossy(path: &Path) -> String {
    shown(&path.to_string_lossy())
}

/// The real place of a path, written as [`text`] does.
pub fn canonicalize(path: impl AsRef<Path>) -> io::Result<PathBuf> {
    Ok(plain(fs::canonicalize(path)?))
}

/// The program `name` in the folders of `path`, a PATH.
pub fn find_in(path: &OsStr, name: &str) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .find_map(|folder| program(&folder.join(name)))
}

/// A program by name or path, ready to run: Windows runs `npm.cmd` only by its whole name.
pub fn command(name: impl AsRef<OsStr>) -> Command {
    let name = name.as_ref();
    let found = (cfg!(windows) && Path::new(name).components().count() == 1)
        .then(|| find_in(&std::env::var_os("PATH")?, name.to_str()?))
        .flatten();
    outpost_protocol::local::background(found.as_deref().map_or(name, Path::as_os_str))
}

/// Files and folders of the daemon's own.
pub trait Private {
    /// Only this user can open what it creates.
    fn private(&mut self) -> &mut Self;
}

/// How a file is opened.
pub trait Careful {
    /// Fails on a symbolic link, and never waits on a pipe.
    fn no_follow(&mut self) -> &mut Self;
}

/// Opens for reading without waiting on a pipe.
pub fn reading() -> cap_std::fs::OpenOptions {
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        use rustix::fs::OFlags;
        options.custom_flags((OFlags::NONBLOCK | OFlags::NOCTTY).bits() as i32);
    }
    options
}

/// Opens for writing to the file itself, never through a symbolic link.
pub fn changing() -> cap_std::fs::OpenOptions {
    let mut options = cap_std::fs::OpenOptions::new();
    options.write(true);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(0x20_0000);
    }
    options
}

/// The program at `path`, if this user can run it. On Windows its extension may be left out.
pub fn program(path: &Path) -> Option<PathBuf> {
    if is_program(path) {
        return Some(path.to_owned());
    }
    if cfg!(windows) {
        let name = path.file_name()?.to_str()?;
        return ["exe", "cmd", "bat", "com"]
            .iter()
            .map(|extension| path.with_file_name(format!("{name}.{extension}")))
            .find(|path| path.is_file());
    }
    None
}

#[cfg(unix)]
mod system {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, FileExt, MetadataExt, OpenOptionsExt, PermissionsExt};
    use std::os::unix::process::CommandExt;

    impl Private for DirBuilder {
        fn private(&mut self) -> &mut Self {
            self.mode(0o700)
        }
    }

    impl Private for OpenOptions {
        fn private(&mut self) -> &mut Self {
            self.mode(0o600)
        }
    }

    impl Careful for OpenOptions {
        fn no_follow(&mut self) -> &mut Self {
            use rustix::fs::OFlags;
            self.custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::NOCTTY).bits() as i32)
        }
    }

    /// Whether `path` is a real folder of this user's that nobody else can open.
    pub fn is_private(path: &Path) -> io::Result<bool> {
        let metadata = fs::symlink_metadata(path)?;
        Ok(metadata.is_dir() && is_own(&metadata) && metadata.mode() & 0o077 == 0)
    }

    pub fn is_own(metadata: &fs::Metadata) -> bool {
        metadata.uid() == rustix::process::geteuid().as_raw()
    }

    pub fn is_program(path: &Path) -> bool {
        path.is_file() && rustix::fs::access(path, rustix::fs::Access::EXEC_OK).is_ok()
    }

    pub fn make_program(path: &Path) -> io::Result<()> {
        fs::set_permissions(path, fs::Permissions::from_mode(0o755))
    }

    /// Whether the file's owner can't write to it.
    pub fn is_read_only(permissions: &cap_std::fs::Permissions) -> bool {
        use cap_std::fs::PermissionsExt;
        permissions.mode() & 0o200 == 0
    }

    pub fn read_exact_at(file: &File, bytes: &mut [u8], offset: u64) -> io::Result<()> {
        file.read_exact_at(bytes, offset)
    }

    /// Starts the program in a group of its own, for [`kill_group`].
    pub fn own_group(command: &mut Command) -> &mut Command {
        command.process_group(0)
    }

    /// Ends a program from [`own_group`] with everything it started.
    pub fn kill_group(child: &Child) {
        use rustix::process::{Pid, Signal, kill_process_group};
        let _ = kill_process_group(Pid::from_child(child), Signal::KILL);
    }

    /// Ends a program.
    pub fn stop(child: &mut Child) -> io::Result<()> {
        child.kill()
    }

    /// Linux and macOS tell who holds the daemon's lock.
    pub fn note_holder(_: &Path) -> Result<()> {
        Ok(())
    }

    /// Removes what a daemon that ended without tidying up left at `path`.
    pub fn clear_socket(path: &Path) -> Result<()> {
        use std::os::unix::fs::FileTypeExt;
        match fs::symlink_metadata(path) {
            Ok(meta) if meta.file_type().is_socket() => Ok(fs::remove_file(path)?),
            Ok(_) => anyhow::bail!("refusing to replace {}", path.display()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn close_socket_to_others(path: &Path) -> io::Result<()> {
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
    }

    /// The shells of a terminal, best first.
    pub fn shells() -> Vec<String> {
        std::env::var("SHELL").into_iter().chain(["/bin/sh".to_owned()]).collect()
    }

    /// Runs `stop` once when the computer or the user ends the daemon.
    pub fn on_end(stop: impl FnOnce() + Send + 'static) -> Result<()> {
        use signal_hook::consts::{SIGINT, SIGTERM};
        let mut signals = signal_hook::iterator::Signals::new([SIGINT, SIGTERM])?;
        std::thread::spawn(move || {
            if signals.forever().next().is_some() {
                stop();
            }
        });
        Ok(())
    }

    /// Moves an entry, and fails where one is unless it may be replaced.
    pub fn move_entry(
        from: (&cap_std::fs::Dir, &OsStr),
        to: (&cap_std::fs::Dir, &OsStr),
        replace: bool,
    ) -> io::Result<()> {
        use rustix::fs::RenameFlags;
        let flags = if replace { RenameFlags::empty() } else { RenameFlags::NOREPLACE };
        Ok(rustix::fs::renameat_with(from.0, from.1, to.0, to.1, flags)?)
    }

    pub fn plain(path: PathBuf) -> PathBuf {
        path
    }

    pub(super) fn shown(path: &str) -> String {
        path.to_owned()
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::os::windows::fs::{FileExt, MetadataExt, OpenOptionsExt};
    use std::os::windows::process::CommandExt;

    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x20_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x200;
    const CREATE_NO_WINDOW: u32 = 0x800_0000;

    // A user's own folders are private on Windows, and what is made in them is too.
    impl Private for DirBuilder {
        fn private(&mut self) -> &mut Self {
            self
        }
    }

    impl Private for OpenOptions {
        fn private(&mut self) -> &mut Self {
            self
        }
    }

    impl Careful for OpenOptions {
        /// Opens the link itself, which is no regular file.
        fn no_follow(&mut self) -> &mut Self {
            self.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        }
    }

    pub fn is_private(path: &Path) -> io::Result<bool> {
        let metadata = fs::symlink_metadata(path)?;
        Ok(metadata.is_dir() && is_own(&metadata))
    }

    pub fn is_own(metadata: &fs::Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
    }

    pub fn is_program(path: &Path) -> bool {
        path.is_file()
            && path.extension().is_some_and(|extension| {
                ["exe", "cmd", "bat", "com"].iter().any(|known| extension.eq_ignore_ascii_case(known))
            })
    }

    pub fn make_program(_: &Path) -> io::Result<()> {
        Ok(())
    }

    pub fn is_read_only(permissions: &cap_std::fs::Permissions) -> bool {
        permissions.readonly()
    }

    pub fn read_exact_at(file: &File, mut bytes: &mut [u8], mut offset: u64) -> io::Result<()> {
        while !bytes.is_empty() {
            let count = file.seek_read(bytes, offset)?;
            if count == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            bytes = &mut bytes[count..];
            offset += count as u64;
        }
        Ok(())
    }

    pub fn own_group(command: &mut Command) -> &mut Command {
        command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
    }

    pub fn kill_group(child: &Child) {
        let _ = outpost_protocol::local::background("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .output();
    }

    /// Every process: its parent and the name of its program.
    pub fn processes() -> std::collections::HashMap<u32, (u32, String)> {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
        };
        let mut found = std::collections::HashMap::new();
        // SAFETY: the entry says its own size, as the calls need, and the snapshot is closed once.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return found;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                let name = entry.szExeFile.split(|unit| *unit == 0).next().unwrap_or_default();
                found.insert(entry.th32ProcessID, (entry.th32ParentProcessID, String::from_utf16_lossy(name)));
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        found
    }

    /// Ends a program, and the one behind it where it is a `.cmd` file.
    pub fn stop(child: &mut Child) -> io::Result<()> {
        kill_group(child);
        child.kill()
    }

    /// Writes down who holds the daemon's lock, for an installer that asks before it stops it.
    pub fn note_holder(dir: &Path) -> Result<()> {
        Ok(fs::write(dir.join("outpostd.pid"), std::process::id().to_string())?)
    }

    pub fn clear_socket(path: &Path) -> Result<()> {
        match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        }
    }

    /// The folder it is in is closed to others.
    pub fn close_socket_to_others(_: &Path) -> io::Result<()> {
        Ok(())
    }

    pub fn shells() -> Vec<String> {
        let path = std::env::var_os("PATH").unwrap_or_default();
        ["pwsh.exe", "powershell.exe"]
            .into_iter()
            .filter(|name| find_in(&path, name).is_some())
            .map(str::to_owned)
            .chain([std::env::var("COMSPEC").unwrap_or("cmd.exe".to_owned())])
            .collect()
    }

    /// Lets Ctrl+C stop what runs in a terminal. A program that starts in a
    /// group of its own, as the daemon does, ignores Ctrl+C, and so does
    /// everything that it starts.
    pub fn let_ctrl_c_through() {
        use windows_sys::Win32::System::Console::{CTRL_C_EVENT, GetConsoleWindow, SetConsoleCtrlHandler};
        unsafe extern "system" fn ignore(event: u32) -> i32 {
            i32::from(event == CTRL_C_EVENT)
        }
        // SAFETY: the handler is a plain function that lives as long as the program.
        unsafe {
            // Nobody types in a console without a window, so a Ctrl+C there comes
            // from a program that shares it, and isn't for the daemon.
            if GetConsoleWindow().is_null() {
                SetConsoleCtrlHandler(Some(ignore), 1);
            }
            SetConsoleCtrlHandler(None, 0);
        }
    }

    /// Windows ends a program without a window without asking it.
    pub fn on_end(_: impl FnOnce() + Send + 'static) -> Result<()> {
        Ok(())
    }

    pub fn move_entry(
        from: (&cap_std::fs::Dir, &OsStr),
        to: (&cap_std::fs::Dir, &OsStr),
        replace: bool,
    ) -> io::Result<()> {
        // A change of case only finds the entry itself.
        let same = || from.1.eq_ignore_ascii_case(to.1);
        if !replace && to.0.symlink_metadata(to.1).is_ok() && !same() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        from.0.rename(from.1, to.0, to.1)
    }

    /// `\\?\C:\folder` as `C:/folder`, which Windows opens as well and other programs know.
    pub fn plain(path: PathBuf) -> PathBuf {
        let Some(text) = path.to_str() else {
            return path;
        };
        let text = match text.strip_prefix(r"\\?\UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => text.strip_prefix(r"\\?\").unwrap_or(text).to_owned(),
        };
        shown(&text).into()
    }

    pub(super) fn shown(path: &str) -> String {
        path.replace('\\', "/")
    }
}

pub use system::*;
use system::shown;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_paths_with_slashes() {
        assert_eq!(text(&Path::new("src").join("main.rs")).unwrap(), "src/main.rs");
        let folder = tempfile::tempdir().unwrap();
        let real = canonicalize(folder.path()).unwrap();
        assert!(real.is_dir() && !real.to_str().unwrap().contains('\\'), "{}", real.display());
    }

    #[test]
    fn finds_programs_on_a_path() {
        let folder = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) { "tool.cmd" } else { "tool" };
        fs::write(folder.path().join(name), "").unwrap();
        make_program(&folder.path().join(name)).unwrap();
        fs::write(folder.path().join("notes.txt"), "").unwrap();
        let path = std::env::join_paths([Path::new("relative"), folder.path()]).unwrap();
        assert_eq!(find_in(&path, "tool"), Some(folder.path().join(name)));
        assert_eq!(find_in(&path, "notes.txt"), None);
    }

    #[test]
    fn keeps_an_entry_that_is_in_the_way() {
        let folder = tempfile::tempdir().unwrap();
        let dir = cap_std::fs::Dir::open_ambient_dir(folder.path(), cap_std::ambient_authority()).unwrap();
        dir.write("a", "a").unwrap();
        dir.write("b", "b").unwrap();
        let (a, b) = (OsStr::new("a"), OsStr::new("b"));
        assert!(move_entry((&dir, a), (&dir, b), false).is_err());
        move_entry((&dir, a), (&dir, b), true).unwrap();
        assert_eq!(dir.read_to_string("b").unwrap(), "a");
    }
}
