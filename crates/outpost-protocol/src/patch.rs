//! Edit deltas for `buffer_patch`: the client sends only the changed spans of
//! a buffer, plus a digest of the text it edited so the daemon can refuse a
//! patch made against different text.

use serde::{Deserialize, Serialize};
use std::ops::Range;

/// One replaced span, in UTF-8 byte offsets of the old text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

/// Applies patches whose spans are all in `old`, in order and apart, or
/// returns `None` when one is out of place or splits a character.
pub fn apply(old: &str, patches: &[TextPatch]) -> Option<String> {
    let added: usize = patches.iter().map(|patch| patch.text.len()).sum();
    let mut out = String::with_capacity(old.len() + added);
    let mut at = 0;
    for patch in patches {
        if patch.start < at || patch.start > patch.end {
            return None;
        }
        out.push_str(old.get(at..patch.start)?);
        old.get(patch.start..patch.end)?;
        out.push_str(&patch.text);
        at = patch.end;
    }
    out.push_str(old.get(at..)?);
    Some(out)
}

/// A place in a text as the editor counts it: from 0, and the column in
/// UTF-16 units.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct EditorPosition {
    pub line: usize,
    pub column: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct EditorRange {
    pub start: EditorPosition,
    pub end: EditorPosition,
}

/// An edit as the editor reports it: `range` of the text before becomes `text`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct EditorEdit {
    pub range: EditorRange,
    pub text: String,
}

/// Replays the changes an editor reported on `old`. Each change is a list of
/// edits of the text it was made in, the last in the text first. Returns the
/// text they lead to and the patches that make it from `old` at once, or
/// `None` when an edit names a place the text doesn't have.
pub fn replay(old: &str, changes: &[Vec<EditorEdit>]) -> Option<(String, Vec<TextPatch>)> {
    let mut text = old.to_owned();
    let mut hunks = Hunks::default();
    let mut near = LineStart { line: 0, offset: 0 };
    for change in changes {
        let mut limit = usize::MAX;
        for edit in change {
            near = near.go(&text, edit.range.end.line)?;
            let end = near.column(&text, edit.range.end.column)?;
            near = near.go(&text, edit.range.start.line)?;
            let start = near.column(&text, edit.range.start.column)?;
            if start > end || end > limit {
                return None;
            }
            limit = start;
            text.replace_range(start..end, &edit.text);
            hunks.add(start..end, edit.text.len());
        }
    }
    let patches = hunks
        .0
        .into_iter()
        .filter(|hunk| old[hunk.old.clone()] != text[hunk.new.clone()])
        .map(|hunk| TextPatch {
            start: hunk.old.start,
            end: hunk.old.end,
            text: text[hunk.new].to_owned(),
        })
        .collect();
    Some((text, patches))
}

/// Where a line starts. The next one asked for is usually close by.
#[derive(Clone, Copy)]
struct LineStart {
    line: usize,
    offset: usize,
}

impl LineStart {
    fn go(mut self, text: &str, line: usize) -> Option<Self> {
        while self.line < line {
            self.offset += text[self.offset..].find('\n')? + 1;
            self.line += 1;
        }
        while self.line > line {
            // The byte before a line's start is the break that ends the line above.
            self.offset = text[..self.offset - 1].rfind('\n').map_or(0, |at| at + 1);
            self.line -= 1;
        }
        Some(self)
    }

    fn column(self, text: &str, column: usize) -> Option<usize> {
        let mut units = 0;
        for (at, char) in text[self.offset..].char_indices() {
            if units >= column || char == '\n' {
                return (units == column).then_some(self.offset + at);
            }
            units += char.len_utf16();
        }
        (units == column).then_some(text.len())
    }
}

/// A span of the first text and what is there now.
#[derive(Debug)]
struct Hunk {
    old: Range<usize>,
    new: Range<usize>,
}

/// The spans that changed so far, in order and apart.
#[derive(Default)]
struct Hunks(Vec<Hunk>);

impl Hunks {
    /// `span` of the text as it is now became `len` bytes.
    fn add(&mut self, span: Range<usize>, len: usize) {
        let first = self.0.partition_point(|hunk| hunk.new.end < span.start);
        let after = first + self.0[first..].partition_point(|hunk| hunk.new.start <= span.end);
        // How far the first text lies from this one, before and after the hunks
        // that the change touches.
        let before = |index: usize| match index.checked_sub(1).map(|index| &self.0[index]) {
            Some(hunk) => (hunk.old.end, hunk.new.end),
            None => (0, 0),
        };
        let place = |index: usize, offset: usize| {
            let (old, new) = before(index);
            old + (offset - new)
        };
        let touched = &self.0[first..after];
        let low = touched.first().map_or(span.start, |hunk| hunk.new.start.min(span.start));
        let high = touched.last().map_or(span.end, |hunk| hunk.new.end.max(span.end));
        let old = place(first, low)..place(after, high);
        for hunk in &mut self.0[after..] {
            hunk.new.start = hunk.new.start - span.len() + len;
            hunk.new.end = hunk.new.end - span.len() + len;
        }
        let new = low..high - span.len() + len;
        self.0.splice(first..after, [Hunk { old, new }]);
    }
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
                apply(old, std::slice::from_ref(&patch)).as_deref(),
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

    fn patch(start: usize, end: usize, text: &str) -> TextPatch {
        TextPatch { start, end, text: text.into() }
    }

    #[test]
    fn apply_rejects_bad_spans() {
        assert_eq!(apply("abc", &[patch(2, 1, "")]), None);
        assert_eq!(apply("abc", &[patch(0, 4, "")]), None);
        assert_eq!(apply("é", &[patch(1, 2, "")]), None);
        assert_eq!(apply("abc", &[patch(1, 2, "x"), patch(0, 1, "y")]), None, "out of order");
        assert_eq!(apply("abc", &[patch(0, 2, "x"), patch(1, 3, "y")]), None, "overlapping");
        assert_eq!(apply("abc", &[patch(0, 1, "x"), patch(2, 3, "yz")]).as_deref(), Some("xbyz"));
        assert_ne!(digest("a"), digest("b"));
    }

    fn edit(start: (usize, usize), end: (usize, usize), text: &str) -> EditorEdit {
        let place = |(line, column)| EditorPosition { line, column };
        EditorEdit { range: EditorRange { start: place(start), end: place(end) }, text: text.into() }
    }

    #[test]
    fn replay_keeps_carets_far_apart_as_small_patches() {
        let old = "one\n".repeat(1000);
        let typed = |column, text| vec![edit((900, column), (900, column), text), edit((3, column), (3, column), text)];
        let (new, patches) = replay(&old, &[typed(0, "a"), typed(1, "b"), typed(2, "c")]).unwrap();
        assert_eq!(patches, [patch(12, 12, "abc"), patch(3600, 3600, "abc")]);
        assert_eq!(apply(&old, &patches).unwrap(), new);
    }

    #[test]
    fn replay_counts_columns_in_utf_16() {
        let old = "x😀日é\nlast";
        let (new, patches) = replay(old, &[vec![edit((0, 4), (0, 5), "e")], vec![edit((0, 1), (0, 3), "")]]).unwrap();
        assert_eq!(new, "x日e\nlast");
        assert_eq!(apply(old, &patches).unwrap(), new);
        assert_eq!(replay(old, &[vec![edit((0, 2), (0, 2), "in a pair")]]), None);
        assert_eq!(replay(old, &[vec![edit((0, 6), (0, 6), "past the line")]]), None);
        assert_eq!(replay(old, &[vec![edit((2, 0), (2, 0), "past the end")]]), None);
        assert_eq!(replay(old, &[vec![edit((0, 1), (0, 1), "a"), edit((1, 0), (1, 0), "b")]]), None, "not last first");
    }

    #[test]
    fn replay_leaves_out_what_was_undone() {
        let (new, patches) = replay("abc", &[vec![edit((0, 1), (0, 2), "")], vec![edit((0, 1), (0, 1), "b")]]).unwrap();
        assert_eq!((new.as_str(), patches.len()), ("abc", 0));
    }

    /// Many random edits, one after another and several at once, against the
    /// text they are meant to make.
    #[test]
    fn replay_matches_the_edited_text() {
        let mut seed = 0x9e37_79b9_u64;
        let mut random = move |below: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % below as u64) as usize
        };
        let pieces = ["", "a", "\n", "é", "日本", "😀", "x\ny\n", "  ", "👩‍💻\n"];
        let place = |text: &str, offset: usize| {
            let before = &text[..offset];
            let start = before.rfind('\n').map_or(0, |at| at + 1);
            (before.matches('\n').count(), before[start..].encode_utf16().count())
        };
        for _ in 0..2000 {
            let old: String = (0..random(30)).map(|_| pieces[random(pieces.len())]).collect();
            let mut text = old.clone();
            let mut changes = Vec::new();
            for _ in 0..random(8) {
                let mut offsets: Vec<usize> = (0..2 * (1 + random(3))).map(|_| random(text.len() + 1)).collect();
                for offset in &mut offsets {
                    while !text.is_char_boundary(*offset) {
                        *offset -= 1;
                    }
                }
                offsets.sort_unstable();
                let mut change = Vec::new();
                let before = text.clone();
                for span in offsets.chunks(2).rev() {
                    let new = pieces[random(pieces.len())];
                    change.push(edit(place(&before, span[0]), place(&before, span[1]), new));
                    text.replace_range(span[0]..span[1], new);
                }
                changes.push(change);
            }
            let (new, patches) = replay(&old, &changes).unwrap();
            assert_eq!(new, text, "{old:?} {changes:?}");
            assert_eq!(apply(&old, &patches).as_deref(), Some(text.as_str()), "{old:?} {changes:?} {patches:?}");
        }
    }
}
