//! What the window passes, as the daemon's requests take it.

use outpost_protocol::AgentBackend;

pub(crate) fn blank_to_none(value: Option<String>) -> Option<String> {
    value.and_then(|text| {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_owned())
        }
    })
}

pub(crate) fn parse_agent_backend(value: Option<String>) -> Result<Option<AgentBackend>, String> {
    let Some(value) = blank_to_none(value) else {
        return Ok(None);
    };
    match value.as_str() {
        "acp" => Ok(Some(AgentBackend::Acp)),
        "cursor" => Ok(Some(AgentBackend::Cursor)),
        "codex" => Ok(Some(AgentBackend::Codex)),
        "claude" => Ok(Some(AgentBackend::Claude)),
        other => Err(format!("Unsupported agent backend: {other}")),
    }
}
