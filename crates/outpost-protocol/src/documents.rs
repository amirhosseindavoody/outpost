//! Documents that aren't text: the daemon reads a PDF, a Word document or a
//! spreadsheet, or typesets LaTeX, and sends what a window can draw.

use serde::{Deserialize, Serialize};

/// What to do with the file of a `document` request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum DocumentOp {
    /// How many pages a PDF has and how large they are.
    Pages {
        /// The PDF that `typeset` last made of this LaTeX file.
        #[serde(default)]
        typeset: bool,
    },
    /// One page of a PDF as a PNG `width` pixels wide.
    Page {
        page: u32,
        width: u32,
        #[serde(default)]
        typeset: bool,
    },
    /// Typeset a LaTeX file.
    Typeset,
    /// A Word document as Markdown.
    Word,
    /// Rows of one sheet of a spreadsheet file.
    Sheet {
        #[serde(default)]
        sheet: usize,
        #[serde(default)]
        first: usize,
        count: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DocumentReply {
    /// Each page's width and height in hundredths of a point (1/7200 inch).
    Pages { pages: Vec<(u32, u32)> },
    /// A PNG in base64.
    Page { data: String },
    Typeset {
        ok: bool,
        /// The program that ran, and what it said when it failed or warned.
        program: String,
        messages: Vec<TypesetMessage>,
    },
    Word {
        markdown: String,
        /// What the document has that Markdown can't show.
        left_out: Vec<String>,
    },
    Sheet {
        sheets: Vec<String>,
        rows: Vec<Vec<String>>,
        /// Rows and columns of the whole sheet.
        height: usize,
        width: usize,
    },
}

/// One error or warning of a LaTeX run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TypesetMessage {
    pub error: bool,
    pub text: String,
    /// 1-based line in the file, when the log names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}
