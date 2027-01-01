//! How each agent is started so that it speaks ACP.

use crate::agent::{Launch, file_name};
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};

pub(crate) fn command_args(launch: &Launch) -> Vec<String> {
    let mut args = launch.args.clone();
    if args.iter().any(|arg| arg == "--agent-mock") {
        return args;
    }
    let name = file_name(&launch.program);
    if name == "gemini" {
        if !args
            .iter()
            .any(|arg| arg == "--acp" || arg == "--experimental-acp")
        {
            args.push(gemini_acp_flag(&launch.program).to_owned());
        }
        if let Some(model) = launch.model.as_deref() {
            push_model_flag(&mut args, "-m", model);
        }
        // `--skip-trust` trusts this workspace for the process. `--yolo` also
        // approves every tool, so a trusted outpost workspace does not pass it.
        if launch.trust_workspace {
            push_flag(&mut args, "--skip-trust");
        }
        return args;
    }
    if matches!(name.as_str(), "claude-code-acp" | "claude-agent-acp" | "codex-acp") {
        return args;
    }
    if name == "copilot" {
        push_flag(&mut args, "--acp");
        if let Some(model) = launch.model.as_deref() {
            push_model_flag(&mut args, "--model", model);
        }
        return args;
    }
    let cursor = name == "agent" || name == "cursor-agent";
    if cursor && let Some(model) = launch.model.as_deref() {
        // `--model` is a global option and has to precede the `acp` subcommand.
        insert_model_before_acp(&mut args, model);
    }
    if cursor && launch.trust_workspace {
        // `--trust` is global and has to precede the `acp` subcommand.
        insert_flag_before_acp(&mut args, "--trust");
    }
    if !args
        .iter()
        .any(|arg| arg == "acp" || arg == "--acp" || arg == "--experimental-acp")
    {
        if cursor {
            args.push("acp".into());
        } else {
            args.insert(0, "acp".into());
        }
    }
    args
}

/// Gemini renamed `--experimental-acp` to `--acp`. Older builds only accept the old flag.
fn gemini_acp_flag(program: &str) -> &'static str {
    gemini_help(program)
        .as_deref()
        .map(gemini_acp_flag_from_help)
        .unwrap_or("--acp")
}

fn gemini_acp_flag_from_help(help: &str) -> &'static str {
    if help_has_flag(help, "--experimental-acp") && !help_has_flag(help, "--acp") {
        "--experimental-acp"
    } else {
        "--acp"
    }
}

fn help_has_flag(help: &str, flag: &str) -> bool {
    help.match_indices(flag).any(|(index, _)| {
        let before = help[..index].chars().next_back();
        let after = help[index + flag.len()..].chars().next();
        let before_ok =
            before.is_none_or(|ch| ch.is_whitespace() || matches!(ch, '[' | ',' | '(' | '{'));
        let after_ok = after.is_none_or(|ch| !ch.is_ascii_alphanumeric() && ch != '-' && ch != '_');
        before_ok && after_ok
    })
}

fn gemini_help(program: &str) -> Option<String> {
    let mut child = crate::host::command(program)
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let read_out = thread::spawn(move || read_pipe(stdout));
    let read_err = thread::spawn(move || read_pipe(stderr));
    let deadline = Instant::now() + Duration::from_secs(2);
    let finished = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) if Instant::now() >= deadline => {
                let _ = crate::host::stop(&mut child);
                let _ = child.wait();
                break false;
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                let _ = crate::host::stop(&mut child);
                let _ = child.wait();
                break false;
            }
        }
    };
    let mut text = read_out.join().unwrap_or_default();
    text.push_str(&read_err.join().unwrap_or_default());
    if finished && !text.is_empty() {
        Some(text)
    } else {
        None
    }
}

fn read_pipe(pipe: Option<impl std::io::Read>) -> String {
    use std::io::Read;
    let Some(pipe) = pipe else {
        return String::new();
    };
    let mut buf = Vec::new();
    let _ = pipe.take(32 * 1024).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn model_flag_present(args: &[String]) -> bool {
    args.iter()
        .any(|arg| arg == "--model" || arg == "-m" || arg.starts_with("--model="))
}

fn push_model_flag(args: &mut Vec<String>, flag: &str, model: &str) {
    if model_flag_present(args) {
        return;
    }
    args.push(flag.to_owned());
    args.push(model.to_owned());
}

fn insert_model_before_acp(args: &mut Vec<String>, model: &str) {
    if model_flag_present(args) {
        return;
    }
    let at = args.iter().position(|arg| arg == "acp").unwrap_or(0);
    args.insert(at, model.to_owned());
    args.insert(at, "--model".into());
}

fn push_flag(args: &mut Vec<String>, flag: &str) {
    if !flag_present(args, flag) {
        args.push(flag.to_owned());
    }
}

fn insert_flag_before_acp(args: &mut Vec<String>, flag: &str) {
    if flag_present(args, flag) {
        return;
    }
    let at = args
        .iter()
        .position(|arg| arg == "acp")
        .unwrap_or(args.len());
    args.insert(at, flag.to_owned());
}

fn flag_present(args: &[String], flag: &str) -> bool {
    args.iter().any(|arg| {
        arg == flag
            || arg
                .strip_prefix(flag)
                .is_some_and(|rest| rest.starts_with('='))
    })
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_and_gemini_commands_enter_acp_mode() {
        let cursor = Launch {
            program: "agent".into(),
            args: Vec::new(),
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: false,
        };
        assert_eq!(
            command_args(&cursor),
            vec!["--model".to_owned(), "composer".into(), "acp".into()]
        );
        let mut trusted = cursor.clone();
        trusted.trust_workspace = true;
        assert_eq!(
            command_args(&trusted),
            vec![
                "--model".to_owned(),
                "composer".into(),
                "--trust".into(),
                "acp".into()
            ]
        );
        let cursor_agent = Launch {
            program: "/usr/local/bin/cursor-agent".into(),
            args: vec!["acp".into()],
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(
            command_args(&cursor_agent),
            vec![
                "--model".to_owned(),
                "composer".into(),
                "--trust".into(),
                "acp".into()
            ]
        );
        let pinned = Launch {
            program: "agent".into(),
            args: vec![
                "--trust".into(),
                "--model".into(),
                "fixed".into(),
                "acp".into(),
            ],
            cwd: "/work".into(),
            model: Some("composer".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(
            command_args(&pinned),
            vec![
                "--trust".to_owned(),
                "--model".into(),
                "fixed".into(),
                "acp".into()
            ]
        );
        let gemini = Launch {
            program: "/no/such/gemini".into(),
            args: Vec::new(),
            cwd: "/work".into(),
            model: Some("gemini-2.5".into()),
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: false,
        };
        let gemini_args = command_args(&gemini);
        assert!(
            gemini_args
                .iter()
                .any(|arg| arg == "--acp" || arg == "--experimental-acp"),
            "{gemini_args:?}"
        );
        assert!(
            gemini_args
                .windows(2)
                .any(|pair| pair[0] == "-m" && pair[1] == "gemini-2.5")
        );
        assert!(
            !gemini_args
                .iter()
                .any(|arg| arg == "--skip-trust" || arg == "--yolo")
        );
        let mut trusted_gemini = gemini.clone();
        trusted_gemini.trust_workspace = true;
        let trusted_gemini_args = command_args(&trusted_gemini);
        assert!(
            trusted_gemini_args.iter().any(|arg| arg == "--skip-trust"),
            "{trusted_gemini_args:?}"
        );
        assert!(
            !trusted_gemini_args.iter().any(|arg| arg == "--yolo"),
            "{trusted_gemini_args:?}"
        );
        let mock = Launch {
            program: "outpostd".into(),
            args: vec!["--agent-mock".into(), "acp".into()],
            cwd: "/work".into(),
            model: None,
            backend: outpost_protocol::AgentBackend::Acp,
            trust_workspace: true,
        };
        assert_eq!(command_args(&mock), mock.args);
    }

    #[test]
    fn gemini_help_picks_the_flag_that_version_advertises() {
        assert_eq!(
            gemini_acp_flag_from_help("  --experimental-acp   start ACP"),
            "--experimental-acp"
        );
        assert_eq!(
            gemini_acp_flag_from_help(
                "--acp  Starts ACP\n--experimental-acp  deprecated, use --acp"
            ),
            "--acp"
        );
        assert_eq!(gemini_acp_flag_from_help("no flags here"), "--acp");
    }
}
