//! What Linux says: one inotify descriptor with a watch per folder.

use super::{Added, Event, Read, What, Woke};
use rustix::event::{EventfdFlags, PollFd, PollFlags, Timespec, eventfd, poll};
use rustix::fs::inotify::{self, CreateFlags, ReadFlags, WatchFlags};
use rustix::io::Errno;
use std::ffi::OsStr;
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::time::Duration;

pub struct Source {
    events: OwnedFd,
    stopped: OwnedFd,
}

pub struct Stopper(OwnedFd);

impl Stopper {
    pub fn stop(&self) {
        let _ = rustix::io::write(&self.0, &1u64.to_ne_bytes());
    }
}

pub fn open(_root: &Path) -> Result<(Source, Stopper), Errno> {
    let events = inotify::init(CreateFlags::CLOEXEC | CreateFlags::NONBLOCK)?;
    let stop = eventfd(0, EventfdFlags::CLOEXEC | EventfdFlags::NONBLOCK)?;
    let stopped = rustix::io::fcntl_dupfd_cloexec(&stop, 0)?;
    Ok((Source { events, stopped }, Stopper(stop)))
}

impl Source {
    pub fn add(&mut self, path: &Path) -> Added {
        let flags = WatchFlags::CREATE
            | WatchFlags::DELETE
            | WatchFlags::MOVED_FROM
            | WatchFlags::MOVED_TO
            | WatchFlags::CLOSE_WRITE
            | WatchFlags::ONLYDIR
            | WatchFlags::DONT_FOLLOW
            | WatchFlags::EXCL_UNLINK;
        match inotify::add_watch(&self.events, path, flags) {
            Ok(watch) => Added::Watched(watch),
            Err(Errno::NOENT | Errno::NOTDIR) => Added::Nothing,
            Err(_) => Added::Refused,
        }
    }

    pub fn remove(&mut self, place: i32) {
        let _ = inotify::remove_watch(&self.events, place);
    }

    /// Waits for something to read, for the stop, or for `timeout` to pass.
    pub fn wait(&mut self, timeout: Option<Duration>) -> Woke {
        let mut fds = [
            PollFd::new(&self.events, PollFlags::IN),
            PollFd::new(&self.stopped, PollFlags::IN),
        ];
        let timeout = timeout.map(|left| Timespec {
            tv_sec: left.as_secs() as i64,
            tv_nsec: left.subsec_nanos().into(),
        });
        match poll(&mut fds, timeout.as_ref()) {
            Ok(_) => Woke {
                ready: !fds[0].revents().is_empty(),
                stopped: !fds[1].revents().is_empty(),
            },
            Err(Errno::INTR) => Woke::default(),
            // Without poll the thread cannot wait, so it ends.
            Err(_) => Woke { ready: false, stopped: true },
        }
    }

    pub fn read(&mut self) -> Read {
        let mut read = Read::default();
        let mut buffer = [MaybeUninit::uninit(); 16 * 1024];
        let mut reader = inotify::Reader::new(self.events.as_fd(), &mut buffer);
        while let Ok(event) = reader.next() {
            let flags = event.events();
            if flags.contains(ReadFlags::QUEUE_OVERFLOW) {
                read.lost = true;
            } else if flags.contains(ReadFlags::IGNORED) {
                read.gone.push(event.wd());
            } else if let Some(name) = event.file_name() {
                let what = if flags.intersects(ReadFlags::CREATE | ReadFlags::MOVED_TO) {
                    What::Came
                } else if flags.intersects(ReadFlags::DELETE | ReadFlags::MOVED_FROM) {
                    What::Left
                } else {
                    What::Written
                };
                read.events.push(Event {
                    place: event.wd(),
                    name: OsStr::from_bytes(name.to_bytes()).to_owned(),
                    what,
                    folder: flags.contains(ReadFlags::ISDIR),
                });
            }
        }
        read
    }
}
