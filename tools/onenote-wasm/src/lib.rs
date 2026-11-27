// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use onenote_parser::contents::{Content, Ink, Outline, OutlineItem, RichText};
use onenote_parser::fs::FileSystem;
use onenote_parser::notebook::Notebook;
use onenote_parser::page::{Page, PageContent};
use onenote_parser::property::common::ColorRef;
use onenote_parser::section::{Section, SectionEntry, SectionGroup};
use onenote_parser::Parser;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::io::{Error as IoError, ErrorKind as IoErrorKind, Read};
use typed_path::{PathType, TypedPath, TypedPathBuf};

/// 1 half-inch in CSS pixels at 96 DPI.
const HALF_INCH_PX: f32 = 48.0;
/// 1 ink unit (0.01 mm) in CSS pixels at 96 DPI (96 / 2540).
const INK_UNIT_PX: f32 = 96.0 / 2540.0;
const MAX_WASM_REQUEST_BYTES: usize = 128 * 1024 * 1024;
const MAX_DECODED_TOTAL_BYTES: usize = 96 * 1024 * 1024;
const MAX_BUNDLE_FILES: usize = 512;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BundleRequest {
    files: Vec<InputFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InputFile {
    path: String,
    bytes_base64: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct BundleResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    notebook_name: String,
    sections: Vec<OutSection>,
    section_groups: Vec<OutSectionGroup>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutSectionGroup {
    name: String,
    sections: Vec<OutSection>,
    section_groups: Vec<OutSectionGroup>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutSection {
    name: String,
    pages: Vec<OutPage>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutPage {
    title: String,
    page_level: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    width: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_size_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    orientation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    background_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rule_line_color: Option<String>,
    outlines: Vec<OutOutline>,
    strokes: Vec<OutStroke>,
    images: Vec<OutImage>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutOutline {
    x: f32,
    y: f32,
    width: f32,
    paragraphs: Vec<OutParagraph>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutParagraph {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    heading_level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    indent_level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    line_spacing_px: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    space_before_px: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    space_after_px: Option<f32>,
    runs: Vec<OutTextRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    table_rows: Option<Vec<Vec<Vec<OutParagraph>>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutTextRun {
    text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    underline: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    strikethrough: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    code: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    highlight: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    font_size: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    href: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    is_math: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutStroke {
    points: Vec<OutPoint>,
    color: String,
    width: f32,
    opacity: f32,
    is_highlighter: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutPoint {
    x: f32,
    y: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OutImage {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    mime_type: String,
    file_name: String,
    bytes_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    alt: Option<String>,
}

#[derive(Copy, Clone)]
struct MemoryFs<'a> {
    files: &'a HashMap<String, Vec<u8>>,
}

fn normalize_virtual_path(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for segment in replaced.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

impl<'a> MemoryFs<'a> {
    fn key_for(path: TypedPath) -> String {
        let s = path.to_string_lossy();
        normalize_virtual_path(&s)
    }

    fn has_dir(&self, norm: &str) -> bool {
        if norm.is_empty() {
            return !self.files.is_empty();
        }
        let prefix = format!("{norm}/");
        self.files.keys().any(|k| k.starts_with(&prefix))
    }
}

impl<'a> FileSystem for MemoryFs<'a> {
    fn is_directory(&self, path: TypedPath) -> Result<bool, IoError> {
        let norm = Self::key_for(path);
        if self.files.contains_key(&norm) {
            return Ok(false);
        }
        Ok(self.has_dir(&norm))
    }

    fn read_dir(&self, path: TypedPath) -> Result<Vec<TypedPathBuf>, IoError> {
        let norm = Self::key_for(path);
        let prefix = if norm.is_empty() {
            String::new()
        } else {
            format!("{norm}/")
        };

        let mut children = BTreeSet::new();
        for key in self.files.keys() {
            if let Some(rest) = key.strip_prefix(&prefix) {
                if let Some((first, _)) = rest.split_once('/') {
                    children.insert(format!("{prefix}{first}"));
                } else if !rest.is_empty() {
                    children.insert(key.clone());
                }
            }
        }

        Ok(children
            .into_iter()
            .map(|entry| TypedPathBuf::from(format!("/{entry}")).with_unix_encoding())
            .collect())
    }

    fn read_file(&self, path: TypedPath) -> Result<Vec<u8>, IoError> {
        let norm = Self::key_for(path);
        self.files
            .get(&norm)
            .cloned()
            .ok_or_else(|| IoError::new(IoErrorKind::NotFound, format!("missing file: {norm}")))
    }

    fn write_file(&self, _path: TypedPath, _data: &[u8]) -> Result<(), IoError> {
        Err(IoError::new(IoErrorKind::Unsupported, "read-only memory fs"))
    }

    fn stream_to_file(&self, _path: TypedPath, _reader: &mut dyn Read) -> Result<(), IoError> {
        Err(IoError::new(IoErrorKind::Unsupported, "read-only memory fs"))
    }

    fn make_dir(&self, _path: TypedPath) -> Result<(), IoError> {
        Err(IoError::new(IoErrorKind::Unsupported, "read-only memory fs"))
    }

    fn canonicalize(&self, path: TypedPath) -> Result<TypedPathBuf, IoError> {
        let norm = Self::key_for(path);
        if self.files.contains_key(&norm) || self.has_dir(&norm) {
            Ok(TypedPathBuf::from(format!("/{norm}")).with_unix_encoding())
        } else {
            Err(IoError::new(IoErrorKind::NotFound, format!("missing path: {norm}")))
        }
    }

    fn exists(&self, path: TypedPath) -> Result<bool, IoError> {
        let norm = Self::key_for(path);
        Ok(self.files.contains_key(&norm) || self.has_dir(&norm))
    }

    fn is_windows(&self) -> bool {
        false
    }
}

fn color_ref_to_hex(color: Option<ColorRef>) -> Option<String> {
    match color {
        Some(ColorRef::Manual { r, g, b }) => Some(format!("#{:02x}{:02x}{:02x}", r, g, b)),
        _ => None,
    }
}

fn u32_color_to_hex(color: Option<u32>) -> String {
    match color {
        Some(c) => {
            let [r, g, b, _] = c.to_le_bytes();
            format!("#{:02x}{:02x}{:02x}", r, g, b)
        }
        None => "#18181b".to_owned(),
    }
}

fn mime_from_extension(ext: Option<&str>) -> (&'static str, &'static str) {
    let clean = ext
        .unwrap_or("png")
        .trim_start_matches('.')
        .to_ascii_lowercase();
    match clean.as_str() {
        "jpg" | "jpeg" => ("image/jpeg", "jpg"),
        "gif" => ("image/gif", "gif"),
        "webp" => ("image/webp", "webp"),
        "bmp" => ("image/bmp", "bmp"),
        _ => ("image/png", "png"),
    }
}

fn extract_heading_level(style_id: Option<&str>) -> Option<u8> {
    let style = style_id?.to_ascii_lowercase();
    if let Some(rest) = style.strip_prefix("h") {
        if let Ok(level) = rest.chars().take(1).collect::<String>().parse::<u8>() {
            if (1..=6).contains(&level) {
                return Some(level);
            }
        }
    }
    if style.contains("heading") {
        for digit in 1..=6u8 {
            if style.contains(&digit.to_string()) {
                return Some(digit);
            }
        }
        return Some(2);
    }
    if style == "title" {
        return Some(1);
    }
    None
}

fn is_monospace_font(font: Option<&str>) -> bool {
    let Some(f) = font else {
        return false;
    };
    let lower = f.to_ascii_lowercase();
    lower.contains("mono")
        || lower.contains("consolas")
        || lower.contains("courier")
        || lower.contains("fira code")
        || lower.contains("jetbrains")
        || lower.contains("menlo")
        || lower.contains("monaco")
        || lower.contains("cascadia")
        || lower.contains("inconsolata")
        || lower.contains("source code")
        || lower.contains("lucida console")
}

fn normalize_run_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push('\n');
            }
            '\u{000b}' => out.push('\n'),
            other => out.push(other),
        }
    }
    out
}

fn run_styles_match(a: &OutTextRun, b: &OutTextRun) -> bool {
    a.bold == b.bold
        && a.italic == b.italic
        && a.underline == b.underline
        && a.strikethrough == b.strikethrough
        && a.code == b.code
        && a.color == b.color
        && a.highlight == b.highlight
        && a.font_size == b.font_size
        && a.href == b.href
        && a.is_math == b.is_math
}

fn has_visible_chars(s: &str) -> bool {
    s.chars()
        .any(|ch| !ch.is_whitespace() && ch != '\u{00a0}' && ch != '\u{200b}' && ch != '\u{feff}')
}

fn paragraph_has_visible_content(para: &OutParagraph) -> bool {
    if let Some(rows) = &para.table_rows {
        return rows.iter().any(|row| {
            row.iter()
                .any(|cell| cell.iter().any(paragraph_has_visible_content))
        });
    }
    para.runs
        .iter()
        .any(|run| run.is_math || has_visible_chars(&run.text))
}

fn trim_and_collapse_paragraphs(paragraphs: Vec<OutParagraph>) -> Vec<OutParagraph> {
    let mut collapsed: Vec<OutParagraph> = Vec::with_capacity(paragraphs.len());
    let mut prev_blank = false;
    for para in paragraphs {
        let is_blank = para.kind == "paragraph"
            && para.table_rows.is_none()
            && !paragraph_has_visible_content(&para);
        if is_blank {
            if collapsed.is_empty() || prev_blank {
                continue;
            }
            prev_blank = true;
            collapsed.push(para);
        } else {
            prev_blank = false;
            collapsed.push(para);
        }
    }
    while let Some(last) = collapsed.last() {
        let is_blank = last.kind == "paragraph"
            && last.table_rows.is_none()
            && !paragraph_has_visible_content(last);
        if is_blank {
            collapsed.pop();
        } else {
            break;
        }
    }
    collapsed
}

fn build_runs_from_rich_text(rt: &RichText) -> Vec<OutTextRun> {
    let utf16: Vec<u16> = rt.text().encode_utf16().collect();
    let total = utf16.len() as u32;
    if total == 0 {
        return Vec::new();
    }

    let hyperlinks = rt.hyperlinks();
    let indices = rt.text_run_indices();
    let styles = rt.text_run_formatting();

    let mut boundaries: Vec<(u32, u32, usize)> = Vec::new();
    if indices.is_empty() {
        boundaries.push((0, total, 0));
    } else {
        let mut cursor = 0u32;
        for (idx, &end) in indices.iter().enumerate() {
            let clamped_end = end.min(total);
            if clamped_end > cursor {
                boundaries.push((cursor, clamped_end, idx));
            }
            cursor = clamped_end.max(cursor);
        }
        if cursor < total {
            boundaries.push((cursor, total, indices.len()));
        }
    }

    let mut runs: Vec<OutTextRun> = Vec::new();
    for (start, end, style_idx) in boundaries {
        let style = styles.get(style_idx).unwrap_or_else(|| rt.paragraph_style());
        if style.hidden() {
            continue;
        }
        let slice = &utf16[start as usize..end as usize];
        let raw_text = String::from_utf16_lossy(slice);
        if raw_text.is_empty() || raw_text.contains('\u{fddf}') {
            continue;
        }
        let text = normalize_run_text(&raw_text);
        if text.is_empty() {
            continue;
        }
        let href = hyperlinks
            .iter()
            .find(|link| start < link.end() && end > link.start())
            .map(|link| link.target().to_owned());

        let font = style.font().or_else(|| rt.paragraph_style().font());
        let font_size = style
            .font_size()
            .or_else(|| rt.paragraph_style().font_size())
            .map(|hp| ((hp as f32) / 2.0).clamp(6.0, 72.0));

        let candidate = OutTextRun {
            text,
            bold: style.bold(),
            italic: style.italic(),
            underline: style.underline(),
            strikethrough: style.strikethrough(),
            code: is_monospace_font(font),
            color: color_ref_to_hex(style.font_color().or_else(|| rt.paragraph_style().font_color())),
            highlight: color_ref_to_hex(style.highlight()),
            font_size,
            href,
            is_math: style.math_formatting(),
        };

        if let Some(prev) = runs.last_mut() {
            if !candidate.is_math && run_styles_match(prev, &candidate) {
                prev.text.push_str(&candidate.text);
                continue;
            }
        }
        runs.push(candidate);
    }

    // Strip a single trailing soft break (`\r` -> `\n`) that OneNote appends to some
    // pasted lines so paragraphs do not gain phantom blank lines.
    if let Some(last) = runs.last_mut() {
        if last.text.ends_with('\n') && has_visible_chars(&last.text) {
            last.text.pop();
        }
    }
    runs.retain(|r| !r.text.is_empty());
    runs
}

fn is_ordered_list_format(format: &[char]) -> bool {
    // MS-ONE list format specifiers: bullet characters are typically 0x2022/0x25CB/etc.,
    // whereas numbered lists contain numeric/alphabetic format markers.
    format.iter().any(|ch| ch.is_ascii_alphanumeric())
}

fn collect_ink(
    ink: &Ink,
    base_offset_x: f32,
    base_offset_y: f32,
    strokes_out: &mut Vec<OutStroke>,
) {
    let ox = base_offset_x + ink.offset_horizontal().unwrap_or(0.0) * HALF_INCH_PX;
    let oy = base_offset_y + ink.offset_vertical().unwrap_or(0.0) * HALF_INCH_PX;

    for stroke in ink.ink_strokes() {
        let pts: Vec<OutPoint> = stroke
            .absolute_path()
            .into_iter()
            .filter_map(|p| {
                let x = ox + p.x() * INK_UNIT_PX;
                let y = oy + p.y() * INK_UNIT_PX;
                if x.is_finite() && y.is_finite() {
                    Some(OutPoint { x, y })
                } else {
                    None
                }
            })
            .collect();
        if pts.len() < 2 {
            continue;
        }

        let raw_transparency = stroke.transparency().unwrap_or(255);
        let opacity = (raw_transparency as f32 / 255.0).clamp(0.05, 1.0);
        let width_px = (stroke.width() * INK_UNIT_PX).max(1.2);
        let is_highlighter = stroke.pen_tip() == Some(1) || raw_transparency < 220;

        strokes_out.push(OutStroke {
            points: pts,
            color: u32_color_to_hex(stroke.color()),
            width: width_px,
            opacity,
            is_highlighter,
        });
    }

    for child in ink.child_groups() {
        collect_ink(child, ox, oy, strokes_out);
    }
}

fn collect_outline_items(
    items: &[OutlineItem],
    indent: u8,
    base_x: f32,
    flow_y: &mut f32,
    paragraphs_out: &mut Vec<OutParagraph>,
    strokes_out: &mut Vec<OutStroke>,
    images_out: &mut Vec<OutImage>,
    warnings_out: &mut Vec<String>,
) {
    for item in items {
        match item {
            OutlineItem::Group(group) => {
                collect_outline_items(
                    group.outlines(),
                    indent.saturating_add(1),
                    base_x,
                    flow_y,
                    paragraphs_out,
                    strokes_out,
                    images_out,
                    warnings_out,
                );
            }
            OutlineItem::Element(el) => {
                let is_list = !el.list_contents().is_empty();
                let is_ordered = el
                    .list_contents()
                    .first()
                    .map(|l| is_ordered_list_format(l.list_format()))
                    .unwrap_or(false);

                for content in el.contents() {
                    match content {
                        Content::RichText(rt) => {
                            let runs = build_runs_from_rich_text(rt);
                            if runs.is_empty() {
                                continue;
                            }
                            let heading_level =
                                extract_heading_level(rt.paragraph_style().style_id());
                            let kind = if is_list {
                                if is_ordered {
                                    "orderedItem"
                                } else {
                                    "bulletItem"
                                }
                            } else if heading_level.is_some() {
                                "heading"
                            } else {
                                "paragraph"
                            };
                            let line_spacing_px = rt
                                .paragraph_line_spacing_exact()
                                .filter(|v| v.is_finite() && *v > 0.05)
                                .map(|v| v * HALF_INCH_PX);
                            let space_before_px = if rt.paragraph_space_before().is_finite()
                                && rt.paragraph_space_before() > 0.02
                            {
                                Some(rt.paragraph_space_before() * HALF_INCH_PX)
                            } else {
                                None
                            };
                            let space_after_px = if rt.paragraph_space_after().is_finite()
                                && rt.paragraph_space_after() > 0.02
                            {
                                Some(rt.paragraph_space_after() * HALF_INCH_PX)
                            } else {
                                None
                            };
                            paragraphs_out.push(OutParagraph {
                                kind,
                                heading_level: if kind == "heading" {
                                    heading_level
                                } else {
                                    None
                                },
                                indent_level: if indent > 0 { Some(indent) } else { None },
                                line_spacing_px,
                                space_before_px,
                                space_after_px,
                                runs,
                                table_rows: None,
                            });
                            *flow_y += line_spacing_px.unwrap_or(18.0);
                        }
                        Content::Ink(ink) => {
                            collect_ink(ink, base_x, *flow_y, strokes_out);
                        }
                        Content::Image(img) => {
                            if let Some(out_img) = convert_image(
                                img,
                                images_out.len(),
                                Some((base_x, *flow_y)),
                                warnings_out,
                            ) {
                                if img.offset_vertical().is_none() {
                                    *flow_y = out_img.y + out_img.height + 8.0;
                                }
                                images_out.push(out_img);
                            }
                        }
                        Content::Table(table) => {
                            let mut table_rows: Vec<Vec<Vec<OutParagraph>>> = Vec::new();
                            for row in table.contents() {
                                let mut cells_out: Vec<Vec<OutParagraph>> = Vec::new();
                                for cell in row.contents() {
                                    let mut cell_paras: Vec<OutParagraph> = Vec::new();
                                    let mut cell_flow_y = *flow_y;
                                    let cell_items: Vec<OutlineItem> = cell
                                        .contents()
                                        .iter()
                                        .map(|e| OutlineItem::Element(e.clone()))
                                        .collect();
                                    collect_outline_items(
                                        cell_items.as_slice(),
                                        0,
                                        base_x,
                                        &mut cell_flow_y,
                                        &mut cell_paras,
                                        strokes_out,
                                        images_out,
                                        warnings_out,
                                    );
                                    cells_out.push(trim_and_collapse_paragraphs(cell_paras));
                                }
                                if !cells_out.is_empty() {
                                    table_rows.push(cells_out);
                                    *flow_y += 26.0;
                                }
                            }
                            if !table_rows.is_empty() {
                                paragraphs_out.push(OutParagraph {
                                    kind: "table",
                                    heading_level: None,
                                    indent_level: if indent > 0 { Some(indent) } else { None },
                                    line_spacing_px: None,
                                    space_before_px: None,
                                    space_after_px: None,
                                    runs: Vec::new(),
                                    table_rows: Some(table_rows),
                                });
                            }
                        }
                        Content::EmbeddedFile(ef) => {
                            warnings_out.push(format!(
                                "Skipped embedded attachment \"{}\".",
                                ef.filename()
                            ));
                        }
                        Content::Unknown => {}
                    }
                }

                if !el.children().is_empty() {
                    collect_outline_items(
                        el.children(),
                        indent.saturating_add(1),
                        base_x,
                        flow_y,
                        paragraphs_out,
                        strokes_out,
                        images_out,
                        warnings_out,
                    );
                }
            }
        }
    }
}

fn positive_finite(value: Option<f32>) -> Option<f32> {
    value.filter(|v| v.is_finite() && *v > 0.01)
}

fn convert_image(
    img: &onenote_parser::contents::Image,
    index: usize,
    parent_origin: Option<(f32, f32)>,
    warnings_out: &mut Vec<String>,
) -> Option<OutImage> {
    let mut bytes = Vec::new();
    if let Some(mut reader) = img.read() {
        if let Err(err) = reader.read_to_end(&mut bytes) {
            warnings_out.push(format!("Failed reading embedded image: {err}"));
            return None;
        }
    }
    if bytes.is_empty() {
        if let Some(pic) = img.web_picture() {
            let mut reader = pic.read();
            let _ = reader.read_to_end(&mut bytes);
        }
    }
    if bytes.is_empty() {
        return None;
    }

    let (mime_type, default_ext) = mime_from_extension(img.extension());
    let file_name = img
        .image_filename()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_owned())
        .unwrap_or_else(|| format!("onenote-image-{}.{default_ext}", index + 1));

    // Unified 96-DPI page coordinate space:
    // - Top-level PageContent::Image uses its direct page offset (defaulting to 0, 0).
    // - Outline-nested Content::Image inherits parent Outline (x, flow_y) when its own
    //   offset_horizontal / offset_vertical is absent, preventing stacked images at (36, 72).
    let (fallback_x, fallback_y) = parent_origin.unwrap_or((0.0, 0.0));
    let x = img
        .offset_horizontal()
        .filter(|v| v.is_finite())
        .map(|v| v * HALF_INCH_PX)
        .unwrap_or(fallback_x);
    let y = img
        .offset_vertical()
        .filter(|v| v.is_finite())
        .map(|v| v * HALF_INCH_PX)
        .unwrap_or(fallback_y);

    // Prefer layout_max_width / layout_max_height (the actual displayed size on the OneNote
    // canvas) over picture_width / picture_height (the unscaled original screenshot dimensions).
    let layout_w = positive_finite(img.layout_max_width());
    let layout_h = positive_finite(img.layout_max_height());
    let pic_w = positive_finite(img.picture_width());
    let pic_h = positive_finite(img.picture_height());

    let (width_hi, height_hi) = match (layout_w, layout_h) {
        (Some(w), Some(h)) => (w, h),
        (Some(w), None) => {
            let h = match (pic_w, pic_h) {
                (Some(pw), Some(ph)) => w * (ph / pw),
                _ => pic_h.unwrap_or(3.2),
            };
            (w, h)
        }
        (None, Some(h)) => {
            let w = match (pic_w, pic_h) {
                (Some(pw), Some(ph)) => h * (pw / ph),
                _ => pic_w.unwrap_or(4.5),
            };
            (w, h)
        }
        (None, None) => (pic_w.unwrap_or(4.5), pic_h.unwrap_or(3.2)),
    };

    Some(OutImage {
        x,
        y,
        width: (width_hi * HALF_INCH_PX).max(24.0),
        height: (height_hi * HALF_INCH_PX).max(24.0),
        mime_type: mime_type.to_owned(),
        file_name,
        bytes_base64: BASE64.encode(&bytes),
        alt: img.alt_text().map(|s| s.to_owned()),
    })
}

fn convert_outline(
    outline: &Outline,
    strokes_out: &mut Vec<OutStroke>,
    images_out: &mut Vec<OutImage>,
    warnings_out: &mut Vec<String>,
) -> Option<OutOutline> {
    let x = outline.offset_horizontal().unwrap_or(0.0) * HALF_INCH_PX;
    let y = outline.offset_vertical().unwrap_or(0.0) * HALF_INCH_PX;
    // OneNote's default unresized outline container width is 13.0 half-inches (624px at 96 DPI).
    let width = outline
        .layout_max_width()
        .filter(|w| w.is_finite() && *w > 0.5)
        .or_else(|| outline.layout_reserved_width().filter(|w| w.is_finite() && *w > 0.5))
        .or_else(|| outline.layout_minimum_outline_width().filter(|w| w.is_finite() && *w > 0.5))
        .unwrap_or(13.0)
        * HALF_INCH_PX;

    let mut paragraphs = Vec::new();
    let mut flow_y = y;
    collect_outline_items(
        outline.items(),
        0,
        x,
        &mut flow_y,
        &mut paragraphs,
        strokes_out,
        images_out,
        warnings_out,
    );

    let paragraphs = trim_and_collapse_paragraphs(paragraphs);
    if !paragraphs.iter().any(paragraph_has_visible_content) {
        return None;
    }

    Some(OutOutline {
        x,
        y,
        width: width.max(180.0),
        paragraphs,
    })
}

#[derive(Clone, Default)]
struct RawPageNodeMeta {
    width_px: Option<f32>,
    height_px: Option<f32>,
    page_size_kind: Option<String>,
    orientation: Option<String>,
    background_color: Option<String>,
    template: Option<String>,
    rule_line_color: Option<String>,
}

fn format_argb_color(raw: u32) -> Option<String> {
    // OneNote ColorRef sentinel values: 0xFF000000 = automatic, 0x00000000 = unset
    if raw == 0xFF00_0000 || raw == 0x0000_0000 {
        return None;
    }
    let r = (raw >> 16) & 0xFF;
    let g = (raw >> 8) & 0xFF;
    let b = raw & 0xFF;
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

fn scan_section_page_metadata(bytes: &[u8]) -> Vec<RawPageNodeMeta> {
    // Safely scan MS-ONE PageNode property sets for PageWidth (0x14001C01) + PageHeight (0x14001C02)
    // and optional RuleLines / PageSize / Orientation / BackgroundColor properties that
    // onenote_parser 2.1 parses internally without exposing on `onenote_parser::page::Page`.
    let mut out = Vec::new();
    if bytes.len() < 16 {
        return out;
    }
    let needle = 0x1400_1C01_u32.to_le_bytes();
    let mut pos = 0usize;
    while pos + 4 <= bytes.len() {
        let Some(rel) = bytes[pos..].windows(4).position(|w| w == needle) else {
            break;
        };
        let hit = pos + rel;
        pos = hit + 4;

        let mut matched: Option<(usize, Vec<u32>)> = None;
        for k in 0..32usize {
            let back = k * 4 + 2;
            if hit < back {
                break;
            }
            let start = hit - back;
            if start + 2 > bytes.len() {
                break;
            }
            let c_props = u16::from_le_bytes([bytes[start], bytes[start + 1]]) as usize;
            if c_props <= k || c_props > 96 {
                continue;
            }
            let prids_end = start + 2 + c_props * 4;
            if prids_end > bytes.len() {
                continue;
            }
            let mut prids = Vec::with_capacity(c_props);
            let mut valid = true;
            for i in 0..c_props {
                let off = start + 2 + i * 4;
                let prid = u32::from_le_bytes([
                    bytes[off],
                    bytes[off + 1],
                    bytes[off + 2],
                    bytes[off + 3],
                ]);
                let ptype = (prid >> 26) & 0x1f;
                if ptype == 0 || ptype > 0x13 {
                    valid = false;
                    break;
                }
                prids.push(prid);
            }
            if valid && prids.iter().any(|p| (*p & 0x03FF_FFFF) == 0x1C02) {
                matched = Some((prids_end, prids));
                break;
            }
        }

        let Some((mut data_off, prids)) = matched else {
            continue;
        };

        let mut meta = RawPageNodeMeta::default();
        let mut rule_horiz: Option<u32> = None;
        let mut rule_vert: Option<u32> = None;
        let mut rule_spacing: Option<f32> = None;
        let mut portrait: Option<bool> = None;

        for prid in prids {
            let ptype = (prid >> 26) & 0x1f;
            let base_id = prid & 0x03FF_FFFF;

            match ptype {
                0x01 => {}
                0x02 => {
                    let bval = (prid >> 31) != 0;
                    if base_id == 0x1C8E {
                        portrait = Some(bval);
                    }
                }
                0x03 => {
                    if data_off + 1 > bytes.len() {
                        break;
                    }
                    let v = bytes[data_off];
                    data_off += 1;
                    if base_id == 0x1C8B {
                        meta.page_size_kind = Some(match v {
                            0 => "auto",
                            2 | 1 => "letter",
                            5 => "a3",
                            6 => "a4",
                            7 => "a5",
                            _ => "custom",
                        }
                        .to_owned());
                    }
                }
                0x04 => {
                    if data_off + 2 > bytes.len() {
                        break;
                    }
                    data_off += 2;
                }
                0x05 => {
                    if data_off + 4 > bytes.len() {
                        break;
                    }
                    let raw_u32 = u32::from_le_bytes([
                        bytes[data_off],
                        bytes[data_off + 1],
                        bytes[data_off + 2],
                        bytes[data_off + 3],
                    ]);
                    let raw_f32 = f32::from_le_bytes(raw_u32.to_le_bytes());
                    data_off += 4;

                    match base_id {
                        0x1C01 if raw_f32.is_finite() && raw_f32 > 1.0 && raw_f32 < 200.0 => {
                            meta.width_px = Some(raw_f32 * HALF_INCH_PX);
                        }
                        0x1C02 if raw_f32.is_finite() && raw_f32 > 1.0 && raw_f32 < 200.0 => {
                            meta.height_px = Some(raw_f32 * HALF_INCH_PX);
                        }
                        0x1C8B => {
                            meta.page_size_kind = Some(match raw_u32 {
                                0 => "auto",
                                1 | 2 => "letter",
                                5 => "a3",
                                6 => "a4",
                                7 => "a5",
                                _ => "custom",
                            }
                            .to_owned());
                        }
                        0x1CD3 => rule_horiz = Some(raw_u32),
                        0x1CD4 if raw_f32.is_finite() && raw_f32 > 0.05 && raw_f32 < 10.0 => {
                            rule_spacing = Some(raw_f32);
                        }
                        0x1CD5 => {
                            if (raw_u32 >> 24) == 0xFF {
                                meta.rule_line_color = format_argb_color(raw_u32);
                            }
                        }
                        0x1CD6 => rule_vert = Some(raw_u32),
                        0x1C88 | 0x1D75 => {
                            if (raw_u32 >> 24) == 0xFF {
                                meta.background_color = format_argb_color(raw_u32);
                            }
                        }
                        _ => {}
                    }
                }
                0x06 => {
                    if data_off + 8 > bytes.len() {
                        break;
                    }
                    data_off += 8;
                }
                0x07 => {
                    if data_off + 4 > bytes.len() {
                        break;
                    }
                    let cb = u32::from_le_bytes([
                        bytes[data_off],
                        bytes[data_off + 1],
                        bytes[data_off + 2],
                        bytes[data_off + 3],
                    ]) as usize;
                    let Some(next_off) = data_off.checked_add(4).and_then(|v| v.checked_add(cb)) else {
                        break;
                    };
                    if next_off > bytes.len() {
                        break;
                    }
                    data_off = next_off;
                }
                0x08 | 0x0A | 0x0C => {}
                0x09 | 0x0B | 0x0D => {
                    if data_off + 4 > bytes.len() {
                        break;
                    }
                    data_off += 4;
                }
                _ => {
                    // Inline property sets (0x10 / 0x11) or unknown variable payloads: stop cleanly.
                    break;
                }
            }
        }

        if let Some(p) = portrait {
            meta.orientation = Some(if p { "portrait" } else { "landscape" }.to_owned());
        } else if let (Some(w), Some(h)) = (meta.width_px, meta.height_px) {
            meta.orientation = Some(if h >= w { "portrait" } else { "landscape" }.to_owned());
        }

        if let Some(h_style) = rule_horiz {
            if h_style > 0 {
                let has_vert = rule_vert.unwrap_or(0) > 0 && rule_vert.unwrap_or(0) != 3;
                let spacing = rule_spacing.unwrap_or(0.5);
                meta.template = Some(
                    if has_vert {
                        if spacing <= 0.45 {
                            "Small grid"
                        } else {
                            "Large grid"
                        }
                    } else if spacing >= 0.75 {
                        "Wide ruled"
                    } else if spacing <= 0.42 {
                        "Narrow ruled"
                    } else {
                        "Ruled"
                    }
                    .to_owned(),
                );
            } else {
                meta.template = Some("Blank".to_owned());
            }
        }

        if meta.page_size_kind.is_none() {
            if let (Some(w), Some(h)) = (meta.width_px, meta.height_px) {
                let is_a4 = (w - 793.7).abs() < 12.0 && (h - 1122.5).abs() < 12.0;
                let is_letter = (w - 816.0).abs() < 12.0 && (h - 1056.0).abs() < 12.0;
                meta.page_size_kind = Some(
                    if is_a4 {
                        "a4"
                    } else if is_letter {
                        "letter"
                    } else {
                        "auto"
                    }
                    .to_owned(),
                );
            }
        }

        if meta.width_px.is_some() || meta.height_px.is_some() {
            out.push(meta);
        }
    }
    out
}

fn convert_page(page: &Page, raw_meta: Option<&RawPageNodeMeta>) -> OutPage {
    let mut outlines = Vec::new();
    let mut strokes = Vec::new();
    let mut images = Vec::new();
    let mut warnings = Vec::new();

    for content in page.contents() {
        match content {
            PageContent::Outline(outline) => {
                if let Some(out) = convert_outline(outline, &mut strokes, &mut images, &mut warnings)
                {
                    outlines.push(out);
                }
            }
            PageContent::Ink(ink) => {
                collect_ink(ink, 0.0, 0.0, &mut strokes);
            }
            PageContent::Image(img) => {
                if let Some(out_img) = convert_image(img, images.len(), None, &mut warnings) {
                    images.push(out_img);
                }
            }
            PageContent::EmbeddedFile(ef) => {
                warnings.push(format!("Skipped embedded attachment \"{}\".", ef.filename()));
            }
            PageContent::Unknown => {}
        }
    }

    let parsed_height = page.height().map(|h| h * HALF_INCH_PX);
    OutPage {
        title: page
            .title_text()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Untitled Page")
            .to_owned(),
        page_level: page.level(),
        width: raw_meta.and_then(|m| m.width_px),
        height: parsed_height.or_else(|| raw_meta.and_then(|m| m.height_px)),
        page_size_kind: raw_meta.and_then(|m| m.page_size_kind.clone()),
        orientation: raw_meta.and_then(|m| m.orientation.clone()),
        background_color: raw_meta.and_then(|m| m.background_color.clone()),
        template: raw_meta.and_then(|m| m.template.clone()),
        rule_line_color: raw_meta.and_then(|m| m.rule_line_color.clone()),
        outlines,
        strokes,
        images,
        warnings,
    }
}

fn convert_section(section: &Section, raw_section_bytes: Option<&[u8]>) -> OutSection {
    let raw_metas = raw_section_bytes
        .map(scan_section_page_metadata)
        .unwrap_or_default();
    let mut pages = Vec::new();
    let mut page_idx = 0usize;
    for series in section.page_series() {
        for page in series.pages() {
            let meta = raw_metas.get(page_idx).or_else(|| {
                let h = page.height().map(|v| v * HALF_INCH_PX)?;
                raw_metas
                    .iter()
                    .find(|m| m.height_px.map(|mh| (mh - h).abs() < 4.0).unwrap_or(false))
            });
            pages.push(convert_page(page, meta));
            page_idx += 1;
        }
    }
    let warnings = section
        .report()
        .warnings()
        .iter()
        .map(|w| match w.page() {
            Some((_, title)) => format!("[{title}] {}", w.message()),
            None => w.message().to_owned(),
        })
        .collect();

    OutSection {
        name: section.display_name().to_owned(),
        pages,
        warnings,
    }
}

fn find_section_bytes<'a>(
    section: &Section,
    fs_map: &'a HashMap<String, Vec<u8>>,
) -> Option<&'a [u8]> {
    let target = format!("{}.one", section.display_name().to_ascii_lowercase());
    fs_map
        .iter()
        .find(|(k, _)| {
            let leaf = k.rsplit('/').next().unwrap_or(k).to_ascii_lowercase();
            leaf == target
        })
        .map(|(_, v)| v.as_slice())
}

fn convert_section_group(
    group: &SectionGroup,
    fs_map: &HashMap<String, Vec<u8>>,
) -> OutSectionGroup {
    let mut sections = Vec::new();
    let mut section_groups = Vec::new();
    for entry in group.entries() {
        match entry {
            SectionEntry::Section(sec) => {
                sections.push(convert_section(sec, find_section_bytes(sec, fs_map)));
            }
            SectionEntry::SectionGroup(sub) => {
                section_groups.push(convert_section_group(sub, fs_map));
            }
        }
    }
    OutSectionGroup {
        name: group.display_name().to_owned(),
        sections,
        section_groups,
    }
}

fn convert_notebook(
    notebook_name: String,
    nb: &Notebook,
    fs_map: &HashMap<String, Vec<u8>>,
) -> BundleResponse {
    let mut sections = Vec::new();
    let mut section_groups = Vec::new();
    for entry in nb.entries() {
        match entry {
            SectionEntry::Section(sec) => {
                sections.push(convert_section(sec, find_section_bytes(sec, fs_map)));
            }
            SectionEntry::SectionGroup(grp) => {
                section_groups.push(convert_section_group(grp, fs_map));
            }
        }
    }
    let warnings = nb
        .report()
        .warnings()
        .iter()
        .map(|w| w.message().to_owned())
        .collect();

    BundleResponse {
        error: None,
        notebook_name,
        sections,
        section_groups,
        warnings,
    }
}

fn stem_of(path: &str) -> String {
    let leaf = path.rsplit('/').next().unwrap_or(path);
    leaf.rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(leaf)
        .to_owned()
}

fn process_request(req_bytes: &[u8]) -> BundleResponse {
    if req_bytes.len() > MAX_WASM_REQUEST_BYTES {
        return BundleResponse {
            error: Some("OneNote import bundle exceeds maximum supported size (128 MB).".to_owned()),
            ..Default::default()
        };
    }

    let req: BundleRequest = match serde_json::from_slice(req_bytes) {
        Ok(r) => r,
        Err(err) => {
            return BundleResponse {
                error: Some(format!("Invalid OneNote parser request: {err}")),
                ..Default::default()
            };
        }
    };

    if req.files.len() > MAX_BUNDLE_FILES {
        return BundleResponse {
            error: Some(format!(
                "OneNote import bundle exceeds maximum file count ({MAX_BUNDLE_FILES})."
            )),
            ..Default::default()
        };
    }

    let mut total_decoded: usize = 0;
    let mut fs_map: HashMap<String, Vec<u8>> = HashMap::new();
    for file in req.files {
        let norm = normalize_virtual_path(&file.path);
        let key = if norm.is_empty() {
            "bundle/unnamed.one".to_owned()
        } else {
            format!("bundle/{norm}")
        };
        match BASE64.decode(file.bytes_base64.as_bytes()) {
            Ok(bytes) => {
                let Some(next_total) = total_decoded.checked_add(bytes.len()) else {
                    return BundleResponse {
                        error: Some("OneNote import bundle decoded size overflow.".to_owned()),
                        ..Default::default()
                    };
                };
                if next_total > MAX_DECODED_TOTAL_BYTES {
                    return BundleResponse {
                        error: Some("OneNote import bundle exceeds maximum decoded size (96 MB).".to_owned()),
                        ..Default::default()
                    };
                }
                total_decoded = next_total;
                fs_map.insert(key, bytes);
            }
            Err(err) => {
                return BundleResponse {
                    error: Some(format!("Failed decoding base64 input \"{}\": {err}", file.path)),
                    ..Default::default()
                };
            }
        }
    }

    let fs = MemoryFs { files: &fs_map };
    let parser = Parser::new_with_fs(fs);

    let mut keys: Vec<String> = fs_map.keys().cloned().collect();
    keys.sort();

    if let Some(pkg_path) = keys.iter().find(|k| k.to_ascii_lowercase().ends_with(".onepkg")) {
        let vpath = format!("/{pkg_path}");
        let typed = TypedPath::new(vpath.as_bytes(), PathType::Unix);
        return match parser.parse_package(typed) {
            Ok(nb) => convert_notebook(stem_of(pkg_path), &nb, &fs_map),
            Err(err) => BundleResponse {
                error: Some(format!("Failed to parse OneNote package: {err}")),
                ..Default::default()
            },
        };
    }

    if let Some(toc_path) = keys
        .iter()
        .filter(|k| k.to_ascii_lowercase().ends_with(".onetoc2"))
        .min_by_key(|k| k.matches('/').count())
    {
        let vpath = format!("/{toc_path}");
        let typed = TypedPath::new(vpath.as_bytes(), PathType::Unix);
        let parent_name = toc_path
            .rsplit('/')
            .nth(1)
            .filter(|s| *s != "bundle")
            .unwrap_or("Imported OneNote Notebook")
            .to_owned();
        return match parser.parse_notebook(typed) {
            Ok(nb) => convert_notebook(parent_name, &nb, &fs_map),
            Err(err) => BundleResponse {
                error: Some(format!("Failed to parse OneNote notebook: {err}")),
                ..Default::default()
            },
        };
    }

    let one_paths: Vec<String> = keys
        .iter()
        .filter(|k| k.to_ascii_lowercase().ends_with(".one"))
        .cloned()
        .collect();

    if one_paths.is_empty() {
        return BundleResponse {
            error: Some("No .one, .onetoc2, or .onepkg files were provided.".to_owned()),
            ..Default::default()
        };
    }

    let mut sections = Vec::new();
    let mut warnings = Vec::new();
    for one_path in &one_paths {
        let vpath = format!("/{one_path}");
        let typed = TypedPath::new(vpath.as_bytes(), PathType::Unix);
        match parser.parse_section(typed) {
            Ok(sec) => sections.push(convert_section(&sec, fs_map.get(one_path).map(|v| v.as_slice()))),
            Err(err) => warnings.push(format!("Skipped {}: {err}", stem_of(one_path))),
        }
    }

    if sections.is_empty() {
        return BundleResponse {
            error: Some(
                warnings
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| "Failed to parse OneNote section.".to_owned()),
            ),
            ..Default::default()
        };
    }

    let notebook_name = if sections.len() == 1 {
        sections[0].name.clone()
    } else {
        "Imported OneNote Sections".to_owned()
    };

    BundleResponse {
        error: None,
        notebook_name,
        sections,
        section_groups: Vec::new(),
        warnings,
    }
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let _ = Vec::from_raw_parts(ptr, 0, len);
}

#[no_mangle]
pub unsafe extern "C" fn parse_bundle(req_ptr: *const u8, req_len: usize) -> u64 {
    let response = if req_len > MAX_WASM_REQUEST_BYTES {
        BundleResponse {
            error: Some("OneNote import bundle exceeds maximum supported size (128 MB).".to_owned()),
            ..Default::default()
        }
    } else {
        let req_bytes = if req_ptr.is_null() || req_len == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(req_ptr, req_len)
        };
        process_request(req_bytes)
    };
    let json_bytes = serde_json::to_vec(&response).unwrap_or_else(|err| {
        format!(r#"{{"error":"JSON serialization failed: {err}"}}"#).into_bytes()
    });
    let mut boxed = json_bytes.into_boxed_slice();
    let out_len = boxed.len();
    let out_ptr = boxed.as_mut_ptr();
    std::mem::forget(boxed);
    ((out_ptr as u32 as u64) << 32) | (out_len as u32 as u64)
}

#[no_mangle]
pub unsafe extern "C" fn free_result(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let slice_ptr = std::ptr::slice_from_raw_parts_mut(ptr, len);
    let _ = Box::from_raw(slice_ptr);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_section_page_metadata_handles_u32_max_var_len_without_overflow() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&3u16.to_le_bytes()); // c_props = 3
        bytes.extend_from_slice(&0x1400_1C01u32.to_le_bytes()); // ptype=0x05, base=0x1C01 (width)
        bytes.extend_from_slice(&0x1400_1C02u32.to_le_bytes()); // ptype=0x05, base=0x1C02 (height)
        bytes.extend_from_slice(&(0x07u32 << 26).to_le_bytes()); // ptype=0x07 (var-len)
        bytes.extend_from_slice(&17.0f32.to_le_bytes());
        bytes.extend_from_slice(&22.0f32.to_le_bytes());
        bytes.extend_from_slice(&u32::MAX.to_le_bytes()); // cb = 0xFFFF_FFFF

        let metas = scan_section_page_metadata(&bytes);
        assert_eq!(metas.len(), 1);
        assert!(metas[0].width_px.is_some());
        assert!(metas[0].height_px.is_some());
    }

    #[test]
    fn process_request_rejects_empty_invalid_json_and_excessive_files() {
        let empty_res = process_request(b"");
        assert!(empty_res.error.is_some());

        let invalid_res = process_request(b"{not-json");
        assert!(invalid_res.error.is_some());

        let too_many_files: Vec<String> = (0..=MAX_BUNDLE_FILES)
            .map(|i| format!(r#"{{"path":"sec-{i}.one","bytesBase64":""}}"#))
            .collect();
        let req_json = format!(r#"{{"files":[{}]}}"#, too_many_files.join(","));
        let too_many_res = process_request(req_json.as_bytes());
        assert!(too_many_res
            .error
            .as_deref()
            .unwrap_or("")
            .contains("maximum file count"));
    }
}
