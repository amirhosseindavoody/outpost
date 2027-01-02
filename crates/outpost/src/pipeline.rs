//! A connection that many threads use at once. Each sends its request without
//! waiting for the answers to those before it, which on a slow link is most of
//! the time that several requests take. The daemon answers in order, so each
//! thread reads when the answers before its own are read.

use crate::{Client, RequestError};
use anyhow::{Result, anyhow};
use outpost_protocol::{Request, Response, read_frame, write_frame};
use std::io::{BufReader, Read, Write};
use std::sync::{Condvar, Mutex, MutexGuard};

struct Sending {
    output: Box<dyn Write + Send>,
    /// How many requests went out.
    sent: u64,
}

struct Receiving {
    input: BufReader<Box<dyn Read + Send>>,
    /// How many answers came in.
    received: u64,
    /// Why no more come.
    ended: Option<String>,
}

type Shutdown = Box<dyn FnOnce() + Send>;

pub struct Pipeline {
    sending: Mutex<Sending>,
    receiving: Mutex<Receiving>,
    next: Condvar,
    shutdown: Mutex<Option<Shutdown>>,
    root: String,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Client {
    pub fn pipeline(mut self) -> Pipeline {
        Pipeline {
            sending: Mutex::new(Sending {
                output: std::mem::replace(&mut self.output, Box::new(std::io::sink())),
                sent: 0,
            }),
            receiving: Mutex::new(Receiving {
                input: std::mem::replace(&mut self.input, BufReader::new(Box::new(std::io::empty()))),
                received: 0,
                ended: None,
            }),
            next: Condvar::new(),
            shutdown: Mutex::new(self.shutdown.take()),
            root: std::mem::take(&mut self.root),
        }
    }
}

impl Pipeline {
    pub fn root(&self) -> &str {
        &self.root
    }

    pub fn request(&self, request: Request) -> Result<Response> {
        let turn = {
            let mut sending = lock(&self.sending);
            // A request that did not go out whole leaves nothing behind it readable.
            write_frame(&mut sending.output, &request).map_err(|error| {
                self.close();
                RequestError::Transport(error.into())
            })?;
            sending.sent += 1;
            sending.sent - 1
        };
        let mut receiving = lock(&self.receiving);
        while receiving.received != turn && receiving.ended.is_none() {
            receiving = self.next.wait(receiving).unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        if let Some(reason) = &receiving.ended {
            return Err(RequestError::Transport(anyhow!("{reason}")).into());
        }
        let answer = read_frame(&mut receiving.input);
        receiving.received += 1;
        let answer = match answer {
            Ok(Some(answer)) => Ok(answer),
            Ok(None) => Err(anyhow!("outpostd closed the connection")),
            Err(error) => Err(error.into()),
        };
        if let Err(error) = &answer {
            receiving.ended = Some(format!("{error:#}"));
        }
        self.next.notify_all();
        match answer.map_err(RequestError::Transport)? {
            Response::Error { message } => Err(RequestError::Daemon(message).into()),
            answer => Ok(answer),
        }
    }

    /// Ends the connection, also for the threads that wait for an answer.
    pub fn close(&self) {
        let shutdown = lock(&self.shutdown).take();
        if let Some(shutdown) = shutdown {
            shutdown();
        }
    }
}

impl Drop for Pipeline {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Shutdown, TcpListener, TcpStream};
    use std::sync::Arc;
    use std::thread;

    fn connected() -> (Pipeline, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let near = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let far = listener.accept().unwrap().0;
        let closer = near.try_clone().unwrap();
        let client = Client::new(near.try_clone().unwrap(), near, move || {
            let _ = closer.shutdown(Shutdown::Both);
        });
        (client.pipeline(), far)
    }

    #[test]
    fn requests_go_out_before_the_first_is_answered_and_each_gets_its_own_answer() {
        let (pipeline, mut far) = connected();
        let pipeline = Arc::new(pipeline);
        let asking: Vec<_> = (0..8)
            .map(|number| {
                let pipeline = pipeline.clone();
                thread::spawn(move || (number, pipeline.request(Request::Read { path: number.to_string() })))
            })
            .collect();
        // All are here although none was answered.
        let asked: Vec<String> = (0..8)
            .map(|_| match read_frame(&mut far).unwrap() {
                Some(Request::Read { path }) => path,
                other => panic!("{other:?}"),
            })
            .collect();
        for path in asked {
            let answer = if path == "3" { Response::Error { message: path } } else { Response::File { text: path } };
            write_frame(&mut far, &answer).unwrap();
        }
        for thread in asking {
            match thread.join().unwrap() {
                (3, answer) => assert_eq!(answer.unwrap_err().to_string(), "3"),
                (number, Ok(Response::File { text })) => assert_eq!(text, number.to_string()),
                (number, other) => panic!("{number}: {other:?}"),
            }
        }
    }

    #[test]
    fn everyone_who_waits_hears_that_the_connection_ended() {
        for by_us in [true, false] {
            let (pipeline, far) = connected();
            let pipeline = Arc::new(pipeline);
            let asking: Vec<_> = (0..3)
                .map(|_| {
                    let pipeline = pipeline.clone();
                    thread::spawn(move || pipeline.request(Request::DaemonStatus))
                })
                .collect();
            let mut input = far.try_clone().unwrap();
            for _ in 0..3 {
                read_frame::<Request>(&mut input).unwrap();
            }
            if by_us {
                pipeline.close();
            } else {
                far.shutdown(Shutdown::Both).unwrap();
            }
            for thread in asking {
                assert!(crate::is_transport_error(&thread.join().unwrap().unwrap_err()));
            }
        }
    }
}
