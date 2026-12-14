//! Shared queue of CLI commands for open outpost windows.

use anyhow::{Context, Result, ensure};
use outpost_protocol::{ClientCommand, MAX_CLIENT_SHOW_TEXT, QueuedClientCommand};
use std::collections::VecDeque;
use std::time::{Duration, Instant};

const QUEUE_LIMIT: usize = 256;
const CLAIM_WINDOW: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandStatus {
    pub done: bool,
    pub claimed: bool,
    pub result: Option<String>,
}

struct Item {
    id: u64,
    root: Option<String>,
    command: ClientCommand,
    posted_at: Instant,
    claimed_by: Option<u64>,
    claimed_at: Option<Instant>,
    done: bool,
    result: Option<String>,
}

/// In-memory command queue shared by every daemon connection.
pub struct CommandQueue {
    next_id: u64,
    items: VecDeque<Item>,
}

impl CommandQueue {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            items: VecDeque::new(),
        }
    }

    pub fn post(&mut self, root: Option<String>, command: ClientCommand) -> Result<u64> {
        self.post_at(root, command, Instant::now())
    }

    pub fn poll(
        &mut self,
        after: u64,
        connection: u64,
        workspace_root: &str,
    ) -> Vec<QueuedClientCommand> {
        self.poll_at(after, connection, workspace_root, Instant::now())
    }

    pub fn done(&mut self, id: u64, result: Option<String>) -> Result<()> {
        let item = self
            .items
            .iter_mut()
            .find(|item| item.id == id)
            .with_context(|| format!("unknown client command {id}"))?;
        item.done = true;
        item.result = result;
        Ok(())
    }

    pub fn status(&self, id: u64) -> Result<CommandStatus> {
        self.status_at(id)
    }

    fn post_at(
        &mut self,
        root: Option<String>,
        command: ClientCommand,
        now: Instant,
    ) -> Result<u64> {
        if let ClientCommand::ShowBuffer { text, .. } = &command {
            ensure!(
                text.len() <= MAX_CLIENT_SHOW_TEXT,
                "buffer text must be at most 1 MiB"
            );
        }
        if self.items.len() >= QUEUE_LIMIT {
            self.items.pop_front();
        }
        let id = self.next_id;
        self.next_id += 1;
        self.items.push_back(Item {
            id,
            root,
            command,
            posted_at: now,
            claimed_by: None,
            claimed_at: None,
            done: false,
            result: None,
        });
        Ok(id)
    }

    fn poll_at(
        &mut self,
        after: u64,
        connection: u64,
        workspace_root: &str,
        now: Instant,
    ) -> Vec<QueuedClientCommand> {
        let mut commands = Vec::new();
        for item in &mut self.items {
            if item.id <= after || item.done || !root_matches(item.root.as_deref(), workspace_root)
            {
                continue;
            }
            match item.claimed_by {
                Some(owner) if owner == connection => {}
                Some(_) => continue,
                None => {
                    if now.saturating_duration_since(item.posted_at) >= CLAIM_WINDOW {
                        continue;
                    }
                    item.claimed_by = Some(connection);
                    item.claimed_at = Some(now);
                }
            }
            commands.push(QueuedClientCommand {
                id: item.id,
                command: item.command.clone(),
            });
        }
        commands
    }

    fn status_at(&self, id: u64) -> Result<CommandStatus> {
        let item = self
            .items
            .iter()
            .find(|item| item.id == id)
            .with_context(|| format!("unknown client command {id}"))?;
        Ok(CommandStatus {
            done: item.done,
            claimed: is_claimed(item),
            result: item.result.clone(),
        })
    }
}

fn root_matches(command_root: Option<&str>, workspace_root: &str) -> bool {
    match command_root {
        None => true,
        Some(root) => root == workspace_root,
    }
}

/// A claim counts only when a connection took the command within 30 seconds of post.
fn is_claimed(item: &Item) -> bool {
    item.claimed_at.is_some_and(|claimed_at| {
        claimed_at.saturating_duration_since(item.posted_at) < CLAIM_WINDOW
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(path: &str) -> ClientCommand {
        ClientCommand::Open {
            path: path.into(),
            line: Some(3),
            column: None,
            wait: true,
        }
    }

    #[test]
    fn post_poll_done_and_status_follow_one_command() {
        let mut queue = CommandQueue::new();
        let now = Instant::now();
        let id = queue
            .post_at(Some("/ws".into()), open("/ws/src/main.rs"), now)
            .unwrap();
        let waiting = queue.status_at(id).unwrap();
        assert!(!waiting.done);
        assert!(!waiting.claimed);
        assert_eq!(waiting.result, None);

        let commands = queue.poll_at(0, 1, "/ws", now);
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].id, id);
        let claimed = queue.status_at(id).unwrap();
        assert!(claimed.claimed);
        assert!(!claimed.done);

        queue.done(id, Some("saved".into())).unwrap();
        let finished = queue.status_at(id).unwrap();
        assert!(finished.done);
        assert!(finished.claimed);
        assert_eq!(finished.result.as_deref(), Some("saved"));
        assert!(queue.poll_at(0, 1, "/ws", now).is_empty());
    }

    #[test]
    fn poll_filters_by_workspace_root_and_claims_for_one_connection() {
        let mut queue = CommandQueue::new();
        let now = Instant::now();
        let any = queue.post_at(None, open("/tmp/note.txt"), now).unwrap();
        let alpha = queue
            .post_at(
                Some("/alpha".into()),
                ClientCommand::RunAction {
                    action: "save".into(),
                },
                now,
            )
            .unwrap();
        let beta = queue
            .post_at(
                Some("/beta".into()),
                ClientCommand::ShowBuffer {
                    title: "Note".into(),
                    text: "hello".into(),
                },
                now,
            )
            .unwrap();

        let first = queue.poll_at(0, 7, "/alpha", now);
        assert_eq!(
            first.iter().map(|command| command.id).collect::<Vec<_>>(),
            vec![any, alpha]
        );
        let second = queue.poll_at(0, 8, "/beta", now);
        assert_eq!(
            second.iter().map(|command| command.id).collect::<Vec<_>>(),
            vec![beta]
        );
        assert!(queue.poll_at(0, 9, "/alpha", now).is_empty());
        let retry = queue.poll_at(0, 7, "/alpha", now);
        assert_eq!(
            retry.iter().map(|command| command.id).collect::<Vec<_>>(),
            vec![any, alpha]
        );
        assert!(queue.poll_at(alpha, 7, "/alpha", now).is_empty());
    }

    #[test]
    fn commands_not_claimed_within_30_seconds_stay_unclaimed() {
        let mut queue = CommandQueue::new();
        let posted = Instant::now();
        let id = queue.post_at(None, open("/tmp/late.txt"), posted).unwrap();
        let expired = posted + CLAIM_WINDOW;
        assert!(queue.poll_at(0, 1, "/ws", expired).is_empty());
        let status = queue.status_at(id).unwrap();
        assert!(!status.claimed);
        assert!(!status.done);

        let fresh = queue.post_at(None, open("/tmp/soon.txt"), posted).unwrap();
        let commands = queue.poll_at(id, 1, "/ws", posted + Duration::from_secs(29));
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].id, fresh);
        assert!(queue.status_at(fresh).unwrap().claimed);
    }

    #[test]
    fn queue_keeps_the_last_256_commands() {
        let mut queue = CommandQueue::new();
        let now = Instant::now();
        let first = queue.post_at(None, open("/first"), now).unwrap();
        for index in 1..QUEUE_LIMIT {
            queue
                .post_at(Some("/keep".into()), open(&format!("/file-{index}")), now)
                .unwrap();
        }
        let newest = queue.post_at(None, open("/newest"), now).unwrap();
        assert!(queue.status_at(first).is_err());
        assert!(queue.status_at(newest).is_ok());
        let commands = queue.poll_at(0, 1, "/other", now);
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0].id, newest);
    }

    #[test]
    fn show_buffer_text_above_1_mib_is_rejected() {
        let mut queue = CommandQueue::new();
        let error = queue
            .post(
                None,
                ClientCommand::ShowBuffer {
                    title: "Big".into(),
                    text: "x".repeat(MAX_CLIENT_SHOW_TEXT + 1),
                },
            )
            .unwrap_err();
        assert!(error.to_string().contains("1 MiB"));
        assert!(queue.status(1).is_err());
    }

    #[test]
    fn done_and_status_reject_an_unknown_id() {
        let queue = CommandQueue::new();
        let missing = queue.status(4).unwrap_err();
        assert!(missing.to_string().contains("unknown client command"));
        let mut queue = CommandQueue::new();
        let error = queue.done(4, None).unwrap_err();
        assert!(error.to_string().contains("unknown client command"));
    }
}
