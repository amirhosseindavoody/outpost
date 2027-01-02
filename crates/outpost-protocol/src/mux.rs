//! Many connections to one daemon over a single pipe.
//!
//! The way to another computer is a program: `ssh`, `wsl.exe`, `docker exec`.
//! Starting one takes from a tenth of a second to several seconds, so a window
//! starts it once per machine and sends all its connections to the daemon there
//! through it, each on a channel of its own. On the far side `outpostd
//! --multiplex` joins every channel to the daemon's socket. A channel reads and
//! writes like that socket, so neither end of it knows about the others.
//!
//! No channel holds up another one. Each side takes at most [`WINDOW`] bytes of
//! a channel before they are read, and sends the channels' bytes in turns of
//! [`TURN`], so a keystroke waits for one turn of each busy channel and not for
//! the search result or the file that another one brings.
//!
//! A frame is a kind (one byte), a channel (`u32`) and a size (`u32`), both big
//! endian, and then that many bytes for [`DATA`] and none for the rest. Only
//! the side that started the other one opens channels.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use std::io::{self, Read, Write};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// Starts the line that `outpostd --multiplex` greets with, before a
/// [`Greeting`] as JSON. Frames follow it.
pub const GREETING: &str = "outpostd-multiplex ";

/// The two programs at the far end, as `outpostd --version` names them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Greeting {
    /// The one that joins the channels to the daemon.
    pub installed: String,
    /// The daemon itself, which an update leaves running.
    pub running: String,
}

const OPEN: u8 = 1;
const DATA: u8 = 2;
/// The sender has nothing more on this channel and reads nothing more from it.
const CLOSE: u8 = 3;
/// The receiver read this many bytes of the channel, so as many may follow.
const CREDIT: u8 = 4;
const PING: u8 = 5;
const PONG: u8 = 6;

const HEADER: usize = 9;
/// The bytes of a channel that may be on their way or wait to be read.
const WINDOW: usize = 512 * 1024;
/// The most that one channel sends before it is the next one's turn.
const TURN: usize = 16 * 1024;
/// What a channel holds to be sent before its writer waits.
const UNSENT: usize = 64 * 1024;

/// Asks the other side for a sign of life after this much silence.
const PING_AFTER: Duration = Duration::from_secs(15);
/// The pipe counts as broken when that takes longer than this.
const ANSWER_WITHIN: Duration = Duration::from_secs(25);

/// One side of a shared pipe.
#[derive(Clone)]
pub struct Mux(Arc<Shared>);

struct Shared {
    state: Mutex<State>,
    /// Rings when there is something to send.
    work: Condvar,
    /// Rings when the pipe ends.
    over: Condvar,
    /// Ends the program that leads to the machine.
    stop: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

struct State {
    channels: BTreeMap<u32, Side>,
    /// Whole frames that go before any channel's bytes.
    control: VecDeque<Vec<u8>>,
    last_opened: u32,
    /// The channel that sent last.
    turn: u32,
    /// Why the pipe ended, if it did.
    ended: Option<String>,
    heard: Instant,
}

/// This side's end of a channel.
struct Side {
    unsent: VecDeque<u8>,
    /// How much the other side still takes.
    credit: usize,
    unread: VecDeque<u8>,
    /// Read since the other side last got credit.
    read: usize,
    /// This side is done with the channel, and has said so.
    closing: bool,
    closed: bool,
    /// The other side is.
    gone: bool,
    bell: Arc<Condvar>,
}

impl Side {
    fn new() -> Self {
        Self {
            unsent: VecDeque::new(),
            credit: WINDOW,
            unread: VecDeque::new(),
            read: 0,
            closing: false,
            closed: false,
            gone: false,
            bell: Arc::new(Condvar::new()),
        }
    }
}

/// A connection through the pipe. Its clones are the same connection, which
/// closes with the last of them.
#[derive(Clone)]
pub struct Channel(Arc<End>);

struct End {
    shared: Arc<Shared>,
    id: u32,
    bell: Arc<Condvar>,
}

fn frame(kind: u8, channel: u32, size: usize) -> Vec<u8> {
    let mut frame = Vec::with_capacity(HEADER);
    frame.push(kind);
    frame.extend(channel.to_be_bytes());
    frame.extend((size as u32).to_be_bytes());
    frame
}

impl Shared {
    fn new(stop: Option<Box<dyn FnOnce() + Send>>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State::new()),
            work: Condvar::new(),
            over: Condvar::new(),
            stop: Mutex::new(stop),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn wait<'a>(&self, bell: &Condvar, state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        bell.wait(state).unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn end(&self, why: &str) {
        let mut state = self.state();
        if state.ended.is_none() {
            state.ended = Some(why.to_owned());
        }
        for side in state.channels.values_mut() {
            side.gone = true;
            side.unsent.clear();
            side.bell.notify_all();
        }
        self.work.notify_all();
        self.over.notify_all();
        drop(state);
        let stop = self.stop.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        if let Some(stop) = stop {
            stop();
        }
    }
}

impl State {
    fn new() -> Self {
        Self {
            channels: BTreeMap::new(),
            control: VecDeque::new(),
            last_opened: 0,
            turn: 0,
            ended: None,
            heard: Instant::now(),
        }
    }

    /// The next frame to send. Channels take turns.
    fn next(&mut self) -> Option<Vec<u8>> {
        if let Some(frame) = self.control.pop_front() {
            return Some(frame);
        }
        let ready = |side: &Side| {
            !side.closed && if side.unsent.is_empty() { side.closing } else { side.credit > 0 }
        };
        let id = self
            .channels
            .range(self.turn + 1..)
            .chain(self.channels.range(..=self.turn))
            .find_map(|(id, side)| ready(side).then_some(*id))?;
        self.turn = id;
        let side = self.channels.get_mut(&id)?;
        if side.unsent.is_empty() {
            side.closed = true;
            self.forget(id);
            return Some(frame(CLOSE, id, 0));
        }
        let size = side.unsent.len().min(side.credit).min(TURN);
        side.credit -= size;
        let mut sent = frame(DATA, id, size);
        sent.extend(side.unsent.drain(..size));
        side.bell.notify_all();
        Some(sent)
    }

    /// Drops a channel that both sides closed.
    fn forget(&mut self, id: u32) {
        if self.channels.get(&id).is_some_and(|side| side.closed && side.gone) {
            self.channels.remove(&id);
        }
    }

    fn take(&mut self, kind: u8, id: u32, size: usize, data: &[u8]) -> io::Result<()> {
        // What arrives for a channel that this side closed is of no use.
        let Some(side) = self.channels.get_mut(&id) else { return Ok(()) };
        match kind {
            DATA => {
                if side.unread.len() + side.read + size > WINDOW {
                    return Err(invalid("more bytes than the channel takes"));
                }
                if side.closing {
                    return Ok(());
                }
                side.unread.extend(data);
            }
            CLOSE => {
                side.gone = true;
                // Nobody reads it.
                side.unsent.clear();
                side.bell.notify_all();
                self.forget(id);
                return Ok(());
            }
            _ => side.credit += size,
        }
        side.bell.notify_all();
        Ok(())
    }
}

fn invalid(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("broken connection to the machine: {what}"))
}

impl Mux {
    /// The side that opens channels. `input` and `output` belong to the
    /// program that leads to the machine, and `stop` ends that program.
    pub fn open(
        input: impl Read + Send + 'static,
        output: impl Write + Send + 'static,
        stop: impl FnOnce() + Send + 'static,
    ) -> io::Result<Self> {
        let shared = Shared::new(Some(Box::new(stop)));
        let (reader, writer, watcher) = (shared.clone(), shared.clone(), shared.clone());
        thread::Builder::new().name("machine-writer".into()).spawn(move || send(&writer, output))?;
        thread::Builder::new().name("machine-watch".into()).spawn(move || watch(&watcher))?;
        thread::Builder::new().name("machine-reader".into()).spawn(move || {
            let why = receive(&reader, input, None).err();
            reader.end(&why.map_or_else(|| "the connection to the machine ended".into(), |error| error.to_string()));
        })?;
        Ok(Self(shared))
    }

    /// The side that takes channels: `accept` gets each one on a thread of its
    /// own. Returns when `input` ends.
    pub fn serve(
        input: impl Read,
        output: impl Write + Send + 'static,
        accept: impl Fn(Channel) + Send + Sync + 'static,
    ) -> io::Result<()> {
        let shared = Shared::new(None);
        let writer = shared.clone();
        let sending = thread::Builder::new().name("window-writer".into()).spawn(move || send(&writer, output))?;
        let result = receive(&shared, input, Some(Arc::new(accept)));
        shared.end("the window closed the connection");
        let _ = sending.join();
        result
    }

    /// Opens a connection to the daemon. It takes no answer from the other
    /// side, so what is written at once arrives with it.
    pub fn channel(&self) -> io::Result<Channel> {
        let mut state = self.0.state();
        if let Some(why) = &state.ended {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, why.clone()));
        }
        state.last_opened += 1;
        let id = state.last_opened;
        let side = Side::new();
        let bell = side.bell.clone();
        state.channels.insert(id, side);
        state.control.push_back(frame(OPEN, id, 0));
        self.0.work.notify_all();
        drop(state);
        Ok(Channel(Arc::new(End { shared: self.0.clone(), id, bell })))
    }

    /// Whether channels can be opened.
    pub fn is_open(&self) -> bool {
        self.0.state().ended.is_none()
    }

    /// Ends every channel. The program that leads to the machine ends with its input.
    pub fn close(&self) {
        self.0.end("the connection to the machine was closed");
    }

    /// The number of open channels.
    pub fn channels(&self) -> usize {
        self.0.state().channels.values().filter(|side| !side.closing).count()
    }
}

/// Sends until the pipe ends.
fn send(shared: &Shared, mut output: impl Write) {
    let mut state = shared.state();
    loop {
        if state.ended.is_some() {
            return;
        }
        let Some(mut frames) = state.next() else {
            state = shared.wait(&shared.work, state);
            continue;
        };
        // Small frames that wait together, such as a few answers, go together.
        while frames.len() < TURN
            && let Some(next) = state.next()
        {
            frames.extend(next);
        }
        drop(state);
        if let Err(error) = output.write_all(&frames).and_then(|()| output.flush()) {
            shared.end(&format!("the connection to the machine ended: {error}"));
            return;
        }
        state = shared.state();
    }
}

/// Asks a silent machine for a sign of life, and ends the pipe to one that
/// gives none: a network that went away says nothing by itself.
fn watch(shared: &Shared) {
    let mut asked: Option<Instant> = None;
    let mut state = shared.state();
    while state.ended.is_none() {
        let silent = state.heard.elapsed();
        if silent < PING_AFTER {
            asked = None;
        } else if asked.is_none() {
            asked = Some(Instant::now());
            state.control.push_back(frame(PING, 0, 0));
            shared.work.notify_all();
        }
        // Counted from the question, since this computer may have slept before it.
        if asked.is_some_and(|at| at.elapsed() >= ANSWER_WITHIN) {
            drop(state);
            shared.end("the machine does not answer");
            return;
        }
        let pause = asked.map_or_else(|| PING_AFTER.saturating_sub(silent), |at| ANSWER_WITHIN.saturating_sub(at.elapsed()));
        // Short, since an answer does not ring here.
        let pause = pause.clamp(Duration::from_millis(50), Duration::from_secs(5));
        state = shared.over.wait_timeout(state, pause).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
    }
}

type Accept = Arc<dyn Fn(Channel) + Send + Sync>;

/// Reads frames until the end of `input`.
fn receive(shared: &Arc<Shared>, mut input: impl Read, accept: Option<Accept>) -> io::Result<()> {
    let mut data = Vec::new();
    loop {
        let mut header = [0; HEADER];
        match input.read_exact(&mut header) {
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
            told => told?,
        }
        let word = |at: usize| u32::from_be_bytes([header[at], header[at + 1], header[at + 2], header[at + 3]]);
        let (kind, id, size) = (header[0], word(1), word(5) as usize);
        if kind == DATA {
            if size > WINDOW {
                return Err(invalid("a frame is too large"));
            }
            data.resize(size, 0);
            input.read_exact(&mut data)?;
        }
        let mut state = shared.state();
        if state.ended.is_some() {
            return Ok(());
        }
        state.heard = Instant::now();
        match kind {
            OPEN => {
                let Some(accept) = accept.clone() else { return Err(invalid("the machine opened a channel")) };
                if state.channels.contains_key(&id) {
                    return Err(invalid("a channel was opened twice"));
                }
                let side = Side::new();
                let bell = side.bell.clone();
                state.channels.insert(id, side);
                drop(state);
                let channel = Channel(Arc::new(End { shared: shared.clone(), id, bell }));
                thread::Builder::new().name("channel".into()).spawn(move || accept(channel))?;
            }
            DATA | CLOSE | CREDIT => {
                state.take(kind, id, size, &data)?;
                if kind != DATA {
                    shared.work.notify_all();
                }
            }
            PING => {
                state.control.push_back(frame(PONG, 0, 0));
                shared.work.notify_all();
            }
            PONG => {}
            _ => return Err(invalid("an unknown frame")),
        }
    }
}

impl Channel {
    /// Ends the connection for every clone of it, also for one that waits in
    /// `read`. What was written before still goes out.
    pub fn close(&self) {
        self.0.close();
    }

    fn receive(&self, buffer: &mut [u8]) -> usize {
        let shared = &self.0.shared;
        let mut state = shared.state();
        loop {
            let Some(side) = state.channels.get_mut(&self.0.id) else { return 0 };
            if side.closing {
                return 0;
            }
            if !side.unread.is_empty() {
                let size = side.unread.len().min(buffer.len());
                let (front, back) = side.unread.as_slices();
                let first = size.min(front.len());
                buffer[..first].copy_from_slice(&front[..first]);
                buffer[first..size].copy_from_slice(&back[..size - first]);
                side.unread.drain(..size);
                side.read += size;
                if side.read >= WINDOW / 4 && !side.gone {
                    let credit = frame(CREDIT, self.0.id, std::mem::take(&mut side.read));
                    state.control.push_back(credit);
                    shared.work.notify_all();
                }
                return size;
            }
            if side.gone {
                return 0;
            }
            state = shared.wait(&self.0.bell, state);
        }
    }

    fn put(&self, data: &[u8]) -> io::Result<usize> {
        let shared = &self.0.shared;
        let mut state = shared.state();
        loop {
            let ended = state.ended.clone();
            match state.channels.get_mut(&self.0.id) {
                Some(side) if !side.closing && !side.gone => {
                    if side.unsent.len() < UNSENT {
                        side.unsent.extend(data);
                        shared.work.notify_all();
                        return Ok(data.len());
                    }
                }
                _ => {
                    let why = ended.unwrap_or_else(|| "outpostd closed the connection".into());
                    return Err(io::Error::new(io::ErrorKind::BrokenPipe, why));
                }
            }
            state = shared.wait(&self.0.bell, state);
        }
    }
}

impl End {
    fn close(&self) {
        let mut state = self.shared.state();
        if let Some(side) = state.channels.get_mut(&self.id) {
            side.closing = true;
            side.unread.clear();
            side.bell.notify_all();
            if side.gone {
                side.unsent.clear();
            }
        }
        if state.ended.is_some() {
            state.channels.remove(&self.id);
        }
        self.shared.work.notify_all();
    }
}

impl Drop for End {
    fn drop(&mut self) {
        self.close();
    }
}

impl Read for Channel {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        Ok(if buffer.is_empty() { 0 } else { self.receive(buffer) })
    }
}

impl Write for Channel {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.is_empty() { Ok(0) } else { self.put(data) }
    }

    /// The bytes go out by themselves.
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local::{Listener, Stream};
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Two connected streams, as a pipe each way.
    fn pair() -> (Stream, Stream) {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let count = COUNT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("outpost-mux-{}-{count}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let listener = Listener::bind(&path).unwrap();
        let here = Stream::connect(&path).unwrap();
        let there = listener.accept().unwrap().0;
        let _ = std::fs::remove_file(&path);
        (here, there)
    }

    /// A machine that answers each channel with `accept`.
    fn machine(accept: impl Fn(Channel) + Send + Sync + 'static) -> Mux {
        let (here, there) = pair();
        thread::spawn(move || Mux::serve(there.try_clone().unwrap(), there, accept));
        let closer = here.try_clone().unwrap();
        Mux::open(here.try_clone().unwrap(), here, move || {
            let _ = closer.shutdown(std::net::Shutdown::Both);
        })
        .unwrap()
    }

    fn echo(mut channel: Channel) {
        let mut input = channel.clone();
        let _ = io::copy(&mut input, &mut channel);
    }

    #[test]
    fn channels_carry_their_own_bytes() {
        let mux = machine(echo);
        let threads: Vec<_> = (0..8u8)
            .map(|number| {
                let mut channel = mux.channel().unwrap();
                thread::spawn(move || {
                    // More than a window, so that credit has to come back.
                    let sent: Vec<u8> = (0..3 * WINDOW).map(|at| (at as u8).wrapping_mul(number + 1)).collect();
                    let mut writer = channel.clone();
                    let wanted = sent.clone();
                    let writing = thread::spawn(move || writer.write_all(&sent).unwrap());
                    let mut told = vec![0; wanted.len()];
                    channel.read_exact(&mut told).unwrap();
                    writing.join().unwrap();
                    assert!(told == wanted, "channel {number} got other bytes");
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(mux.channels(), 0);
    }

    #[test]
    fn a_channel_nobody_reads_holds_up_no_other() {
        let mux = machine(|mut channel| {
            let mut kind = [0];
            channel.read_exact(&mut kind).unwrap();
            if kind == *b"f" {
                // As much as it takes, and more.
                let _ = channel.write_all(&vec![7; 4 * WINDOW]);
            } else {
                echo(channel);
            }
        });
        let mut flood = mux.channel().unwrap();
        flood.write_all(b"f").unwrap();
        thread::sleep(Duration::from_millis(50));
        let mut typing = mux.channel().unwrap();
        typing.write_all(b"t").unwrap();
        for key in 0..100u8 {
            typing.write_all(&[key]).unwrap();
            let mut told = [0];
            typing.read_exact(&mut told).unwrap();
            assert_eq!(told, [key]);
        }
        // What was held back still arrives whole.
        let mut told = vec![0; 4 * WINDOW];
        flood.read_exact(&mut told).unwrap();
        assert!(told.iter().all(|byte| *byte == 7));
    }

    #[test]
    fn closing_reaches_the_other_side_after_the_last_bytes() {
        let (told, heard) = std::sync::mpsc::channel();
        let mux = machine(move |mut channel| {
            let mut text = String::new();
            channel.read_to_string(&mut text).unwrap();
            told.send(text).unwrap();
        });
        let mut channel = mux.channel().unwrap();
        channel.write_all(b"the last words").unwrap();
        drop(channel);
        assert_eq!(heard.recv_timeout(Duration::from_secs(10)).unwrap(), "the last words");
    }

    #[test]
    fn a_closed_channel_wakes_its_reader() {
        let mux = machine(echo);
        let channel = mux.channel().unwrap();
        let mut reader = channel.clone();
        let reading = thread::spawn(move || reader.read(&mut [0; 8]).unwrap());
        thread::sleep(Duration::from_millis(20));
        channel.close();
        assert_eq!(reading.join().unwrap(), 0);
        assert!(channel.clone().write_all(b"x").is_err());
        assert!(mux.is_open());
    }

    #[test]
    fn a_lost_pipe_ends_every_channel() {
        let (here, mut there) = pair();
        let stopped = Arc::new(AtomicU32::new(0));
        let count = stopped.clone();
        let mux = Mux::open(here.try_clone().unwrap(), here, move || {
            count.fetch_add(1, Ordering::Relaxed);
        })
        .unwrap();
        let mut first = mux.channel().unwrap();
        // With nothing left to read, Windows closes a socket without an error.
        there.read_exact(&mut [0; 9]).unwrap();
        drop(there);
        assert_eq!(first.read(&mut [0; 8]).unwrap(), 0);
        let error = first.write_all(b"x").unwrap_err();
        assert!(error.to_string().contains("ended"), "{error}");
        assert!(!mux.is_open() && mux.channel().is_err());
        let deadline = Instant::now() + Duration::from_secs(10);
        while stopped.load(Ordering::Relaxed) == 0 {
            assert!(Instant::now() < deadline, "the program was not stopped");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn refuses_what_breaks_the_rules() {
        for bytes in [frame(OPEN, 1, 0), frame(9, 0, 0), frame(DATA, 1, WINDOW + 1)] {
            let (here, mut there) = pair();
            let mux = Mux::open(here.try_clone().unwrap(), here, || {}).unwrap();
            let mut channel = mux.channel().unwrap();
            there.write_all(&bytes).unwrap();
            assert_eq!(channel.read(&mut [0; 8]).unwrap(), 0);
            assert!(!mux.is_open());
        }
    }
}
