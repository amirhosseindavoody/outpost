//! Reads documents for the window: PDF pages through poppler's programs,
//! LaTeX through the TeX the host has, and Word and spreadsheet files with
//! code of its own, so that they open with nothing installed.

mod latex;
mod pdf;
mod sheet;
mod word;

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::{DocumentOp, DocumentReply, Response};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;

/// Larger files are refused: their readers hold them in memory.
const LARGEST: u64 = 200 * 1024 * 1024;

/// `path` of the workspace at `root` as a real file, links followed, which
/// must stay inside it.
fn real_file(root: &Path, path: &str) -> Result<PathBuf> {
    let file = crate::host::canonicalize(root.join(path))
        .with_context(|| format!("no file {path}"))?;
    ensure!(file.starts_with(crate::host::canonicalize(root)?), "{path} leads outside the workspace");
    let meta = fs::metadata(&file)?;
    ensure!(meta.is_file(), "{path} is not a file");
    ensure!(
        meta.len() <= LARGEST,
        "{path} is larger than {} MB, the most this viewer reads",
        LARGEST / 1024 / 1024
    );
    Ok(file)
}

pub fn serve(root: &Path, path: &str, op: DocumentOp) -> Result<Response> {
    Ok(Response::Document { reply: read(root, path, op)? })
}

fn read(root: &Path, path: &str, op: DocumentOp) -> Result<DocumentReply> {
    let file = real_file(root, path)?;
    let pdf = |typeset: bool| if typeset { latex::output(root, &file) } else { Ok(file.clone()) };
    match op {
        DocumentOp::Pages { typeset } => Ok(DocumentReply::Pages { pages: pdf::pages(&pdf(typeset)?)? }),
        DocumentOp::Page { page, width, typeset } => {
            Ok(DocumentReply::Page { data: pdf::page(&pdf(typeset)?, page, width)? })
        }
        DocumentOp::Typeset => {
            ensure!(
                crate::trust::is_trusted(root),
                "Trust this workspace to typeset its LaTeX files: that runs programs on them"
            );
            latex::typeset(root, &file)
        }
        DocumentOp::Word => word::read(&file),
        DocumentOp::Sheet { sheet, first, count } => sheet::read(&file, sheet, first, count),
    }
}

/// Runs `command` for at most `time`, keeping what it prints. Its output goes
/// through files, so a program that prints much can't block.
fn run(command: &mut Command, time: Duration) -> Result<Output> {
    use std::io::{Read, Seek};
    let program = command.get_program().to_string_lossy().into_owned();
    let mut stdout = tempfile::tempfile()?;
    let mut stderr = tempfile::tempfile()?;
    let mut child = match command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?)
        .spawn()
    {
        Ok(child) => child,
        Err(error) => return Err(anyhow::Error::new(error).context(format!("run {program}"))),
    };
    let until = std::time::Instant::now() + time;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if std::time::Instant::now() >= until {
            let _ = child.kill();
            let _ = child.wait();
            bail!("{program} took longer than {} seconds", time.as_secs());
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let read = |file: &mut fs::File| -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        file.rewind()?;
        file.read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    Ok(Output { status, stdout: read(&mut stdout)?, stderr: read(&mut stderr)? })
}

/// Whether `error` says that the program isn't on this host.
fn not_installed(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<std::io::Error>()
        .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}

#[cfg(test)]
mod tests;
