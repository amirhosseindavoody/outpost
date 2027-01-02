//! What the editor says changed in a buffer, sent as it is: the window neither
//! hands over the whole text for each pause in typing nor looks for the
//! difference.

use crate::connection::{known_text, send_edit};
use nsh_core::prelude::*;
use outpost_protocol::{
    Response,
    patch::{self, EditorEdit},
};

/// Edits of the workspace's shared buffers.
#[module]
pub struct BufferEdits;

#[module]
impl BufferEdits {
    /// Sends the changes that the editor reported since `revision`, as a JSON
    /// list of changes, each a list of edits. They leave a text of `length`
    /// UTF-16 units. Answers with the buffer without its text, or with "" when
    /// the whole text has to be sent.
    pub async fn send(workspace: u32, path: String, revision: u64, changes: String, length: usize) -> Result<String, String> {
        blocking(move || send(workspace, path, revision, &changes, length)).await.map_err(|error| error.to_string())?
    }

    /// Whether the buffer's text at `revision` is `text`, as far as this
    /// window knows. It asks nobody.
    pub async fn matches(workspace: u32, path: String, revision: u64, text: String) -> bool {
        blocking(move || matches!(known_text(workspace, &path, revision), Ok(Some(known)) if known == text))
            .await
            .unwrap_or(false)
    }
}

fn send(workspace: u32, path: String, revision: u64, changes: &str, length: usize) -> Result<String, String> {
    let changes: Vec<Vec<EditorEdit>> = serde_json::from_str(changes).map_err(|error| error.to_string())?;
    let Some(base) = known_text(workspace, &path, revision)? else {
        return Ok(String::new());
    };
    let Some((text, patches)) = patch::replay(&base, &changes) else {
        return Ok(String::new());
    };
    if text.encode_utf16().count() != length {
        return Ok(String::new());
    }
    let digest = patch::digest(&base);
    let mut response = send_edit(workspace, path, revision, text, Some((patches, digest)))?;
    if let Response::Buffer { text, .. } = &mut response {
        text.clear();
    }
    serde_json::to_string(&response).map_err(|error| error.to_string())
}
