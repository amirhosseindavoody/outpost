use anyhow::{Result, bail, ensure};

pub const ENCODING_UTF8: &str = "utf-8";
pub const ENCODING_UTF16LE: &str = "utf-16le";
pub const ENCODING_UTF16BE: &str = "utf-16be";
pub const ENCODING_LATIN1: &str = "latin1";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiskText {
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: String,
    pub lossy: bool,
    pub read_only: bool,
}

pub fn normalize_encoding(value: &str) -> Result<String> {
    match value {
        ENCODING_UTF8 | ENCODING_UTF16LE | ENCODING_UTF16BE | ENCODING_LATIN1 => {
            Ok(value.to_owned())
        }
        _ => bail!("unsupported encoding"),
    }
}

pub fn normalize_eol(value: &str) -> Result<String> {
    match value {
        "lf" | "crlf" | "cr" => Ok(value.to_owned()),
        _ => bail!("unsupported line ending"),
    }
}

pub fn decode_bytes(bytes: &[u8], forced: Option<&str>) -> Result<DiskText> {
    let (encoding, bom, body, lossy) = if let Some(name) = forced {
        let encoding = normalize_encoding(name)?;
        decode_as(&encoding, bytes)?
    } else {
        detect(bytes)?
    };
    let (text, eol) = normalize_newlines(&body);
    ensure!(!text.contains('\0'), "binary files cannot be viewed");
    ensure!(text.len() <= 1024 * 1024, "file is larger than 1 MiB");
    Ok(DiskText {
        text,
        encoding,
        bom,
        eol,
        lossy,
        read_only: false,
    })
}

pub fn encode_text(text: &str, encoding: &str, bom: bool, eol: &str) -> Result<Vec<u8>> {
    let encoding = normalize_encoding(encoding)?;
    let eol = normalize_eol(eol)?;
    ensure!(!text.contains('\0'), "binary content cannot be edited");
    let with_eol = apply_eol(text, &eol);
    let bytes = match encoding.as_str() {
        ENCODING_UTF8 => {
            let mut out = Vec::new();
            if bom {
                out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            }
            out.extend(with_eol.as_bytes());
            out
        }
        ENCODING_LATIN1 => {
            let mut out = Vec::with_capacity(with_eol.len());
            for ch in with_eol.chars() {
                let value = u32::from(ch);
                ensure!(value <= 0xFF, "text cannot be saved as Latin-1");
                out.push(value as u8);
            }
            out
        }
        ENCODING_UTF16LE | ENCODING_UTF16BE => {
            let mut out = Vec::new();
            if bom {
                if encoding == ENCODING_UTF16LE {
                    out.extend_from_slice(&[0xFF, 0xFE]);
                } else {
                    out.extend_from_slice(&[0xFE, 0xFF]);
                }
            }
            for unit in with_eol.encode_utf16() {
                if encoding == ENCODING_UTF16LE {
                    out.extend(unit.to_le_bytes());
                } else {
                    out.extend(unit.to_be_bytes());
                }
            }
            out
        }
        _ => bail!("unsupported encoding"),
    };
    ensure!(bytes.len() <= 1024 * 1024, "file is larger than 1 MiB");
    Ok(bytes)
}

fn detect(bytes: &[u8]) -> Result<(String, bool, String, bool)> {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16(ENCODING_UTF16LE, &bytes[2..], true);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16(ENCODING_UTF16BE, &bytes[2..], true);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return decode_utf8(&bytes[3..], true);
    }
    if std::str::from_utf8(bytes).is_ok() {
        return decode_utf8(bytes, false);
    }
    decode_latin1(bytes)
}

fn decode_as(encoding: &str, bytes: &[u8]) -> Result<(String, bool, String, bool)> {
    match encoding {
        ENCODING_UTF8 => {
            let (bom, body) = strip_prefix(bytes, &[0xEF, 0xBB, 0xBF]);
            decode_utf8(body, bom)
        }
        ENCODING_UTF16LE => {
            let (bom, body) = strip_prefix(bytes, &[0xFF, 0xFE]);
            decode_utf16(ENCODING_UTF16LE, body, bom)
        }
        ENCODING_UTF16BE => {
            let (bom, body) = strip_prefix(bytes, &[0xFE, 0xFF]);
            decode_utf16(ENCODING_UTF16BE, body, bom)
        }
        ENCODING_LATIN1 => decode_latin1(bytes),
        _ => bail!("unsupported encoding"),
    }
}

fn strip_prefix<'a>(bytes: &'a [u8], prefix: &[u8]) -> (bool, &'a [u8]) {
    if bytes.starts_with(prefix) {
        (true, &bytes[prefix.len()..])
    } else {
        (false, bytes)
    }
}

fn decode_utf8(bytes: &[u8], bom: bool) -> Result<(String, bool, String, bool)> {
    match std::str::from_utf8(bytes) {
        Ok(text) => Ok((ENCODING_UTF8.to_owned(), bom, text.to_owned(), false)),
        Err(_) => {
            let text = String::from_utf8_lossy(bytes);
            Ok((ENCODING_UTF8.to_owned(), bom, text.into_owned(), true))
        }
    }
}

fn decode_utf16(encoding: &str, bytes: &[u8], bom: bool) -> Result<(String, bool, String, bool)> {
    ensure!(bytes.len().is_multiple_of(2), "invalid UTF-16 length");
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if encoding == ENCODING_UTF16LE {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    match String::from_utf16(&units) {
        Ok(text) => Ok((encoding.to_owned(), bom, text, false)),
        Err(_) => {
            let mut text = String::new();
            for item in char::decode_utf16(units) {
                text.push(item.unwrap_or('\u{FFFD}'));
            }
            Ok((encoding.to_owned(), bom, text, true))
        }
    }
}

fn decode_latin1(bytes: &[u8]) -> Result<(String, bool, String, bool)> {
    let text: String = bytes.iter().map(|byte| char::from(*byte)).collect();
    Ok((ENCODING_LATIN1.to_owned(), false, text, false))
}

fn normalize_newlines(text: &str) -> (String, String) {
    let eol = if text.contains("\r\n") {
        "crlf"
    } else if text.contains('\r') {
        "cr"
    } else {
        "lf"
    };
    (
        text.replace("\r\n", "\n").replace('\r', "\n"),
        eol.to_owned(),
    )
}

fn apply_eol(text: &str, eol: &str) -> String {
    match eol {
        "crlf" => text.replace('\n', "\r\n"),
        "cr" => text.replace('\n', "\r"),
        _ => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_crlf_and_utf8_bom() {
        let decoded = decode_bytes(b"\xEF\xBB\xBFa\r\nb", None).unwrap();
        assert_eq!(decoded.text, "a\nb");
        assert_eq!(decoded.encoding, "utf-8");
        assert!(decoded.bom);
        assert_eq!(decoded.eol, "crlf");
        assert!(!decoded.lossy);
        let encoded =
            encode_text(&decoded.text, &decoded.encoding, decoded.bom, &decoded.eol).unwrap();
        assert_eq!(encoded, b"\xEF\xBB\xBFa\r\nb");
    }

    #[test]
    fn falls_back_to_latin1_and_round_trips() {
        let decoded = decode_bytes(&[b'c', b'a', 0xE9], None).unwrap();
        assert_eq!(decoded.encoding, "latin1");
        assert_eq!(decoded.text, "ca\u{00E9}");
        assert!(!decoded.lossy);
        let encoded = encode_text(&decoded.text, "latin1", false, "lf").unwrap();
        assert_eq!(encoded, &[b'c', b'a', 0xE9]);
    }

    #[test]
    fn decodes_utf16_and_marks_lossy_utf8() {
        let decoded = decode_bytes(&[0xFF, 0xFE, b'A', 0, b'B', 0], None).unwrap();
        assert_eq!(decoded.text, "AB");
        assert_eq!(decoded.encoding, "utf-16le");
        assert!(decoded.bom);
        let lossy = decode_bytes(&[0xEF, 0xBB, 0xBF, b'a', 0xFF], None).unwrap();
        assert!(lossy.lossy);
        assert_eq!(lossy.encoding, "utf-8");
        encode_text("é", "latin1", false, "lf").unwrap();
        assert!(encode_text("€", "latin1", false, "lf").is_err());
    }
}
