//! What an ACP agent's updates say, in outpost's own terms.

use crate::agent::tools::{Piece, ToolPatch, kind_from_name, parse_tool_kind, parse_tool_status};
use crate::agent::{MAX_TEXT, clip, review};
use outpost_protocol::AgentPlanEntry;
use serde_json::Value;

pub(crate) struct Mapped {
    pub assistant: Vec<String>,
    pub thought: Vec<String>,
    pub tools: Vec<ToolPatch>,
    pub plan: Vec<AgentPlanEntry>,
    pub notice: Option<(String, bool)>,
}

pub(crate) fn map_update(update: &Value) -> Mapped {
    let mut mapped = Mapped {
        assistant: Vec::new(),
        thought: Vec::new(),
        tools: Vec::new(),
        plan: Vec::new(),
        notice: None,
    };
    match update.get("sessionUpdate").and_then(|kind| kind.as_str()) {
        Some("agent_message_chunk" | "agent_message") => {
            let text = content_text(update.get("content").unwrap_or(&Value::Null));
            if !text.is_empty() {
                mapped.assistant.push(clip(&text, MAX_TEXT));
            }
        }
        Some("agent_thought_chunk" | "agent_thought") => {
            let text = content_text(update.get("content").unwrap_or(&Value::Null));
            if !text.is_empty() {
                mapped.thought.push(clip(&text, MAX_TEXT));
            }
        }
        Some("tool_call" | "tool_call_update") => {
            if let Some(tool) = tool_patch(update) {
                mapped.tools.push(tool);
            }
        }
        Some("plan") => {
            if let Some(entries) = plan_entries(update.get("entries")) {
                mapped.plan = entries;
            }
        }
        Some("notice") => {
            let part = |key: &str| update[key].as_str().unwrap_or("").trim();
            let text = [part("title"), part("description")].join("\n");
            if !text.trim().is_empty() {
                let warning = matches!(part("severity"), "warning" | "error");
                mapped.notice = Some((clip(text.trim(), 4_000), warning));
            }
        }
        _ => {}
    }
    mapped
}

pub(super) fn tool_patch(update: &Value) -> Option<ToolPatch> {
    let id = update.get("toolCallId").and_then(|id| id.as_str())?;
    let mut patch = ToolPatch {
        id: id.to_owned(),
        title: update
            .get("title")
            .and_then(|title| title.as_str())
            .map(str::to_owned),
        kind: update
            .get("kind")
            .and_then(|kind| kind.as_str())
            .map(parse_tool_kind),
        status: update
            .get("status")
            .and_then(|status| status.as_str())
            .map(parse_tool_status),
        ..Default::default()
    };
    if let Some(raw) = update.get("rawInput").filter(|raw| !raw.is_null()) {
        patch.command = raw
            .get("command")
            .and_then(|command| command.as_str())
            .map(str::to_owned);
        patch.raw_input = Some(clip(&raw.to_string(), 8_000));
        // Copilot says with its question what an edit will do.
        patch.diff = raw["diff"]
            .as_str()
            .filter(|diff| diff.contains("\n@@ "))
            .map(str::to_owned);
    }
    if let Some(name) = update.get("name").and_then(|name| name.as_str())
        && patch.kind.is_none()
    {
        patch.kind = Some(kind_from_name(name));
    }
    let mut output_parts = Vec::new();
    if let Some(content) = update.get("content").and_then(|content| content.as_array()) {
        let mut locations = Vec::new();
        for item in content {
            match item.get("type").and_then(|kind| kind.as_str()) {
                Some("diff") => {
                    let path = item
                        .get("path")
                        .and_then(|path| path.as_str())
                        .unwrap_or("");
                    let old = item.get("oldText").and_then(|text| text.as_str());
                    let new = item
                        .get("newText")
                        .and_then(|text| text.as_str())
                        .unwrap_or("");
                    if patch.diff.is_none() || !patch.pieces.is_empty() {
                        let text = review::patch(path, old, Some(new));
                        patch.diff.get_or_insert_default().push_str(&text);
                    }
                    patch.pieces.push(Piece {
                        path: path.to_owned(),
                        old: old.map(str::to_owned),
                        new: new.to_owned(),
                    });
                    if !path.is_empty() {
                        locations.push(path.to_owned());
                    }
                }
                Some("content") => {
                    let text = content_text(item.get("content").unwrap_or(item));
                    if !text.is_empty() {
                        output_parts.push(text);
                    }
                }
                _ => {
                    let text = content_text(item);
                    if !text.is_empty() {
                        output_parts.push(text);
                    }
                }
            }
        }
        if !locations.is_empty() {
            patch.locations = Some(locations);
        }
    } else if let Some(content) = update.get("content") {
        let text = content_text(content);
        if !text.is_empty() {
            output_parts.push(text);
        }
    }
    if !output_parts.is_empty() {
        // A later update replaces the previous output. It does not append.
        patch.output = Some(clip(&output_parts.join("\n"), MAX_TEXT));
    }
    apply_raw_output(&mut patch, update);
    if let Some(locations) = update
        .get("locations")
        .and_then(|locations| locations.as_array())
    {
        let paths: Vec<_> = locations
            .iter()
            .filter_map(|location| location.get("path").and_then(|path| path.as_str()))
            .map(str::to_owned)
            .collect();
        if !paths.is_empty() {
            patch.locations = Some(paths);
        }
    }
    Some(patch)
}

pub(super) fn plan_entries(value: Option<&Value>) -> Option<Vec<AgentPlanEntry>> {
    let entries = value?.as_array()?;
    let entries: Vec<_> = entries
        .iter()
        .filter_map(|entry| {
            let content = entry
                .get("content")
                .or_else(|| entry.get("text"))
                .and_then(|content| content.as_str())?;
            let status = entry
                .get("status")
                .and_then(|status| status.as_str())
                .unwrap_or("pending");
            Some(AgentPlanEntry {
                content: clip(content, 2_000),
                status: status.to_owned(),
                priority: entry
                    .get("priority")
                    .and_then(|priority| priority.as_str())
                    .map(str::to_owned),
            })
        })
        .collect();
    if entries.is_empty() {
        None
    } else {
        Some(entries)
    }
}

/// Cursor often finishes a command with `rawOutput` (`stdout`, `stderr`,
/// `exitCode`) and leaves the earlier content, such as "Not in allowlist",
/// unchanged. That result replaces the previous output.
fn apply_raw_output(patch: &mut ToolPatch, update: &Value) {
    let raw = update
        .get("rawOutput")
        .filter(|value| !value.is_null())
        .or_else(|| update.get("output").filter(|value| !value.is_null()));
    let Some(raw) = raw else {
        return;
    };
    let Some((text, exit)) = raw_tool_output(raw) else {
        return;
    };
    patch.output = Some(clip(&text, MAX_TEXT));
    if exit.is_some_and(|code| code != 0)
        && matches!(
            patch.status,
            None | Some(outpost_protocol::AgentToolStatus::Completed)
        )
    {
        patch.status = Some(outpost_protocol::AgentToolStatus::Failed);
    }
}

fn raw_tool_output(value: &Value) -> Option<(String, Option<i64>)> {
    if let Some(text) = value.as_str() {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        return Some((text.to_owned(), None));
    }
    let obj = value.as_object()?;
    if let Some(error) = obj.get("error").and_then(|error| error.as_str()) {
        let error = error.trim();
        if !error.is_empty() {
            return Some((error.to_owned(), None));
        }
    }
    let exit = obj
        .get("exitCode")
        .or_else(|| obj.get("exit_code"))
        .and_then(|code| code.as_i64());
    let stdout = obj.get("stdout").and_then(|text| text.as_str());
    let stderr = obj.get("stderr").and_then(|text| text.as_str());
    if exit.is_some() || stdout.is_some() || stderr.is_some() {
        let mut parts = Vec::new();
        if let Some(code) = exit {
            parts.push(format!("Exit code: {code}"));
        }
        if let Some(text) = stdout.map(str::trim_end).filter(|text| !text.is_empty()) {
            parts.push(text.to_owned());
        }
        if let Some(text) = stderr.map(str::trim_end).filter(|text| !text.is_empty()) {
            parts.push(text.to_owned());
        }
        if parts.is_empty() {
            return None;
        }
        return Some((parts.join("\n\n"), exit));
    }
    for key in ["content", "output"] {
        if let Some(text) = obj
            .get(key)
            .and_then(|text| text.as_str())
            .map(str::trim_end)
            .filter(|text| !text.is_empty())
        {
            return Some((text.to_owned(), None));
        }
    }
    None
}

fn content_text(content: &Value) -> String {
    if let Some(text) = content.get("text").and_then(|text| text.as_str())
        && content
            .get("type")
            .and_then(|kind| kind.as_str())
            .unwrap_or("text")
            == "text"
    {
        return text.to_owned();
    }
    if let Some(blocks) = content.as_array() {
        return blocks
            .iter()
            .filter_map(|block| {
                let kind = block
                    .get("type")
                    .and_then(|kind| kind.as_str())
                    .unwrap_or("text");
                if kind == "text" {
                    block.get("text").and_then(|text| text.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("");
    }
    if let Some(inner) = content.get("content") {
        return content_text(inner);
    }
    String::new()
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::tools::ToolSnap;
    use outpost_protocol::AgentEventBody;
    use serde_json::json;

    #[test]
    fn maps_message_chunks_tools_and_plans() {
        let message = json!({
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": "Hello"}
        });
        assert_eq!(map_update(&message).assistant, vec!["Hello".to_owned()]);
        let tool = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-1",
            "title": "Run echo",
            "kind": "execute",
            "status": "pending",
            "rawInput": {"command": "echo hi"}
        });
        let mapped = map_update(&tool);
        assert_eq!(mapped.tools.len(), 1);
        assert_eq!(mapped.tools[0].command.as_deref(), Some("echo hi"));
        assert_eq!(
            mapped.tools[0].kind,
            Some(outpost_protocol::AgentToolKind::Execute)
        );
    }

    #[test]
    fn tool_call_update_replaces_allowlist_output() {
        use outpost_protocol::AgentToolStatus;

        let started = json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-1",
            "title": "Run `python3 -m pytest`",
            "kind": "execute",
            "status": "pending",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "Not in allowlist: python3"}
            }]
        });
        let finished = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "Not in allowlist: python3"}
            }],
            "rawOutput": {
                "exitCode": 1,
                "stdout": "No module named pytest\n",
                "stderr": ""
            }
        });
        let mut tool = ToolSnap::new("call-1", 0);
        tool.merge(map_update(&started).tools.remove(0), 0);
        tool.merge(map_update(&finished).tools.remove(0), 0);
        match tool.event() {
            AgentEventBody::ToolCall { output, status, .. } => {
                let output = output.unwrap_or_default();
                assert!(output.contains("Exit code: 1"), "{output}");
                assert!(output.contains("No module named pytest"), "{output}");
                assert!(!output.contains("allowlist"), "{output}");
                assert_eq!(status, AgentToolStatus::Failed);
            }
            other => panic!("expected a tool call, got {other:?}"),
        }

        let content_only = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "content": [{
                "type": "content",
                "content": {"type": "text", "text": "No module named pytest"}
            }]
        });
        let mut again = ToolSnap::new("call-1", 0);
        again.merge(map_update(&started).tools.remove(0), 0);
        again.merge(map_update(&content_only).tools.remove(0), 0);
        match again.event() {
            AgentEventBody::ToolCall { output, .. } => {
                assert_eq!(output.as_deref(), Some("No module named pytest"));
            }
            other => panic!("expected a tool call, got {other:?}"),
        }

        // Cursor can omit content from the final update and send rawOutput alone.
        let actual_shape = json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-1",
            "status": "completed",
            "rawOutput": { "exitCode": 0, "stdout": "12345\n", "stderr": "" }
        });
        let mut actual = ToolSnap::new("call-1", 0);
        actual.merge(map_update(&started).tools.remove(0), 0);
        actual.merge(map_update(&actual_shape).tools.remove(0), 0);
        match actual.event() {
            AgentEventBody::ToolCall { output, status, .. } => {
                assert_eq!(output.as_deref(), Some("Exit code: 0\n\n12345"));
                assert_eq!(status, AgentToolStatus::Completed);
            }
            other => panic!("expected a tool call, got {other:?}"),
        }
    }
}
