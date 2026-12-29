//! Shared harness for daemon integration tests: a daemon on a private
//! runtime directory and `--stdio` gateways to it.

#![allow(dead_code)]

use outpost_protocol::{
    Request, Response, StreamEvent, TrustChoice, VERSION, read_frame, write_frame,
};
use std::fs;
use std::io::{self, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::TempDir;

/// A folder of the test's own, by its real path: macOS's temporary folder is
/// reached through a link, and the daemon tells where that leads.
pub fn folder() -> TempDir {
    tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
}

pub struct Daemon {
    pub temp: TempDir,
    pub process: Child,
}

impl Daemon {
    pub fn start(shell: Option<&Path>) -> Self {
        let temp = folder();
        let config = match shell {
            Some(shell) => {
                serde_json::json!({ "terminal": { "shell": shell, "args": ["configured"] } })
            }
            None => serde_json::json!({}),
        };
        Self::start_with_config(temp, config)
    }

    pub fn start_with_config(temp: TempDir, config: serde_json::Value) -> Self {
        fs::write(temp.path().join("config.json"), config.to_string()).unwrap();
        let bin = temp.path().join("bin");
        fs::create_dir_all(&bin).unwrap();
        let curl = bin.join("curl");
        if !curl.exists() {
            fs::write(
                &curl,
                "#!/bin/sh\necho 'downloads are disabled in daemon tests' >&2\nexit 1\n",
            )
            .unwrap();
            fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let command = Self::command(temp.path());
        Self::launch(temp, command)
    }

    /// Only for ignored live tests. Leave HOME and the real download tools in use.
    pub fn start_live(config: serde_json::Value) -> Self {
        let temp = folder();
        fs::write(temp.path().join("config.json"), config.to_string()).unwrap();
        let mut command = Self::command(temp.path());
        command.env_remove("XDG_CACHE_HOME");
        Self::launch(temp, command)
    }

    fn launch(temp: TempDir, mut command: Command) -> Self {
        let process = command.arg("--socket").spawn().unwrap();
        let daemon = Self { temp, process };
        let deadline = Instant::now() + Duration::from_secs(5);
        while UnixStream::connect(daemon.socket()).is_err() {
            assert!(Instant::now() < deadline, "daemon did not start");
            thread::sleep(Duration::from_millis(10));
        }
        daemon
    }

    pub fn command(temp: &Path) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_outpostd"));
        let path = std::env::var_os("PATH").unwrap_or_default();
        let path = std::env::join_paths(
            std::iter::once(temp.join("bin")).chain(std::env::split_paths(&path)),
        )
        .unwrap();
        command
            .env("PATH", path)
            .env("XDG_CACHE_HOME", temp.join("cache"))
            .env("OUTPOST_RUNTIME_DIR", temp.join("run"))
            .env("XDG_STATE_HOME", temp.join("state"))
            .env("OUTPOST_CONFIG", temp.join("config.json"))
            .env("SHELL", "/bin/sh");
        command
    }

    pub fn socket(&self) -> PathBuf {
        self.temp.path().join("run/outpostd.sock")
    }

    pub fn restart(&mut self) {
        self.process.kill().unwrap();
        self.process.wait().unwrap();
        self.process = Self::command(self.temp.path())
            .arg("--socket")
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while UnixStream::connect(self.socket()).is_err() {
            assert!(Instant::now() < deadline, "daemon did not restart");
            thread::sleep(Duration::from_millis(10));
        }
    }

    pub fn workspace(&self) -> PathBuf {
        let root = self.temp.path().join("project files");
        fs::create_dir(&root).unwrap();
        root
    }

    pub fn stdio(&self) -> StdioDaemon {
        let mut process = Self::command(self.temp.path())
            .arg("--stdio")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = process.stdin.take().unwrap();
        let mut output = BufReader::new(process.stdout.take().unwrap());
        let (sender, replies) = mpsc::channel();
        thread::spawn(move || {
            loop {
                match read_frame(&mut output) {
                    Ok(Some(response)) => {
                        if sender.send(Ok(response)).is_err() {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        let _ = sender.send(Err(error));
                        break;
                    }
                }
            }
        });
        StdioDaemon {
            process,
            input,
            replies,
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

pub struct StdioDaemon {
    pub process: Child,
    pub input: ChildStdin,
    pub replies: Receiver<io::Result<Response>>,
}

impl StdioDaemon {
    pub fn request(&mut self, request: Request) -> Response {
        write_frame(&mut self.input, &request).unwrap();
        self.replies
            .recv_timeout(Duration::from_secs(5))
            .expect("daemon reply")
            .expect("valid response frame")
    }

    pub fn open(&mut self, workspace: &Path) {
        assert_eq!(
            self.request(Request::Hello { version: VERSION }),
            Response::Hello { version: VERSION }
        );
        assert_eq!(
            self.request(Request::Open {
                path: workspace.to_str().unwrap().into()
            }),
            Response::Opened {
                root: workspace.to_str().unwrap().into()
            }
        );
    }

    pub fn trust(&mut self) {
        let Response::WorkspaceTrust { choice, .. } = self.request(Request::WorkspaceTrustSet {
            choice: TrustChoice::Trusted,
        }) else {
            panic!("expected workspace trust");
        };
        assert_eq!(choice, TrustChoice::Trusted);
    }
}

impl Drop for StdioDaemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl StdioDaemon {
    /// Sends a frame that gets no reply, such as stream input.
    pub fn send(&mut self, request: Request) {
        write_frame(&mut self.input, &request).unwrap();
    }

    /// Opens `workspace` and switches this gateway to an event stream.
    pub fn subscribe(&mut self, workspace: &Path) {
        self.open(workspace);
        assert_eq!(
            self.request(Request::StreamSubscribe),
            Response::StreamSubscribed
        );
    }

    /// The next pushed event, or `None` after `timeout`.
    pub fn event(&mut self, timeout: Duration) -> Option<StreamEvent> {
        match self.replies.recv_timeout(timeout) {
            Ok(Ok(Response::StreamEvent { event })) => Some(event),
            Ok(Ok(other)) => panic!("expected a stream event, got {other:?}"),
            Ok(Err(error)) => panic!("invalid stream frame: {error}"),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => panic!("stream closed"),
        }
    }

    /// Waits up to `timeout` for an event that `pick` accepts, skipping others.
    pub fn event_where<T>(
        &mut self,
        timeout: Duration,
        mut pick: impl FnMut(StreamEvent) -> Option<T>,
    ) -> Option<T> {
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            if let Some(found) = self.event(left).and_then(&mut pick) {
                return Some(found);
            }
        }
    }
}
