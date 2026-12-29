//! Whether a package's `outpost.json` can be used, and what is wrong with it.

use super::{BUILT_IN_METHODS, valid_requirement};
use anyhow::{Result, bail, ensure};
use outpost_protocol::{
    PackageHighlighter, PackageKind, PackageLanguage, PackageManifest, PackagePlace,
    PackageSetting, PackageShow,
};
use regex::Regex;
use serde_json::Value;
use std::path::{Component, Path};

const MAX_KINDS: usize = 32;
const MAX_METHODS: usize = 64;
const MAX_SETTINGS: usize = 64;
const MAX_THEMES: usize = 32;
const MAX_TOKENS: usize = 64;
/// What a token rule may color, in the editor's own words.
const TOKENS: [&str; 8] = [
    "comment", "keyword", "string", "number", "title", "attr", "built", "deletion",
];

pub(super) fn valid_package_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_'))
        && !id.contains("..")
}

pub(super) fn valid_kind(kind: &str) -> bool {
    !kind.is_empty()
        && kind.len() <= 32
        && kind.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && kind
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn valid_method(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.chars().next().is_some_and(|c| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-'))
}

/// A key such as `mod+shift+n`: modifiers, then one key.
fn valid_key(key: &str) -> bool {
    let parts: Vec<&str> = key.split('+').collect();
    let Some((main, mods)) = parts.split_last() else {
        return false;
    };
    let named = matches!(
        *main,
        "enter"
            | "escape"
            | "tab"
            | "space"
            | "backspace"
            | "delete"
            | "home"
            | "end"
            | "pageup"
            | "pagedown"
            | "up"
            | "down"
            | "left"
            | "right"
            | "arrowup"
            | "arrowdown"
            | "arrowleft"
            | "arrowright"
            | "comma"
            | "period"
            | "slash"
            | "backslash"
            | "minus"
            | "equal"
            | "semicolon"
            | "quote"
            | "bracketleft"
            | "bracketright"
            | "backquote"
    );
    let function = main
        .strip_prefix('f')
        .and_then(|number| number.parse::<u8>().ok())
        .is_some_and(|number| (1..=24).contains(&number));
    let single = main.len() == 1
        && main
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ",./;'[]\\`-=".contains(ch));
    (named || function || single)
        && mods.len() <= 4
        && mods
            .iter()
            .all(|part| matches!(*part, "mod" | "cmd" | "ctrl" | "alt" | "shift" | "meta"))
}

fn valid_setting_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn valid_extension(ext: &str) -> bool {
    let Some(rest) = ext.strip_prefix('.') else {
        return false;
    };
    (1..=32).contains(&rest.len()) && rest.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn valid_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

fn valid_color(color: &str) -> bool {
    if let Some(hex) = color.strip_prefix('#') {
        return hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    let mut chars = color.chars();
    match chars.next() {
        Some(first) if first.is_ascii_alphabetic() => {}
        _ => return false,
    }
    chars.all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
}

/// A `.json` file inside the package.
fn valid_theme_path(path: &str) -> bool {
    path.ends_with(".json")
        && path.len() <= 255
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

/// The rules that color a language's text. A window runs them as JavaScript
/// patterns, which may look around, so only their size and names are checked.
fn validate_tokens(language: &PackageLanguage) -> Result<()> {
    ensure!(
        language.tokens.len() <= MAX_TOKENS,
        "language {} has more than {MAX_TOKENS} token rules",
        language.id
    );
    for rule in &language.tokens {
        ensure!(
            !rule.pattern.is_empty() && rule.pattern.len() <= 4096,
            "language {}'s token patterns are 1 to 4096 characters",
            language.id
        );
        ensure!(
            TOKENS.contains(&rule.token.as_str()),
            "language {} has token {:?}; tokens are {}",
            language.id,
            rule.token,
            TOKENS.join(", ")
        );
    }
    Ok(())
}

/// Checks a manifest read from `dir`, whose folder name must be its id.
pub fn validate(manifest: &PackageManifest, folder: &str) -> Result<()> {
    ensure!(manifest.outpost == 2, "outpost must be 2");
    ensure!(
        valid_package_id(&manifest.id),
        "id {:?} is not a package id",
        manifest.id
    );
    ensure!(
        manifest.id == folder,
        "id {} doesn't match its folder {folder}",
        manifest.id
    );
    ensure!(
        manifest.name.len() <= 200
            && manifest.version.len() <= 64
            && manifest.description.len() <= 2000,
        "name, version or description is too long"
    );
    for requirement in &manifest.requires {
        ensure!(
            valid_requirement(requirement),
            "requirement {requirement:?} isn't protocol:<n>, program:<name>, os:<name> or client:<feature>"
        );
    }
    ensure!(
        manifest.settings.len() <= MAX_SETTINGS,
        "a package has at most {MAX_SETTINGS} settings"
    );
    for (index, setting) in manifest.settings.iter().enumerate() {
        validate_setting(setting)?;
        ensure!(
            manifest.settings[..index]
                .iter()
                .all(|other| other.key != setting.key),
            "setting {} is listed twice",
            setting.key
        );
    }
    ensure!(
        !manifest.blocks.is_empty()
            || !manifest.themes.is_empty()
            || !manifest.languages.is_empty()
            || !manifest.highlighters.is_empty(),
        "a package lists at least one block, theme, language or highlighter"
    );
    ensure!(
        manifest.themes.len() <= MAX_THEMES && manifest.themes.iter().all(|path| valid_theme_path(path)),
        "themes are up to {MAX_THEMES} .json files inside the package"
    );
    validate_languages(&manifest.languages, &manifest.highlighters)?;
    ensure!(
        manifest.blocks.len() <= MAX_KINDS,
        "a package lists at most {MAX_KINDS} blocks"
    );
    for (index, block) in manifest.blocks.iter().enumerate() {
        ensure!(
            manifest.blocks[..index]
                .iter()
                .all(|other| other.kind != block.kind),
            "block kind {} is listed twice",
            block.kind
        );
        validate_kind(block)?;
    }
    Ok(())
}

fn validate_setting(setting: &PackageSetting) -> Result<()> {
    ensure!(
        valid_setting_key(&setting.key),
        "setting key {:?} must be letters, digits and _",
        setting.key
    );
    ensure!(
        !setting.title.is_empty() && setting.title.len() <= 200 && setting.description.len() <= 2000,
        "setting {} needs a short title",
        setting.key
    );
    match (setting.kind.as_str(), &setting.default) {
        ("text", None | Some(Value::String(_))) | ("switch", None | Some(Value::Bool(_))) => {}
        ("secret", None) => {}
        ("secret", Some(_)) => bail!("secret setting {} can't have a default", setting.key),
        ("text" | "switch", Some(_)) => bail!(
            "setting {}'s default doesn't fit its type",
            setting.key
        ),
        (other, _) => bail!(
            "setting {} has type {other:?}; use text, switch or secret",
            setting.key
        ),
    }
    Ok(())
}

fn validate_kind(block: &PackageKind) -> Result<()> {
    ensure!(
        valid_kind(&block.kind),
        "block kind {:?} isn't lowercase letters, digits and -",
        block.kind
    );
    ensure!(
        !block.title.is_empty() && block.title.len() <= 200,
        "block {} needs a short title",
        block.kind
    );
    ensure!(
        !block.run.is_empty() && block.run.len() <= 64,
        "block {} needs run, a program and its arguments",
        block.kind
    );
    ensure!(
        block
            .run
            .iter()
            .all(|arg| !arg.contains('\0') && arg.len() <= 4096),
        "block {}'s run has a bad argument",
        block.kind
    );
    ensure!(
        block.methods.len() <= MAX_METHODS,
        "block {} has too many methods",
        block.kind
    );
    if block.place == PackagePlace::Sidebar {
        ensure!(
            block.show == PackageShow::View,
            "block {} shows in the sidebar, so it must show a view",
            block.kind
        );
    }
    if block.autostart {
        ensure!(
            block.show != PackageShow::Terminal,
            "block {} starts with the workspace, so it can't be a terminal",
            block.kind
        );
    }
    if block.show == PackageShow::Terminal {
        ensure!(
            block.methods.is_empty() && block.subscribe.is_empty(),
            "block {} runs in a terminal; it has no methods or subscriptions",
            block.kind
        );
    }
    if let Some(opens) = &block.opens {
        ensure!(
            block.show != PackageShow::None && block.place == PackagePlace::Dock,
            "block {} opens files, so it must show in the dock",
            block.kind
        );
        ensure!(
            !opens.extensions.is_empty() || !opens.globs.is_empty(),
            "block {}'s opens needs extensions or globs",
            block.kind
        );
        ensure!(
            (-1000..=1000).contains(&opens.priority),
            "block {}'s opens priority is -1000 to 1000",
            block.kind
        );
        for ext in &opens.extensions {
            ensure!(
                (1..=32).contains(&ext.len()) && ext.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric())),
                "block {} opens extension {ext:?}, which isn't like csv or tar.gz",
                block.kind
            );
        }
        for glob in &opens.globs {
            ensure!(
                !glob.is_empty() && glob.len() <= 256 && !glob.contains('\0'),
                "block {} has a bad glob",
                block.kind
            );
        }
    }
    for topic in &block.subscribe {
        ensure!(
            crate::bus::valid_topic(topic),
            "block {} subscribes to {topic:?}, which isn't a topic",
            block.kind
        );
    }
    for (at, method) in block.methods.iter().enumerate() {
        ensure!(
            valid_method(&method.name),
            "block {} has a method named {:?}",
            block.kind,
            method.name
        );
        ensure!(
            method.name != "new" && !BUILT_IN_METHODS.contains(&method.name.as_str()),
            "block {}: {} is a method every block has",
            block.kind,
            method.name
        );
        ensure!(
            block.methods[..at]
                .iter()
                .all(|other| other.name != method.name),
            "block {} lists {} twice",
            block.kind,
            method.name
        );
        if let Some(title) = &method.palette {
            ensure!(
                !title.is_empty() && title.len() <= 200,
                "{}.{}'s palette title must be short",
                block.kind,
                method.name
            );
        }
        if let Some(key) = &method.key {
            ensure!(
                valid_key(key),
                "{}.{}'s key {key:?} isn't like mod+shift+n or f6",
                block.kind,
                method.name
            );
        }
        for schema in [&method.input_schema, &method.output_schema]
            .into_iter()
            .flatten()
        {
            ensure!(
                schema.is_object(),
                "{}.{}'s schemas must be objects",
                block.kind,
                method.name
            );
        }
    }
    for (at, role) in block.roles.iter().enumerate() {
        let Some((_, needs)) = outpost_protocol::ROLES.iter().find(|(name, _)| name == role) else {
            bail!(
                "block {} lists role {role:?}; roles are {}",
                block.kind,
                outpost_protocol::ROLES.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(", ")
            );
        };
        ensure!(
            !matches!(role.as_str(), "agent" | "terminal"),
            "block {}: the {role} role is the built-in kinds'",
            block.kind
        );
        ensure!(
            block.roles[..at].iter().all(|other| other != role),
            "block {} lists role {role} twice",
            block.kind
        );
        for method in *needs {
            ensure!(
                block.methods.iter().any(|item| item.name == *method),
                "block {} fills the {role} role, so it needs a {method} method",
                block.kind
            );
        }
    }
    let formatter = block.roles.iter().any(|role| role == "formatter");
    ensure!(
        formatter == !block.formats.is_empty(),
        "block {}: a formatter lists the extensions it formats in formats, and only a formatter has formats",
        block.kind
    );
    ensure!(
        block.formats.len() <= 32
            && block
                .formats
                .iter()
                .all(|ext| valid_extension(&format!(".{ext}"))),
        "block {}: formats are up to 32 extensions without the dot, such as \"zig\"",
        block.kind
    );
    if block.roles.iter().any(|role| role == "language") {
        ensure!(
            block.show == PackageShow::None && !block.autostart && block.methods.is_empty(),
            "block {}: a language server shows none, has no methods and isn't autostarted; the lsp block runs it",
            block.kind
        );
        ensure!(
            !block.languages.is_empty(),
            "block {}: a language server lists the languages it serves",
            block.kind
        );
    }
    validate_languages(&block.languages, &block.highlighters)
}

fn validate_languages(languages: &[PackageLanguage], highlighters: &[PackageHighlighter]) -> Result<()> {
    for language in languages {
        ensure!(
            valid_id(&language.id),
            "language id {:?} must match [a-z0-9.-]",
            language.id
        );
        ensure!(
            !language.extensions.is_empty() || !language.filenames.is_empty(),
            "language {} needs an extension or a file name",
            language.id
        );
        ensure!(
            language.extensions.iter().all(|ext| valid_extension(ext)),
            "language {} extensions look like .ext",
            language.id
        );
        ensure!(
            language.filenames.iter().all(|name| valid_filename(name)),
            "language {} has a bad file name",
            language.id
        );
        validate_tokens(language)?;
        if let Some(maps_to) = &language.maps_to {
            ensure!(
                valid_id(maps_to),
                "language {} mapsTo must match [a-z0-9.-]",
                language.id
            );
        }
    }
    for highlighter in highlighters {
        ensure!(
            valid_id(&highlighter.id),
            "highlighter id {:?} must match [a-z0-9.-]",
            highlighter.id
        );
        ensure!(
            !highlighter.pattern.is_empty() && highlighter.pattern.len() <= 1024,
            "highlighter {} pattern must be 1 to 1024 characters",
            highlighter.id
        );
        if let Err(error) = Regex::new(&highlighter.pattern) {
            bail!("highlighter {} pattern: {error}", highlighter.id);
        }
        if let Some(scope) = &highlighter.scope {
            ensure!(
                !scope.is_empty() && !scope.contains('\0') && scope.len() <= 1024,
                "highlighter {} scope must be a glob",
                highlighter.id
            );
        }
        ensure!(
            valid_color(&highlighter.color),
            "highlighter {} color must be a theme token or #rrggbb",
            highlighter.id
        );
    }
    Ok(())
}
