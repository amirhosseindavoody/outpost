use anyhow::{Context, Result, bail, ensure};
use outpost::remote::{Preparation, prepare};
use outpost::{Client, Target, remotes};
use std::io::{self, IsTerminal, Write};
use std::process::Command;
use std::{
    env,
    path::{Path, PathBuf},
};

fn main() -> Result<()> {
    let mut args = env::args().skip(1).collect::<Vec<_>>();
    if args == ["--help"] || args == ["-h"] {
        println!(
            "Usage: outpost [--list] [[user@host:]path]\n       outpost [--list] ssh <[user@]host:path | name>\n       outpost remotes\n       outpost reload [ssh <[user@]host[:path] | name> | [user@]host]"
        );
        return Ok(());
    }
    if args == ["--version"] {
        println!("outpost {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args == ["remotes"] {
        for (name, target) in remotes::load()? {
            println!("{name}\t{target}");
        }
        return Ok(());
    }
    if args.first().is_some_and(|arg| arg == "reload") {
        let host = Target::daemon_target_from_arguments(&args[1..])?;
        let mut client = match host.as_deref() {
            Some(host) => {
                ensure!(
                    outpost::remote::running(host)
                        .with_context(|| format!("inspect outpostd on {host}"))?
                        .is_some(),
                    "outpostd on {host} is not running"
                );
                Client::connect_daemon_ssh(host)?
            }
            None => Client::connect_existing_local()?,
        };
        let path = client.reload_daemon()?;
        if let Some(path) = path {
            println!("Reloaded outpostd configuration ({path})");
        } else {
            println!("Reloaded outpostd configuration");
        }
        return Ok(());
    }
    let list = args.first().is_some_and(|arg| arg == "--list");
    if list {
        args.remove(0);
    }
    let target = Target::from_arguments(&args)?;
    if list {
        if let Target::Ssh { host, .. } = &target {
            prepare_for_listing(host)?;
        }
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

fn prepare_for_listing(host: &str) -> Result<()> {
    let mut preparation =
        prepare(host, None).with_context(|| format!("prepare outpostd on {host}"))?;
    while let Preparation::ConfirmationRequired(daemon) = preparation {
        ensure!(
            io::stdin().is_terminal(),
            "daemon upgrade on {host} needs interactive confirmation"
        );
        let name = if daemon.version.is_empty() {
            "unknown version"
        } else {
            &daemon.version
        };
        eprint!(
            "Replace {name} (PID {}) on {host} and close its active sessions? [y/N] ",
            daemon.pid
        );
        io::stderr().flush()?;
        let mut answer = String::new();
        io::stdin().read_line(&mut answer)?;
        if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
            bail!("daemon upgrade canceled");
        }
        preparation =
            prepare(host, Some(&daemon)).with_context(|| format!("upgrade outpostd on {host}"))?;
    }
    Ok(())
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
