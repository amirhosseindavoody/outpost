//! Portable Win32 host for the embedded outpost desktop bundle.
#![windows_subsystem = "windows"]

use nsh_core::{desktop::MainWindowOptions, image::AssetBase};
use nsh_platform_windows::{
    AppOptions, AppSource, Appearance, Bundle, CacheOptions, Limits, fatal_error, run_app,
    set_ui_sets,
};
use serde::Deserialize;
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{self, ExitCode},
};

const MANIFEST: &str = include_str!("../../nsh.json");
const BYTECODE: &[u8] = include_bytes!("../../.nsh/out/windows-portable-bundle/bundle.nshc");

// `ASSETS` (path, bytes) and `ASSETS_HASH`, written by build.rs.
include!(concat!(env!("OUT_DIR"), "/assets.rs"));

#[derive(Deserialize)]
struct Manifest {
    name: String,
    id: String,
    window: serde_json::Value,
    #[serde(default)]
    appearance: Option<String>,
}

/// Unpacks the embedded assets once per build into
/// `%LOCALAPPDATA%\outpost\assets\<hash>`, or `data\assets\<hash>` beside the
/// program, and returns that folder. nsh reads `asset:/` files (icons, fonts)
/// only from a directory.
fn unpack_assets(data: Option<&Path>) -> Result<PathBuf, String> {
    let base = data
        .map(Path::to_owned)
        .unwrap_or_else(|| {
            env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(env::temp_dir).join("outpost")
        })
        .join("assets");
    let dir = base.join(ASSETS_HASH);
    if dir.is_dir() {
        return Ok(dir);
    }
    let staging = base.join(format!(".{ASSETS_HASH}-{}", process::id()));
    let result = write_assets(&staging).and_then(|()| {
        fs::rename(&staging, &dir).or_else(|error| {
            // Another outpost window unpacked the same build first.
            if dir.is_dir() { Ok(()) } else { Err(error.to_string()) }
        })
    });
    let _ = fs::remove_dir_all(&staging);
    result.map(|()| dir)
}

fn write_assets(root: &Path) -> Result<(), String> {
    for (relative, bytes) in ASSETS {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
        }
        fs::write(&path, bytes).map_err(|error| format!("{}: {error}", path.display()))?;
    }
    Ok(())
}

fn appearance(value: Option<&str>) -> Appearance {
    match value {
        Some("light") => Appearance::Light,
        Some("dark") => Appearance::Dark,
        _ => Appearance::System,
    }
}

const USAGE: &str = "Usage: outpost [path]\n       outpost [user@]host:path\n       outpost ssh <[user@]host[:path] | name>\n       outpost --version";

#[link(name = "kernel32")]
unsafe extern "system" {
    fn AttachConsole(process: u32) -> i32;
    fn GetStdHandle(kind: u32) -> *mut core::ffi::c_void;
}

/// Prints to the console or pipe that started this window-subsystem app.
/// Windows gives such an app no console of its own, so plain `println!` is
/// lost when it runs from a terminal; a pipe (`| Out-String`, `> file`) is
/// inherited as stdout and works as usual.
fn print_to_terminal(text: &str) {
    use std::io::Write;
    const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
    const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
    // SAFETY: plain Win32 calls with constant arguments.
    let handle = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) };
    if !handle.is_null() && handle as isize != -1 {
        let _ = writeln!(std::io::stdout(), "{text}");
        return;
    }
    // SAFETY: as above.
    if unsafe { AttachConsole(ATTACH_PARENT_PROCESS) } != 0
        && let Ok(mut console) = fs::OpenOptions::new().write(true).open("CONOUT$")
    {
        // The shell has already drawn its prompt, so start on a fresh line.
        let _ = write!(console, "\r\n{}\r\n", text.replace('\n', "\r\n"));
    }
}

/// Arguments that aren't a folder to open: what Windows starts the app with
/// when a notification is pressed after its window closed, and what the
/// uninstaller passes for Native Shell to forget the app's notifications.
const SYSTEM_ARGUMENTS: [&str; 3] = ["-ToastActivated", "-Embedding", "--nsh-unregister"];

fn run() -> Result<ExitCode, String> {
    let args = env::args()
        .skip(1)
        .filter(|arg| !SYSTEM_ARGUMENTS.contains(&arg.as_str()))
        .collect::<Vec<_>>();
    match args.as_slice() {
        [flag] if flag == "--version" || flag == "-V" => {
            print_to_terminal(&format!("outpost {}", outpost::RELEASE));
            return Ok(ExitCode::SUCCESS);
        }
        [flag] if flag == "--help" || flag == "-h" => {
            print_to_terminal(USAGE);
            return Ok(ExitCode::SUCCESS);
        }
        _ => {}
    }
    let data = env::current_exe().ok().and_then(|program| outpost::portable::data_folder(&program));
    if let Some(data) = &data {
        for (name, folder) in outpost::portable::variables(data, |name| env::var_os(name).is_some()) {
            // SAFETY: nothing has started a thread yet.
            unsafe { env::set_var(name, folder) };
        }
    }
    if !args.is_empty() {
        outpost_native::set_target(
            outpost::Target::from_arguments(&args).map_err(|error| format!("{error:#}"))?,
        );
    }
    let manifest: Manifest = serde_json::from_str(MANIFEST).map_err(|error| error.to_string())?;
    // SAFETY: the pinned Native Shell CLI compiled this app's embedded bytecode.
    let mut bundle = unsafe { Bundle::bytecode(BYTECODE.to_vec()) }.with_app_id(Some(&manifest.id));
    bundle.main_window = Some(MainWindowOptions::from_json(&manifest.window)?);
    let assets = unpack_assets(data.as_deref()).map_err(|error| format!("Cannot unpack outpost's assets: {error}"))?;
    let options = AppOptions {
        // For notifications. The windows show the program's own.
        icon: Some(assets.join("outpost.png")),
        asset_base: Some(AssetBase::Directory(assets)),
        appearance: appearance(manifest.appearance.as_deref()),
        app_id: manifest.id,
        title: manifest.name,
        limits: Limits::standalone(),
        cache: CacheOptions::off(),
        ..AppOptions::default()
    };
    set_ui_sets(vec![
        nsh_base::registry(),
        outpost_native::__nsh_native_module(),
    ]);
    Ok(run_app(AppSource::Bundle(bundle), options))
}

fn main() -> ExitCode {
    if let Some(answered) = outpost::ask::helper() {
        return answered;
    }
    match run() {
        Ok(code) => code,
        Err(error) => {
            fatal_error(&error);
            ExitCode::FAILURE
        }
    }
}
