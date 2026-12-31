//! PDF pages, drawn by poppler's `pdfinfo` and `pdftoppm`.

use super::{not_installed, run};
use anyhow::{Result, bail, ensure};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const MOST_PAGES: u32 = 5000;
const WIDEST: u32 = 6000;
/// A page is sent in one reply, which has its own limit.
const LARGEST_PICTURE: usize = 5 * 1024 * 1024;
const TIME: Duration = Duration::from_secs(30);

fn poppler(command: &mut Command) -> Result<Vec<u8>> {
    let output = run(command, TIME).map_err(|error| {
        if not_installed(&error) {
            anyhow::anyhow!("PDF files need poppler-utils on the workspace's host (on Debian and Ubuntu: apt install poppler-utils)")
        } else {
            error
        }
    })?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr);
        bail!("{}", text.lines().find(|line| !line.trim().is_empty()).unwrap_or("the PDF can't be read"));
    }
    Ok(output.stdout)
}

pub(super) fn pages(file: &Path) -> Result<Vec<(u32, u32)>> {
    let last = MOST_PAGES.to_string();
    let text = poppler(outpost_protocol::local::background("pdfinfo").args(["-f", "1", "-l", &last, "--"]).arg(file))?;
    let pages = parse_pages(&String::from_utf8_lossy(&text));
    ensure!(!pages.is_empty(), "the PDF has no pages");
    Ok(pages)
}

/// Reads lines such as `Page    3 size: 612 x 792 pts (letter)` and
/// `Page    3 rot:  90`, which turns the page before it.
fn parse_pages(text: &str) -> Vec<(u32, u32)> {
    let mut pages = Vec::new();
    for line in text.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["Page", _, "size:", width, "x", height, ..] => {
                let hundredths = |text: &str| text.parse::<f64>().map(|points| (points * 100.0).round() as u32);
                if let (Ok(width), Ok(height)) = (hundredths(width), hundredths(height)) {
                    pages.push((width.max(1), height.max(1)));
                }
            }
            ["Page", _, "rot:", "90" | "270"] => {
                if let Some(page) = pages.last_mut() {
                    *page = (page.1, page.0);
                }
            }
            _ => {}
        }
    }
    pages
}

/// Page `page` (from 1), `width` pixels wide, as a PNG in base64.
pub(super) fn page(file: &Path, page: u32, width: u32) -> Result<String> {
    ensure!((1..=MOST_PAGES).contains(&page), "no page {page}");
    let mut width = width.clamp(16, WIDEST);
    loop {
        let number = page.to_string();
        let png = poppler(
            outpost_protocol::local::background("pdftoppm")
                .args(["-png", "-f", &number, "-l", &number, "-singlefile"])
                .args(["-scale-to-x", &width.to_string(), "-scale-to-y", "-1", "--"])
                .arg(file),
        )?;
        ensure!(png.starts_with(b"\x89PNG"), "page {page} can't be drawn");
        if png.len() <= LARGEST_PICTURE || width <= 800 {
            return Ok(outpost_protocol::base64::encode(&png));
        }
        width = width * 2 / 3;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_sizes_are_read_with_their_turn() {
        let text = "Title: a\nPages:          2\nPage    1 size: 612 x 792 pts (letter)\nPage    1 rot:  0\nPage    2 size: 595.28 x 841.89 pts (A4)\nPage    2 rot:  90\n";
        assert_eq!(parse_pages(text), [(61200, 79200), (84189, 59528)]);
    }
}
