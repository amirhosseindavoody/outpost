//! What coding agents (Claude Code, Codex, OpenCode, Pi) read to learn
//! `outpost`. Settings ▸ Agents installs a stub skill and a session hook in
//! each agent's own folder on the daemon's host (outpostd's `agent_setup`);
//! both only run `outpost __skill` or `outpost __session-start`, so the guide
//! an agent reads always comes from the `outpost` of the terminal it runs in,
//! and a newer outpost brings a newer guide without reinstalling anything.

/// The full guide: `docs/agents/SKILL.md`, printed by `outpost __skill`.
pub const GUIDE: &str = include_str!("../../../docs/agents/SKILL.md");

/// Marks the stub skill as outpost's, for status and removal.
pub const SKILL_MARK: &str = "outpost __skill";

/// Marks a session hook as outpost's, so removal takes out only ours.
pub const HOOK_MARK: &str = "outpost __session-start";

/// The stub skill installed for each agent.
pub const SKILL_STUB: &str = r#"---
name: outpost
description: Use the outpost CLI to work with the outpost workspace you run in - list its terminals and agent sessions, read what a terminal shows, type into it, start another agent, read files, and open files in the outpost window.
---
<!-- Installed by outpost (Settings > Agents). Turn it off there to remove it. -->

Run `outpost __skill` and follow the guide it prints. It comes from the
`outpost` of the terminal you run in, so it describes the commands that
terminal supports.

If `outpost` isn't on your PATH, you are not in an outpost terminal and this
skill does not apply.
"#;

/// The command a session hook runs for `agent` (`claude` or `codex`).
pub fn hook_command(agent: &str) -> String {
    format!("/bin/sh -c '{HOOK_MARK} --agent {agent} 2>/dev/null || true'")
}

/// What a session hook adds to an agent's context: nothing outside an outpost
/// terminal or agent session (`OUTPOST_BLOCK` unset), else where it is.
pub fn session_start(block: &str, root: &str) -> String {
    if block.is_empty() {
        return String::new();
    }
    format!(
        "You're running in an outpost workspace.

```text
OUTPOST_BLOCK={block}
OUTPOST_ROOT={root}
```

`OUTPOST_BLOCK` is the block you run in. The `outpost` command on your PATH
works with the workspace: `outpost block list` shows its terminals and agent
sessions, `outpost block new terminal --beside` opens a terminal next to
yours, `outpost block wait <id>` waits until a block is done, and
`outpost block call <id> <method> '<json>'` calls a block's method.

Run `outpost __skill` for the whole guide.
"
    )
}

/// `outpost __skill` and `outpost __session-start`: what to print, or None
/// for another subcommand.
pub fn internal(subcommand: &str) -> Option<String> {
    match subcommand {
        "__skill" => Some(GUIDE.to_owned()),
        "__session-start" => Some(session_start(
            &std::env::var("OUTPOST_BLOCK").unwrap_or_default(),
            &std::env::var("OUTPOST_ROOT").unwrap_or_default(),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stub_points_at_the_guide_and_the_hook_is_quiet_outside_outpost() {
        assert!(SKILL_STUB.contains(SKILL_MARK));
        assert!(GUIDE.contains("outpost block"));
        assert!(hook_command("claude").contains(HOOK_MARK));
        assert!(hook_command("codex").ends_with("--agent codex 2>/dev/null || true'"));
        assert_eq!(session_start("", "/root/project"), "");
        let text = session_start("terminal:1a-2", "/root/project");
        assert!(text.contains("OUTPOST_BLOCK=terminal:1a-2"));
        assert!(text.contains("OUTPOST_ROOT=/root/project"));
    }
}
