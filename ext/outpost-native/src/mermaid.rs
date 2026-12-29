//! Mermaid diagrams for the Markdown preview, drawn in Rust. The preview's
//! `TextView` has no web view or JavaScript to run mermaid.js, so a pure-Rust
//! renderer lays the diagram out as SVG and resvg rasterizes it to a PNG the
//! preview shows as an image.

use base64::Engine as _;
use mermaid_rs_renderer::{LayoutConfig, RenderOptions, Theme};
use resvg::{tiny_skia, usvg};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

/// The window's palette, so a diagram matches the theme around it.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Palette {
    pub dark: bool,
    pub background: Option<String>,
    pub surface: Option<String>,
    pub foreground: Option<String>,
    pub muted: Option<String>,
    pub border: Option<String>,
    pub accent: Option<String>,
}

/// A drawn diagram: a PNG data URI and its size in points.
#[derive(Debug, Serialize)]
pub(crate) struct Diagram {
    pub uri: String,
    pub width: f32,
    pub height: f32,
}

/// Pixels per point, so a diagram stays sharp on a high-density display.
const SCALE: f32 = 2.0;
/// The largest side of the PNG; a bigger diagram is drawn at a lower scale.
const MAX_PIXELS: f32 = 8192.0;
/// Families tried in order; the first one installed draws sans-serif text.
const SANS: [&str; 7] = [
    "Geist",
    "Inter",
    "Segoe UI",
    "DejaVu Sans",
    "Liberation Sans",
    "Noto Sans",
    "Arial",
];

pub(crate) fn fonts() -> Arc<usvg::fontdb::Database> {
    static FONTS: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    FONTS
        .get_or_init(|| {
            let mut fonts = usvg::fontdb::Database::new();
            fonts.load_system_fonts();
            let installed = SANS.iter().find(|family| {
                fonts
                    .faces()
                    .any(|face| face.families.iter().any(|(name, _)| name == *family))
            });
            if let Some(family) = installed {
                fonts.set_sans_serif_family(*family);
            }
            Arc::new(fonts)
        })
        .clone()
}

/// The font for text that names none. usvg takes its default as a font's own
/// name, so "sans-serif" there would find nothing and draw no text.
pub(crate) fn default_family() -> String {
    let fonts = fonts();
    let family = usvg::fontdb::Family::SansSerif;
    fonts.family_name(&family).to_owned()
}

fn theme(palette: &Palette) -> Theme {
    let mut theme = if palette.dark {
        Theme::dark()
    } else {
        Theme::modern()
    };
    theme.font_family = SANS
        .iter()
        .map(|family| format!("\"{family}\""))
        .chain(["sans-serif".to_string()])
        .collect::<Vec<_>>()
        .join(", ");
    let set = |slot: &mut String, value: &Option<String>| {
        if let Some(value) = value.as_ref().filter(|value| !value.is_empty()) {
            slot.clone_from(value);
        }
    };
    set(&mut theme.background, &palette.surface);
    set(&mut theme.edge_label_background, &palette.surface);
    set(&mut theme.primary_color, &palette.background);
    set(&mut theme.tertiary_color, &palette.background);
    set(&mut theme.secondary_color, &palette.accent);
    set(&mut theme.cluster_background, &palette.accent);
    set(&mut theme.sequence_actor_fill, &palette.background);
    set(&mut theme.sequence_activation_fill, &palette.accent);
    set(&mut theme.primary_border_color, &palette.border);
    set(&mut theme.cluster_border, &palette.border);
    set(&mut theme.sequence_actor_border, &palette.border);
    set(&mut theme.sequence_activation_border, &palette.border);
    set(&mut theme.line_color, &palette.muted);
    set(&mut theme.sequence_actor_line, &palette.muted);
    set(&mut theme.text_color, &palette.foreground);
    set(&mut theme.primary_text_color, &palette.foreground);
    set(&mut theme.pie_title_text_color, &palette.foreground);
    set(&mut theme.pie_legend_text_color, &palette.foreground);
    theme
}

/// Lays out and draws `source`. Fails on a diagram the renderer cannot parse.
pub(crate) fn render(source: &str, palette: &Palette) -> Result<Diagram, String> {
    let options = RenderOptions {
        theme: theme(palette),
        layout: LayoutConfig::default(),
    };
    let svg = mermaid_rs_renderer::render_with_options(source, options)
        .map_err(|error| format!("{error:#}"))?;
    let options = usvg::Options {
        fontdb: fonts(),
        font_family: "sans-serif".into(),
        ..Default::default()
    };
    let tree = usvg::Tree::from_str(&svg, &options).map_err(|error| error.to_string())?;
    let size = tree.size();
    let scale = SCALE
        .min(MAX_PIXELS / size.width())
        .min(MAX_PIXELS / size.height());
    let width = (size.width() * scale).ceil().max(1.0) as u32;
    let height = (size.height() * scale).ceil().max(1.0) as u32;
    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or("The diagram is too large")?;
    resvg::render(
        &tree,
        tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let png = pixmap.encode_png().map_err(|error| error.to_string())?;
    Ok(Diagram {
        uri: format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        ),
        width: size.width(),
        height: size.height(),
    })
}

/// [`render`], with a panic in the renderer reported as an error.
pub(crate) fn render_guarded(source: &str, palette: &Palette) -> Result<Diagram, String> {
    std::panic::catch_unwind(|| render(source, palette))
        .unwrap_or_else(|_| Err("The Mermaid renderer failed on this diagram".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_a_flowchart_as_a_png() {
        let diagram = render(
            "flowchart LR\n  A[Start] --> B{Check}\n  B --> C[Done]",
            &Palette::default(),
        )
        .unwrap();
        assert!(diagram.uri.starts_with("data:image/png;base64,iVBORw0KGgo"));
        assert!(diagram.width > 50.0 && diagram.height > 10.0);
    }

    #[test]
    fn draws_a_sequence_diagram_in_the_window_palette() {
        let palette = Palette {
            dark: true,
            surface: Some("#16181a".into()),
            foreground: Some("#e8e8e8".into()),
            ..Default::default()
        };
        let diagram = render(
            "sequenceDiagram\n  Alice->>Bob: Hi\n  Bob-->>Alice: Hello",
            &palette,
        )
        .unwrap();
        assert!(diagram.uri.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn reports_a_diagram_it_cannot_parse() {
        assert!(render_guarded("not a diagram at all", &Palette::default()).is_err());
    }
}
