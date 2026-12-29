//! `cargo xtask bench`: measures a release build of the daemon on a workspace
//! it generates, prints each number beside its budget, and fails when one is
//! over. The daemon runs with folders of its own, so a developer's settings
//! and open windows change nothing.
//!
//! The budgets leave room for a busy shared runner: about three times what a
//! four-core GitHub runner measured when each was set. They catch a change
//! that makes something several times slower, not one that costs a tenth.

use anyhow::{Context, Result, bail};
use outpost_protocol::{
    LargeOp, Request, Response, StreamEvent, TerminalSize, VERSION, read_frame, write_frame,
};
use std::fs;
use std::io::{BufWriter, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

/// Every measure: its name, its budget and its unit.
const BUDGETS: &[(&str, f64, &str)] = &[
    ("daemon start to first answer", 20.0, "ms"),
    ("first Quick Open", 120.0, "ms"),
    ("Quick Open, one more letter (p95)", 25.0, "ms"),
    ("search for a word that is nowhere", 350.0, "ms"),
    ("search for a word that is everywhere", 30.0, "ms"),
    ("file written to window told (p95)", 120.0, "ms"),
    ("key typed to terminal echo (p95)", 3.0, "ms"),
    ("open a 256 MB file at its end", 40.0, "ms"),
    ("memory with the workspace open", 45.0, "MB"),
    ("memory with the large file open", 45.0, "MB"),
];

struct Daemon {
    home: PathBuf,
    process: Child,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

impl Daemon {
    fn start(binary: &Path, home: &Path) -> Result<Self> {
        fs::create_dir_all(home)?;
        fs::write(home.join("config.json"), r#"{"lsp":{"servers":[]}}"#)?;
        let process = Command::new(binary)
            .arg("--socket")
            .env("OUTPOST_RUNTIME_DIR", home.join("runtime"))
            .env("XDG_STATE_HOME", home.join("state"))
            .env("XDG_CACHE_HOME", home.join("cache"))
            .env("OUTPOST_CONFIG", home.join("config.json"))
            .env("SHELL", "/bin/sh")
            .spawn()
            .context("start outpostd")?;
        Ok(Self {
            home: home.to_owned(),
            process,
        })
    }

    fn connect(&self) -> Result<Client> {
        let socket = self.home.join("runtime/outpostd.sock");
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match UnixStream::connect(&socket) {
                Ok(stream) => {
                    let mut client = Client(stream);
                    client.ask(Request::Hello { version: VERSION })?;
                    return Ok(client);
                }
                Err(error) if Instant::now() > deadline => {
                    return Err(error).context("the daemon did not start");
                }
                Err(_) => std::thread::sleep(Duration::from_micros(500)),
            }
        }
    }

    /// Resident memory in MB.
    fn memory(&self) -> Result<f64> {
        let status = fs::read_to_string(format!("/proc/{}/status", self.process.id()))?;
        let kb = status
            .lines()
            .find_map(|line| line.strip_prefix("VmRSS:"))
            .and_then(|rest| rest.split_whitespace().next())
            .context("VmRSS")?;
        Ok(kb.parse::<f64>()? / 1024.0)
    }
}

struct Client(UnixStream);

impl Client {
    fn ask(&mut self, request: Request) -> Result<Response> {
        write_frame(&mut self.0, &request)?;
        match self.next()? {
            Response::Error { message } => bail!("{message}"),
            response => Ok(response),
        }
    }

    fn next(&mut self) -> Result<Response> {
        read_frame(&mut self.0)?.context("the daemon closed the connection")
    }

    fn open(&mut self, root: &Path) -> Result<()> {
        let path = root.to_str().context("UTF-8 path")?.to_owned();
        self.ask(Request::Open { path }).map(|_| ())
    }

    fn quick_open(&mut self, query: &str) -> Result<usize> {
        match self.ask(Request::QuickOpen {
            query: query.into(),
            limit: 50,
        })? {
            Response::QuickOpenResults { paths, .. } => Ok(paths.len()),
            other => bail!("unexpected {other:?}"),
        }
    }

    fn search(&mut self, query: &str) -> Result<usize> {
        match self.ask(Request::WorkspaceSearchQuery {
            search_id: None,
            query: query.into(),
            limit: 500,
            case_sensitive: true,
            whole_word: false,
            regex: false,
            include: Vec::new(),
            exclude: Vec::new(),
            respect_ignore: true,
        })? {
            Response::WorkspaceSearchQueryResults { matches, .. } => Ok(matches.len()),
            other => bail!("unexpected {other:?}"),
        }
    }
}

/// A workspace of `files` small source files in folders of 100.
fn workspace(root: &Path, files: usize) -> Result<()> {
    for at in 0..files {
        let folder = root.join(format!("crate{}/mod{}", at / 5000, at / 100));
        if at % 100 == 0 {
            fs::create_dir_all(&folder)?;
        }
        let mut text = String::with_capacity(2048);
        for line in 0..40 {
            text.push_str(&format!("    let value_{line} = compute({at}, {line});\n"));
        }
        fs::write(folder.join(format!("file_{at}.rs")), text)?;
    }
    let mut large = BufWriter::new(fs::File::create(root.join("large.log"))?);
    let mut size = 0;
    for line in 0u64.. {
        let text = format!("2026-12-28T00:00:00Z INFO worker {line} finished its task without trouble\n");
        size += text.len();
        large.write_all(text.as_bytes())?;
        if size > 256 * 1024 * 1024 {
            break;
        }
    }
    large.flush()?;
    Ok(())
}

fn ms(run: impl FnOnce() -> Result<()>) -> Result<f64> {
    let started = Instant::now();
    run()?;
    Ok(started.elapsed().as_secs_f64() * 1000.0)
}

fn p95(mut times: Vec<f64>) -> f64 {
    times.sort_by(f64::total_cmp);
    times[(times.len() * 95 / 100).min(times.len() - 1)]
}

fn median(mut times: Vec<f64>) -> f64 {
    times.sort_by(f64::total_cmp);
    times[times.len() / 2]
}

pub fn run(root: &Path, files: usize) -> Result<bool> {
    let built = Command::new("cargo")
        .args(["build", "--release", "--locked", "-p", "outpostd"])
        .current_dir(root)
        .status()?;
    if !built.success() {
        bail!("the release build failed");
    }
    let target = std::env::var_os("CARGO_TARGET_DIR").map_or(root.join("target"), PathBuf::from);
    let binary = target.join("release/outpostd");
    let scratch = target.join(format!("bench-{}", std::process::id()));
    let project = scratch.join("project");
    fs::create_dir_all(&project)?;
    let measured = workspace(&project, files).and_then(|()| measure(&binary, &scratch, &project));
    fs::remove_dir_all(&scratch).ok();
    let measured = measured?;

    println!("\n{files} source files and a 256 MB log\n");
    println!("{:<40} {:>10} {:>10}", "", "measured", "budget");
    let mut within = true;
    for ((name, budget, unit), value) in BUDGETS.iter().zip(&measured) {
        let ok = value <= budget;
        within &= ok;
        println!(
            "{name:<40} {value:>7.1} {unit} {budget:>7.0} {unit}{}",
            if ok { "" } else { "  over" }
        );
    }
    Ok(within)
}

fn measure(binary: &Path, scratch: &Path, project: &Path) -> Result<Vec<f64>> {
    let mut starts = Vec::new();
    for at in 0..5 {
        starts.push(ms(|| {
            Daemon::start(binary, &scratch.join(format!("start{at}")))?.connect()?;
            Ok(())
        })?);
    }

    let daemon = Daemon::start(binary, &scratch.join("home"))?;
    let mut client = daemon.connect()?;
    client.open(project)?;
    let mut stream = daemon.connect()?;
    stream.open(project)?;
    stream.ask(Request::StreamSubscribe)?;
    loop {
        if let Response::StreamEvent {
            event: StreamEvent::FilesWatched { complete },
        } = stream.next()?
        {
            if !complete {
                eprintln!("this host watches too few folders; raise fs.inotify.max_user_watches");
            }
            break;
        }
    }

    let first = ms(|| client.quick_open("f").map(|_| ()))?;
    let mut letters = Vec::new();
    let typed = "file_4242.rs";
    for _ in 0..3 {
        for end in 1..=typed.len() {
            letters.push(ms(|| client.quick_open(&typed[..end]).map(|_| ()))?);
        }
    }
    let mut nowhere = Vec::new();
    let mut everywhere = Vec::new();
    for _ in 0..3 {
        nowhere.push(ms(|| {
            anyhow::ensure!(client.search("zqxjwv")? == 0, "found a word that is nowhere");
            Ok(())
        })?);
        everywhere.push(ms(|| {
            anyhow::ensure!(client.search("compute")? == 500, "missed a word that is everywhere");
            Ok(())
        })?);
    }

    let mut told = Vec::new();
    for at in 0..20 {
        told.push(ms(|| {
            let name = format!("told_{at}.txt");
            fs::write(project.join(&name), "x")?;
            loop {
                if let Response::StreamEvent {
                    event: StreamEvent::FilesChanged { files, .. },
                } = stream.next()?
                    && files.contains(&name)
                {
                    return Ok(());
                }
            }
        })?);
    }

    let Response::PtySpawned { session } = client.ask(Request::PtySpawn {
        agent: None,
        size: TerminalSize { rows: 24, cols: 80 },
    })?
    else {
        bail!("no terminal");
    };
    write_frame(
        &mut stream.0,
        &Request::StreamPtyAttach {
            id: session.id.clone(),
            offset: 0,
        },
    )?;
    std::thread::sleep(Duration::from_millis(300));
    let mut echoes = Vec::new();
    for at in 0..100u8 {
        let key = b'a' + at % 26;
        echoes.push(ms(|| {
            write_frame(
                &mut stream.0,
                &Request::StreamPtyInput {
                    id: session.id.clone(),
                    data: vec![key],
                    size: None,
                },
            )?;
            loop {
                if let Response::StreamEvent {
                    event: StreamEvent::PtyOutput { data, .. },
                } = stream.next()?
                    && data.last() == Some(&key)
                {
                    return Ok(());
                }
            }
        })?);
    }
    let workspace_memory = daemon.memory()?;

    let mut large = Vec::new();
    for _ in 0..5 {
        large.push(ms(|| {
            let Response::Large { doc, info } = client.ask(Request::Large {
                doc: 0,
                op: LargeOp::Open {
                    path: "large.log".into(),
                },
            })?
            else {
                bail!("no large file");
            };
            let read = LargeOp::Read {
                offset: info.size,
                limit: 1024 * 1024,
                backward: true,
            };
            client.ask(Request::Large { doc, op: read })?;
            Ok(())
        })?);
    }
    let large_memory = daemon.memory()?;

    Ok(vec![
        median(starts),
        first,
        p95(letters),
        median(nowhere),
        median(everywhere),
        p95(told),
        p95(echoes),
        median(large),
        workspace_memory,
        large_memory,
    ])
}
