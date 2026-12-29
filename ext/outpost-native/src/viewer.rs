//! What the file viewers need from bytes: an image as a URI the `Image`
//! element can show, with its size in points. SVG is drawn to a PNG with
//! resvg, as Mermaid diagrams are; other images pass through as data URIs.

use base64::Engine as _;
use resvg::{tiny_skia, usvg};
use serde::Serialize;

/// The largest image a viewer shows (32 MiB of file).
pub(crate) const IMAGE_LIMIT: u64 = 32 * 1024 * 1024;
/// An SVG is drawn at least twice its size, and a small one with this many
/// pixels along its longer side, so that it stays sharp zoomed in.
const SVG_SCALE: f32 = 2.0;
const SVG_PIXELS: f32 = 2048.0;
const SVG_MAX_PIXELS: f32 = 8192.0;

#[derive(Debug, Serialize, PartialEq)]
pub(crate) struct ImageView {
    pub uri: String,
    /// Size in points, when the header says it.
    pub width: Option<f32>,
    pub height: Option<f32>,
    pub mime: String,
}

/// The pixel size a PNG, GIF, BMP or JPEG header gives.
pub(crate) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some((be32(&bytes[16..20]), be32(&bytes[20..24])));
    }
    if bytes.len() >= 10 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some((w, h));
    }
    if bytes.len() >= 26 && bytes.starts_with(b"BM") {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
        return Some((w.unsigned_abs(), h.unsigned_abs()));
    }
    if bytes.starts_with(&[0xff, 0xd8]) {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            // Start-of-frame markers carry the size; DHT, JPG and DAC do not.
            if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

/// `bytes` (a whole image file) as something an `Image` element can show.
pub(crate) fn image(bytes: &[u8], mime: &str) -> Result<ImageView, String> {
    if mime == "image/svg+xml" {
        return svg(bytes);
    }
    check_whole(bytes, mime)?;
    let size = dimensions(bytes);
    Ok(ImageView {
        uri: format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
        width: size.map(|(w, _)| w as f32),
        height: size.map(|(_, h)| h as f32),
        mime: mime.to_owned(),
    })
}

/// Fails for an image file that is cut short, which an `Image` element may
/// draw as an empty box without an error: a PNG, JPEG or GIF without its
/// end marker.
fn check_whole(bytes: &[u8], mime: &str) -> Result<(), String> {
    const CUT: &str =
        "This image is cut short or damaged, so it cannot be drawn. Open With shows its bytes.";
    let trimmed = {
        let end = bytes
            .iter()
            .rposition(|&byte| byte != 0)
            .map_or(0, |index| index + 1);
        &bytes[..end]
    };
    let whole = match mime {
        // The IEND chunk closes every PNG; checking it costs nothing, unlike a decode.
        "image/png" => trimmed.ends_with(b"IEND\xae\x42\x60\x82"),
        "image/jpeg" => trimmed.ends_with(&[0xff, 0xd9]),
        "image/gif" => trimmed.last() == Some(&0x3b),
        _ => true,
    };
    if whole { Ok(()) } else { Err(CUT.into()) }
}

fn svg(bytes: &[u8]) -> Result<ImageView, String> {
    let options = usvg::Options {
        fontdb: crate::mermaid::fonts(),
        font_family: crate::mermaid::default_family(),
        ..Default::default()
    };
    let tree = usvg::Tree::from_data(bytes, &options)
        .map_err(|error| format!("This SVG cannot be drawn: {error}"))?;
    let size = tree.size();
    let scale = SVG_SCALE
        .max(SVG_PIXELS / size.width().max(size.height()))
        .min(SVG_MAX_PIXELS / size.width())
        .min(SVG_MAX_PIXELS / size.height());
    let width = (size.width() * scale).ceil().max(1.0) as u32;
    let height = (size.height() * scale).ceil().max(1.0) as u32;
    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or("The SVG is too large to draw")?;
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let png = pixmap.encode_png().map_err(|error| error.to_string())?;
    Ok(ImageView {
        uri: format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        ),
        width: Some(size.width()),
        height: Some(size.height()),
        mime: "image/svg+xml".into(),
    })
}

/// One row of a hex dump: 16 bytes at `offset`, as hex pairs and as ASCII
/// with every other byte shown as a dot.
#[derive(Debug, Serialize, PartialEq)]
pub(crate) struct HexLine {
    pub offset: u64,
    pub hex: String,
    pub ascii: String,
}

pub(crate) const HEX_WIDTH: usize = 16;

pub(crate) fn hex_lines(offset: u64, bytes: &[u8]) -> Vec<HexLine> {
    bytes
        .chunks(HEX_WIDTH)
        .enumerate()
        .map(|(row, chunk)| {
            let mut hex = String::with_capacity(HEX_WIDTH * 3);
            for (i, byte) in chunk.iter().enumerate() {
                match i {
                    0 => {}
                    8 => hex.push_str("  "),
                    _ => hex.push(' '),
                }
                hex.push_str(&format!("{byte:02x}"));
            }
            let ascii = chunk
                .iter()
                .map(|&b| {
                    if (0x20..0x7f).contains(&b) {
                        b as char
                    } else {
                        '.'
                    }
                })
                .collect();
            HexLine {
                offset: offset + (row * HEX_WIDTH) as u64,
                hex,
                ascii,
            }
        })
        .collect()
}

/// Splits delimited text into rows, honouring double quotes ("" inside a
/// quoted field is one quote). Returns the rows and how many bytes of `text`
/// they used: a row cut off by the end of `text` is left for the next read
/// unless `eof`.
pub(crate) fn parse_rows(
    text: &[u8],
    delimiter: u8,
    max_rows: usize,
    eof: bool,
) -> (Vec<Vec<String>>, usize) {
    let mut rows = Vec::new();
    let mut fields: Vec<String> = Vec::new();
    let mut field: Vec<u8> = Vec::new();
    let mut quoted = false;
    let mut used = 0;
    let mut i = 0;
    let finish_field = |field: &mut Vec<u8>, fields: &mut Vec<String>| {
        fields.push(String::from_utf8_lossy(field).into_owned());
        field.clear();
    };
    while i < text.len() && rows.len() < max_rows {
        let b = text[i];
        if quoted {
            if b == b'"' {
                if text.get(i + 1) == Some(&b'"') {
                    field.push(b'"');
                    i += 2;
                    continue;
                }
                if i + 1 == text.len() && !eof {
                    break;
                }
                quoted = false;
            } else {
                field.push(b);
            }
            i += 1;
            continue;
        }
        match b {
            b'"' if field.is_empty() => quoted = true,
            b'\r' => {}
            b'\n' => {
                finish_field(&mut field, &mut fields);
                rows.push(std::mem::take(&mut fields));
                used = i + 1;
            }
            _ if b == delimiter => finish_field(&mut field, &mut fields),
            _ => field.push(b),
        }
        i += 1;
    }
    if eof && i == text.len() && rows.len() < max_rows && (!field.is_empty() || !fields.is_empty())
    {
        finish_field(&mut field, &mut fields);
        rows.push(fields);
        used = text.len();
    }
    (rows, used)
}

/// A page of a delimited table.
#[derive(Debug, Serialize, PartialEq)]
pub(crate) struct TablePage {
    pub offset: u64,
    /// Where the next page starts.
    pub next: u64,
    pub size: u64,
    pub eof: bool,
    pub rows: Vec<Vec<String>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_cut_short_is_an_error() {
        let png = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/fixtures/edge-cases/photo.txt"
        ))
        .unwrap();
        assert!(image(&png, "image/png").is_ok());
        let error = image(&png[..60], "image/png").unwrap_err();
        assert!(error.contains("cut short"), "{error}");
        assert!(image(&[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3], "image/jpeg").is_err());
        assert!(image(&[0xff, 0xd8, 1, 2, 0xff, 0xd9, 0, 0], "image/jpeg").is_ok());
        assert!(image(b"GIF89a....", "image/gif").is_err());
        assert!(image(b"GIF89a...;", "image/gif").is_ok());
    }

    #[test]
    fn dumps_bytes_as_hex_and_ascii() {
        let lines = hex_lines(32, b"Hello, outpost!\x00\x01\xffabc");
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].offset, 32);
        assert_eq!(
            lines[0].hex,
            "48 65 6c 6c 6f 2c 20 6f  75 74 70 6f 73 74 21 00"
        );
        assert_eq!(lines[0].ascii, "Hello, outpost!.");
        assert_eq!((lines[1].offset, lines[1].ascii.as_str()), (48, "..abc"));
    }

    #[test]
    fn parses_quoted_rows_and_leaves_a_cut_row() {
        let text = b"city,note\nTokyo,\"big, busy\"\nOslo,\"say \"\"hi\"\"\"\r\nRome,par";
        let (rows, used) = parse_rows(text, b',', 100, false);
        assert_eq!(
            rows,
            vec![
                vec!["city", "note"],
                vec!["Tokyo", "big, busy"],
                vec!["Oslo", "say \"hi\""]
            ]
        );
        assert_eq!(&text[used..], b"Rome,par");
        let (rows, used) = parse_rows(text, b',', 100, true);
        assert_eq!(rows.last().unwrap(), &vec!["Rome", "par"]);
        assert_eq!(used, text.len());
        let (rows, used) = parse_rows(text, b',', 2, true);
        assert_eq!(rows.len(), 2);
        assert_eq!(&text[used..used + 4], b"Oslo");
        let (rows, _) = parse_rows(b"a\tb\n1\t2\n", b'\t', 10, true);
        assert_eq!(rows, vec![vec!["a", "b"], vec!["1", "2"]]);
    }

    #[test]
    fn reads_image_sizes_from_headers() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&160u32.to_be_bytes());
        png.extend_from_slice(&100u32.to_be_bytes());
        assert_eq!(dimensions(&png), Some((160, 100)));
        assert_eq!(dimensions(b"GIF89a\x20\x00\x10\x00rest"), Some((32, 16)));
        let jpeg = [
            0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0, 0, 0, 0,
        ];
        assert_eq!(dimensions(&jpeg), Some((64, 48)));
        assert_eq!(dimensions(b"not an image"), None);
    }

    #[test]
    fn draws_an_svg_and_passes_a_png_through() {
        let view = image(br#"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>"#, "image/svg+xml").unwrap();
        assert!(view.uri.starts_with("data:image/png;base64,iVBORw0KGgo"));
        assert_eq!((view.width, view.height), (Some(40.0), Some(20.0)));
        let whole = b"\x89PNG\r\n\x1a\n\0\0\0\0IEND\xae\x42\x60\x82";
        let png = image(whole, "image/png").unwrap();
        assert_eq!(
            png.uri,
            "data:image/png;base64,iVBORw0KGgoAAAAASUVORK5CYII="
        );
        assert!(image(b"\x89PNG\r\n\x1a\n", "image/png").is_err());
        assert!(image(b"<svg", "image/svg+xml").is_err());
    }

    #[test]
    fn draws_svg_text_that_names_no_font() {
        let draw = |text: &str| {
            let svg = format!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="90" height="30"><text x="5" y="20">{text}</text></svg>"#
            );
            image(svg.as_bytes(), "image/svg+xml").unwrap().uri
        };
        // A computer with no fonts at all draws nothing, which is right.
        if crate::mermaid::fonts().faces().next().is_some() {
            assert_ne!(draw("Outpost"), draw(""));
        }
    }
}
