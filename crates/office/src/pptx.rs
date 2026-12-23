//! PresentationML (.pptx) ⇄ [`Presentation`] for Ondura Präsentation.
//!
//! Shapes are flattened to absolutely positioned boxes with resolved text
//! formatting (inherited from layout and master), so the editor does not
//! need to know about the placeholder hierarchy. New files are written on
//! a blank layout with explicit positions and formats.

use std::cell::OnceCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

use serde::{Deserialize, Serialize};

use crate::chart::{self, Chart};
use crate::package::{self, Package, PackageWriter, Rels};
use crate::plain;
use crate::units::{emu_to_px, px_to_emu};
use crate::xml::{Element, esc};
use crate::{Error, MAX_SPAN, Once, Result};

// ---------------------------------------------------------------- model --

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    /// Slide size in CSS pixels (16:9 = 1280 × 720).
    pub width: f64,
    pub height: f64,
    pub slides: Vec<Slide>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Slide master: background and shapes (logos, footers) of all slides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master: Option<Master>,
    /// Sections (Abschnitte): name and index of their first slide.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<Section>,
    /// The slide show runs in a loop until Esc (Bildschirmpräsentation einrichten).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub loop_show: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub name: String,
    pub start: usize,
}

/// A slide comment (stored as a PowerPoint comment).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SlideComment {
    pub author: String,
    /// ISO 8601 date and time.
    pub date: String,
    pub text: String,
    /// Position on the slide in CSS pixels.
    pub x: f64,
    pub y: f64,
    /// Index of the comment this one answers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Master {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(default)]
    pub shapes: Vec<Shape>,
}

impl Default for Presentation {
    fn default() -> Self {
        Self {
            width: 1280.0,
            height: 720.0,
            slides: vec![Slide::default()],
            title: String::new(),
            author: String::new(),
            sections: Vec::new(),
            master: None,
            loop_show: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Slide {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    /// Background picture as `data:` URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_image: Option<String>,
    #[serde(default)]
    pub shapes: Vec<Shape>,
    #[serde(default)]
    pub notes: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// The master's shapes are not shown on this slide.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hide_master: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
    /// Entrance animations in playback order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub animations: Vec<Animation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<SlideComment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    /// `fade`, `push`, `wipe`, `cover`, `split`, `zoom`, `cut`, `morph` or
    /// `none` (only timing).
    pub kind: String,
    /// `l`, `r`, `u`, `d` for directional transitions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    /// Milliseconds.
    #[serde(default = "default_duration")]
    pub duration: u32,
    /// Advance automatically after this many milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advance_after: Option<u32>,
}

fn default_duration() -> u32 {
    700
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Animation {
    /// Id of the animated shape.
    pub shape: u32,
    /// `entr` (entrance), `emph` (emphasis), `exit` or `path` (motion path).
    #[serde(default = "default_anim_class", skip_serializing_if = "is_entrance")]
    pub class: String,
    /// Entrance and exit: `appear`, `fade`, `fly`, `wipe` or `zoom`.
    /// Emphasis: `pulse`, `spin`, `grow` or `teeter`.
    /// Motion paths: `down`, `up`, `left`, `right`, `arc`, `circle`,
    /// `zigzag` (presets of the editor) or `custom`.
    pub effect: String,
    /// Motion path in PowerPoint syntax (`M 0 0 L 0.25 0 E`): coordinates are
    /// fractions of the slide size, relative to the shape's position.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// `click`, `with` (with previous) or `after` (after previous).
    #[serde(default = "default_trigger")]
    pub trigger: String,
    /// Direction the shape comes from (`b`, `t`, `l`, `r`) for fly and wipe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    /// Milliseconds.
    #[serde(default = "default_anim_duration")]
    pub duration: u32,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub delay: u32,
}

fn default_anim_class() -> String {
    "entr".into()
}

fn is_entrance(c: &String) -> bool {
    c == "entr"
}

fn default_trigger() -> String {
    "click".into()
}

fn default_anim_duration() -> u32 {
    500
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    /// Column widths in pixels.
    pub cols: Vec<f64>,
    pub rows: Vec<TableRow>,
    /// Header row and banded rows coloured with `color`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub header: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub banded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TableRow {
    pub h: f64,
    pub cells: Vec<TableCell>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TableCell {
    #[serde(default)]
    pub paragraphs: Vec<Para>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// Columns spanned (merged cells), 1 by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_span: Option<u32>,
    /// Covered by a merged neighbour.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub merged: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Shape {
    pub id: u32,
    /// `text` (text box), `image`, or a DrawingML preset geometry such as
    /// `rect`, `roundRect`, `ellipse`, `triangle`, `rightArrow`, `line`.
    pub kind: String,
    /// `title`, `body`, `subTitle`, … for placeholders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotation: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flip_h: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flip_v: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    /// Outline width in points.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub line_width: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    /// Embedded audio or video of a media shape (`data:` URL); `src` is its poster.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<String>,
    /// `video` or `audio`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_kind: Option<String>,
    /// `top`, `middle`, `bottom`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    #[serde(default)]
    pub paragraphs: Vec<Para>,
    /// Kind `table`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<Table>,
    /// Kind `chart`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<Chart>,
    /// Kind `smartart`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smartart: Option<SmartArt>,
    /// Object name (used to match shapes for the Morph transition).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Alternative text for screen readers (`descr`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
    /// Click action: `slide:<index>` (0-based) or a URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Kind `zoom`: index of the slide the zoom shows and jumps to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoom: Option<u32>,
    /// Kind `connector`: glued start and end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Connection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Connection>,
    /// Drop shadow (Formeffekte > Schatten).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shadow: bool,
    /// Media that starts with the slide (recorded narration).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub autoplay: bool,
}

/// End of a connector glued to a connection site of a shape (0 top,
/// 1 left, 2 bottom, 3 right).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub shape: u32,
    pub site: u32,
}

/// An editable SmartArt graphic: its text items and layout, plus the shapes
/// drawn for it (in the graphic's own coordinates, `base_w`×`base_h`; they
/// are scaled when the graphic is resized).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SmartArt {
    /// `process`, `list`, `cycle`, `hierarchy` or `pyramid`.
    pub layout: String,
    pub items: Vec<SmartItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub base_w: f64,
    pub base_h: f64,
    pub shapes: Vec<Shape>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SmartItem {
    pub text: String,
    #[serde(skip_serializing_if = "is_zero_u8")]
    pub level: u8,
}

/// extLst entry of a group that is a Ondura SmartArt (model as JSON).
const SMARTART_EXT: &str = "{4E6C8E2B-6D2A-4C1B-9E5A-4E5841534D41}";
/// Ondura's mark on media that starts with the slide (recorded narration).
const AUTOPLAY_EXT: &str = "{4E6C8E2B-6D2A-4C1B-9E5A-4155544F504C}";

/// The SmartArt model without its shapes, as stored in files.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SmartArtMeta {
    pub layout: String,
    pub items: Vec<SmartItem>,
    #[serde(default)]
    pub color: Option<String>,
}

/// SmartArt layout family from a layout definition id
/// (`urn:microsoft.com/office/officeart/2005/8/layout/process1`).
fn smartart_layout(unique_id: &str) -> &'static str {
    let id = unique_id
        .rsplit('/')
        .next()
        .unwrap_or(unique_id)
        .to_ascii_lowercase();
    if id.contains("hierarchy") || id.contains("orgchart") {
        "hierarchy"
    } else if id.contains("cycle") || id.contains("radial") {
        "cycle"
    } else if id.contains("pyramid") {
        "pyramid"
    } else if id.contains("process") || id.contains("arrow") || id.contains("chevron") {
        "process"
    } else {
        "list"
    }
}

/// Items (text and level) of a SmartArt data model (`dgm:dataModel`).
fn smartart_items(dm: &Element) -> Vec<SmartItem> {
    let mut pts = Vec::new();
    dm.find_all("pt", &mut pts);
    let mut text: HashMap<&str, String> = HashMap::new();
    let mut root = None;
    for p in &pts {
        let Some(id) = p.attr("modelId") else {
            continue;
        };
        match p.attr("type").unwrap_or("node") {
            "doc" => root = Some(id),
            "node" => {
                let mut ts = Vec::new();
                if let Some(t) = p.child("t") {
                    t.find_all("a:t", &mut ts);
                }
                text.insert(id, ts.iter().map(|t| t.text()).collect());
            }
            _ => {}
        }
    }
    let mut cxns = Vec::new();
    dm.find_all("cxn", &mut cxns);
    let mut children: HashMap<&str, Vec<(u32, &str)>> = HashMap::new();
    for c in cxns {
        if c.attr("type").unwrap_or("parOf") != "parOf" {
            continue;
        }
        let (Some(src), Some(dst)) = (c.attr("srcId"), c.attr("destId")) else {
            continue;
        };
        let ord = c.attr("srcOrd").and_then(|v| v.parse().ok()).unwrap_or(0);
        children.entry(src).or_default().push((ord, dst));
    }
    // From the root down, every point once: connections that lead in a circle
    // or stand there twice would otherwise never end.
    let mut out = Vec::new();
    let mut open: Vec<(&str, u8)> = Vec::new();
    let mut below = |id: &str, depth: u8, open: &mut Vec<_>| {
        let mut kids = children.remove(id).unwrap_or_default();
        kids.sort();
        open.extend(kids.into_iter().rev().map(|(_, k)| (k, depth)));
    };
    if let Some(r) = root {
        below(r, 0, &mut open);
    }
    while let Some((id, level)) = open.pop() {
        if let Some(text) = text.remove(id) {
            out.push(SmartItem { text, level });
            below(id, (level + 1).min(8), &mut open);
        }
    }
    out
}

fn is_zero(v: &f64) -> bool {
    v.abs() < 1e-9
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Para {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u8")]
    pub level: u8,
    /// Bullet character, or `"#"` for automatic numbering.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bullet: Option<String>,
    #[serde(default)]
    pub runs: Vec<Run>,
    /// Font size of an empty paragraph.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    /// Line spacing as a multiple of single spacing (1.5 = 150 %).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_spacing: Option<f64>,
}

fn is_zero_u8(v: &u8) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    /// Points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// Text highlight colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
    /// Baseline offset in percent (30 = superscript, -25 = subscript).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline: Option<i32>,
    /// Character spacing in points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spacing: Option<f64>,
    /// Field shown by the run: `slidenum` or `datetime` (the text is the
    /// last shown value).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    pub presentation: Presentation,
    pub warnings: Vec<String>,
}

// --------------------------------------------------------------- colours --

#[derive(Clone, Default)]
struct Theme {
    colors: HashMap<String, String>,
    major: String,
    minor: String,
}

fn hsl_adjust(hex: &str, lum_mod: f64, lum_off: f64) -> String {
    let v = u32::from_str_radix(hex, 16).unwrap_or(0);
    let (r, g, b) = (
        ((v >> 16) & 255) as f64 / 255.0,
        ((v >> 8) & 255) as f64 / 255.0,
        (v & 255) as f64 / 255.0,
    );
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let mut l = (max + min) / 2.0;
    let d = max - min;
    let (h, s) = if d.abs() < 1e-9 {
        (0.0, 0.0)
    } else {
        let s = if l > 0.5 {
            d / (2.0 - max - min)
        } else {
            d / (max + min)
        };
        let h = if max == r {
            (g - b) / d + if g < b { 6.0 } else { 0.0 }
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        } / 6.0;
        (h, s)
    };
    l = (l * lum_mod + lum_off).clamp(0.0, 1.0);
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let f = |mut t: f64| {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            p + (q - p) * 6.0 * t
        } else if t < 0.5 {
            q
        } else if t < 2.0 / 3.0 {
            p + (q - p) * (2.0 / 3.0 - t) * 6.0
        } else {
            p
        }
    };
    let (r, g, b) = if s == 0.0 {
        (l, l, l)
    } else {
        (f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0))
    };
    format!(
        "{:02x}{:02x}{:02x}",
        (r * 255.0).round() as u8,
        (g * 255.0).round() as u8,
        (b * 255.0).round() as u8
    )
}

fn mix(hex: &str, other: u8, amount: f64) -> String {
    let v = u32::from_str_radix(hex, 16).unwrap_or(0);
    let ch = |s: u32| {
        let c = ((v >> s) & 255) as f64;
        (c + (other as f64 - c) * amount).round().clamp(0.0, 255.0) as u8
    };
    format!("{:02x}{:02x}{:02x}", ch(16), ch(8), ch(0))
}

const PRESET: [(&str, &str); 12] = [
    ("black", "000000"),
    ("white", "ffffff"),
    ("red", "ff0000"),
    ("green", "008000"),
    ("blue", "0000ff"),
    ("yellow", "ffff00"),
    ("gray", "808080"),
    ("grey", "808080"),
    ("orange", "ffa500"),
    ("darkBlue", "00008b"),
    ("lightGray", "d3d3d3"),
    ("darkGray", "a9a9a9"),
];

impl Theme {
    /// Resolve the colour child of a fill element (`a:solidFill`, `a:fgClr`, …).
    fn color(&self, fill: Option<&Element>, override_scheme: Option<&str>) -> Option<String> {
        let e = fill?.elements().next()?;
        let base = match e.name.as_str() {
            "a:srgbClr" => digits(e.attr("val")?)?,
            "a:sysClr" => e
                .attr("lastClr")
                .and_then(digits)
                .unwrap_or_else(|| "000000".into()),
            "a:prstClr" => PRESET
                .iter()
                .find(|(n, _)| Some(*n) == e.attr("val"))
                .map(|(_, c)| c.to_string())?,
            "a:schemeClr" => {
                let mut v = e.attr("val")?;
                if v == "phClr" {
                    v = override_scheme?;
                }
                let key = match v {
                    "bg1" => "lt1",
                    "tx1" => "dk1",
                    "bg2" => "lt2",
                    "tx2" => "dk2",
                    other => other,
                };
                self.colors.get(key)?.clone()
            }
            _ => return None,
        };
        let mut c = base;
        let (mut lum_mod, mut lum_off) = (1.0, 0.0);
        let mut alpha: Option<f64> = None;
        for m in e.elements() {
            let val = m.attr("val").and_then(plain::measure).unwrap_or(100000.0) / 100000.0;
            match m.name.as_str() {
                "a:lumMod" => lum_mod = val,
                "a:lumOff" => lum_off = val,
                "a:tint" => c = mix(&c, 255, 1.0 - val),
                "a:shade" => c = mix(&c, 0, 1.0 - val),
                "a:alpha" => alpha = Some(val),
                _ => {}
            }
        }
        if (lum_mod - 1.0).abs() > 1e-6 || lum_off.abs() > 1e-6 {
            c = hsl_adjust(&c, lum_mod, lum_off);
        }
        // Transparency as #rrggbbaa (CSS).
        match alpha.filter(|a| *a < 0.999) {
            Some(a) => Some(format!(
                "#{c}{:02x}",
                (a.clamp(0.0, 1.0) * 255.0).round() as u8
            )),
            None => Some(format!("#{c}")),
        }
    }

    fn font(&self, typeface: &str) -> String {
        match typeface {
            "+mj-lt" | "+mj-ea" | "+mj-cs" => self.major.clone(),
            "+mn-lt" | "+mn-ea" | "+mn-cs" => self.minor.clone(),
            other => plain::font(other).unwrap_or_else(|| self.minor.clone()),
        }
    }
}

/// Width or height of the slides in pixels: PowerPoint ends at 142 cm,
/// LibreOffice at 3 m.
pub(crate) fn slide_side(px: f64) -> f64 {
    px.clamp(10.0, 12_000.0)
}

/// `RRGGBB` → `rrggbb`.
fn digits(v: &str) -> Option<String> {
    plain::color(v).map(|c| c[1..].to_string())
}

fn read_theme(e: &Element) -> Theme {
    let mut t = Theme::default();
    if let Some(cs) = e.find("a:clrScheme") {
        for c in cs.elements() {
            let name = c.name.trim_start_matches("a:").to_string();
            let val = c
                .child("a:srgbClr")
                .and_then(|x| x.attr("val"))
                .or_else(|| c.child("a:sysClr").and_then(|x| x.attr("lastClr")))
                .and_then(digits)
                .unwrap_or_else(|| "000000".into());
            t.colors.insert(name, val);
        }
    }
    t.major = e
        .find("a:majorFont")
        .and_then(|f| f.child("a:latin"))
        .and_then(|l| l.attr("typeface"))
        .and_then(plain::font)
        .unwrap_or_else(|| "Calibri Light".into());
    t.minor = e
        .find("a:minorFont")
        .and_then(|f| f.child("a:latin"))
        .and_then(|l| l.attr("typeface"))
        .and_then(plain::font)
        .unwrap_or_else(|| "Calibri".into());
    t
}

// --------------------------------------------------------------- reading --

/// Text defaults of one list level, accumulated from the inheritance chain.
#[derive(Clone, Default, Debug)]
struct LevelStyle {
    size: Option<f64>,
    bold: Option<bool>,
    italic: Option<bool>,
    color: Option<String>,
    font: Option<String>,
    align: Option<String>,
    bullet: Option<Option<String>>,
}

impl LevelStyle {
    fn merge_from(&mut self, other: &LevelStyle) {
        // `self` wins; fill gaps from `other`.
        if self.size.is_none() {
            self.size = other.size;
        }
        if self.bold.is_none() {
            self.bold = other.bold;
        }
        if self.italic.is_none() {
            self.italic = other.italic;
        }
        if self.color.is_none() {
            self.color = other.color.clone();
        }
        if self.font.is_none() {
            self.font = other.font.clone();
        }
        if self.align.is_none() {
            self.align = other.align.clone();
        }
        if self.bullet.is_none() {
            self.bullet = other.bullet.clone();
        }
    }
}

fn level_style(theme: &Theme, ppr: Option<&Element>) -> LevelStyle {
    let mut s = LevelStyle::default();
    let Some(ppr) = ppr else { return s };
    s.align = ppr.attr("algn").map(align_name);
    if ppr.child("a:buNone").is_some() {
        s.bullet = Some(None);
    } else if let Some(c) = ppr.child("a:buChar") {
        s.bullet = Some(Some(plain::short(c.attr("char").unwrap_or("•"), 4)));
    } else if ppr.child("a:buAutoNum").is_some() {
        s.bullet = Some(Some("#".into()));
    }
    if let Some(d) = ppr.child("a:defRPr") {
        s.size = d.attr("sz").and_then(plain::measure).map(|v| v / 100.0);
        s.bold = d.attr("b").map(|v| v == "1" || v == "true");
        s.italic = d.attr("i").map(|v| v == "1" || v == "true");
        s.color = theme.color(d.child("a:solidFill"), None);
        s.font = d
            .child("a:latin")
            .and_then(|l| l.attr("typeface"))
            .map(|t| theme.font(t));
    }
    s
}

fn align_name(a: &str) -> String {
    match a {
        "ctr" => "center",
        "r" => "right",
        "just" | "dist" => "justify",
        _ => "left",
    }
    .to_string()
}

/// lstStyle-like element → styles for levels 1..9.
fn list_styles(theme: &Theme, e: Option<&Element>) -> Vec<LevelStyle> {
    (1..=9)
        .map(|l| level_style(theme, e.and_then(|x| x.child(&format!("a:lvl{l}pPr")))))
        .collect()
}

/// Where text stands in its box (`anchor`).
fn anchor_name(a: &str) -> &'static str {
    match a {
        "ctr" => "middle",
        "b" => "bottom",
        _ => "top",
    }
}

#[derive(Clone, Default)]
struct PlaceholderInfo {
    xfrm: Option<(f64, f64, f64, f64)>,
    levels: Vec<LevelStyle>,
    anchor: Option<&'static str>,
}

/// Placeholders of a layout or master by (type, idx).
#[derive(Default)]
struct Holders {
    by_type: HashMap<String, PlaceholderInfo>,
    by_idx: HashMap<String, PlaceholderInfo>,
}

fn ph_type(nv: Option<&Element>) -> Option<(String, Option<String>)> {
    let ph = nv?.find("p:ph")?;
    Some((
        ph.attr("type")
            .and_then(plain::word)
            .unwrap_or_else(|| "body".into()),
        ph.attr("idx").map(String::from),
    ))
}

fn xfrm_of(sp_pr: Option<&Element>) -> Option<(f64, f64, f64, f64)> {
    let x = sp_pr?.child("a:xfrm")?;
    let off = x.child("a:off")?;
    let ext = x.child("a:ext")?;
    let n = |e: &Element, a: &str| e.attr(a).and_then(plain::measure).unwrap_or(0.0);
    Some((n(off, "x"), n(off, "y"), n(ext, "cx"), n(ext, "cy")))
}

fn holders(theme: &Theme, tree: Option<&Element>) -> Holders {
    let mut h = Holders::default();
    let Some(tree) = tree else { return h };
    let mut sps = Vec::new();
    tree.find_all("p:sp", &mut sps);
    for sp in sps {
        let Some((t, idx)) = ph_type(sp.child("p:nvSpPr")) else {
            continue;
        };
        let body = sp.child("p:txBody");
        let info = PlaceholderInfo {
            xfrm: xfrm_of(sp.child("p:spPr")),
            levels: list_styles(theme, body.and_then(|b| b.child("a:lstStyle"))),
            anchor: body
                .and_then(|b| b.child("a:bodyPr"))
                .and_then(|b| b.attr("anchor"))
                .map(anchor_name),
        };
        if let Some(i) = idx {
            h.by_idx.insert(i, info.clone());
        }
        h.by_type.entry(t).or_insert(info);
    }
    h
}

impl Holders {
    fn get(&self, t: &str, idx: Option<&str>) -> Option<&PlaceholderInfo> {
        idx.and_then(|i| self.by_idx.get(i))
            .filter(|_| t == "body" || t == "obj" || t == "pic" || t == "tbl" || t == "chart")
            .or_else(|| self.by_type.get(t))
            .or_else(|| idx.and_then(|i| self.by_idx.get(i)))
    }
}

/// A slide master with what its slides need of it.
struct MasterPart {
    root: Element,
    rels: Rc<Rels>,
    /// Its pictures and shapes, read for the first slide that shows them.
    decorations: OnceCell<Vec<Shape>>,
    theme: Rc<Theme>,
    holders: Holders,
    text: [Vec<LevelStyle>; 3],
}

/// A slide layout, and the name and the contents of its master.
struct LayoutPart {
    root: Element,
    rels: Rc<Rels>,
    decorations: OnceCell<Vec<Shape>>,
    holders: Holders,
    master: Option<(String, Rc<MasterPart>)>,
}

/// Layouts, masters and themes are read once, however many slides use them.
struct Looks<'a> {
    pkg: &'a Package,
    layouts: HashMap<String, Option<Rc<LayoutPart>>>,
    masters: HashMap<String, Option<Rc<MasterPart>>>,
    themes: HashMap<String, Rc<Theme>>,
}

impl Looks<'_> {
    fn theme(&mut self, part: &str) -> Option<Rc<Theme>> {
        if let Some(t) = self.themes.get(part) {
            return Some(t.clone());
        }
        let theme = Rc::new(read_theme(&self.pkg.xml(part).ok()??));
        self.themes.insert(part.to_string(), theme.clone());
        Some(theme)
    }

    fn master(&mut self, part: &str) -> Option<Rc<MasterPart>> {
        if let Some(m) = self.masters.get(part) {
            return m.clone();
        }
        let master = self.pkg.xml(part).ok().flatten().map(|root| {
            let rels = Rc::new(self.pkg.rels(part).unwrap_or_default());
            let theme = rels
                .of_kind("theme")
                .and_then(|r| self.theme(&r.target))
                .unwrap_or_default();
            Rc::new(MasterPart {
                holders: holders(&theme, root.find("p:spTree")),
                text: master_text_styles(&theme, &root),
                root,
                rels,
                decorations: OnceCell::new(),
                theme,
            })
        });
        self.masters.insert(part.to_string(), master.clone());
        master
    }

    fn layout(&mut self, part: &str) -> Option<Rc<LayoutPart>> {
        if let Some(l) = self.layouts.get(part) {
            return l.clone();
        }
        let layout = self.pkg.xml(part).ok().flatten().map(|root| {
            let rels = Rc::new(self.pkg.rels(part).unwrap_or_default());
            let master = rels
                .of_kind("slideMaster")
                .and_then(|r| Some((r.target.clone(), self.master(&r.target)?)));
            let theme = master.as_ref().map(|(_, m)| m.theme.clone());
            Rc::new(LayoutPart {
                holders: holders(&theme.unwrap_or_default(), root.find("p:spTree")),
                root,
                rels,
                decorations: OnceCell::new(),
                master,
            })
        });
        self.layouts.insert(part.to_string(), layout.clone());
        layout
    }
}

/// About how many bytes a copy of the shapes takes, pictures included.
pub(crate) fn weight(shapes: &[Shape]) -> usize {
    let text = |p: &[Para]| -> usize {
        p.iter()
            .map(|p| {
                let runs = p.runs.iter().map(|r| size_of::<Run>() + r.text.len());
                size_of::<Para>() + runs.sum::<usize>()
            })
            .sum()
    };
    shapes
        .iter()
        .map(|s| {
            let table = s.table.as_ref().map_or(0, |t| {
                t.rows
                    .iter()
                    .flat_map(|r| &r.cells)
                    .map(|c| size_of::<TableCell>() + text(&c.paragraphs))
                    .sum()
            });
            let art = s.smartart.as_ref().map_or(0, |a| {
                let items = a
                    .items
                    .iter()
                    .map(|i| size_of::<SmartItem>() + i.text.len());
                weight(&a.shapes) + items.sum::<usize>()
            });
            let texts = [&s.name, &s.alt, &s.link, &s.src, &s.media];
            let texts: usize = texts.into_iter().flatten().map(String::len).sum();
            size_of::<Shape>() + text(&s.paragraphs) + table + art + texts
        })
        .sum()
}

/// The shapes for one more slide, as long as there is room.
pub(crate) fn copies(pkg: &Package, shapes: &[Shape]) -> Vec<Shape> {
    match pkg.copy(weight(shapes)) {
        true => shapes.to_vec(),
        false => Vec::new(),
    }
}

struct SlideCtx<'a> {
    pkg: &'a Package,
    theme: &'a Theme,
    rels: Rc<Rels>,
    layout: &'a Holders,
    master: &'a Holders,
    master_styles: &'a [Vec<LevelStyle>; 3],
    warnings: &'a mut BTreeSet<String>,
    next_id: u32,
    /// Part name of each slide → its index (targets of slide links).
    slide_index: &'a HashMap<&'a str, usize>,
}

const EMU: f64 = 9525.0;

/// Names apps give new objects ("Rechteck 3", "TextBox 12").
fn auto_name(n: &str) -> bool {
    if n.starts_with("Folienzoom") {
        return false;
    }
    match n.rsplit_once(' ') {
        Some((head, num)) => {
            num.chars().all(|c| c.is_ascii_digit())
                && !num.is_empty()
                && head
                    .chars()
                    .all(|c| c.is_alphabetic() || c == ' ' || c == '-')
        }
        None => n.is_empty(),
    }
}

/// Group transform: maps child coordinates into slide coordinates.
/// SmartArt model of a group written by Ondura (extLst of its cNvPr).
fn group_smartart(e: &Element) -> Option<SmartArtMeta> {
    let c = e.child("p:nvGrpSpPr")?.child("p:cNvPr")?;
    let ext = c
        .child("a:extLst")?
        .children_named("a:ext")
        .find(|x| x.attr("uri") == Some(SMARTART_EXT))?;
    serde_json::from_str(ext.text().trim()).ok()
}

/// A diagram drawing tree with `dsp:` elements renamed to their `p:` twins
/// and without shape ids (they repeat across diagrams).
fn dsp_to_p(e: &Element) -> Element {
    let name = match e.name.strip_prefix("dsp:") {
        Some("spTree") => "p:spTree".to_string(),
        Some("grpSp") => "p:grpSp".to_string(),
        Some(
            n @ ("sp" | "spPr" | "style" | "txBody" | "grpSpPr" | "nvSpPr" | "nvGrpSpPr"
            | "cNvSpPr"),
        ) => format!("p:{n}"),
        Some(n) => format!("dsp:{n}"),
        None => e.name.clone(),
    };
    let children = e
        .children
        .iter()
        .filter(|c| !matches!(c, crate::xml::Node::Element(x) if x.name == "dsp:cNvPr" || x.name == "dsp:txXfrm"))
        .map(|c| match c {
            crate::xml::Node::Element(x) => crate::xml::Node::Element(dsp_to_p(x)),
            other => other.clone(),
        })
        .collect();
    Element {
        name,
        attrs: e.attrs.clone(),
        children,
    }
}

#[derive(Clone, Copy)]
struct Xf {
    ox: f64,
    oy: f64,
    sx: f64,
    sy: f64,
    cx: f64,
    cy: f64,
}

impl Xf {
    const ID: Xf = Xf {
        ox: 0.0,
        oy: 0.0,
        sx: 1.0,
        sy: 1.0,
        cx: 0.0,
        cy: 0.0,
    };
    fn apply(&self, (x, y, w, h): (f64, f64, f64, f64)) -> (f64, f64, f64, f64) {
        (
            self.ox + (x - self.cx) * self.sx,
            self.oy + (y - self.cy) * self.sy,
            w * self.sx,
            h * self.sy,
        )
    }
}

impl SlideCtx<'_> {
    fn image(&self, blip: Option<&Element>) -> Option<String> {
        let id = blip?.attr("r:embed")?;
        let rel = self.rels.get(id)?;
        let mime = package::mime_for(&rel.target);
        if matches!(
            mime,
            "image/x-emf" | "image/x-wmf" | "image/tiff" | "application/octet-stream"
        ) {
            return None;
        }
        Some(package::data_url(mime, self.pkg.part(&rel.target)?))
    }

    fn tree(&mut self, tree: &Element, xf: Xf, out: &mut Vec<Shape>) {
        for e in tree.elements() {
            self.element(e, xf, out);
        }
    }

    /// Pictures and shapes of a master or layout, without its placeholders.
    fn decorations(&mut self, part: &Element, rels: &Rc<Rels>) -> Vec<Shape> {
        let mut out = Vec::new();
        self.rels = rels.clone();
        for e in part.find("p:spTree").iter().flat_map(|t| t.elements()) {
            if e.elements().next().and_then(|n| n.find("p:ph")).is_none() {
                self.element(e, Xf::ID, &mut out);
            }
        }
        out
    }

    fn of_master(&mut self, m: &MasterPart) -> Vec<Shape> {
        let read = || self.decorations(&m.root, &m.rels);
        let own = m.decorations.get_or_init(read);
        copies(self.pkg, own)
    }

    fn of_layout(&mut self, l: &LayoutPart) -> Vec<Shape> {
        let read = || self.decorations(&l.root, &l.rels);
        let own = l.decorations.get_or_init(read);
        copies(self.pkg, own)
    }

    fn element(&mut self, e: &Element, xf: Xf, out: &mut Vec<Shape>) {
        if !self.pkg.room::<Shape>() {
            return;
        }
        match e.name.as_str() {
            "p:sp" | "p:cxnSp" => {
                if let Some(s) = self.shape(e, xf) {
                    out.push(s);
                }
            }
            "p:pic" => {
                if let Some(s) = self.picture(e, xf) {
                    out.push(s);
                }
            }
            "p:grpSp" if group_smartart(e).is_some() => {
                // A SmartArt written by Ondura: children in local coordinates.
                let meta = group_smartart(e).unwrap();
                let x = e.child("p:grpSpPr").and_then(|g| g.child("a:xfrm"));
                let n = |c: &str, a: &str| {
                    x.and_then(|x| x.child(c))
                        .and_then(|e| e.attr(a))
                        .and_then(plain::measure)
                        .unwrap_or(0.0)
                };
                let (gx, gy, gw, gh) = xf.apply((
                    n("a:off", "x"),
                    n("a:off", "y"),
                    n("a:ext", "cx"),
                    n("a:ext", "cy"),
                ));
                let (cex, cey) = (n("a:chExt", "cx"), n("a:chExt", "cy"));
                let inner = Xf {
                    ox: 0.0,
                    oy: 0.0,
                    sx: if cex > 0.0 {
                        n("a:ext", "cx") / cex
                    } else {
                        1.0
                    },
                    sy: if cey > 0.0 {
                        n("a:ext", "cy") / cey
                    } else {
                        1.0
                    },
                    cx: n("a:chOff", "x"),
                    cy: n("a:chOff", "y"),
                };
                let mut shapes = Vec::new();
                self.tree(e, inner, &mut shapes);
                for (i, sh) in shapes.iter_mut().enumerate() {
                    sh.id = i as u32 + 1;
                }
                let r = |v: f64| (v / EMU * 10.0).round() / 10.0;
                let (w, h) = (r(gw), r(gh));
                self.next_id += 1;
                let id = e
                    .find("p:cNvPr")
                    .and_then(|c| c.attr("id"))
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(self.next_id);
                out.push(Shape {
                    id,
                    kind: "smartart".into(),
                    x: r(gx),
                    y: r(gy),
                    w,
                    h,
                    smartart: Some(SmartArt {
                        layout: meta.layout,
                        items: meta.items,
                        color: meta.color,
                        base_w: w,
                        base_h: h,
                        shapes,
                    }),
                    ..Default::default()
                });
            }
            "p:grpSp" => {
                let gx = e.child("p:grpSpPr").and_then(|g| g.child("a:xfrm"));
                let inner = match gx {
                    Some(x) => {
                        let n = |c: &str, a: &str| {
                            x.child(c)
                                .and_then(|e| e.attr(a))
                                .and_then(plain::measure)
                                .unwrap_or(0.0)
                        };
                        let (ox, oy, ex, ey) = (
                            n("a:off", "x"),
                            n("a:off", "y"),
                            n("a:ext", "cx"),
                            n("a:ext", "cy"),
                        );
                        let (cx, cy, cex, cey) = (
                            n("a:chOff", "x"),
                            n("a:chOff", "y"),
                            n("a:chExt", "cx"),
                            n("a:chExt", "cy"),
                        );
                        let (sx, sy) = (
                            if cex > 0.0 { ex / cex } else { 1.0 },
                            if cey > 0.0 { ey / cey } else { 1.0 },
                        );
                        // Compose with the parent transform.
                        let (pox, poy, _, _) = xf.apply((ox, oy, 0.0, 0.0));
                        Xf {
                            ox: pox,
                            oy: poy,
                            sx: sx * xf.sx,
                            sy: sy * xf.sy,
                            cx,
                            cy,
                        }
                    }
                    None => xf,
                };
                self.tree(e, inner, out);
            }
            "p:graphicFrame" => {
                let uri = e
                    .find("a:graphicData")
                    .and_then(|g| g.attr("uri"))
                    .unwrap_or_default();
                if uri.ends_with("/table") {
                    if let Some(s) = self.table(e, xf) {
                        out.push(s);
                    }
                } else if uri.ends_with("/chart") {
                    match self.chart(e, xf) {
                        Some(s) => out.push(s),
                        None => {
                            self.warnings.insert(ondura_i18n::tr!(
                                "Einige Diagrammtypen werden nicht angezeigt."
                            ));
                        }
                    }
                } else if uri.contains("chart") {
                    self.warnings.insert(ondura_i18n::tr!(
                        "Neuere Diagrammtypen (z. B. Wasserfall) werden nicht angezeigt."
                    ));
                } else if uri.contains("diagram") {
                    if !self.smartart(e, xf, out) {
                        self.warnings.insert(ondura_i18n::tr!("Einige SmartArt-Grafiken ohne gespeicherte Zeichnung werden nicht angezeigt."));
                    }
                } else {
                    self.warnings.insert(ondura_i18n::tr!(
                        "Eingebettete Objekte werden nicht angezeigt."
                    ));
                }
            }
            "mc:AlternateContent" => {
                if let Some(c) = e.child("mc:Fallback").or_else(|| e.child("mc:Choice")) {
                    self.tree(c, xf, out);
                }
            }
            _ => {}
        }
    }

    fn base(
        &mut self,
        nv: Option<&Element>,
        sp_pr: Option<&Element>,
        xf: Xf,
    ) -> Option<(Shape, Option<PlaceholderInfo>, String)> {
        let ph = ph_type(nv);
        let info = ph.as_ref().and_then(|(t, i)| {
            let l = self.layout.get(t, i.as_deref()).cloned();
            let m = self.master.get(t, i.as_deref()).cloned();
            match (l, m) {
                (Some(mut l), Some(m)) => {
                    if l.xfrm.is_none() {
                        l.xfrm = m.xfrm;
                    }
                    l.anchor = l.anchor.or(m.anchor);
                    for (a, b) in l.levels.iter_mut().zip(m.levels.iter()) {
                        a.merge_from(b);
                    }
                    Some(l)
                }
                (l, m) => l.or(m),
            }
        });
        let raw = xfrm_of(sp_pr).or_else(|| info.as_ref().and_then(|i| i.xfrm))?;
        let (x, y, w, h) = xf.apply(raw);
        let x_el = sp_pr.and_then(|s| s.child("a:xfrm"));
        self.next_id += 1;
        let shape = Shape {
            id: nv
                .and_then(|n| n.find("p:cNvPr"))
                .and_then(|c| c.attr("id"))
                .and_then(|v| v.parse().ok())
                .unwrap_or(self.next_id),
            kind: "rect".into(),
            placeholder: ph.as_ref().map(|(t, _)| t.clone()),
            x: (x / EMU * 10.0).round() / 10.0,
            y: (y / EMU * 10.0).round() / 10.0,
            w: (w / EMU * 10.0).round() / 10.0,
            h: (h / EMU * 10.0).round() / 10.0,
            rotation: x_el
                .and_then(|x| x.attr("rot"))
                .and_then(plain::measure)
                .map(|v| v / 60000.0)
                .unwrap_or(0.0),
            flip_h: x_el.and_then(|x| x.attr("flipH")).is_some_and(|v| v == "1"),
            flip_v: x_el.and_then(|x| x.attr("flipV")).is_some_and(|v| v == "1"),
            ..Default::default()
        };
        let mut shape = shape;
        if let Some(c) = nv.and_then(|n| n.find("p:cNvPr")) {
            shape.autoplay = c.child("a:extLst").is_some_and(|l| {
                l.children_named("a:ext")
                    .any(|x| x.attr("uri") == Some(AUTOPLAY_EXT))
            });
            shape.name = c.attr("name").filter(|n| !auto_name(n)).map(String::from);
            shape.alt = c.attr("descr").filter(|d| !d.is_empty()).map(String::from);
            shape.link = c.child("a:hlinkClick").and_then(|h| {
                let action = h.attr("action").unwrap_or_default();
                let rel = h.attr("r:id").and_then(|r| self.rels.get(r));
                if action.contains("hlinksldjump") {
                    let i = self.slide_index.get(rel?.target.as_str())?;
                    Some(format!("slide:{i}"))
                } else if action.is_empty() {
                    rel.filter(|r| r.kind == "hyperlink" && self.pkg.copy(r.target.len()))
                        .map(|r| r.target.clone())
                } else {
                    None
                }
            });
        }
        let kind = ph.map(|(t, _)| t).unwrap_or_default();
        Some((shape, info, kind))
    }

    fn fill_and_line(&self, s: &mut Shape, sp_pr: Option<&Element>, style: Option<&Element>) {
        let sp = sp_pr;
        s.shadow = sp
            .and_then(|p| p.child("a:effectLst"))
            .is_some_and(|e| e.child("a:outerShdw").is_some());
        let style_color = |name: &str| {
            style
                .and_then(|st| st.child(name))
                .and_then(|r| self.theme.color(Some(r), None))
        };
        match sp.and_then(|p| {
            p.elements().find(|e| {
                matches!(
                    e.name.as_str(),
                    "a:solidFill" | "a:noFill" | "a:gradFill" | "a:pattFill" | "a:blipFill"
                )
            })
        }) {
            Some(f) if f.name == "a:solidFill" => s.fill = self.theme.color(Some(f), None),
            Some(f) if f.name == "a:gradFill" => {
                s.fill = f.find("a:gs").and_then(|g| self.theme.color(Some(g), None))
            }
            Some(f) if f.name == "a:pattFill" => {
                s.fill = self.theme.color(f.child("a:fgClr"), None)
            }
            Some(f) if f.name == "a:blipFill" => s.src = self.image(f.child("a:blip")),
            Some(_) => {}
            None => {
                if style
                    .and_then(|st| st.child("a:fillRef"))
                    .and_then(|r| r.attr("idx"))
                    .is_some_and(|i| i != "0")
                {
                    s.fill = style_color("a:fillRef");
                }
            }
        }
        let ln = sp.and_then(|p| p.child("a:ln"));
        match ln {
            Some(l) if l.child("a:noFill").is_some() => {}
            Some(l) => {
                s.line = self
                    .theme
                    .color(l.child("a:solidFill"), None)
                    .or_else(|| style_color("a:lnRef"));
                s.line_width = l
                    .attr("w")
                    .and_then(plain::measure)
                    .map(|v| v / 12700.0)
                    .unwrap_or(if s.line.is_some() { 0.75 } else { 0.0 });
            }
            None => {
                if style
                    .and_then(|st| st.child("a:lnRef"))
                    .and_then(|r| r.attr("idx"))
                    .is_some_and(|i| i != "0")
                {
                    s.line = style_color("a:lnRef");
                    s.line_width = 1.0;
                }
            }
        }
        if s.line.is_none() {
            s.line_width = 0.0;
        }
    }

    fn shape(&mut self, e: &Element, xf: Xf) -> Option<Shape> {
        let nv = e.child("p:nvSpPr").or_else(|| e.child("p:nvCxnSpPr"));
        let sp_pr = e.child("p:spPr");
        let (mut s, info, ph) = self.base(nv, sp_pr, xf)?;
        let geom = sp_pr
            .and_then(|p| p.child("a:prstGeom"))
            .and_then(|g| g.attr("prst"))
            .and_then(plain::word);
        if sp_pr.and_then(|p| p.child("a:custGeom")).is_some() {
            self.warnings.insert(ondura_i18n::tr!(
                "Freihandformen werden als Rechteck angezeigt."
            ));
        }
        let style = e.child("p:style");
        self.fill_and_line(&mut s, sp_pr, style);
        let is_text_box = nv
            .and_then(|n| n.child("p:cNvSpPr"))
            .and_then(|c| c.attr("txBox"))
            .is_some_and(|v| v == "1");
        s.kind = if e.name == "p:cxnSp" {
            "line".into()
        } else if is_text_box || (s.placeholder.is_some() && s.fill.is_none() && s.line.is_none()) {
            "text".into()
        } else {
            geom.clone().unwrap_or_else(|| "rect".into())
        };
        if e.name == "p:cxnSp" {
            let glue = |name: &str| {
                let c = nv?.child("p:cNvCxnSpPr")?.child(name)?;
                Some(Connection {
                    shape: c.attr("id")?.parse().ok()?,
                    site: c.attr("idx").and_then(|v| v.parse().ok()).unwrap_or(0),
                })
            };
            s.from = glue("a:stCxn");
            s.to = glue("a:endCxn");
            if s.from.is_some()
                || s.to.is_some()
                || geom.as_deref().is_some_and(|g| g.contains("Connector"))
            {
                s.kind = if geom.as_deref().is_some_and(|g| g.starts_with("bent")) {
                    "elbowConnector"
                } else {
                    "connector"
                }
                .into();
            }
        }
        // A slide zoom written by Ondura: a shape named "Folienzoom …" that
        // jumps to a slide.
        if s.name
            .as_deref()
            .is_some_and(|n| n.starts_with("Folienzoom"))
            && let Some(i) = s
                .link
                .as_deref()
                .and_then(|l| l.strip_prefix("slide:"))
                .and_then(|v| v.parse().ok())
        {
            s.kind = "zoom".into();
            s.zoom = Some(i);
            s.link = None;
            s.paragraphs.clear();
        }
        if s.src.is_some() && s.kind != "text" {
            s.kind = "image".into();
        }
        // Text
        if let Some(body) = e.child("p:txBody") {
            let (anchor, paras) = self.text_body(body, info.as_ref(), &ph, style);
            s.anchor = anchor;
            s.paragraphs = paras;
            // Empty placeholders show prompt text only while editing in PowerPoint.
            if s.placeholder.is_some()
                && s.paragraphs
                    .iter()
                    .all(|p| p.runs.iter().all(|r| r.text.trim().is_empty()))
                && s.kind == "text"
            {
                return None;
            }
        } else if s.kind == "text" {
            return None;
        }
        Some(s)
    }

    /// Anchor and paragraphs of a text body with resolved formatting.
    fn text_body(
        &self,
        body: &Element,
        info: Option<&PlaceholderInfo>,
        ph: &str,
        style: Option<&Element>,
    ) -> (Option<String>, Vec<Para>) {
        let mut paras = Vec::new();
        let bp = body.child("a:bodyPr");
        let anchor = bp
            .and_then(|b| b.attr("anchor"))
            .map(anchor_name)
            .or_else(|| info.and_then(|i| i.anchor))
            .map(String::from);
        let scale = bp
            .and_then(|b| b.child("a:normAutofit"))
            .and_then(|n| n.attr("fontScale"))
            .and_then(plain::measure)
            .map(|v| v / 100000.0)
            .unwrap_or(1.0);
        let own = list_styles(self.theme, body.child("a:lstStyle"));
        let master_idx = match ph {
            "title" | "ctrTitle" => 0,
            "" => 2,
            _ => 1,
        };
        let font_ref = style
            .and_then(|st| st.child("a:fontRef"))
            .and_then(|f| self.theme.color(Some(f), None));
        for p in body.children_named("a:p") {
            if !self.pkg.room::<Para>() {
                break;
            }
            let ppr = p.child("a:pPr");
            let level: usize = ppr
                .and_then(|x| x.attr("lvl"))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0)
                .min(8);
            let mut ls = level_style(self.theme, ppr);
            ls.merge_from(&own[level]);
            if let Some(i) = info {
                ls.merge_from(&i.levels[level]);
            }
            ls.merge_from(&self.master_styles[master_idx][level]);
            let mut para = Para {
                line_spacing: ppr
                    .and_then(|x| x.child("a:lnSpc"))
                    .and_then(|x| x.child("a:spcPct"))
                    .and_then(|x| x.attr("val"))
                    .and_then(plain::measure)
                    .map(|v| (v / 1000.0).round() / 100.0)
                    .filter(|v| (*v - 1.0).abs() > 0.001),
                align: ls.align.clone().filter(|a| a != "left"),
                level: level as u8,
                bullet: if ph.is_empty() && ls.bullet.is_none() {
                    None
                } else {
                    ls.bullet.clone().flatten()
                },
                ..Default::default()
            };
            for r in p.elements() {
                let (text, rpr) = match r.name.as_str() {
                    "a:r" | "a:fld" => (
                        r.child("a:t").map(|t| t.text()).unwrap_or_default(),
                        r.child("a:rPr"),
                    ),
                    "a:br" => ("\n".to_string(), r.child("a:rPr")),
                    _ => continue,
                };
                let flag = |a: &str| rpr.and_then(|x| x.attr(a)).map(|v| v == "1" || v == "true");
                let size = rpr
                    .and_then(|x| x.attr("sz"))
                    .and_then(plain::measure)
                    .map(|v| v / 100.0)
                    .or(ls.size)
                    .unwrap_or(18.0);
                let run = Run {
                    text,
                    bold: flag("b").or(ls.bold).unwrap_or(false),
                    italic: flag("i").or(ls.italic).unwrap_or(false),
                    underline: rpr.and_then(|x| x.attr("u")).is_some_and(|u| u != "none"),
                    strike: rpr
                        .and_then(|x| x.attr("strike"))
                        .is_some_and(|u| u != "noStrike"),
                    size: Some(((size * scale) * 10.0).round() / 10.0),
                    color: self
                        .theme
                        .color(rpr.and_then(|x| x.child("a:solidFill")), None)
                        .or_else(|| font_ref.clone())
                        .or_else(|| ls.color.clone()),
                    font: rpr
                        .and_then(|x| x.child("a:latin"))
                        .and_then(|l| l.attr("typeface"))
                        .map(|t| self.theme.font(t))
                        .or_else(|| ls.font.clone()),
                    highlight: self
                        .theme
                        .color(rpr.and_then(|x| x.child("a:highlight")), None),
                    baseline: rpr
                        .and_then(|x| x.attr("baseline"))
                        .and_then(|v| v.parse::<i32>().ok())
                        .map(|v| v / 1000)
                        .filter(|v| *v != 0),
                    spacing: rpr
                        .and_then(|x| x.attr("spc"))
                        .and_then(plain::measure)
                        .map(|v| v / 100.0)
                        .filter(|v| *v != 0.0),
                    field: (r.name == "a:fld")
                        .then(|| r.attr("type").unwrap_or(""))
                        .and_then(|t| match t {
                            "slidenum" => Some("slidenum".to_string()),
                            t if t.starts_with("datetime") => Some("datetime".to_string()),
                            _ => None,
                        }),
                };
                if self.pkg.room::<Run>() {
                    para.runs.push(run);
                }
            }
            if para.runs.is_empty() {
                let end = p
                    .child("a:endParaRPr")
                    .and_then(|x| x.attr("sz"))
                    .and_then(plain::measure)
                    .map(|v| v / 100.0);
                para.size = Some((end.or(ls.size).unwrap_or(18.0) * scale * 10.0).round() / 10.0);
            }
            paras.push(para);
        }
        (anchor, paras)
    }

    fn picture(&mut self, e: &Element, xf: Xf) -> Option<Shape> {
        let nv = e.child("p:nvPicPr");
        let sp_pr = e.child("p:spPr");
        let (mut s, _, _) = self.base(nv, sp_pr, xf)?;
        s.kind = "image".into();
        s.src = self.image(e.child("p:blipFill").and_then(|b| b.child("a:blip")));
        if s.src.is_none() {
            self.warnings.insert(ondura_i18n::tr!(
                "Einige Bilder (EMF/WMF/verknüpft) können nicht angezeigt werden."
            ));
            return None;
        }
        self.fill_and_line(&mut s, sp_pr, e.child("p:style"));
        let file = e
            .find("a:videoFile")
            .map(|f| ("video", f))
            .or_else(|| e.find("a:audioFile").map(|f| ("audio", f)));
        if let Some((kind, f)) = file {
            // Prefer the embedded media part (p14:media), then the linked file.
            let embedded = e
                .find("media")
                .and_then(|m| m.attr("r:embed"))
                .or_else(|| f.attr("r:link"));
            let rel = embedded.and_then(|id| self.rels.get(id));
            match rel
                .filter(|r| !r.external)
                .and_then(|r| Some((package::mime_for(&r.target), self.pkg.part(&r.target)?)))
            {
                Some((mime, data)) => {
                    let mime = if mime == "application/octet-stream" {
                        if kind == "video" {
                            "video/mp4"
                        } else {
                            "audio/mpeg"
                        }
                    } else {
                        mime
                    };
                    s.media = Some(package::data_url(mime, data));
                    s.media_kind = Some(kind.into());
                }
                None => {
                    self.warnings.insert(ondura_i18n::tr!(
                        "Verknüpfte Audio- und Videodateien werden nicht übernommen."
                    ));
                }
            }
        }
        Some(s)
    }

    /// SmartArt: the shapes of the diagram's stored drawing (`dsp:drawing`).
    fn smartart(&mut self, e: &Element, xf: Xf, out: &mut Vec<Shape>) -> bool {
        let Some((id, x, y, w, h)) = self.frame(e, xf) else {
            return false;
        };
        let rel_ids = e.find("a:graphicData").and_then(|g| g.elements().next());
        let part = |attr: &str| {
            rel_ids
                .and_then(|r| r.attr(attr))
                .and_then(|id| self.rels.get(id))
                .and_then(|r| self.pkg.xml(&r.target).ok().flatten())
        };
        let data = part("r:dm");
        let layout = part("r:lo")
            .and_then(|l| l.attr("uniqueId").map(smartart_layout))
            .unwrap_or("list");
        // The data part names the drawing relationship of the slide.
        let drawing_rel = data
            .as_ref()
            .and_then(|dm| dm.find("dsp:dataModelExt"))
            .and_then(|x| x.attr("relId"))
            .and_then(|id| self.rels.get(id))
            .or_else(|| {
                // Single SmartArt per slide without the extension: the only drawing.
                let mut d = self.rels.iter().filter(|r| r.kind == "diagramDrawing");
                let first = d.next();
                if d.next().is_some() { None } else { first }
            });
        let Some(drawing) = drawing_rel.and_then(|r| self.pkg.xml(&r.target).ok().flatten()) else {
            return false;
        };
        let Some(tree) = drawing.find("dsp:spTree") else {
            return false;
        };
        // The drawing's shapes in the graphic's own coordinates.
        let tree = dsp_to_p(tree);
        let mut shapes = Vec::new();
        self.tree(&tree, Xf::ID, &mut shapes);
        for (i, sh) in shapes.iter_mut().enumerate() {
            sh.id = i as u32 + 1;
        }
        let items = data.as_ref().map(smartart_items).unwrap_or_default();
        let color = shapes.iter().find_map(|s| s.fill.clone());
        out.push(Shape {
            id,
            kind: "smartart".into(),
            x,
            y,
            w,
            h,
            smartart: Some(SmartArt {
                layout: layout.into(),
                items,
                color,
                base_w: w,
                base_h: h,
                shapes,
            }),
            ..Default::default()
        });
        true
    }

    /// Position and id of a graphic frame (tables, charts).
    fn frame(&mut self, e: &Element, xf: Xf) -> Option<(u32, f64, f64, f64, f64)> {
        let x = e.child("p:xfrm")?;
        let n = |c: &str, a: &str| {
            x.child(c)
                .and_then(|e| e.attr(a))
                .and_then(plain::measure)
                .unwrap_or(0.0)
        };
        let (px, py, pw, ph) = xf.apply((
            n("a:off", "x"),
            n("a:off", "y"),
            n("a:ext", "cx"),
            n("a:ext", "cy"),
        ));
        self.next_id += 1;
        let id = e
            .find("p:cNvPr")
            .and_then(|c| c.attr("id"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(self.next_id);
        let r = |v: f64| (v / EMU * 10.0).round() / 10.0;
        Some((id, r(px), r(py), r(pw), r(ph)))
    }

    fn table(&mut self, e: &Element, xf: Xf) -> Option<Shape> {
        let (id, x, y, w, h) = self.frame(e, xf)?;
        let tbl = e.find("a:tbl")?;
        let pr = tbl.child("a:tblPr");
        let flag = |a: &str| {
            pr.and_then(|p| p.attr(a))
                .is_some_and(|v| v == "1" || v == "true")
        };
        let styled = pr.and_then(|p| p.child("a:tableStyleId")).is_some();
        let cols: Vec<f64> = tbl
            .child("a:tblGrid")
            .map(|g| {
                g.children_named("a:gridCol")
                    .map(|c| c.attr("w").and_then(plain::measure).unwrap_or(0.0) / EMU)
                    .collect()
            })
            .unwrap_or_default();
        let default_text = self.theme.colors.get("dk1").map(|c| format!("#{c}"));
        let mut rows = Vec::new();
        for tr in tbl.children_named("a:tr") {
            let mut cells = Vec::new();
            for tc in tr.children_named("a:tc") {
                let (_, mut paragraphs) = tc
                    .child("a:txBody")
                    .map(|b| self.text_body(b, None, "", None))
                    .unwrap_or_default();
                // Colours from the table style are applied by the renderer.
                if styled {
                    for r in paragraphs.iter_mut().flat_map(|p| p.runs.iter_mut()) {
                        if r.color == default_text {
                            r.color = None;
                        }
                    }
                }
                let tcpr = tc.child("a:tcPr");
                let anchor = tcpr
                    .and_then(|p| p.attr("anchor"))
                    .map(|a| anchor_name(a).to_string());
                let num = |a: &str| {
                    tc.attr(a)
                        .and_then(|v| v.parse::<u32>().ok())
                        .filter(|v| *v > 1)
                        .map(|v| v.min(MAX_SPAN))
                };
                cells.push(TableCell {
                    paragraphs,
                    fill: tcpr
                        .and_then(|p| p.child("a:solidFill"))
                        .and_then(|f| self.theme.color(Some(f), None)),
                    span: num("gridSpan"),
                    row_span: num("rowSpan"),
                    merged: matches!(tc.attr("hMerge"), Some("1" | "true"))
                        || matches!(tc.attr("vMerge"), Some("1" | "true")),
                    anchor,
                });
            }
            rows.push(TableRow {
                h: tr.attr("h").and_then(plain::measure).unwrap_or(370840.0) / EMU,
                cells,
            });
        }
        let header = styled && flag("firstRow");
        let banded = styled && flag("bandRow");
        // Ondura writes the style colours explicitly; the header fill tells
        // the accent colour, and fills equal to the style's are dropped again.
        let color = styled
            .then(|| {
                rows.first()
                    .and_then(|r: &TableRow| r.cells.first())
                    .and_then(|c| c.fill.clone())
                    .filter(|_| header)
                    .or_else(|| self.theme.colors.get("accent1").map(|c| format!("#{c}")))
            })
            .flatten();
        let mut table = Table {
            cols,
            rows,
            header,
            banded,
            color,
        };
        if styled {
            let plain = Table {
                rows: Vec::new(),
                ..table.clone()
            };
            for (ri, row) in table.rows.iter_mut().enumerate() {
                for c in row.cells.iter_mut() {
                    let fill = c.fill.take();
                    if fill != table_cell_fill(&plain, ri, c) {
                        c.fill = fill;
                    }
                    if header && ri == 0 {
                        for r in c.paragraphs.iter_mut().flat_map(|p| p.runs.iter_mut()) {
                            if r.color.as_deref() == Some("#ffffff") {
                                r.color = None;
                            }
                        }
                    }
                }
            }
        }
        Some(Shape {
            id,
            kind: "table".into(),
            x,
            y,
            w,
            h,
            table: Some(table),
            ..Default::default()
        })
    }

    fn chart(&mut self, e: &Element, xf: Xf) -> Option<Shape> {
        let rid = e.find("c:chart").and_then(|c| c.attr("r:id"))?.to_string();
        let target = self.rels.get(&rid)?.target.clone();
        let root = self.pkg.xml(&target).ok()??;
        let (chart, partial) = chart::read(&root, self.pkg)?;
        if partial {
            self.warnings.insert(ondura_i18n::tr!(
                "Kombinierte Diagramme werden als einfacher Diagrammtyp angezeigt."
            ));
        }
        let (id, x, y, w, h) = self.frame(e, xf)?;
        Some(Shape {
            id,
            kind: "chart".into(),
            x,
            y,
            w,
            h,
            chart: Some(chart),
            ..Default::default()
        })
    }

    fn background(&self, csld: Option<&Element>) -> Option<(Option<String>, Option<String>)> {
        let bg = csld?.child("p:bg")?;
        if let Some(pr) = bg.child("p:bgPr") {
            if let Some(f) = pr.child("a:solidFill") {
                return Some((self.theme.color(Some(f), None), None));
            }
            if let Some(g) = pr.child("a:gradFill") {
                return Some((
                    g.find("a:gs").and_then(|s| self.theme.color(Some(s), None)),
                    None,
                ));
            }
            if let Some(b) = pr.child("a:blipFill") {
                return Some((None, self.image(b.child("a:blip"))));
            }
        }
        if let Some(r) = bg.child("p:bgRef") {
            return Some((self.theme.color(Some(r), None), None));
        }
        None
    }
}

/// Slide transition, from `p:transition` or its `mc:AlternateContent` wrapper.
fn read_transition(sx: &Element, warnings: &mut BTreeSet<String>) -> Option<Transition> {
    let mut candidates: Vec<&Element> = Vec::new();
    for e in sx.elements() {
        match e.name.as_str() {
            "p:transition" => candidates.push(e),
            "mc:AlternateContent" => {
                for c in e.elements() {
                    if let Some(t) = c.child("p:transition") {
                        candidates.push(t);
                    }
                }
            }
            _ => {}
        }
    }
    let first = *candidates.first()?;
    let known = [
        "p:fade", "p:push", "p:wipe", "p:cover", "p:split", "p:zoom", "p:cut", "p:pull", "morph",
    ];
    let effect = candidates
        .iter()
        .flat_map(|t| t.elements())
        .find(|e| known.contains(&e.name.as_str()));
    let duration = candidates
        .iter()
        .find_map(|t| t.attr("dur").and_then(|v| v.parse::<u32>().ok()))
        .unwrap_or(match first.attr("spd") {
            Some("slow") => 1000,
            Some("med") => 750,
            _ => 500,
        });
    let advance_after = candidates
        .iter()
        .find_map(|t| t.attr("advTm").and_then(|v| v.parse::<u32>().ok()));
    let Some(effect) = effect else {
        if first.elements().next().is_some() {
            warnings.insert(ondura_i18n::tr!(
                "Einige Folienübergänge werden durch eine Überblendung ersetzt."
            ));
            return Some(Transition {
                kind: "fade".into(),
                dir: None,
                duration,
                advance_after,
            });
        }
        // An empty transition element only sets timing.
        return advance_after.map(|a| Transition {
            kind: "none".into(),
            dir: None,
            duration: 0,
            advance_after: Some(a),
        });
    };
    let kind = match effect.name.as_str() {
        "p:pull" => "cover",
        other => other.trim_start_matches("p:"),
    };
    let dir = effect
        .attr("dir")
        .and_then(plain::word)
        .or_else(|| matches!(kind, "push" | "wipe" | "cover").then(|| "l".to_string()));
    Some(Transition {
        kind: kind.into(),
        dir: if kind == "morph" { None } else { dir },
        duration,
        advance_after,
    })
}

/// Editor name of a motion path: straight lines by direction, else `custom`.
pub fn path_kind(path: &str) -> &'static str {
    let t: Vec<&str> = path.split_whitespace().collect();
    match t.as_slice() {
        ["M", x0, y0, "L", x1, y1, rest @ ..] if rest.iter().all(|r| *r == "E") => {
            let n = |v: &str| plain::measure(v).unwrap_or(0.0);
            let (dx, dy) = (n(x1) - n(x0), n(y1) - n(y0));
            if dx.abs() >= dy.abs() {
                if dx >= 0.0 { "right" } else { "left" }
            } else if dy >= 0.0 {
                "down"
            } else {
                "up"
            }
        }
        _ => "custom",
    }
}

/// Entrance, emphasis and exit animations of the main sequence.
fn read_animations(timing: &Element, warnings: &mut BTreeSet<String>) -> Vec<Animation> {
    let mut nodes = Vec::new();
    timing.find_nested("p:cTn", &mut nodes);
    let mut out = Vec::new();
    // Shapes with an effect, by class of the effect.
    let mut animated: HashSet<(u32, &str)> = HashSet::new();
    for n in nodes {
        let Some(class) = n.attr("presetClass") else {
            continue;
        };
        if !matches!(class, "entr" | "emph" | "exit" | "path") {
            continue;
        }
        let Some(shape) = n
            .find("p:spTgt")
            .and_then(|t| t.attr("spid"))
            .and_then(|v| v.parse().ok())
        else {
            continue;
        };
        let preset: u32 = n
            .attr("presetID")
            .and_then(|v| v.parse().ok())
            .unwrap_or(10);
        let sub: u32 = n
            .attr("presetSubtype")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let path = if class == "path" {
            n.find("p:animMotion")
                .and_then(|m| m.attr("path"))
                .map(|p| p.trim().to_string())
        } else {
            None
        };
        if class == "path" && path.is_none() {
            continue;
        }
        let effect = if class == "path" {
            path.as_deref().map(path_kind).unwrap_or("custom")
        } else if class == "emph" {
            match preset {
                6 => "grow",
                8 => "spin",
                32 => "teeter",
                26 => "pulse",
                _ => {
                    warnings.insert(ondura_i18n::tr!(
                        "Einige Hervorhebungseffekte werden durch Pulsieren ersetzt."
                    ));
                    "pulse"
                }
            }
        } else {
            match preset {
                1 => "appear",
                2 => "fly",
                22 => "wipe",
                23 | 53 => "zoom",
                10 => "fade",
                _ => {
                    warnings.insert(ondura_i18n::tr!(
                        "Einige Animationseffekte werden durch Verblassen ersetzt."
                    ));
                    "fade"
                }
            }
        };
        let dir = matches!(effect, "fly" | "wipe").then(|| match sub {
            1 => "t",
            2 => "r",
            8 => "l",
            _ => "b",
        });
        let trigger = match n.attr("nodeType") {
            Some("withEffect") => "with",
            Some("afterEffect") => "after",
            _ => "click",
        };
        let mut inner = Vec::new();
        n.find_nested("p:cTn", &mut inner);
        // Effects that play back and forth (autoRev) or repeat last longer than `dur`.
        let duration = inner
            .iter()
            .filter_map(|c| {
                let d = c.attr("dur")?.parse::<u32>().ok()?;
                let rev = if c.attr("autoRev") == Some("1") { 2 } else { 1 };
                let repeat = c
                    .attr("repeatCount")
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(1000);
                let all = d as u64 * rev;
                u32::try_from(all.saturating_mul(repeat as u64) / 1000).ok()
            })
            .filter(|d| *d > 1)
            .max()
            .unwrap_or(500);
        let delay = n
            .child("p:stCondLst")
            .and_then(|c| c.child("p:cond"))
            .and_then(|c| c.attr("delay"))
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        // A shape animated paragraph by paragraph keeps one effect per class.
        let paragraph = n.find("p:spTgt").and_then(|t| t.child("p:txEl")).is_some();
        if !animated.insert((shape, class)) && paragraph {
            continue;
        }
        out.push(Animation {
            shape,
            class: class.into(),
            effect: effect.into(),
            path,
            trigger: trigger.into(),
            dir: dir.map(String::from),
            duration,
            delay,
        });
    }
    out
}

fn master_text_styles(theme: &Theme, master: &Element) -> [Vec<LevelStyle>; 3] {
    let tx = master.child("p:txStyles");
    [
        list_styles(theme, tx.and_then(|t| t.child("p:titleStyle"))),
        list_styles(theme, tx.and_then(|t| t.child("p:bodyStyle"))),
        list_styles(theme, tx.and_then(|t| t.child("p:otherStyle"))),
    ]
}

/// Parse a .pptx file.
pub fn read(bytes: &[u8]) -> Result<Loaded> {
    let pkg = Package::open_text(bytes)?;
    let main = pkg
        .main_part("officeDocument")?
        .filter(|p| pkg.has(p))
        .or_else(|| {
            pkg.has("ppt/presentation.xml")
                .then(|| "ppt/presentation.xml".to_string())
        })
        .ok_or_else(|| {
            Error::Format(ondura_i18n::tr!("Keine PowerPoint-Präsentation gefunden."))
        })?;
    let pres = pkg
        .xml(&main)?
        .ok_or_else(|| Error::Format(ondura_i18n::tr!("Präsentation fehlt")))?;
    let rels = pkg.rels(&main)?;
    let mut warnings = BTreeSet::new();
    if pkg.has_vba() {
        warnings.insert(ondura_i18n::tr!("Die Datei enthält VBA-Makros. Ondura führt sie nicht aus; beim Speichern werden sie nicht übernommen. Eigene Makros legen Sie unter Ansicht/Entwicklertools › Makros an.").to_string());
    }
    let comment_authors: HashMap<String, String> = rels
        .of_kind("commentAuthors")
        .and_then(|r| pkg.xml(&r.target).ok().flatten())
        .map(|x| {
            x.children_named("p:cmAuthor")
                .filter_map(|a| {
                    Some((
                        a.attr("id")?.to_string(),
                        plain::short(a.attr("name").unwrap_or(""), 255),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let (mut width, mut height) = (1280.0, 720.0);
    if let Some(sz) = pres.child("p:sldSz") {
        let side = |a: &str| sz.attr(a).and_then(plain::measure).map(emu_to_px);
        width = side("cx").map_or(width, slide_side);
        height = side("cy").map_or(height, slide_side);
    }
    let mut slides = Vec::new();
    let mut pres_master: Option<Master> = None;
    let mut main_master: Option<String> = None;
    let mut looks = Looks {
        pkg: &pkg,
        layouts: HashMap::new(),
        masters: HashMap::new(),
        themes: HashMap::new(),
    };
    let targets: Vec<&str> = pres
        .child("p:sldIdLst")
        .iter()
        .flat_map(|l| l.children_named("p:sldId"))
        .filter_map(|id| rels.get(id.attr("r:id")?))
        .map(|r| r.target.as_str())
        .collect();
    let slide_index: HashMap<&str, usize> =
        targets.iter().enumerate().map(|(i, t)| (*t, i)).collect();
    // What a slide without a layout or master has of them: nothing.
    let no_theme = Theme::default();
    let no_holders = Holders::default();
    let no_text: [Vec<LevelStyle>; 3] = std::array::from_fn(|_| vec![LevelStyle::default(); 9]);
    for target in &targets {
        let Some(sx) = pkg.xml(target)? else {
            continue;
        };
        if !pkg.room::<Slide>() || pkg.is_full() {
            break;
        }
        let srels = Rc::new(pkg.rels(target)?);
        let layout = srels
            .of_kind("slideLayout")
            .and_then(|r| looks.layout(&r.target));
        let layout = layout.as_deref();
        let (master_path, master) = match layout.and_then(|l| l.master.as_ref()) {
            Some((path, m)) => (Some(path), Some(m.as_ref())),
            None => (None, None),
        };
        let mut ctx = SlideCtx {
            pkg: &pkg,
            theme: master.map_or(&no_theme, |m| &m.theme),
            rels: srels.clone(),
            layout: layout.map_or(&no_holders, |l| &l.holders),
            master: master.map_or(&no_holders, |m| &m.holders),
            master_styles: master.map_or(&no_text, |m| &m.text),
            warnings: &mut warnings,
            next_id: 1000,
            slide_index: &slide_index,
        };
        let mut slide = Slide {
            hidden: sx.attr("show") == Some("0"),
            ..Default::default()
        };
        // The first slide master becomes the presentation's master; slides
        // using another one get its look copied.
        if pres_master.is_none()
            && let (Some(m), Some(mp)) = (master, master_path)
        {
            let mut shapes = ctx.of_master(m);
            for (i, s) in shapes.iter_mut().enumerate() {
                s.id = 2_000_000 + i as u32;
            }
            ctx.rels = m.rels.clone();
            let background = ctx
                .background(m.root.child("p:cSld"))
                .and_then(|(c, img)| if img.is_none() { c } else { None });
            pres_master = Some(Master { background, shapes });
            main_master = Some(mp.clone());
        }
        let uses_main = master_path.is_some() && master_path == main_master.as_ref();
        // Background: slide, then layout, then master.
        let bg = ctx.background(sx.child("p:cSld"));
        let bg = bg.or_else(|| {
            let l = layout?;
            ctx.rels = l.rels.clone();
            ctx.background(l.root.child("p:cSld"))
        });
        let master_color =
            uses_main && pres_master.as_ref().is_some_and(|m| m.background.is_some());
        let bg = bg.or_else(|| {
            if master_color {
                return None;
            }
            let m = master?;
            ctx.rels = m.rels.clone();
            ctx.background(m.root.child("p:cSld"))
        });
        if let Some((c, img)) = bg {
            slide.background = c;
            slide.background_image = img;
        }
        // Pictures and shapes of the master/layout (logos, decorations) are
        // drawn below the slide content unless the slide or layout hides them.
        let layout_hides_master = layout.is_some_and(|l| l.root.attr("showMasterSp") == Some("0"));
        if sx.attr("showMasterSp") != Some("0") {
            if let Some(m) = master.filter(|_| !layout_hides_master && !uses_main) {
                slide.shapes = ctx.of_master(m);
            }
            if let Some(l) = layout {
                slide.shapes.extend(ctx.of_layout(l));
            }
        }
        slide.hide_master =
            uses_main && (sx.attr("showMasterSp") == Some("0") || layout_hides_master);
        // Decorations get ids of their own so they never clash with the
        // slide's shapes (animations refer to those).
        for (i, s) in slide.shapes.iter_mut().enumerate() {
            s.id = 1_000_000 + i as u32;
        }
        ctx.rels = srels.clone();
        if let Some(tree) = sx.find("p:spTree") {
            ctx.tree(tree, Xf::ID, &mut slide.shapes);
        }
        // Notes
        if let Some(notes) = srels
            .of_kind("notesSlide")
            .and_then(|r| pkg.xml(&r.target).ok().flatten())
        {
            let mut sps = Vec::new();
            notes.find_all("p:sp", &mut sps);
            for sp in sps {
                if ph_type(sp.child("p:nvSpPr")).is_some_and(|(t, _)| t == "body") {
                    slide.notes = sp
                        .children_named("p:txBody")
                        .flat_map(|b| {
                            b.children_named("a:p")
                                .map(|p| p.text())
                                .collect::<Vec<_>>()
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                }
            }
        }
        if let Some(timing) = sx.child("p:timing") {
            slide.animations = read_animations(timing, &mut warnings);
            let ids: BTreeSet<u32> = slide.shapes.iter().map(|s| s.id).collect();
            slide.animations.retain(|a| ids.contains(&a.shape));
        }
        slide.transition = read_transition(&sx, &mut warnings);
        if let Some(cm) = srels
            .of_kind("comments")
            .and_then(|r| pkg.xml(&r.target).ok().flatten())
        {
            slide.comments = read_comments(&cm, &comment_authors);
        }
        slides.push(slide);
    }
    if slides.is_empty() {
        slides.push(Slide::default());
    }
    let (title, author) = package::read_core(&pkg);
    let sections = read_sections(&pres);
    let loop_show = pkg
        .xml("ppt/presProps.xml")
        .ok()
        .flatten()
        .and_then(|p| {
            p.child("p:showPr")
                .and_then(|s| s.attr("loop"))
                .map(|v| v == "1" || v == "true")
        })
        .unwrap_or(false);
    pkg.checked()?;
    Ok(Loaded {
        presentation: Presentation {
            width,
            height,
            slides,
            title,
            author,
            sections,
            loop_show,
            master: pres_master.filter(|m| m.background.is_some() || !m.shapes.is_empty()),
        },
        warnings: warnings.into_iter().collect(),
    })
}

/// Legacy PowerPoint comments (`p:cmLst`), with replies from
/// `p15:threadingInfo`.
fn read_comments(cm: &Element, authors: &HashMap<String, String>) -> Vec<SlideComment> {
    let mut out = Vec::new();
    let mut by_key: HashMap<(String, String), usize> = HashMap::new();
    let mut parents = Vec::new();
    for c in cm.children_named("p:cm") {
        let author_id = c.attr("authorId").unwrap_or("0").to_string();
        let idx = c.attr("idx").unwrap_or("0").to_string();
        let pos = c.child("p:pos");
        let coord = |a: &str| {
            pos.and_then(|p| p.attr(a))
                .and_then(plain::measure)
                .unwrap_or(0.0)
                * 96.0
                / 72.0
        };
        let parent = c.find("parentCm").map(|p| {
            (
                p.attr("authorId").unwrap_or("0").to_string(),
                p.attr("idx").unwrap_or("0").to_string(),
            )
        });
        by_key.insert((author_id.clone(), idx), out.len());
        parents.push(parent);
        out.push(SlideComment {
            author: authors.get(&author_id).cloned().unwrap_or_default(),
            date: c.attr("dt").unwrap_or("").to_string(),
            text: c.child("p:text").map(|t| t.text()).unwrap_or_default(),
            x: coord("x"),
            y: coord("y"),
            parent: None,
        });
    }
    for (i, p) in parents.into_iter().enumerate() {
        if let Some(k) = p {
            out[i].parent = by_key.get(&k).copied().filter(|&j| j != i);
        }
    }
    out
}

/// Sections of `p14:sectionLst` as (name, first slide index).
fn read_sections(pres: &Element) -> Vec<Section> {
    let mut ids: HashMap<&str, usize> = HashMap::new();
    if let Some(l) = pres.child("p:sldIdLst") {
        let all = l.children_named("p:sldId").filter_map(|i| i.attr("id"));
        for (i, id) in all.enumerate() {
            ids.entry(id).or_insert(i);
        }
    }
    let Some(list) = pres.find("sectionLst") else {
        return Vec::new();
    };
    let mut out: Vec<Section> = list
        .children_named("section")
        .filter_map(|sec| {
            let first = sec
                .child("sldIdLst")?
                .children_named("sldId")
                .next()?
                .attr("id")?;
            Some(Section {
                name: sec.attr("name").unwrap_or("").to_string(),
                start: *ids.get(first)?,
            })
        })
        .collect();
    out.sort_by_key(|s| s.start);
    out
}

fn comments_xml(slide: &Slide, authors: &mut Once, last_idx: &mut Vec<u32>) -> String {
    let mut x = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst {NS}>"#);
    let mut keys: Vec<(usize, u32)> = Vec::new();
    for c in &slide.comments {
        let name = if c.author.is_empty() {
            "Ondura".to_string()
        } else {
            c.author.clone()
        };
        let aid = authors.add(name);
        last_idx.resize(authors.list.len(), 0);
        last_idx[aid] += 1;
        let idx = last_idx[aid];
        keys.push((aid, idx));
        let parent = c.parent.and_then(|p| keys.get(p)).map(|(pa, pi)| {
            format!(
                r#"<p:extLst><p:ext uri="{{C676402C-5697-4E1C-873F-D02D1690AC5C}}"><p15:threadingInfo xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main" timeZoneBias="0"><p15:parentCm authorId="{pa}" idx="{pi}"/></p15:threadingInfo></p:ext></p:extLst>"#
            )
        });
        x.push_str(&format!(
            r#"<p:cm authorId="{aid}" dt="{}" idx="{idx}"><p:pos x="{}" y="{}"/><p:text>{}</p:text>{}</p:cm>"#,
            esc(&c.date),
            (c.x * 0.75).round() as i64,
            (c.y * 0.75).round() as i64,
            esc(&c.text),
            parent.unwrap_or_default()
        ));
    }
    x.push_str("</p:cmLst>");
    x
}

// --------------------------------------------------------------- writing --

const T_MASTER: &str = include_str!("../templates/pptx/slideMaster1.xml");
const T_LAYOUT: &str = include_str!("../templates/pptx/slideLayout1.xml");
const T_THEME: &str = include_str!("../templates/pptx/theme1.xml");
const T_THEME2: &str = include_str!("../templates/pptx/theme2.xml");
const T_NOTES_MASTER: &str = include_str!("../templates/pptx/notesMaster1.xml");
const T_PRES_PROPS: &str = include_str!("../templates/pptx/presProps.xml");
const T_VIEW_PROPS: &str = include_str!("../templates/pptx/viewProps.xml");
const T_TABLE_STYLES: &str = include_str!("../templates/pptx/tableStyles.xml");
const T_DEFAULT_TEXT: &str = include_str!("../templates/pptx/defaultTextStyle.xml");

const NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT: &str = "application/vnd.openxmlformats-officedocument.presentationml.";

fn color_xml(c: &str) -> String {
    let hex = c.trim_start_matches('#').to_ascii_uppercase();
    // #rrggbbaa carries transparency.
    if hex.len() == 8
        && let (Some(rgb), Some(alpha)) = (hex.get(..6), hex.get(6..))
        && let Ok(a) = u8::from_str_radix(alpha, 16)
    {
        return format!(
            r#"<a:solidFill><a:srgbClr val="{}"><a:alpha val="{}"/></a:srgbClr></a:solidFill>"#,
            esc(rgb),
            (a as u32 * 100000) / 255
        );
    }
    format!(
        r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#,
        esc(&hex)
    )
}

const GEOMETRIES: [&str; 24] = [
    "rect",
    "roundRect",
    "ellipse",
    "triangle",
    "rtTriangle",
    "diamond",
    "pentagon",
    "hexagon",
    "octagon",
    "parallelogram",
    "trapezoid",
    "star5",
    "star6",
    "rightArrow",
    "leftArrow",
    "upArrow",
    "downArrow",
    "leftRightArrow",
    "chevron",
    "homePlate",
    "plus",
    "heart",
    "cloud",
    "line",
];

/// What a shape needs to know about the rest of the presentation.
struct ShapeCtx<'a> {
    /// Model id → id in the file (connector glue).
    spid: HashMap<u32, u32>,
    /// Title text of every slide (fallback text of slide zooms).
    titles: &'a [String],
}

/// `a:hlinkClick` for a shape's click action (adds the relationship).
fn link_xml(link: Option<&str>, rels: &mut Vec<(String, String, String, bool)>) -> String {
    let Some(link) = link.filter(|l| !l.is_empty()) else {
        return String::new();
    };
    let rid = format!("rId{}", rels.len() + 2);
    if let Some(i) = link
        .strip_prefix("slide:")
        .and_then(|v| v.parse::<usize>().ok())
    {
        rels.push((
            rid.clone(),
            format!("{REL}slide"),
            format!("slide{}.xml", i + 1),
            false,
        ));
        format!(r#"<a:hlinkClick r:id="{rid}" action="ppaction://hlinksldjump"/>"#)
    } else {
        rels.push((
            rid.clone(),
            format!("{REL}hyperlink"),
            link.to_string(),
            true,
        ));
        format!(r#"<a:hlinkClick r:id="{rid}"/>"#)
    }
}

fn shape_xml(
    s: &Shape,
    n: u32,
    rels: &mut Vec<(String, String, String, bool)>,
    pkg: &mut PackageWriter,
    charts: &mut usize,
    ctx: &ShapeCtx,
) -> String {
    if s.kind == "zoom" {
        // Slide zoom: a framed box with the slide's title that jumps to it.
        let i = s.zoom.unwrap_or(0);
        let title = ctx
            .titles
            .get(i as usize)
            .cloned()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("Folie {}", i + 1));
        let z = Shape {
            kind: "rect".into(),
            name: Some(format!("Folienzoom {}", i + 1)),
            link: Some(format!("slide:{i}")),
            zoom: None,
            fill: s.fill.clone().or(Some("#ffffff".into())),
            line: s.line.clone().or(Some("#7f7f7f".into())),
            line_width: if s.line_width > 0.0 {
                s.line_width
            } else {
                1.0
            },
            anchor: Some("middle".into()),
            paragraphs: vec![Para {
                align: Some("center".into()),
                runs: vec![Run {
                    text: title,
                    size: Some(18.0),
                    color: Some("#404040".into()),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..s.clone()
        };
        return shape_xml(&z, n, rels, pkg, charts, ctx);
    }
    if let (Some(sa), "smartart") = (&s.smartart, s.kind.as_str()) {
        // A group of the drawn shapes; the model travels in the extLst so
        // Ondura can edit it again (other apps see the shapes).
        let (bw, bh) = (
            if sa.base_w > 0.0 { sa.base_w } else { s.w },
            if sa.base_h > 0.0 { sa.base_h } else { s.h },
        );
        let meta = serde_json::to_string(&SmartArtMeta {
            layout: sa.layout.clone(),
            items: sa.items.clone(),
            color: sa.color.clone(),
        })
        .unwrap_or_default();
        let mut out = format!(
            r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="{n}" name="SmartArt {n}"><a:extLst><a:ext uri="{SMARTART_EXT}">{}</a:ext></a:extLst></p:cNvPr><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/><a:chOff x="0" y="0"/><a:chExt cx="{}" cy="{}"/></a:xfrm></p:grpSpPr>"#,
            esc(&meta),
            px_to_emu(s.x),
            px_to_emu(s.y),
            px_to_emu(s.w.max(1.0)),
            px_to_emu(s.h.max(1.0)),
            px_to_emu(bw.max(1.0)),
            px_to_emu(bh.max(1.0)),
        );
        for (j, child) in sa.shapes.iter().enumerate() {
            out.push_str(&shape_xml(
                child,
                100_000 + n * 1000 + j as u32,
                rels,
                pkg,
                charts,
                ctx,
            ));
        }
        out.push_str("</p:grpSp>");
        return out;
    }
    let xfrm = |tag: &str| {
        let mut attrs = String::new();
        if !is_zero(&s.rotation) {
            attrs.push_str(&format!(
                r#" rot="{}""#,
                (s.rotation * 60000.0).round() as i64
            ));
        }
        if s.flip_h {
            attrs.push_str(r#" flipH="1""#);
        }
        if s.flip_v {
            attrs.push_str(r#" flipV="1""#);
        }
        format!(
            r#"<{tag}{attrs}><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></{tag}>"#,
            px_to_emu(s.x),
            px_to_emu(s.y),
            px_to_emu(s.w.max(0.0)),
            px_to_emu(s.h.max(0.0))
        )
    };
    let line = match (&s.line, s.line_width) {
        (Some(c), w) => format!(
            r#"<a:ln w="{}">{}</a:ln>"#,
            ((if w > 0.0 { w } else { 0.75 }) * 12700.0).round() as i64,
            color_xml(c)
        ),
        _ => "<a:ln><a:noFill/></a:ln>".into(),
    };
    let name = esc(&s.name.clone().unwrap_or_else(|| {
        format!(
            "{} {n}",
            match s.kind.as_str() {
                "text" => "Textfeld",
                "image" => "Bild",
                "connector" | "elbowConnector" => "Verbinder",
                _ => "Form",
            }
        )
    }));
    let descr = match s.alt.as_deref() {
        Some(alt) if !alt.is_empty() => format!(r#" descr="{}""#, esc(alt)),
        _ => String::new(),
    };
    if matches!(s.kind.as_str(), "connector" | "elbowConnector") {
        let glue = |tag: &str, c: &Option<Connection>| {
            c.and_then(|c| {
                ctx.spid
                    .get(&c.shape)
                    .map(|id| format!(r#"<a:{tag} id="{id}" idx="{}"/>"#, c.site))
            })
            .unwrap_or_default()
        };
        let geom = if s.kind == "elbowConnector" {
            "bentConnector3"
        } else {
            "straightConnector1"
        };
        let ln = match &s.line {
            Some(c) => format!(
                r#"<a:ln w="{}">{}<a:tailEnd type="triangle"/></a:ln>"#,
                ((if s.line_width > 0.0 { s.line_width } else { 1.5 }) * 12700.0).round() as i64,
                color_xml(c)
            ),
            None => r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="404040"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>"#.into(),
        };
        return format!(
            r#"<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="{n}" name="{name}"/><p:cNvCxnSpPr>{}{}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr>{}<a:prstGeom prst="{geom}"><a:avLst/></a:prstGeom>{ln}</p:spPr></p:cxnSp>"#,
            glue("stCxn", &s.from),
            glue("endCxn", &s.to),
            xfrm("a:xfrm"),
        );
    }
    let hlink = link_xml(s.link.as_deref(), rels);
    let frame_xfrm = format!(
        r#"<p:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></p:xfrm>"#,
        px_to_emu(s.x),
        px_to_emu(s.y),
        px_to_emu(s.w.max(0.0)),
        px_to_emu(s.h.max(0.0))
    );
    if let (Some(t), "table") = (&s.table, s.kind.as_str()) {
        return format!(
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{n}" name="Tabelle {n}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>{frame_xfrm}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">{}</a:graphicData></a:graphic></p:graphicFrame>"#,
            table_xml(t)
        );
    }
    if let (Some(c), "chart") = (&s.chart, s.kind.as_str()) {
        *charts += 1;
        let k = *charts;
        // The chart's data as an embedded workbook, so PowerPoint can edit it.
        let mut c = c.clone();
        let workbook = chart_workbook(&mut c);
        let embed = format!("ppt/embeddings/Microsoft_Excel_Worksheet{k}.xlsx");
        if let Ok(bytes) = crate::xlsx::write(&workbook) {
            pkg.add_file(
                &embed,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                bytes,
            );
        }
        pkg.add(
            &format!("ppt/charts/chart{k}.xml"),
            Some("application/vnd.openxmlformats-officedocument.drawingml.chart+xml"),
            chart::write(&c, Some("rId1")),
        );
        pkg.add(
            &format!("ppt/charts/_rels/chart{k}.xml.rels"),
            None,
            package::rels_xml(&[(
                "rId1".into(),
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package"
                    .into(),
                format!("../embeddings/Microsoft_Excel_Worksheet{k}.xlsx"),
                false,
            )]),
        );
        let rid = format!("rId{}", rels.len() + 2);
        rels.push((
            rid.clone(),
            format!("{REL}chart"),
            format!("../charts/chart{k}.xml"),
            false,
        ));
        return format!(
            r#"<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="{n}" name="Diagramm {n}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>{frame_xfrm}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="{rid}"/></a:graphicData></a:graphic></p:graphicFrame>"#
        );
    }
    if s.kind == "image" {
        let Some((mime, data)) = s.src.as_deref().and_then(package::parse_data_url) else {
            return String::new();
        };
        let file = pkg.add_media("ppt/media", "image", &mime, data);
        let rid = format!("rId{}", rels.len() + 2);
        rels.push((
            rid.clone(),
            format!("{REL}image"),
            format!("../media/{file}"),
            false,
        ));
        // Audio and video: the file is linked (a:videoFile) and embedded (p14:media).
        let mut nv_pr = String::from("<p:nvPr/>");
        let mut click = String::new();
        if let (Some(kind), Some((mime, data))) = (
            s.media_kind.as_deref(),
            s.media.as_deref().and_then(package::parse_data_url),
        ) {
            let kind = if kind == "audio" { "audio" } else { "video" };
            let file = pkg.add_media("ppt/media", "media", &mime, data);
            let (link, embed) = (
                format!("rId{}", rels.len() + 2),
                format!("rId{}", rels.len() + 3),
            );
            rels.push((
                link.clone(),
                format!("{REL}{kind}"),
                format!("../media/{file}"),
                false,
            ));
            rels.push((
                embed.clone(),
                "http://schemas.microsoft.com/office/2007/relationships/media".into(),
                format!("../media/{file}"),
                false,
            ));
            nv_pr = format!(
                r#"<p:nvPr><a:{kind}File r:link="{link}"/><p:extLst><p:ext uri="{{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="{embed}"/></p:ext></p:extLst></p:nvPr>"#
            );
            click = r#"<a:hlinkClick r:id="" action="ppaction://media"/>"#.into();
        }
        let auto = if s.autoplay && s.media.is_some() {
            format!(r#"<a:extLst><a:ext uri="{AUTOPLAY_EXT}">1</a:ext></a:extLst>"#)
        } else {
            String::new()
        };
        return format!(
            r#"<p:pic><p:nvPicPr><p:cNvPr id="{n}" name="{name}"{descr}>{click}{hlink}{auto}</p:cNvPr><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>{nv_pr}</p:nvPicPr><p:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>{}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>{}</p:spPr></p:pic>"#,
            xfrm("a:xfrm"),
            if s.line.is_some() {
                line.clone()
            } else {
                String::new()
            }
        );
    }
    let text_box = s.kind == "text";
    let geom = if text_box {
        "rect"
    } else if GEOMETRIES.contains(&s.kind.as_str()) {
        s.kind.as_str()
    } else {
        "rect"
    };
    let fill = s
        .fill
        .as_deref()
        .map(color_xml)
        .unwrap_or_else(|| "<a:noFill/>".into());
    let shadow = if s.shadow { SHADOW_XML } else { "" };
    let footer_ph = match s.placeholder.as_deref() {
        Some("dt") => Some(r#"<p:nvPr><p:ph type="dt" sz="half" idx="10"/></p:nvPr>"#),
        Some("ftr") => Some(r#"<p:nvPr><p:ph type="ftr" sz="quarter" idx="11"/></p:nvPr>"#),
        Some("sldNum") => Some(r#"<p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr>"#),
        _ => None,
    };
    let anchor = match s.anchor.as_deref() {
        Some("middle") => "ctr",
        Some("bottom") => "b",
        _ => "t",
    };
    let mut body = format!(
        r#"<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="{anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>"#
    );
    if s.paragraphs.is_empty() {
        body.push_str(r#"<a:p><a:endParaRPr lang="de-DE"/></a:p>"#);
    }
    body.push_str(&paras_xml(&s.paragraphs));
    body.push_str("</p:txBody>");
    format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{n}" name="{name}"{descr}>{hlink}</p:cNvPr>{}{}</p:nvSpPr><p:spPr>{}<a:prstGeom prst="{geom}"><a:avLst/></a:prstGeom>{fill}{line}{shadow}</p:spPr>{body}</p:sp>"#,
        match footer_ph {
            Some(_) => r#"<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>"#,
            None if text_box => r#"<p:cNvSpPr txBox="1"/>"#,
            None => "<p:cNvSpPr/>",
        },
        // Footer placeholders (Kopf- und Fußzeile) refer to the layout's.
        footer_ph.unwrap_or("<p:nvPr/>"),
        xfrm("a:xfrm"),
    )
}

fn mix_hex(c: &str, amount: f64) -> String {
    // Lighten towards white.
    let v = u32::from_str_radix(c.trim_start_matches('#'), 16).unwrap_or(0x4472c4);
    let ch = |s: u32| ((s & 255) as f64 + (255.0 - (s & 255) as f64) * amount).round() as u32;
    format!("#{:02x}{:02x}{:02x}", ch(v >> 16), ch(v >> 8), ch(v))
}

/// Explicit cell colours for the header/banded look, so every application
/// shows the table the same way.
pub fn table_cell_fill(t: &Table, row: usize, cell: &TableCell) -> Option<String> {
    if cell.fill.is_some() {
        return cell.fill.clone();
    }
    let accent = t.color.clone().unwrap_or_else(|| "#4472c4".into());
    if t.header && row == 0 {
        return Some(accent);
    }
    if t.banded || t.header {
        let body_row = if t.header { row - 1 } else { row };
        return Some(if t.banded && body_row % 2 == 0 {
            mix_hex(&accent, 0.8)
        } else {
            mix_hex(&accent, 0.9)
        });
    }
    None
}

fn table_xml(t: &Table) -> String {
    let style = if t.header || t.banded {
        "<a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId>"
    } else {
        ""
    };
    let mut x = format!(
        r#"<a:tbl><a:tblPr{}{}>{style}</a:tblPr><a:tblGrid>"#,
        if t.header { r#" firstRow="1""# } else { "" },
        if t.banded { r#" bandRow="1""# } else { "" }
    );
    for c in &t.cols {
        x.push_str(&format!(r#"<a:gridCol w="{}"/>"#, px_to_emu(*c)));
    }
    x.push_str("</a:tblGrid>");
    for (ri, row) in t.rows.iter().enumerate() {
        x.push_str(&format!(r#"<a:tr h="{}">"#, px_to_emu(row.h)));
        for cell in &row.cells {
            x.push_str("<a:tc");
            if let Some(s) = cell.span {
                x.push_str(&format!(r#" gridSpan="{s}""#));
            }
            if let Some(s) = cell.row_span {
                x.push_str(&format!(r#" rowSpan="{s}""#));
            }
            if cell.merged {
                x.push_str(r#" hMerge="1""#);
            }
            x.push('>');
            let mut paras = cell.paragraphs.clone();
            if t.header && ri == 0 && cell.fill.is_none() {
                for r in paras.iter_mut().flat_map(|p| p.runs.iter_mut()) {
                    r.bold = true;
                    if r.color.is_none() {
                        r.color = Some("#ffffff".into());
                    }
                }
            }
            x.push_str(r#"<a:txBody><a:bodyPr/><a:lstStyle/>"#);
            if paras.is_empty() {
                x.push_str(r#"<a:p><a:endParaRPr lang="de-DE"/></a:p>"#);
            } else {
                x.push_str(&paras_xml(&paras));
            }
            x.push_str("</a:txBody>");
            let anchor = match cell.anchor.as_deref() {
                Some("middle") => r#" anchor="ctr""#,
                Some("bottom") => r#" anchor="b""#,
                _ => "",
            };
            x.push_str(&format!("<a:tcPr{anchor}>"));
            let border = |tag: &str| {
                format!(
                    r#"<a:{tag} w="12700"><a:solidFill><a:srgbClr val="{}"/></a:solidFill></a:{tag}>"#,
                    if t.header || t.banded {
                        "FFFFFF"
                    } else {
                        "A6A6A6"
                    }
                )
            };
            for tag in ["lnL", "lnR", "lnT", "lnB"] {
                x.push_str(&border(tag));
            }
            if let Some(f) = table_cell_fill(t, ri, cell) {
                x.push_str(&color_xml(&f));
            }
            x.push_str("</a:tcPr></a:tc>");
        }
        x.push_str("</a:tr>");
    }
    x.push_str("</a:tbl>");
    x
}

/// Workbook with the chart's data (categories in column A, one series per
/// column) and the chart's references pointed at it.
fn chart_workbook(c: &mut Chart) -> crate::xlsx::Workbook {
    use crate::xlsx::{Cell, Value, Workbook, cell_ref};
    let mut wb = Workbook::default();
    let sheet = &mut wb.sheets[0];
    let n = c
        .series
        .iter()
        .map(|s| s.values.len().max(s.categories.len()))
        .max()
        .unwrap_or(0);
    let cats: Vec<String> = c
        .series
        .iter()
        .map(|s| &s.categories)
        .find(|c| !c.is_empty())
        .cloned()
        .unwrap_or_default();
    for (i, cat) in cats.iter().enumerate() {
        let v = cat
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|_| c.kind == "scatter")
            .map(Value::Number)
            .unwrap_or_else(|| Value::Text(cat.clone()));
        sheet.cells.insert(
            cell_ref(i as u32 + 1, 0),
            Cell {
                v: Some(v),
                ..Default::default()
            },
        );
    }
    let name = sheet.name.clone();
    for (j, s) in c.series.iter_mut().enumerate() {
        let col = j as u32 + 1;
        let title = s.name.clone().unwrap_or_else(|| format!("Reihe {}", j + 1));
        sheet.cells.insert(
            cell_ref(0, col),
            Cell {
                v: Some(Value::Text(title.clone())),
                ..Default::default()
            },
        );
        for (i, v) in s.values.iter().enumerate() {
            if let Some(v) = v {
                sheet.cells.insert(
                    cell_ref(i as u32 + 1, col),
                    Cell {
                        v: Some(Value::Number(*v)),
                        ..Default::default()
                    },
                );
            }
        }
        let letter = crate::xlsx::col_name(col);
        s.name = Some(title);
        s.categories = cats.clone();
        s.name_ref = Some(format!("{name}!${letter}$1"));
        s.cat_ref = (!cats.is_empty()).then(|| format!("{name}!$A$2:$A${}", n + 1));
        s.val_ref = Some(format!("{name}!${letter}$2:${letter}${}", n + 1));
    }
    wb
}

fn transition_xml(t: &Transition) -> String {
    let dir = t
        .dir
        .as_deref()
        .filter(|d| matches!(*d, "l" | "r" | "u" | "d"))
        .unwrap_or("l");
    let effect = match t.kind.as_str() {
        "push" => format!(r#"<p:push dir="{dir}"/>"#),
        "wipe" => format!(r#"<p:wipe dir="{dir}"/>"#),
        "cover" => format!(r#"<p:cover dir="{dir}"/>"#),
        "split" => r#"<p:split orient="horz" dir="out"/>"#.to_string(),
        "zoom" => "<p:zoom/>".to_string(),
        "cut" => "<p:cut/>".to_string(),
        "none" | "morph" => String::new(),
        _ => "<p:fade/>".to_string(),
    };
    let adv = t
        .advance_after
        .map(|a| format!(r#" advTm="{a}""#))
        .unwrap_or_default();
    if t.kind == "none" {
        return format!("<p:transition{adv}/>");
    }
    if t.kind == "morph" {
        // PowerPoint 2019+; older versions fade.
        return format!(
            r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p159"><p:transition spd="slow" p14:dur="{0}"{adv}><p159:morph option="byObject"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="slow"{adv}><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>"#,
            t.duration
        );
    }
    let spd = if t.duration >= 1000 {
        "slow"
    } else if t.duration >= 700 {
        "med"
    } else {
        "fast"
    };
    format!(
        r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:transition spd="{spd}" p14:dur="{}"{adv}>{effect}</p:transition></mc:Choice><mc:Fallback><p:transition spd="{spd}"{adv}>{effect}</p:transition></mc:Fallback></mc:AlternateContent>"#,
        t.duration
    )
}

/// Main animation sequence (`p:timing`) for entrance effects. `spid` maps
/// shape ids to the ids written in the slide.
fn timing_xml(
    anims: &[Animation],
    spid: &HashMap<u32, u32>,
    text_shapes: &BTreeSet<u32>,
) -> String {
    let anims: Vec<&Animation> = anims
        .iter()
        .filter(|a| spid.contains_key(&a.shape))
        .collect();
    if anims.is_empty() {
        return String::new();
    }
    let mut id = 2u32;
    let mut next = || {
        id += 1;
        id
    };
    // Click groups → sub-groups started with/after previous.
    let mut clicks: Vec<Vec<Vec<&Animation>>> = Vec::new();
    for a in &anims {
        match a.trigger.as_str() {
            "with" if !clicks.is_empty() => clicks.last_mut().unwrap().last_mut().unwrap().push(a),
            "after" if !clicks.is_empty() => clicks.last_mut().unwrap().push(vec![a]),
            _ => clicks.push(vec![vec![a]]),
        }
    }
    let mut seq = String::new();
    for (ci, click) in clicks.iter().enumerate() {
        let outer = next();
        // A first group that starts with/after the previous effect plays when
        // the slide appears.
        let auto = ci == 0 && click[0][0].trigger != "click";
        seq.push_str(&format!(
            r#"<p:par><p:cTn id="{outer}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>{}</p:stCondLst><p:childTnLst>"#,
            if auto { r#"<p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond>"# } else { "" }
        ));
        let mut start = 0u32;
        for (gi, group) in click.iter().enumerate() {
            let gid = next();
            seq.push_str(&format!(r#"<p:par><p:cTn id="{gid}" fill="hold"><p:stCondLst><p:cond delay="{start}"/></p:stCondLst><p:childTnLst>"#));
            let mut longest = 0;
            for (ai, a) in group.iter().enumerate() {
                let sp = spid[&a.shape];
                let class = match a.class.as_str() {
                    "emph" => "emph",
                    "exit" => "exit",
                    "path" if a.path.is_some() => "path",
                    _ => "entr",
                };
                let (preset, sub) = match (class, a.effect.as_str()) {
                    // Custom path
                    ("path", _) => (0, 0),
                    ("emph", "grow") => (6, 0),
                    ("emph", "spin") => (8, 0),
                    ("emph", "teeter") => (32, 0),
                    ("emph", _) => (26, 0),
                    (_, "appear") => (1, 0),
                    (_, "fly" | "wipe") => (
                        if a.effect == "fly" { 2 } else { 22 },
                        match a.dir.as_deref() {
                            Some("t") => 1,
                            Some("r") => 2,
                            Some("l") => 8,
                            _ => 4,
                        },
                    ),
                    (_, "zoom") => (53, 16),
                    _ => (10, 0),
                };
                let node = match (gi, ai) {
                    (0, 0) => match a.trigger.as_str() {
                        "with" => "withEffect",
                        "after" => "afterEffect",
                        _ => "clickEffect",
                    },
                    (_, 0) => "afterEffect",
                    _ => "withEffect",
                };
                let dur = if a.effect == "appear" {
                    1
                } else {
                    a.duration.max(2)
                };
                longest = longest.max(a.delay.saturating_add(dur));
                let grp = if text_shapes.contains(&sp) {
                    r#" grpId="0""#
                } else {
                    ""
                };
                let eid = next();
                seq.push_str(&format!(
                    r#"<p:par><p:cTn id="{eid}" presetID="{preset}" presetClass="{class}" presetSubtype="{sub}" fill="hold"{grp} nodeType="{node}"><p:stCondLst><p:cond delay="{}"/></p:stCondLst><p:childTnLst>"#,
                    a.delay
                ));
                let tgt = format!(r#"<p:tgtEl><p:spTgt spid="{sp}"/></p:tgtEl>"#);
                let visibility = |val: &str, at: u32, id: u32| {
                    format!(
                        r#"<p:set><p:cBhvr><p:cTn id="{id}" dur="1" fill="hold"><p:stCondLst><p:cond delay="{at}"/></p:stCondLst></p:cTn>{tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="{val}"/></p:to></p:set>"#
                    )
                };
                if class == "entr" {
                    seq.push_str(&visibility("visible", 0, next()));
                }
                let anim = |attr: &str, from: &str, to: &str, id: u32| {
                    format!(
                        r#"<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="{id}" dur="{dur}" fill="hold"/>{tgt}<p:attrNameLst><p:attrName>{attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="{from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="{to}"/></p:val></p:tav></p:tavLst></p:anim>"#
                    )
                };
                let filter = |name: &str, id: u32| {
                    let tr = if class == "exit" { "out" } else { "in" };
                    format!(
                        r#"<p:animEffect transition="{tr}" filter="{name}"><p:cBhvr><p:cTn id="{id}" dur="{dur}"/>{tgt}</p:cBhvr></p:animEffect>"#
                    )
                };
                let exit = class == "exit";
                match (class, a.effect.as_str()) {
                    ("path", _) => seq.push_str(&format!(
                        r#"<p:animMotion origin="layout" path="{}" pathEditMode="relative" ptsTypes=""><p:cBhvr><p:cTn id="{}" dur="{dur}" fill="hold"/>{tgt}<p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr><p:rCtr x="0" y="0"/></p:animMotion>"#,
                        esc(a.path.as_deref().unwrap_or("M 0 0 E")),
                        next()
                    )),
                    ("emph", "spin") => seq.push_str(&format!(
                        r#"<p:animRot by="21600000"><p:cBhvr><p:cTn id="{}" dur="{dur}" fill="hold"/>{tgt}<p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>"#,
                        next()
                    )),
                    ("emph", "teeter") => {
                        // Four short swings back and forth.
                        let q = (dur / 4).max(1);
                        seq.push_str(&format!(
                            r#"<p:animRot by="300000"><p:cBhvr><p:cTn id="{}" dur="{q}" autoRev="1" repeatCount="2000" fill="hold"/>{tgt}<p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>"#,
                            next()
                        ));
                    }
                    ("emph", effect) => {
                        // Grow and pulse scale up and back (autoRev doubles the time).
                        let by = if effect == "grow" { 150000 } else { 110000 };
                        seq.push_str(&format!(
                            r#"<p:animScale><p:cBhvr><p:cTn id="{}" dur="{}" autoRev="1" fill="hold"/>{tgt}</p:cBhvr><p:by x="{by}" y="{by}"/></p:animScale>"#,
                            next(),
                            (dur / 2).max(1)
                        ));
                    }
                    (_, "appear") => {}
                    (_, "fly") => {
                        let (attr, off, at) = match a.dir.as_deref() {
                            Some("t") => ("ppt_y", "0-#ppt_h/2", "#ppt_y"),
                            Some("l") => ("ppt_x", "0-#ppt_w/2", "#ppt_x"),
                            Some("r") => ("ppt_x", "1+#ppt_w/2", "#ppt_x"),
                            _ => ("ppt_y", "1+#ppt_h/2", "#ppt_y"),
                        };
                        let (from, to) = if exit { (at, off) } else { (off, at) };
                        let other = if attr == "ppt_x" { ("ppt_y", "#ppt_y") } else { ("ppt_x", "#ppt_x") };
                        let (i1, i2) = (next(), next());
                        seq.push_str(&anim(other.0, other.1, other.1, i1));
                        seq.push_str(&anim(attr, from, to, i2));
                    }
                    (_, "wipe") => {
                        // Entrance wipes reveal from the side the shape comes from;
                        // exit wipes hide towards it.
                        let name = match (a.dir.as_deref(), exit) {
                            (Some("t"), false) | (Some("b") | None, true) => "wipe(down)",
                            (Some("l"), false) | (Some("r"), true) => "wipe(right)",
                            (Some("r"), false) | (Some("l"), true) => "wipe(left)",
                            _ => "wipe(up)",
                        };
                        seq.push_str(&filter(name, next()));
                    }
                    (_, "zoom") => {
                        seq.push_str(&filter("fade", next()));
                        let (i1, i2) = (next(), next());
                        let (w, h) = if exit { (("#ppt_w", "0"), ("#ppt_h", "0")) } else { (("0", "#ppt_w"), ("0", "#ppt_h")) };
                        seq.push_str(&anim("ppt_w", w.0, w.1, i1));
                        seq.push_str(&anim("ppt_h", h.0, h.1, i2));
                    }
                    _ => seq.push_str(&filter("fade", next())),
                }
                if exit {
                    seq.push_str(&visibility("hidden", dur.saturating_sub(1), next()));
                }
                seq.push_str("</p:childTnLst></p:cTn></p:par>");
            }
            seq.push_str("</p:childTnLst></p:cTn></p:par>");
            start = start.saturating_add(longest);
        }
        seq.push_str("</p:childTnLst></p:cTn></p:par>");
    }
    let bld: String = anims
        .iter()
        .map(|a| spid[&a.shape])
        .filter(|sp| text_shapes.contains(sp))
        .collect::<BTreeSet<_>>()
        .iter()
        .map(|sp| format!(r#"<p:bldP spid="{sp}" grpId="0" animBg="1"/>"#))
        .collect();
    format!(
        r#"<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>{seq}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst>{}</p:timing>"#,
        if bld.is_empty() {
            String::new()
        } else {
            format!("<p:bldLst>{bld}</p:bldLst>")
        }
    )
}

/// `a:p` elements of a text body.
/// Outer shadow of Formeffekte > Schatten (PowerPoint's "Offset: bottom right").
const SHADOW_XML: &str = r#"<a:effectLst><a:outerShdw blurRad="50800" dist="38100" dir="2700000" algn="tl" rotWithShape="0"><a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>"#;

fn paras_xml(paragraphs: &[Para]) -> String {
    let mut body = String::new();
    for p in paragraphs {
        body.push_str("<a:p><a:pPr");
        if p.level > 0 {
            body.push_str(&format!(r#" lvl="{}""#, p.level.min(8)));
        }
        let indent = 342900i64;
        if p.bullet.is_some() {
            body.push_str(&format!(
                r#" marL="{}" indent="-{indent}""#,
                indent + p.level as i64 * 457200
            ));
        } else if p.level > 0 {
            body.push_str(&format!(
                r#" marL="{}" indent="0""#,
                p.level as i64 * 457200
            ));
        }
        match p.align.as_deref() {
            Some("center") => body.push_str(r#" algn="ctr""#),
            Some("right") => body.push_str(r#" algn="r""#),
            Some("justify") => body.push_str(r#" algn="just""#),
            _ => body.push_str(r#" algn="l""#),
        }
        body.push('>');
        if let Some(ls) = p.line_spacing {
            body.push_str(&format!(
                r#"<a:lnSpc><a:spcPct val="{}"/></a:lnSpc>"#,
                (ls * 100000.0).round() as i64
            ));
        }
        match p.bullet.as_deref() {
            Some("#") => body.push_str(r#"<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>"#),
            Some(ch) => body.push_str(&format!(r#"<a:buFont typeface="Arial" panose="020B0604020202020204" pitchFamily="34" charset="0"/><a:buChar char="{}"/>"#, esc(ch))),
            None => body.push_str("<a:buNone/>"),
        }
        body.push_str("</a:pPr>");
        for r in &p.runs {
            for (i, line) in r.text.split('\n').enumerate() {
                let rpr = run_props(r);
                if i > 0 {
                    body.push_str(&format!("<a:br>{rpr}</a:br>"));
                }
                if line.is_empty() {
                    continue;
                }
                match r.field.as_deref() {
                    Some("slidenum") => body.push_str(&format!(
                        r#"<a:fld id="{{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}}" type="slidenum">{rpr}<a:t>{}</a:t></a:fld>"#,
                        esc(line)
                    )),
                    Some("datetime") => body.push_str(&format!(
                        r#"<a:fld id="{{D3A1E5F2-6C4B-4E1A-9A55-3C2E7B1D9F10}}" type="datetime1">{rpr}<a:t>{}</a:t></a:fld>"#,
                        esc(line)
                    )),
                    _ => body.push_str(&format!(r#"<a:r>{rpr}<a:t>{}</a:t></a:r>"#, esc(line))),
                }
            }
        }
        let end_size = p
            .size
            .or_else(|| p.runs.last().and_then(|r| r.size))
            .unwrap_or(18.0);
        body.push_str(&format!(
            r#"<a:endParaRPr lang="de-DE" sz="{}" dirty="0"/></a:p>"#,
            (end_size * 100.0).round() as i64
        ));
    }
    body
}

fn run_props(r: &Run) -> String {
    let mut s = String::from(r#"<a:rPr lang="de-DE""#);
    if let Some(sz) = r.size {
        s.push_str(&format!(r#" sz="{}""#, (sz * 100.0).round() as i64));
    }
    if r.bold {
        s.push_str(r#" b="1""#);
    }
    if r.italic {
        s.push_str(r#" i="1""#);
    }
    if r.underline {
        s.push_str(r#" u="sng""#);
    }
    if r.strike {
        s.push_str(r#" strike="sngStrike""#);
    }
    if let Some(sp) = r.spacing {
        s.push_str(&format!(r#" spc="{}""#, (sp * 100.0).round() as i64));
    }
    if let Some(b) = r.baseline {
        s.push_str(&format!(r#" baseline="{}""#, b * 1000));
    }
    s.push_str(r#" dirty="0">"#);
    if let Some(c) = &r.color {
        s.push_str(&color_xml(c));
    }
    if let Some(h) = &r.highlight {
        s.push_str(&format!(
            r#"<a:highlight><a:srgbClr val="{}"/></a:highlight>"#,
            esc(h.trim_start_matches('#'))
        ));
    }
    if let Some(f) = &r.font {
        s.push_str(&format!(
            r#"<a:latin typeface="{0}"/><a:cs typeface="{0}"/>"#,
            esc(f)
        ));
    }
    s.push_str("</a:rPr>");
    s
}

/// Serialise a presentation as .pptx.
pub fn write(p: &Presentation) -> Result<Vec<u8>> {
    let mut pkg = PackageWriter::new();
    let mut charts = 0usize;
    let mut pres_rels = vec![
        (
            "rId1".to_string(),
            format!("{REL}slideMaster"),
            "slideMasters/slideMaster1.xml".to_string(),
            false,
        ),
        (
            "rId2".to_string(),
            format!("{REL}notesMaster"),
            "notesMasters/notesMaster1.xml".to_string(),
            false,
        ),
        (
            "rId3".to_string(),
            format!("{REL}presProps"),
            "presProps.xml".to_string(),
            false,
        ),
        (
            "rId4".to_string(),
            format!("{REL}viewProps"),
            "viewProps.xml".to_string(),
            false,
        ),
        (
            "rId5".to_string(),
            format!("{REL}theme"),
            "theme/theme1.xml".to_string(),
            false,
        ),
        (
            "rId6".to_string(),
            format!("{REL}tableStyles"),
            "tableStyles.xml".to_string(),
            false,
        ),
    ];
    let mut sld_ids = String::new();
    let titles: Vec<String> = p
        .slides
        .iter()
        .map(|sl| {
            sl.shapes
                .iter()
                .find(|s| matches!(s.placeholder.as_deref(), Some("title" | "ctrTitle")))
                .map(|s| {
                    s.paragraphs
                        .iter()
                        .flat_map(|p| p.runs.iter().flat_map(|r| r.text.chars()))
                        .take(255)
                        .collect::<String>()
                })
                .unwrap_or_default()
        })
        .collect();
    let mut comment_authors = Once::default();
    let mut comment_last: Vec<u32> = Vec::new();
    for (i, slide) in p.slides.iter().enumerate() {
        let n = i + 1;
        let mut rels = vec![(
            "rId1".to_string(),
            format!("{REL}slideLayout"),
            "../slideLayouts/slideLayout1.xml".to_string(),
            false,
        )];
        let mut tree = String::from(
            r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>"#,
        );
        let spid: HashMap<u32, u32> = slide
            .shapes
            .iter()
            .enumerate()
            .map(|(k, s)| (s.id, k as u32 + 2))
            .collect();
        let ctx = ShapeCtx {
            spid: spid.clone(),
            titles: &titles,
        };
        let mut text_shapes = BTreeSet::new();
        for (k, s) in slide.shapes.iter().enumerate() {
            let n = k as u32 + 2;
            if !matches!(s.kind.as_str(), "image" | "table" | "chart") {
                text_shapes.insert(n);
            }
            tree.push_str(&shape_xml(s, n, &mut rels, &mut pkg, &mut charts, &ctx));
        }
        let extra = format!(
            "{}{}",
            slide
                .transition
                .as_ref()
                .map(transition_xml)
                .unwrap_or_default(),
            timing_xml(&slide.animations, &spid, &text_shapes)
        );
        let bg = if let Some(img) = slide
            .background_image
            .as_deref()
            .and_then(package::parse_data_url)
        {
            let file = pkg.add_media("ppt/media", "image", &img.0, img.1);
            let rid = format!("rId{}", rels.len() + 2);
            rels.push((
                rid.clone(),
                format!("{REL}image"),
                format!("../media/{file}"),
                false,
            ));
            format!(
                r#"<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="{rid}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>"#
            )
        } else if let Some(c) = &slide.background {
            format!(
                r#"<p:bg><p:bgPr>{}<a:effectLst/></p:bgPr></p:bg>"#,
                color_xml(c)
            )
        } else {
            String::new()
        };
        if !slide.notes.trim().is_empty() {
            let notes_rels = vec![
                (
                    "rId1".to_string(),
                    format!("{REL}notesMaster"),
                    "../notesMasters/notesMaster1.xml".to_string(),
                    false,
                ),
                (
                    "rId2".to_string(),
                    format!("{REL}slide"),
                    format!("../slides/slide{n}.xml"),
                    false,
                ),
            ];
            let paras: String = slide
                .notes
                .split('\n')
                .map(|l| {
                    if l.is_empty() {
                        r#"<a:p><a:endParaRPr lang="de-DE"/></a:p>"#.to_string()
                    } else {
                        format!(
                            r#"<a:p><a:r><a:rPr lang="de-DE" dirty="0"/><a:t>{}</a:t></a:r></a:p>"#,
                            esc(l)
                        )
                    }
                })
                .collect();
            pkg.add(
                &format!("ppt/notesSlides/notesSlide{n}.xml"),
                Some(&format!("{CT}notesSlide+xml")),
                format!(
                    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:notes {NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Folienbildplatzhalter 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notizenplatzhalter 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>{paras}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>"#
                ),
            );
            pkg.add(
                &format!("ppt/notesSlides/_rels/notesSlide{n}.xml.rels"),
                None,
                package::rels_xml(&notes_rels),
            );
            rels.push((
                format!("rId{}", rels.len() + 2),
                format!("{REL}notesSlide"),
                format!("../notesSlides/notesSlide{n}.xml"),
                false,
            ));
        }
        if !slide.comments.is_empty() {
            pkg.add(
                &format!("ppt/comments/comment{n}.xml"),
                Some(&format!("{CT}comments+xml")),
                comments_xml(slide, &mut comment_authors, &mut comment_last),
            );
            rels.push((
                format!("rId{}", rels.len() + 2),
                format!("{REL}comments"),
                format!("../comments/comment{n}.xml"),
                false,
            ));
        }
        pkg.add(
            &format!("ppt/slides/slide{n}.xml"),
            Some(&format!("{CT}slide+xml")),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld {NS}{}{}><p:cSld>{bg}<p:spTree>{tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>{extra}</p:sld>"#,
                if slide.hidden { r#" show="0""# } else { "" },
                if slide.hide_master {
                    r#" showMasterSp="0""#
                } else {
                    ""
                }
            ),
        );
        pkg.add(
            &format!("ppt/slides/_rels/slide{n}.xml.rels"),
            None,
            package::rels_xml(&rels),
        );
        let rid = format!("rId{}", 100 + n);
        sld_ids.push_str(&format!(r#"<p:sldId id="{}" r:id="{rid}"/>"#, 255 + n));
        pres_rels.push((
            rid,
            format!("{REL}slide"),
            format!("slides/slide{n}.xml"),
            false,
        ));
    }
    let (cx, cy) = (px_to_emu(p.width), px_to_emu(p.height));
    let ratio = p.width / p.height.max(1.0);
    let size_type = if (ratio - 16.0 / 9.0).abs() < 0.01 {
        ""
    } else if (ratio - 4.0 / 3.0).abs() < 0.01 {
        r#" type="screen4x3""#
    } else {
        r#" type="custom""#
    };
    if !comment_authors.list.is_empty() {
        let mut a = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst {NS}>"#
        );
        for (i, name) in comment_authors.list.iter().enumerate() {
            let initials: String = name
                .split_whitespace()
                .filter_map(|w| w.chars().next())
                .take(3)
                .collect();
            a.push_str(&format!(
                r#"<p:cmAuthor id="{i}" name="{}" initials="{}" lastIdx="{}" clrIdx="{}"/>"#,
                esc(name),
                esc(&initials),
                comment_last[i],
                i % 8
            ));
        }
        a.push_str("</p:cmAuthorLst>");
        pkg.add(
            "ppt/commentAuthors.xml",
            Some(&format!("{CT}commentAuthors+xml")),
            a,
        );
        pres_rels.push((
            "rIdCa".into(),
            format!("{REL}commentAuthors"),
            "commentAuthors.xml".into(),
            false,
        ));
    }
    // Sections (PowerPoint 2010 extension).
    let mut sections = String::new();
    let secs: Vec<&Section> = p
        .sections
        .iter()
        .filter(|s| s.start < p.slides.len())
        .collect();
    if !secs.is_empty() {
        sections.push_str(r#"<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">"#);
        // Slides before the first section belong to a default one.
        let mut bounds: Vec<(String, usize)> =
            secs.iter().map(|s| (s.name.clone(), s.start)).collect();
        if bounds[0].1 > 0 {
            bounds.insert(0, (ondura_i18n::tr!("Standardabschnitt"), 0));
        }
        for (k, (name, start)) in bounds.iter().enumerate() {
            let end = bounds.get(k + 1).map(|b| b.1).unwrap_or(p.slides.len());
            sections.push_str(&format!(
                r#"<p14:section name="{}" id="{{6F1E0C0A-0000-4E58-9000-{:012X}}}"><p14:sldIdLst>"#,
                esc(name),
                k + 1
            ));
            for i in *start..end {
                sections.push_str(&format!(r#"<p14:sldId id="{}"/>"#, 256 + i));
            }
            sections.push_str("</p14:sldIdLst></p14:section>");
        }
        sections.push_str("</p14:sectionLst></p:ext></p:extLst>");
    }
    pkg.add(
        "ppt/presentation.xml",
        Some(&format!("{CT}presentation.main+xml")),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation {NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst><p:sldIdLst>{sld_ids}</p:sldIdLst><p:sldSz cx="{cx}" cy="{cy}"{size_type}/><p:notesSz cx="6858000" cy="9144000"/>{T_DEFAULT_TEXT}{sections}</p:presentation>"#
        ),
    );
    pkg.add(
        "ppt/_rels/presentation.xml.rels",
        None,
        package::rels_xml(&pres_rels),
    );
    // Slide master: the template plus the presentation's master background
    // and shapes.
    let mut master_rels = vec![
        (
            "rId1".to_string(),
            format!("{REL}slideLayout"),
            "../slideLayouts/slideLayout1.xml".to_string(),
            false,
        ),
        (
            "rId2".to_string(),
            format!("{REL}theme"),
            "../theme/theme1.xml".to_string(),
            false,
        ),
    ];
    let mut master_xml = T_MASTER.to_string();
    if let Some(m) = &p.master {
        if let Some(c) = &m.background
            && let (Some(a), Some(b)) = (master_xml.find("<p:bg>"), master_xml.find("</p:bg>"))
        {
            master_xml.replace_range(
                a..b + 7,
                &format!(
                    r#"<p:bg><p:bgPr>{}<a:effectLst/></p:bgPr></p:bg>"#,
                    color_xml(c)
                ),
            );
        }
        let ctx = ShapeCtx {
            spid: m
                .shapes
                .iter()
                .enumerate()
                .map(|(k, s)| (s.id, 100 + k as u32))
                .collect(),
            titles: &titles,
        };
        let mut tree = String::new();
        for (k, s) in m.shapes.iter().enumerate() {
            tree.push_str(&shape_xml(
                s,
                100 + k as u32,
                &mut master_rels,
                &mut pkg,
                &mut charts,
                &ctx,
            ));
        }
        if let Some(at) = master_xml.find("</p:spTree>") {
            master_xml.insert_str(at, &tree);
        }
    }
    pkg.add(
        "ppt/slideMasters/slideMaster1.xml",
        Some(&format!("{CT}slideMaster+xml")),
        master_xml,
    );
    pkg.add(
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        None,
        package::rels_xml(&master_rels),
    );
    pkg.add(
        "ppt/slideLayouts/slideLayout1.xml",
        Some(&format!("{CT}slideLayout+xml")),
        T_LAYOUT,
    );
    pkg.add(
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        None,
        package::rels_xml(&[(
            "rId1".into(),
            format!("{REL}slideMaster"),
            "../slideMasters/slideMaster1.xml".into(),
            false,
        )]),
    );
    pkg.add(
        "ppt/notesMasters/notesMaster1.xml",
        Some(&format!("{CT}notesMaster+xml")),
        T_NOTES_MASTER,
    );
    pkg.add(
        "ppt/notesMasters/_rels/notesMaster1.xml.rels",
        None,
        package::rels_xml(&[(
            "rId1".into(),
            format!("{REL}theme"),
            "../theme/theme2.xml".into(),
            false,
        )]),
    );
    pkg.add(
        "ppt/theme/theme1.xml",
        Some("application/vnd.openxmlformats-officedocument.theme+xml"),
        T_THEME,
    );
    pkg.add(
        "ppt/theme/theme2.xml",
        Some("application/vnd.openxmlformats-officedocument.theme+xml"),
        T_THEME2,
    );
    pkg.add(
        "ppt/presProps.xml",
        Some(&format!("{CT}presProps+xml")),
        if p.loop_show {
            T_PRES_PROPS.replacen(
                "<p:extLst>",
                r#"<p:showPr loop="1" showNarration="1"/><p:extLst>"#,
                1,
            )
        } else {
            T_PRES_PROPS.to_string()
        },
    );
    pkg.add(
        "ppt/viewProps.xml",
        Some(&format!("{CT}viewProps+xml")),
        T_VIEW_PROPS,
    );
    pkg.add(
        "ppt/tableStyles.xml",
        Some(&format!("{CT}tableStyles+xml")),
        T_TABLE_STYLES,
    );
    pkg.add(
        "docProps/core.xml",
        Some("application/vnd.openxmlformats-package.core-properties+xml"),
        package::core_xml(&p.title, &p.author),
    );
    pkg.add(
        "_rels/.rels",
        None,
        package::rels_xml(&[
            (
                "rId1".into(),
                package::REL_OFFICE_DOCUMENT.into(),
                "ppt/presentation.xml".into(),
                false,
            ),
            (
                "rId2".into(),
                package::REL_CORE.into(),
                "docProps/core.xml".into(),
                false,
            ),
        ]),
    );
    pkg.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Boxes connected in a circle, twice or with themselves come once each.
    #[test]
    fn smartart_in_a_circle() {
        let model = |connections: &[(&str, &str)]| {
            let points: String = ["A", "B", "C"]
                .iter()
                .map(|id| {
                    format!(
                        r#"<pt modelId="{id}"><t><a:p><a:r><a:t>{id}</a:t></a:r></a:p></t></pt>"#
                    )
                })
                .collect();
            let lines: String = connections
                .iter()
                .enumerate()
                .map(|(i, (from, to))| {
                    format!(r#"<cxn srcId="{from}" destId="{to}" srcOrd="{i}"/>"#)
                })
                .collect();
            let xml = format!(
                r#"<dataModel xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><ptLst><pt modelId="D" type="doc"/>{points}</ptLst><cxnLst>{lines}</cxnLst></dataModel>"#
            );
            smartart_items(&crate::xml::parse(xml.as_bytes()).unwrap())
                .into_iter()
                .map(|i| (i.text, i.level))
                .collect::<Vec<_>>()
        };
        let items = |list: &[(&str, u8)]| -> Vec<(String, u8)> {
            list.iter().map(|(t, l)| (t.to_string(), *l)).collect()
        };
        assert_eq!(
            model(&[("D", "B"), ("D", "A"), ("A", "C")]),
            items(&[("B", 0), ("A", 0), ("C", 1)])
        );
        assert_eq!(
            model(&[
                ("D", "A"),
                ("A", "B"),
                ("B", "A"),
                ("B", "B"),
                ("B", "D"),
                ("A", "B"),
                ("B", "C"),
                ("C", "A")
            ]),
            items(&[("A", 0), ("B", 1), ("C", 2)])
        );
        assert!(model(&[("A", "B"), ("B", "A")]).is_empty());
    }
}
