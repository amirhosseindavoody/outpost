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
/// `%LOCALAPPDATA%\outpost\assets\<hash>` and returns that folder. nsh reads
/// `asset:/` files (icons, fonts) only from a directory.
fn unpack_assets() -> Result<PathBuf, String> {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir)
        .join("outpost")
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

fn run() -> Result<ExitCode, String> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    if !args.is_empty() {
        outpost_native::set_target(
            outpost::Target::from_arguments(&args).map_err(|error| format!("{error:#}"))?,
        );
    }
    let manifest: Manifest = serde_json::from_str(MANIFEST).map_err(|error| error.to_string())?;
    // SAFETY: the pinned Native Shell CLI compiled this app's embedded bytecode.
    let mut bundle = unsafe { Bundle::bytecode(BYTECODE.to_vec()) }.with_app_id(Some(&manifest.id));
    bundle.main_window = Some(MainWindowOptions::from_json(&manifest.window)?);
    let assets = unpack_assets().map_err(|error| format!("Cannot unpack outpost's assets: {error}"))?;
    let options = AppOptions {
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
    match run() {
        Ok(code) => code,
        Err(error) => {
            fatal_error(&error);
            ExitCode::FAILURE
        }
    }
}
