//! What SSH asks the user on the way to a host; see `outpost::ask`.

use nsh_core::prelude::*;
use outpost::ask;
use std::time::Duration;

/// The longest that `next` waits.
const WAIT_LIMIT: Duration = Duration::from_secs(30);

/// The questions that SSH waits on in this window.
#[module]
pub struct SshQuestions;

#[module]
impl SshQuestions {
    /// Makes SSH ask this window, which then has to call `next`. Without it, or
    /// where it answers false, SSH fails where it would ask.
    pub fn start() -> bool {
        ask::in_window()
    }

    /// The first question that waits, as JSON, once that is another one than
    /// `shown` (0 for none). Nothing when none came in time.
    pub async fn next(shown: u64) -> Option<String> {
        blocking(move || ask::next(shown, WAIT_LIMIT)).await.ok().flatten().map(|question| question.json().to_string())
    }

    /// Answers a question; without an answer the connection is given up.
    pub fn answer(id: u64, answer: Option<String>) {
        ask::answer(id, answer);
    }
}
