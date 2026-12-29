//! A package as its `outpost.json` describes it and as the daemon reports it.

use crate::default_true;
use serde::{Deserialize, Serialize};

/// A package found on the host (see `package_list`). `error` says why its
/// manifest can't be used; `missing` lists the requirements the host can't
/// meet. Its blocks run only when both are empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    /// `workspace` or `user`.
    pub source: String,
    pub path: String,
    /// Whether it is on for this workspace.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Its block kinds as the manifest lists them; each is
    /// `<package id>/<kind>` in the block registry.
    #[serde(default)]
    pub kinds: Vec<PackageKind>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub settings: Vec<PackageSetting>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub themes: Vec<PackageTheme>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<PackageLanguage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlighters: Vec<PackageHighlighter>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
}

/// A package's `outpost.json`: what it is and the block kinds it ships.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageManifest {
    pub outpost: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub requires: Vec<String>,
    #[serde(default)]
    pub settings: Vec<PackageSetting>,
    #[serde(default)]
    pub blocks: Vec<PackageKind>,
    /// Theme files inside the package, for the window's list of themes.
    #[serde(default)]
    pub themes: Vec<String>,
    /// Languages for the editor that need no program.
    #[serde(default)]
    pub languages: Vec<PackageLanguage>,
    #[serde(default)]
    pub highlighters: Vec<PackageHighlighter>,
}

/// A theme file of a package, as text for the window to read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageTheme {
    pub file: String,
    pub text: String,
}

/// A package a source or the official list offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageOffer {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    /// Where the list says it comes from; empty for one found in a source.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
}

/// An installed package that its source has something newer for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackageUpdate {
    pub id: String,
    /// The version the official list names; a Git source only says it moved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// How a block shows itself: a view it pushes, a program in a terminal, or
/// nothing (a service that runs in the background).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PackageShow {
    View,
    Terminal,
    None,
}

/// Where a view block shows: a tab in the dock, or a section of the sidebar.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PackagePlace {
    #[default]
    Dock,
    Sidebar,
}

/// One block kind of a package.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageKind {
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub show: PackageShow,
    #[serde(default)]
    pub place: PackagePlace,
    pub run: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub methods: Vec<PackageMethod>,
    /// Event topics the block gets as `event` lines from its start.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subscribe: Vec<String>,
    /// One block of this kind starts with the workspace (a service).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub autostart: bool,
    /// Files this kind opens, beside the built-in viewers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opens: Option<PackageOpens>,
    /// Languages it adds to the editor, by file extension or name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<PackageLanguage>,
    /// Patterns the editor colours.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlighters: Vec<PackageHighlighter>,
    /// Roles it fills (see [`ROLES`]); a kind that `opens` files is a
    /// viewer without saying so.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<String>,
    /// For a `formatter`: the file extensions (without the dot) whose
    /// Format Document it answers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub formats: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageMethod {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<serde_json::Value>,
    /// Lists the method in the command palette under this title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    /// A key that calls it, such as `mod+shift+n`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageOpens {
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub globs: Vec<String>,
    /// Against the built-in viewers: the text editor is 0, tables 60, images 70.
    #[serde(default)]
    pub priority: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageLanguage {
    pub id: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub filenames: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "mapsTo")]
    pub maps_to: Option<String>,
    /// How its text is colored, first match first, when no built-in language fits.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tokens: Vec<PackageToken>,
}

/// Colors what `pattern` matches (it may span lines) as `token`: `comment`,
/// `keyword`, `string`, `number`, `title`, `attr`, `built` or `deletion`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageToken {
    #[serde(rename = "match")]
    pub pattern: String,
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageHighlighter {
    pub id: String,
    pub pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub color: String,
}

/// A setting the user fills in; a package's programs get it as
/// `OUTPOST_SETTING_<KEY>` and in `start`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PackageSetting {
    pub key: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    /// `text`, `switch` or `secret`.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
}
