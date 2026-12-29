//! `outpost block …`, `outpost api …` and `outpost layout`: the block
//! commands, shared by the `outpost` CLI and the `outpost` that terminals
//! find on a daemon-only host. The caller connects, opens the workspace and
//! passes a function that sends one request.

use crate::{BlockKindInfo, Request, Response};
use serde_json::Value;

pub const USAGE: &str = "Usage: outpost block kinds [--json]
       outpost block list [--json]
       outpost block describe <id>
       outpost block new <kind> [json-args] [--show | --beside[=<id>]]
       outpost block call <id> <method> [json-args] [--raw]
       outpost block batch <json-array of {id, method, args}>
       outpost block send <id> <text> [--submit]
       outpost block wait <id> [--for <states>] [--quiet <seconds>] [--timeout <seconds>]
       outpost api list [--role <role>] | roles | describe <kind> | packages
       outpost api install <git-url | folder | zip | official:id | installed:id> [<ref>] [--update] [--only <id,id>]
       outpost api uninstall <id> | offers | updates
       outpost api enable <id> | disable <id> | settings <id> [json-values]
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

fn packages_reply(response: Response, json: bool) -> Result<String, String> {
    match response {
        Response::Packages { packages } if json => pretty(&packages),
        Response::Packages { packages } => Ok(packages
            .iter()
            .map(|package| format!("{}\t{}\t{}", package.id, package.version, if package.enabled { "on" } else { "off" }))
            .collect::<Vec<_>>()
            .join("\n")),
        Response::PackageOffers { offers } if json => pretty(&offers),
        Response::PackageOffers { offers } => Ok(offers
            .iter()
            .map(|offer| format!("{}\t{}\t{}", offer.id, offer.version, if offer.description.is_empty() { &offer.name } else { &offer.description }))
            .collect::<Vec<_>>()
            .join("\n")),
        Response::PackageUpdates { updates } if json => pretty(&updates),
        Response::PackageUpdates { updates } => Ok(updates
            .iter()
            .map(|update| format!("{}\t{}", update.id, update.version.as_deref().unwrap_or("newer")))
            .collect::<Vec<_>>()
            .join("\n")),
        _ => Err("unexpected package response".into()),
    }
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
    run_with(
        command,
        args,
        send,
        &mut |pause| std::thread::sleep(pause),
        &|name| std::env::var(name).ok(),
    )
}

/// The options that take a value, and the flags, of the block commands.
const VALUE_OPTIONS: &[&str] = &["--for", "--quiet", "--timeout", "--role", "--only"];
const FLAGS: &[&str] = &["--json", "--raw", "--show", "--submit", "--beside", "--update"];

/// `run`, with the clock's pause and the environment passed in, for tests.
pub fn run_with(
    command: &str,
    args: &[String],
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
    pause: &mut dyn FnMut(std::time::Duration),
    env: &dyn Fn(&str) -> Option<String>,
) -> Result<String, String> {
    let mut flags: Vec<&str> = Vec::new();
    let mut options: Vec<(&str, &str)> = Vec::new();
    let mut words: Vec<&String> = Vec::new();
    let mut beside: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if let Some(id) = arg.strip_prefix("--beside=") {
            beside = Some(id.to_owned());
        } else if FLAGS.contains(&arg) {
            flags.push(arg);
        } else if VALUE_OPTIONS.contains(&arg) {
            let value = args
                .get(index + 1)
                .ok_or_else(|| format!("{arg} needs a value"))?;
            options.push((arg, value));
            index += 1;
        } else {
            words.push(&args[index]);
        }
        index += 1;
    }
    let json = flags.contains(&"--json");
    let raw = flags.contains(&"--raw");
    let update = flags.contains(&"--update");
    let only: Vec<String> = options
        .iter()
        .filter(|(name, _)| *name == "--only")
        .flat_map(|(_, ids)| ids.split(',').map(str::to_owned))
        .collect();
    if flags.contains(&"--beside") && beside.is_none() {
        beside = Some(env("OUTPOST_BLOCK").filter(|id| !id.is_empty()).ok_or(
            "--beside needs an id, or OUTPOST_BLOCK set in a terminal or session outpost started",
        )?);
    }
    let option = |name: &str| {
        options
            .iter()
            .rev()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| *value)
    };
    let seconds = |name: &str, default: f64| -> Result<f64, String> {
        match option(name) {
            None => Ok(default),
            Some(text) => text
                .parse::<f64>()
                .ok()
                .filter(|value| value.is_finite() && *value >= 0.0)
                .ok_or_else(|| format!("{name} takes a number of seconds")),
        }
    };
    let args = words;
    match (command, args.as_slice()) {
        ("block", [wait, id]) if *wait == "wait" => {
            let states = option("--for").unwrap_or("idle,done,blocked,error");
            let until: Vec<&str> = states
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect();
            wait_for(
                id,
                &until,
                seconds("--quiet", 0.0)?,
                seconds("--timeout", 600.0)?,
                send,
                pause,
            )
        }
        ("block", [send_word, id, text @ ..]) if *send_word == "send" && !text.is_empty() => {
            let text = text
                .iter()
                .map(|word| word.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            let submit = flags.contains(&"--submit");
            let (method, args) = if id.starts_with("agent:") {
                ("prompt", serde_json::json!({ "text": text }))
            } else {
                let text = if submit { format!("{text}\r") } else { text };
                ("send", serde_json::json!({ "text": text }))
            };
            match send(Request::BlockCall {
                id: (*id).clone(),
                method: method.into(),
                args,
            })? {
                Response::BlockResult { .. } => Ok(String::new()),
                _ => Err("unexpected block response".into()),
            }
        }
        ("block", [new, kind, rest @ ..]) if *new == "new" && rest.len() <= 1 => {
            let mut args = parse_args(rest.first().copied())?;
            if flags.contains(&"--show") || beside.is_some() {
                if args.is_null() {
                    args = serde_json::json!({});
                }
                let object = args
                    .as_object_mut()
                    .ok_or("arguments must be a JSON object")?;
                object.insert("show".into(), Value::Bool(true));
                if let Some(beside) = &beside {
                    object.insert("beside".into(), Value::String(beside.clone()));
                }
            }
            match send(Request::BlockNew {
                kind: (*kind).clone(),
                args,
            })? {
                Response::BlockResult { value } => Ok(value["id"]
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned)),
                _ => Err("unexpected block response".into()),
            }
        }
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
            let mut kinds = kinds(send)?;
            if let Some(role) = option("--role") {
                kinds.retain(|kind| kind.roles.iter().any(|item| item == role));
            }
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
        ("api", [roles]) if *roles == "roles" => {
            let kinds = kinds(send)?;
            let mut out = Vec::new();
            for (role, needs) in crate::ROLES {
                let filled: Vec<_> = kinds
                    .iter()
                    .filter(|kind| kind.roles.iter().any(|item| item == role))
                    .map(|kind| kind.kind.as_str())
                    .collect();
                if json {
                    out.push(serde_json::json!({ "role": role, "methods": needs, "kinds": filled }).to_string());
                } else {
                    let methods = if needs.is_empty() { String::new() } else { format!(" ({})", needs.join(", ")) };
                    out.push(format!("{role}{methods}\t{}", if filled.is_empty() { "-".to_owned() } else { filled.join(" ") }));
                }
            }
            Ok(out.join("\n"))
        }
        ("api", [packages]) if *packages == "packages" => match send(Request::PackageList)? {
            Response::Packages { packages } if json => pretty(&packages),
            Response::Packages { packages } => Ok(packages
                .iter()
                .map(|package| {
                    let state = match (&package.error, package.missing.is_empty()) {
                        (Some(error), _) => format!("error: {error}"),
                        (None, false) => format!("needs {}", package.missing.join(", ")),
                        (None, true) if !package.enabled => "off".to_owned(),
                        (None, true) => package
                            .kinds
                            .iter()
                            .map(|kind| format!("{}/{}", package.id, kind.kind))
                            .collect::<Vec<_>>()
                            .join(" "),
                    };
                    format!(
                        "{}\t{}\t{}\t{}",
                        package.id, package.version, package.source, state
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")),
            _ => Err("unexpected package response".into()),
        },
        ("api", [install, source, rest @ ..]) if *install == "install" && rest.len() <= 1 => {
            let git_ref = rest.first().map(|name| name.to_string());
            let reply = send(Request::InstallPackage { source: source.to_string(), git_ref, update, only })?;
            let several = matches!(&reply, Response::PackageOffers { .. }) && !json;
            let list = packages_reply(reply, json)?;
            Ok(if several { format!("{source} has several packages. Name the ones to install with --only <id,id>:\n{list}") } else { list })
        }
        ("api", [offers]) if *offers == "offers" => packages_reply(send(Request::PackageCatalog)?, json),
        ("api", [updates]) if *updates == "updates" => packages_reply(send(Request::PackageUpdates)?, json),
        ("api", [word, id]) if matches!(word.as_str(), "uninstall" | "enable" | "disable") => {
            let request = match word.as_str() {
                "uninstall" => Request::UninstallPackage { id: id.to_string() },
                other => Request::SetPackageEnabled { id: id.to_string(), enabled: other == "enable" },
            };
            packages_reply(send(request)?, json)
        }
        ("api", [settings, id, rest @ ..]) if *settings == "settings" && rest.len() <= 1 => {
            let request = match rest.first() {
                None => Request::PackageSettings { id: id.to_string() },
                Some(values) => Request::SetPackageSettings {
                    id: id.to_string(),
                    values: serde_json::from_str(values)
                        .map_err(|error| format!("settings must be a JSON object: {error}"))?,
                },
            };
            match send(request)? {
                Response::PackageSettings { values, secrets_set, .. } => {
                    pretty(&serde_json::json!({ "values": values, "secrets_set": secrets_set }))
                }
                _ => Err("unexpected package response".into()),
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
        ("block", [batch, calls]) if *batch == "batch" => {
            let calls: Vec<crate::BlockBatchCall> = serde_json::from_str(calls)
                .map_err(|error| format!("batch takes a JSON array of {{id, method, args}}: {error}"))?;
            match send(Request::BlockBatch { calls })? {
                Response::BlockResults { results } => pretty(&results),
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

/// The activity of block `id` now: Ok(None) when it reports none, Err when
/// the block is gone.
fn activity_of(
    id: &str,
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
) -> Result<Option<Option<String>>, String> {
    match send(Request::BlockList)? {
        Response::Blocks { blocks } => Ok(blocks
            .into_iter()
            .find(|block| block.id == id)
            .map(|block| block.activity)),
        _ => Err("unexpected block response".into()),
    }
}

/// The end of a terminal's output, to tell when it goes quiet.
fn output_end(id: &str, send: &mut dyn FnMut(Request) -> Result<Response, String>) -> Option<u64> {
    match send(Request::BlockCall {
        id: id.to_owned(),
        method: "snapshot".into(),
        args: serde_json::json!({ "lines": 1 }),
    }) {
        Ok(Response::BlockResult { value }) => value["offset"].as_u64(),
        _ => None,
    }
}

/// `outpost block wait`: returns `<id>\t<activity>` once block `id` reports
/// one of `until` after it has been busy, or after it has stayed in one for
/// 3 seconds (it was done before the wait began). A terminal whose program
/// reports nothing counts as idle once its output has stayed the same for
/// `quiet` seconds (3 when `quiet` is 0). A block that closes ends the wait
/// as `closed`; `timeout` seconds without either is an error.
pub fn wait_for(
    id: &str,
    until: &[&str],
    quiet: f64,
    timeout: f64,
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
    pause: &mut dyn FnMut(std::time::Duration),
) -> Result<String, String> {
    const STEP: std::time::Duration = std::time::Duration::from_millis(500);
    let steps = |seconds: f64| (seconds / STEP.as_secs_f64()).ceil() as u64;
    let settle = steps(3.0);
    let quiet_steps = steps(if quiet > 0.0 { quiet } else { 3.0 });
    let terminal = id.starts_with("terminal:");
    let mut busy = false;
    let mut same = 0u64;
    let mut last: Option<Option<String>> = None;
    let mut end: Option<u64> = None;
    let mut still = 0u64;
    for _ in 0..=steps(timeout) {
        let Some(activity) = activity_of(id, send)? else {
            return Ok(format!("{id}\tclosed"));
        };
        let state = activity.clone().unwrap_or_else(|| "idle".into());
        let reported = activity.is_some();
        if until.contains(&state.as_str()) {
            same = if last.as_ref() == Some(&activity) {
                same + 1
            } else {
                0
            };
            if busy && reported {
                return Ok(format!("{id}\t{state}"));
            }
            if terminal && !reported {
                // A program that reports nothing: wait for its output to stop.
                let now = output_end(id, send);
                still = if now == end && now.is_some() {
                    still + 1
                } else {
                    0
                };
                end = now;
                if still >= quiet_steps {
                    return Ok(format!("{id}\tidle"));
                }
            } else if same >= settle {
                return Ok(format!("{id}\t{state}"));
            }
        } else {
            busy = true;
            same = 0;
            still = 0;
        }
        last = Some(activity);
        pause(STEP);
    }
    Err(format!(
        "{id} did not reach {} within {timeout} seconds",
        until.join(", ")
    ))
}

pub const EVENTS_USAGE: &str =
    "Usage: outpost events [--pty <id>]... | outpost events --topic <topic>[,<topic>]... [--after <seq>]";

/// What `outpost events` was asked for: terminals to follow on the stream,
/// or bus topics to poll (see the daemon's bus).
#[derive(Debug, Default, PartialEq, Eq)]
pub struct EventsArgs {
    pub ptys: Vec<String>,
    pub topics: Vec<String>,
    pub after: u64,
}

pub fn parse_events_args(args: &[String]) -> Result<EventsArgs, String> {
    let mut parsed = EventsArgs::default();
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--pty" => parsed.ptys.push(rest.next().ok_or(EVENTS_USAGE)?.clone()),
            "--topic" => parsed.topics.extend(
                rest.next()
                    .ok_or(EVENTS_USAGE)?
                    .split(',')
                    .filter(|topic| !topic.is_empty())
                    .map(str::to_owned),
            ),
            "--after" => {
                parsed.after = rest
                    .next()
                    .and_then(|value| value.parse().ok())
                    .ok_or(EVENTS_USAGE)?
            }
            _ => return Err(EVENTS_USAGE.into()),
        }
    }
    if !parsed.ptys.is_empty() && !parsed.topics.is_empty() {
        return Err("follow terminals with --pty or topics with --topic, not both".into());
    }
    Ok(parsed)
}

/// Polls the bus for `topics` and writes each event as a JSON line, until
/// `write` fails (the reader went away) or a request fails.
pub fn follow_topics(
    topics: Vec<String>,
    mut after: u64,
    send: &mut dyn FnMut(Request) -> Result<Response, String>,
    write: &mut dyn FnMut(&str) -> bool,
) -> Result<(), String> {
    loop {
        match send(Request::EventsPoll {
            after,
            topics: topics.clone(),
            wait_ms: 30_000,
        })? {
            Response::BusEvents { events, last } => {
                for event in &events {
                    let line = serde_json::to_string(event).map_err(|error| error.to_string())?;
                    if !write(&line) {
                        return Ok(());
                    }
                }
                after = events.last().map_or(last, |event| event.seq).max(after);
            }
            _ => return Err("unexpected events response".into()),
        }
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
    fn events_take_terminals_or_topics() {
        let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        assert_eq!(
            parse_events_args(&args(&["--pty", "1", "--pty", "2"])).unwrap().ptys,
            ["1", "2"]
        );
        let parsed = parse_events_args(&args(&["--topic", "file.saved,agent.status", "--after", "9"])).unwrap();
        assert_eq!(parsed.topics, ["file.saved", "agent.status"]);
        assert_eq!(parsed.after, 9);
        assert!(parse_events_args(&args(&["--pty", "1", "--topic", "file.saved"])).is_err());
        assert!(parse_events_args(&args(&["--after", "x"])).is_err());
        assert!(parse_events_args(&args(&["--bogus"])).is_err());
    }

    #[test]
    fn following_topics_moves_past_each_batch() {
        let mut asked = Vec::new();
        let mut written = Vec::new();
        let mut batches = vec![
            vec![crate::BusEvent { seq: 4, topic: "file.saved".into(), data: serde_json::json!({"path": "a"}), at_ms: 1 }],
            vec![crate::BusEvent { seq: 5, topic: "file.saved".into(), data: serde_json::json!({"path": "b"}), at_ms: 2 }],
        ]
        .into_iter();
        follow_topics(
            vec!["file.saved".into()],
            0,
            &mut |request| {
                if let Request::EventsPoll { after, .. } = request {
                    asked.push(after);
                }
                Ok(Response::BusEvents { events: batches.next().unwrap_or_default(), last: 5 })
            },
            &mut |line| {
                written.push(line.to_owned());
                written.len() < 2
            },
        )
        .unwrap();
        assert_eq!(asked, [0, 4]);
        assert_eq!(written.len(), 2);
        assert!(written[1].contains("\"b\""));
    }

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
                        window: false,
                        roles: vec!["terminal".into()],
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

    #[test]
    fn roles_list_the_kinds_that_fill_them() {
        let mut send = |request: Request| -> Result<Response, String> {
            Ok(match request {
                Request::BlockKinds => Response::BlockKinds {
                    kinds: vec![BlockKindInfo {
                        kind: "terminal".into(),
                        title: "Terminal".into(),
                        description: "A shell.".into(),
                        creatable: true,
                        window: false,
                        roles: vec!["terminal".into()],
                        methods: Vec::new(),
                    }],
                },
                _ => Response::Ok,
            })
        };
        let roles = run("api", &strings(&["roles"]), &mut send).unwrap();
        assert!(roles.contains("terminal (send, snapshot)\tterminal"), "{roles}");
        assert!(roles.contains("viewer\t-"), "{roles}");
        assert!(run("api", &strings(&["list", "--role", "viewer"]), &mut send).unwrap().is_empty());
        assert!(run("api", &strings(&["list", "--role", "terminal"]), &mut send).unwrap().contains("terminal (Terminal)"));
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    /// A fake daemon whose block reports the next activity of `script` at
    /// each list, and whose terminal output ends at `ends` in turn.
    fn scripted(
        script: Vec<Option<&'static str>>,
        ends: Vec<u64>,
    ) -> impl FnMut(Request) -> Result<Response, String> {
        let mut lists = 0usize;
        let mut snaps = 0usize;
        move |request| match request {
            Request::BlockList => {
                let at = lists.min(script.len() - 1);
                lists += 1;
                Ok(Response::Blocks {
                    blocks: match script[at] {
                        Some("gone") => vec![],
                        activity => vec![
                            BlockInstance {
                                id: "agent:a".into(),
                                kind: "agent".into(),
                                title: "x".into(),
                                activity: activity.map(str::to_owned),
                            },
                            BlockInstance {
                                id: "terminal:t".into(),
                                kind: "terminal".into(),
                                title: "sh".into(),
                                activity: activity.map(str::to_owned),
                            },
                        ],
                    },
                })
            }
            Request::BlockCall { .. } => {
                let at = snaps.min(ends.len().saturating_sub(1));
                snaps += 1;
                Ok(Response::BlockResult {
                    value: serde_json::json!({ "text": "", "offset": ends.get(at).copied().unwrap_or(0) }),
                })
            }
            _ => Err("unexpected".into()),
        }
    }

    #[test]
    fn wait_returns_when_a_busy_block_settles_or_closes() {
        let mut pauses = 0;
        let mut pause = |_| pauses += 1;
        let mut send = scripted(vec![Some("working"), Some("working"), Some("idle")], vec![]);
        assert_eq!(
            wait_for(
                "agent:a",
                &["idle", "done", "blocked", "error"],
                0.0,
                60.0,
                &mut send,
                &mut pause
            )
            .unwrap(),
            "agent:a\tidle"
        );
        assert_eq!(pauses, 2);
        // Already done before the wait: it waits 3 seconds to be sure.
        let mut send = scripted(vec![Some("done")], vec![]);
        assert_eq!(
            wait_for("agent:a", &["done"], 0.0, 60.0, &mut send, &mut |_| {}).unwrap(),
            "agent:a\tdone"
        );
        let mut send = scripted(vec![Some("working"), Some("gone")], vec![]);
        assert_eq!(
            wait_for("agent:a", &["done"], 0.0, 60.0, &mut send, &mut |_| {}).unwrap(),
            "agent:a\tclosed"
        );
        let mut send = scripted(vec![Some("working")], vec![]);
        assert!(
            wait_for("agent:a", &["done"], 0.0, 2.0, &mut send, &mut |_| {})
                .unwrap_err()
                .contains("did not reach done")
        );
    }

    #[test]
    fn a_terminal_that_reports_nothing_is_idle_once_its_output_stops() {
        let mut send = scripted(vec![None], vec![10, 20, 30, 30, 30, 30]);
        let mut pauses = 0;
        assert_eq!(
            wait_for(
                "terminal:t",
                &["idle", "done"],
                1.0,
                60.0,
                &mut send,
                &mut |_| pauses += 1
            )
            .unwrap(),
            "terminal:t\tidle"
        );
        assert_eq!(pauses, 4);
    }

    #[test]
    fn new_send_and_wait_parse_their_options() {
        let mut sent = Vec::new();
        let mut send = |request: Request| -> Result<Response, String> {
            sent.push(serde_json::to_value(&request).unwrap());
            Ok(match request {
                Request::BlockNew { .. } => Response::BlockResult {
                    value: serde_json::json!({ "id": "terminal:9" }),
                },
                _ => Response::BlockResult {
                    value: serde_json::json!({}),
                },
            })
        };
        let env = |name: &str| (name == "OUTPOST_BLOCK").then(|| "agent:me".to_owned());
        let out = run_with(
            "block",
            &strings(&["new", "terminal", "--beside"]),
            &mut send,
            &mut |_| {},
            &env,
        )
        .unwrap();
        assert_eq!(out, "terminal:9");
        run_with(
            "block",
            &strings(&[
                "new",
                "agent",
                "{\"agent\":\"Codex\",\"prompt\":\"hi\"}",
                "--beside=terminal:1",
            ]),
            &mut send,
            &mut |_| {},
            &env,
        )
        .unwrap();
        run_with(
            "block",
            &strings(&["new", "terminal", "--show"]),
            &mut send,
            &mut |_| {},
            &|_| None,
        )
        .unwrap();
        run_with(
            "block",
            &strings(&["send", "terminal:9", "cargo", "test", "--submit"]),
            &mut send,
            &mut |_| {},
            &env,
        )
        .unwrap();
        run_with(
            "block",
            &strings(&["send", "agent:a", "now", "the", "docs"]),
            &mut send,
            &mut |_| {},
            &env,
        )
        .unwrap();
        assert!(
            run_with(
                "block",
                &strings(&["new", "terminal", "--beside"]),
                &mut send,
                &mut |_| {},
                &|_| None
            )
            .unwrap_err()
            .contains("OUTPOST_BLOCK")
        );
        assert!(
            run_with(
                "block",
                &strings(&["wait", "agent:a", "--timeout"]),
                &mut send,
                &mut |_| {},
                &|_| None
            )
            .unwrap_err()
            .contains("needs a value")
        );
        assert_eq!(
            sent[0]["args"],
            serde_json::json!({ "show": true, "beside": "agent:me" })
        );
        assert_eq!(sent[1]["args"]["beside"], "terminal:1");
        assert_eq!(sent[1]["args"]["prompt"], "hi");
        assert_eq!(sent[2]["args"], serde_json::json!({ "show": true }));
        assert_eq!(sent[3]["method"], "send");
        assert_eq!(sent[3]["args"]["text"], "cargo test\r");
        assert_eq!(sent[4]["method"], "prompt");
        assert_eq!(sent[4]["args"]["text"], "now the docs");
    }
}
