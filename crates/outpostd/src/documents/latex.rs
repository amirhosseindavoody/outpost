//! Typesets a LaTeX file with the TeX the host has, into a folder of the
//! user's cache, so that nothing is written beside the source.

use super::{not_installed, run};
use anyhow::{Context, Result, bail};
use outpost_protocol::{DocumentReply, TypesetMessage};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const TIME: Duration = Duration::from_secs(90);
const MOST_MESSAGES: usize = 50;

/// One run at a time: two of the same file would write over each other.
static RUN: Mutex<()> = Mutex::new(());

/// The file to typeset: `% !TEX root = ../main.tex` near the top of a
/// chapter names the document it is part of.
fn main_file(root: &Path, file: &Path) -> PathBuf {
    static ROOT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^\s*%\s*!\s*TEX\s+root\s*=\s*(\S.*?)\s*$").expect("a valid pattern"));
    let text = fs::read_to_string(file).unwrap_or_default();
    let head: String = text.lines().take(20).collect::<Vec<_>>().join("\n");
    ROOT.captures(&head)
        .and_then(|found| crate::host::canonicalize(file.parent()?.join(&found[1])).ok())
        .filter(|main| main.starts_with(root) && main.is_file())
        .unwrap_or_else(|| file.to_owned())
}

fn folder(main: &Path) -> Result<PathBuf> {
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".cache")))
        .context("this host has no cache folder")?;
    let hash = Sha256::digest(main.as_os_str().as_encoded_bytes());
    let name: String = hash.iter().take(12).map(|byte| format!("{byte:02x}")).collect();
    Ok(cache.join("outpost/latex").join(name))
}

/// The PDF of `file`'s last run.
pub(super) fn output(root: &Path, file: &Path) -> Result<PathBuf> {
    let main = main_file(&crate::host::canonicalize(root)?, file);
    let pdf = folder(&main)?.join("out.pdf");
    if !pdf.is_file() {
        bail!("this file has not been typeset yet");
    }
    Ok(pdf)
}

/// The programs to try, best first, with what they need to write into `out`.
/// None may run commands of the document (`-no-shell-escape`), and latexmk
/// reads no `latexmkrc`, which is a program too.
fn commands(main: &Path, out: &Path) -> Vec<(&'static str, Vec<String>, usize)> {
    let out = out.to_string_lossy().into_owned();
    let name = main.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let plain = |out: &str| {
        vec![
            "-interaction=nonstopmode".to_owned(),
            "-file-line-error".to_owned(),
            "-no-shell-escape".to_owned(),
            "-jobname=out".to_owned(),
            format!("-output-directory={out}"),
            name.clone(),
        ]
    };
    vec![
        ("tectonic", vec!["--outdir".into(), out.clone(), "--untrusted".into(), "--keep-logs".into(), name.clone()], 1),
        (
            "latexmk",
            vec![
                "-norc".into(),
                "-pdf".into(),
                "-interaction=nonstopmode".into(),
                "-file-line-error".into(),
                "-no-shell-escape".into(),
                "-jobname=out".into(),
                format!("-outdir={out}"),
                name.clone(),
            ],
            1,
        ),
        // Twice, so that references and the table of contents settle.
        ("pdflatex", plain(&out), 2),
        ("xelatex", plain(&out), 2),
    ]
}

pub(super) fn typeset(root: &Path, file: &Path) -> Result<DocumentReply> {
    let _one = RUN.lock().unwrap_or_else(|error| error.into_inner());
    let root = crate::host::canonicalize(root)?;
    let main = main_file(&root, file);
    let out = folder(&main)?;
    fs::create_dir_all(&out)?;
    let pdf = out.join("out.pdf");
    let before = fs::metadata(&pdf).and_then(|meta| meta.modified()).ok();
    for (program, args, times) in commands(&main, &out) {
        let mut last = None;
        for _ in 0..times {
            let mut command = Command::new(program);
            command
                .args(&args)
                .current_dir(main.parent().context("the file has no folder")?)
                // TeX itself then refuses to read or write outside its folders.
                .env("openout_any", "p")
                .env("max_print_line", "1000");
            match run(&mut command, TIME) {
                Ok(output) => last = Some(output),
                Err(error) if not_installed(&error) => break,
                Err(error) => return Err(error),
            }
        }
        let Some(output) = last else {
            continue;
        };
        if program == "tectonic" {
            let made = out.join(main.file_name().unwrap_or_default()).with_extension("pdf");
            if made.is_file() {
                fs::rename(made, &pdf)?;
            }
        }
        let said = [output.stdout, output.stderr].concat();
        let after = fs::metadata(&pdf).and_then(|meta| meta.modified()).ok();
        return Ok(DocumentReply::Typeset {
            // A run with errors often still makes most of the document.
            ok: after.is_some() && (output.status.success() || after != before),
            program: program.to_owned(),
            messages: messages(&String::from_utf8_lossy(&said), &main),
        });
    }
    bail!("LaTeX needs tectonic, latexmk or pdflatex on the workspace's host (on Debian and Ubuntu: apt install texlive-latex-recommended)")
}

/// The errors and warnings of a log. Only lines of the main file keep their
/// line number, since the window opens that one.
fn messages(log: &str, main: &Path) -> Vec<TypesetMessage> {
    static ERROR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:error: )?(?:\./)?([^\s:]+\.\w+):(\d+): (.+)$").expect("a valid pattern"));
    static WARNING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:warning: |(?:LaTeX|Package \w+) Warning: )(.+?)(?: on input line (\d+))?\.?$").expect("a valid pattern")
    });
    let name = main.file_name().unwrap_or_default().to_string_lossy();
    let mut found: Vec<TypesetMessage> = Vec::new();
    for line in log.lines() {
        let message = if let Some(parts) = ERROR.captures(line) {
            let here = parts[1] == *name;
            TypesetMessage {
                error: true,
                text: if here { parts[3].to_owned() } else { format!("{}:{}: {}", &parts[1], &parts[2], &parts[3]) },
                line: here.then(|| parts[2].parse().ok()).flatten(),
            }
        } else if let Some(text) = line.strip_prefix("! ") {
            TypesetMessage { error: true, text: text.to_owned(), line: None }
        } else if let Some(parts) = WARNING.captures(line) {
            TypesetMessage {
                error: false,
                text: parts[1].to_owned(),
                line: parts.get(2).and_then(|line| line.as_str().parse().ok()),
            }
        } else {
            continue;
        };
        if !found.contains(&message) {
            found.push(message);
        }
    }
    found.sort_by_key(|message| !message.error);
    found.truncate(MOST_MESSAGES);
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_gives_its_errors_first_with_their_lines() {
        let log = "This is pdfTeX\n./paper.tex:12: Undefined control sequence.\nl.12 \\foo\nLaTeX Warning: Reference `fig:a' on page 1 undefined on input line 30.\nparts/one.tex:4: Missing $ inserted.\nLaTeX Warning: There were undefined references.\n";
        let found = messages(log, Path::new("/w/paper.tex"));
        let told: Vec<_> = found.iter().map(|message| (message.error, message.text.as_str(), message.line)).collect();
        assert_eq!(
            told,
            [
                (true, "Undefined control sequence.", Some(12)),
                (true, "parts/one.tex:4: Missing $ inserted.", None),
                (false, "Reference `fig:a' on page 1 undefined", Some(30)),
                (false, "There were undefined references", None),
            ]
        );
    }
}
