//! What a session asks its user: permissions and questions.

use super::{Answer, Session};
use crate::agent::process::lock;
use crate::agent::{PendingPermission, PermissionReply, acp, jsonl};
use anyhow::{Context, Result, ensure};
use outpost_protocol::{AgentAnswer, AgentEventBody, AgentStatus};
use serde_json::Value;
use std::sync::atomic::Ordering;

impl Session {
    pub(in crate::agent) fn begin_permission(&self, pending: PendingPermission) {
        // A request can already be in the agent's output when Stop is pressed.
        if self.cancel.load(Ordering::SeqCst) {
            let _ = self.answer_permission(&pending, None, None);
            return;
        }
        let body = match &pending.question {
            Some(question) => AgentEventBody::Question {
                request_id: pending.request_id.clone(),
                tool_call_id: pending.tool_call_id.clone(),
                message: question.message.clone(),
                fields: question.fields.clone(),
                url: question.url.clone(),
            },
            None => AgentEventBody::PermissionRequest {
                request_id: pending.request_id.clone(),
                tool_call_id: pending.tool_call_id.clone(),
                title: pending.title.clone(),
                options: pending.options.clone(),
            },
        };
        lock(&self.state).pending.push(pending);
        self.append(body);
        self.set_status(AgentStatus::WaitingApproval);
    }

    /// Notes that a request was answered, or that nobody will answer it.
    pub(in crate::agent) fn resolve(&self, pending: &PendingPermission, answer: Option<Answer>) {
        let request_id = pending.request_id.clone();
        self.append(if pending.question.is_some() {
            let (action, answers) = match answer {
                Some(Answer::Question(action, answers)) => (action, answers),
                _ => (AgentAnswer::Cancel, Vec::new()),
            };
            AgentEventBody::QuestionAnswered {
                request_id,
                action,
                answers,
            }
        } else {
            let option_id = match answer {
                Some(Answer::Option(id)) => Some(id),
                _ => None,
            };
            AgentEventBody::PermissionResolved {
                request_id,
                option_id,
            }
        });
        if !self.cancel.load(Ordering::SeqCst) && self.busy.load(Ordering::SeqCst) {
            self.set_status(if self.info().permission_request.is_some() {
                AgentStatus::WaitingApproval
            } else {
                AgentStatus::Running
            });
        }
    }

    /// Tells the agent. `content` is what an accepted form sends.
    pub(in crate::agent) fn answer_permission(
        &self,
        pending: &PendingPermission,
        answer: Option<&Answer>,
        content: Option<Value>,
    ) -> Result<()> {
        if let (Some(Answer::Option(id)), Some(call)) = (answer, &pending.tool_call_id)
            && crate::agent::option_allows(Some(id), &pending.options)
        {
            lock(&self.state).review.reread(&self.root, call);
        }
        match pending.reply {
            PermissionReply::Claude => jsonl::answer_claude(self, pending, answer),
            _ => acp::answer(self, pending, answer, content),
        }
    }

    pub(in crate::agent) fn clear_pending_permissions(&self) {
        while let Some(pending) = self.take_any_permission() {
            self.resolve(&pending, None);
        }
    }

    pub(in crate::agent) fn take_permission(
        &self,
        request_id: &str,
        option_id: Option<&str>,
    ) -> Result<PendingPermission> {
        let mut state = lock(&self.state);
        let index = state
            .pending
            .iter()
            .position(|pending| pending.request_id == request_id)
            .with_context(|| format!("no pending permission request {request_id}"))?;
        if let Some(option) = option_id {
            ensure!(
                state.pending[index]
                    .options
                    .iter()
                    .any(|candidate| candidate.id == option),
                "unknown permission option {option}"
            );
        }
        let pending = state.pending.remove(index);
        if state.info.permission_request.as_deref() == Some(request_id) {
            state.info.permission_request =
                state.pending.first().map(|item| item.request_id.clone());
        }
        Ok(pending)
    }

    /// Takes the requests that `which` names out of the waiting ones.
    pub(in crate::agent) fn withdraw(
        &self,
        which: impl Fn(&PendingPermission) -> bool,
    ) -> Vec<PendingPermission> {
        let mut state = lock(&self.state);
        let (taken, left) = std::mem::take(&mut state.pending)
            .into_iter()
            .partition(|pending| which(pending));
        state.pending = left;
        taken
    }

    pub(in crate::agent) fn take_any_permission(&self) -> Option<PendingPermission> {
        let mut state = lock(&self.state);
        if state.pending.is_empty() {
            None
        } else {
            Some(state.pending.remove(0))
        }
    }
}
