//! Rows of Excel and OpenDocument spreadsheets, as the text their cells show.

use anyhow::{Context, Result, ensure};
use calamine::{Data, Range, Reader, open_workbook_auto};
use outpost_protocol::DocumentReply;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const MOST_ROWS: usize = 1000;
const MOST_COLUMNS: usize = 256;
const LONGEST_CELL: usize = 2000;

struct Opened {
    file: PathBuf,
    changed: Option<SystemTime>,
    sheet: usize,
    names: Vec<String>,
    range: Range<Data>,
}

/// The sheet read last: paging through one must not read its file again.
static LAST: Mutex<Option<Arc<Opened>>> = Mutex::new(None);

fn open(file: &Path, sheet: usize) -> Result<Arc<Opened>> {
    let changed = fs::metadata(file)?.modified().ok();
    let mut last = LAST.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(opened) = last.as_ref()
        && opened.file == file
        && opened.changed == changed
        && opened.sheet == sheet
    {
        return Ok(opened.clone());
    }
    let mut book = open_workbook_auto(file).context("the spreadsheet can't be read")?;
    let names = book.sheet_names();
    ensure!(!names.is_empty(), "the spreadsheet has no sheets");
    let name = names.get(sheet).with_context(|| format!("no sheet {}", sheet + 1))?;
    // A chart has a tab too, and no cells.
    let range = book.worksheet_range(name).unwrap_or_default();
    let opened = Arc::new(Opened { file: file.to_owned(), changed, sheet, names, range });
    *last = Some(opened.clone());
    Ok(opened)
}

pub(super) fn read(file: &Path, sheet: usize, first: usize, count: usize) -> Result<DocumentReply> {
    let opened = open(file, sheet)?;
    // Counted from A1, so that rows and columns have the names a formula uses.
    let (height, width) = opened
        .range
        .end()
        .map_or((0, 0), |(row, column)| (row as usize + 1, column as usize + 1));
    let columns = width.min(MOST_COLUMNS);
    let rows = (first..height.min(first.saturating_add(count.min(MOST_ROWS))))
        .map(|row| {
            (0..columns)
                .map(|column| {
                    opened
                        .range
                        .get_value((row as u32, column as u32))
                        .map(text)
                        .unwrap_or_default()
                })
                .collect()
        })
        .collect();
    Ok(DocumentReply::Sheet { sheets: opened.names.clone(), rows, height, width: columns })
}

fn text(cell: &Data) -> String {
    let mut text = match cell {
        Data::DateTime(at) if at.is_datetime() => {
            let (year, month, day, hour, minute, second, _) = at.to_ymd_hms_milli();
            let date = format!("{year:04}-{month:02}-{day:02}");
            let time = format!("{hour:02}:{minute:02}:{second:02}");
            match (at.as_f64() < 1.0, at.as_f64().fract() == 0.0) {
                (true, _) => time,
                (_, true) => date,
                _ => format!("{date} {time}"),
            }
        }
        Data::DateTime(length) => {
            let seconds = (length.as_f64() * 86_400.0).round() as i64;
            format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
        }
        Data::Bool(true) => "TRUE".into(),
        Data::Bool(false) => "FALSE".into(),
        // 0.1 + 0.2 shows as 0.3, as a spreadsheet shows it.
        Data::Float(number) => format!("{number:.15e}").parse::<f64>().map_or_else(
            |_| number.to_string(),
            |number| {
                let short = format!("{number:.14e}").parse::<f64>().unwrap_or(number);
                short.to_string()
            },
        ),
        other => other.to_string(),
    };
    if text.len() > LONGEST_CELL {
        let end = (0..=LONGEST_CELL).rev().find(|at| text.is_char_boundary(*at)).unwrap_or(0);
        text.truncate(end);
        text.push('…');
    }
    text
}
