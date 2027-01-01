use crate::agent::{ToolPatch, clip};
use outpost_protocol::AgentToolKind;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

#[derive(Default)]
pub(in crate::agent) struct ToolTitle {
    explicit: bool,
    action: Option<&'static str>,
    path: Option<String>,
    detail: Option<String>,
    start: Option<u64>,
    end: Option<u64>,
}

impl ToolTitle {
    pub(in crate::agent) fn apply(
        &mut self,
        patch: &mut ToolPatch,
        update: &Value,
        kind: AgentToolKind,
        root: &Path,
        cwd: &Path,
    ) {
        let title = patch.title.as_deref().map(str::trim);
        let generic = title.and_then(generic_action);
        if title.is_some_and(|title| !title.is_empty() && title != patch.id) && generic.is_none() {
            self.explicit = true;
            return;
        }
        if self.explicit {
            // Permission and status updates can repeat the initial placeholder.
            patch.title = None;
            return;
        }
        if generic.is_none() {
            patch.title = None;
        }

        self.action = generic
            .or(self.action)
            .or_else(|| action_for_kind(patch.kind.unwrap_or(kind)));
        let Some(action) = self.action else { return };
        let input = &update["rawInput"];
        let output = &update["rawOutput"];
        let location = update["locations"].as_array().and_then(|locations| {
            locations
                .iter()
                .find(|location| field(location, &["path"]).is_some())
        });
        let values = [input, output];
        let path = location
            .and_then(|location| field(location, &["path"]))
            .or_else(|| {
                values
                    .iter()
                    .find_map(|value| field(value, &["path", "filePath", "file_path"]))
            })
            .or_else(|| patch.locations.as_ref()?.first().map(String::as_str));
        if let Some(path) = path {
            let path = workspace_path(path, root, cwd);
            if self.path.as_ref() != Some(&path) {
                self.path = Some(path);
                self.start = None;
                self.end = None;
            }
        }

        let detail = match action {
            "Find" | "Grep" | "Search" => values
                .iter()
                .find_map(|value| field(value, &["pattern", "query", "glob"])),
            "Run" => patch.command.as_deref(),
            "Fetch" => values.iter().find_map(|value| field(value, &["url"])),
            _ => None,
        };
        if let Some(detail) = detail {
            self.detail = Some(clip(detail, 440));
        }
        if let Some(detail) = self.detail.as_deref() {
            patch.title = Some(format!("{action} {detail}"));
        } else if let Some(path) = &self.path {
            let start = values
                .iter()
                .find_map(|value| line(value, &["startLine", "start_line"]));
            let end = values
                .iter()
                .find_map(|value| line(value, &["endLine", "end_line"]));
            // ACP locations use zero-based lines. Titles use one-based lines.
            let point = location
                .and_then(|location| location["line"].as_u64())
                .and_then(|line| line.checked_add(1));
            if let Some(start) = start.or(point) {
                if self.start != Some(start) {
                    self.end = None;
                }
                self.start = Some(start);
            }
            self.end = end.or(self.end);
            patch.title = Some(match (self.start, self.end) {
                (Some(start), Some(end)) if end > start => {
                    format!("{action} {path} ({start} - {end})")
                }
                (Some(start), _) => format!("{action} {path} ({start})"),
                _ => format!("{action} {path}"),
            });
        }
    }
}

fn generic_action(title: &str) -> Option<&'static str> {
    match title.to_ascii_lowercase().as_str() {
        "read" | "read file" | "read_file" | "view" => Some("Read"),
        "edit" | "edit file" | "edit_file" | "write" | "write file" | "write_file" => Some("Edit"),
        "create" | "create file" | "create_file" => Some("Create"),
        "delete" | "delete file" | "delete_file" => Some("Delete"),
        "move" | "move file" | "rename" | "rename file" => Some("Move"),
        "find" | "glob" | "find files" => Some("Find"),
        "grep" | "grep search" => Some("Grep"),
        "search" | "search files" | "search in files" => Some("Search"),
        "execute" | "terminal" | "run command" | "shell" | "bash" => Some("Run"),
        "fetch" | "fetch url" => Some("Fetch"),
        _ => None,
    }
}

fn action_for_kind(kind: AgentToolKind) -> Option<&'static str> {
    match kind {
        AgentToolKind::Read => Some("Read"),
        AgentToolKind::Edit => Some("Edit"),
        AgentToolKind::Delete => Some("Delete"),
        AgentToolKind::Move => Some("Move"),
        AgentToolKind::Search => Some("Search"),
        AgentToolKind::Execute => Some("Run"),
        AgentToolKind::Fetch => Some("Fetch"),
        _ => None,
    }
}

fn field<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| value[*key].as_str().filter(|text| !text.trim().is_empty()))
}

fn line(value: &Value, keys: &[&str]) -> Option<u64> {
    keys.iter()
        .find_map(|key| value[*key].as_u64().filter(|line| *line > 0))
}

fn workspace_path(path: &str, root: &Path, cwd: &Path) -> String {
    let mut normalized = PathBuf::new();
    for component in cwd.join(path).components() {
        match component {
            Component::ParentDir => {
                normalized.pop();
            }
            Component::CurDir => {}
            part => normalized.push(part.as_os_str()),
        }
    }
    let relative = normalized.strip_prefix(root).unwrap_or(&normalized);
    if relative.as_os_str().is_empty() {
        ".".into()
    } else {
        clip(&crate::host::lossy(relative), 440)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::tools::ToolSnap;
    use serde_json::json;

    fn apply(tool: &mut ToolSnap, update: &Value, cwd: &str) {
        let mut patch = super::super::tool_patch(update).unwrap();
        tool.acp_title.apply(
            &mut patch,
            update,
            tool.kind,
            Path::new("/fixture/workspace"),
            Path::new(cwd),
        );
        tool.merge(patch, 0);
    }

    #[test]
    fn cursor_read_keeps_the_title_from_the_recorded_update() {
        // Cursor 2026.12.15 ACP capture. The path and call ID were replaced.
        let updates = [
            json!({"sessionUpdate":"tool_call","toolCallId":"read","title":"Read File","kind":"read","status":"pending","rawInput":{}}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"read","title":"Read src/x.py (3 - 5)","rawInput":{"path":"/fixture/workspace/src/x.py"},"locations":[{"path":"/fixture/workspace/src/x.py","line":2}]}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"read","status":"in_progress"}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"read","status":"completed","rawOutput":{"content":"TWO = 2\nTHREE = 3\nFOUR = 4"}}),
        ];
        let cwd = "/fixture/workspace";
        let mut tool = ToolSnap::new("read", 0);
        apply(&mut tool, &updates[0], cwd);
        assert_eq!(tool.title, "Read File");
        for update in &updates[1..] {
            apply(&mut tool, update, cwd);
            assert_eq!(tool.title, "Read src/x.py (3 - 5)");
        }
        apply(&mut tool, &updates[0], cwd);
        assert_eq!(tool.title, "Read src/x.py (3 - 5)");

        // Reuse the capture with the descriptive title omitted.
        let mut without_title = updates[1].clone();
        without_title.as_object_mut().unwrap().remove("title");
        let mut tool = ToolSnap::new("read", 0);
        for update in [&updates[0], &without_title, &updates[2], &updates[3]] {
            apply(&mut tool, update, cwd);
        }
        assert_eq!(tool.title, "Read src/x.py (3)");
        assert_eq!(tool.output.as_deref(), Some("TWO = 2\nTHREE = 3\nFOUR = 4"));
        apply(
            &mut tool,
            &json!({"toolCallId":"read","title":"Read File","rawOutput":{"endLine":5}}),
            cwd,
        );
        assert_eq!(tool.title, "Read src/x.py (3 - 5)");
    }

    #[test]
    fn cursor_generic_titles_use_tool_arguments_and_paths() {
        // Names and inputs from the saved Cursor transcript, with generic titles
        // left in place as the arguments arrive.
        let cwd = "/fixture/workspace/src";
        for (update, expected) in [
            (
                json!({"title":"grep","kind":"search","rawInput":{"path":"/fixture/workspace","pattern":"format|meters|docstring"}}),
                "Grep format|meters|docstring",
            ),
            (
                json!({"title":"Find","kind":"search","rawInput":{"pattern":"**/*.{py,md}"}}),
                "Find **/*.{py,md}",
            ),
            (
                json!({"title":"Edit File","kind":"edit","rawInput":{"path":"../src/format.py"}}),
                "Edit src/format.py",
            ),
            (
                json!({"title":"Read File","kind":"read","rawOutput":{"path":"/fixture/workspace/src/x.py","startLine":1,"endLine":30}}),
                "Read src/x.py (1 - 30)",
            ),
            (
                json!({"title":"Terminal","kind":"execute","rawInput":{"command":"python3 -m pytest -q tests"}}),
                "Run python3 -m pytest -q tests",
            ),
        ] {
            let mut update = update;
            update["toolCallId"] = json!("tool");
            let mut tool = ToolSnap::new("tool", 0);
            apply(&mut tool, &update, cwd);
            assert_eq!(tool.title, expected);
        }
    }
}
