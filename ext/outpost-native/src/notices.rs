//! What the windows on this computer tell each other about desktop
//! notifications, in a folder beside `state.json`: which window shows one, and
//! a press that the system gave to another window than the one that shows it.
//! Windows does that, since every outpost window is the same app to it.

use crate::config::{client_state_path, private_folder};
use nsh_core::prelude::*;
use outpost_protocol::patch::digest;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    time::Duration,
};

/// How long the files are kept. No request waits as long unnoticed.
const KEPT: Duration = Duration::from_secs(24 * 60 * 60);
/// How long a press waits for its window. Later it would come as a surprise.
const PRESS_LIFE: Duration = Duration::from_secs(20);

/// Desktop notifications, as the windows of this computer share them.
#[module]
pub struct Notices;

#[module]
impl Notices {
    /// Whether this window is the first to ask about the notification `id`,
    /// and so the one to show it.
    pub async fn claim(id: String) -> bool {
        blocking(move || folder().is_none_or(|folder| claim(&folder, &id))).await.unwrap_or(true)
    }

    /// Forgets the claim of the notification `id`, once its request is answered.
    pub async fn release(id: String) {
        let _ = blocking(move || folder().map(|folder| fs::remove_file(file(&folder, &id, "shown")))).await;
    }

    /// Leaves a press of the notification `id` for the window that shows it:
    /// the button's id, or "" for the notification itself.
    pub async fn leave_press(id: String, action: String) -> Result<(), String> {
        let_others_come_forward();
        blocking(move || leave_press(&folder().ok_or("No state folder")?, &id, &action))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Takes a press that another window left for the notification `id`.
    pub async fn take_press(id: String) -> Option<String> {
        blocking(move || take_press(&folder()?, &id, PRESS_LIFE)).await.ok().flatten()
    }
}

/// Windows brings the window forward that heard the press, and lets no other
/// one take its place unless that one says so.
#[cfg(windows)]
fn let_others_come_forward() {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn AllowSetForegroundWindow(process: u32) -> i32;
    }
    const ANY_PROCESS: u32 = u32::MAX;
    // SAFETY: a plain call with a constant.
    unsafe { AllowSetForegroundWindow(ANY_PROCESS) };
}

#[cfg(not(windows))]
fn let_others_come_forward() {}

fn folder() -> Option<PathBuf> {
    Some(client_state_path()?.with_file_name("notifications"))
}

fn file(folder: &Path, id: &str, what: &str) -> PathBuf {
    folder.join(format!("{:016x}{:016x}.{what}", digest(id), digest(&format!("{id}\n"))))
}

/// Whether nobody claimed `id` before. A folder that can't be written counts
/// as nobody: a notification too many is better than none.
fn claim(folder: &Path, id: &str) -> bool {
    if private_folder(folder).is_err() {
        return true;
    }
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if older_than(&entry.path(), KEPT) {
            let _ = fs::remove_file(entry.path());
        }
    }
    let made = fs::OpenOptions::new().write(true).create_new(true).open(file(folder, id, "shown"));
    !matches!(made, Err(error) if error.kind() == ErrorKind::AlreadyExists)
}

fn leave_press(folder: &Path, id: &str, action: &str) -> Result<(), String> {
    private_folder(folder)?;
    let path = file(folder, id, "press");
    // Whole at once, since the other window may look at any time.
    let part = file(folder, id, &format!("part{}", std::process::id()));
    fs::File::create(&part)
        .and_then(|mut file| file.write_all(action.as_bytes()))
        .and_then(|()| fs::rename(&part, &path))
        .map_err(|error| format!("Write {}: {error}", path.display()))
}

fn take_press(folder: &Path, id: &str, life: Duration) -> Option<String> {
    let path = file(folder, id, "press");
    if !path.exists() {
        return None;
    }
    // Two windows may look at once: the one that moves the file has the press.
    let mine = file(folder, id, &format!("taken{}", std::process::id()));
    fs::rename(&path, &mine).ok()?;
    let action = (!older_than(&mine, life)).then(|| fs::read_to_string(&mine).ok()).flatten();
    let _ = fs::remove_file(&mine);
    action
}

fn older_than(path: &Path, age: Duration) -> bool {
    let changed = fs::metadata(path).and_then(|meta| meta.modified());
    changed.is_ok_and(|changed| changed.elapsed().is_ok_and(|elapsed| elapsed > age))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("outpost-notices-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    #[test]
    fn one_window_shows_a_notification() {
        let folder = scratch("claim");
        assert!(claim(&folder, "a/1"));
        assert!(!claim(&folder, "a/1"));
        assert!(claim(&folder, "a/2"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_press_is_taken_once_and_only_while_it_is_new() {
        let folder = scratch("press");
        assert_eq!(take_press(&folder, "a/1", PRESS_LIFE), None);
        leave_press(&folder, "a/1", "allow").unwrap();
        assert_eq!(take_press(&folder, "a/2", PRESS_LIFE), None);
        assert_eq!(take_press(&folder, "a/1", PRESS_LIFE).as_deref(), Some("allow"));
        assert_eq!(take_press(&folder, "a/1", PRESS_LIFE), None);
        leave_press(&folder, "a/1", "").unwrap();
        assert_eq!(take_press(&folder, "a/1", PRESS_LIFE).as_deref(), Some(""));
        leave_press(&folder, "a/1", "allow").unwrap();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(take_press(&folder, "a/1", Duration::from_millis(1)), None);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0, "nothing stays behind");
        fs::remove_dir_all(folder).unwrap();
    }
}
