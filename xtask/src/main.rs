//! `cargo xtask <task>`: what a change to outpost can be checked with beyond
//! its tests. See docs/building.md.

mod lines;
mod packages;
mod sign;
#[cfg(unix)]
mod bench;

use anyhow::{Result, bail};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const USAGE: &str = "cargo xtask <task>

  bench [--files N]   Builds the daemon with optimizations and measures it
                      against the budgets in xtask/src/bench.rs.
  lines [--update]    Checks that no source file is longer than its limit;
                      --update lowers the limits of files that got shorter.
  packages [--update] Checks packages/official.json against the folders;
                      --update lists the packages whose version changed.
  update-key <file>   Makes the key that signs releases: its secret half goes
                      into <file>, its public half into the repository.
  sign <archive>...   Signs release archives with the secret half, given in
                      OUTPOST_UPDATE_KEY.";

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("xtask is a folder of the repository")
        .to_owned()
}

fn run() -> Result<bool> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["lines"] => lines::check(&root(), false),
        ["lines", "--update"] => lines::check(&root(), true),
        ["packages"] => packages::check(&root(), false),
        ["packages", "--update"] => packages::check(&root(), true),
        ["update-key", file] => sign::make_key(&root(), Path::new(file)),
        ["sign", archives @ ..] if !archives.is_empty() => sign::sign(archives),
        #[cfg(unix)]
        ["bench"] => bench::run(&root(), 50_000),
        #[cfg(unix)]
        ["bench", "--files", count] => bench::run(&root(), count.parse()?),
        _ => bail!("{USAGE}"),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error:#}");
            ExitCode::from(2)
        }
    }
}
