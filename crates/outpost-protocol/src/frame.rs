//! How a message travels: its size, then itself as JSON.

use serde::{Serialize, de::DeserializeOwned};
use std::io::{self, Read, Write};

pub const MAX_FRAME: usize = 8 * 1024 * 1024;

/// Returns None only for EOF at a frame boundary.
pub fn read_frame<T: DeserializeOwned>(mut reader: impl Read) -> io::Result<Option<T>> {
    let mut header = [0; 4];
    if reader.read(&mut header[..1])? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut header[1..])?;
    let len = u32::from_be_bytes(header) as usize;
    if len == 0 || len > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid frame length",
        ));
    }
    let mut data = vec![0; len];
    reader.read_exact(&mut data)?;
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(io::Error::other)
}

pub fn write_frame<T: Serialize>(mut writer: impl Write, message: &T) -> io::Result<()> {
    let data = serde_json::to_vec(message).map_err(io::Error::other)?;
    if data.len() > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame is too large",
        ));
    }
    // In one piece, so that the size does not travel alone.
    let mut frame = Vec::with_capacity(data.len() + 4);
    frame.extend((data.len() as u32).to_be_bytes());
    frame.extend(data);
    writer.write_all(&frame)?;
    writer.flush()
}
