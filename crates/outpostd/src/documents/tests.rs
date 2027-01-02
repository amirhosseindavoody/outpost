use super::*;
use std::path::Path;
use std::io::Write;

struct Folder(PathBuf);

impl Folder {
    fn open(&self) -> Workspace {
        Workspace::open(self.0.to_str().unwrap()).unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn folder(name: &str) -> Folder {
    let path = std::env::temp_dir().join(format!("outpost-documents-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    Folder(path)
}

fn pack(path: &Path, parts: &[(&str, &[u8])]) {
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, bytes) in parts {
        zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
}

const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main""#;

#[test]
fn a_word_document_reads_as_markdown() {
    let folder = folder("word");
    let body = format!(
        r#"<w:document {W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Results &amp; notes</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">bold </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>word</w:t></w:r><w:r><w:t>, a_b, </w:t></w:r><w:hyperlink r:id="rId1"><w:r><w:t>a link</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="2"/></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>one</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>inner</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>two</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>k|v</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>n</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>1. not a list</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
<w:p><w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r></w:p>
</w:body></w:document>"#
    );
    let styles = format!(r#"<w:styles {W}><w:style w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>"#);
    let lists = format!(
        r#"<w:numbering {W}><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num></w:numbering>"#
    );
    let links = r#"<Relationships><Relationship Id="rId1" Target="https://example.com/a"/><Relationship Id="rId2" Target="media/i.png"/></Relationships>"#;
    let notes = format!(r#"<w:footnotes {W}><w:footnote w:type="separator" w:id="0"/><w:footnote w:id="2"><w:p><w:r><w:t>See there.</w:t></w:r></w:p></w:footnote></w:footnotes>"#);
    pack(
        &folder.0.join("a.docx"),
        &[
            ("word/document.xml", body.as_bytes()),
            ("word/styles.xml", styles.as_bytes()),
            ("word/numbering.xml", lists.as_bytes()),
            ("word/_rels/document.xml.rels", links.as_bytes()),
            ("word/footnotes.xml", notes.as_bytes()),
            ("word/media/i.png", b"png"),
        ],
    );
    let DocumentReply::Word { markdown, left_out } = read(&folder.open(), "a.docx", DocumentOp::Word).unwrap() else {
        panic!("not a Word reply");
    };
    assert_eq!(
        markdown,
        "## Results & notes\n\nA **bold word**, a\\_b, [a link](https://example.com/a)[^2]\n\n1. one\n    - inner\n2. two\n\n| k\\|v | n |\n| --- | --- |\n| x |  |\n\n1\\. not a list\n\n![](data:image/png;base64,cG5n)\n[^2]: See there.\n"
    );
    assert_eq!(left_out, ["deleted text of tracked changes"]);
    fs::write(folder.0.join("b.docx"), "old").unwrap();
    assert!(read(&folder.open(), "b.docx", DocumentOp::Word).is_err());
}

#[test]
fn a_spreadsheet_gives_its_sheets_and_rows_from_a1() {
    let folder = folder("sheet");
    let main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    let relation = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    pack(
        &folder.0.join("a.xlsx"),
        &[
            ("[Content_Types].xml", br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#),
            ("_rels/.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{relation}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#).as_bytes()),
            ("xl/workbook.xml", format!(r#"<workbook xmlns="{main}" xmlns:r="{relation}"><sheets><sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>"#).as_bytes()),
            ("xl/_rels/workbook.xml.rels", format!(r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{relation}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="{relation}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="{relation}/styles" Target="styles.xml"/></Relationships>"#).as_bytes()),
            ("xl/styles.xml", format!(r#"<styleSheet xmlns="{main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>"#).as_bytes()),
            ("xl/worksheets/sheet1.xml", format!(r#"<worksheet xmlns="{main}"><sheetData><row r="2"><c r="B2" t="inlineStr"><is><t>name</t></is></c><c r="C2"><v>0.30000000000000004</v></c><c r="D2" s="1"><v>46385</v></c><c r="E2" t="b"><v>1</v></c></row><row r="3"><c r="C3"><v>12</v></c></row></sheetData></worksheet>"#).as_bytes()),
            ("xl/worksheets/sheet2.xml", format!(r#"<worksheet xmlns="{main}"><sheetData/></worksheet>"#).as_bytes()),
        ],
    );
    let rows_of = |sheet, first, count| read(&folder.open(), "a.xlsx", DocumentOp::Sheet { sheet, first, count });
    let row = |cells: &[&str]| cells.iter().map(|cell| (*cell).to_owned()).collect::<Vec<_>>();
    assert_eq!(
        rows_of(0, 0, 2).unwrap(),
        DocumentReply::Sheet {
            sheets: vec!["First".into(), "Second".into()],
            rows: vec![row(&["", "", "", "", ""]), row(&["", "name", "0.3", "2026-12-29", "TRUE"])],
            height: 3,
            width: 5,
        }
    );
    let DocumentReply::Sheet { rows, .. } = rows_of(0, 2, 100).unwrap() else { panic!("not a sheet") };
    assert_eq!(rows, [row(&["", "", "12", "", ""])]);
    assert!(matches!(rows_of(1, 0, 10).unwrap(), DocumentReply::Sheet { height: 0, .. }));
    assert!(rows_of(2, 0, 10).is_err());
}

#[cfg(unix)]
#[test]
fn files_outside_the_workspace_are_refused() {
    let folder = folder("outside");
    std::os::unix::fs::symlink("/etc/hostname", folder.0.join("link.pdf")).unwrap();
    for path in ["link.pdf", "../x.pdf", "."] {
        assert!(read(&folder.open(), path, DocumentOp::Pages { typeset: false }).is_err());
    }
}
