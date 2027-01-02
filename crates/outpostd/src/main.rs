// See clippy.toml: only modules that keep outpost's own files write by path.
#![cfg_attr(not(test), deny(clippy::disallowed_methods))]

#[allow(clippy::disallowed_methods, reason = "writes the record of agent sessions")]
mod agent;
mod agent_setup;
mod archive;
mod blocks;
mod bridge;
mod browse;
mod buffer;
mod checkpoint;
mod bus;
mod cli;
mod commands;
mod documents;
mod events;
mod exclude;
mod files;
mod formatters;
mod git;
mod graph;
mod host;
mod install;
mod large;
mod lsp;
mod memory;
mod names;
mod packages;
mod ports;
#[cfg(all(test, unix))]
#[path = "../tests/support/program.rs"]
mod program;
mod pty;
mod runtime;
mod search;
#[allow(clippy::disallowed_methods, reason = "writes the socket")]
mod server;
mod shell;
mod stream;
mod textfile;
mod trust;
mod watch;
mod workspace;
mod workspace_edit;
mod worktree;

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
        [] => listen(),
        [flag] if flag == "--socket" => listen(),
        [flag] if flag == "--stdio" => server::stdio(),
        [flag] if flag == "--multiplex" => bridge::main(),
        [flag] if flag == "--version" => {
            println!("{}", bridge::version(env!("CARGO_PKG_VERSION"), outpost_protocol::VERSION));
            Ok(())
        }
        [flag] if flag == "--help" => {
            println!(
                "Usage: outpostd [--socket | --stdio | --multiplex | --version]\n       outpostd open [--wait] <path[:line[:col]]>\n       outpostd run <action-id>\n       outpostd show [--title T]"
            );
            Ok(())
        }
        _ => anyhow::bail!("usage: outpostd [--socket | --stdio | --multiplex | --version]"),
    }
}

fn listen() -> anyhow::Result<()> {
    #[cfg(windows)]
    host::let_ctrl_c_through();
    if let Some(path) = outpost_protocol::local::login_path() {
        // SAFETY: no other thread of the daemon runs yet that reads the environment.
        unsafe { std::env::set_var("PATH", path) };
    }
    server::listen()
}
