#![cfg(unix)]

//! One connection for many: `outpostd --multiplex`, and the client library
//! that keeps one per machine.

mod support;

use outpost::{Client, Target, machine, remote};
use outpost_protocol::mux::{GREETING, Greeting, Mux};
use outpost_protocol::{
    Request, Response, TerminalSize, VERSION, read_frame, write_frame,
};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};
use support::{Daemon, folder, write_program};

/// Opens `workspace` on a connection, all in one go.
fn open(connection: &mut (impl Read + Write), workspace: &Path) {
    let path = workspace.to_str().unwrap();
    write_frame(&mut *connection, &Request::Hello { version: VERSION }).unwrap();
    write_frame(&mut *connection, &Request::Open { path: path.into() }).unwrap();
    assert_eq!(read_frame(&mut *connection).unwrap(), Some(Response::Hello { version: VERSION }));
    assert_eq!(read_frame(&mut *connection).unwrap(), Some(Response::Opened { root: path.into() }));
}

#[test]
fn one_pipe_carries_connections_to_several_workspaces() {
    let daemon = Daemon::start(None);
    let (first, second) = (daemon.workspace(), daemon.temp.path().join("other"));
    fs::create_dir(&second).unwrap();
    fs::write(first.join("one"), "").unwrap();
    fs::write(second.join("two"), "").unwrap();

    let mut process = Daemon::command(daemon.temp.path())
        .arg("--multiplex")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut output = BufReader::new(process.stdout.take().unwrap());
    let mut line = String::new();
    output.read_line(&mut line).unwrap();
    let greeting: Greeting = serde_json::from_str(line.strip_prefix(GREETING).unwrap()).unwrap();
    assert_eq!(greeting.installed, greeting.running);
    assert!(greeting.running.ends_with(&format!("(protocol {VERSION})")));

    let mux = Mux::open(output, process.stdin.take().unwrap(), || {}).unwrap();
    let (mut one, mut two) = (mux.channel().unwrap(), mux.channel().unwrap());
    open(&mut one, &first);
    open(&mut two, &second);

    // The first waits for an event that does not come. The second answers meanwhile.
    let wait = Request::EventsPoll { after: 0, topics: vec!["file.saved".into()], wait_ms: 60_000 };
    write_frame(&mut one, &wait).unwrap();
    let started = Instant::now();
    for _ in 0..20 {
        write_frame(&mut two, &Request::List { path: ".".into() }).unwrap();
        let Some(Response::Listed { entries }) = read_frame(&mut two).unwrap() else { panic!("expected a list") };
        assert_eq!(entries.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(), ["two"]);
    }
    assert!(started.elapsed() < Duration::from_secs(5));
    drop((one, two));

    // Without its input the program ends, and the daemon stays.
    mux.close();
    drop(mux);
    let deadline = Instant::now() + Duration::from_secs(10);
    while process.try_wait().unwrap().is_none() {
        assert!(Instant::now() < deadline, "the bridge stayed");
        thread::sleep(Duration::from_millis(10));
    }
    daemon.stdio().open(&first);
}

/// The client library against a machine that `wsl.exe` leads to, which here is
/// a program that counts how often it is started.
#[test]
fn a_program_connects_to_a_machine_once() {
    let temp = folder();
    let home = temp.path().join("home");
    let bin = home.join(".local/share/outpost/bin");
    fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_outpostd"), bin.join("outpostd")).unwrap();
    fs::write(temp.path().join("config.json"), "{}").unwrap();
    let starts = temp.path().join("starts");
    let wsl = temp.path().join("wsl");
    write_program(&wsl, &format!("#!/bin/sh\necho start >> '{}'\necho 'Welcome to lab'\nshift 3\nexec \"$@\"\n", starts.display()));
    // SAFETY: the other test of this file reads none of these in this process.
    unsafe {
        std::env::set_var("OUTPOST_WSL", &wsl);
        std::env::set_var("HOME", &home);
        std::env::set_var("SHELL", "/bin/sh");
        std::env::set_var("OUTPOST_RUNTIME_DIR", temp.path().join("run"));
        std::env::set_var("OUTPOST_CONFIG", temp.path().join("config.json"));
        std::env::set_var("XDG_STATE_HOME", temp.path().join("state"));
        std::env::set_var("XDG_CACHE_HOME", temp.path().join("cache"));
    }
    let started = || fs::read_to_string(&starts).unwrap_or_default().lines().count();
    let target = |name: &str| {
        let path = temp.path().join(name);
        fs::create_dir_all(&path).unwrap();
        Target::parse(&format!("wsl:lab:{}", path.display())).unwrap()
    };

    let there = || Client::connect_if_there(&target("")).unwrap();
    assert!(there().is_none(), "nothing leads there yet");
    assert_eq!(remote::prepare("wsl:lab", None).unwrap(), remote::Preparation::Ready);
    let clients: Vec<_> = (0..6)
        .map(|number| {
            let target = target(&format!("project-{number}"));
            thread::spawn(move || Client::connect(target).unwrap())
        })
        .collect();
    let mut clients: Vec<_> = clients.into_iter().map(|client| client.join().unwrap()).collect();
    for (number, client) in clients.iter().enumerate() {
        assert!(client.root().ends_with(&format!("project-{number}")), "{}", client.root());
    }
    assert_eq!(started(), 1, "every workspace goes through the one connection");
    let Response::AgentListAll { workspaces } = there().unwrap().request(Request::AgentListAll).unwrap() else { panic!("expected agents") };
    assert!(workspaces.is_empty());
    assert_eq!(started(), 1);

    // A folder that isn't there says so, and the connection stays.
    let Err(error) = Client::connect(Target::parse("wsl:lab:/nowhere/at/all").unwrap()) else { panic!("opened nothing") };
    assert!(error.to_string().contains("nowhere"), "{error:#}");
    assert_eq!(started(), 1);

    // An event stream hears a terminal, and ends when its sender goes.
    let Response::PtySpawned { session } = clients[0]
        .request(Request::PtySpawn { agent: None, size: TerminalSize { rows: 24, cols: 80 } })
        .unwrap()
    else {
        panic!("expected a terminal")
    };
    let (mut sender, mut receiver) = Client::connect(target("project-0")).unwrap().subscribe().unwrap();
    sender.send(Request::StreamPtyAttach { id: session.id.clone(), offset: 0 }).unwrap();
    sender
        .send(Request::StreamPtyInput { id: session.id, data: b"echo so-${HOME##*/}\n".to_vec(), size: None })
        .unwrap();
    let mut heard = String::new();
    while !heard.contains("so-home") {
        if let Some(outpost_protocol::StreamEvent::PtyOutput { data, .. }) = receiver.recv().unwrap() {
            heard.push_str(&String::from_utf8_lossy(&data));
        }
    }
    drop(sender);
    while let Ok(Some(_)) = receiver.recv() {}

    // A lost connection ends its clients, and the next one connects again.
    machine::disconnect("wsl:lab");
    let error = clients[0].list(".").unwrap_err();
    assert!(outpost::is_transport_error(&error), "{error:#}");
    assert!(there().is_none());
    let mut again = Client::connect(target("project-0")).unwrap();
    assert_eq!(started(), 2);
    again.stop_daemon().unwrap();
}
