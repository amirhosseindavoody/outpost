//! The arguments of the commands a shell sends to the open window: `open`, `run`
//! and `show`. `outpost` and `outpostd` both take them, so a terminal on a remote
//! host can reach the window that is connected to its daemon.

use crate::ClientCommand;

pub const OPEN_USAGE: &str = "Usage: outpost open [--wait] <file[:line[:col]] | file line [col] | folder | http(s)://url>";
pub const RUN_USAGE: &str = "Usage: outpost run <action-id>";
pub const SHOW_USAGE: &str = "Usage: outpost show [--title T]";

/// `outpost open`: the file, its line and column, and whether to wait for its tab to close.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenRequest {
    pub path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub wait: bool,
}

impl OpenRequest {
    /// The command for a window, with `path` replaced by its absolute form.
    pub fn command(&self, absolute: String) -> ClientCommand {
        if self.line.is_none() && std::path::Path::new(&absolute).is_dir() {
            return ClientCommand::OpenFolder { path: absolute };
        }
        ClientCommand::Open {
            path: absolute,
            line: self.line,
            column: self.column,
            wait: self.wait,
        }
    }
}

pub fn parse_open(args: &[String]) -> Result<OpenRequest, &'static str> {
    let wait = args.iter().any(|arg| arg == "--wait");
    let words: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .filter(|arg| *arg != "--wait")
        .collect();
    let number = |word: &str| word.parse::<u32>().map_err(|_| OPEN_USAGE);
    let (path, line, column) = match words[..] {
        [location] => split_file_location(location),
        [path, line] => (path.to_owned(), Some(number(line)?), None),
        [path, line, column] => (
            path.to_owned(),
            Some(number(line)?),
            Some(number(column)?),
        ),
        _ => return Err(OPEN_USAGE),
    };
    Ok(OpenRequest {
        path,
        line,
        column,
        wait,
    })
}

/// The web link `outpost open` was given, when its one argument is an
/// `http:` or `https:` URL: the window offers to open it in the browser.
pub fn parse_open_url(args: &[String]) -> Option<String> {
    let [url] = args else { return None };
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))?;
    (!rest.is_empty() && url.len() <= 8192 && !url.chars().any(char::is_control))
        .then(|| url.clone())
}

pub fn parse_run(args: &[String]) -> Result<String, &'static str> {
    match args {
        [action] => Ok(action.clone()),
        _ => Err(RUN_USAGE),
    }
}

/// The title `outpost show` gives its buffer: `--title T`, `--title=T`, or `outpost`.
pub fn parse_show_title(args: &[String]) -> Result<String, &'static str> {
    let mut title = "outpost".to_owned();
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if arg == "--title" {
            title = args.get(index + 1).ok_or(SHOW_USAGE)?.clone();
            index += 2;
        } else if let Some(value) = arg.strip_prefix("--title=") {
            if value.is_empty() {
                return Err(SHOW_USAGE);
            }
            title = value.to_owned();
            index += 1;
        } else {
            return Err(SHOW_USAGE);
        }
    }
    Ok(title)
}

/// Splits `path:line:col` or `path:line`; anything else is all path.
pub fn split_file_location(arg: &str) -> (String, Option<u32>, Option<u32>) {
    let Some((head, tail)) = arg.rsplit_once(':') else {
        return (arg.to_owned(), None, None);
    };
    let Ok(tail_value) = tail.parse::<u32>() else {
        return (arg.to_owned(), None, None);
    };
    if head.is_empty() || tail.is_empty() {
        return (arg.to_owned(), None, None);
    }
    if let Some((path, line)) = head.rsplit_once(':')
        && let Ok(line_value) = line.parse::<u32>()
        && !path.is_empty()
        && !line.is_empty()
    {
        return (path.to_owned(), Some(line_value), Some(tail_value));
    }
    (head.to_owned(), Some(tail_value), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|item| (*item).to_owned()).collect()
    }

    #[test]
    fn splits_a_path_line_and_column() {
        assert_eq!(
            split_file_location("src/main.rs"),
            ("src/main.rs".into(), None, None)
        );
        assert_eq!(
            split_file_location("src/main.rs:12"),
            ("src/main.rs".into(), Some(12), None)
        );
        assert_eq!(
            split_file_location("src/main.rs:12:4"),
            ("src/main.rs".into(), Some(12), Some(4))
        );
        assert_eq!(
            split_file_location("src/main.rs:abc"),
            ("src/main.rs:abc".into(), None, None)
        );
    }

    #[test]
    fn parses_open_run_and_show() {
        let open = parse_open(&args(&["--wait", "a.rs:3"])).unwrap();
        assert_eq!(open.path, "a.rs");
        assert_eq!(open.line, Some(3));
        assert!(open.wait);
        assert_eq!(parse_open(&args(&[])), Err(OPEN_USAGE));
        assert_eq!(parse_open(&args(&["a", "b"])), Err(OPEN_USAGE));
        assert_eq!(parse_open(&args(&["a", "1", "2", "3"])), Err(OPEN_USAGE));
        let apart = parse_open(&args(&["a b.rs", "12", "4", "--wait"])).unwrap();
        assert_eq!(
            (apart.path.as_str(), apart.line, apart.column, apart.wait),
            ("a b.rs", Some(12), Some(4), true)
        );
    }

    #[test]
    fn a_folder_opens_as_a_workspace() {
        let folder = std::env::temp_dir().to_str().unwrap().to_owned();
        let open = parse_open(&args(&[&folder])).unwrap();
        assert_eq!(
            open.command(folder.clone()),
            ClientCommand::OpenFolder { path: folder }
        );
        assert_eq!(parse_run(&args(&["save"])), Ok("save".into()));
        assert_eq!(parse_run(&args(&[])), Err(RUN_USAGE));
        assert_eq!(parse_show_title(&args(&[])), Ok("outpost".into()));
        assert_eq!(
            parse_show_title(&args(&["--title", "Log"])),
            Ok("Log".into())
        );
        assert_eq!(parse_show_title(&args(&["--title=Log"])), Ok("Log".into()));
        assert_eq!(parse_show_title(&args(&["--title="])), Err(SHOW_USAGE));
        assert_eq!(parse_show_title(&args(&["--nope"])), Err(SHOW_USAGE));
    }
}

#[cfg(test)]
mod url_tests {
    use super::parse_open_url;

    #[test]
    fn only_one_http_or_https_argument_is_a_url() {
        let one = |value: &str| vec![value.to_owned()];
        assert_eq!(
            parse_open_url(&one("https://example.com/a?b=1")),
            Some("https://example.com/a?b=1".into())
        );
        assert_eq!(parse_open_url(&one("HTTP://x")), Some("HTTP://x".into()));
        assert_eq!(parse_open_url(&one("src/main.rs")), None);
        assert_eq!(parse_open_url(&one("https://")), None);
        assert_eq!(parse_open_url(&one("javascript:alert(1)")), None);
        assert_eq!(parse_open_url(&one("https://a\nb")), None);
        assert_eq!(parse_open_url(&["--wait".into(), "https://x".into()]), None);
    }
}
