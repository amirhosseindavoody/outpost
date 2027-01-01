//! What an ACP agent offers besides the conversation: its modes, models and
//! other choices, its commands, its usage and its ways to sign in.

use super::{clip, file_name};
use outpost_protocol::{
    AgentChoice, AgentCommand, AgentOption, AgentOptionRole, AgentSignInMethod, AgentUsage,
};
use serde_json::{Value, json};

const MAX_OPTIONS: usize = 16;
const MAX_CHOICES: usize = 400;
const MAX_COMMANDS: usize = 400;

/// The agent's choices from the answer to `session/new` or `session/load`.
/// Agents that don't know session options have modes and models of their own
/// kind; those read the same here. The second value says which kind it was.
pub(super) fn from_session(settings: &Value) -> (Vec<AgentOption>, bool) {
    if let Some(options) = settings.get("configOptions").and_then(from_list) {
        return (options, false);
    }
    let mut options = Vec::new();
    if let Some(modes) = settings.get("modes")
        && let Some(option) = older(
            modes,
            "mode",
            "Mode",
            AgentOptionRole::Mode,
            ["currentModeId", "availableModes", "id"],
        )
    {
        options.push(option);
    }
    if let Some(models) = settings.get("models")
        && let Some(option) = older(
            models,
            "model",
            "Model",
            AgentOptionRole::Model,
            ["currentModelId", "availableModels", "modelId"],
        )
    {
        options.push(option);
    }
    (options, true)
}

/// A `configOptions` array; `None` when it is absent or empty.
pub(super) fn from_list(list: &Value) -> Option<Vec<AgentOption>> {
    let options: Vec<_> = list
        .as_array()?
        .iter()
        .filter_map(option)
        .take(MAX_OPTIONS)
        .collect();
    (!options.is_empty()).then_some(options)
}

fn option(value: &Value) -> Option<AgentOption> {
    let id = text(value, "id")?;
    let name = text(value, "name").unwrap_or_else(|| id.clone());
    let role = role(text(value, "category").as_deref(), &id, &name);
    let (current, choices) = if value["type"] == "boolean" {
        let named = |on: bool, name: &str| AgentChoice {
            value: on.to_string(),
            name: name.into(),
            description: None,
            group: None,
        };
        (
            value["currentValue"].as_bool()?.to_string(),
            vec![named(true, "On"), named(false, "Off")],
        )
    } else {
        let mut choices = Vec::new();
        for entry in value["options"].as_array()? {
            if let Some(inner) = entry["options"].as_array() {
                let group = text(entry, "name");
                choices.extend(inner.iter().filter_map(|entry| choice(entry, "value", &group)));
            } else {
                choices.extend(choice(entry, "value", &None));
            }
        }
        choices.truncate(MAX_CHOICES);
        (text(value, "currentValue").unwrap_or_default(), choices)
    };
    (!choices.is_empty()).then(|| AgentOption {
        id,
        name,
        description: text(value, "description"),
        role,
        value: current,
        choices,
    })
}

fn older(
    value: &Value,
    id: &str,
    name: &str,
    role: AgentOptionRole,
    [current, list, key]: [&str; 3],
) -> Option<AgentOption> {
    let choices: Vec<_> = value[list]
        .as_array()?
        .iter()
        .filter_map(|entry| choice(entry, key, &None))
        .take(MAX_CHOICES)
        .collect();
    (!choices.is_empty()).then(|| AgentOption {
        id: id.into(),
        name: name.into(),
        description: None,
        role,
        value: text(value, current).unwrap_or_default(),
        choices,
    })
}

fn choice(value: &Value, key: &str, group: &Option<String>) -> Option<AgentChoice> {
    let id = value[key].as_str()?.to_owned();
    Some(AgentChoice {
        name: text(value, "name").unwrap_or_else(|| id.clone()),
        description: text(value, "description").filter(|text| *text != id),
        value: id,
        group: group.clone(),
    })
}

/// The category decides. Agents that name none are read by the option's id.
fn role(category: Option<&str>, id: &str, name: &str) -> AgentOptionRole {
    match category {
        Some("mode") => return AgentOptionRole::Mode,
        Some("model") => return AgentOptionRole::Model,
        Some("thought_level") => return AgentOptionRole::Effort,
        Some("permissions") => return AgentOptionRole::Permissions,
        _ => {}
    }
    let words = format!("{id} {name}").to_ascii_lowercase();
    let has = |parts: &[&str]| parts.iter().any(|part| words.contains(part));
    if has(&["effort", "reasoning", "thinking"]) {
        AgentOptionRole::Effort
    } else if has(&["permission", "approval"]) {
        AgentOptionRole::Permissions
    } else {
        AgentOptionRole::Other
    }
}

/// The request that chooses `value`, for an agent of either kind.
pub(super) fn choose(
    session: &str,
    option: &AgentOption,
    value: &str,
    older: bool,
) -> (&'static str, Value) {
    if older {
        return match option.role {
            AgentOptionRole::Mode => (
                "session/set_mode",
                json!({"sessionId": session, "modeId": value}),
            ),
            _ => (
                "session/set_model",
                json!({"sessionId": session, "modelId": value}),
            ),
        };
    }
    let switch = option.choices.len() == 2 && option.choices.iter().all(is_switch);
    let mut params = json!({"sessionId": session, "configId": option.id, "value": value});
    if switch {
        params["type"] = "boolean".into();
        params["value"] = (value == "true").into();
    }
    ("session/set_config_option", params)
}

fn is_switch(choice: &AgentChoice) -> bool {
    choice.value == "true" || choice.value == "false"
}

/// The choice that `wanted` names, by its value or else by its name.
pub(super) fn find<'a>(option: &'a AgentOption, wanted: &str) -> Option<&'a AgentChoice> {
    option
        .choices
        .iter()
        .find(|choice| choice.value == wanted)
        .or_else(|| {
            option
                .choices
                .iter()
                .find(|choice| choice.name.eq_ignore_ascii_case(wanted))
        })
}

pub(super) fn commands(value: &Value) -> Vec<AgentCommand> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|command| {
            Some(AgentCommand {
                name: text(command, "name")?.trim_start_matches('/').to_owned(),
                description: clip(&text(command, "description").unwrap_or_default(), 300),
                hint: text(&command["input"], "hint"),
            })
        })
        .take(MAX_COMMANDS)
        .collect()
}

pub(super) fn usage(update: &Value) -> Option<AgentUsage> {
    let cost = &update["cost"];
    Some(AgentUsage {
        used: update["used"].as_u64()?,
        size: update["size"].as_u64()?,
        cost: cost["amount"].as_f64().map(|amount| {
            let unit = cost["currency"].as_str().unwrap_or("");
            format!("{amount:.2} {unit}").trim_end().to_owned()
        }),
    })
}

/// The ways to sign in from the answer to `initialize`. `program` and `args`
/// are how the agent itself runs, which a method in a terminal builds on.
pub(super) fn sign_in(initialized: &Value, program: &str, args: &[String]) -> Vec<AgentSignInMethod> {
    initialized["authMethods"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|method| {
            let words = |value: &Value| -> Vec<String> {
                value
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|word| word.as_str().map(str::to_owned))
                    .collect()
            };
            // Agents from before terminal methods had a type say it here.
            let terminal = &method["_meta"]["terminal-auth"];
            let command = if let Some(command) = terminal["command"].as_str() {
                let mut all = vec![command.to_owned()];
                all.extend(words(&terminal["args"]));
                all
            } else if method["type"] == "terminal" {
                let mut all = vec![program.to_owned()];
                all.extend(args.iter().cloned());
                all.extend(words(&method["args"]));
                all
            } else if method["id"] == "copilot-login" {
                // Some versions name their sign-in and not its command.
                vec![program.to_owned(), "login".into()]
            } else {
                Vec::new()
            };
            Some(AgentSignInMethod {
                id: text(method, "id")?,
                name: text(method, "name")?,
                description: text(method, "description"),
                command,
            })
        })
        .take(8)
        .collect()
}

/// A method for an agent that asks for a sign-in and offers none.
pub(super) fn known_sign_in(program: &str) -> Vec<AgentSignInMethod> {
    let args: &[&str] = match file_name(program).as_str() {
        "copilot" | "codex" | "agent" | "cursor-agent" => &["login"],
        "claude" => &["auth", "login"],
        _ => return Vec::new(),
    };
    vec![AgentSignInMethod {
        id: "terminal".into(),
        name: "Sign in".into(),
        description: None,
        command: std::iter::once(program.to_owned())
            .chain(args.iter().map(|arg| (*arg).to_owned()))
            .collect(),
    }]
}

fn text(value: &Value, key: &str) -> Option<String> {
    value[key]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .map(|text| clip(text, 1_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_options_have_roles_and_groups() {
        let (options, older) = from_session(&json!({"configOptions": [
            {"type": "select", "id": "mode", "name": "Mode", "category": "mode", "currentValue": "a",
             "options": [{"value": "a", "name": "Agent"}, {"value": "p", "name": "Plan"}]},
            {"type": "select", "id": "reasoning_effort", "name": "Reasoning", "currentValue": "high",
             "options": [{"group": "g", "name": "All", "options": [{"value": "high", "name": "High"}]}]},
            {"type": "boolean", "id": "fast", "name": "Fast", "currentValue": true},
            {"type": "select", "id": "empty", "name": "Empty", "currentValue": "", "options": []},
        ]}));
        assert!(!older);
        let roles: Vec<_> = options.iter().map(|option| option.role).collect();
        assert_eq!(
            roles,
            [
                AgentOptionRole::Mode,
                AgentOptionRole::Effort,
                AgentOptionRole::Other
            ]
        );
        assert_eq!(options[1].choices[0].group.as_deref(), Some("All"));
        assert_eq!(options[2].value, "true");
        assert_eq!(
            choose("s", &options[2], "false", false),
            (
                "session/set_config_option",
                json!({"sessionId": "s", "configId": "fast", "value": false, "type": "boolean"})
            )
        );
    }

    #[test]
    fn modes_and_models_of_older_agents_read_the_same() {
        let (options, older) = from_session(&json!({
            "modes": {"currentModeId": "ask", "availableModes": [{"id": "ask", "name": "Ask"}]},
            "models": {"currentModelId": "m1", "availableModels": [{"modelId": "m1", "name": "One"}]}
        }));
        assert!(older);
        assert_eq!(options.len(), 2);
        assert_eq!(find(&options[1], "one").unwrap().value, "m1");
        assert_eq!(choose("s", &options[0], "ask", true).0, "session/set_mode");
        assert_eq!(choose("s", &options[1], "m1", true).0, "session/set_model");
    }

    #[test]
    fn a_sign_in_names_its_terminal_command() {
        let methods = sign_in(
            &json!({"authMethods": [
                {"id": "a", "name": "Log in", "_meta": {"terminal-auth": {"command": "/x/copilot", "args": ["login"]}}},
                {"id": "b", "name": "In the terminal", "type": "terminal", "args": ["--login"]},
                {"id": "c", "name": "In the browser"}
            ]}),
            "agent",
            &["--flag".into()],
        );
        assert_eq!(methods[0].command, ["/x/copilot", "login"]);
        assert_eq!(methods[1].command, ["agent", "--flag", "--login"]);
        assert!(methods[2].command.is_empty());
    }
}
