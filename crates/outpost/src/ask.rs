//! What OpenSSH asks on the way to a host: whether a new host's key is right,
//! a password, a key's passphrase. OpenSSH starts the program in `SSH_ASKPASS`
//! for each question. That is outpost itself: it hands the question to the
//! window that started OpenSSH, through a socket in the private runtime
//! folder, and prints what the user answers there.
//!
//! Each connection is an `ssh` of its own, so the window keeps a password or
//! passphrase for the next ones, in its memory only and until it closes.

use outpost_protocol::local::{Listener, Stream, background, runtime_dir};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::env;
use std::ffi::OsStr;
use std::fs;
use std::io::{self, BufRead as _, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

/// Where the window listens, for the program that OpenSSH starts.
const SOCKET: &str = "OUTPOST_ASKPASS";
/// Which `ssh` asks, and for which host.
const LAUNCH: &str = "OUTPOST_ASKPASS_LAUNCH";
const HOST: &str = "OUTPOST_ASKPASS_HOST";
/// The program that asks, for a window whose own program can't.
pub const PROGRAM: &str = "OUTPOST_ASKPASS_PROGRAM";
/// The question or the answer is one line of JSON, at most this long.
const LINE_LIMIT: u64 = 64 * 1024;

/// A question that the window shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub id: u64,
    pub host: String,
    pub about: About,
    /// Whether the answer to the same question was wrong a moment ago.
    pub again: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum About {
    /// OpenSSH has never seen this host's key.
    NewHost { name: String, key: String, fingerprint: String },
    Password { login: String },
    Passphrase { key: String },
    /// Anything else, such as a one-time code, in OpenSSH's or the host's words.
    Other { text: String },
}

impl About {
    fn read(prompt: &str) -> Self {
        let prompt = prompt.trim();
        if prompt.contains("(yes/no") {
            let quoted = |text: &str| Some(text.split_once('\'')?.1.split_once('\'')?.0.to_owned());
            let line = prompt.lines().find(|line| line.contains("fingerprint")).unwrap_or_default();
            return Self::NewHost {
                name: quoted(prompt).unwrap_or_default(),
                key: line.split_whitespace().next().unwrap_or_default().to_owned(),
                fingerprint: line
                    .split_whitespace()
                    .find(|word| word.starts_with("SHA256:") || word.starts_with("MD5:"))
                    .unwrap_or_default()
                    .trim_end_matches('.')
                    .to_owned(),
            };
        }
        if let Some(login) = prompt.strip_suffix("'s password:") {
            return Self::Password { login: login.to_owned() };
        }
        // What the host's own login asks, as `(user@host) Password:`.
        if let Some((login, "Password:" | "password:")) = prompt.strip_prefix('(').and_then(|rest| rest.split_once(") ")) {
            return Self::Password { login: login.to_owned() };
        }
        if let Some(key) = prompt.strip_prefix("Enter passphrase for ") {
            let key = key.strip_prefix("key ").unwrap_or(key).trim_end_matches(':').trim_matches('\'');
            return Self::Passphrase { key: key.to_owned() };
        }
        Self::Other { text: prompt.to_owned() }
    }

    /// Whether the next connection may get the same answer.
    fn lasts(&self) -> bool {
        matches!(self, Self::Password { .. } | Self::Passphrase { .. })
    }
}

impl Question {
    /// What the window's app reads.
    pub fn json(&self) -> Value {
        let mut value = match &self.about {
            About::NewHost { name, key, fingerprint } => json!({"kind": "host", "name": name, "key": key, "fingerprint": fingerprint}),
            About::Password { login } => json!({"kind": "password", "name": login}),
            About::Passphrase { key } => json!({"kind": "passphrase", "name": key}),
            About::Other { text } => json!({"kind": "other", "name": text}),
        };
        value["id"] = self.id.into();
        value["host"] = self.host.as_str().into();
        value["again"] = self.again.into();
        value
    }
}

/// Which `ssh` asked what, in its own words.
type Asked = (u64, String);

#[derive(Default)]
struct Desk {
    last: u64,
    waiting: VecDeque<Question>,
    /// Answers that nobody has fetched yet; `None` is a refusal.
    answered: BTreeMap<u64, Option<String>>,
    /// Passwords and passphrases, by host and OpenSSH's words.
    kept: BTreeMap<(String, String), String>,
    asked: BTreeMap<Asked, u32>,
    /// The `ssh` programs whose question the user refused.
    refused: BTreeSet<u64>,
    /// The hosts whose last connection ended with that.
    canceled: BTreeSet<String>,
}

#[derive(Default)]
struct Office {
    desk: Mutex<Desk>,
    changed: Condvar,
}

impl Office {
    fn desk(&self) -> MutexGuard<'_, Desk> {
        self.desk.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn wait<'a>(&self, desk: MutexGuard<'a, Desk>, limit: Duration) -> MutexGuard<'a, Desk> {
        self.changed.wait_timeout(desk, limit).unwrap_or_else(|poisoned| poisoned.into_inner()).0
    }

    /// The answer to what the `ssh` numbered `launch` asks, once there is one.
    /// `None` when the user doesn't want to connect.
    fn ask(&self, launch: u64, host: &str, prompt: &str) -> Option<String> {
        let about = About::read(prompt);
        let words = (host.to_owned(), prompt.to_owned());
        let mut desk = self.desk();
        if desk.refused.contains(&launch) {
            return None;
        }
        // OpenSSH asks the same again when the answer was wrong. But a jump host
        // has an `ssh` of its own, which asks for the same key's passphrase.
        let times = desk.asked.entry((launch, prompt.to_owned())).or_default();
        *times += 1;
        let again = *times > if matches!(about, About::Passphrase { .. }) { 2 } else { 1 };
        if again {
            desk.kept.remove(&words);
        }
        let mut mine = None;
        // Another connection to the host may be asking this already.
        let mut theirs = false;
        loop {
            if let Some(answer) = desk.kept.get(&words).cloned() {
                desk.waiting.retain(|question| Some(question.id) != mine);
                return Some(answer);
            }
            if let Some(answer) = mine.and_then(|id| desk.answered.remove(&id)) {
                match &answer {
                    Some(answer) if about.lasts() => {
                        desk.kept.insert(words, answer.clone());
                    }
                    Some(_) => {}
                    None => {
                        desk.refused.insert(launch);
                        desk.canceled.insert(host.to_owned());
                    }
                }
                self.changed.notify_all();
                return answer;
            }
            if mine.is_none() {
                if theirs && desk.canceled.contains(host) {
                    desk.refused.insert(launch);
                    return None;
                }
                theirs = desk.waiting.iter().any(|other| other.host == host && other.about == about);
                if !theirs {
                    desk.last += 1;
                    let question = Question { id: desk.last, host: host.to_owned(), about: about.clone(), again };
                    mine = Some(question.id);
                    desk.waiting.push_back(question);
                    self.changed.notify_all();
                }
            }
            desk = self.wait(desk, Duration::from_secs(60));
        }
    }

    fn next(&self, shown: u64, limit: Duration) -> Option<Question> {
        let deadline = Instant::now() + limit;
        let mut desk = self.desk();
        loop {
            let first = desk.waiting.front().cloned();
            let left = deadline.saturating_duration_since(Instant::now());
            if first.as_ref().map_or(0, |question| question.id) != shown || left.is_zero() {
                return first;
            }
            desk = self.wait(desk, left);
        }
    }

    fn answer(&self, id: u64, answer: Option<String>) {
        let mut desk = self.desk();
        if let Some(at) = desk.waiting.iter().position(|question| question.id == id) {
            desk.waiting.remove(at);
            desk.answered.insert(id, answer);
            self.changed.notify_all();
        }
    }
}

static OFFICE: OnceLock<Office> = OnceLock::new();
static LAUNCHES: AtomicU64 = AtomicU64::new(0);

fn office() -> &'static Office {
    OFFICE.get_or_init(Office::default)
}

/// The first question that waits, once that is another one than `shown` (0 for
/// none) or `limit` has passed.
pub fn next(shown: u64, limit: Duration) -> Option<Question> {
    office().next(shown, limit)
}

/// Answers the question `id`; `None` gives the connection up. A new host's
/// answer is `yes`.
pub fn answer(id: u64, answer: Option<String>) {
    office().answer(id, answer);
}

/// Whether a question waits for the user, so that no one else gives up.
pub fn waiting() -> bool {
    !office().desk().waiting.is_empty()
}

/// Whether the user gave up the last connection to `host`. Says so once.
pub(crate) fn canceled(host: &str) -> bool {
    office().desk().canceled.remove(host)
}

/// Forgets the answers for `host`, which it did not take.
pub(crate) fn forget(host: &str) {
    office().desk().kept.retain(|(of, _), _| of != host);
}

/// Who answers OpenSSH.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Way {
    /// Nobody: it fails where it would ask.
    Nobody,
    /// The terminal that this program runs in; OpenSSH asks there itself.
    Terminal,
    Window,
}

static TERMINAL: AtomicBool = AtomicBool::new(false);
static WINDOW: OnceLock<Option<Asker>> = OnceLock::new();

struct Asker {
    program: PathBuf,
    socket: PathBuf,
}

/// Lets OpenSSH ask in the terminal of this program.
pub fn in_terminal() {
    TERMINAL.store(true, Ordering::Relaxed);
}

/// Shows OpenSSH's questions in this window, which calls `next` and `answer`.
/// Returns whether that works here.
pub fn in_window() -> bool {
    WINDOW.get_or_init(|| {
        let program = env::var_os(PROGRAM).map(PathBuf::from).or_else(asking_program)?;
        let socket = listen().inspect_err(|error| eprintln!("outpost can't show what SSH asks: {error}")).ok()?;
        Some(Asker { program, socket })
    })
    .is_some()
}

/// The program of this copy of outpost that `helper` runs in: the window's own
/// on Windows, and the command line that came with it elsewhere.
fn asking_program() -> Option<PathBuf> {
    let program = crate::desktop::this_program().ok()?;
    if cfg!(windows) { Some(program) } else { crate::desktop::program_of(&program) }
}

fn listen() -> io::Result<PathBuf> {
    let folder = runtime_dir()?;
    // Windows that ended without a word leave theirs behind.
    for entry in fs::read_dir(&folder)?.flatten() {
        let name = entry.file_name();
        if name.to_str().is_some_and(|name| name.starts_with("ask-")) && Stream::connect(entry.path()).is_err() {
            let _ = fs::remove_file(entry.path());
        }
    }
    let socket = folder.join(format!("ask-{}.sock", std::process::id()));
    let _ = fs::remove_file(&socket);
    let listener = Listener::bind(&socket)?;
    thread::Builder::new().name("ssh-questions".into()).spawn(move || {
        while let Ok((stream, _)) = listener.accept() {
            thread::spawn(move || {
                let _ = serve(stream);
            });
        }
    })?;
    Ok(socket)
}

fn read_line(stream: &Stream) -> io::Result<Value> {
    let mut line = String::new();
    BufReader::new(io::Read::take(stream, LINE_LIMIT)).read_line(&mut line)?;
    Ok(serde_json::from_str(&line)?)
}

fn write_line(mut stream: &Stream, value: &Value) -> io::Result<()> {
    stream.write_all(format!("{value}\n").as_bytes())
}

fn serve(stream: Stream) -> io::Result<()> {
    let question = read_line(&stream)?;
    let text = |name: &str| question[name].as_str().unwrap_or_default();
    let answer = office().ask(question["launch"].as_u64().unwrap_or_default(), text("host"), text("prompt"));
    write_line(&stream, &json!({ "answer": answer }))
}

/// `program`, which is `ssh` or `scp`, set up to ask about `host` where the
/// user can answer.
pub(crate) fn openssh(program: &str, host: &str) -> Command {
    let window = WINDOW.get().and_then(Option::as_ref);
    let way = match window {
        Some(_) if asks_programs() => Way::Window,
        None if TERMINAL.load(Ordering::Relaxed) => Way::Terminal,
        _ => Way::Nobody,
    };
    let mut command = background(program);
    if way == Way::Nobody {
        command.args(["-o", "BatchMode=yes"]);
    }
    command.args(["-o", "ConnectTimeout=10"]);
    if let Some(asker) = window.filter(|_| way == Way::Window) {
        office().desk().canceled.remove(host);
        command
            .env("SSH_ASKPASS", &asker.program)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env(SOCKET, &asker.socket)
            .env(LAUNCH, (LAUNCHES.fetch_add(1, Ordering::Relaxed) + 1).to_string())
            .env(HOST, host);
        // Without it OpenSSH before 8.4 thinks that no program can show a question.
        if cfg!(windows) && env::var_os("DISPLAY").is_none() {
            command.env("DISPLAY", "outpost");
        }
    }
    command
}

/// Whether this computer's OpenSSH asks a program although it could ask in a
/// terminal: since 8.4, and on Windows, where no terminal is near, before that.
fn asks_programs() -> bool {
    static ASKS: OnceLock<bool> = OnceLock::new();
    let first = if cfg!(windows) { (8, 1) } else { (8, 4) };
    *ASKS.get_or_init(|| {
        background("ssh")
            .arg("-V")
            .output()
            .is_ok_and(|told| version(&String::from_utf8_lossy(&told.stderr)).is_some_and(|version| version >= first))
    })
}

/// The version in `OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2`.
fn version(told: &str) -> Option<(u32, u32)> {
    let name = told.split_whitespace().next()?.strip_prefix("OpenSSH_")?;
    let (major, rest) = name.rsplit('_').next()?.split_once('.')?;
    let minor: String = rest.chars().take_while(char::is_ascii_digit).collect();
    Some((major.parse().ok()?, minor.parse().ok()?))
}

/// What this program does when OpenSSH started it to ask something. `None` when
/// something else started it.
pub fn helper() -> Option<ExitCode> {
    let socket = env::var_os(SOCKET)?;
    let prompt = env::args().nth(1)?;
    // Only that a security key waits for a touch, which it shows itself.
    if env::var("SSH_ASKPASS_PROMPT").is_ok_and(|kind| kind == "none") {
        return Some(ExitCode::SUCCESS);
    }
    let answer = put(&socket, &prompt).unwrap_or_else(|error| {
        eprintln!("outpost: {error}");
        None
    });
    Some(match answer {
        Some(answer) => {
            println!("{answer}");
            ExitCode::SUCCESS
        }
        None => ExitCode::FAILURE,
    })
}

fn put(socket: &OsStr, prompt: &str) -> io::Result<Option<String>> {
    let stream = Stream::connect(Path::new(socket))?;
    let launch: u64 = env::var(LAUNCH).ok().and_then(|launch| launch.parse().ok()).unwrap_or_default();
    write_line(&stream, &json!({"launch": launch, "host": env::var(HOST).unwrap_or_default(), "prompt": prompt}))?;
    Ok(read_line(&stream)?["answer"].as_str().map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const LIMIT: Duration = Duration::from_secs(20);
    const PASSWORD: &str = "dev@lab's password: ";

    /// `ssh` number `launch` asks `prompt` about the host `lab`.
    fn ask(office: &Arc<Office>, launch: u64, prompt: &'static str) -> thread::JoinHandle<Option<String>> {
        let office = office.clone();
        thread::spawn(move || office.ask(launch, "lab", prompt))
    }

    fn answer(office: &Office, text: Option<&str>) -> Question {
        let question = office.next(0, LIMIT).expect("a question");
        office.answer(question.id, text.map(str::to_owned));
        question
    }

    #[test]
    fn reads_what_openssh_asks() {
        let host = |text: &str| match About::read(text) {
            About::NewHost { name, key, fingerprint } => (name, key, fingerprint),
            other => panic!("{other:?}"),
        };
        let wanted = ("lab (10.0.0.7)".to_owned(), "ED25519".to_owned(), "SHA256:hDdQPWtX/BDQS7+LaG".to_owned());
        assert_eq!(host("The authenticity of host 'lab (10.0.0.7)' can't be established.\nED25519 key fingerprint is SHA256:hDdQPWtX/BDQS7+LaG.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? "), wanted);
        assert_eq!(host("The authenticity of host 'lab (10.0.0.7)' can't be established.\nED25519 key fingerprint is: SHA256:hDdQPWtX/BDQS7+LaG\nAre you sure you want to continue connecting (yes/no/[fingerprint])? "), wanted);
        assert_eq!(About::read(PASSWORD), About::Password { login: "dev@lab".into() });
        assert_eq!(About::read("(dev@lab) Password: "), About::Password { login: "dev@lab".into() });
        assert_eq!(About::read("Enter passphrase for key '/home/dev/.ssh/id_ed25519': "), About::Passphrase { key: "/home/dev/.ssh/id_ed25519".into() });
        let code = About::read("(dev@lab) Verification code: ");
        assert_eq!(code, About::Other { text: "(dev@lab) Verification code:".into() });
        assert!(!code.lasts());
    }

    #[test]
    fn keeps_a_password_for_the_next_connections() {
        let office = Arc::new(Office::default());
        let (first, second) = (ask(&office, 1, PASSWORD), ask(&office, 2, PASSWORD));
        let question = answer(&office, Some("sesame"));
        assert_eq!((question.host.as_str(), question.again), ("lab", false));
        assert_eq!(first.join().unwrap().as_deref(), Some("sesame"));
        assert_eq!(second.join().unwrap().as_deref(), Some("sesame"), "both connections get the one answer");
        assert_eq!(office.ask(3, "lab", PASSWORD).as_deref(), Some("sesame"));
        assert_eq!(office.next(question.id, Duration::ZERO), None);
    }

    #[test]
    fn asks_again_after_a_wrong_password() {
        let office = Arc::new(Office::default());
        let first = ask(&office, 1, PASSWORD);
        assert!(!answer(&office, Some("wrong")).again);
        first.join().unwrap();
        let second = ask(&office, 1, PASSWORD);
        assert!(answer(&office, Some("sesame")).again);
        assert_eq!(second.join().unwrap().as_deref(), Some("sesame"));
        assert_eq!(office.ask(2, "lab", PASSWORD).as_deref(), Some("sesame"));
    }

    #[test]
    fn a_jump_host_gets_the_passphrase_too() {
        const PASSPHRASE: &str = "Enter passphrase for key '/home/dev/.ssh/id_ed25519': ";
        let office = Arc::new(Office::default());
        let first = ask(&office, 1, PASSPHRASE);
        answer(&office, Some("open sea"));
        first.join().unwrap();
        for launch in [1, 2, 2, 3, 3] {
            assert_eq!(office.ask(launch, "lab", PASSPHRASE).as_deref(), Some("open sea"));
        }
        // Once more from the same connection means that it is wrong.
        let last = ask(&office, 3, PASSPHRASE);
        assert!(answer(&office, Some("sesame")).again);
        assert_eq!(last.join().unwrap().as_deref(), Some("sesame"));
    }

    #[test]
    fn a_refusal_ends_the_connection() {
        let office = Arc::new(Office::default());
        let first = ask(&office, 1, PASSWORD);
        answer(&office, None);
        assert_eq!(first.join().unwrap(), None);
        assert_eq!(office.ask(1, "lab", "(dev@lab) Password: "), None, "the same ssh asks nothing more");
        assert!(office.desk().canceled.contains("lab"));
        // Another try asks.
        let next = ask(&office, 2, PASSWORD);
        answer(&office, Some("sesame"));
        assert_eq!(next.join().unwrap().as_deref(), Some("sesame"));
    }

    #[test]
    fn a_code_is_asked_each_time() {
        let office = Arc::new(Office::default());
        for (launch, code) in [(1, "123456"), (2, "654321")] {
            let asked = ask(&office, launch, "Verification code: ");
            answer(&office, Some(code));
            assert_eq!(asked.join().unwrap().as_deref(), Some(code));
        }
    }

    #[test]
    fn a_question_and_its_answer_go_through_the_socket() {
        let folder = env::temp_dir().join(format!("outpost-ask-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let socket = folder.join("ask.sock");
        let _ = fs::remove_file(&socket);
        let listener = Listener::bind(&socket).unwrap();
        let window = thread::spawn(move || serve(listener.accept().unwrap().0).unwrap());
        let helper = thread::spawn(move || put(socket.as_os_str(), PASSWORD).unwrap());
        let question = next(0, LIMIT).expect("a question");
        assert_eq!(question.json()["kind"], "password");
        assert!(waiting());
        super::answer(question.id, Some("a \"quoted\" one".into()));
        assert_eq!(helper.join().unwrap().as_deref(), Some("a \"quoted\" one"));
        window.join().unwrap();
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn reads_the_version_of_openssh() {
        assert_eq!(version("OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2"), Some((9, 5)));
        assert_eq!(version("OpenSSH_9.6p1 Ubuntu-3ubuntu13.5, OpenSSL 3.0.13 30 Jan 2024"), Some((9, 6)));
        assert_eq!(version("OpenSSH_10.0p2, OpenSSL 3.5.1"), Some((10, 0)));
        assert_eq!(version("Dropbear v2022.83"), None);
    }
}
