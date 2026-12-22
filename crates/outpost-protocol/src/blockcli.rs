//! `outpost block …`, `outpost api …` and `outpost layout`: the block
//! commands, shared by the `outpost` CLI and the `outpost` that terminals
//! find on a daemon-only host. The caller connects, opens the workspace and
//! passes a function that sends one request.

use crate::{BlockKindInfo, Request, Response};
use serde_json::Value;

pub const USAGE: &str = "Usage: outpost block kinds [--json]
       outpost block list [--json]
       outpost block describe <id>
       outpost block new <kind> [json-args]
       outpost block call <id> <method> [json-args] [--raw]
       outpost api list | describe <kind>
       outpost layout";

fn parse_args(text: Option<&String>) -> Result<Value, String> {
    match text {
        None => Ok(Value::Null),
        Some(text) => {
            serde_json::from_str(text).map_err(|error| format!("arguments must be JSON: {error}"))
        }
    }
}

fn pretty(value: &impl serde::Serialize) -> Result<String, String> {
    serde_json::to_string_pretty(value).map_err(|error| error.to_string())
}

fn kinds(
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
) -> Result<Vec<BlockKindInfo>, String> {
    match send(Request::BlockKinds)? {
        Response::BlockKinds { kinds } => Ok(kinds),
        _ => Err("unexpected block response".into()),
    }
}

fn describe_kind(kind: &BlockKindInfo) -> String {
    let mut out = format!("{} ({}): {}\n", kind.kind, kind.title, kind.description);
    for method in &kind.methods {
        out.push_str(&format!(
            "  {}.{}  {}\n",
            kind.kind, method.name, method.description
        ));
    }
    out
}

/// Runs a block command (`args` without the leading `block`, `api` or
/// `layout`, which is `command`) and returns what to print.
pub fn run(
    command: &str,
    args: &[String],
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
) -> Result<String, String> {
    let json = args.iter().any(|arg| arg == "--json");
    let raw = args.iter().any(|arg| arg == "--raw");
    let args: Vec<&String> = args
        .iter()
        .filter(|arg| *arg != "--json" && *arg != "--raw")
        .collect();
    match (command, args.as_slice()) {
        ("layout", []) => match send(Request::LayoutGet)? {
            Response::Layout {
                layout: Some(layout),
            } => pretty(&layout),
            Response::Layout { layout: None } => {
                Ok("No layout saved for this workspace yet.".into())
            }
            _ => Err("unexpected layout response".into()),
        },
        ("block", [kinds_word]) | ("api", [kinds_word])
            if *kinds_word == "kinds" || (command == "api" && *kinds_word == "list") =>
        {
            let kinds = kinds(send)?;
            if json {
                pretty(&kinds)
            } else {
                Ok(kinds
                    .iter()
                    .map(describe_kind)
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
        }
        ("api", [describe, kind]) if *describe == "describe" => {
            let kinds = kinds(send)?;
            let found = kinds
                .iter()
                .find(|info| &info.kind == *kind)
                .ok_or_else(|| format!("unknown block kind {kind}"))?;
            pretty(found)
        }
        ("block", [list]) if *list == "list" => match send(Request::BlockList)? {
            Response::Blocks { blocks } if json => pretty(&blocks),
            Response::Blocks { blocks } => Ok(blocks
                .iter()
                .map(|block| {
                    format!(
                        "{}\t{}\t{}",
                        block.id,
                        block.activity.as_deref().unwrap_or("-"),
                        block.title
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")),
            _ => Err("unexpected block response".into()),
        },
        ("block", [describe, id]) if *describe == "describe" => {
            match send(Request::BlockDescribe { id: (*id).clone() })? {
                Response::BlockDescription { block, methods } => {
                    pretty(&serde_json::json!({ "block": block, "methods": methods }))
                }
                _ => Err("unexpected block response".into()),
            }
        }
        ("block", [new, kind, rest @ ..]) if *new == "new" && rest.len() <= 1 => {
            match send(Request::BlockNew {
                kind: (*kind).clone(),
                args: parse_args(rest.first().copied())?,
            })? {
                Response::BlockResult { value } => Ok(value["id"]
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned)),
                _ => Err("unexpected block response".into()),
            }
        }
        ("block", [call, id, method, rest @ ..]) if *call == "call" && rest.len() <= 1 => {
            let request = Request::BlockCall {
                id: (*id).clone(),
                method: (*method).clone(),
                args: parse_args(rest.first().copied())?,
            };
            match send(request)? {
                Response::BlockResult { value } if raw => Ok(value["text"]
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned)),
                Response::BlockResult { value } => pretty(&value),
                _ => Err("unexpected block response".into()),
            }
        }
        _ => Err(USAGE.into()),
    }
}

/// One event as a JSON line: terminal output as text rather than base64.
pub fn event_line(event: &crate::StreamEvent) -> serde_json::Result<String> {
    if !matches!(event, crate::StreamEvent::PtyOutput { .. }) {
        return serde_json::to_string(event);
    }
    let mut value = serde_json::to_value(event)?;
    if let crate::StreamEvent::PtyOutput { data, .. } = event
        && let Some(object) = value.as_object_mut()
    {
        object.remove("data");
        object.insert(
            "text".into(),
            serde_json::Value::String(String::from_utf8_lossy(data).into_owned()),
        );
    }
    serde_json::to_string(&value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_event_line_is_compact_json_with_terminal_text() {
        let line = event_line(&crate::StreamEvent::PtyOutput {
            id: "1".into(),
            data: b"hi\n".to_vec(),
            offset: 3,
            dropped: 0,
            eof: false,
            cwd: "/w".into(),
        })
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["kind"], "pty_output");
        assert_eq!(value["text"], "hi\n");
        assert!(value.get("data").is_none());
        assert!(!line.contains('\n'));
        let changed = event_line(&crate::StreamEvent::PtysChanged { generation: 2 }).unwrap();
        assert_eq!(changed, r#"{"kind":"ptys_changed","generation":2}"#);
    }

    use crate::{BlockInstance, BlockMethod};

    #[test]
    fn runs_the_block_commands_through_one_request_function() {
        let mut sent = Vec::new();
        let mut send = |request: Request| -> Result<Response, String> {
            sent.push(serde_json::to_value(&request).unwrap());
            Ok(match request {
                Request::BlockKinds => Response::BlockKinds {
                    kinds: vec![BlockKindInfo {
                        kind: "terminal".into(),
                        title: "Terminal".into(),
                        description: "A shell.".into(),
                        creatable: true,
                        methods: vec![BlockMethod {
                            name: "send".into(),
                            description: "Types text.".into(),
                            input_schema: Value::Null,
                            output_schema: Value::Null,
                        }],
                    }],
                },
                Request::BlockList => Response::Blocks {
                    blocks: vec![BlockInstance {
                        id: "terminal:1".into(),
                        kind: "terminal".into(),
                        title: "bash 1".into(),
                        activity: None,
                    }],
                },
                Request::BlockNew { .. } => Response::BlockResult {
                    value: serde_json::json!({ "id": "terminal:2" }),
                },
                Request::BlockCall { .. } => Response::BlockResult {
                    value: serde_json::json!({ "text": "$ ls" }),
                },
                _ => Response::Layout { layout: None },
            })
        };
        let strings = |items: &[&str]| {
            items
                .iter()
                .map(|item| (*item).to_owned())
                .collect::<Vec<_>>()
        };
        assert!(
            run("block", &strings(&["kinds"]), &mut send)
                .unwrap()
                .contains("terminal.send  Types text.")
        );
        assert_eq!(
            run("block", &strings(&["list"]), &mut send).unwrap(),
            "terminal:1\t-\tbash 1"
        );
        assert_eq!(
            run(
                "block",
                &strings(&["new", "terminal", "{\"rows\":30}"]),
                &mut send
            )
            .unwrap(),
            "terminal:2"
        );
        assert_eq!(
            run(
                "block",
                &strings(&["call", "terminal:1", "snapshot", "--raw"]),
                &mut send
            )
            .unwrap(),
            "$ ls"
        );
        assert!(
            run(
                "block",
                &strings(&["call", "terminal:1", "send", "not json"]),
                &mut send
            )
            .unwrap_err()
            .contains("must be JSON")
        );
        assert!(
            run("api", &strings(&["describe", "terminal"]), &mut send)
                .unwrap()
                .contains("\"kind\": \"terminal\"")
        );
        assert!(run("layout", &[], &mut send).unwrap().contains("No layout"));
        assert!(
            run("block", &strings(&["dance"]), &mut send)
                .unwrap_err()
                .starts_with("Usage")
        );
        assert_eq!(sent[2]["args"]["rows"], 30);
    }
}
