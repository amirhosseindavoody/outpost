//! Images pasted into a file: they go to the daemon's host, next to the file,
//! so that a link to them works there and in an SSH workspace too.

use crate::connection::with_client_request;
use crate::viewer::IMAGE_LIMIT;
use outpost_protocol::{FS_RANGE_LIMIT, Request, Response};
use resvg::tiny_skia::{ColorU8, Pixmap};

/// The most pixels a pasted bitmap may have: two 8K screens.
const BITMAP_PIXELS: u64 = 2 * 7680 * 4320;

/// The PNG of a Windows bitmap, which is what a screenshot is on the Windows
/// clipboard: many times larger, and most Markdown viewers don't show it.
/// Reads uncompressed 24 and 32 bit bitmaps, `None` for any other.
fn png_from_bitmap(bytes: &[u8]) -> Option<Vec<u8>> {
    let u32_at = |at: usize| Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    let u16_at = |at: usize| Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?));
    if !bytes.starts_with(b"BM") {
        return None;
    }
    let pixels_at = u32_at(10)? as usize;
    let header = u32_at(14)?;
    let (width, height) = (u32_at(18)? as i32, u32_at(22)? as i32);
    let (depth, compression) = (u16_at(28)?, u32_at(30)?);
    let (columns, rows) = (u32::try_from(width).ok()?, height.unsigned_abs());
    if header < 40 || u64::from(columns) * u64::from(rows) > BITMAP_PIXELS {
        return None;
    }
    // Masks of red, green, blue and alpha: given with BI_BITFIELDS, after the
    // plain header or inside a later one.
    let masks = match (depth, compression) {
        (24 | 32, 0) => [0x00ff_0000, 0x0000_ff00, 0x0000_00ff, 0],
        (32, 3) => {
            let alpha = if header >= 56 { u32_at(66)? } else { 0 };
            [u32_at(54)?, u32_at(58)?, u32_at(62)?, alpha]
        }
        _ => return None,
    };
    if masks
        .iter()
        .any(|mask| mask >> mask.trailing_zeros().min(31) > 0xff)
    {
        return None;
    }
    let step = usize::from(depth / 8);
    let stride = (columns as usize * step).next_multiple_of(4);
    let data = bytes.get(pixels_at..)?;
    if data.len() < stride.checked_mul(rows as usize)? {
        return None;
    }
    let mut pixmap = Pixmap::new(columns, rows)?;
    let mut seen_alpha = false;
    let mut colors = Vec::with_capacity(pixmap.pixels().len());
    for row in 0..rows as usize {
        // A positive height counts rows from the bottom.
        let line = if height > 0 {
            rows as usize - 1 - row
        } else {
            row
        };
        for pixel in data[line * stride..][..columns as usize * step].chunks_exact(step) {
            let value = pixel
                .iter()
                .rev()
                .fold(0u32, |value, byte| value << 8 | u32::from(*byte));
            let [r, g, b, a] =
                masks.map(|mask| ((value & mask) >> mask.trailing_zeros().min(31)) as u8);
            seen_alpha |= a != 0;
            colors.push((r, g, b, a));
        }
    }
    for (pixel, (r, g, b, a)) in pixmap.pixels_mut().iter_mut().zip(colors) {
        // Many programs leave the alpha of an opaque picture at zero.
        let alpha = if seen_alpha { a } else { 255 };
        *pixel = ColorU8::from_rgba(r, g, b, alpha).premultiply();
    }
    pixmap.encode_png().ok()
}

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
pub(crate) fn save_image(workspace: u32, folder: &str, extension: &str, data: &[u8]) -> Result<String, String> {
    if data.is_empty() {
        return Err("The pasted image is empty".into());
    }
    let png = (extension == "bmp")
        .then(|| png_from_bitmap(data))
        .flatten();
    let (extension, data) = match &png {
        Some(png) => ("png", png.as_slice()),
        None => (extension, data),
    };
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
    let taken: Vec<String> = with_client_request(workspace, list, |response| match response {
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
        let written = with_client_request(workspace, write, |response| match response {
            Response::Ok => Ok(()),
            _ => Err("Unexpected write response".to_string()),
        });
        if let Err(error) = written {
            if index > 0 {
                // Don't leave half an image behind.
                let _ = with_client_request(workspace, Request::ExplorerDelete { path }, |_| Ok(()));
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

    /// A 2x2 bitmap file: red, green over blue, white.
    fn bitmap(header: u32, depth: u16, compression: u32, extra: &[u8], pixels: &[u8]) -> Vec<u8> {
        let mut file = b"BM\0\0\0\0\0\0\0\0".to_vec();
        file.extend((14 + 40 + extra.len() as u32).to_le_bytes());
        file.extend(header.to_le_bytes());
        file.extend(2i32.to_le_bytes());
        file.extend(2i32.to_le_bytes());
        file.extend(1u16.to_le_bytes());
        file.extend(depth.to_le_bytes());
        file.extend(compression.to_le_bytes());
        file.extend([0; 20]);
        file.extend(extra);
        file.extend(pixels);
        file
    }

    #[test]
    fn turns_a_windows_bitmap_into_a_png() {
        let expected = [
            [255, 0, 0, 255],
            [0, 255, 0, 255],
            [0, 0, 255, 255],
            [255, 255, 255, 255],
        ];
        let shown = |file: &[u8]| {
            let pixmap = Pixmap::decode_png(&png_from_bitmap(file).unwrap()).unwrap();
            let bytes: Vec<[u8; 4]> = pixmap
                .pixels()
                .iter()
                .map(|p| [p.red(), p.green(), p.blue(), p.alpha()])
                .collect();
            bytes
        };
        // Bottom row first, blue first, rows padded to 4 bytes.
        let rows24 = [255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0];
        assert_eq!(shown(&bitmap(40, 24, 0, &[], &rows24)), expected);
        let rows32 = [255, 0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0];
        assert_eq!(shown(&bitmap(40, 32, 0, &[], &rows32)), expected);
        // The version 5 header a screenshot has, with masks and no alpha set.
        let mut masks = Vec::new();
        for mask in [0x00ff_0000u32, 0x0000_ff00, 0x0000_00ff, 0xff00_0000] {
            masks.extend(mask.to_le_bytes());
        }
        masks.extend([0; 68]);
        assert_eq!(shown(&bitmap(124, 32, 3, &masks, &rows32)), expected);

        assert!(png_from_bitmap(&bitmap(40, 24, 0, &[], &rows24[..8])).is_none());
        assert!(png_from_bitmap(&bitmap(40, 8, 1, &[], &rows24)).is_none());
        assert!(png_from_bitmap(b"\x89PNG").is_none());
    }

    #[test]
    fn refuses_a_pasted_image_it_cannot_name_or_hold() {
        assert!(
            save_image(1, "docs", "png", &[])
                .unwrap_err()
                .contains("empty")
        );
        assert!(
            save_image(1, "docs", "../x", b"x")
                .unwrap_err()
                .contains("type")
        );
        let large = vec![0; IMAGE_LIMIT as usize + 1];
        assert!(
            save_image(1, "docs", "png", &large)
                .unwrap_err()
                .contains("32 MiB")
        );
    }
}
