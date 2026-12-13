use anyhow::{Context, Result, bail, ensure};
use outpost::remote::{Preparation, prepare};
use outpost::update::RemoteUpgrade;
use outpost::{
    Client, DaemonStatusInfo, Target, remotes, restart_local_daemon, restart_ssh_daemon,
    stop_local_daemon, stop_ssh_daemon,
};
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
            "Usage: outpost [--list] [[user@host:]path]\n       outpost [--list] ssh <[user@]host:path | name>\n       outpost --restore\n       outpost remotes\n       outpost status [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost stop [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost restart [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost reload [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost update [ssh <[user@]host[:path] | name> | [user@]host]"
        );
        return Ok(());
    }
    if args == ["--version"] {
        println!("outpost {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args == ["--restore"] {
        return launch(None);
    }
    if args == ["remotes"] {
        for (name, target) in remotes::load()? {
            println!("{name}\t{target}");
        }
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("update") {
        return handle_update(&args[1..]);
    }
    if let Some(subcommand) = args.first().map(String::as_str)
        && matches!(subcommand, "status" | "stop" | "restart" | "reload")
    {
        return handle_daemon_command(subcommand, &args[1..]);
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
    launch(Some(target))
}

fn handle_daemon_command(subcommand: &str, args: &[String]) -> Result<()> {
    let host = Target::daemon_target_from_arguments_for(subcommand, args)?;
    match subcommand {
        "status" => match host.as_deref() {
            Some(host) => {
                if outpost::remote::running(host)
                    .with_context(|| format!("inspect outpostd on {host}"))?
                    .is_none()
                {
                    println!("outpostd on {host} is not running");
                    return Ok(());
                }
                let mut client = Client::connect_daemon_ssh(host)?;
                let status = client.daemon_status()?;
                print_status(Some(host), &status);
            }
            None => match Client::try_connect_existing_local()? {
                Some(mut client) => {
                    let status = client.daemon_status()?;
                    print_status(None, &status);
                }
                None => println!("outpostd is not running"),
            },
        },
        "stop" => match host.as_deref() {
            Some(host) => {
                if stop_ssh_daemon(host)? {
                    println!("Stopped outpostd on {host}");
                } else {
                    println!("outpostd on {host} is not running");
                }
            }
            None => {
                if stop_local_daemon()? {
                    println!("Stopped outpostd");
                } else {
                    println!("outpostd is not running");
                }
            }
        },
        "restart" => match host.as_deref() {
            Some(host) => {
                let status = restart_ssh_daemon(host)?;
                println!("Restarted outpostd on {host} (pid {})", status.pid);
            }
            None => {
                let status = restart_local_daemon()?;
                println!("Restarted outpostd (pid {})", status.pid);
            }
        },
        "reload" => {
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
        }
        _ => unreachable!(),
    }
    Ok(())
}

fn print_status(host: Option<&str>, status: &DaemonStatusInfo) {
    let target = host.map_or_else(|| "local".to_owned(), str::to_owned);
    println!("target\t{target}");
    println!("status\trunning");
    println!("pid\t{}", status.pid);
    println!("version\t{}", status.version);
    println!("protocol\tv{}", status.protocol_version);
    println!("uptime\t{}s", status.uptime_secs);
    println!("sessions\t{}", status.active_sessions);
    if let Some(path) = &status.config_path {
        println!("config\t{path}");
    }
}

fn prepare_for_listing(host: &str) -> Result<()> {
    let mut preparation =
        prepare(host, None).with_context(|| format!("prepare outpostd on {host}"))?;
    while let Preparation::ConfirmationRequired(daemon) = preparation {
        confirm_running_daemon(host, &daemon)?;
        preparation =
            prepare(host, Some(&daemon)).with_context(|| format!("upgrade outpostd on {host}"))?;
    }
    Ok(())
}

fn confirm_running_daemon(host: &str, daemon: &outpost::remote::RunningDaemon) -> Result<()> {
    ensure!(
        io::stdin().is_terminal(),
        "daemon upgrade on {host} needs interactive confirmation"
    );
    let name = if daemon.version.is_empty() {
        "unknown version"
    } else {
        daemon.version.as_str()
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
    Ok(())
}

fn manifest_url() -> Result<String> {
    match env::var("OUTPOST_UPDATE_MANIFEST") {
        Ok(value)
            if value.starts_with("https://")
                || value.starts_with("http://")
                || value.starts_with("file://") =>
        {
            Ok(value)
        }
        Ok(value) => {
            let path = PathBuf::from(&value)
                .canonicalize()
                .with_context(|| format!("open update manifest {value}"))?;
            Ok(format!("file://{}", path.display()))
        }
        Err(_) => Ok(outpost::update::RELEASE_MANIFEST.to_owned()),
    }
}

fn update_bin_dir() -> Result<PathBuf> {
    if let Some(path) = env::var_os("OUTPOST_UPDATE_BIN_DIR") {
        let path = PathBuf::from(path);
        std::fs::create_dir_all(&path)?;
        return Ok(path);
    }
    env::current_exe()?
        .parent()
        .context("find the outpost binary directory")
        .map(Path::to_path_buf)
}

fn handle_update(args: &[String]) -> Result<()> {
    let host = Target::daemon_target_from_arguments_for("update", args)?;
    let manifest = manifest_url()?;
    let bin_dir = update_bin_dir()?;
    let updated =
        outpost::update::apply_release(&manifest, &bin_dir, outpost::update::host_triple()?)?;
    println!(
        "Updated outpost {} in {}",
        updated.version,
        bin_dir.display()
    );
    if let Some(host) = host.as_deref() {
        let mut approved = None;
        loop {
            match outpost::update::upgrade_remote(
                &manifest,
                host,
                &bin_dir,
                &updated.version,
                approved.as_ref(),
            )? {
                RemoteUpgrade::Ready => {
                    println!("Updated outpostd on {host}");
                    break;
                }
                RemoteUpgrade::NeedsConfirmation(running) => {
                    confirm_running_daemon(host, &running)?;
                    approved = Some(running);
                }
            }
        }
    }
    Ok(())
}

fn launch(target: Option<Target>) -> Result<()> {
    let dir = env::var_os("OUTPOST_APP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
    ensure!(
        dir.join("nsh.json").is_file(),
        "set OUTPOST_APP_DIR to the outpost app checkout"
    );
    let mut command = Command::new("nsh");
    command
        .arg("run")
        .arg(&dir)
        .env_remove("OUTPOST_HOST")
        .env_remove("OUTPOST_ROOT");

    if env::var_os("OUTPOST_DAEMON").is_none() {
        let daemon = env::current_exe()?.with_file_name("outpostd");
        if daemon.is_file() {
            command.env("OUTPOST_DAEMON", daemon);
        }
    }
    match target {
        Some(Target::Local(path)) => {
            command.env("OUTPOST_ROOT", path);
        }
        Some(Target::Ssh { host, path }) => {
            command.env("OUTPOST_HOST", host).env("OUTPOST_ROOT", path);
        }
        None => {}
    }
    let status = command
        .status()
        .context("run Native Shell (add nsh 0.9 to PATH)")?;
    ensure!(status.success(), "Native Shell exited with {status}");
    Ok(())
}
