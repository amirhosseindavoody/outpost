use anyhow::{Context, Result, ensure};
use outpost::{Client, Target};
use std::process::Command;
use std::{
    env,
    path::{Path, PathBuf},
};

fn main() -> Result<()> {
    let mut args = env::args().skip(1).collect::<Vec<_>>();
    if args == ["--help"] || args == ["-h"] {
        println!(
            "Usage: outpost [--list] [[user@host:]path]\n       outpost [--list] ssh [user@]host:path"
        );
        return Ok(());
    }
    if args == ["--version"] {
        println!("outpost {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let list = args.first().is_some_and(|arg| arg == "--list");
    if list {
        args.remove(0);
    }
    let target = Target::from_arguments(&args)?;
    if list {
        let mut client = Client::connect(target)?;
        println!("{}", client.root());
        for entry in client.list(".")? {
            let suffix = if entry.kind == outpost_protocol::EntryKind::Directory {
                "/"
            } else {
                ""
            };
            println!("{}{suffix}", entry.name);
        }
        return Ok(());
    }
    launch(target)
}

fn launch(target: Target) -> Result<()> {
    let dir = env::var_os("OUTPOST_APP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    ensure!(
        dir.join("nsh.json").is_file(),
        "set OUTPOST_APP_DIR to the outpost app checkout"
    );
    let mut command = Command::new("nsh");
    command.arg("run").arg(&dir).env_remove("OUTPOST_HOST");

    if env::var_os("OUTPOST_DAEMON").is_none() {
        let daemon = env::current_exe()?.with_file_name("outpostd");
        if daemon.is_file() {
            command.env("OUTPOST_DAEMON", daemon);
        }
    }
    match target {
        Target::Local(path) => command.env("OUTPOST_ROOT", path),
        Target::Ssh { host, path } => command.env("OUTPOST_HOST", host).env("OUTPOST_ROOT", path),
    };
    let status = command
        .status()
        .context("run Native Shell (add nsh 0.9 to PATH)")?;
    ensure!(status.success(), "Native Shell exited with {status}");
    Ok(())
}
