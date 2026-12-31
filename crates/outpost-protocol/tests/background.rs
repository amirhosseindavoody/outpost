//! No program that outpost starts in the background opens a window.

use std::fs;
use std::path::{Path, PathBuf};

/// Where a program is started in another way, and why that shows no window.
const OTHERS: [(&str, &str); 4] = [
    ("crates/outpost-protocol/src/local/background.rs", "it is the way"),
    ("crates/outpost-protocol/src/local/detached.rs", "asks for no window itself"),
    ("crates/outpostd/src/host.rs", "a group of its own asks for no window too"),
    ("crates/outpostd/src/shell.rs", "a terminal's shell has the terminal"),
];

fn sources(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") && path.file_stem().unwrap() != "tests" {
            found.push(path);
        }
    }
}

/// The part of a file before its tests, which come last.
fn without_tests(text: &str) -> &str {
    let tests = text.match_indices("\n#[cfg(").find(|(at, _)| {
        let mut lines = text[at + 1..].lines().skip_while(|line| line.starts_with("#["));
        let gate = text[at + 1..].lines().next().unwrap_or_default();
        gate.contains("test") && lines.next().is_some_and(|line| line.starts_with("mod tests"))
    });
    tests.map_or(text, |(at, _)| &text[..at])
}

#[test]
fn every_program_starts_through_background() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut found = Vec::new();
    for folder in ["crates/outpost-protocol/src", "crates/outpostd/src", "crates/outpost/src", "ext/outpost-native/src", "windows/src"] {
        sources(&root.join(folder), &mut found);
    }
    assert!(found.len() > 100, "only {} source files", found.len());
    let mut wrong = Vec::new();
    for path in found {
        let name = path.strip_prefix(&root).unwrap().to_str().unwrap().replace('\\', "/");
        if OTHERS.iter().any(|(other, _)| *other == name) {
            continue;
        }
        let text = fs::read_to_string(&path).unwrap();
        for (index, line) in without_tests(&text).lines().enumerate() {
            if ["Command::new(", "CommandBuilder::new(", "CreateProcess", "creation_flags("].iter().any(|way| line.contains(way)) {
                wrong.push(format!("{name}:{}: {}", index + 1, line.trim()));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "On Windows these may open a terminal window for a moment. Start them with outpost_protocol::local::background:\n{}",
        wrong.join("\n")
    );
}

/// The test starts itself twice over: first as a program without a console, as
/// outpost's window is, and from that one as the program in the background.
#[cfg(windows)]
#[test]
fn a_program_in_the_background_has_no_window() {
    use std::os::windows::process::CommandExt as _;
    use windows_sys::Win32::System::Console::{GetConsoleCP, GetConsoleWindow};
    use windows_sys::Win32::System::Threading::DETACHED_PROCESS;

    const ROLE: &str = "OUTPOST_TEST_BACKGROUND";
    const NAME: &str = "a_program_in_the_background_has_no_window";
    let this = std::env::current_exe().unwrap();
    // SAFETY: neither takes anything.
    let (console, window) = unsafe { (GetConsoleCP() != 0, !GetConsoleWindow().is_null()) };
    let again = |mut command: std::process::Command, role: &str| {
        let output = command.args([NAME, "--exact", "--nocapture"]).env(ROLE, role).output().unwrap();
        String::from_utf8_lossy(&output.stdout).into_owned()
    };
    match std::env::var(ROLE).as_deref() {
        Ok("window") => {
            assert!(!console);
            println!("{}", again(outpost_protocol::local::background(&this), "background"));
            println!("{}", again(std::process::Command::new(&this), "plain"));
        }
        Ok(role) => println!("{role}: console {console}, window {window}"),
        Err(_) => {
            let mut command = std::process::Command::new(&this);
            command.creation_flags(DETACHED_PROCESS);
            let told = again(command, "window");
            assert!(told.contains("background: console true, window false"), "{told}");
            // What it is there against, so that this test can tell the two apart.
            assert!(told.contains("plain: console true, window true"), "{told}");
        }
    }
}
