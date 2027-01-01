//! A message for an agent: its text and what its user attached.

use super::{clip, options, process};
use crate::workspace::Workspace;
use anyhow::{Context, Result, anyhow, bail, ensure};
use outpost_protocol::{AgentAttachment, AgentAttachmentKind as Kind, AgentMessage, base64};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};

pub(super) const MAX_PROMPT: usize = 256 * 1024;
const MAX_ATTACHMENTS: usize = 32;
const MAX_IMAGE: u64 = 5 * 1024 * 1024;
const MAX_CHANGES: usize = 200 * 1024;

/// What the agent takes in a message besides text.
#[derive(Clone, Copy, Default)]
pub(super) struct Takes {
    pub images: bool,
    pub embedded: bool,
}

pub(super) fn plain(text: &str) -> AgentMessage {
    AgentMessage {
        text: text.to_owned(),
        attachments: Vec::new(),
    }
}

/// The message as it will be sent, or why it can't be.
pub(super) fn checked(
    workspace: &Workspace,
    pictures: &Path,
    message: AgentMessage,
) -> Result<AgentMessage> {
    let text = message.text.trim().to_owned();
    ensure!(
        !text.is_empty() || !message.attachments.is_empty(),
        "prompt is empty"
    );
    ensure!(!text.contains('\0'), "prompt must not contain NUL");
    ensure!(
        message.attachments.len() <= MAX_ATTACHMENTS,
        "too many attachments"
    );
    let mut size = text.len();
    let mut attachments = Vec::new();
    for mut attachment in message.attachments {
        attachment.name = clip(&attachment.name, 200);
        match (&attachment.path, &attachment.text) {
            (Some(path), _) => attachment.path = Some(workspace.relative_entry(path)?),
            (None, Some(data)) if attachment.kind == Kind::Image => {
                let path = save_picture(pictures, &attachment.name, data)?;
                attachment.path = Some(crate::host::lossy(&path));
            }
            _ => {}
        }
        let full = attachment.path.as_ref().map(|path| workspace.path().join(path));
        match attachment.kind {
            Kind::File | Kind::Folder | Kind::Image => {
                let full = full.context("an attached file needs its path")?;
                let found = std::fs::metadata(&full)
                    .with_context(|| format!("attach {}", attachment.name))?;
                ensure!(
                    found.is_dir() == (attachment.kind == Kind::Folder),
                    "{} is not what was attached",
                    attachment.name
                );
                if attachment.kind == Kind::Image {
                    ensure!(
                        picture_type(&full).is_some() && found.len() <= MAX_IMAGE,
                        "{} is not a picture of up to 5 MB",
                        attachment.name
                    );
                }
                attachment.text = None;
            }
            Kind::Changes => attachment.text = Some(changes(workspace.path())?),
            Kind::Selection | Kind::Text => {
                ensure!(attachment.text.is_some(), "the attachment has no text");
            }
        }
        size += attachment.text.as_ref().map_or(0, String::len);
        attachments.push(attachment);
    }
    ensure!(size <= MAX_PROMPT, "prompt exceeds 256 KiB");
    Ok(AgentMessage { text, attachments })
}

/// A pasted picture is in no workspace: outpost keeps it with its sessions,
/// where an agent that only takes paths can read it too.
fn save_picture(dir: &Path, name: &str, data: &str) -> Result<PathBuf> {
    ensure!(
        data.len() as u64 <= MAX_IMAGE / 3 * 4 + 4,
        "{name} is not a picture of up to 5 MB"
    );
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let bytes = base64::decode(data).map_err(|error| anyhow!("{name}: {error}"))?;
    let digest = Sha256::digest(&bytes);
    let id: String = digest[..12].iter().map(|byte| format!("{byte:02x}")).collect();
    let path = dir.join(format!("{id}.{extension}"));
    ensure!(
        picture_type(&path).is_some(),
        "{name} is not a picture an agent takes"
    );
    crate::host::private_dir(dir)?;
    if !path.exists() {
        process::create_private_file(&path)?
            .write_all(&bytes)
            .with_context(|| format!("keep {name}"))?;
    }
    Ok(path)
}

/// What the transcript keeps: everything but the attached text.
pub(super) fn kept(message: &AgentMessage) -> Vec<AgentAttachment> {
    message
        .attachments
        .iter()
        .map(|attachment| AgentAttachment {
            text: None,
            ..attachment.clone()
        })
        .collect()
}

/// The message as text alone, for an agent that takes nothing else. `text`
/// stands for the message's own, which may have the conversation before it.
pub(super) fn flat(message: &AgentMessage, text: &str) -> String {
    let mut out = text.to_owned();
    for attachment in &message.attachments {
        out.push_str(&described(attachment));
    }
    out
}

fn described(attachment: &AgentAttachment) -> String {
    let path = attachment.path.as_deref().unwrap_or("");
    match attachment.kind {
        Kind::File | Kind::Image => format!("\n\nAttached file: {path}"),
        Kind::Folder => format!("\n\nAttached folder: {path}"),
        Kind::Selection | Kind::Changes | Kind::Text => {
            let text = attachment.text.as_deref().unwrap_or("");
            // A fence longer than any in the text keeps the text whole.
            let fence = "`".repeat(longest_run(text).max(2) + 1);
            format!("\n\n{}:\n{fence}\n{text}\n{fence}", attachment.name)
        }
    }
}

fn longest_run(text: &str) -> usize {
    let (mut longest, mut run) = (0, 0);
    for ch in text.chars() {
        run = if ch == '`' { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    longest
}

/// The message as ACP content blocks.
pub(super) fn blocks(root: &Path, message: &AgentMessage, text: &str, takes: Takes) -> Vec<Value> {
    let mut text = text.to_owned();
    let mut blocks = Vec::new();
    for attachment in &message.attachments {
        match block(root, attachment, takes) {
            Some(block) => blocks.push(block),
            None => text.push_str(&described(attachment)),
        }
    }
    if !text.is_empty() {
        blocks.insert(0, json!({"type": "text", "text": text}));
    }
    blocks
}

fn block(root: &Path, attachment: &AgentAttachment, takes: Takes) -> Option<Value> {
    let path = attachment.path.as_deref();
    match attachment.kind {
        Kind::File | Kind::Folder => Some(json!({
            "type": "resource_link",
            "uri": file_uri(&root.join(path?)),
            "name": attachment.name,
        })),
        Kind::Image => {
            let full = root.join(path?);
            let mime = picture_type(&full)?;
            let bytes = takes.images.then(|| std::fs::read(&full).ok()).flatten()?;
            (bytes.len() as u64 <= MAX_IMAGE).then(|| {
                json!({"type": "image", "mimeType": mime, "data": base64::encode(&bytes)})
            })
        }
        Kind::Selection | Kind::Changes | Kind::Text => {
            if !takes.embedded {
                return None;
            }
            let uri = match path {
                Some(path) => file_uri(&root.join(path)),
                None => format!("outpost:{}", encoded(&attachment.name)),
            };
            // The name says which lines they are, which the address can't.
            let text = format!("{}\n{}", attachment.name, attachment.text.as_deref()?);
            Some(json!({
                "type": "resource",
                "resource": {"uri": uri, "mimeType": "text/plain", "text": text}
            }))
        }
    }
}

fn file_uri(path: &Path) -> String {
    let path = crate::host::lossy(path);
    let slash = if path.starts_with('/') { "" } else { "/" };
    format!("file://{slash}{}", encoded(&path))
}

fn encoded(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/:".contains(&byte) {
            out.push(byte as char);
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn picture_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// The workspace's uncommitted changes and the names of its new files.
fn changes(root: &Path) -> Result<String> {
    let run = |args: &[&str]| -> Result<String> {
        let output = crate::git::git_output(root, args)?;
        if !output.status.success() {
            bail!("{}", String::from_utf8_lossy(&output.stderr).trim());
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    };
    let diff = ["diff", "--no-color", "--no-ext-diff"];
    let mut text = run(&[&diff[..], &["HEAD", "--", "."]].concat())
        // A repository without a commit has no HEAD.
        .or_else(|_| run(&[&diff[..], &["--", "."]].concat()))
        .context("read the uncommitted changes")?;
    let new = run(&["ls-files", "--others", "--exclude-standard", "--", "."])?;
    if !new.trim().is_empty() {
        let _ = write!(text, "\nNew files that Git does not track yet:\n{new}");
    }
    ensure!(!text.trim().is_empty(), "there are no uncommitted changes");
    Ok(clip(&text, MAX_CHANGES))
}

/// Whether an agent's error says that its user has to sign in.
pub(super) fn wants_sign_in(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    [
        "authentication required",
        "authentication_required",
        "auth_required",
        "not logged in",
        "not signed in",
        "not authenticated",
        "please log in",
        "please run /login",
        "401 unauthorized",
        "invalid api key",
    ]
    .iter()
    .any(|words| message.contains(words))
}

/// The sign-in an agent that speaks no ACP gets for such an error.
pub(super) fn sign_in_for(program: &str, message: &str) -> Option<outpost_protocol::AgentSignIn> {
    let methods = wants_sign_in(message)
        .then(|| options::known_sign_in(program))
        .filter(|methods| !methods.is_empty())?;
    Some(outpost_protocol::AgentSignIn {
        methods,
        terminal: None,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attachment(kind: Kind, path: Option<&str>, text: Option<&str>) -> AgentAttachment {
        AgentAttachment {
            kind,
            name: "a.rs, lines 1 to 2".into(),
            path: path.map(str::to_owned),
            text: text.map(str::to_owned),
        }
    }

    #[test]
    fn attachments_are_blocks_or_text() {
        let message = AgentMessage {
            text: "Why?".into(),
            attachments: vec![
                attachment(Kind::File, Some("src/my file.rs"), None),
                attachment(Kind::Selection, Some("a.rs"), Some("```\nlet x;\n```")),
            ],
        };
        let takes = Takes {
            images: false,
            embedded: true,
        };
        let sent = blocks(Path::new("/w"), &message, &message.text, takes);
        assert_eq!(sent[0]["text"], "Why?");
        assert_eq!(sent[1]["uri"], "file:///w/src/my%20file.rs");
        assert_eq!(sent[2]["resource"]["uri"], "file:///w/a.rs");

        let sent = blocks(Path::new("/w"), &message, &message.text, Takes::default());
        assert_eq!(sent.len(), 2);
        let text = sent[0]["text"].as_str().unwrap();
        assert!(text.ends_with("a.rs, lines 1 to 2:\n````\n```\nlet x;\n```\n````"), "{text}");
        assert!(flat(&message, "Why?").contains("Attached file: src/my file.rs"));
        assert!(kept(&message).iter().all(|attachment| attachment.text.is_none()));
    }

    #[test]
    fn only_files_of_the_workspace_can_be_attached() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("a.rs"), "x").unwrap();
        let workspace = Workspace::open(temp.path().to_str().unwrap()).unwrap();
        let send = |kind, path: &str| {
            checked(
                &workspace,
                &temp.path().join("pictures"),
                AgentMessage {
                    text: String::new(),
                    attachments: vec![attachment(kind, Some(path), None)],
                },
            )
        };
        assert!(send(Kind::File, "a.rs").is_ok());
        assert!(send(Kind::Folder, "a.rs").is_err());
        assert!(send(Kind::Image, "a.rs").is_err());
        assert!(send(Kind::File, "../a.rs").is_err());
        assert!(checked(&workspace, temp.path(), plain("  ")).is_err());

        let paste = |name: &str| {
            let mut pasted = attachment(Kind::Image, None, Some(&base64::encode(b"png")));
            pasted.name = name.to_owned();
            checked(
                &workspace,
                &temp.path().join("pictures"),
                AgentMessage {
                    text: String::new(),
                    attachments: vec![pasted],
                },
            )
        };
        let kept = paste("Picture.png").unwrap().attachments.remove(0);
        assert!(kept.text.is_none());
        assert_eq!(std::fs::read(kept.path.unwrap()).unwrap(), b"png");
        assert!(paste("Picture.sh").is_err());
    }
}
