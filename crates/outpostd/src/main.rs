#[cfg(unix)]
mod agent;
#[cfg(unix)]
mod agent_setup;
mod archive;
#[cfg(unix)]
mod blocks;
#[cfg(unix)]
mod buffer;
#[cfg(unix)]
mod checkpoint;
#[cfg(unix)]
mod bus;
#[cfg(unix)]
mod cli;
#[cfg(unix)]
mod commands;
#[cfg(unix)]
mod documents;
#[cfg(unix)]
mod events;
mod exclude;
#[cfg(unix)]
mod files;
#[cfg(unix)]
mod formatters;
mod git;
#[cfg(unix)]
mod graph;
#[cfg(unix)]
mod install;
#[cfg(unix)]
mod large;
#[cfg(unix)]
mod lsp;
#[cfg(unix)]
mod memory;
mod names;
#[cfg(unix)]
mod packages;
mod ports;
#[cfg(unix)]
mod pty;
#[cfg(unix)]
mod runtime;
#[cfg(unix)]
mod search;
#[cfg(unix)]
mod server;
#[cfg(unix)]
mod shell;
#[cfg(unix)]
mod stream;
#[cfg(unix)]
mod textfile;
#[cfg(unix)]
mod trust;
#[cfg(unix)]
mod watch;
#[cfg(unix)]
mod workspace;
#[cfg(unix)]
mod workspace_edit;
#[cfg(unix)]
mod worktree;

#[cfg(unix)]
fn main() -> anyhow::Result<()> {
    use std::env;
    let args = env::args().skip(1).collect::<Vec<_>>();
    if args.first().map(String::as_str) == Some("--agent-mock") {
        return agent::mock_main(&args[1..]);
    }
    if args.first().map(String::as_str) == Some("--install-into") {
        return install::main(&args[1..]);
    }
    if let Some((subcommand, rest)) = args.split_first()
        && let Some(result) = cli::run(subcommand, rest)
    {
        return result;
    }
    match args.as_slice() {
        [] => server::listen(),
        [flag] if flag == "--socket" => server::listen(),
        [flag] if flag == "--stdio" => server::stdio(),
        [flag] if flag == "--version" => {
            println!(
                "outpostd {} (protocol {})",
                env!("CARGO_PKG_VERSION"),
                outpost_protocol::VERSION
            );
            Ok(())
        }
        [flag] if flag == "--help" => {
            println!(
                "Usage: outpostd [--socket | --stdio | --version]\n       outpostd open [--wait] <path[:line[:col]]>\n       outpostd run <action-id>\n       outpostd show [--title T]"
            );
            Ok(())
        }
        _ => anyhow::bail!("usage: outpostd [--socket | --stdio | --version]"),
    }
}

#[cfg(not(unix))]
fn main() {
    eprintln!("outpostd requires a Unix host. Use outpost over SSH from Windows.");
    std::process::exit(1);
}
