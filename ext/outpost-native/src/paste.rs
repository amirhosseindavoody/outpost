//! Images pasted into a file: they go to the daemon's host, next to the file,
//! so that a link to them works there and in an SSH workspace too.

use crate::connection::with_client_request;
use crate::viewer::IMAGE_LIMIT;
use outpost_protocol::{FS_RANGE_LIMIT, Request, Response};

/// The first of `image.<extension>`, `image-1.<extension>`... that no name in
/// `taken` has. Names compare without case, since the host's disk may.
fn free_image_name(taken: &[String], extension: &str) -> String {
    (0..)
        .map(|n| match n {
            0 => format!("image.{extension}"),
            n => format!("image-{n}.{extension}"),
        })
        .find(|name| !taken.iter().any(|other| other.eq_ignore_ascii_case(name)))
        .expect("some number is free")
}

/// Writes `data` as a new image file in the workspace folder `folder`, a page
/// at a time, and returns its workspace path.
pub(crate) fn save_image(folder: &str, extension: &str, data: &[u8]) -> Result<String, String> {
    if data.is_empty() {
        return Err("The pasted image is empty".into());
    }
    if data.len() as u64 > IMAGE_LIMIT {
        return Err("The pasted image is larger than 32 MiB".into());
    }
    if extension.is_empty() || !extension.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err("The pasted image has an unknown type".into());
    }
    let folder = folder.trim_matches('/');
    let list = Request::List {
        path: if folder.is_empty() { "." } else { folder }.into(),
    };
    let taken: Vec<String> = with_client_request(list, |response| match response {
        Response::Listed { entries } => Ok(entries.into_iter().map(|entry| entry.name).collect()),
        _ => Err("Unexpected directory response".into()),
    })?;
    let name = free_image_name(&taken, extension);
    let path = if folder.is_empty() || folder == "." {
        name
    } else {
        format!("{folder}/{name}")
    };
    for (index, page) in data.chunks(FS_RANGE_LIMIT as usize).enumerate() {
        let write = Request::FsWrite {
            path: path.clone(),
            offset: index as u64 * FS_RANGE_LIMIT,
            data: page.to_vec(),
            create: index == 0,
        };
        let written = with_client_request(write, |response| match response {
            Response::Ok => Ok(()),
            _ => Err("Unexpected write response".to_string()),
        });
        if let Err(error) = written {
            if index > 0 {
                // Don't leave half an image behind.
                let _ = with_client_request(Request::ExplorerDelete { path }, |_| Ok(()));
            }
            return Err(error);
        }
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_pasted_image_after_the_ones_that_are_there() {
        let taken = |names: &[&str]| {
            names
                .iter()
                .map(|name| name.to_string())
                .collect::<Vec<_>>()
        };
        assert_eq!(free_image_name(&[], "png"), "image.png");
        assert_eq!(
            free_image_name(&taken(&["notes.md", "Image.PNG", "image-1.png"]), "png"),
            "image-2.png"
        );
        assert_eq!(free_image_name(&taken(&["image.png"]), "jpg"), "image.jpg");
    }

    #[test]
    fn refuses_a_pasted_image_it_cannot_name_or_hold() {
        assert!(
            save_image("docs", "png", &[])
                .unwrap_err()
                .contains("empty")
        );
        assert!(
            save_image("docs", "../x", b"x")
                .unwrap_err()
                .contains("type")
        );
        let large = vec![0; IMAGE_LIMIT as usize + 1];
        assert!(
            save_image("docs", "png", &large)
                .unwrap_err()
                .contains("32 MiB")
        );
    }
}
