//! Portable Win32 host for the embedded outpost desktop bundle.
#![windows_subsystem = "windows"]

use nsh_core::desktop::MainWindowOptions;
use nsh_platform_windows::{
    AppOptions, AppSource, Appearance, Bundle, CacheOptions, Limits, fatal_error, run_app,
    set_ui_sets,
};
use serde::Deserialize;
use std::{env, process::ExitCode};

const MANIFEST: &str = include_str!("../../nsh.json");
const BYTECODE: &[u8] = include_bytes!("../../.nsh/out/windows-portable-bundle/bundle.nshc");

#[derive(Deserialize)]
struct Manifest {
    name: String,
    id: String,
    window: serde_json::Value,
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
    let options = AppOptions {
        app_id: manifest.id,
        title: manifest.name,
        appearance: Appearance::Dark,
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
