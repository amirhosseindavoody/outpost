mod agent;
mod agent_setup;
mod archive;
mod blocks;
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
mod pty;
mod runtime;
mod search;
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
    #[cfg(windows)]
    if let Some(home) = env::home_dir().filter(|_| env::var_os("HOME").is_none()) {
        // The daemon keeps its settings under HOME, as Git and other programs from Linux do.
        // SAFETY: no other thread runs yet.
        unsafe { env::set_var("HOME", home) };
    }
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
