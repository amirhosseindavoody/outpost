//! `file://` addresses, as language servers write paths.

use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

pub(crate) fn decode_file_uri(uri: &str) -> Result<PathBuf> {
    let rest = uri
        .strip_prefix("file://")
        .context("only local file URIs can be opened")?;
    let path = if rest.starts_with('/') {
        rest
    } else {
        rest.strip_prefix("localhost/")
            .context("file URI has a nonlocal host")?
    };
    ensure!(
        !path.contains(['?', '#']),
        "file URI contains a query or fragment"
    );
    let path = if path.starts_with('/') {
        path.to_owned()
    } else {
        format!("/{path}")
    };
    let mut bytes = Vec::with_capacity(path.len());
    let raw = path.as_bytes();
    let mut at = 0;
    while at < raw.len() {
        if raw[at] == b'%' {
            ensure!(at + 2 < raw.len(), "incomplete file URI escape");
            let high = (raw[at + 1] as char)
                .to_digit(16)
                .context("invalid file URI escape")?;
            let low = (raw[at + 2] as char)
                .to_digit(16)
                .context("invalid file URI escape")?;
            bytes.push((high * 16 + low) as u8);
            at += 3;
        } else {
            bytes.push(raw[at]);
            at += 1;
        }
    }
    ensure!(!bytes.contains(&0), "file URI contains a NUL byte");
    from_uri_path(bytes)
}

/// `/home/me`, or `C:/Users/me` from `/c:/Users/me`.
fn from_uri_path(bytes: Vec<u8>) -> Result<PathBuf> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        Ok(PathBuf::from(std::ffi::OsString::from_vec(bytes)))
    }
    #[cfg(windows)]
    {
        let text = String::from_utf8(bytes).context("file URI path must be UTF-8")?;
        let mut path = text.trim_start_matches('/').to_owned();
        if let Some(drive) = path.get_mut(..1) {
            drive.make_ascii_uppercase();
        }
        Ok(PathBuf::from(path))
    }
}

pub fn file_uri(path: &Path) -> Result<String> {
    ensure!(path.is_absolute(), "language server path must be absolute");
    let mut uri = String::from(if cfg!(windows) { "file:///" } else { "file://" });
    for (at, &byte) in path.as_os_str().as_encoded_bytes().iter().enumerate() {
        if cfg!(windows) && byte == b'\\' {
            uri.push('/');
        } else if byte.is_ascii_alphanumeric()
            || b"/-._~".contains(&byte)
            || (cfg!(windows) && at == 1 && byte == b':')
        {
            uri.push(char::from(byte));
        } else {
            use std::fmt::Write;
            write!(uri, "%{byte:02X}")?;
        }
    }
    Ok(uri)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_comes_back_whole() {
        let path = if cfg!(windows) { "C:/a b/é.rs" } else { "/a b/é.rs" };
        let uri = file_uri(Path::new(path)).unwrap();
        assert!(uri.starts_with("file:///") && uri.ends_with("a%20b/%C3%A9.rs"), "{uri}");
        assert_eq!(decode_file_uri(&uri).unwrap(), Path::new(path));
        assert!(decode_file_uri("file://elsewhere/x").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_drive_is_written_in_every_way() {
        for uri in ["file:///c:/work/a.rs", "file:///c%3A/work/a.rs", "file:///C:/work/a.rs"] {
            assert_eq!(decode_file_uri(uri).unwrap(), Path::new("C:/work/a.rs"));
        }
        assert_eq!(file_uri(Path::new(r"C:\work\a.rs")).unwrap(), "file:///C:/work/a.rs");
    }
}
