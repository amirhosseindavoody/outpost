//! Formatting a whole file with the formatter its project uses: Prettier,
//! Black, gofmt and others, each a row of [`FORMATTERS`]. The text goes to the
//! program's standard input and the result comes back on its output, so the
//! file itself is never touched.

use anyhow::{Context, Result, bail};
use outpost_protocol::{Response, format::FormatChoice};
use rustix::process::{Pid, Signal, kill_process_group};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// How long a formatter may take.
const TIMEOUT: Duration = Duration::from_secs(20);
/// How long a project's environment is kept before it is read again.
const ENVIRONMENT_AGE: Duration = Duration::from_secs(60);
const OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;

pub struct Formatter {
    pub name: &'static str,
    program: &'static str,
    extensions: &'static [&'static str],
    /// `{path}` is the file's path in the workspace.
    args: &'static [&'static str],
    /// Files that show the project chose this formatter, and the text to find
    /// in them (empty: the file is enough).
    configured: &'static [(&'static str, &'static str)],
}

/// For an extension, the first row that fits wins.
#[rustfmt::skip]
const FORMATTERS: &[Formatter] = &[
    Formatter {
        name: "prettier",
        program: "prettier",
        extensions: &["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "json5", "jsonc", "css", "scss", "less", "html", "vue", "md", "mdx", "yaml", "yml", "graphql", "hbs"],
        args: &["--stdin-filepath", "{path}"],
        configured: &[
            (".prettierrc", ""), (".prettierrc.json", ""), (".prettierrc.yaml", ""), (".prettierrc.yml", ""),
            (".prettierrc.js", ""), (".prettierrc.cjs", ""), (".prettierrc.mjs", ""), (".prettierrc.toml", ""),
            ("prettier.config.js", ""), ("prettier.config.cjs", ""), ("prettier.config.mjs", ""), ("prettier.config.ts", ""),
            ("package.json", "\"prettier\""),
        ],
    },
    Formatter { name: "black", program: "black", extensions: &["py", "pyi"], args: &["-q", "--stdin-filename", "{path}", "-"], configured: &[("pyproject.toml", "[tool.black]")] },
    Formatter { name: "ruff", program: "ruff", extensions: &["py", "pyi"], args: &["format", "--stdin-filename", "{path}", "-"], configured: &[("ruff.toml", ""), (".ruff.toml", ""), ("pyproject.toml", "[tool.ruff")] },
    Formatter { name: "gofmt", program: "gofmt", extensions: &["go"], args: &[], configured: &[("go.mod", "")] },
    Formatter { name: "rustfmt", program: "rustfmt", extensions: &["rs"], args: &["--emit", "stdout", "--edition", "2024"], configured: &[] },
    Formatter { name: "clang-format", program: "clang-format", extensions: &["c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx", "m", "mm", "proto", "cu"], args: &["--assume-filename={path}"], configured: &[] },
    Formatter { name: "shfmt", program: "shfmt", extensions: &["sh", "bash"], args: &["-filename", "{path}"], configured: &[] },
    Formatter { name: "stylua", program: "stylua", extensions: &["lua"], args: &["--stdin-filepath", "{path}", "-"], configured: &[("stylua.toml", ""), (".stylua.toml", "")] },
    Formatter { name: "taplo", program: "taplo", extensions: &["toml"], args: &["format", "--stdin-filepath", "{path}", "-"], configured: &[("taplo.toml", ""), (".taplo.toml", "")] },
    Formatter { name: "zig", program: "zig", extensions: &["zig"], args: &["fmt", "--stdin"], configured: &[] },
    Formatter { name: "terraform", program: "terraform", extensions: &["tf", "tfvars"], args: &["fmt", "-"], configured: &[] },
];

fn extension(path: &str) -> Option<String> {
    Path::new(path)
        .extension()?
        .to_str()
        .map(str::to_ascii_lowercase)
}

pub fn respond(
    workspace: &crate::workspace::Workspace,
    path: &str,
    text: &str,
    choice: &FormatChoice,
) -> Result<Response> {
    let root = workspace.path();
    anyhow::ensure!(
        crate::trust::is_trusted(root),
        "formatters run only in trusted workspaces"
    );
    anyhow::ensure!(
        Path::new(path)
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_))),
        "path must stay inside the workspace"
    );
    let (formatter, text) = match format(root, path, text, choice)? {
        Some((name, text)) => (Some(name), text),
        None => (None, String::new()),
    };
    Ok(Response::Formatted { formatter, text })
}

/// `text` formatted for `path`, with the formatter's name; `None` when no
/// formatter takes it. Runs a program, so only for a trusted workspace.
pub fn format(
    root: &Path,
    path: &str,
    text: &str,
    choice: &FormatChoice,
) -> Result<Option<(String, String)>> {
    let Some(extension) = extension(path) else {
        return Ok(None);
    };
    let mut fits = FORMATTERS
        .iter()
        .filter(|formatter| formatter.extensions.contains(&extension.as_str()));
    let environment = environment(root);
    let found = match choice {
        FormatChoice::Named { name } => {
            let formatter = fits
                .find(|formatter| formatter.name == name)
                .with_context(|| format!("{name} does not format .{extension} files here"))?;
            let program = program(root, path, formatter, &environment)
                .with_context(|| format!("{name} is not installed"))?;
            Some((formatter, program))
        }
        FormatChoice::Project => fits.find_map(|formatter| {
            chosen_by_project(root, path, formatter)
                .then(|| program(root, path, formatter, &environment))
                .flatten()
                .map(|program| (formatter, program))
        }),
        FormatChoice::Any => fits.find_map(|formatter| {
            program(root, path, formatter, &environment).map(|program| (formatter, program))
        }),
    };
    let Some((formatter, program)) = found else {
        return Ok(None);
    };
    let args = formatter.args.iter().map(|arg| arg.replace("{path}", path));
    let mut command = Command::new(program);
    command.args(args).current_dir(root).envs(environment);
    let output = run(command, text).with_context(|| formatter.name)?;
    if output.is_empty() && !text.trim().is_empty() {
        bail!("{} returned no text", formatter.name);
    }
    Ok(Some((
        formatter.name.to_owned(),
        output.replace("\r\n", "\n"),
    )))
}

/// The folders from the file's own up to the workspace root.
fn folders(root: &Path, path: &str) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = Path::new(path)
        .ancestors()
        .skip(1)
        .map(|folder| root.join(folder))
        .collect();
    if folders.is_empty() {
        folders.push(root.to_owned());
    }
    folders
}

fn chosen_by_project(root: &Path, path: &str, formatter: &Formatter) -> bool {
    folders(root, path).iter().any(|folder| {
        formatter.configured.iter().any(|(file, text)| {
            let file = folder.join(file);
            if text.is_empty() {
                file.is_file()
            } else {
                std::fs::read_to_string(file).is_ok_and(|content| content.contains(text))
            }
        })
    })
}

/// The project's own copy of the program, or the one on its PATH.
fn program(
    root: &Path,
    path: &str,
    formatter: &Formatter,
    environment: &[(String, String)],
) -> Option<PathBuf> {
    let runs = |file: &PathBuf| {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(file)
            .is_ok_and(|found| found.is_file() && found.permissions().mode() & 0o111 != 0)
    };
    folders(root, path)
        .into_iter()
        .map(|folder| folder.join("node_modules/.bin").join(formatter.program))
        .find(runs)
        .or_else(|| {
            let search = environment
                .iter()
                .find(|(name, _)| name == "PATH")
                .map(|(_, value)| value.into())
                .or_else(|| std::env::var_os("PATH"))?;
            std::env::split_paths(&search)
                .filter(|folder| folder.is_absolute())
                .map(|folder| folder.join(formatter.program))
                .find(runs)
        })
}

type Environment = Vec<(String, String)>;

/// The environment a terminal of the workspace has, kept for a minute since
/// some tools take a while to say it.
fn environment(root: &Path) -> Environment {
    static KEPT: LazyLock<Mutex<HashMap<PathBuf, (Instant, Environment)>>> =
        LazyLock::new(Mutex::default);
    let now = Instant::now();
    if let Some((read, environment)) = KEPT.lock().unwrap().get(root)
        && now.duration_since(*read) < ENVIRONMENT_AGE
    {
        return environment.clone();
    }
    let environment = crate::trust::terminal_env(root, crate::trust::choice_for(root));
    let mut kept = KEPT.lock().unwrap();
    kept.retain(|_, (read, _)| now.duration_since(*read) < ENVIRONMENT_AGE);
    kept.insert(root.to_owned(), (now, environment.clone()));
    environment
}

/// Runs a filter over `text`. The program is stopped, with what it started,
/// when it takes too long.
fn run(mut command: Command, text: &str) -> Result<String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()?;
    let mut stdin = child.stdin.take().context("no input")?;
    let mut stdout = child.stdout.take().context("no output")?;
    let mut stderr = child.stderr.take().context("no output")?;
    std::thread::scope(|scope| {
        scope.spawn(move || {
            // A program that stops reading early says why on its error output.
            let _ = stdin.write_all(text.as_bytes());
        });
        let output = scope.spawn(move || {
            let mut bytes = Vec::new();
            let read = stdout
                .by_ref()
                .take(OUTPUT_LIMIT + 1)
                .read_to_end(&mut bytes);
            read.map(|_| bytes)
        });
        let errors = scope.spawn(move || {
            let mut bytes = Vec::new();
            let _ = stderr.by_ref().take(64 * 1024).read_to_end(&mut bytes);
            String::from_utf8_lossy(&bytes).trim().to_owned()
        });
        let started = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break Some(status);
            }
            if started.elapsed() > TIMEOUT {
                let _ = kill_process_group(Pid::from_child(&child), Signal::KILL);
                child.wait()?;
                break None;
            }
            std::thread::sleep(Duration::from_millis(2));
        };
        let output = output.join().expect("the reader does not panic")?;
        let errors = errors.join().expect("the reader does not panic");
        match status {
            None => bail!("took longer than {} seconds", TIMEOUT.as_secs()),
            Some(status) if !status.success() => {
                let line: String = errors.lines().take(3).collect::<Vec<_>>().join(" ");
                bail!(
                    "{}",
                    if line.is_empty() {
                        status.to_string()
                    } else {
                        line
                    }
                )
            }
            Some(_) => {}
        }
        if output.len() as u64 > OUTPUT_LIMIT {
            bail!("returned too much text");
        }
        String::from_utf8(output).context("returned text that is not UTF-8")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn project(name: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("outpost-format-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("web/src")).unwrap();
        root
    }

    fn tool(folder: &Path, name: &str, script: &str) {
        std::fs::create_dir_all(folder).unwrap();
        let file = folder.join(name);
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    #[test]
    fn a_project_formatter_runs_from_the_nearest_node_modules() {
        let root = project("prettier");
        tool(
            &root.join("web/node_modules/.bin"),
            "prettier",
            "[ \"$1\" = --stdin-filepath ] && [ \"$2\" = 'web/src/a b.ts' ] && tr a-z A-Z",
        );
        let format = |choice| format(&root, "web/src/a b.ts", "let x;\n", &choice).unwrap();
        assert_eq!(format(FormatChoice::Project), None);
        assert_eq!(
            format(FormatChoice::Any),
            Some(("prettier".into(), "LET X;\n".into()))
        );
        std::fs::write(root.join("web/package.json"), "{\"prettier\":{}}").unwrap();
        assert!(format(FormatChoice::Project).is_some());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failing_formatter_says_why_and_loses_no_text() {
        let root = project("fails");
        let bin = root.join("node_modules/.bin");
        let any = |text: &str| {
            format(&root, "a.css", text, &FormatChoice::Any).map_err(|error| format!("{error:#}"))
        };
        tool(&bin, "prettier", "echo 'a.css: bad brace' >&2; exit 2");
        assert_eq!(any("a{"), Err("prettier: a.css: bad brace".into()));
        tool(&bin, "prettier", "cat >/dev/null");
        assert_eq!(any("a{}"), Err("prettier returned no text".into()));
        assert_eq!(any("\n"), Ok(Some(("prettier".into(), String::new()))));
        // More than a pipe holds, both ways.
        tool(&bin, "prettier", "cat");
        let long = "a{}\n".repeat(200_000);
        assert_eq!(any(&long).unwrap().unwrap().1, long);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_named_formatter_must_fit_the_file() {
        let root = project("named");
        let named = |path: &str, name: &str| {
            let choice = FormatChoice::Named { name: name.into() };
            format(&root, path, "x", &choice).map_err(|error| error.to_string())
        };
        assert_eq!(
            named("a.py", "gofmt"),
            Err("gofmt does not format .py files here".into())
        );
        assert_eq!(named("Makefile", "gofmt"), Ok(None));
        std::fs::remove_dir_all(root).unwrap();
    }
}
