//! `cargo xtask <task>`: what a change to outpost can be checked with beyond
//! its tests. See docs/building.md.

mod lines;
mod packages;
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
                      --update lists the packages whose version changed.";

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
