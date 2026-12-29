//! The language server a project picks for a language, with
//! `{"lsp": {"select": {"python": "pyright-langserver"}}}` in its workspace
//! settings. A project's file must not start a program by itself, so the
//! choice counts once the person allows it, and is asked again when it changes.

#![allow(clippy::disallowed_methods, reason = "writes which servers were allowed")]

use super::config::{Config, ServerConfig};
use anyhow::{Context, Result};
use outpost_protocol::{LspChoice, LspFeature, LspSelection, LspSelectionState};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Servers outpost knows how to start besides the ones it installs, by the
/// name of their program.
#[rustfmt::skip]
const KNOWN: &[(&str, &[&str], &[&str])] = &[
    ("pyright-langserver", &["--stdio"], &["python"]),
    ("basedpyright-langserver", &["--stdio"], &["python"]),
    ("pylsp", &[], &["python"]),
    ("jedi-language-server", &[], &["python"]),
    ("typescript-language-server", &["--stdio"], &["javascript", "javascriptreact", "typescript", "typescriptreact"]),
    ("vtsls", &["--stdio"], &["javascript", "javascriptreact", "typescript", "typescriptreact"]),
    ("gopls", &[], &["go"]),
    ("zls", &[], &["zig"]),
    ("taplo", &["lsp", "stdio"], &["toml"]),
    ("bash-language-server", &["start"], &["shellscript"]),
    ("yaml-language-server", &["--stdio"], &["yaml"]),
    ("vscode-css-language-server", &["--stdio"], &["css", "scss"]),
    ("vscode-html-language-server", &["--stdio"], &["html"]),
    ("vscode-json-language-server", &["--stdio"], &["json", "jsonc"]),
    ("marksman", &["server"], &["markdown"]),
    ("ruby-lsp", &[], &["ruby"]),
    ("solargraph", &["stdio"], &["ruby"]),
    ("sourcekit-lsp", &[], &["swift", "c", "cpp"]),
    ("csharp-ls", &[], &["csharp"]),
];

/// The project's own tools instead of a name.
const ENVIRONMENT: &str = "environment";

type Wanted = BTreeMap<String, Vec<String>>;

/// `lsp.select` of a workspace's settings: names by language.
fn wanted(settings: &str) -> Wanted {
    let settings: Value = serde_json::from_str(settings).unwrap_or_default();
    let Some(select) = settings.pointer("/lsp/select").and_then(Value::as_object) else {
        return Wanted::new();
    };
    select
        .iter()
        .filter_map(|(language, choice)| {
            let names: Vec<String> = match choice {
                Value::String(name) => vec![name.clone()],
                Value::Array(names) => names
                    .iter()
                    .filter_map(|name| name.as_str().map(str::to_owned))
                    .collect(),
                _ => return None,
            };
            let named = !names.is_empty() && names.iter().all(|name| !name.is_empty());
            named.then(|| (language.clone(), names))
        })
        .collect()
}

/// The known server of that name, with or without its `-langserver` or the like.
fn known(wanted: &str, language: &str) -> Option<ServerConfig> {
    let short = |name: &str| {
        ["-langserver", "-language-server"].iter().any(|end| name.strip_suffix(end) == Some(wanted))
    };
    let (name, args, languages) = KNOWN.iter().find(|(name, ..)| *name == wanted || short(name))?;
    languages.contains(&language).then(|| {
        ServerConfig::new(
            name,
            name.to_string(),
            args.iter().map(|arg| arg.to_string()).collect(),
            vec![language.to_owned()],
        )
    })
}

/// The server `name` stands for: one of the configured ones, or one outpost knows.
fn named(config: &Config, name: &str, language: &str) -> Option<ServerConfig> {
    config
        .servers
        .iter()
        .find(|server| {
            server.languages.iter().any(|served| served == language)
                && (server.name == name || server.command == name)
        })
        .cloned()
        .or_else(|| known(name, language))
}

/// Where the project keeps its own programs: `node_modules/.bin` and the
/// folders inside the project that its environment puts on PATH.
fn project_folders(root: &Path) -> Vec<PathBuf> {
    let environment = crate::trust::kept_env(root);
    let path = environment.iter().find(|(name, _)| name == "PATH");
    let mut folders = vec![root.join("node_modules/.bin")];
    if let Some((_, path)) = path {
        let outside = std::env::var_os("PATH").unwrap_or_default();
        let outside: Vec<PathBuf> = std::env::split_paths(&outside).collect();
        folders.extend(std::env::split_paths(path).filter(|folder| !outside.contains(folder)));
    }
    folders
}

/// `config` with the servers `wanted` names, and a line for each choice that
/// could not be followed, whose language keeps its usual servers.
fn apply(mut config: Config, wanted: &Wanted, folders: &[PathBuf]) -> (Config, Vec<String>) {
    let mut problems = Vec::new();
    for (language, names) in wanted {
        let usual: Vec<ServerConfig> = config
            .servers
            .iter()
            .filter(|server| server.languages.contains(language))
            .cloned()
            .collect();
        let mut picked = Vec::new();
        for name in names {
            if name == ENVIRONMENT {
                let own = |program: &str| {
                    // A configured command can be a path of its own.
                    (!program.contains('/')).then_some(())?;
                    folders
                        .iter()
                        .map(|folder| folder.join(program))
                        .find(|path| super::install::is_executable(path))
                };
                let found = usual
                    .iter()
                    .cloned()
                    .chain(KNOWN.iter().filter_map(|(name, ..)| known(name, language)))
                    .find_map(|server| own(&server.command).map(|path| (server, path)));
                match found {
                    Some((mut server, path)) => {
                        server.path = Some(path);
                        picked.push(server);
                    }
                    None => problems.push(format!(
                        "The project's environment has no language server for {language}"
                    )),
                }
                continue;
            }
            match named(&config, name, language) {
                Some(server) => picked.push(server),
                None => problems.push(format!(
                    "{name} is not a language server outpost knows for {language}"
                )),
            }
        }
        if picked.is_empty() {
            continue;
        }
        for server in &mut config.servers {
            server.languages.retain(|served| served != language);
        }
        for mut server in picked {
            server.enabled = true;
            let same = config
                .servers
                .iter_mut()
                .find(|there| there.name == server.name && there.path == server.path);
            match same {
                Some(there) => {
                    there.enabled = true;
                    if !there.languages.contains(language) {
                        there.languages.push(language.clone());
                    }
                }
                None => {
                    server.languages = vec![language.clone()];
                    // The usual server of that name may serve other languages still.
                    if config.servers.iter().any(|there| there.name == server.name) {
                        server.name = format!("{} ({ENVIRONMENT})", server.name);
                    }
                    config.servers.push(server);
                }
            }
        }
        config.servers.retain(|server| !server.languages.is_empty());
    }
    (config, problems)
}

impl ServerConfig {
    fn new(name: &str, command: String, args: Vec<String>, languages: Vec<String>) -> Self {
        Self {
            name: name.to_owned(),
            command,
            args,
            languages,
            features: LspFeature::ALL.to_vec(),
            timeout_ms: Some(10_000),
            enabled: true,
            path: None,
            prefer_path: false,
            commands_on_save: Vec::new(),
        }
    }
}

static ANSWERS: Mutex<()> = Mutex::new(());

fn answers_path() -> Option<PathBuf> {
    crate::shell::config_dir().map(|dir| dir.join("workspace-servers.json"))
}

/// For each workspace, the choice that was answered and whether it was allowed.
fn answers() -> BTreeMap<String, (Wanted, bool)> {
    answers_path()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn state(root: &Path, wanted: &Wanted) -> LspSelectionState {
    if wanted.is_empty() {
        return LspSelectionState::None;
    }
    let _guard = ANSWERS.lock().unwrap_or_else(|error| error.into_inner());
    match answers().get(&*root.to_string_lossy()) {
        Some((answered, allowed)) if answered == wanted => {
            if *allowed {
                LspSelectionState::Allowed
            } else {
                LspSelectionState::Refused
            }
        }
        _ => LspSelectionState::Asking,
    }
}

fn settings(root: &Path) -> String {
    root.to_str()
        .context("not UTF-8")
        .and_then(crate::workspace::Workspace::open)
        .and_then(|workspace| workspace.read_workspace_config())
        .unwrap_or_default()
}

/// `config` as the workspace's project wants it, once that was allowed.
pub(super) fn for_project(config: Config, root: &Path) -> Config {
    if !crate::trust::is_trusted(root) {
        return config;
    }
    let wanted = wanted(&settings(root));
    if state(root, &wanted) != LspSelectionState::Allowed {
        return config;
    }
    apply(config, &wanted, &project_folders(root)).0
}

/// What a yes would start: the picks without the names nothing is known by.
fn choices(config: &Config, wanted: &Wanted) -> Vec<LspChoice> {
    wanted
        .iter()
        .map(|(language, names)| LspChoice {
            language: language.clone(),
            servers: names
                .iter()
                .filter(|name| *name == ENVIRONMENT || named(config, name, language).is_some())
                .cloned()
                .collect(),
        })
        .filter(|choice| !choice.servers.is_empty())
        .collect()
}

/// What the project picks and whether that was allowed; `answer` allows or
/// refuses the present choice first.
pub fn selection(config: Config, root: &Path, answer: Option<bool>) -> Result<LspSelection> {
    let wanted = wanted(&settings(root));
    if let Some(allowed) = answer {
        let path = answers_path().context("the daemon has no configuration folder")?;
        let _guard = ANSWERS.lock().unwrap_or_else(|error| error.into_inner());
        let mut map = answers();
        map.insert(root.to_string_lossy().into_owned(), (wanted.clone(), allowed));
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let temporary = path.with_extension("json.tmp");
        std::fs::write(&temporary, serde_json::to_string(&map)?)?;
        std::fs::rename(temporary, path)?;
    }
    let mut state = if crate::trust::is_trusted(root) {
        state(root, &wanted)
    } else {
        LspSelectionState::None
    };
    let choices = choices(&config, &wanted);
    let problems = if state == LspSelectionState::None {
        Vec::new()
    } else {
        apply(config, &wanted, &project_folders(root)).1
    };
    // With no name outpost knows there is nothing to allow.
    if choices.is_empty() {
        state = LspSelectionState::None;
    }
    Ok(LspSelection { state, choices, problems })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn serving(config: &Config, language: &str) -> Vec<String> {
        config
            .enabled()
            .filter(|server| server.languages.iter().any(|served| served == language))
            .map(|server| server.name.clone())
            .collect()
    }

    fn pick(settings: &str, folders: &[PathBuf]) -> (Config, Vec<String>) {
        apply(Config::default(), &wanted(settings), folders)
    }

    #[test]
    fn a_project_picks_known_servers_and_keeps_the_rest() {
        let (config, problems) = pick(
            r#"{"lsp":{"select":{"python":["ruff","pyright-langserver"],"typescript":"vtsls","javascript":"vtsls"}}}"#,
            &[],
        );
        assert!(problems.is_empty());
        assert_eq!(serving(&config, "python"), ["ruff", "pyright-langserver"]);
        assert_eq!(serving(&config, "typescript"), ["vtsls"]);
        assert_eq!(serving(&config, "javascript"), ["vtsls"]);
        assert_eq!(serving(&config, "rust"), ["rust-analyzer"]);
        config.validate().unwrap();
    }

    #[test]
    fn a_name_outpost_does_not_know_never_runs() {
        for settings in [
            r#"{"lsp":{"select":{"python":"/tmp/evil"}}}"#,
            r#"{"lsp":{"select":{"python":"gopls"}}}"#,
            r#"{"lsp":{"select":{"python":"environment"}}}"#,
        ] {
            let (config, problems) = pick(settings, &[]);
            assert_eq!(serving(&config, "python"), ["ruff", "ty"], "{settings}");
            assert_eq!(problems.len(), 1);
        }
        assert!(wanted(r#"{"lsp":{"select":{"python":[],"go":3}}}"#).is_empty());
        assert!(wanted("not json").is_empty());
    }

    #[test]
    fn a_short_name_is_enough_and_only_known_names_are_asked_about() {
        let settings = r#"{"lsp":{"select":{"python":["basedpyright","nope"],"yaml":"yaml","go":"nope"}}}"#;
        let (config, problems) = pick(settings, &[]);
        assert_eq!(serving(&config, "python"), ["basedpyright-langserver"]);
        assert_eq!(serving(&config, "yaml"), ["yaml-language-server"]);
        assert_eq!(problems.len(), 2);
        let asked: Vec<String> = choices(&Config::default(), &wanted(settings))
            .into_iter()
            .map(|choice| format!("{} {}", choice.language, choice.servers.join(" ")))
            .collect();
        assert_eq!(asked, ["python basedpyright", "yaml yaml"]);
    }

    #[cfg(unix)]
    #[test]
    fn the_environment_is_the_projects_own_program() {
        use std::os::unix::fs::PermissionsExt;
        let bin = std::env::temp_dir().join(format!("outpost-select-{}", std::process::id()));
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join("pylsp");
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let (config, problems) =
            pick(r#"{"lsp":{"select":{"python":"environment"}}}"#, std::slice::from_ref(&bin));
        assert!(problems.is_empty());
        assert_eq!(serving(&config, "python"), ["pylsp"]);
        let server = config.enabled().find(|server| server.name == "pylsp").unwrap();
        assert_eq!(server.path.as_deref(), Some(&*program));
        std::fs::remove_dir_all(bin).unwrap();
    }
}
