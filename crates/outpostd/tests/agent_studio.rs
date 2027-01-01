//! Sessions with an agent that offers all that ACP has: options, commands,
//! questions, a queue, a sign-in and changes to keep or undo.

#![cfg(unix)]

mod support;

use outpost_protocol::{
    AgentAnswer, AgentAttachment, AgentAttachmentKind, AgentEvent, AgentEventBody, AgentMessage,
    AgentOptionRole, AgentReply, AgentRequest, AgentSessionInfo, AgentState, AgentStatus, Request,
    Response,
};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, StdioDaemon};

const WAIT: Duration = Duration::from_secs(10);

struct Studio {
    client: StdioDaemon,
    daemon: Daemon,
    workspace: PathBuf,
}

impl Studio {
    fn new(more: &[&str]) -> Self {
        let temp = support::folder();
        let mut args = vec!["--agent-mock", "acp", "--studio", "--load"];
        args.extend(more);
        let daemon = Daemon::start_with_config(
            temp,
            json!({"agents": [
                {"name": "Mock", "command": env!("CARGO_BIN_EXE_outpostd"), "args": args, "backend": "acp"},
                {"name": "Plain", "command": env!("CARGO_BIN_EXE_outpostd"), "args": ["--agent-mock", "cursor"], "backend": "cursor", "models": ["one"]},
                {"name": "Absent", "command": "gemini-that-is-not-here"}
            ]}),
        );
        let workspace = daemon.workspace();
        fs::write(workspace.join("README.md"), "# Demo\n\nAn intro.\n").unwrap();
        let mut client = daemon.stdio();
        client.open(&workspace);
        client.trust();
        Self {
            client,
            daemon,
            workspace,
        }
    }

    fn ask(&mut self, request: AgentRequest) -> AgentReply {
        match self.client.request(Request::Agent { request }) {
            Response::Agent { reply } => reply,
            other => panic!("the request failed: {other:?}"),
        }
    }

    fn refused(&mut self, request: AgentRequest) -> String {
        match self.client.request(Request::Agent { request }) {
            Response::Error { message } => message,
            other => panic!("expected an error, got {other:?}"),
        }
    }

    fn session(&mut self, request: AgentRequest) -> AgentSessionInfo {
        match self.ask(request) {
            AgentReply::Session { session } => *session,
            other => panic!("expected a session, got {other:?}"),
        }
    }

    fn start(&mut self, text: &str) -> AgentSessionInfo {
        self.session(AgentRequest::Start {
            agent: "Mock".into(),
            prepared: None,
            model: None,
            cwd: None,
            message: message(text),
        })
    }

    fn send(&mut self, id: &str, text: &str, now: bool) -> AgentSessionInfo {
        self.session(AgentRequest::Send {
            id: id.into(),
            message: message(text),
            now,
        })
    }

    fn attached(&mut self, id: &str, after: u64) -> (AgentSessionInfo, Vec<AgentEvent>) {
        match self.client.request(Request::AgentAttach { id: id.into(), after }) {
            Response::AgentAttached { session, events } => (session, events),
            other => panic!("attach failed: {other:?}"),
        }
    }

    fn until(
        &mut self,
        id: &str,
        ready: impl Fn(&AgentSessionInfo, &[AgentEvent]) -> bool,
    ) -> (AgentSessionInfo, Vec<AgentEvent>) {
        let deadline = Instant::now() + WAIT;
        loop {
            let (session, events) = self.attached(id, 0);
            if ready(&session, &events) {
                return (session, events);
            }
            assert!(Instant::now() < deadline, "timed out: {session:?}\n{events:?}");
            thread::sleep(Duration::from_millis(15));
        }
    }

    fn idle(&mut self, id: &str) -> (AgentSessionInfo, Vec<AgentEvent>) {
        self.until(id, |session, _| session.status == AgentStatus::Idle)
    }

    /// Allows what the agent asks until its turn ends.
    fn allow_all(&mut self, id: &str) -> (AgentSessionInfo, Vec<AgentEvent>) {
        loop {
            let (session, events) = self.until(id, |session, _| {
                session.status == AgentStatus::Idle || session.permission_request.is_some()
            });
            let Some(request_id) = session.permission_request.clone() else {
                return (session, events);
            };
            self.client.request(Request::AgentPermission {
                id: id.into(),
                request_id,
                option_id: Some("allow-once".into()),
            });
        }
    }

    fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.workspace.join(path)).ok()
    }
}

fn message(text: &str) -> AgentMessage {
    AgentMessage {
        text: text.into(),
        attachments: Vec::new(),
    }
}

fn said(events: &[AgentEvent]) -> String {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::AssistantText { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn asked(events: &[AgentEvent]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::UserMessage { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn value(session: &AgentSessionInfo, role: AgentOptionRole) -> &str {
    let option = session.live.options.iter().find(|option| option.role == role);
    &option.unwrap().value
}

#[test]
fn a_prepared_session_has_its_choices_before_the_first_message() {
    let mut studio = Studio::new(&[]);
    let prepare = AgentRequest::Prepare {
        agent: "Mock".into(),
        cwd: None,
    };
    let draft = studio.session(prepare.clone());
    let (draft, _) = studio.idle(&draft.id);
    assert_eq!(studio.session(prepare.clone()).id, draft.id);
    assert_eq!(draft.live.options.len(), 4);
    assert!(draft.live.images);
    studio.until(&draft.id, |session, _| session.live.commands.len() == 3);
    let listed = studio.client.request(Request::AgentList);
    assert_eq!(listed, Response::AgentList { sessions: Vec::new() });

    for (option, value) in [("mode", "plan"), ("model", "deep")] {
        studio.session(AgentRequest::Choose {
            id: draft.id.clone(),
            option: option.into(),
            value: value.into(),
        });
    }
    let started = studio.session(AgentRequest::Start {
        agent: "Mock".into(),
        prepared: Some(draft.id.clone()),
        model: None,
        cwd: None,
        message: message("hello"),
    });
    assert_eq!(started.id, draft.id);
    let (session, events) = studio.idle(&draft.id);
    assert!(said(&events).contains("In plan mode: hello"), "{events:?}");
    assert_eq!(session.title, "Mock work on hello");
    assert_eq!(session.live.usage.as_ref().unwrap().used, 18_000);
    assert!(matches!(
        studio.client.request(Request::AgentList),
        Response::AgentList { sessions } if sessions.len() == 1
    ));

    // The next session keeps the model and not the mode.
    let next = studio.session(prepare);
    assert_ne!(next.id, draft.id);
    let (next, _) = studio.idle(&next.id);
    assert_eq!(value(&next, AgentOptionRole::Model), "deep");
    assert_eq!(value(&next, AgentOptionRole::Mode), "agent");
}

#[test]
fn a_refused_choice_goes_back_and_says_why() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("hello").id;
    studio.idle(&id);
    let choose = |option: &str, value: &str| AgentRequest::Choose {
        id: id.clone(),
        option: option.into(),
        value: value.into(),
    };
    assert!(studio.refused(choose("mode", "nothing")).contains("can't be"));
    studio.session(choose("mode", "autopilot"));
    studio.session(choose("model", "deep"));
    let (session, _) = studio.until(&id, |_, events| {
        events.iter().any(|event| matches!(&event.body,
            AgentEventBody::Notice { text, warning: true } if text.contains("does not work")))
    });
    assert_eq!(value(&session, AgentOptionRole::Model), "swift");
    assert_eq!(value(&session, AgentOptionRole::Mode), "autopilot");

    // A new process gets the session's own choices again.
    studio.client.request(Request::DaemonStop);
    studio.daemon.restart();
    studio.client = studio.daemon.stdio();
    let workspace = studio.workspace.clone();
    studio.client.open(&workspace);
    studio.send(&id, "again", false);
    let (_, events) = studio.until(&id, |session, events| {
        session.status == AgentStatus::Idle && asked(events).len() == 2
    });
    assert!(said(&events).contains("In agent mode: hello"));
}

#[test]
fn questions_are_forms_with_checked_answers() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("ask me").id;
    let waiting = |session: &AgentSessionInfo, _: &[AgentEvent]| {
        session.status == AgentStatus::WaitingApproval && session.permission_request.is_some()
    };
    let (first, events) = studio.until(&id, waiting);
    let request_id = first.permission_request.unwrap();
    assert!(events.iter().any(|event| matches!(&event.body,
        AgentEventBody::Question { message, fields, .. }
            if message.contains("color") && fields[0].choices.len() == 2)));
    // The bar over the window can answer a small one.
    let Response::Prompts { prompts } = studio.client.request(Request::PromptList) else {
        panic!("no prompts");
    };
    assert_eq!(prompts[0].options[1].name, "Green");
    studio.client.request(Request::AgentPermission {
        id: id.clone(),
        request_id: request_id.clone(),
        option_id: Some("green".into()),
    });
    let (second, _) = studio.until(&id, |session, _| {
        session.permission_request.as_ref().is_some_and(|next| *next != request_id)
    });
    let answer = |content: Value| AgentRequest::Answer {
        id: id.clone(),
        request_id: second.permission_request.clone().unwrap(),
        action: AgentAnswer::Accept,
        content,
    };
    assert!(studio.refused(answer(json!({"pages": ["Home"]}))).contains("needs an answer"));
    studio.session(answer(json!({"name": "Save", "pages": ["Home", "Help"], "large": true})));
    let (_, events) = studio.idle(&id);
    assert!(said(&events).contains("green it is."));
    assert!(events.iter().any(|event| matches!(&event.body,
        AgentEventBody::QuestionAnswered { action: AgentAnswer::Accept, answers, .. }
            if answers.len() == 3 && answers[0].title == "Its name" && answers[1].answer == "Home, Help")));
}

#[test]
fn messages_wait_their_turn_and_one_can_jump_ahead() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("slow work").id;
    studio.until(&id, |session, _| session.status == AgentStatus::Running);
    assert_eq!(studio.send(&id, "second", false).live.queue.len(), 1);
    assert_eq!(studio.send(&id, "third", false).live.queue.len(), 2);
    let taken = studio.ask(AgentRequest::Unqueue { id: id.clone(), index: 1 });
    assert_eq!(taken, AgentReply::Message { message: message("third") });
    studio.send(&id, "first of all", true);
    let (session, events) = studio.until(&id, |session, events| {
        session.status == AgentStatus::Idle && asked(events).len() == 3
    });
    assert_eq!(asked(&events), ["slow work", "first of all", "second"]);
    assert!(session.live.queue.is_empty());
    assert!(said(&events).contains("first of all") && said(&events).contains("second"));
}

#[test]
fn a_failed_turn_can_be_sent_again() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("fail once").id;
    let (session, _) = studio.until(&id, |session, _| session.status == AgentStatus::Error);
    assert!(session.error.unwrap().contains("overloaded"));
    studio.session(AgentRequest::Retry { id: id.clone() });
    // The agent is still the same one, whose second turn goes well.
    let (_, events) = studio.idle(&id);
    assert_eq!(asked(&events), ["fail once"]);
    assert!(said(&events).contains("fail once"));
}

#[test]
fn a_locked_agent_signs_in_through_a_terminal_or_by_itself() {
    let lock = tempfile::tempdir().unwrap();
    let file = lock.path().join("signed-in");
    let mut studio = Studio::new(&["--locked", file.to_str().unwrap()]);
    let id = studio.start("hello there").id;
    let (session, events) = studio.until(&id, |session, _| session.status == AgentStatus::Error);
    let sign_in = session.live.sign_in.unwrap();
    assert_eq!(sign_in.methods.len(), 2);
    assert_eq!(asked(&events), ["hello there"]);

    let reply = studio.ask(AgentRequest::SignIn {
        id: id.clone(),
        method: "terminal".into(),
    });
    assert!(matches!(reply, AgentReply::Terminal { .. }));
    // Once the terminal is done, the message goes out by itself.
    let (session, events) = studio.idle(&id);
    assert!(session.live.sign_in.is_none());
    assert_eq!(asked(&events), ["hello there"]);
    assert!(said(&events).contains("hello there"));

    assert!(session.live.sign_out);
    studio.ask(AgentRequest::SignOut { id: id.clone() });
    studio.until(&id, |session, _| session.live.sign_in.is_some());
    assert!(!file.exists());
    studio.ask(AgentRequest::SignIn {
        id: id.clone(),
        method: "browser".into(),
    });
    let (session, _) = studio.idle(&id);
    assert!(file.exists() && session.live.sign_in.is_none());
}

#[test]
fn changes_are_reviewed_kept_undone_and_restored() {
    let mut studio = Studio::new(&[]);
    let first = studio.start("edit the files");
    let id = first.id;
    let (_, events) = studio.allow_all(&id);
    assert_eq!(studio.read("README.md").unwrap(), "# Demo, by the mock agent\n\nAn intro.\n");
    // The transcript shows what the call did to the file itself.
    assert!(events.iter().any(|event| matches!(&event.body,
        AgentEventBody::ToolCall { id, diff: Some(diff), ended_ms: Some(_), .. }
            if id == "edit-1" && diff.contains("@@ -1,3 +1,3 @@\n-# Demo\n+# Demo, by"))), "{events:?}");

    let review = |studio: &mut Studio| match studio.ask(AgentRequest::Review { id: id.clone() }) {
        AgentReply::Review { files } => files,
        other => panic!("expected a review, got {other:?}"),
    };
    let files = review(&mut studio);
    let paths: Vec<_> = files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(paths, ["README.md", "notes.md"]);

    let settle = |keep, path: Option<&str>, hunk: Option<&str>| AgentRequest::Settle {
        id: id.clone(),
        keep,
        path: path.map(str::to_owned),
        hunk: hunk.map(str::to_owned),
    };
    studio.ask(settle(true, Some("notes.md"), None));
    studio.ask(settle(false, Some("README.md"), Some(&files[0].hunks[0].id)));
    assert!(review(&mut studio).is_empty());
    assert_eq!(studio.read("README.md").unwrap(), "# Demo\n\nAn intro.\n");
    assert!(studio.read("notes.md").is_some());

    // The whole turn goes back, the kept file too.
    studio.send(&id, "edit again", false);
    let (_, events) = studio.until(&id, |_, events| asked(events).len() == 2);
    let seq = events
        .iter()
        .find(|event| matches!(&event.body, AgentEventBody::UserMessage { text, .. } if text == "edit again"))
        .unwrap()
        .seq;
    studio.allow_all(&id);
    let restore = |check| AgentRequest::Restore { id: id.clone(), seq, check };
    let changed = AgentReply::Restored {
        files: vec!["README.md".into()],
        skipped: Vec::new(),
    };
    assert_eq!(studio.ask(restore(true)), changed);
    assert!(studio.read("README.md").unwrap().contains("mock agent"));
    assert_eq!(studio.ask(restore(false)), changed);
    assert_eq!(studio.read("README.md").unwrap(), "# Demo\n\nAn intro.\n");
}

#[test]
fn a_long_answer_comes_in_few_events() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("stream").id;
    let (_, events) = studio.idle(&id);
    assert!(events.len() < 60, "{} events", events.len());
    let words = said(&events);
    assert!(words.len() > 15_000 && !words.contains("limit"));
    let calls: Vec<_> = events
        .iter()
        .filter_map(|event| match &event.body {
            AgentEventBody::ToolCall { output, .. } => Some(output.is_some()),
            _ => None,
        })
        .collect();
    assert_eq!(calls, [false, true], "the first place and the newest snapshot");
}

#[test]
fn another_agent_takes_the_conversation_over() {
    let mut studio = Studio::new(&[]);
    let id = studio.start("remember the boat").id;
    studio.idle(&id);
    let copy = studio.session(AgentRequest::HandOver {
        id: id.clone(),
        agent: "Plain".into(),
    });
    assert_eq!((copy.agent.as_str(), copy.forked_from.as_ref()), ("Plain", Some(&id)));
    assert_eq!(value(&copy, AgentOptionRole::Model), "");
    let (_, events) = studio.attached(&copy.id, 0);
    assert_eq!(asked(&events), ["remember the boat"]);
    studio.send(&copy.id, "go on", false);
    let (_, events) = studio.idle(&copy.id);
    assert!(said(&events).ends_with("Hello"), "{events:?}");

    let renamed = studio.session(AgentRequest::Rename {
        id: id.clone(),
        title: "Boats".into(),
    });
    assert_eq!(renamed.title, "Boats");
    studio.send(&id, "more", false);
    let (session, _) = studio.until(&id, |session, events| {
        session.status == AgentStatus::Idle && asked(events).len() == 2
    });
    assert_eq!(session.title, "Boats");
}

#[test]
fn attachments_reach_the_agent_and_stay_out_of_the_transcript() {
    let mut studio = Studio::new(&[]);
    let attach = |kind, name: &str, path: Option<&str>, text: Option<&str>| AgentAttachment {
        kind,
        name: name.into(),
        path: path.map(str::to_owned),
        text: text.map(str::to_owned),
    };
    let started = studio.session(AgentRequest::Start {
        agent: "Mock".into(),
        prepared: None,
        model: None,
        cwd: None,
        message: AgentMessage {
            text: "look".into(),
            attachments: vec![
                attach(AgentAttachmentKind::File, "README.md", Some("README.md"), None),
                attach(AgentAttachmentKind::Selection, "README.md, line 1", Some("README.md"), Some("# Demo")),
            ],
        },
    });
    let (_, events) = studio.idle(&started.id);
    assert!(said(&events).contains("Attached: resource_link, resource"), "{events:?}");
    let kept = events.iter().find_map(|event| match &event.body {
        AgentEventBody::UserMessage { attachments, .. } => Some(attachments.clone()),
        _ => None,
    });
    let kept = kept.unwrap();
    assert_eq!(kept.len(), 2);
    assert!(kept.iter().all(|attachment| attachment.text.is_none()));
}

#[test]
fn the_catalog_says_which_agents_can_run() {
    let mut studio = Studio::new(&[]);
    let AgentReply::Catalog { agents } = studio.ask(AgentRequest::Catalog) else {
        panic!("no catalog");
    };
    let states: Vec<_> = agents.iter().map(|agent| (agent.name.as_str(), agent.state)).collect();
    assert_eq!(
        states,
        [
            ("Mock", AgentState::Ready),
            ("Plain", AgentState::Ready),
            ("Absent", AgentState::Missing)
        ]
    );
    let refused = studio.refused(AgentRequest::Install { agent: "Absent".into() });
    assert!(refused.contains("can't install"), "{refused}");
}
