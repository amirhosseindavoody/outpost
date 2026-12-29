//! Word documents (.docx) as Markdown: headings, lists, tables, links,
//! footnotes, emphasis and pictures. Page layout is not kept.

use anyhow::{Context, Result, bail, ensure};
use outpost_protocol::DocumentReply;
use roxmltree::{Document, Node};
use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use zip::ZipArchive;

/// One part, unpacked.
const LARGEST_PART: u64 = 64 * 1024 * 1024;
/// All pictures together, before base64: the reply is one frame.
const PICTURES: usize = 4 * 1024 * 1024;
const LONGEST: usize = 2 * 1024 * 1024;
const DEEPEST: usize = 64;

type Archive = ZipArchive<BufReader<File>>;

fn part(archive: &mut Archive, name: &str) -> Option<Vec<u8>> {
    let mut entry = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    entry.by_ref().take(LARGEST_PART + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= LARGEST_PART).then_some(bytes)
}

fn text_part(archive: &mut Archive, name: &str) -> Option<String> {
    String::from_utf8(part(archive, name)?).ok()
}

/// A child element by its name without the prefix.
fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.tag_name().name() == name)
}

/// An attribute by its name without the prefix.
fn attribute<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.attributes().find(|found| found.name() == name).map(|found| found.value())
}

fn value<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    child(node, name).and_then(|child| attribute(child, "val"))
}

/// Whether a switch such as `<w:b/>` is on.
fn on(node: Node<'_, '_>, name: &str) -> bool {
    child(node, name).is_some_and(|child| !matches!(attribute(child, "val"), Some("0" | "false" | "none")))
}

#[derive(Default)]
struct Book {
    /// Heading level by style id.
    headings: HashMap<String, usize>,
    /// Whether a list level counts, by list and level.
    counted: HashMap<(String, usize), bool>,
    /// Targets of links and pictures by relation id.
    targets: HashMap<String, String>,
    /// Lists that a style puts its paragraphs in.
    style_lists: HashMap<String, (String, usize)>,
    footnotes: HashMap<String, String>,
    left_out: BTreeSet<&'static str>,
    pictures: HashMap<String, String>,
}

pub(super) fn read(file: &Path) -> Result<DocumentReply> {
    let mut archive = ZipArchive::new(BufReader::new(File::open(file)?))
        .context("this is not a .docx file; older .doc files can't be shown")?;
    let Some(body) = text_part(&mut archive, "word/document.xml") else {
        bail!("this file has no Word document in it");
    };
    let mut book = Book::default();
    if let Some(text) = text_part(&mut archive, "word/styles.xml") {
        book.read_styles(&text);
    }
    if let Some(text) = text_part(&mut archive, "word/numbering.xml") {
        book.read_lists(&text);
    }
    if let Some(text) = text_part(&mut archive, "word/_rels/document.xml.rels") {
        book.read_targets(&text);
    }
    book.read_pictures(&mut archive);
    if let Some(text) = text_part(&mut archive, "word/footnotes.xml") {
        book.read_footnotes(&text);
    }
    let document = Document::parse(&body).context("the document can't be read")?;
    let root = child(document.root_element(), "body").context("the document is empty")?;
    let mut out = Out::default();
    book.blocks(root, &mut out, 0)?;
    for (id, text) in sorted(&book.footnotes) {
        if out.text.contains(&format!("[^{id}]")) {
            out.text.push_str(&format!("\n[^{id}]: {}\n", text.replace('\n', " ")));
        }
    }
    ensure!(out.text.len() <= LONGEST + PICTURES * 2, "the document is too long to show");
    Ok(DocumentReply::Word {
        markdown: out.text.trim().to_owned() + "\n",
        left_out: book.left_out.iter().map(|what| (*what).to_owned()).collect(),
    })
}

fn sorted(notes: &HashMap<String, String>) -> Vec<(&String, &String)> {
    let mut notes: Vec<_> = notes.iter().collect();
    notes.sort_by_key(|(id, _)| id.parse::<i64>().unwrap_or(i64::MAX));
    notes
}

/// The Markdown so far, and what the last block was.
#[derive(Default)]
struct Out {
    text: String,
    list: bool,
    /// The numbers reached at each level of a counted list.
    numbers: HashMap<(String, usize), usize>,
}

impl Out {
    fn block(&mut self, text: &str, list: bool) {
        if !self.text.is_empty() {
            self.text.push_str(if list && self.list { "\n" } else { "\n\n" });
        }
        self.text.push_str(text);
        self.list = list;
    }
}

impl Book {
    fn read_styles(&mut self, text: &str) {
        let Ok(document) = Document::parse(text) else {
            return;
        };
        for style in document.root_element().children().filter(|node| node.tag_name().name() == "style") {
            let Some(id) = attribute(style, "styleId") else {
                continue;
            };
            let name = value(style, "name").unwrap_or_default().to_lowercase();
            let format = child(style, "pPr");
            let level = name
                .strip_prefix("heading ")
                .and_then(|level| level.parse::<usize>().ok())
                .or_else(|| (name == "title").then_some(1))
                .or_else(|| format.and_then(|format| value(format, "outlineLvl")?.parse::<usize>().ok().map(|level| level + 1)))
                .filter(|level| (1..=9).contains(level));
            if let Some(level) = level {
                self.headings.insert(id.to_owned(), level.min(6));
            }
            if let Some(list) = format.and_then(list_of) {
                self.style_lists.insert(id.to_owned(), list);
            }
        }
    }

    fn read_lists(&mut self, text: &str) {
        let Ok(document) = Document::parse(text) else {
            return;
        };
        let root = document.root_element();
        let mut kinds: HashMap<&str, Vec<(usize, bool)>> = HashMap::new();
        for list in root.children().filter(|node| node.tag_name().name() == "abstractNum") {
            let levels = list
                .children()
                .filter(|node| node.tag_name().name() == "lvl")
                .filter_map(|level| {
                    let at = attribute(level, "ilvl")?.parse().ok()?;
                    Some((at, !matches!(value(level, "numFmt"), Some("bullet" | "none"))))
                })
                .collect();
            kinds.insert(attribute(list, "abstractNumId").unwrap_or_default(), levels);
        }
        for list in root.children().filter(|node| node.tag_name().name() == "num") {
            let Some(id) = attribute(list, "numId") else {
                continue;
            };
            for (level, counted) in value(list, "abstractNumId").and_then(|kind| kinds.get(kind)).into_iter().flatten() {
                self.counted.insert((id.to_owned(), *level), *counted);
            }
        }
    }

    fn read_targets(&mut self, text: &str) {
        let Ok(document) = Document::parse(text) else {
            return;
        };
        for link in document.root_element().children() {
            if let (Some(id), Some(target)) = (attribute(link, "Id"), attribute(link, "Target")) {
                self.targets.insert(id.to_owned(), target.to_owned());
            }
        }
    }

    /// Pictures become `data:` links, as many as fit in one reply.
    fn read_pictures(&mut self, archive: &mut Archive) {
        let mut left = PICTURES;
        let mut wanted: Vec<_> = self
            .targets
            .iter()
            .filter(|(_, target)| target.contains("media/"))
            .map(|(id, target)| (id.clone(), target.trim_start_matches('/').to_owned()))
            .collect();
        wanted.sort();
        for (id, target) in wanted {
            let kind = match target.rsplit('.').next().unwrap_or_default().to_lowercase().as_str() {
                "png" => "png",
                "jpg" | "jpeg" => "jpeg",
                "gif" => "gif",
                "webp" => "webp",
                "svg" => "svg+xml",
                _ => continue,
            };
            let name = if target.starts_with("word/") { target } else { format!("word/{target}") };
            let Some(bytes) = part(archive, &name).filter(|bytes| bytes.len() <= left) else {
                continue;
            };
            left -= bytes.len();
            self.pictures.insert(id, format!("data:image/{kind};base64,{}", outpost_protocol::base64::encode(&bytes)));
        }
    }

    fn read_footnotes(&mut self, text: &str) {
        let Ok(document) = Document::parse(text) else {
            return;
        };
        for note in document.root_element().children().filter(|node| node.tag_name().name() == "footnote") {
            // Those with a type are the lines that separate notes from text.
            if let (Some(id), None) = (attribute(note, "id"), attribute(note, "type")) {
                let mut out = Out::default();
                if self.blocks(note, &mut out, 0).is_ok() {
                    self.footnotes.insert(id.to_owned(), out.text.trim().to_owned());
                }
            }
        }
    }

    fn blocks(&mut self, parent: Node<'_, '_>, out: &mut Out, depth: usize) -> Result<()> {
        ensure!(depth < DEEPEST, "the document is nested too deeply to show");
        for node in parent.children() {
            ensure!(out.text.len() <= LONGEST + PICTURES * 2, "the document is too long to show");
            match node.tag_name().name() {
                "p" => self.paragraph(node, out),
                "tbl" => {
                    let table = self.table(node, depth)?;
                    if !table.is_empty() {
                        out.block(&table, false);
                    }
                }
                "sdt" => {
                    if let Some(content) = child(node, "sdtContent") {
                        self.blocks(content, out, depth + 1)?;
                    }
                }
                "ins" | "moveTo" | "customXml" | "smartTag" => self.blocks(node, out, depth + 1)?,
                _ => {}
            }
        }
        Ok(())
    }

    fn paragraph(&mut self, node: Node<'_, '_>, out: &mut Out) {
        let format = child(node, "pPr");
        let style = format.and_then(|format| value(format, "pStyle"));
        let mut spans = Vec::new();
        self.runs(node, &mut spans, 0);
        let level = style
            .and_then(|style| self.headings.get(style).copied())
            .or_else(|| format.and_then(|format| value(format, "outlineLvl")?.parse::<usize>().ok()).filter(|level| *level < 9).map(|level| (level + 1).min(6)));
        if level.is_some() {
            // A heading's style makes it bold already.
            for span in &mut spans {
                span.look.bold = false;
            }
        }
        let text = write_spans(&spans);
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if let Some(level) = level {
            out.block(&format!("{} {}", "#".repeat(level), text.replace("  \n", " ")), false);
            return;
        }
        let list = format
            .and_then(list_of)
            .or_else(|| style.and_then(|style| self.style_lists.get(style).cloned()))
            .filter(|(id, _)| id != "0");
        let Some((id, level)) = list else {
            out.block(&start_escaped(text), false);
            return;
        };
        let level = level.min(8);
        let indent = "    ".repeat(level);
        let mark = if self.counted.get(&(id.clone(), level)).copied().unwrap_or(false) {
            out.numbers.retain(|(list, at), _| *list != id || *at <= level);
            let number = out.numbers.entry((id, level)).or_insert(0);
            *number += 1;
            format!("{number}.")
        } else {
            "-".to_owned()
        };
        out.block(&format!("{indent}{mark} {}", text.replace('\n', &format!("\n{indent}    "))), true);
    }

    fn table(&mut self, node: Node<'_, '_>, depth: usize) -> Result<String> {
        let mut rows: Vec<Vec<String>> = Vec::new();
        for row in node.children().filter(|node| node.tag_name().name() == "tr") {
            let mut cells = Vec::new();
            for cell in row.children().filter(|node| node.tag_name().name() == "tc") {
                let mut out = Out::default();
                self.blocks(cell, &mut out, depth + 1)?;
                cells.push(out.text.trim().replace("  \n", " ").replace("\n\n", "<br>").replace('\n', "<br>").replace('|', "\\|"));
                // A cell over several columns leaves the others empty.
                let over = child(cell, "tcPr").and_then(|format| value(format, "gridSpan")?.parse::<usize>().ok()).unwrap_or(1);
                cells.extend((1..over.min(64)).map(|_| String::new()));
            }
            rows.push(cells);
        }
        let width = rows.iter().map(Vec::len).max().unwrap_or(0);
        if width == 0 {
            return Ok(String::new());
        }
        let mut lines = Vec::new();
        for (at, mut row) in rows.into_iter().enumerate() {
            row.resize(width, String::new());
            lines.push(format!("| {} |", row.join(" | ")));
            if at == 0 {
                lines.push(format!("|{}", " --- |".repeat(width)));
            }
        }
        Ok(lines.join("\n"))
    }

    fn runs(&mut self, parent: Node<'_, '_>, spans: &mut Vec<Span>, depth: usize) {
        if depth > DEEPEST {
            return;
        }
        for node in parent.children() {
            match node.tag_name().name() {
                "r" => self.run(node, spans),
                "hyperlink" => {
                    let at = spans.len();
                    self.runs(node, spans, depth + 1);
                    let target = attribute(node, "id").and_then(|id| self.targets.get(id));
                    if let Some(target) = target.filter(|target| target.starts_with("http") || target.starts_with("mailto:")) {
                        for span in &mut spans[at..] {
                            span.look.link = Some(target.replace(' ', "%20").replace('(', "%28").replace(')', "%29"));
                        }
                    }
                }
                "ins" | "moveTo" | "smartTag" | "fldSimple" | "sdt" | "sdtContent" | "customXml" => self.runs(node, spans, depth + 1),
                "oMath" | "oMathPara" => {
                    self.left_out.insert("the layout of formulas");
                    let text: String = node.descendants().filter(|node| node.tag_name().name() == "t").filter_map(|node| node.text()).collect();
                    spans.push(Span { text, look: Look { italic: true, ..Look::default() } });
                }
                "del" | "moveFrom" => {
                    self.left_out.insert("deleted text of tracked changes");
                }
                "commentReference" | "commentRangeStart" => {
                    self.left_out.insert("comments");
                }
                _ => {}
            }
        }
    }

    fn run(&mut self, node: Node<'_, '_>, spans: &mut Vec<Span>) {
        let look = child(node, "rPr").map_or_else(Look::default, |format| Look {
            bold: on(format, "b"),
            italic: on(format, "i"),
            strike: on(format, "strike") || on(format, "dstrike"),
            code: child(format, "rFonts").and_then(|fonts| attribute(fonts, "ascii")).is_some_and(|font| {
                let font = font.to_lowercase();
                ["courier", "consolas", "mono", "menlo"].iter().any(|name| font.contains(name))
            }),
            link: None,
        });
        if child(node, "rPr").is_some_and(|format| on(format, "vanish")) {
            return;
        }
        for piece in node.children() {
            let text = match piece.tag_name().name() {
                "t" => piece.text().unwrap_or_default().to_owned(),
                "tab" => "\t".into(),
                "br" | "cr" if attribute(piece, "type").is_none() => "\n".into(),
                "noBreakHyphen" => "\u{2011}".into(),
                "footnoteReference" => {
                    if let Some(id) = attribute(piece, "id") {
                        spans.push(Span::raw(format!("[^{id}]")));
                    }
                    continue;
                }
                "commentReference" => {
                    self.left_out.insert("comments");
                    continue;
                }
                "drawing" | "pict" | "object" | "AlternateContent" => {
                    self.picture(piece, spans);
                    continue;
                }
                _ => continue,
            };
            spans.push(Span { text, look: look.clone() });
        }
    }

    fn picture(&mut self, node: Node<'_, '_>, spans: &mut Vec<Span>) {
        if node.descendants().any(|node| node.tag_name().name() == "txbxContent") {
            self.left_out.insert("text boxes");
        }
        let about = node
            .descendants()
            .find(|node| node.tag_name().name() == "docPr")
            .and_then(|node| attribute(node, "descr"))
            .unwrap_or_default()
            .replace(['[', ']', '\n'], " ");
        let mut seen = BTreeSet::new();
        for found in node.descendants() {
            let id = match found.tag_name().name() {
                "blip" => attribute(found, "embed"),
                "imagedata" => attribute(found, "id"),
                _ => None,
            };
            // Newer Word files hold the same picture twice, for older readers.
            let Some(id) = id.filter(|id| seen.insert(*id)) else {
                continue;
            };
            match self.pictures.get(id) {
                Some(data) => spans.push(Span::raw(format!("![{about}]({data})"))),
                None => {
                    self.left_out.insert("pictures that are too large or of an unknown kind");
                }
            }
        }
    }
}

fn list_of(format: Node<'_, '_>) -> Option<(String, usize)> {
    let list = child(format, "numPr")?;
    let level = value(list, "ilvl").and_then(|level| level.parse().ok()).unwrap_or(0);
    Some((value(list, "numId")?.to_owned(), level))
}

#[derive(Clone, Default, PartialEq)]
struct Look {
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
    link: Option<String>,
}

struct Span {
    text: String,
    look: Look,
}

impl Span {
    /// Markdown that is written as it is.
    fn raw(text: String) -> Self {
        Self { text: format!("\0{text}"), look: Look::default() }
    }
}

fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '~' | '$') {
            out.push('\\');
        }
        match ch {
            '\n' => out.push_str("  \n"),
            '\t' => out.push(' '),
            ch => out.push(ch),
        }
    }
    out
}

/// Keeps text that starts like a heading, a list or a rule from being one.
fn start_escaped(text: &str) -> String {
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    if digits > 0 && text[digits..].starts_with(['.', ')']) {
        return format!("{}\\{}", &text[..digits], &text[digits..]);
    }
    if text.starts_with(['#', '-', '+', '=', '|']) {
        return format!("\\{text}");
    }
    text.to_owned()
}

fn write_spans(spans: &[Span]) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < spans.len() {
        if let Some(raw) = spans[at].text.strip_prefix('\0') {
            out.push_str(raw);
            at += 1;
            continue;
        }
        // Word splits one phrase over many runs; marks go around all of it.
        let look = &spans[at].look;
        let mut text = String::new();
        while at < spans.len() && spans[at].look == *look && !spans[at].text.starts_with('\0') {
            text.push_str(&spans[at].text);
            at += 1;
        }
        let inner = text.trim();
        if inner.is_empty() {
            out.push_str(&escaped(&text));
            continue;
        }
        let start = &text[..text.len() - text.trim_start().len()];
        let end = &text[text.trim_end().len()..];
        let mut body = if look.code && !inner.contains(['`', '\n']) { format!("`{inner}`") } else { escaped(inner) };
        for (wanted, mark) in [(look.strike, "~~"), (look.italic, "*"), (look.bold, "**")] {
            if wanted {
                body = format!("{mark}{body}{mark}");
            }
        }
        if let Some(link) = &look.link {
            body = format!("[{body}]({link})");
        }
        out.push_str(&escaped(start));
        out.push_str(&body);
        out.push_str(&escaped(end));
    }
    out
}
