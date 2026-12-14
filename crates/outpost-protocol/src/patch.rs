//! Edit deltas for `buffer_patch`: the client sends only the changed span of
//! a buffer, plus a digest of the text it edited so the daemon can refuse a
//! patch made against different text.

/// One replaced span, in UTF-8 byte offsets of the old text.
#[derive(Debug, PartialEq, Eq)]
pub struct TextPatch {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

/// The smallest single span that turns `old` into `new`.
pub fn diff(old: &str, new: &str) -> TextPatch {
    let (a, b) = (old.as_bytes(), new.as_bytes());
    let mut prefix = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    while !old.is_char_boundary(prefix) {
        prefix -= 1;
    }
    let limit = a.len().min(b.len()) - prefix;
    let mut suffix = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take(limit)
        .take_while(|(x, y)| x == y)
        .count();
    while !old.is_char_boundary(a.len() - suffix) {
        suffix -= 1;
    }
    TextPatch {
        start: prefix,
        end: a.len() - suffix,
        text: new[prefix..b.len() - suffix].to_owned(),
    }
}

/// Applies a patch, or returns `None` when the span is out of range or splits
/// a character.
pub fn apply(old: &str, start: usize, end: usize, text: &str) -> Option<String> {
    if start > end || end > old.len() || !old.is_char_boundary(start) || !old.is_char_boundary(end)
    {
        return None;
    }
    let mut out = String::with_capacity(old.len() - (end - start) + text.len());
    out.push_str(&old[..start]);
    out.push_str(text);
    out.push_str(&old[end..]);
    Some(out)
}

/// FNV-1a over the text's bytes. It tells the daemon whether the client
/// patched the text it holds; it is not a security check.
pub fn digest(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_and_apply_round_trip() {
        let cases = [
            ("", ""),
            ("", "abc"),
            ("abc", ""),
            ("hello world", "hello brave world"),
            ("aaaa", "aa"),
            ("aa", "aaaa"),
            ("héllo", "hëllo"),
            ("日本語", "日本人語"),
            ("x😀y", "x😃y"),
            ("same", "same"),
        ];
        for (old, new) in cases {
            let patch = diff(old, new);
            assert_eq!(
                apply(old, patch.start, patch.end, &patch.text).as_deref(),
                Some(new),
                "{old:?} -> {new:?}"
            );
        }
        let patch = diff("hello world", "hello brave world");
        assert_eq!(
            (patch.start, patch.end, patch.text.as_str()),
            (6, 6, "brave ")
        );
    }

    #[test]
    fn apply_rejects_bad_spans() {
        assert_eq!(apply("abc", 2, 1, ""), None);
        assert_eq!(apply("abc", 0, 4, ""), None);
        assert_eq!(apply("é", 1, 2, ""), None);
        assert_ne!(digest("a"), digest("b"));
    }
}
