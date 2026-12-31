use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost::remote::{Preparation, prepare};
use outpost::update::RemoteUpgrade;
use outpost::{
    Client, DaemonStatusInfo, Target, remotes, restart_local_daemon, restart_ssh_daemon,
    stop_local_daemon, stop_ssh_daemon,
};
use outpost_protocol::{ClientCommand, window};
use std::io::{self, IsTerminal, Read, Write};
use std::process::ExitCode;
use std::thread;
use std::time::{Duration, Instant};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn main() -> Result<ExitCode> {
    if let Some(answered) = outpost::ask::helper() {
        return Ok(answered);
    }
    if io::stdin().is_terminal() {
        outpost::ask::in_terminal();
    }
    run().map(|()| ExitCode::SUCCESS)
}

fn run() -> Result<()> {
    let mut args = env::args().skip(1).collect::<Vec<_>>();
    if args == ["--help"] || args == ["-h"] {
        println!(
            "Usage: outpost [--list] [[user@host:]path]\n       outpost [--list] ssh <[user@]host[:path] | name>\n       outpost --restore\n       outpost remotes\n       outpost status [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost stop [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost restart [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost reload [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost update [ssh <[user@]host[:path] | name> | [user@]host]\n       outpost open [--wait] <file[:line[:col]] | file line [col] | folder>\n       outpost -a <folder>\n       outpost run <action-id>\n       outpost show [--title T]\n       outpost devcontainer up|rebuild|down|status [path]\n       outpost devcontainer open [path]\n       outpost block kinds | list | describe <id> | new <kind> [json] | call <id> <method> [json]\n       outpost api list | describe <kind>\n       outpost layout"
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
    if let Some(subcommand) = args.first().map(String::as_str) {
        match subcommand {
            "open" | "-a" | "--add" => return open_in_window(&args[1..]),
            "run" => return run_in_window(&args[1..]),
            "show" => return show_in_window(&args[1..]),
            "status" | "stop" | "restart" | "reload" => {
                return handle_daemon_command(subcommand, &args[1..]);
            }
            "devcontainer" => return devcontainer_command(&args[1..]),
            "block" | "api" | "layout" => return block_command(subcommand, &args[1..]),
            "events" => return events_command(&args[1..]),
            "__skill" | "__session-start" => {
                print!(
                    "{}",
                    outpost_protocol::agentguide::internal(subcommand).unwrap_or_default()
                );
                return Ok(());
            }
            _ => {}
        }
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

fn devcontainer_command(args: &[String]) -> Result<()> {
    let usage = "Usage: outpost devcontainer up|rebuild|down|status|open [path]";
    let (action, path) = match args {
        [action] if !action.starts_with('-') => (action.as_str(), PathBuf::from(".")),
        [action, path] if !action.starts_with('-') && !path.starts_with('-') => {
            (action.as_str(), PathBuf::from(path))
        }
        _ => bail!("{usage}"),
    };
    let mut printed = false;
    let mut log = |line: &str| {
        let mut stdout = io::stdout();
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
        printed = true;
    };
    if action == "open" {
        let status = outpost::devcontainer::up(&path, &mut log)?;
        let (folder, user) = outpost::devcontainer::container_workspace(&path)?;
        print_devcontainer_status(printed, &status);
        return launch_app(
            Some(Target::Container {
                container: status.id,
                path: folder,
            }),
            user,
        );
    }
    let status = match action {
        "up" => outpost::devcontainer::up(&path, &mut log)?,
        "rebuild" => outpost::devcontainer::rebuild(&path, &mut log)?,
        "down" => outpost::devcontainer::down(&path, &mut log)?,
        "status" => outpost::devcontainer::status(&path, &mut log)?,
        _ => bail!("{usage}"),
    };
    print_devcontainer_status(printed, &status);
    Ok(())
}

fn print_devcontainer_status(printed: bool, status: &outpost::devcontainer::Status) {
    if printed {
        println!();
    }
    println!("container\t{}", status.id);
    println!("state\t{}", status.state);
    println!("image\t{}", status.image);
    println!("ports\t{}", status.ports);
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

/// `outpost block | api | layout` in the workspace of `OUTPOST_ROOT` (and
/// `OUTPOST_HOST`), or the current folder.
fn block_command(command: &str, args: &[String]) -> Result<()> {
    let mut client = Client::connect(Target::from_env()?)?;
    let output = outpost_protocol::blockcli::run(command, args, &mut |request| {
        client
            .request(request)
            .map_err(|error| format!("{error:#}"))
    })
    .map_err(|message| anyhow!(message))?;
    println!("{output}");
    Ok(())
}

/// `outpost events [--pty <id>]...`: the workspace's daemon events as JSON
/// lines; `--topic` follows the workspace's bus instead (file.saved,
/// agent.status, ...).
fn events_command(args: &[String]) -> Result<()> {
    let parsed = outpost_protocol::blockcli::parse_events_args(args).map_err(|usage| anyhow!(usage))?;
    let mut client = Client::connect(Target::from_env()?)?;
    let stdout = io::stdout();
    if !parsed.topics.is_empty() {
        return outpost_protocol::blockcli::follow_topics(
            parsed.topics,
            parsed.after,
            &mut |request| client.request(request).map_err(|error| format!("{error:#}")),
            &mut |line| {
                let mut out = stdout.lock();
                writeln!(out, "{line}").and_then(|()| out.flush()).is_ok()
            },
        )
        .map_err(|message| anyhow!(message));
    }
    let outpost_protocol::Response::StreamSubscribed =
        client.request(outpost_protocol::Request::StreamSubscribe)?
    else {
        bail!("unexpected subscribe response");
    };
    for id in parsed.ptys {
        client.send(&outpost_protocol::Request::StreamPtyAttach { id, offset: 0 })?;
    }
    while let Some(response) = client.next_response()? {
        let outpost_protocol::Response::StreamEvent { event } = response else {
            continue;
        };
        let line = outpost_protocol::blockcli::event_line(&event)?;
        let mut out = stdout.lock();
        if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
            return Ok(());
        }
    }
    Ok(())
}

fn open_in_window(args: &[String]) -> Result<()> {
    if let Some(url) = window::parse_open_url(args) {
        Client::connect_existing_local()?
            .post_client_command(None, ClientCommand::OpenUrl { url })?;
        return Ok(());
    }
    let request = window::parse_open(args).map_err(|usage| anyhow!(usage))?;
    let absolute = absolute_path(Path::new(&request.path))?;
    let path = absolute.to_str().context("path must be UTF-8")?.to_owned();
    let mut client = Client::connect_existing_local()?;
    let id = client.post_client_command(None, request.command(path))?;
    if request.wait {
        wait_until_claimed(&mut client, id)?;
    }
    Ok(())
}

fn run_in_window(args: &[String]) -> Result<()> {
    let action = window::parse_run(args).map_err(|usage| anyhow!(usage))?;
    let mut client = Client::connect_existing_local()?;
    client.post_client_command(None, ClientCommand::RunAction { action })?;
    Ok(())
}

fn show_in_window(args: &[String]) -> Result<()> {
    let title = window::parse_show_title(args).map_err(|usage| anyhow!(usage))?;
    let mut text = String::new();
    io::stdin().read_to_string(&mut text)?;
    ensure!(
        text.len() <= outpost_protocol::MAX_CLIENT_SHOW_TEXT,
        "buffer text must be at most 1 MiB"
    );
    let mut client = Client::connect_existing_local()?;
    client.post_client_command(None, ClientCommand::ShowBuffer { title, text })?;
    Ok(())
}

fn wait_until_claimed(client: &mut Client, id: u64) -> Result<()> {
    let started = Instant::now();
    loop {
        let state = client.client_command_status(id)?;
        if state.done {
            return Ok(());
        }
        if started.elapsed() >= Duration::from_secs(10) && !state.claimed {
            eprintln!("No outpost window claimed the file");
            std::process::exit(1);
        }
        thread::sleep(Duration::from_millis(200));
    }
}

fn absolute_path(path: &Path) -> Result<PathBuf> {
    if let Ok(canonical) = fs::canonicalize(path) {
        return Ok(canonical);
    }
    std::path::absolute(path).with_context(|| format!("resolve {}", path.display()))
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
    let program = outpost::desktop::this_program()?;
    if env::var_os("OUTPOST_UPDATE_BIN_DIR").is_none() && outpost::desktop::window_of(&program).is_some() {
        let version = outpost::desktop::update(&manifest, &program)?;
        println!("Updated outpost and its window to {version}. Open it again to use it.");
        if let Some(host) = host.as_deref() {
            println!("The daemon on {host} is updated when the new window connects to it.");
        }
        return Ok(());
    }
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
    launch_app(target, None)
}

fn launch_app(target: Option<Target>, container_user: Option<String>) -> Result<()> {
    let program = outpost::desktop::this_program()?;
    let checkout = env::var_os("OUTPOST_APP_DIR").map(PathBuf::from);
    let window = outpost::desktop::window_of(&program).filter(|_| checkout.is_none());
    let mut command = match &window {
        Some(window) => outpost_protocol::local::background(window),
        None => {
            let dir = checkout.unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."));
            ensure!(
                dir.join("nsh.json").is_file(),
                "this copy of outpost has no window; install the outpost-desktop download, or set OUTPOST_APP_DIR to the outpost app checkout"
            );
            let mut command = outpost_protocol::local::background("nsh");
            command.arg("run").arg(dir);
            command
        }
    };
    command
        .env(outpost::ask::PROGRAM, &program)
        .env_remove("OUTPOST_HOST")
        .env_remove("OUTPOST_ROOT")
        .env_remove("OUTPOST_CONTAINER")
        .env_remove("OUTPOST_CONTAINER_USER");

    if env::var_os("OUTPOST_DAEMON").is_none()
        && let Some(daemon) = outpost::desktop::daemon_of(&program)?
    {
        command.env("OUTPOST_DAEMON", daemon);
    }
    match target {
        Some(Target::Local(path)) => {
            command.env("OUTPOST_ROOT", path);
        }
        Some(Target::Ssh { host, path }) => {
            command.env("OUTPOST_HOST", host).env("OUTPOST_ROOT", path);
        }
        Some(Target::Container { container, path }) => {
            command
                .env("OUTPOST_CONTAINER", container)
                .env("OUTPOST_ROOT", path);
            if let Some(user) = container_user.filter(|user| !user.is_empty()) {
                command.env("OUTPOST_CONTAINER_USER", user);
            }
        }
        None => {}
    }
    let status = command
        .status()
        .context(if window.is_some() { "open outpost's window" } else { "run Native Shell (add nsh 0.12 to PATH)" })?;
    ensure!(status.success(), "outpost's window exited with {status}");
    Ok(())
}
