//! The events of a session as its state holds them.

use super::SessionState;
use crate::agent::MAX_TEXT;
use outpost_protocol::{AgentEvent, AgentEventBody};

impl SessionState {
    pub(super) fn keep(&mut self, event: AgentEvent) {
        if !continues(self.events.last(), &event.body) {
            self.rows += 1;
        }
        self.events.push(event);
    }

    /// A call has a newer snapshot than the one at `last`. Its first place in
    /// the transcript stays, without what the newer one has in full.
    pub(super) fn supersede(&mut self, first: u64, last: u64) {
        let at = self.events.partition_point(|event| event.seq < last);
        if self.events.get(at).is_none_or(|event| event.seq != last) {
            return;
        }
        if last != first {
            self.events.remove(at);
            self.rows = self.rows.saturating_sub(1);
        } else if let AgentEventBody::ToolCall {
            diff,
            output,
            raw_input,
            ..
        } = &mut self.events[at].body
        {
            (*diff, *output, *raw_input) = (None, None, None);
        }
    }

    /// The events after `after`, pieces of one text put together. At most
    /// `limit` come, and the second value says whether there are more.
    pub(in crate::agent) fn since(&self, after: u64, limit: usize) -> (Vec<AgentEvent>, bool) {
        let from = self.events.partition_point(|event| event.seq <= after);
        let mut events: Vec<AgentEvent> = Vec::new();
        for event in &self.events[from..] {
            if let Some(last) = events.last_mut()
                && join(last, event)
            {
                continue;
            }
            if events.len() >= limit {
                return (events, true);
            }
            events.push(event.clone());
        }
        (events, false)
    }
}

/// Whether `body` is more of the text that `last` has.
pub(super) fn continues(last: Option<&AgentEvent>, body: &AgentEventBody) -> bool {
    matches!(
        (last.map(|event| &event.body), body),
        (
            Some(AgentEventBody::AssistantText { .. }),
            AgentEventBody::AssistantText { .. }
        ) | (
            Some(AgentEventBody::Thought { .. }),
            AgentEventBody::Thought { .. }
        )
    )
}

fn join(last: &mut AgentEvent, event: &AgentEvent) -> bool {
    match (&mut last.body, &event.body) {
        (AgentEventBody::AssistantText { text }, AgentEventBody::AssistantText { text: more })
        | (AgentEventBody::Thought { text }, AgentEventBody::Thought { text: more })
            if text.len() + more.len() <= MAX_TEXT =>
        {
            text.push_str(more);
            last.seq = event.seq;
            true
        }
        _ => false,
    }
}
