//! Decoding terminal output bytes into text for the UI.

pub(crate) fn terminal_text(pending: &mut Vec<u8>, data: Vec<u8>, flush: bool) -> String {
    pending.extend(data);
    let mut text = String::new();
    let mut read = 0;
    while read < pending.len() {
        match std::str::from_utf8(&pending[read..]) {
            Ok(tail) => {
                text.push_str(tail);
                read = pending.len();
            }
            Err(error) => {
                let end = read + error.valid_up_to();
                text.push_str(std::str::from_utf8(&pending[read..end]).unwrap());
                read = end;
                if let Some(length) = error.error_len() {
                    text.push('\u{fffd}');
                    read += length;
                } else {
                    if flush {
                        text.push('\u{fffd}');
                        read = pending.len();
                    }
                    break;
                }
            }
        }
    }
    pending.drain(..read);
    text
}

#[cfg(test)]
mod tests {
    use super::terminal_text;

    #[test]
    fn preserves_utf8_and_controls_across_output_frames() {
        let mut pending = Vec::new();
        assert_eq!(
            terminal_text(&mut pending, vec![b'\x1b', b'[', 0xe2, 0x82], false),
            "\x1b["
        );
        assert_eq!(
            terminal_text(&mut pending, vec![0xac, 0xff, 0xc3], false),
            "€�"
        );
        assert_eq!(terminal_text(&mut pending, vec![], true), "�");
        assert!(pending.is_empty());
    }
}
