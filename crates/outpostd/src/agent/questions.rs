//! Questions an ACP agent asks its user (`elicitation/create`): a small form,
//! or a page to open.

use super::clip;
use anyhow::{Result, bail, ensure};
use outpost_protocol::{
    AgentAnswer, AgentChoice, AgentField, AgentFieldAnswer, AgentFieldKind, AgentPermissionOption,
};
use serde_json::{Map, Value, json};

const MAX_FIELDS: usize = 24;
const MAX_ANSWER: usize = 16 * 1024;

pub(crate) struct Question {
    pub message: String,
    pub fields: Vec<AgentField>,
    pub url: Option<String>,
}

/// Reads the request. An error is the reason to refuse it: a kind of form or
/// address that can't be shown.
pub(super) fn read(params: &Value) -> Result<Question> {
    let message = clip(params["message"].as_str().unwrap_or(""), 4_000);
    match params["mode"].as_str().unwrap_or("form") {
        "url" => {
            let url = params["url"].as_str().unwrap_or("");
            ensure!(
                (url.starts_with("https://") || url.starts_with("http://"))
                    && url.len() <= 4_000
                    && !url.chars().any(|ch| ch.is_control() || ch.is_whitespace()),
                "only web addresses can be opened"
            );
            Ok(Question {
                message,
                fields: Vec::new(),
                url: Some(url.to_owned()),
            })
        }
        "form" => {
            let schema = &params["requestedSchema"];
            let required: Vec<&str> = schema["required"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let mut fields = Vec::new();
            for (id, property) in schema["properties"].as_object().into_iter().flatten() {
                let required = required.contains(&id.as_str());
                match field(id, property, required) {
                    Some(field) if fields.len() < MAX_FIELDS => fields.push(field),
                    _ if required => bail!("the form has a field that can't be shown: {id}"),
                    _ => {}
                }
            }
            Ok(Question {
                message,
                fields,
                url: None,
            })
        }
        other => bail!("questions of the kind {other} are not supported"),
    }
}

fn field(id: &str, property: &Value, required: bool) -> Option<AgentField> {
    let (kind, choices) = match property["type"].as_str().unwrap_or("string") {
        "string" => {
            let choices = choices(property);
            if choices.is_empty() {
                (AgentFieldKind::Text, choices)
            } else {
                (AgentFieldKind::Choice, choices)
            }
        }
        "number" => (AgentFieldKind::Number, Vec::new()),
        "integer" => (AgentFieldKind::Integer, Vec::new()),
        "boolean" => (AgentFieldKind::Toggle, Vec::new()),
        "array" => {
            let choices = choices(&property["items"]);
            if choices.is_empty() {
                return None;
            }
            (AgentFieldKind::Choices, choices)
        }
        _ => return None,
    };
    let text = |key: &str| {
        property[key]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .map(|text| clip(text, 2_000))
    };
    let title = text("title");
    Some(AgentField {
        id: id.to_owned(),
        description: text("description").filter(|help| Some(help) != title.as_ref()),
        title: title.unwrap_or_else(|| id.to_owned()),
        kind,
        choices,
        default: property.get("default").filter(|value| !value.is_null()).cloned(),
        required,
    })
}

/// `enum`, or `oneOf`/`anyOf` with a title for each value.
fn choices(schema: &Value) -> Vec<AgentChoice> {
    let titled = ["oneOf", "anyOf"]
        .iter()
        .find_map(|key| schema[*key].as_array());
    if let Some(titled) = titled {
        return titled
            .iter()
            .filter_map(|entry| {
                let value = entry["const"].as_str()?;
                Some(AgentChoice {
                    value: value.to_owned(),
                    name: entry["title"].as_str().unwrap_or(value).to_owned(),
                    description: entry["description"].as_str().map(|text| clip(text, 1_000)),
                    group: None,
                })
            })
            .collect();
    }
    schema["enum"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|value| AgentChoice {
            value: value.to_owned(),
            name: value.to_owned(),
            description: None,
            group: None,
        })
        .collect()
}

/// The choices of a form that is one pick among a few, so that the bar over
/// the window, a notification and `outpost block call` can answer it too.
pub(super) fn as_options(question: &Question) -> Vec<AgentPermissionOption> {
    let [field] = question.fields.as_slice() else {
        return Vec::new();
    };
    if field.kind != AgentFieldKind::Choice || field.choices.len() > 6 {
        return Vec::new();
    }
    field
        .choices
        .iter()
        .map(|choice| AgentPermissionOption {
            id: choice.value.clone(),
            name: choice.name.clone(),
            kind: "allow_once".into(),
        })
        .collect()
}

/// The content an accepted form sends, checked against its fields, and what
/// the transcript keeps of it.
pub(super) fn content(
    fields: &[AgentField],
    given: &Value,
) -> Result<(Value, Vec<AgentFieldAnswer>)> {
    let mut content = Map::new();
    let mut answers = Vec::new();
    for field in fields {
        let value = given.get(&field.id).filter(|value| !value.is_null());
        let value = value.filter(|value| value.as_str() != Some(""));
        let Some(value) = value else {
            ensure!(!field.required, "{} needs an answer", field.title);
            continue;
        };
        let known = |value: &Value| {
            value
                .as_str()
                .and_then(|value| field.choices.iter().find(|choice| choice.value == value))
        };
        let shown = match field.kind {
            AgentFieldKind::Text => value.as_str().map(str::to_owned),
            AgentFieldKind::Number => value.as_f64().map(|number| number.to_string()),
            AgentFieldKind::Integer => value.as_i64().map(|number| number.to_string()),
            AgentFieldKind::Toggle => value
                .as_bool()
                .map(|on| if on { "Yes" } else { "No" }.to_owned()),
            AgentFieldKind::Choice => known(value).map(|choice| choice.name.clone()),
            AgentFieldKind::Choices => value.as_array().and_then(|values| {
                values
                    .iter()
                    .map(|value| known(value).map(|choice| choice.name.as_str()))
                    .collect::<Option<Vec<_>>>()
                    .map(|names| names.join(", "))
            }),
        };
        let Some(shown) = shown else {
            bail!("{} has an answer that doesn't fit", field.title);
        };
        ensure!(shown.len() <= MAX_ANSWER, "{} is too long", field.title);
        content.insert(field.id.clone(), value.clone());
        answers.push(AgentFieldAnswer {
            title: field.title.clone(),
            answer: clip(&shown, 2_000),
        });
    }
    Ok((Value::Object(content), answers))
}

pub(super) fn reply(action: AgentAnswer, content: Option<Value>) -> Value {
    match action {
        AgentAnswer::Accept => match content {
            Some(content) => json!({"action": "accept", "content": content}),
            None => json!({"action": "accept"}),
        },
        AgentAnswer::Decline => json!({"action": "decline"}),
        AgentAnswer::Cancel => json!({"action": "cancel"}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form() -> Question {
        read(&json!({
            "mode": "form",
            "message": "How?",
            "requestedSchema": {
                "type": "object",
                "properties": {
                    "color": {"type": "string", "title": "Color", "enum": ["Red", "Blue"]},
                    "count": {"type": "integer"},
                    "parts": {"type": "array", "items": {"anyOf": [{"const": "a", "title": "Api"}, {"const": "u", "title": "Ui"}]}},
                    "odd": {"type": "object"}
                },
                "required": ["color"]
            }
        }))
        .unwrap()
    }

    #[test]
    fn a_form_keeps_the_fields_that_can_be_shown() {
        let form = form();
        let kinds: Vec<_> = form.fields.iter().map(|field| (field.id.as_str(), field.kind)).collect();
        assert!(kinds.contains(&("color", AgentFieldKind::Choice)));
        assert!(kinds.contains(&("count", AgentFieldKind::Integer)));
        assert!(kinds.contains(&("parts", AgentFieldKind::Choices)));
        assert_eq!(kinds.len(), 3);
        assert!(as_options(&form).is_empty());
    }

    #[test]
    fn a_required_field_of_an_unknown_type_refuses_the_form() {
        let odd = json!({"requestedSchema": {"properties": {"x": {"type": "object"}}, "required": ["x"]}});
        assert!(read(&odd).is_err());
        assert!(read(&json!({"mode": "url", "url": "file:///etc/passwd"})).is_err());
        assert!(read(&json!({"mode": "url", "url": "https://example.com/a"})).is_ok());
    }

    #[test]
    fn answers_are_checked_and_named() {
        let form = form();
        assert!(content(&form.fields, &json!({"count": 2})).is_err());
        assert!(content(&form.fields, &json!({"color": "Green"})).is_err());
        assert!(content(&form.fields, &json!({"color": "Red", "count": "2"})).is_err());
        let (sent, answers) =
            content(&form.fields, &json!({"color": "Red", "parts": ["a", "u"], "extra": 1})).unwrap();
        assert_eq!(sent, json!({"color": "Red", "parts": ["a", "u"]}));
        assert!(answers.iter().any(|answer| answer.answer == "Api, Ui"));
    }
}
