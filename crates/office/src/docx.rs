//! WordprocessingML (.docx) ⇄ [`Document`] for Ondura Text.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

use serde::{Deserialize, Serialize};

use crate::package::{self, Package, PackageWriter, Rels};
use crate::plain;
use crate::units::{emu_to_px, mm_to_twips, px_to_emu, twips_to_mm};
use crate::xml::{Element, esc};
use crate::{Error, MAX_SPAN, Result};

// ---------------------------------------------------------------- model --

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    #[serde(default)]
    pub page: PageSetup,
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub header: Vec<Block>,
    #[serde(default)]
    pub footer: Vec<Block>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Body font and size (pt) of the "Normal" style.
    #[serde(default)]
    pub default_font: Option<String>,
    #[serde(default)]
    pub default_size: Option<f64>,
    /// Header/footer of the first page when `different_first` is set.
    #[serde(default)]
    pub different_first: bool,
    #[serde(default)]
    pub header_first: Vec<Block>,
    #[serde(default)]
    pub footer_first: Vec<Block>,
    #[serde(default)]
    pub comments: Vec<Comment>,
    /// Sources for citations and the bibliography.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
    /// Built-in paragraph styles whose look differs from Ondura's defaults.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub styles: Vec<StyleDef>,
    /// Page colour (`#rrggbb`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_border: Option<PageBorder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watermark: Option<Watermark>,
    /// Editing restrictions ("Bearbeitung einschränken").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<Protection>,
    /// Save as a template (.dotx).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub template: bool,
    /// Mirror margins: left/right become inside/outside on facing pages.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mirror_margins: bool,
    /// The gutter is at the top instead of the left (inside) edge.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gutter_at_top: bool,
    /// Different header/footer on even pages (`header_even`, `footer_even`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub different_odd_even: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub header_even: Vec<Block>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub footer_even: Vec<Block>,
    /// Automatic hyphenation.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hyphenation: bool,
    /// Two pages per sheet: every page is half of the paper (`w:printTwoOnOne`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub two_on_one: bool,
    /// Book fold: the pages are printed as a booklet, two per side of a
    /// landscape sheet (`w:bookFoldPrinting`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub book_fold: bool,
    /// Sheets per booklet with book fold (`w:bookFoldPrintingSheets`);
    /// 0 = all pages in one booklet.
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub book_fold_sheets: u32,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// Border around every page.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageBorder {
    /// `single`, `double`, `dotted`, `dashed` or `thick`.
    pub style: String,
    /// `#rrggbb`
    pub color: String,
    /// Line width in points.
    pub width_pt: f64,
}

/// Text watermark behind the text of every page ("ENTWURF").
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Watermark {
    pub text: String,
    /// `#rrggbb`
    pub color: String,
    /// Diagonal (otherwise horizontal).
    #[serde(default = "yes")]
    pub diagonal: bool,
}

fn yes() -> bool {
    true
}

/// Editing restriction stored in the settings (`w:documentProtection`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Protection {
    /// `readOnly`, `comments`, `trackedChanges` or `forms`.
    pub edit: String,
    /// Password to set; the hash is computed when saving.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// Base64 SHA-512 hash and salt of the password (empty = no password).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub hash: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub salt: String,
    pub spin_count: u32,
}

impl Protection {
    /// Password hash of `w:documentProtection` (ISO/IEC 29500 with
    /// `w:algorithmName="SHA-512"`): H0 = H(salt + password), Hn = H(Hn-1 + n).
    pub fn hash_password(password: &str, salt: &[u8], spin: u32) -> Vec<u8> {
        use sha2::{Digest, Sha512};
        let pw: Vec<u8> = password.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let mut h = Sha512::new()
            .chain_update(salt)
            .chain_update(&pw)
            .finalize()
            .to_vec();
        for i in 0..spin {
            h = Sha512::new()
                .chain_update(&h)
                .chain_update(i.to_le_bytes())
                .finalize()
                .to_vec();
        }
        h
    }

    /// `true` if `password` lifts the restriction (always without a password).
    pub fn check(&self, password: &str) -> bool {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        if self.hash.is_empty() {
            return true;
        }
        if self.spin_count > crate::crypto::MAX_SPIN {
            return false;
        }
        let Ok(salt) = b64.decode(&self.salt) else {
            return false;
        };
        b64.encode(Self::hash_password(password, &salt, self.spin_count.max(1))) == self.hash
    }
}

/// Look of a built-in paragraph style ("Formatvorlage ändern"); unset
/// fields keep the default.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StyleDef {
    /// `normal`, `heading1`…`heading6`, `title`, `subtitle`, `quote` or `caption`.
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// Points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    /// `#rrggbb`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    /// Points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_before: Option<f64>,
    /// Points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_after: Option<f64>,
    /// `left`, `center`, `right` or `justify`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
}

/// Built-in paragraph style as written to `styles.xml`.
#[derive(Clone)]
struct StyleSpec {
    id: &'static str,
    word_id: &'static str,
    name: &'static str,
    ui_priority: Option<u32>,
    outline: Option<u8>,
    keep: bool,
    before: Option<f64>,
    after: Option<f64>,
    /// Single line spacing (`w:line="240"`).
    single: bool,
    contextual: bool,
    indent: Option<(u32, u32)>,
    align: Option<String>,
    font: Option<String>,
    bold: bool,
    italic: bool,
    color: Option<String>,
    char_spacing: Option<i32>,
    kern: Option<u32>,
    size: Option<f64>,
}

impl StyleSpec {
    fn base(id: &'static str, word_id: &'static str, name: &'static str) -> Self {
        Self {
            id,
            word_id,
            name,
            ui_priority: None,
            outline: None,
            keep: false,
            before: None,
            after: None,
            single: false,
            contextual: false,
            indent: None,
            align: None,
            font: None,
            bold: false,
            italic: false,
            color: None,
            char_spacing: None,
            kern: None,
            size: None,
        }
    }

    fn apply(&mut self, d: &StyleDef) {
        if d.font.is_some() {
            self.font = d.font.clone();
        }
        if d.size.is_some() {
            self.size = d.size;
        }
        if d.color.is_some() {
            self.color = d
                .color
                .as_ref()
                .map(|c| c.trim_start_matches('#').to_ascii_uppercase());
        }
        if let Some(b) = d.bold {
            self.bold = b;
        }
        if let Some(i) = d.italic {
            self.italic = i;
        }
        if d.space_before.is_some() {
            self.before = d.space_before;
        }
        if d.space_after.is_some() {
            self.after = d.space_after;
        }
        if d.align.is_some() {
            self.align = d.align.clone();
        }
    }

    fn xml(&self) -> String {
        let normal = self.id == "normal";
        let mut s = format!(
            r#"<w:style w:type="paragraph"{} w:styleId="{}"><w:name w:val="{}"/>"#,
            if normal { r#" w:default="1""# } else { "" },
            self.word_id,
            self.name
        );
        if !normal {
            s.push_str(r#"<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>"#);
        }
        if let Some(u) = self.ui_priority {
            s.push_str(&format!(r#"<w:uiPriority w:val="{u}"/>"#));
        }
        s.push_str("<w:qFormat/>");
        let mut ppr = String::new();
        if self.keep {
            ppr.push_str("<w:keepNext/><w:keepLines/>");
        }
        if self.before.is_some() || self.after.is_some() || self.single {
            ppr.push_str("<w:spacing");
            if let Some(b) = self.before {
                ppr.push_str(&format!(r#" w:before="{}""#, (b * 20.0).round() as i64));
            }
            if let Some(a) = self.after {
                ppr.push_str(&format!(r#" w:after="{}""#, (a * 20.0).round() as i64));
            }
            if self.single {
                ppr.push_str(r#" w:line="240" w:lineRule="auto""#);
            }
            ppr.push_str("/>");
        }
        if let Some((l, r)) = self.indent {
            ppr.push_str(&format!(r#"<w:ind w:left="{l}" w:right="{r}"/>"#));
        }
        if self.contextual {
            ppr.push_str("<w:contextualSpacing/>");
        }
        if let Some(a) = &self.align {
            let jc = match a.as_str() {
                "center" => "center",
                "right" => "right",
                "justify" => "both",
                _ => "left",
            };
            ppr.push_str(&format!(r#"<w:jc w:val="{jc}"/>"#));
        }
        if let Some(o) = self.outline {
            ppr.push_str(&format!(r#"<w:outlineLvl w:val="{o}"/>"#));
        }
        if !ppr.is_empty() {
            s.push_str(&format!("<w:pPr>{ppr}</w:pPr>"));
        }
        let mut rpr = String::new();
        if let Some(f) = &self.font {
            let f = esc(f);
            rpr.push_str(&format!(
                r#"<w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:eastAsia="{f}" w:cs="{f}"/>"#
            ));
        }
        if self.bold {
            rpr.push_str("<w:b/><w:bCs/>");
        }
        if self.italic {
            rpr.push_str("<w:i/><w:iCs/>");
        }
        if let Some(c) = &self.color {
            rpr.push_str(&format!(r#"<w:color w:val="{}"/>"#, esc(c)));
        }
        if let Some(c) = self.char_spacing {
            rpr.push_str(&format!(r#"<w:spacing w:val="{c}"/>"#));
        }
        if let Some(k) = self.kern {
            rpr.push_str(&format!(r#"<w:kern w:val="{k}"/>"#));
        }
        if let Some(sz) = self.size {
            let v = (sz * 2.0).round() as i64;
            rpr.push_str(&format!(r#"<w:sz w:val="{v}"/><w:szCs w:val="{v}"/>"#));
        }
        if !rpr.is_empty() {
            s.push_str(&format!("<w:rPr>{rpr}</w:rPr>"));
        }
        s.push_str("</w:style>");
        s
    }
}

/// Ondura's built-in paragraph styles.
fn style_specs() -> Vec<StyleSpec> {
    let mut out = vec![StyleSpec::base("normal", "Normal", "Normal")];
    for (level, size, before) in [
        (1u8, 20.0, 18.0),
        (2, 16.0, 8.0),
        (3, 14.0, 8.0),
        (4, 12.0, 4.0),
        (5, 11.0, 4.0),
        (6, 11.0, 4.0),
    ] {
        const IDS: [(&str, &str, &str); 6] = [
            ("heading1", "Heading1", "heading 1"),
            ("heading2", "Heading2", "heading 2"),
            ("heading3", "Heading3", "heading 3"),
            ("heading4", "Heading4", "heading 4"),
            ("heading5", "Heading5", "heading 5"),
            ("heading6", "Heading6", "heading 6"),
        ];
        let (id, word_id, name) = IDS[level as usize - 1];
        let mut h = StyleSpec::base(id, word_id, name);
        h.ui_priority = Some(9);
        h.outline = Some(level - 1);
        h.keep = true;
        h.before = Some(before);
        h.after = Some(4.0);
        h.bold = true;
        h.color = Some("1F3864".into());
        h.size = Some(size);
        out.push(h);
    }
    let mut t = StyleSpec::base("title", "Title", "Title");
    t.after = Some(4.0);
    t.single = true;
    t.contextual = true;
    t.char_spacing = Some(-10);
    t.kern = Some(28);
    t.size = Some(28.0);
    out.push(t);
    let mut st = StyleSpec::base("subtitle", "Subtitle", "Subtitle");
    st.color = Some("595959".into());
    st.char_spacing = Some(15);
    st.size = Some(15.0);
    out.push(st);
    let mut q = StyleSpec::base("quote", "Quote", "Quote");
    q.before = Some(8.0);
    q.indent = Some((864, 864));
    q.align = Some("center".into());
    q.italic = true;
    q.color = Some("404040".into());
    out.push(q);
    let mut c = StyleSpec::base("caption", "Caption", "caption");
    c.ui_priority = Some(35);
    c.after = Some(10.0);
    c.single = true;
    c.italic = true;
    c.color = Some("44546A".into());
    c.size = Some(9.0);
    out.push(c);
    out
}

/// Differences of a style (its `basedOn` chain, nearest first) from the
/// built-in style `spec`. `size` is the document's default size.
fn style_def_from(
    spec: &StyleSpec,
    chain: &[&Element],
    font: Option<String>,
    size: f64,
) -> Option<StyleDef> {
    let rpr = |name: &str| {
        chain
            .iter()
            .find_map(|s| s.child("w:rPr").and_then(|r| r.child(name)))
    };
    let ppr = |name: &str| {
        chain
            .iter()
            .find_map(|s| s.child("w:pPr").and_then(|r| r.child(name)))
    };
    let spacing = |attr: &str| {
        chain
            .iter()
            .find_map(|s| s.child("w:pPr")?.child("w:spacing")?.attr(attr))
            .and_then(plain::measure)
            .map(|v| v / 20.0)
    };
    let mut d = StyleDef {
        id: spec.id.into(),
        ..Default::default()
    };
    if let Some(f) = font.filter(|f| Some(f) != spec.font.as_ref()) {
        d.font = Some(f);
    }
    let sz = rpr("w:sz")
        .and_then(|e| e.attr("w:val"))
        .and_then(plain::measure)
        .map(|v| v / 2.0)
        .unwrap_or(size);
    if sz != spec.size.unwrap_or(size) {
        d.size = Some(sz);
    }
    let color = rpr("w:color")
        .and_then(|c| c.attr("w:val"))
        .and_then(plain::color);
    if color != spec.color.as_deref().and_then(plain::color) {
        d.color = Some(color.unwrap_or_else(|| "#000000".into()));
    }
    let b = on(rpr("w:b")).unwrap_or(false);
    if b != spec.bold {
        d.bold = Some(b);
    }
    let i = on(rpr("w:i")).unwrap_or(false);
    if i != spec.italic {
        d.italic = Some(i);
    }
    let before = spacing("w:before").unwrap_or(0.0);
    if before != spec.before.unwrap_or(0.0) {
        d.space_before = Some(before);
    }
    if let Some(after) = spacing("w:after")
        && after != spec.after.unwrap_or(8.0)
    {
        d.space_after = Some(after);
    }
    let align = match ppr("w:jc").and_then(|e| e.attr("w:val")) {
        Some("center") => "center",
        Some("right" | "end") => "right",
        Some("both" | "distribute") => "justify",
        _ => "left",
    };
    if align != spec.align.as_deref().unwrap_or("left") {
        d.align = Some(align.into());
    }
    let changed = d.font.is_some()
        || d.size.is_some()
        || d.color.is_some()
        || d.bold.is_some()
        || d.italic.is_some()
        || d.space_before.is_some()
        || d.space_after.is_some()
        || d.align.is_some();
    changed.then_some(d)
}

/// A comment; the commented text carries `Marks::comment` with its id.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: u32,
    /// A reply: the comment it answers. Replies have no range in the text
    /// (in .docx they get the range of the comment they answer).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<u32>,
    /// The thread is resolved.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    #[serde(default)]
    pub author: String,
    /// ISO 8601.
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub text: String,
}

/// Author and time of a tracked insertion or deletion.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub date: String,
}

impl Revision {
    /// Both stand with every piece of text of the change; Word's authors end
    /// at 255 characters.
    pub(crate) fn new(author: &str, date: &str) -> Self {
        Self {
            author: plain::short(author, 255),
            date: plain::short(date, 40),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TocEntry {
    pub level: u8,
    pub text: String,
    #[serde(default)]
    pub page: u32,
}

impl Default for Document {
    fn default() -> Self {
        Self {
            page: PageSetup::default(),
            blocks: vec![Block::Paragraph(Paragraph::default())],
            header: Vec::new(),
            footer: Vec::new(),
            title: String::new(),
            author: String::new(),
            default_font: None,
            default_size: None,
            different_first: false,
            header_first: Vec::new(),
            footer_first: Vec::new(),
            comments: Vec::new(),
            sources: Vec::new(),
            styles: Vec::new(),
            page_color: None,
            page_border: None,
            watermark: None,
            protection: None,
            template: false,
            mirror_margins: false,
            gutter_at_top: false,
            different_odd_even: false,
            header_even: Vec::new(),
            footer_even: Vec::new(),
            hyphenation: false,
            two_on_one: false,
            book_fold: false,
            book_fold_sheets: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageSetup {
    pub width_mm: f64,
    pub height_mm: f64,
    pub margin_top_mm: f64,
    pub margin_bottom_mm: f64,
    pub margin_left_mm: f64,
    pub margin_right_mm: f64,
    /// Distance of header/footer from the page edge.
    #[serde(default = "default_hf")]
    pub header_mm: f64,
    #[serde(default = "default_hf")]
    pub footer_mm: f64,
    /// Extra margin for binding (added on the left/inside or at the top).
    #[serde(default, skip_serializing_if = "is_zero")]
    pub gutter_mm: f64,
    /// Vertical alignment of the text on the page: `center`, `both`
    /// (justified) or `bottom`; `None` = top.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_numbers: Option<LineNumbers>,
    /// How the section starts: `continuous`, `evenPage`, `oddPage`,
    /// `nextColumn`; `None` = on the next page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    /// Different first page in this section (`w:titlePg`); `None` = as the
    /// document (`Document::different_first`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_page: Option<bool>,
    /// Headers and footers of this section; `None` = linked to the section
    /// before (the first section's are the document's).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<Vec<Block>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer: Option<Vec<Block>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_first: Option<Vec<Block>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer_first: Option<Vec<Block>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_even: Option<Vec<Block>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer_even: Option<Vec<Block>>,
}

impl PageSetup {
    /// The section's own header/footer parts as (kind, which, blocks).
    pub fn own_headers(&self) -> [(&'static str, &'static str, Option<&Vec<Block>>); 6] {
        [
            ("header", "default", self.header.as_ref()),
            ("footer", "default", self.footer.as_ref()),
            ("header", "first", self.header_first.as_ref()),
            ("footer", "first", self.footer_first.as_ref()),
            ("header", "even", self.header_even.as_ref()),
            ("footer", "even", self.footer_even.as_ref()),
        ]
    }

    /// Takes the own header/footer parts out (they move to the document).
    fn take_headers(&mut self) -> [Option<Vec<Block>>; 6] {
        [
            self.header.take(),
            self.footer.take(),
            self.header_first.take(),
            self.footer_first.take(),
            self.header_even.take(),
            self.footer_even.take(),
        ]
    }

    /// A page that can be laid out, whatever the file says: Word ends at 56 cm
    /// and LibreOffice at 3 m, and the margins leave a centimetre for the text.
    pub(crate) fn bounded(mut self) -> Self {
        self.width_mm = self.width_mm.clamp(20.0, 3000.0);
        self.height_mm = self.height_mm.clamp(20.0, 3000.0);
        let mut room = self.width_mm - 10.0;
        for m in [
            &mut self.margin_left_mm,
            &mut self.margin_right_mm,
            &mut self.gutter_mm,
        ] {
            *m = m.clamp(0.0, room);
            room -= *m;
        }
        let mut room = self.height_mm - 10.0;
        for m in [&mut self.margin_top_mm, &mut self.margin_bottom_mm] {
            *m = m.clamp(0.0, room);
            room -= *m;
        }
        self.header_mm = self.header_mm.clamp(0.0, self.height_mm);
        self.footer_mm = self.footer_mm.clamp(0.0, self.height_mm);
        self
    }
}

/// Line numbering of a section (`w:lnNumType`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineNumbers {
    /// Number shown on every n-th line.
    #[serde(default = "one_u32")]
    pub count_by: u32,
    #[serde(default = "one_u32")]
    pub start: u32,
    /// Distance from the text; `None` = automatic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance_mm: Option<f64>,
    /// `newPage`, `newSection` or `continuous`.
    #[serde(default = "restart_page")]
    pub restart: String,
}

fn one_u32() -> u32 {
    1
}

fn restart_page() -> String {
    "newPage".into()
}

fn default_hf() -> f64 {
    12.5
}

impl Default for PageSetup {
    /// DIN A4 portrait with the margins of a new German Word document.
    fn default() -> Self {
        Self {
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 25.0,
            margin_bottom_mm: 20.0,
            margin_left_mm: 25.0,
            margin_right_mm: 20.0,
            header_mm: 12.5,
            footer_mm: 12.5,
            gutter_mm: 0.0,
            v_align: None,
            line_numbers: None,
            start: None,
            title_page: None,
            header: None,
            footer: None,
            header_first: None,
            footer_first: None,
            header_even: None,
            footer_even: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Block {
    Paragraph(Paragraph),
    Table(Table),
    PageBreak,
    /// End of a section; `page` is the page setup of the section that ends
    /// here (the last section uses [`Document::page`]). The next section
    /// starts on a new page.
    SectionBreak {
        page: PageSetup,
    },
    /// Table of contents (a TOC field); entries are filled in by the app.
    /// With `caption` it is a table of figures for that caption label.
    Toc {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default)]
        entries: Vec<TocEntry>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
    },
    /// Alphabetical index (INDEX field) built from `xe` fields.
    Index {
        #[serde(default)]
        entries: Vec<IndexEntry>,
    },
    /// Bibliography (BIBLIOGRAPHY field) of the cited sources.
    Bibliography {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default)]
        entries: Vec<String>,
    },
    /// Text in columns (a continuous section with several columns).
    Columns {
        count: u32,
        /// Space between the columns.
        #[serde(default = "default_column_gap")]
        gap_mm: f64,
        /// Line between the columns.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        line: bool,
        #[serde(default)]
        blocks: Vec<Block>,
    },
}

fn default_column_gap() -> f64 {
    12.5
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct IndexEntry {
    pub term: String,
    /// Page numbers as shown, e.g. `3, 7`.
    pub pages: String,
}

/// A source for citations (Quellen verwalten).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Source {
    /// Tag used by `cite` fields.
    pub tag: String,
    /// `book`, `article`, `web`, `report`.
    pub kind: String,
    /// Authors as "Last, First; Last, First".
    pub author: String,
    pub title: String,
    pub year: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub publisher: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub city: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub journal: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub pages: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Paragraph {
    /// `heading1`…`heading6`, `title`, `subtitle`, `quote`, `code`; `None` = Normal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    /// `center`, `right` or `justify`; `None` = left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<ListRef>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub indent_mm: f64,
    /// First-line indent; negative for a hanging indent.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub first_line_mm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_before_pt: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub space_after_pt: Option<f64>,
    /// Line spacing as a multiple (1.0 = single).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
    /// Drop cap over this many lines.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_cap: Option<u8>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub right_indent_mm: f64,
    /// Line numbers are not shown or counted for this paragraph.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub suppress_line_numbers: bool,
    /// Paragraph border: `box`, `top`, `bottom` or `topBottom`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub border: Option<String>,
    #[serde(default)]
    pub content: Vec<Inline>,
}

fn inline_wrap() -> String {
    "inline".into()
}

fn is_zero(v: &f64) -> bool {
    v.abs() < 0.01
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListRef {
    pub ordered: bool,
    pub level: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Inline {
    Text {
        text: String,
        #[serde(default, skip_serializing_if = "Marks::is_plain")]
        marks: Marks,
    },
    Break,
    /// Text continues in the next column.
    ColumnBreak,
    Tab,
    Image {
        /// `data:` URL.
        src: String,
        width: f64,
        height: f64,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        alt: String,
    },
    /// Field: `page`, `pages`, `date`, `author`, `title`, `filename`,
    /// `seq <name>` (caption numbers), `ref <bookmark>` (cross-reference),
    /// `merge <column>` (mail merge), `xe <term>` (index entry, not shown),
    /// `cite <source>` (citation). `result` is the last shown text.
    Field {
        field: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        result: String,
    },
    /// Start or end of a bookmark (target of cross-references).
    Bookmark {
        name: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        end: bool,
    },
    /// Content control (form field) with its shown text: `text`,
    /// `checkbox`, `dropdown` or `date`.
    Control {
        kind: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        title: String,
        #[serde(default)]
        value: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        checked: bool,
        /// Choices of a drop-down list.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        items: Vec<String>,
        /// Date format in Word notation (`dd.MM.yyyy`).
        #[serde(default, skip_serializing_if = "String::is_empty")]
        format: String,
        /// `value` is the placeholder text, not an entry.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        placeholder: bool,
        #[serde(default, skip_serializing_if = "Marks::is_plain")]
        marks: Marks,
    },
    /// Formula as Office Math (OMML `m:oMath` element, written as is).
    Math {
        omml: String,
        /// Shown as its own centred line (`m:oMathPara`).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        display: bool,
    },
    /// Shape or text box (DrawingML word processing shape).
    Shape {
        /// `rect`, `roundRect`, `ellipse`, `triangle`, `rightArrow`, `star5`, `line` or `textBox`.
        kind: String,
        width_mm: f64,
        height_mm: f64,
        /// `#rrggbb`; `None` = no fill.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fill: Option<String>,
        /// Outline colour; `None` = no outline.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        line: Option<String>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        text: String,
        /// `inline`, `left` or `right` (floating, text flows around it).
        #[serde(default = "inline_wrap")]
        wrap: String,
    },
    /// Footnote reference with the note's text (paragraphs separated by `\n`).
    Footnote {
        text: String,
        /// Endnote (collected at the end of the document) instead of a footnote.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        endnote: bool,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Marks {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub superscript: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub subscript: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    /// `#rrggbb`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub highlight: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Id of the comment anchored on this text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<u32>,
    /// Tracked insertion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ins: Option<Revision>,
    /// Tracked deletion (the text is still shown, struck through).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub del: Option<Revision>,
}

impl Marks {
    pub fn is_plain(&self) -> bool {
        *self == Marks::default()
    }

    /// Bytes of the texts that go with every piece of marked text.
    pub(crate) fn weight(&self) -> usize {
        let revisions = [&self.ins, &self.del].into_iter().flatten();
        let revisions: usize = revisions.map(|r| r.author.len() + r.date.len()).sum();
        self.link.as_ref().map_or(0, String::len) + revisions
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    #[serde(default)]
    pub columns_mm: Vec<f64>,
    pub rows: Vec<Row>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub header: bool,
    pub cells: Vec<Cell>,
    /// Exact row height (labels); unset = automatic.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_mm: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    #[serde(default = "one")]
    pub col_span: u32,
    #[serde(default = "one")]
    pub row_span: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    pub blocks: Vec<Block>,
}

fn one() -> u32 {
    1
}

/// Result of [`read`]: the document and what could not be imported.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    pub document: Document,
    pub warnings: Vec<String>,
}

// --------------------------------------------------------------- reading --

/// Longest name of a style that others can refer to, in bytes; Word's end at
/// 253 characters.
const MAX_STYLE_ID: usize = 1000;

/// Comments whose range is open, by id.
#[derive(Default)]
pub(crate) struct OpenComments {
    open: Vec<u32>,
    /// Closed, but still in `open` below others.
    closed: HashSet<u32>,
}

impl OpenComments {
    pub fn start(&mut self, id: u32) {
        self.closed.remove(&id);
        self.open.push(id);
    }

    pub fn end(&mut self, id: u32) {
        self.closed.insert(id);
        while self.open.last().is_some_and(|c| self.closed.contains(c)) {
            self.open.pop();
        }
    }

    /// The one that was opened last.
    pub fn current(&self) -> Option<u32> {
        self.open.last().copied()
    }
}

/// The comment of a text run.
fn comment_of(run: &Inline) -> Option<u32> {
    match run {
        Inline::Text { marks, .. } => marks.comment,
        _ => None,
    }
}

/// Comment ranges of a document that is being written: each one starts before
/// the comment's first text run and ends behind its last one, also when the
/// range of another comment lies inside.
#[derive(Default)]
pub(crate) struct CommentRanges {
    /// Text runs of each comment that are still to come.
    left: HashMap<u32, usize>,
    open: HashSet<u32>,
    replies: HashMap<u32, Vec<u32>>,
}

impl CommentRanges {
    pub fn of(doc: &Document) -> Self {
        fn count(blocks: &[Block], left: &mut HashMap<u32, usize>) {
            for b in blocks {
                match b {
                    Block::Paragraph(p) => {
                        for id in p.content.iter().filter_map(comment_of) {
                            *left.entry(id).or_default() += 1;
                        }
                    }
                    Block::Table(t) => {
                        for c in t.rows.iter().flat_map(|r| &r.cells) {
                            count(&c.blocks, left);
                        }
                    }
                    Block::Columns { blocks, .. } => count(blocks, left),
                    _ => {}
                }
            }
        }
        let mut ranges = Self::default();
        count(&doc.blocks, &mut ranges.left);
        for c in &doc.comments {
            if let Some(p) = c.parent.filter(|p| *p != c.id) {
                ranges.replies.entry(p).or_default().push(c.id);
            }
        }
        ranges
    }

    /// The comment and its replies, if its range starts with this text run.
    pub fn start(&mut self, run: &Inline) -> Vec<u32> {
        match comment_of(run) {
            Some(id) if self.left.contains_key(&id) && self.open.insert(id) => self.thread(id),
            _ => Vec::new(),
        }
    }

    /// The comment and its replies, if its range ends with this text run.
    pub fn end(&mut self, run: &Inline) -> Vec<u32> {
        let Some((id, left)) = comment_of(run).and_then(|id| Some((id, self.left.get_mut(&id)?)))
        else {
            return Vec::new();
        };
        *left -= 1;
        if *left > 0 {
            return Vec::new();
        }
        self.left.remove(&id);
        self.thread(id)
    }

    fn thread(&self, id: u32) -> Vec<u32> {
        let replies = self.replies.get(&id).into_iter().flatten();
        std::iter::once(id).chain(replies.copied()).collect()
    }
}

/// Cells that merged ones may cover in all tables of a document. In the window
/// and in OpenDocument that is a number; Word needs a cell in every row, and
/// each takes seven of the elements and attributes that a file may have.
const MAX_COVERED: usize = 500_000;

/// What the merged cells of the tables written so far cover.
#[derive(Default)]
pub(crate) struct Covered(usize);

impl Covered {
    /// Whether the cells of a table can still be written merged. In a document
    /// that has more than anybody ever saw, the later tables lose that.
    pub fn fits(&mut self, t: &Table) -> bool {
        let rows = t.rows.len();
        let mut columns = 0;
        for (i, r) in t.rows.iter().enumerate() {
            let mut across = 0;
            for c in &r.cells {
                across += c.col_span.max(1) as usize;
                self.0 += (c.row_span.max(1) as usize - 1).min(rows - i - 1);
            }
            columns = columns.max(across);
        }
        self.0 += columns.saturating_sub(t.columns_mm.len());
        self.0 <= MAX_COVERED
    }
}

/// A complex field that is being read.
enum Field {
    /// Its instruction, up to "separate".
    Instruction(String),
    /// The shown text of a field of the model.
    Result(String),
    /// The shown text of a link.
    Link(String),
    /// The shown text of any other field.
    Other,
}

#[derive(Debug, Clone, Default)]
struct StyleInfo {
    name: String,
    based_on: Option<String>,
    kind: String,
    outline: Option<u8>,
    num: Option<(String, u8)>,
    bold: Option<bool>,
    italic: Option<bool>,
}

struct Reader<'a> {
    pkg: &'a Package,
    rels: Rc<Rels>,
    styles: HashMap<String, StyleInfo>,
    /// numId → (level → ordered)
    numbering: HashMap<String, Rc<HashMap<u8, bool>>>,
    theme_minor: Option<String>,
    theme_major: Option<String>,
    warnings: BTreeSet<String>,
    field: Option<Field>,
    /// Comments whose range is open, without those that answer another one
    /// (their range is the parent's).
    open_comments: OpenComments,
    replies: HashSet<u32>,
    /// Footnote and endnote texts by id.
    notes: HashMap<(bool, String), String>,
    /// Paragraph style ids that are TOC entries (`toc 1` → 1).
    toc_styles: HashMap<String, u8>,
    /// Open bookmarks: id → name.
    bookmarks: HashMap<String, String>,
    /// Paragraph style ids of index entries (`index 1`).
    index_styles: HashSet<String>,
    /// Text of a drop cap frame, joined to the next paragraph.
    drop_cap: Option<(Vec<Inline>, u8)>,
}

impl Writer<'_> {
    /// References for the section properties around columns: the first
    /// section's headers until the first section break (later sections
    /// keep the headers of the section they are in).
    fn columns_refs(&self) -> String {
        if self.section_no == 0 {
            self.section_refs.first().cloned().unwrap_or_default()
        } else {
            String::new()
        }
    }
}

impl Reader<'_> {
    /// Header or footer of a section from its reference, if it has one.
    fn read_hf(&mut self, sect: &Element, name: &str, kind: &str) -> Option<Vec<Block>> {
        let reference = sect
            .children_named(name)
            .find(|h| h.attr("w:type").unwrap_or("default") == kind)?;
        let target = &self.rels.get(reference.attr("r:id")?)?.target;
        let part = self.pkg.xml(target).ok().flatten()?;
        let rels = Rc::new(self.pkg.rels(target).unwrap_or_default());
        let saved = std::mem::replace(&mut self.rels, rels);
        let blocks = self.blocks(&part);
        self.rels = saved;
        Some(blocks)
    }

    /// A section's page setup with its own headers and footers.
    fn section_page(&mut self, sect: &Element) -> PageSetup {
        let mut page = read_page(sect);
        page.header = self.read_hf(sect, "w:headerReference", "default");
        page.footer = self.read_hf(sect, "w:footerReference", "default");
        page.header_first = self.read_hf(sect, "w:headerReference", "first");
        page.footer_first = self.read_hf(sect, "w:footerReference", "first");
        page.header_even = self.read_hf(sect, "w:headerReference", "even");
        page.footer_even = self.read_hf(sect, "w:footerReference", "even");
        page
    }
}

/// Parse a .docx file.
pub fn read(bytes: &[u8]) -> Result<Loaded> {
    let pkg = Package::open_text(bytes)?;
    let main = pkg
        .main_part("officeDocument")?
        .filter(|p| pkg.has(p))
        .or_else(|| {
            pkg.has("word/document.xml")
                .then(|| "word/document.xml".to_string())
        })
        .ok_or_else(|| Error::Format("Kein Word-Dokument gefunden.".into()))?;
    let root = pkg
        .xml(&main)?
        .ok_or_else(|| Error::Format("Dokument fehlt".into()))?;
    let body = root
        .child("w:body")
        .ok_or_else(|| Error::Format("Dokument ohne Inhalt".into()))?;

    let rels = Rc::new(pkg.rels(&main)?);
    let mut r = Reader {
        pkg: &pkg,
        rels: rels.clone(),
        styles: HashMap::new(),
        numbering: HashMap::new(),
        theme_minor: None,
        theme_major: None,
        warnings: BTreeSet::new(),
        field: None,
        open_comments: Default::default(),
        replies: Default::default(),
        notes: HashMap::new(),
        toc_styles: HashMap::new(),
        bookmarks: HashMap::new(),
        index_styles: Default::default(),
        drop_cap: None,
    };
    if pkg.has_vba() {
        r.warnings.insert(ondura_i18n::tr!("Die Datei enthält VBA-Makros. Ondura führt sie nicht aus; beim Speichern werden sie nicht übernommen. Eigene Makros legen Sie unter Ansicht/Entwicklertools › Makros an."));
    }

    let by_kind = |k: &str| rels.of_kind(k).map(|x| x.target.clone());
    if let Some(theme) = by_kind("theme").and_then(|t| pkg.xml(&t).ok().flatten()) {
        r.theme_minor = theme
            .find("a:minorFont")
            .and_then(|f| f.child("a:latin"))
            .and_then(|l| l.attr("typeface"))
            .and_then(plain::font);
        r.theme_major = theme
            .find("a:majorFont")
            .and_then(|f| f.child("a:latin"))
            .and_then(|l| l.attr("typeface"))
            .and_then(plain::font);
    }
    let mut doc = Document {
        blocks: Vec::new(),
        ..Default::default()
    };
    if let Some(styles) = by_kind("styles").and_then(|t| pkg.xml(&t).ok().flatten()) {
        r.read_styles(&styles, &mut doc);
    }
    if let Some(num) = by_kind("numbering").and_then(|t| pkg.xml(&t).ok().flatten()) {
        r.read_numbering(&num);
    }
    for (k, tag, endnote) in [
        ("footnotes", "w:footnote", false),
        ("endnotes", "w:endnote", true),
    ] {
        let Some(part) = by_kind(k).and_then(|t| pkg.xml(&t).ok().flatten()) else {
            continue;
        };
        for n in part
            .children_named(tag)
            .filter(|n| n.attr("w:type").is_none())
        {
            let text = n
                .children_named("w:p")
                .map(note_text)
                .collect::<Vec<_>>()
                .join("\n");
            r.notes.insert(
                (endnote, n.attr("w:id").unwrap_or_default().to_string()),
                text.trim().to_string(),
            );
        }
    }
    // Bibliography sources live in a custom XML part.
    for i in 1..=20 {
        if let Some(x) = pkg.xml(&format!("customXml/item{i}.xml")).ok().flatten()
            && x.name.ends_with("Sources")
        {
            doc.sources = read_sources(&x);
            break;
        }
    }
    // Comments; replies and "done" are in commentsExtended, linked by the
    // paraId of a comment's last paragraph.
    let mut para_ids: HashMap<String, u32> = HashMap::new();
    let mut comment_at: HashMap<u32, usize> = HashMap::new();
    if let Some(part) = by_kind("comments").and_then(|t| pkg.xml(&t).ok().flatten()) {
        for c in part.children_named("w:comment") {
            let Some(id) = c.attr("w:id").and_then(|v| v.parse().ok()) else {
                continue;
            };
            if let Some(p) = c
                .children_named("w:p")
                .last()
                .and_then(|p| p.attr("w14:paraId"))
            {
                para_ids.insert(p.to_uppercase(), id);
            }
            comment_at.entry(id).or_insert(doc.comments.len());
            doc.comments.push(Comment {
                id,
                parent: None,
                done: false,
                author: c.attr("w:author").unwrap_or_default().to_string(),
                date: c.attr("w:date").unwrap_or_default().to_string(),
                text: c
                    .children_named("w:p")
                    .map(note_text)
                    .collect::<Vec<_>>()
                    .join("\n")
                    .trim()
                    .to_string(),
            });
        }
    }

    if let Some(ext) = by_kind("commentsExtended").and_then(|t| pkg.xml(&t).ok().flatten()) {
        for e in ext.elements() {
            let Some(id) = e
                .attr("w15:paraId")
                .and_then(|p| para_ids.get(&p.to_uppercase()))
            else {
                continue;
            };
            let parent = e
                .attr("w15:paraIdParent")
                .and_then(|p| para_ids.get(&p.to_uppercase()))
                .copied();
            let done = e.attr("w15:done") == Some("1");
            if let Some(i) = comment_at.get(id) {
                let c = &mut doc.comments[*i];
                c.parent = parent.filter(|p| p != id);
                c.done = done;
            }
        }
    }
    r.replies = doc
        .comments
        .iter()
        .filter(|c| c.parent.is_some())
        .map(|c| c.id)
        .collect();
    doc.page_color = root
        .child("w:background")
        .and_then(|b| b.attr("w:color"))
        .and_then(plain::color);
    if let Some(settings) = by_kind("settings").and_then(|t| pkg.xml(&t).ok().flatten()) {
        doc.mirror_margins = on(settings.child("w:mirrorMargins")) == Some(true);
        doc.gutter_at_top = on(settings.child("w:gutterAtTop")) == Some(true);
        doc.hyphenation = on(settings.child("w:autoHyphenation")) == Some(true);
        doc.two_on_one = on(settings.child("w:printTwoOnOne")) == Some(true);
        doc.book_fold = on(settings.child("w:bookFoldPrinting")) == Some(true);
        doc.book_fold_sheets = settings
            .child("w:bookFoldPrintingSheets")
            .and_then(|e| e.attr("w:val"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        doc.different_odd_even = on(settings.child("w:evenAndOddHeaders")) == Some(true);
    }
    if let Some(settings) = by_kind("settings").and_then(|t| pkg.xml(&t).ok().flatten())
        && let Some(dp) = settings.child("w:documentProtection")
        && matches!(dp.attr("w:enforcement"), Some("1" | "true" | "on"))
    {
        let sha512 = dp.attr("w:algorithmName") == Some("SHA-512");
        doc.protection = Some(Protection {
            edit: dp.attr("w:edit").unwrap_or("readOnly").to_string(),
            password: None,
            // Only SHA-512 hashes can be checked; others open without password.
            hash: if sha512 {
                dp.attr("w:hashValue").unwrap_or_default().to_string()
            } else {
                String::new()
            },
            salt: if sha512 {
                dp.attr("w:saltValue").unwrap_or_default().to_string()
            } else {
                String::new()
            },
            spin_count: dp
                .attr("w:spinCount")
                .and_then(|v| v.parse().ok())
                .unwrap_or(100_000),
        });
    }
    doc.blocks = r.blocks(body);
    if doc.blocks.is_empty() {
        doc.blocks.push(Block::Paragraph(Paragraph::default()));
    }

    let sect = body.child("w:sectPr");
    if let Some(sect) = sect {
        doc.page = read_page(sect);
        doc.page_border = sect
            .child("w:pgBorders")
            .and_then(|b| b.child("w:top"))
            .map(|t| PageBorder {
                style: match t.attr("w:val") {
                    Some(v @ ("double" | "dotted" | "dashed" | "thick")) => v.to_string(),
                    _ => "single".into(),
                },
                color: t
                    .attr("w:color")
                    .and_then(plain::color)
                    .unwrap_or_else(|| "#000000".into()),
                width_pt: t
                    .attr("w:sz")
                    .and_then(plain::measure)
                    .map(|v| v / 8.0)
                    .unwrap_or(0.5),
            });
        // Watermark: the WordArt shape Word puts into the headers.
        for h in sect.children_named("w:headerReference") {
            let Some(part) = h
                .attr("r:id")
                .and_then(|id| rels.get(id))
                .and_then(|rel| pkg.xml(&rel.target).ok().flatten())
            else {
                continue;
            };
            let mut shapes = Vec::new();
            part.find_all("v:shape", &mut shapes);
            if let Some(shape) = shapes.into_iter().find(|s| s.child("v:textpath").is_some()) {
                let text = shape
                    .child("v:textpath")
                    .and_then(|t| t.attr("string"))
                    .unwrap_or_default()
                    .to_string();
                let style = shape.attr("style").unwrap_or_default();
                doc.watermark = Some(Watermark {
                    text,
                    color: shape
                        .attr("fillcolor")
                        .map(vml_color)
                        .unwrap_or_else(|| "#c0c0c0".into()),
                    diagonal: style.contains("rotation:315") || style.contains("rotation:-45"),
                });
                break;
            }
        }
        // Headers and footers: the first section's are the document's; later
        // sections keep their own (absent = linked to the section before).
        r.rels = rels.clone();
        let mut last = r.section_page(sect);
        let first_break = doc.blocks.iter_mut().find_map(|b| match b {
            Block::SectionBreak { page } => Some(page),
            _ => None,
        });
        let has_breaks = first_break.is_some();
        let [h, f, h1, f1, h2, f2] = match first_break {
            Some(p) => p.take_headers(),
            None => last.take_headers(),
        };
        doc.header = h.unwrap_or_default();
        doc.footer = f.unwrap_or_default();
        doc.header_first = h1.unwrap_or_default();
        doc.footer_first = f1.unwrap_or_default();
        doc.header_even = h2.unwrap_or_default();
        doc.footer_even = f2.unwrap_or_default();
        if has_breaks {
            [
                doc.page.header,
                doc.page.footer,
                doc.page.header_first,
                doc.page.footer_first,
                doc.page.header_even,
                doc.page.footer_even,
            ] = last.take_headers();
        }
        doc.different_first = on(sect.child("w:titlePg")) == Some(true);
        // Sections that differ from the document in "different first page".
        doc.page.title_page = None;
        for b in &mut doc.blocks {
            if let Block::SectionBreak { page } = b
                && page.title_page == Some(doc.different_first)
            {
                page.title_page = None;
            }
        }
    }
    let (title, author) = package::read_core(&pkg);
    doc.title = title;
    doc.author = author;
    pkg.checked()?;
    Ok(Loaded {
        document: doc,
        warnings: r.warnings.into_iter().collect(),
    })
}

/// Column count, gap and separator line of a section with more than one column.
fn section_columns(sect: &Element) -> Option<(u32, f64, bool)> {
    let cols = sect.child("w:cols")?;
    let count = cols
        .attr("w:num")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(1);
    (count > 1).then(|| {
        (
            count.min(10),
            twips(cols, "w:space").map(twips_to_mm).unwrap_or(12.5),
            matches!(cols.attr("w:sep"), Some("1" | "true" | "on")),
        )
    })
}

/// VML colour (`silver`, `#c0c0c0`, `#ccc [3212]`) as `#rrggbb`.
fn vml_color(v: &str) -> String {
    let v = v.split_whitespace().next().unwrap_or(v);
    if let Some(hex) = v.strip_prefix('#') {
        let long: String = match hex.len() {
            3 => hex.chars().flat_map(|c| [c, c]).collect(),
            _ => hex.into(),
        };
        if let Some(c) = plain::color(&long) {
            return c;
        }
    }
    match v {
        "black" => "#000000",
        "red" => "#ff0000",
        "blue" => "#0000ff",
        "gray" | "grey" => "#808080",
        _ => "#c0c0c0",
    }
    .into()
}

fn twips(e: &Element, attr: &str) -> Option<f64> {
    e.attr(attr).and_then(plain::measure)
}

fn read_page(sect: &Element) -> PageSetup {
    let mut p = PageSetup {
        title_page: Some(on(sect.child("w:titlePg")) == Some(true)),
        ..Default::default()
    };
    if let Some(sz) = sect.child("w:pgSz") {
        if let Some(w) = twips(sz, "w:w") {
            p.width_mm = twips_to_mm(w);
        }
        if let Some(h) = twips(sz, "w:h") {
            p.height_mm = twips_to_mm(h);
        }
    }
    if let Some(m) = sect.child("w:pgMar") {
        let get = |a: &str, d: f64| twips(m, a).map(|v| twips_to_mm(v.abs())).unwrap_or(d);
        p.margin_top_mm = get("w:top", p.margin_top_mm);
        p.margin_bottom_mm = get("w:bottom", p.margin_bottom_mm);
        p.margin_left_mm = get("w:left", p.margin_left_mm);
        p.margin_right_mm = get("w:right", p.margin_right_mm);
        p.header_mm = get("w:header", p.header_mm);
        p.footer_mm = get("w:footer", p.footer_mm);
        p.gutter_mm = get("w:gutter", 0.0);
    }
    p.v_align = sect
        .child_val("w:vAlign")
        .filter(|v| matches!(*v, "center" | "both" | "bottom"))
        .map(str::to_string);
    p.start = sect
        .child_val("w:type")
        .filter(|v| matches!(*v, "continuous" | "evenPage" | "oddPage" | "nextColumn"))
        .map(str::to_string);
    if let Some(ln) = sect.child("w:lnNumType")
        && let Some(by) = ln
            .attr("w:countBy")
            .and_then(|v| v.parse::<u32>().ok())
            .filter(|v| *v > 0)
    {
        p.line_numbers = Some(LineNumbers {
            count_by: by,
            // w:start is 0-based.
            start: ln
                .attr("w:start")
                .and_then(|v| v.parse::<u32>().ok())
                .map(|v| v.saturating_add(1))
                .unwrap_or(1),
            distance_mm: twips(ln, "w:distance").map(twips_to_mm),
            restart: match ln.attr("w:restart") {
                Some("continuous") => "continuous".into(),
                Some("newSection") => "newSection".into(),
                _ => "newPage".into(),
            },
        });
    }
    p.bounded()
}

fn on(e: Option<&Element>) -> Option<bool> {
    e.map(|e| !matches!(e.attr("w:val"), Some("0" | "false" | "off" | "none")))
}

/// The style that `w:style` builds on.
fn based_on(style: &Element) -> Option<&str> {
    style
        .child_val("w:basedOn")
        .filter(|id| id.len() <= MAX_STYLE_ID)
}

const HIGHLIGHTS: [(&str, &str); 16] = [
    ("yellow", "#ffff00"),
    ("green", "#00ff00"),
    ("cyan", "#00ffff"),
    ("magenta", "#ff00ff"),
    ("blue", "#0000ff"),
    ("red", "#ff0000"),
    ("darkBlue", "#000080"),
    ("darkCyan", "#008080"),
    ("darkGreen", "#008000"),
    ("darkMagenta", "#800080"),
    ("darkRed", "#800000"),
    ("darkYellow", "#808000"),
    ("darkGray", "#808080"),
    ("lightGray", "#c0c0c0"),
    ("black", "#000000"),
    ("white", "#ffffff"),
];

impl Reader<'_> {
    fn read_styles(&mut self, styles: &Element, doc: &mut Document) {
        if let Some(rpr) = styles.find("w:rPrDefault").and_then(|d| d.find("w:rPr")) {
            doc.default_font = self.font(rpr);
            doc.default_size = rpr
                .child_val("w:sz")
                .and_then(plain::measure)
                .map(|v| v / 2.0);
        }
        for s in styles.children_named("w:style") {
            let Some(id) = s.attr("w:styleId") else {
                continue;
            };
            let ppr = s.child("w:pPr");
            let rpr = s.child("w:rPr");
            let info = StyleInfo {
                name: s.child_val("w:name").unwrap_or(id).to_ascii_lowercase(),
                based_on: based_on(s).map(String::from),
                kind: s.attr("w:type").unwrap_or("paragraph").to_string(),
                outline: ppr
                    .and_then(|p| p.child_val("w:outlineLvl"))
                    .and_then(|v| v.parse().ok()),
                num: ppr.and_then(|p| p.child("w:numPr")).and_then(|n| {
                    Some((
                        n.child_val("w:numId")
                            .filter(|v| v.len() <= 20)?
                            .to_string(),
                        n.child_val("w:ilvl")
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0),
                    ))
                }),
                bold: rpr.and_then(|r| on(r.child("w:b"))),
                italic: rpr.and_then(|r| on(r.child("w:i"))),
            };
            if s.attr("w:default") == Some("1")
                && info.kind == "paragraph"
                && let Some(rpr) = rpr
            {
                if let Some(f) = self.font(rpr) {
                    doc.default_font = Some(f);
                }
                if let Some(sz) = rpr.child_val("w:sz").and_then(plain::measure) {
                    doc.default_size = Some(sz / 2.0);
                }
            }
            if info
                .name
                .strip_prefix("index ")
                .and_then(|l| l.trim().parse::<u8>().ok())
                .is_some()
            {
                self.index_styles.insert(id.to_string());
            }
            if let Some(l) = info
                .name
                .strip_prefix("toc ")
                .and_then(|l| l.trim().parse::<u8>().ok())
            {
                self.toc_styles.insert(id.to_string(), l);
            }
            self.styles.insert(id.to_string(), info);
        }
        // Built-in styles whose look differs from Ondura's (fonts other than
        // the document default, sizes, colours, spacing).
        let specs = style_specs();
        let by_id: HashMap<&str, &Element> = styles
            .children_named("w:style")
            .filter_map(|s| Some((s.attr("w:styleId")?, s)))
            .collect();
        for s in styles.children_named("w:style") {
            if s.attr("w:type").unwrap_or("paragraph") != "paragraph" {
                continue;
            }
            let name = s
                .child_val("w:name")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let id = match name.as_str() {
                "normal" | "standard" => "normal",
                "title" | "titel" => "title",
                "subtitle" | "untertitel" => "subtitle",
                "quote" | "zitat" => "quote",
                "caption" | "beschriftung" => "caption",
                n => match n
                    .strip_prefix("heading ")
                    .or_else(|| n.strip_prefix("überschrift "))
                {
                    Some("1") => "heading1",
                    Some("2") => "heading2",
                    Some("3") => "heading3",
                    Some("4") => "heading4",
                    Some("5") => "heading5",
                    Some("6") => "heading6",
                    _ => continue,
                },
            };
            let Some(spec) = specs.iter().find(|x| x.id == id) else {
                continue;
            };
            let mut chain = vec![s];
            let mut next = based_on(s);
            while let Some(n) = next {
                let Some(p) = by_id.get(n) else { break };
                // What comes from Normal is inherited, not part of the style.
                if p.attr("w:default") == Some("1") || chain.len() > 16 {
                    break;
                }
                chain.push(p);
                next = based_on(p);
            }
            // The Normal style's own font and size are the document defaults.
            let font = if id == "normal" {
                None
            } else {
                chain
                    .iter()
                    .find_map(|e| e.child("w:rPr").and_then(|r| self.font(r)))
                    .filter(|f| Some(f) != doc.default_font.as_ref())
            };
            if let Some(mut d) =
                style_def_from(spec, &chain, font, doc.default_size.unwrap_or(11.0))
            {
                if id == "normal" {
                    d.size = None;
                }
                if d != (StyleDef {
                    id: id.into(),
                    ..Default::default()
                }) && !doc.styles.iter().any(|x| x.id == id)
                {
                    doc.styles.push(d);
                }
            }
        }
    }

    fn read_numbering(&mut self, num: &Element) {
        let mut abstracts: HashMap<&str, Rc<HashMap<u8, bool>>> = HashMap::new();
        for a in num.children_named("w:abstractNum") {
            let levels = a
                .children_named("w:lvl")
                .filter_map(|l| {
                    Some((
                        l.attr("w:ilvl")?.parse().ok()?,
                        !matches!(l.child_val("w:numFmt"), Some("bullet" | "none")),
                    ))
                })
                .collect();
            if let Some(id) = a.attr("w:abstractNumId") {
                abstracts.insert(id, Rc::new(levels));
            }
        }
        for n in num.children_named("w:num") {
            if let (Some(id), Some(abs)) = (n.attr("w:numId"), n.child_val("w:abstractNumId")) {
                self.numbering.insert(
                    id.to_string(),
                    abstracts.get(abs).cloned().unwrap_or_default(),
                );
            }
        }
    }

    /// Walk the `basedOn` chain.
    fn style_chain(&self, id: &str) -> Vec<&StyleInfo> {
        let mut out = Vec::new();
        let mut cur = Some(id);
        while let Some(s) = cur.and_then(|c| self.styles.get(c)) {
            out.push(s);
            if out.len() > 16 {
                break;
            }
            cur = s.based_on.as_deref();
        }
        out
    }

    fn paragraph_style(&self, id: &str) -> Option<String> {
        for s in self.style_chain(id) {
            let n = s.name.as_str();
            if let Some(level) = n
                .strip_prefix("heading ")
                .or_else(|| n.strip_prefix("überschrift "))
                .and_then(|l| l.trim().parse::<u8>().ok())
            {
                return Some(format!("heading{}", level.clamp(1, 6)));
            }
            match n {
                "title" | "titel" => return Some("title".into()),
                "subtitle" | "untertitel" => return Some("subtitle".into()),
                "quote" | "zitat" | "intense quote" | "intensives zitat" => {
                    return Some("quote".into());
                }
                "html preformatted" | "code" | "source code" => return Some("code".into()),
                "caption" | "beschriftung" => return Some("caption".into()),
                _ => {}
            }
            if let Some(o) = s.outline.filter(|o| *o < 6) {
                return Some(format!("heading{}", o + 1));
            }
        }
        None
    }

    fn font(&self, rpr: &Element) -> Option<String> {
        let f = rpr.child("w:rFonts")?;
        if let Some(n) = f.attr("w:ascii").or_else(|| f.attr("w:hAnsi")) {
            return plain::font(n);
        }
        match f.attr("w:asciiTheme").or_else(|| f.attr("w:hAnsiTheme")) {
            Some(t) if t.starts_with("major") => self.theme_major.clone(),
            Some(_) => self.theme_minor.clone(),
            None => None,
        }
    }

    fn blocks(&mut self, parent: &Element) -> Vec<Block> {
        let mut section_start = 0usize;
        let blocks = self.blocks_walk(parent, &mut section_start);
        // Columns of the last section (document-wide columns).
        match parent.child("w:sectPr").and_then(section_columns) {
            Some((count, gap_mm, line)) if section_start < blocks.len() => {
                let mut blocks = blocks;
                let tail: Vec<Block> = blocks.drain(section_start..).collect();
                blocks.push(Block::Columns {
                    count,
                    gap_mm,
                    line,
                    blocks: tail,
                });
                blocks
            }
            _ => blocks,
        }
    }

    fn blocks_walk(&mut self, parent: &Element, section_start: &mut usize) -> Vec<Block> {
        let mut out = Vec::new();
        for e in parent.elements() {
            match e.name.as_str() {
                "w:p"
                    if e.child("w:pPr")
                        .and_then(|p| p.child_val("w:pStyle"))
                        .is_some_and(|s| self.index_styles.contains(s)) =>
                {
                    // Index entry "Begriff<tab>3, 7".
                    let text = note_text(e);
                    let (term, pages) = text
                        .rsplit_once('\t')
                        .map(|(t, p)| (t.trim().to_string(), p.trim().to_string()))
                        .unwrap_or((text.trim().to_string(), String::new()));
                    if let Some(Block::Index { entries }) = out.last_mut() {
                        entries.push(IndexEntry { term, pages });
                    } else {
                        out.push(Block::Index {
                            entries: vec![IndexEntry { term, pages }],
                        });
                    }
                }
                "w:p" => {
                    self.paragraph(e, &mut out);
                    if let Some(sect) = e.child("w:pPr").and_then(|p| p.child("w:sectPr")) {
                        // An empty paragraph that only carries the section is dropped.
                        if matches!(out.last(), Some(Block::Paragraph(p)) if p.content.is_empty() && p.style.is_none() && p.list.is_none())
                        {
                            out.pop();
                        }
                        // The paragraph carrying the properties is part of the section.
                        let cols = section_columns(sect);
                        if let Some((count, gap_mm, line)) = cols {
                            let blocks: Vec<Block> = out.drain(*section_start..).collect();
                            out.push(Block::Columns {
                                count,
                                gap_mm,
                                line,
                                blocks,
                            });
                        } else {
                            // Continuous sections too: the next section's
                            // `start` says how it begins.
                            let page = self.section_page(sect);
                            self.block(Block::SectionBreak { page }, &mut out);
                        }
                        *section_start = out.len();
                    }
                }
                "w:tbl" => {
                    let table = self.table(e);
                    self.block(Block::Table(table), &mut out);
                }
                "w:sdt" => {
                    let gallery = e
                        .child("w:sdtPr")
                        .and_then(|p| p.find("w:docPartGallery"))
                        .and_then(|g| g.attr("w:val"))
                        .unwrap_or_default();
                    if let Some(c) = e.child("w:sdtContent") {
                        if gallery == "Table of Contents" {
                            out.push(self.toc(c));
                        } else if gallery == "Bibliographies" {
                            let mut ps = Vec::new();
                            c.find_all("w:p", &mut ps);
                            let paras: Vec<String> = ps
                                .into_iter()
                                .map(note_text)
                                .map(|t| t.trim().to_string())
                                .filter(|t| !t.is_empty())
                                .collect();
                            let mut it = paras.into_iter();
                            let title = it.next();
                            out.push(Block::Bibliography {
                                title,
                                entries: it.collect(),
                            });
                        } else {
                            out.extend(self.blocks(c));
                        }
                    }
                }
                "w:commentRangeStart" => {
                    self.comment_start(e);
                }
                "w:commentRangeEnd" => {
                    if let Some(id) = e.attr("w:id").and_then(|v| v.parse().ok()) {
                        self.open_comments.end(id);
                    }
                }
                "w:customXml" | "w:ins" | "w:moveTo" => out.extend(self.blocks(e)),
                "w:altChunk" => {
                    self.warnings.insert(ondura_i18n::tr!(
                        "Eingebettete Fremdinhalte (altChunk) werden nicht angezeigt."
                    ));
                }
                _ => {}
            }
        }
        out
    }

    fn block(&self, block: Block, out: &mut Vec<Block>) {
        if self.pkg.room::<Block>() {
            out.push(block);
        }
    }

    fn push(&self, inline: Inline, out: &mut Line) {
        if self.pkg.room::<Inline>() {
            out.content.push(inline);
        }
    }

    fn paragraph(&mut self, p: &Element, out: &mut Vec<Block>) {
        let mut para = Paragraph::default();
        let ppr = p.child("w:pPr");
        // Drop cap frame: keep its letters for the next paragraph.
        if let Some(frame) = ppr.and_then(|x| x.child("w:framePr"))
            && matches!(frame.attr("w:dropCap"), Some("drop" | "margin"))
        {
            let mut line = Line::default();
            self.inlines(p, &Marks::default(), &mut line);
            let content: Vec<Inline> = line
                .content
                .into_iter()
                .filter_map(|i| match i {
                    Inline::Text { text, mut marks } => {
                        marks.size = None;
                        Some(Inline::Text { text, marks })
                    }
                    _ => None,
                })
                .collect();
            let lines = frame
                .attr("w:lines")
                .and_then(|v| v.parse().ok())
                .unwrap_or(3u8);
            self.drop_cap = Some((content, lines));
            return;
        }
        let mut style_num = None;
        if let Some(ppr) = ppr {
            if let Some(id) = ppr.child_val("w:pStyle") {
                para.style = self.paragraph_style(id);
                style_num = self.style_chain(id).iter().find_map(|s| s.num.clone());
            }
            para.align = match ppr.child_val("w:jc") {
                Some("center") => Some("center".into()),
                Some("right" | "end") => Some("right".into()),
                Some("both" | "distribute") => Some("justify".into()),
                _ => None,
            };
            para.suppress_line_numbers = on(ppr.child("w:suppressLineNumbers")) == Some(true);
            if let Some(b) = ppr.child("w:pBdr") {
                let has = |k: &str| {
                    b.child(k)
                        .is_some_and(|e| !matches!(e.attr("w:val"), Some("nil" | "none")))
                };
                para.border = match (
                    has("w:top"),
                    has("w:bottom"),
                    has("w:left") || has("w:right"),
                ) {
                    (true, true, true) => Some("box".into()),
                    (true, true, false) => Some("topBottom".into()),
                    (true, false, _) => Some("top".into()),
                    (false, true, _) => Some("bottom".into()),
                    _ => None,
                };
            }
            if let Some(ind) = ppr.child("w:ind") {
                para.indent_mm = twips(ind, "w:left")
                    .or_else(|| twips(ind, "w:start"))
                    .map(twips_to_mm)
                    .unwrap_or(0.0);
                para.right_indent_mm = twips(ind, "w:right")
                    .or_else(|| twips(ind, "w:end"))
                    .map(twips_to_mm)
                    .unwrap_or(0.0);
                if let Some(h) = twips(ind, "w:hanging") {
                    para.first_line_mm = -twips_to_mm(h);
                } else if let Some(f) = twips(ind, "w:firstLine") {
                    para.first_line_mm = twips_to_mm(f);
                }
            }
            if let Some(sp) = ppr.child("w:spacing") {
                para.space_before_pt = twips(sp, "w:before").map(|v| v / 20.0);
                para.space_after_pt = twips(sp, "w:after").map(|v| v / 20.0);
                if matches!(sp.attr("w:lineRule"), None | Some("auto")) {
                    para.line_height =
                        twips(sp, "w:line").map(|v| (v / 240.0 * 100.0).round() / 100.0);
                }
            }
            let num = ppr
                .child("w:numPr")
                .and_then(|n| {
                    Some((
                        n.child_val("w:numId")?.to_string(),
                        n.child_val("w:ilvl")
                            .and_then(|v| v.parse().ok())
                            .unwrap_or(0u8),
                    ))
                })
                .or(style_num);
            if let Some((id, level)) = num.filter(|(id, _)| id != "0") {
                let ordered = self
                    .numbering
                    .get(&id)
                    .and_then(|l| l.get(&level))
                    .copied()
                    .unwrap_or(false);
                para.list = Some(ListRef {
                    ordered,
                    level: level.min(8),
                });
                // List indentation comes from the numbering definition.
                para.indent_mm = 0.0;
                para.first_line_mm = 0.0;
            }
            if on(ppr.child("w:pageBreakBefore")) == Some(true) {
                self.block(Block::PageBreak, out);
            }
        }
        let template = Paragraph {
            content: Vec::new(),
            ..para.clone()
        };
        let mut line = Line::default();
        self.inlines(p, &Marks::default(), &mut line);
        // Split at page breaks.
        let mut rest = line.content.into_iter();
        let mut done = 0;
        for end in line.breaks {
            if end > done {
                let part = rest.by_ref().take(end - done).collect();
                let part = Paragraph {
                    content: merge_text(part),
                    ..template.clone()
                };
                self.block(Block::Paragraph(part), out);
                done = end;
            }
            self.block(Block::PageBreak, out);
        }
        let mut current: Vec<Inline> = rest.collect();
        let empty_after_break =
            current.is_empty() && matches!(out.last(), Some(Block::PageBreak)) && ppr.is_none();
        if let Some((mut letters, lines)) = self.drop_cap.take() {
            letters.extend(current);
            current = letters;
            para.drop_cap = Some(lines);
        }
        if !empty_after_break || para.drop_cap.is_some() {
            para.content = merge_text(current);
            self.block(Block::Paragraph(para), out);
        }
    }

    fn comment_start(&mut self, e: &Element) {
        if let Some(id) = e.attr("w:id").and_then(|v| v.parse().ok())
            && !self.replies.contains(&id)
        {
            self.open_comments.start(id);
        }
    }

    /// The marks around an element for what is in it, as long as there is room:
    /// with them go the address of a link and the author of a change.
    fn marks_in(&self, around: &Marks) -> Option<Marks> {
        self.pkg.copy(around.weight()).then(|| around.clone())
    }

    fn inlines(&mut self, parent: &Element, marks: &Marks, out: &mut Line) {
        for e in parent.elements() {
            match e.name.as_str() {
                "w:r" => self.run(e, marks, out),
                "m:oMath" => self.push(
                    Inline::Math {
                        omml: e.to_xml(),
                        display: false,
                    },
                    out,
                ),
                "m:oMathPara" => {
                    for m in e.children_named("m:oMath") {
                        self.push(
                            Inline::Math {
                                omml: m.to_xml(),
                                display: true,
                            },
                            out,
                        );
                    }
                }
                "w:hyperlink" => {
                    let Some(mut m) = self.marks_in(marks) else {
                        continue;
                    };
                    let target = e.attr("r:id").and_then(|id| self.rels.get(id));
                    m.link = match target {
                        Some(r) if !self.pkg.copy(r.target.len()) => continue,
                        Some(r) => Some(r.target.clone()),
                        None => e.attr("w:anchor").map(|a| format!("#{a}")),
                    };
                    self.inlines(e, &m, out);
                }
                "w:ins" | "w:moveTo" => {
                    let Some(mut m) = self.marks_in(marks) else {
                        continue;
                    };
                    m.ins = Some(revision(e));
                    self.inlines(e, &m, out);
                }
                "w:del" | "w:moveFrom" => {
                    let Some(mut m) = self.marks_in(marks) else {
                        continue;
                    };
                    m.del = Some(revision(e));
                    self.inlines(e, &m, out);
                }
                "w:commentRangeStart" => {
                    self.comment_start(e);
                }
                "w:commentRangeEnd" => {
                    if let Some(id) = e.attr("w:id").and_then(|v| v.parse().ok()) {
                        self.open_comments.end(id);
                    }
                }
                "w:smartTag" | "w:customXml" | "w:dir" | "w:bdo" => self.inlines(e, marks, out),
                "w:sdt" => {
                    if let Some(ctrl) = self.control(e, marks) {
                        self.push(ctrl, out);
                    } else if let Some(c) = e.child("w:sdtContent") {
                        self.inlines(c, marks, out);
                    }
                }
                "w:bookmarkStart" => {
                    if let (Some(id), Some(name)) = (e.attr("w:id"), e.attr("w:name"))
                        && !name.starts_with("_GoBack")
                        && !name.starts_with("_Toc")
                    {
                        self.bookmarks.insert(id.to_string(), name.to_string());
                        self.push(
                            Inline::Bookmark {
                                name: name.to_string(),
                                end: false,
                            },
                            out,
                        );
                    }
                }
                "w:bookmarkEnd" => {
                    if let Some(name) = e.attr("w:id").and_then(|id| self.bookmarks.remove(id)) {
                        self.push(Inline::Bookmark { name, end: true }, out);
                    }
                }
                "w:fldSimple" => {
                    let raw = e.attr("w:instr").unwrap_or_default().trim().to_string();
                    if let Some(f) = field_kind(&raw) {
                        let result = if matches!(f.as_str(), "page" | "pages") {
                            String::new()
                        } else {
                            e.text()
                        };
                        self.push(Inline::Field { field: f, result }, out);
                    } else if let Some(mut m) = self.marks_in(marks) {
                        if let Some(url) = hyperlink_instr(e.attr("w:instr").unwrap_or_default()) {
                            m.link = Some(url);
                        }
                        self.inlines(e, &m, out);
                    }
                }
                // Formulas without the math namespace prefix (unusual writers).
                "oMath" | "oMathPara" => {
                    self.warnings
                        .insert(ondura_i18n::tr!("Formeln werden als Text angezeigt."));
                    self.text(e.text(), marks, out);
                }
                _ => {}
            }
        }
    }

    /// Inline content control of a supported kind.
    fn control(&self, sdt: &Element, marks: &Marks) -> Option<Inline> {
        let pr = sdt.child("w:sdtPr")?;
        let content = sdt.child("w:sdtContent");
        let mut checked = false;
        let mut items = Vec::new();
        let mut format = String::new();
        let kind = if let Some(cb) = pr.child("w14:checkbox") {
            checked = cb
                .child("w14:checked")
                .and_then(|c| c.attr("w14:val"))
                .is_some_and(|v| v == "1" || v == "true");
            "checkbox"
        } else if let Some(list) = pr
            .child("w:dropDownList")
            .or_else(|| pr.child("w:comboBox"))
        {
            items = list
                .children_named("w:listItem")
                .filter_map(|i| i.attr("w:displayText").or_else(|| i.attr("w:value")))
                .map(str::to_string)
                .collect();
            "dropdown"
        } else if let Some(d) = pr.child("w:date") {
            format = d
                .child_val("w:dateFormat")
                .unwrap_or("dd.MM.yyyy")
                .to_string();
            "date"
        } else if pr.child("w:text").is_some() {
            "text"
        } else {
            return None;
        };
        let mut value = String::new();
        let mut run_marks = self.marks_in(marks)?;
        if let Some(c) = content {
            let mut runs = Vec::new();
            c.find_all("w:r", &mut runs);
            if let Some(r) = runs.first() {
                run_marks = self.run_marks(r, run_marks);
            }
            for r in runs {
                for t in r.children_named("w:t") {
                    value.push_str(&t.text());
                }
            }
        }
        if kind == "checkbox" {
            value.clear();
        }
        Some(Inline::Control {
            kind: kind.into(),
            title: pr.child_val("w:alias").unwrap_or_default().to_string(),
            value,
            checked,
            items,
            format,
            placeholder: pr.child("w:showingPlcHdr").is_some(),
            marks: run_marks,
        })
    }

    /// Adds the formatting of a run to the marks around it.
    fn run_marks(&self, r: &Element, mut m: Marks) -> Marks {
        let Some(rpr) = r.child("w:rPr") else {
            return m;
        };
        if let Some(id) = rpr.child_val("w:rStyle") {
            for s in self.style_chain(id).iter().rev() {
                if let Some(b) = s.bold {
                    m.bold = b;
                }
                if let Some(i) = s.italic {
                    m.italic = i;
                }
            }
            let n = self
                .styles
                .get(id)
                .map(|s| s.name.as_str())
                .unwrap_or_default();
            if matches!(n, "strong" | "fett") {
                m.bold = true;
            }
            if matches!(n, "emphasis" | "hervorhebung") {
                m.italic = true;
            }
        }
        if let Some(v) = on(rpr.child("w:b")) {
            m.bold = v;
        }
        if let Some(v) = on(rpr.child("w:i")) {
            m.italic = v;
        }
        if let Some(u) = rpr.child("w:u") {
            m.underline = !matches!(u.attr("w:val"), Some("none" | "0"));
        }
        if let Some(v) = on(rpr.child("w:strike")).or_else(|| on(rpr.child("w:dstrike"))) {
            m.strike = v;
        }
        match rpr.child_val("w:vertAlign") {
            Some("superscript") => m.superscript = true,
            Some("subscript") => m.subscript = true,
            _ => {}
        }
        if let Some(f) = self.font(rpr) {
            m.font = Some(f);
        }
        if let Some(sz) = rpr.child_val("w:sz").and_then(plain::measure) {
            m.size = Some(sz / 2.0);
        }
        if let Some(c) = rpr.child_val("w:color").and_then(plain::color) {
            m.color = Some(c);
        }
        if let Some(h) = rpr.child_val("w:highlight") {
            m.highlight = HIGHLIGHTS
                .iter()
                .find(|(n, _)| *n == h)
                .map(|(_, c)| c.to_string());
        } else if let Some(fill) = rpr
            .child("w:shd")
            .and_then(|s| s.attr("w:fill"))
            .and_then(plain::color)
        {
            m.highlight = Some(fill);
        }
        if on(rpr.child("w:vanish")) == Some(true) {
            m.size = Some(-1.0); // marker: hidden text, dropped below
        }
        m
    }

    fn run(&mut self, r: &Element, base: &Marks, out: &mut Line) {
        let Some(marks) = self.marks_in(base) else {
            return;
        };
        let mut marks = self.run_marks(r, marks);
        if let Some(c) = self.open_comments.current() {
            marks.comment = Some(c);
        }
        if marks.size == Some(-1.0) {
            return;
        }
        for e in r.elements() {
            match e.name.as_str() {
                "w:fldChar" => match e.attr("w:fldCharType") {
                    Some("begin") => self.field = Some(Field::Instruction(String::new())),
                    Some("separate") => {
                        if let Some(Field::Instruction(instr)) = &self.field {
                            self.field = Some(match field_kind(instr.trim()) {
                                Some(kind) => {
                                    self.push(
                                        Inline::Field {
                                            field: kind.clone(),
                                            result: String::new(),
                                        },
                                        out,
                                    );
                                    Field::Result(kind)
                                }
                                None => match hyperlink_instr(instr) {
                                    Some(url) => Field::Link(url),
                                    None => Field::Other,
                                },
                            });
                        }
                    }
                    Some("end") => {
                        // Fields without a result part (XE, …) end here.
                        if let Some(Field::Instruction(instr)) = &self.field
                            && let Some(f) = field_kind(instr.trim())
                        {
                            self.push(
                                Inline::Field {
                                    field: f,
                                    result: String::new(),
                                },
                                out,
                            );
                        }
                        self.field = None;
                    }
                    _ => {}
                },
                "w:instrText" => {
                    if let Some(Field::Instruction(instr)) = &mut self.field {
                        instr.push_str(&e.text());
                    }
                }
                // Inside a field: skip the instruction part, and the cached
                // result of page number fields.
                _ => match &self.field {
                    Some(Field::Instruction(_)) => {}
                    Some(Field::Result(kind)) => {
                        // Keep the shown text of the field as its result.
                        if !matches!(kind.as_str(), "page" | "pages")
                            && e.name == "w:t"
                            && let Some(Inline::Field { result, .. }) = out.content.last_mut()
                        {
                            result.push_str(&e.text());
                        }
                    }
                    Some(Field::Link(url)) => {
                        if self.pkg.copy(url.len())
                            && let Some(mut marks) = self.marks_in(&marks)
                        {
                            marks.link = Some(url.clone());
                            self.run_child(e, &marks, out);
                        }
                    }
                    Some(Field::Other) | None => self.run_child(e, &marks, out),
                },
            }
        }
    }

    fn text(&self, text: String, marks: &Marks, out: &mut Line) {
        if let Some(marks) = self.marks_in(marks) {
            self.push(Inline::Text { text, marks }, out);
        }
    }

    fn run_child(&mut self, e: &Element, marks: &Marks, out: &mut Line) {
        match e.name.as_str() {
            "w:t" | "w:delText" => self.text(e.text(), marks, out),
            "w:tab" | "w:ptab" => self.push(Inline::Tab, out),
            "w:br" => match e.attr("w:type") {
                Some("page") => out.breaks.push(out.content.len()),
                Some("column") => self.push(Inline::ColumnBreak, out),
                _ => self.push(Inline::Break, out),
            },
            "w:cr" => self.push(Inline::Break, out),
            "w:noBreakHyphen" => self.text("\u{2011}".into(), marks, out),
            "w:sym" => {
                if let Some(c) = e
                    .attr("w:char")
                    .and_then(|c| u32::from_str_radix(c, 16).ok())
                {
                    // Symbol fonts use the private use area F0xx.
                    let c = if (0xF000..0xF100).contains(&c) {
                        c - 0xF000
                    } else {
                        c
                    };
                    let text = match (e.attr("w:font").unwrap_or_default(), c) {
                        (f, 0xB7) if f.contains("Symbol") => "•".to_string(),
                        (f, 0xFC) if f.contains("Wingdings") => "✓".to_string(),
                        _ => char::from_u32(c).map(String::from).unwrap_or_default(),
                    };
                    self.text(text, marks, out);
                }
            }
            "w:drawing" | "w:pict" | "w:object" => self.drawing(e, out),
            "mc:AlternateContent" => {
                // Prefer the choice; its fallback is a VML copy of the same content.
                if let Some(c) = e.child("mc:Choice").or_else(|| e.child("mc:Fallback")) {
                    for x in c.elements() {
                        self.run_child(x, marks, out);
                    }
                }
            }
            "w:footnoteReference" | "w:endnoteReference" => {
                let key = (
                    e.name == "w:endnoteReference",
                    e.attr("w:id").unwrap_or_default().to_string(),
                );
                if let Some(text) = self.notes.get(&key)
                    && self.pkg.copy(text.len())
                {
                    self.push(
                        Inline::Footnote {
                            text: text.clone(),
                            endnote: key.0,
                        },
                        out,
                    );
                }
            }
            "w:commentReference" => {}
            _ => {}
        }
    }

    fn drawing(&mut self, e: &Element, out: &mut Line) {
        if let Some(wsp) = e.find("wps:wsp")
            && let Some(ext) = e.find("wp:extent")
        {
            let emu = |a: &str| ext.attr(a).and_then(plain::measure).unwrap_or(0.0) / 36_000.0;
            let sp = wsp.child("wps:spPr");
            let prst = sp
                .and_then(|s| s.child("a:prstGeom"))
                .and_then(|g| g.attr("prst"))
                .unwrap_or("rect");
            let text_box = wsp.child("wps:cNvSpPr").and_then(|c| c.attr("txBox")) == Some("1");
            let color = |el: Option<&Element>| -> Option<String> {
                let el = el?;
                if el.child("a:noFill").is_some() {
                    return None;
                }
                el.child("a:solidFill")
                    .and_then(|f| f.child("a:srgbClr"))
                    .and_then(|c| c.attr("val"))
                    .and_then(plain::color)
            };
            let fill = color(sp);
            let line = color(sp.and_then(|s| s.child("a:ln")));
            let text = wsp
                .find("w:txbxContent")
                .map(|t| {
                    t.children_named("w:p")
                        .map(|p| p.text())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            let wrap = match e.find("wp:anchor") {
                Some(a) => match a
                    .find("wp:positionH")
                    .and_then(|p| p.child("wp:align"))
                    .map(|x| x.text())
                {
                    Some(t) if t == "right" => "right",
                    _ => "left",
                },
                None => "inline",
            };
            let kind = if text_box {
                "textBox"
            } else {
                match prst {
                    k
                    @ ("roundRect" | "ellipse" | "triangle" | "rightArrow" | "star5" | "line") => k,
                    _ => "rect",
                }
            };
            self.push(
                Inline::Shape {
                    kind: kind.to_string(),
                    width_mm: (emu("cx") * 10.0).round() / 10.0,
                    height_mm: (emu("cy") * 10.0).round() / 10.0,
                    fill,
                    line,
                    text,
                    wrap: wrap.to_string(),
                },
                out,
            );
            return;
        }
        if e.find("wps:txbx").is_some() || e.find("w:txbxContent").is_some() {
            self.warnings.insert(ondura_i18n::tr!(
                "Textfelder werden nicht unterstützt; ihr Inhalt wird als Text eingefügt."
            ));
            if let Some(tb) = e.find("w:txbxContent") {
                let text: Vec<String> = tb
                    .children_named("w:p")
                    .map(|p| p.text())
                    .filter(|t| !t.is_empty())
                    .collect();
                if !text.is_empty() {
                    self.push(
                        Inline::Text {
                            text: text.join(" "),
                            marks: Marks::default(),
                        },
                        out,
                    );
                }
            }
            return;
        }
        let rid = e
            .find("a:blip")
            .and_then(|b| b.attr("r:embed").or_else(|| b.attr("r:link")))
            .or_else(|| e.find("imagedata").and_then(|i| i.attr("r:id")));
        let rels = self.rels.clone();
        let Some(rel) = rid.and_then(|id| rels.get(id)) else {
            if e.name == "w:drawing" {
                self.warnings.insert(ondura_i18n::tr!(
                    "Zeichnungen und Diagramme werden nicht angezeigt."
                ));
            }
            return;
        };
        if e.find("wp:anchor").is_some() {
            self.warnings.insert(ondura_i18n::tr!(
                "Frei positionierte Bilder werden im Textfluss angezeigt."
            ));
        }
        let mime = package::mime_for(&rel.target);
        if matches!(
            mime,
            "image/x-emf" | "image/x-wmf" | "image/tiff" | "application/octet-stream"
        ) {
            self.warnings.insert(ondura_i18n::tr!(
                "EMF/WMF-Grafiken können nicht angezeigt werden."
            ));
            return;
        }
        let Some(data) = self.pkg.part(&rel.target) else {
            return;
        };
        let (mut w, mut h) = (200.0, 150.0);
        if let Some(ext) = e.find("wp:extent") {
            w = ext
                .attr("cx")
                .and_then(plain::measure)
                .map(emu_to_px)
                .unwrap_or(w);
            h = ext
                .attr("cy")
                .and_then(plain::measure)
                .map(emu_to_px)
                .unwrap_or(h);
        }
        let alt = e
            .find("wp:docPr")
            .and_then(|d| d.attr("descr"))
            .unwrap_or_default()
            .to_string();
        self.push(
            Inline::Image {
                src: package::data_url(mime, data),
                width: w.round(),
                height: h.round(),
                alt,
            },
            out,
        );
    }

    fn table(&mut self, t: &Element) -> Table {
        let columns_mm: Vec<f64> = t
            .child("w:tblGrid")
            .map(|g| {
                g.children_named("w:gridCol")
                    .map(|c| twips(c, "w:w").map(twips_to_mm).unwrap_or(30.0))
                    .collect()
            })
            .unwrap_or_default();
        let mut rows: Vec<Row> = Vec::new();
        // grid column → (row index, cell index) of the cell a vertical merge continues.
        let mut merges: HashMap<usize, (usize, usize)> = HashMap::new();
        for tr in t
            .elements()
            .filter(|e| e.name == "w:tr" || e.name == "w:sdt" || e.name == "w:customXml")
        {
            let tr = if tr.name == "w:tr" {
                tr
            } else if let Some(x) = tr.find("w:tr") {
                x
            } else {
                continue;
            };
            let header = tr
                .child("w:trPr")
                .map(|p| on(p.child("w:tblHeader")) == Some(true))
                .unwrap_or(false);
            let row_idx = rows.len();
            let height_mm = tr
                .child("w:trPr")
                .and_then(|p| p.child("w:trHeight"))
                .filter(|h| h.attr("w:hRule") == Some("exact"))
                .and_then(|h| h.attr("w:val"))
                .and_then(plain::measure)
                .map(twips_to_mm);
            let mut row = Row {
                header,
                cells: Vec::new(),
                height_mm,
            };
            let mut col = tr
                .child("w:trPr")
                .and_then(|p| p.child_val("w:gridBefore"))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0usize)
                .min(MAX_SPAN as usize);
            for tc in tr
                .elements()
                .filter(|e| e.name == "w:tc" || e.name == "w:sdt")
            {
                let tc = if tc.name == "w:tc" {
                    tc
                } else if let Some(x) = tc.find("w:tc") {
                    x
                } else {
                    continue;
                };
                let pr = tc.child("w:tcPr");
                let span = pr
                    .and_then(|p| p.child_val("w:gridSpan"))
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(1u32)
                    .min(MAX_SPAN.saturating_sub(col as u32))
                    .max(1);
                let vmerge = pr
                    .and_then(|p| p.child("w:vMerge"))
                    .map(|v| v.attr("w:val").unwrap_or("continue").to_string());
                if vmerge.as_deref() == Some("continue") {
                    if let Some(&(r, c)) = merges.get(&col) {
                        rows[r].cells[c].row_span += 1;
                    }
                    col += span as usize;
                    continue;
                }
                let background = pr
                    .and_then(|p| p.child("w:shd"))
                    .and_then(|s| s.attr("w:fill"))
                    .and_then(plain::color);
                let mut blocks = self.blocks(tc);
                if blocks.is_empty() {
                    self.block(Block::Paragraph(Paragraph::default()), &mut blocks);
                }
                if vmerge.as_deref() == Some("restart") {
                    merges.insert(col, (row_idx, row.cells.len()));
                } else {
                    merges.remove(&col);
                }
                row.cells.push(Cell {
                    col_span: span,
                    row_span: 1,
                    background,
                    blocks,
                });
                col += span as usize;
            }
            rows.push(row);
        }
        Table { columns_mm, rows }
    }
}

impl Reader<'_> {
    /// Table of contents: entries from the cached field result.
    fn toc(&mut self, content: &Element) -> Block {
        let mut title = None;
        let mut entries = Vec::new();
        let mut paras = Vec::new();
        content.find_all("w:p", &mut paras);
        for p in paras {
            let style = p
                .child("w:pPr")
                .and_then(|x| x.child_val("w:pStyle"))
                .unwrap_or_default();
            let text = note_text(p);
            if let Some(level) = self.toc_styles.get(style).copied() {
                let (label, page) = match text.rsplit_once('\t') {
                    Some((l, n)) if n.trim().chars().all(|c| c.is_ascii_digit()) => {
                        (l.trim().to_string(), n.trim().parse().unwrap_or(0))
                    }
                    _ => (text.trim().to_string(), 0),
                };
                if !label.is_empty() {
                    entries.push(TocEntry {
                        level,
                        text: label,
                        page,
                    });
                }
            } else if entries.is_empty() && title.is_none() && !text.trim().is_empty() {
                title = Some(text.trim().to_string());
            }
        }
        Block::Toc {
            title,
            entries,
            caption: None,
        }
    }
}

fn revision(e: &Element) -> Revision {
    Revision::new(
        e.attr("w:author").unwrap_or_default(),
        e.attr("w:date").unwrap_or_default(),
    )
}

/// Visible text of a paragraph (tabs kept, field codes and deleted text skipped).
fn note_text(p: &Element) -> String {
    fn walk(e: &Element, out: &mut String) {
        for c in e.elements() {
            match c.name.as_str() {
                "w:t" => out.push_str(&c.text()),
                "w:tab" => out.push('\t'),
                "w:br" | "w:cr" => out.push('\n'),
                "w:instrText" | "w:del" | "w:delText" | "w:footnoteRef" | "w:endnoteRef"
                | "w:annotationRef" => {}
                _ => walk(c, out),
            }
        }
    }
    let mut s = String::new();
    walk(p, &mut s);
    s
}

/// The contents of a paragraph while it is read.
#[derive(Default)]
struct Line {
    content: Vec<Inline>,
    /// Page breaks, by the number of inlines before them.
    breaks: Vec<usize>,
}

/// Field instruction → model field (see [`Inline::Field`]).
fn field_kind(instr: &str) -> Option<String> {
    let mut parts = instr.split_whitespace();
    let word = parts.next().unwrap_or_default().to_ascii_uppercase();
    // First argument, without quotes.
    let arg = || {
        let rest = instr.trim()[word.len()..].trim();
        let a = if let Some(q) = rest.strip_prefix('"') {
            q.split('"').next().unwrap_or_default()
        } else {
            rest.split_whitespace().next().unwrap_or_default()
        };
        a.to_string()
    };
    match word.as_str() {
        "PAGE" => Some("page".into()),
        "NUMPAGES" | "SECTIONPAGES" => Some("pages".into()),
        "DATE" | "CREATEDATE" | "SAVEDATE" => Some("date".into()),
        "AUTHOR" | "LASTSAVEDBY" => Some("author".into()),
        "TITLE" => Some("title".into()),
        "FILENAME" => Some("filename".into()),
        "SEQ" => Some(format!("seq {}", arg())),
        "REF" | "PAGEREF" if !arg().is_empty() => Some(format!("ref {}", arg())),
        "MERGEFIELD" => Some(format!("merge {}", arg())),
        "XE" => Some(format!("xe {}", arg())),
        "CITATION" => Some(format!("cite {}", arg())),
        _ => None,
    }
}

/// Model field → Word field instruction.
fn field_instr(field: &str) -> String {
    let (kind, arg) = field.split_once(' ').unwrap_or((field, ""));
    let quoted = |a: &str| format!("\"{}\"", a.replace('"', "'"));
    match kind {
        "pages" => "NUMPAGES".into(),
        "date" => r#"DATE \@ "dd.MM.yyyy""#.into(),
        "author" => "AUTHOR".into(),
        "title" => "TITLE".into(),
        "filename" => "FILENAME".into(),
        "seq" => format!(r"SEQ {arg} \* ARABIC"),
        "ref" => format!(r"REF {arg} \h"),
        "merge" => format!(
            "MERGEFIELD {}",
            if arg.contains(' ') {
                quoted(arg)
            } else {
                arg.to_string()
            }
        ),
        "xe" => format!("XE {}", quoted(arg)),
        "cite" => format!(r"CITATION {arg} \l 1031"),
        _ => "PAGE".into(),
    }
}

/// Stable bookmark id from its name (ids must be unique per document).
fn bookmark_id(name: &str) -> u32 {
    let mut h: u32 = 2166136261;
    for b in name.bytes() {
        h = (h ^ u32::from(b)).wrapping_mul(16777619);
    }
    h % 1_000_000 + 1000
}

fn hyperlink_instr(instr: &str) -> Option<String> {
    let rest = instr.trim().strip_prefix("HYPERLINK")?.trim();
    let url = rest.split('"').nth(1)?;
    Some(url.to_string())
}

/// Merge adjacent text runs with identical formatting (Word splits runs
/// for spell checking and revision tracking).
fn merge_text(mut inlines: Vec<Inline>) -> Vec<Inline> {
    inlines.retain(|i| !matches!(i, Inline::Text { text, .. } if text.is_empty()));
    inlines.dedup_by(|next, kept| match (kept, next) {
        (
            Inline::Text { text, marks },
            Inline::Text {
                text: more,
                marks: m,
            },
        ) if marks == m => {
            text.push_str(more);
            true
        }
        _ => false,
    });
    inlines
}

/// About how many bytes a copy of the blocks takes, pictures included.
pub(crate) fn weight(blocks: &[Block]) -> usize {
    let len = |t: &Option<String>| t.as_ref().map_or(0, String::len);
    let inline = |i: &Inline| match i {
        Inline::Text { text, marks } => text.len() + marks.weight(),
        Inline::Image { src, alt, .. } => src.len() + alt.len(),
        Inline::Field { field, result } => field.len() + result.len(),
        Inline::Bookmark { name, .. } => name.len(),
        Inline::Control {
            title,
            value,
            items,
            format,
            marks,
            ..
        } => {
            let items = items.iter().map(|i| size_of::<String>() + i.len());
            title.len() + value.len() + format.len() + items.sum::<usize>() + marks.weight()
        }
        Inline::Math { omml, .. } => omml.len(),
        Inline::Shape { text, .. } | Inline::Footnote { text, .. } => text.len(),
        Inline::Break | Inline::ColumnBreak | Inline::Tab => 0,
    };
    let block = |b: &Block| match b {
        Block::Paragraph(p) => {
            let content = p.content.iter().map(|i| size_of::<Inline>() + inline(i));
            content.sum()
        }
        Block::Table(t) => {
            let cells = t.rows.iter().flat_map(|r| &r.cells);
            let cells: usize = cells.map(|c| size_of::<Cell>() + weight(&c.blocks)).sum();
            size_of::<Row>() * t.rows.len() + size_of::<f64>() * t.columns_mm.len() + cells
        }
        Block::Columns { blocks, .. } => weight(blocks),
        Block::Toc { title, entries, .. } => {
            let entries = entries.iter().map(|e| size_of::<TocEntry>() + e.text.len());
            len(title) + entries.sum::<usize>()
        }
        Block::Index { entries } => {
            let len = |e: &IndexEntry| size_of::<IndexEntry>() + e.term.len() + e.pages.len();
            entries.iter().map(len).sum()
        }
        Block::Bibliography { title, entries } => {
            let entries = entries.iter().map(|e| size_of::<String>() + e.len());
            len(title) + entries.sum::<usize>()
        }
        Block::SectionBreak { .. } | Block::PageBreak => 0,
    };
    blocks.iter().map(|b| size_of::<Block>() + block(b)).sum()
}

// --------------------------------------------------------------- writing --

const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w10="urn:schemas-microsoft-com:office:word" mc:Ignorable="w14 wps""#;

struct Writer<'a> {
    /// Page setup of the last section (for column sections).
    page: PageSetup,
    /// `w:pgBorders` of the document, if any.
    page_borders: Option<String>,
    /// The next section starts without a page break (after columns).
    continuous_next: bool,
    pkg: &'a mut PackageWriter,
    /// Relationships of the part being written: (id, type, target, external).
    rels: Vec<(String, String, String, bool)>,
    /// Their ids by type and target.
    rel_ids: HashMap<(&'static str, String), String>,
    drawing_id: &'a mut usize,
    /// Ordered lists get their own numbering instance so each restarts at 1.
    ordered_nums: &'a mut usize,
    current_ordered: Option<usize>,
    /// Footnote texts in order (id = index + 1).
    footnotes: &'a mut Vec<String>,
    endnotes: &'a mut Vec<String>,
    /// Comments of the body; headers and footers have none.
    comments: CommentRanges,
    covered: &'a mut Covered,
    /// Header/footer references of each section, and the section being written.
    section_refs: Vec<String>,
    section_no: usize,
    different_first: bool,
    /// Revision ids must be unique in the document.
    revision_id: &'a mut u32,
    /// Content width, for the right tab of TOC entries.
    content_twips: i64,
}

impl Writer<'_> {
    fn rel(&mut self, kind: &'static str, target: String, external: bool) -> String {
        let next = self.rels.len() + 10;
        let rels = &mut self.rels;
        self.rel_ids
            .entry((kind, target))
            .or_insert_with_key(|(kind, target)| {
                let id = format!("rId{next}");
                rels.push((id.clone(), kind.to_string(), target.clone(), external));
                id
            })
            .clone()
    }

    fn blocks(&mut self, blocks: &[Block], out: &mut String) {
        for b in blocks {
            match b {
                Block::Paragraph(p) => self.paragraph(p, out),
                Block::Toc {
                    title,
                    entries,
                    caption,
                } => {
                    self.current_ordered = None;
                    self.toc(title.as_deref(), entries, caption.as_deref(), out);
                }
                Block::Index { entries } => {
                    self.current_ordered = None;
                    self.index(entries, out);
                }
                Block::Bibliography { title, entries } => {
                    self.current_ordered = None;
                    self.bibliography(title.as_deref(), entries, out);
                }
                Block::Table(t) => {
                    self.current_ordered = None;
                    self.table(t, out);
                }
                Block::PageBreak => out.push_str(r#"<w:p><w:r><w:br w:type="page"/></w:r></w:p>"#),
                Block::SectionBreak { page } => {
                    self.current_ordered = None;
                    out.push_str(&format!(
                        "<w:p><w:pPr><w:sectPr>{}{}</w:sectPr></w:pPr></w:p>",
                        self.section_refs
                            .get(self.section_no)
                            .cloned()
                            .unwrap_or_default(),
                        self.with_decoration(&sect_props(
                            page,
                            self.different_first,
                            !self.continuous_next
                        ))
                    ));
                    self.section_no += 1;
                    self.continuous_next = false;
                }
                Block::Columns {
                    count,
                    gap_mm,
                    line,
                    blocks,
                } => {
                    self.current_ordered = None;
                    // The text before ends in its own section; the columns
                    // form a continuous section whose properties follow them.
                    let page = PageSetup {
                        start: None,
                        ..self.page.clone()
                    };
                    let mut before =
                        self.with_decoration(&sect_props(&page, self.different_first, false));
                    if self.continuous_next {
                        before = format!(r#"<w:type w:val="continuous"/>{before}"#);
                    }
                    out.push_str(&format!(
                        "<w:p><w:pPr><w:sectPr>{}{before}</w:sectPr></w:pPr></w:p>",
                        self.columns_refs()
                    ));
                    self.blocks(blocks, out);
                    self.current_ordered = None;
                    let cols = format!(
                        r#"<w:cols w:num="{}" w:space="{}"{}/>"#,
                        count.clamp(&1, &10),
                        mm_to_twips(*gap_mm),
                        if *line { r#" w:sep="1""# } else { "" }
                    );
                    let props = self
                        .with_decoration(&sect_props(&page, self.different_first, false))
                        .replace(r#"<w:cols w:space="708"/>"#, &cols);
                    out.push_str(&format!(
                        r#"<w:p><w:pPr><w:sectPr>{}<w:type w:val="continuous"/>{props}</w:sectPr></w:pPr></w:p>"#,
                        self.columns_refs()
                    ));
                    self.continuous_next = true;
                }
            }
        }
    }

    /// Page border of the document added to a section's properties.
    fn with_decoration(&self, props: &str) -> String {
        match &self.page_borders {
            Some(b) => insert_page_borders(props, b),
            None => props.to_string(),
        }
    }

    /// An inline element with the comment ranges that start and end with it.
    fn commented(&mut self, i: &Inline, link: bool, out: &mut String) {
        for id in self.comments.start(i) {
            out.push_str(&format!(r#"<w:commentRangeStart w:id="{id}"/>"#));
        }
        self.inline(i, link, out);
        for id in self.comments.end(i) {
            out.push_str(&format!(r#"<w:commentRangeEnd w:id="{id}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="{id}"/></w:r>"#));
        }
    }

    /// Paragraphs of a generated list inside one complex field.
    fn field_list(
        &mut self,
        instr: &str,
        style: &str,
        lines: &[(String, String)],
        empty: &str,
        out: &mut String,
    ) {
        let begin = format!(
            r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>"#,
            esc(instr)
        );
        let end = r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#;
        let tab = format!(
            r#"<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="{}"/></w:tabs>"#,
            self.content_twips
        );
        if lines.is_empty() {
            out.push_str(&format!(r#"<w:p><w:pPr><w:pStyle w:val="{style}"/></w:pPr>{begin}<w:r><w:t>{}</w:t></w:r>{end}</w:p>"#, esc(empty)));
            return;
        }
        for (i, (text, right)) in lines.iter().enumerate() {
            out.push_str(&format!(
                r#"<w:p><w:pPr><w:pStyle w:val="{style}"/>{}</w:pPr>"#,
                if right.is_empty() { "" } else { tab.as_str() }
            ));
            if i == 0 {
                out.push_str(&begin);
            }
            out.push_str(&format!(
                r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r>"#,
                esc(text)
            ));
            if !right.is_empty() {
                out.push_str(&format!(
                    r#"<w:r><w:tab/></w:r><w:r><w:t>{}</w:t></w:r>"#,
                    esc(right)
                ));
            }
            if i + 1 == lines.len() {
                out.push_str(end);
            }
            out.push_str("</w:p>");
        }
    }

    fn index(&mut self, entries: &[IndexEntry], out: &mut String) {
        let lines: Vec<(String, String)> = entries
            .iter()
            .map(|e| (e.term.clone(), e.pages.clone()))
            .collect();
        self.field_list(
            r#"INDEX \e "	" \c "1" \z "1031""#,
            "Index1",
            &lines,
            &ondura_i18n::tr!("Keine Indexeinträge gefunden."),
            out,
        );
    }

    fn bibliography(&mut self, title: Option<&str>, entries: &[String], out: &mut String) {
        out.push_str(r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Bibliographies"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>"#);
        out.push_str(&format!(r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#, esc(title.unwrap_or("Literaturverzeichnis"))));
        let lines: Vec<(String, String)> =
            entries.iter().map(|e| (e.clone(), String::new())).collect();
        self.field_list(
            r#"BIBLIOGRAPHY \l 1031"#,
            "Bibliography",
            &lines,
            &ondura_i18n::tr!("Im aktuellen Dokument sind keine Quellen vorhanden."),
            out,
        );
        out.push_str("</w:sdtContent></w:sdt>");
    }

    fn toc(
        &mut self,
        title: Option<&str>,
        entries: &[TocEntry],
        caption: Option<&str>,
        out: &mut String,
    ) {
        if let Some(label) = caption {
            // Table of figures: a plain TOC field over the caption label.
            if let Some(t) = title {
                out.push_str(&format!(r#"<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr><w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#, esc(t)));
            }
            let lines: Vec<(String, String)> = entries
                .iter()
                .map(|e| (e.text.clone(), e.page.to_string()))
                .collect();
            self.field_list(
                &format!(r#"TOC \h \z \c "{}""#, label.replace('"', "'")),
                "TableofFigures",
                &lines,
                "Es konnten keine Einträge für ein Abbildungsverzeichnis gefunden werden.",
                out,
            );
            return;
        }
        out.push_str(r#"<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>"#);
        if let Some(t) = title {
            out.push_str(&format!(r#"<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr><w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#, esc(t)));
        }
        let begin = r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \o "1-3" \h \z \u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>"#;
        let end = r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#;
        if entries.is_empty() {
            let none = ondura_i18n::tr!("Keine Einträge für das Inhaltsverzeichnis gefunden.");
            out.push_str(&format!(
                r#"<w:p>{begin}<w:r><w:t>{none}</w:t></w:r>{end}</w:p>"#
            ));
        }
        for (i, e) in entries.iter().enumerate() {
            out.push_str(&format!(
                r#"<w:p><w:pPr><w:pStyle w:val="TOC{}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="{}"/></w:tabs></w:pPr>"#,
                e.level.clamp(1, 9),
                self.content_twips
            ));
            if i == 0 {
                out.push_str(begin);
            }
            out.push_str(&format!(r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>{}</w:t></w:r>"#, esc(&e.text), e.page));
            if i + 1 == entries.len() {
                out.push_str(end);
            }
            out.push_str("</w:p>");
        }
        out.push_str("</w:sdtContent></w:sdt>");
    }

    fn paragraph(&mut self, p: &Paragraph, out: &mut String) {
        // Drop cap: Word keeps the first letter in a framed paragraph of its own.
        if let Some(lines) = p.drop_cap.filter(|l| *l >= 2)
            && let Some(Inline::Text { text, marks }) = p.content.first()
            && let Some(first) = text.chars().next()
        {
            let lines = lines.min(10) as i64;
            let mut m = marks.clone();
            m.size = Some((lines as f64) * 17.5);
            out.push_str(&format!(
                r#"<w:p><w:pPr><w:keepNext/><w:framePr w:dropCap="drop" w:lines="{lines}" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/><w:spacing w:after="0" w:line="{}" w:lineRule="exact"/><w:textAlignment w:val="baseline"/></w:pPr><w:r>"#,
                lines * 269
            ));
            let mut props = String::new();
            run_props(&m, false, &mut props);
            out.push_str(&props.replacen("</w:rPr>", r#"<w:position w:val="-6"/></w:rPr>"#, 1));
            if !props.contains("<w:rPr>") {
                out.push_str(r#"<w:rPr><w:position w:val="-6"/></w:rPr>"#);
            }
            out.push_str(&format!(
                r#"<w:t>{}</w:t></w:r></w:p>"#,
                esc(&first.to_string())
            ));
            let mut rest = p.clone();
            rest.drop_cap = None;
            if let Some(Inline::Text { text, .. }) = rest.content.first_mut() {
                *text = text.chars().skip(1).collect();
            }
            return self.paragraph(&rest, out);
        }
        out.push_str("<w:p><w:pPr>");
        let style = match p.style.as_deref() {
            Some(s) if s.starts_with("heading") => Some(format!(
                "Heading{}",
                s[7..].parse::<u8>().unwrap_or(1).clamp(1, 6)
            )),
            Some("title") => Some("Title".into()),
            Some("subtitle") => Some("Subtitle".into()),
            Some("quote") => Some("Quote".into()),
            Some("code") => Some("Code".into()),
            Some("caption") => Some("Caption".into()),
            _ if p.list.is_some() => Some("ListParagraph".into()),
            _ => None,
        };
        if let Some(s) = style {
            out.push_str(&format!(r#"<w:pStyle w:val="{s}"/>"#));
        }
        if let Some(l) = p.list {
            let num = if l.ordered {
                let n = *self.current_ordered.get_or_insert_with(|| {
                    *self.ordered_nums += 1;
                    *self.ordered_nums
                });
                n + 1
            } else {
                1
            };
            out.push_str(&format!(
                r#"<w:numPr><w:ilvl w:val="{}"/><w:numId w:val="{num}"/></w:numPr>"#,
                l.level.min(8)
            ));
        } else {
            self.current_ordered = None;
        }
        if p.suppress_line_numbers {
            out.push_str("<w:suppressLineNumbers/>");
        }
        if let Some(b) = p.border.as_deref() {
            let side =
                |k: &str| format!(r#"<w:{k} w:val="single" w:sz="6" w:space="1" w:color="auto"/>"#);
            let sides: &[&str] = match b {
                "box" => &["top", "left", "bottom", "right"],
                "top" => &["top"],
                "bottom" => &["bottom"],
                _ => &["top", "bottom"],
            };
            out.push_str("<w:pBdr>");
            for k in sides {
                out.push_str(&side(k));
            }
            out.push_str("</w:pBdr>");
        }
        if p.space_before_pt.is_some() || p.space_after_pt.is_some() || p.line_height.is_some() {
            out.push_str("<w:spacing");
            if let Some(b) = p.space_before_pt {
                out.push_str(&format!(r#" w:before="{}""#, (b * 20.0).round() as i64));
            }
            if let Some(a) = p.space_after_pt {
                out.push_str(&format!(r#" w:after="{}""#, (a * 20.0).round() as i64));
            }
            if let Some(l) = p.line_height {
                out.push_str(&format!(
                    r#" w:line="{}" w:lineRule="auto""#,
                    (l * 240.0).round() as i64
                ));
            }
            out.push_str("/>");
        }
        if (p.list.is_none() && (!is_zero(&p.indent_mm) || !is_zero(&p.first_line_mm)))
            || !is_zero(&p.right_indent_mm)
        {
            out.push_str("<w:ind");
            if p.list.is_none() {
                out.push_str(&format!(r#" w:left="{}""#, mm_to_twips(p.indent_mm)));
            }
            if !is_zero(&p.right_indent_mm) {
                out.push_str(&format!(r#" w:right="{}""#, mm_to_twips(p.right_indent_mm)));
            }
            if p.list.is_none() && p.first_line_mm < 0.0 {
                out.push_str(&format!(
                    r#" w:hanging="{}""#,
                    mm_to_twips(-p.first_line_mm)
                ));
            } else if p.list.is_none() && p.first_line_mm > 0.0 {
                out.push_str(&format!(
                    r#" w:firstLine="{}""#,
                    mm_to_twips(p.first_line_mm)
                ));
            }
            out.push_str("/>");
        }
        match p.align.as_deref() {
            Some("center") => out.push_str(r#"<w:jc w:val="center"/>"#),
            Some("right") => out.push_str(r#"<w:jc w:val="right"/>"#),
            Some("justify") => out.push_str(r#"<w:jc w:val="both"/>"#),
            _ => {}
        }
        out.push_str("</w:pPr>");
        let mut i = 0;
        while i < p.content.len() {
            // Group a hyperlink's runs.
            if let Inline::Text {
                marks: Marks {
                    link: Some(url), ..
                },
                ..
            } = &p.content[i]
            {
                let url = url.clone();
                let mut j = i;
                while j < p.content.len()
                    && matches!(&p.content[j], Inline::Text { marks, .. } if marks.link.as_deref() == Some(url.as_str()))
                {
                    j += 1;
                }
                if let Some(anchor) = url.strip_prefix('#') {
                    out.push_str(&format!(r#"<w:hyperlink w:anchor="{}">"#, esc(anchor)));
                } else {
                    let id = self.rel(package::REL_HYPERLINK, url.clone(), true);
                    out.push_str(&format!(r#"<w:hyperlink r:id="{id}">"#));
                }
                for inl in &p.content[i..j] {
                    self.commented(inl, true, out);
                }
                out.push_str("</w:hyperlink>");
                i = j;
            } else {
                self.commented(&p.content[i], false, out);
                i += 1;
            }
        }
        out.push_str("</w:p>");
    }

    fn inline(&mut self, i: &Inline, link: bool, out: &mut String) {
        match i {
            Inline::Text { text, marks } => {
                let (wrap, tag) = match (&marks.ins, &marks.del) {
                    (_, Some(r)) => (Some(("w:del", r)), "w:delText"),
                    (Some(r), None) => (Some(("w:ins", r)), "w:t"),
                    _ => (None, "w:t"),
                };
                if let Some((w, r)) = wrap {
                    *self.revision_id += 1;
                    out.push_str(&format!(
                        r#"<{w} w:id="{}" w:author="{}""#,
                        self.revision_id,
                        esc(if r.author.is_empty() {
                            "Ondura"
                        } else {
                            &r.author
                        })
                    ));
                    if !r.date.is_empty() {
                        out.push_str(&format!(r#" w:date="{}""#, esc(&r.date)));
                    }
                    out.push('>');
                }
                for (n, line) in text.split('\n').enumerate() {
                    out.push_str("<w:r>");
                    run_props(marks, link, out);
                    if n > 0 {
                        out.push_str("<w:br/>");
                    }
                    for (k, part) in line.split('\t').enumerate() {
                        if k > 0 {
                            out.push_str("<w:tab/>");
                        }
                        if !part.is_empty() {
                            out.push_str(&format!(
                                r#"<{tag} xml:space="preserve">{}</{tag}>"#,
                                esc(part)
                            ));
                        }
                    }
                    out.push_str("</w:r>");
                }
                if let Some((w, _)) = wrap {
                    out.push_str(&format!("</{w}>"));
                }
            }
            Inline::Footnote {
                text,
                endnote: true,
            } => {
                self.endnotes.push(text.clone());
                out.push_str(&format!(r#"<w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteReference w:id="{}"/></w:r>"#, self.endnotes.len()));
            }
            Inline::Footnote { text, .. } => {
                self.footnotes.push(text.clone());
                out.push_str(&format!(r#"<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{}"/></w:r>"#, self.footnotes.len()));
            }
            Inline::Control {
                kind,
                title,
                value,
                checked,
                items,
                format,
                placeholder,
                marks,
            } => {
                *self.drawing_id += 1;
                out.push_str("<w:sdt><w:sdtPr>");
                run_props(marks, false, out);
                if !title.is_empty() {
                    out.push_str(&format!(
                        r#"<w:alias w:val="{0}"/><w:tag w:val="{0}"/>"#,
                        esc(title)
                    ));
                }
                out.push_str(&format!(
                    r#"<w:id w:val="{}"/>"#,
                    100_000 + *self.drawing_id
                ));
                if *placeholder {
                    out.push_str("<w:showingPlcHdr/>");
                }
                let shown = match kind.as_str() {
                    "checkbox" => {
                        out.push_str(&format!(r#"<w14:checkbox><w14:checked w14:val="{}"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>"#, u8::from(*checked)));
                        if *checked { "☒" } else { "☐" }.to_string()
                    }
                    "dropdown" => {
                        out.push_str("<w:dropDownList>");
                        for i in items {
                            out.push_str(&format!(
                                r#"<w:listItem w:displayText="{0}" w:value="{0}"/>"#,
                                esc(i)
                            ));
                        }
                        out.push_str("</w:dropDownList>");
                        value.clone()
                    }
                    "date" => {
                        let f = if format.is_empty() {
                            "dd.MM.yyyy"
                        } else {
                            format
                        };
                        out.push_str(&format!(r#"<w:date><w:dateFormat w:val="{}"/><w:lid w:val="de-DE"/><w:storeMappedDataAs w:val="dateTime"/><w:calendar w:val="gregorian"/></w:date>"#, esc(f)));
                        value.clone()
                    }
                    _ => {
                        out.push_str("<w:text/>");
                        value.clone()
                    }
                };
                out.push_str("</w:sdtPr><w:sdtContent><w:r>");
                run_props(marks, false, out);
                out.push_str(&format!(
                    r#"<w:t xml:space="preserve">{}</w:t></w:r></w:sdtContent></w:sdt>"#,
                    esc(&shown)
                ));
            }
            Inline::Break => out.push_str("<w:r><w:br/></w:r>"),
            Inline::ColumnBreak => out.push_str(r#"<w:r><w:br w:type="column"/></w:r>"#),
            Inline::Tab => out.push_str("<w:r><w:tab/></w:r>"),
            Inline::Math { omml, display } => {
                // Only an m:oMath element is accepted (the app generates it).
                let omml = omml.trim();
                if omml.starts_with("<m:oMath") && !omml.starts_with("<m:oMathPara") {
                    if *display {
                        out.push_str(&format!("<m:oMathPara>{omml}</m:oMathPara>"));
                    } else {
                        out.push_str(omml);
                    }
                }
            }
            Inline::Shape {
                kind,
                width_mm,
                height_mm,
                fill,
                line,
                text,
                wrap,
            } => {
                *self.drawing_id += 1;
                let n = *self.drawing_id;
                let (cx, cy) = (mm_to_emu(*width_mm), mm_to_emu(*height_mm));
                let prst = match kind.as_str() {
                    "textBox" => "rect",
                    k
                    @ ("roundRect" | "ellipse" | "triangle" | "rightArrow" | "star5" | "line") => k,
                    _ => "rect",
                };
                let solid =
                    |c: &Option<String>| match c.as_deref().and_then(|c| c.strip_prefix('#')) {
                        Some(hex) => format!(
                            r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#,
                            esc(hex)
                        ),
                        None => "<a:noFill/>".into(),
                    };
                let mut body = String::new();
                if !text.is_empty() {
                    body.push_str("<wps:txbx><w:txbxContent>");
                    for l in text.split('\n') {
                        body.push_str(&format!(r#"<w:p><w:pPr><w:jc w:val="{}"/></w:pPr><w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#, if kind == "textBox" { "left" } else { "center" }, esc(l)));
                    }
                    body.push_str("</w:txbxContent></wps:txbx>");
                }
                let shape = format!(
                    r#"<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr{}/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="{prst}"><a:avLst/></a:prstGeom>{}<a:ln w="12700">{}</a:ln></wps:spPr>{body}<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="{}"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic>"#,
                    if kind == "textBox" {
                        r#" txBox="1""#
                    } else {
                        ""
                    },
                    solid(fill),
                    solid(line),
                    if kind == "textBox" { "t" } else { "ctr" },
                );
                let doc_pr = format!(
                    r#"<wp:docPr id="{n}" name="{} {n}"/>"#,
                    if kind == "textBox" {
                        "Textfeld"
                    } else {
                        "Form"
                    }
                );
                if wrap == "left" || wrap == "right" {
                    out.push_str(&format!(
                        r#"<w:r><w:drawing><wp:anchor distT="45720" distB="45720" distL="114300" distR="114300" simplePos="0" relativeHeight="{}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>{wrap}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/>{doc_pr}<wp:cNvGraphicFramePr/>{shape}</wp:anchor></w:drawing></w:r>"#,
                        251_659_264 + n
                    ));
                } else {
                    out.push_str(&format!(
                        r#"<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>{doc_pr}<wp:cNvGraphicFramePr/>{shape}</wp:inline></w:drawing></w:r>"#
                    ));
                }
            }
            Inline::Field { field, result } => {
                let instr = esc(&field_instr(field));
                if field.starts_with("xe ") {
                    out.push_str(&format!(r#"<w:fldSimple w:instr=" {instr} "/>"#));
                } else {
                    let shown = if result.is_empty() {
                        match field.strip_prefix("merge ") {
                            Some(col) => format!("«{col}»"),
                            None => "1".into(),
                        }
                    } else {
                        result.clone()
                    };
                    out.push_str(&format!(r#"<w:fldSimple w:instr=" {instr} "><w:r><w:t xml:space="preserve">{}</w:t></w:r></w:fldSimple>"#, esc(&shown)));
                }
            }
            Inline::Bookmark { name, end } => {
                let id = bookmark_id(name);
                if *end {
                    out.push_str(&format!(r#"<w:bookmarkEnd w:id="{id}"/>"#));
                } else {
                    out.push_str(&format!(
                        r#"<w:bookmarkStart w:id="{id}" w:name="{}"/>"#,
                        esc(name)
                    ));
                }
            }
            Inline::Image {
                src,
                width,
                height,
                alt,
            } => {
                let Some((mime, data)) = package::parse_data_url(src) else {
                    return;
                };
                let file = self.pkg.add_media("word/media", "image", &mime, data);
                let id = self.rel(package::REL_IMAGE, format!("media/{file}"), false);
                *self.drawing_id += 1;
                let n = *self.drawing_id;
                let (cx, cy) = (px_to_emu(*width), px_to_emu(*height));
                out.push_str(&format!(
                    r#"<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="{n}" name="Bild {n}" descr="{alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{n}" name="Bild {n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"#,
                    alt = esc(alt)
                ));
            }
        }
    }

    fn table(&mut self, t: &Table, out: &mut String) {
        let merged = self.covered.fits(t);
        let col_span = |c: &Cell| {
            if merged {
                c.col_span.max(1) as usize
            } else {
                1
            }
        };
        let cols = t
            .rows
            .iter()
            .map(|r| r.cells.iter().map(col_span).sum::<usize>())
            .max()
            .unwrap_or(1)
            .max(t.columns_mm.len())
            .max(1);
        out.push_str(r#"<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr><w:tblGrid>"#);
        // Where each column starts, and the last one ends.
        let mut edges = vec![0.0];
        for i in 0..cols {
            let w = t.columns_mm.get(i).copied().unwrap_or(160.0 / cols as f64);
            out.push_str(&format!(r#"<w:gridCol w:w="{}"/>"#, mm_to_twips(w)));
            edges.push(edges[i] + w);
        }
        let width = |col: usize, span: usize| {
            mm_to_twips(edges[(col + span).min(cols)] - edges[col.min(cols - 1)])
        };
        out.push_str("</w:tblGrid>");
        // grid column → (rows still covered, col span)
        let mut active: HashMap<usize, (u32, usize)> = HashMap::new();
        for row in &t.rows {
            out.push_str("<w:tr>");
            if row.header || row.height_mm.is_some() {
                out.push_str("<w:trPr>");
                if let Some(h) = row.height_mm {
                    out.push_str(&format!(
                        r#"<w:cantSplit/><w:trHeight w:val="{}" w:hRule="exact"/>"#,
                        mm_to_twips(h)
                    ));
                }
                if row.header {
                    out.push_str("<w:tblHeader/>");
                }
                out.push_str("</w:trPr>");
            }
            let mut cells = row.cells.iter();
            let mut col = 0usize;
            loop {
                if let Some(&(left, span)) = active.get(&col) {
                    out.push_str(&format!(
                        r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/>"#,
                        width(col, span)
                    ));
                    if span > 1 {
                        out.push_str(&format!(r#"<w:gridSpan w:val="{span}"/>"#));
                    }
                    out.push_str("<w:vMerge/></w:tcPr><w:p/></w:tc>");
                    if left <= 1 {
                        active.remove(&col);
                    } else {
                        active.insert(col, (left - 1, span));
                    }
                    col += span;
                    continue;
                }
                let Some(cell) = cells.next() else { break };
                let span = col_span(cell);
                out.push_str(&format!(
                    r#"<w:tc><w:tcPr><w:tcW w:w="{}" w:type="dxa"/>"#,
                    width(col, span)
                ));
                if span > 1 {
                    out.push_str(&format!(r#"<w:gridSpan w:val="{span}"/>"#));
                }
                if cell.row_span > 1 && merged {
                    out.push_str(r#"<w:vMerge w:val="restart"/>"#);
                    active.insert(col, (cell.row_span - 1, span));
                }
                if let Some(bg) = &cell.background {
                    out.push_str(&format!(
                        r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#,
                        esc(bg.trim_start_matches('#'))
                    ));
                }
                out.push_str("</w:tcPr>");
                let saved = self.current_ordered.take();
                self.blocks(&cell.blocks, out);
                self.current_ordered = saved;
                // A cell must end with a paragraph.
                if !matches!(cell.blocks.last(), Some(Block::Paragraph(_))) {
                    out.push_str("<w:p/>");
                }
                out.push_str("</w:tc>");
                col += span;
            }
            out.push_str("</w:tr>");
        }
        out.push_str("</w:tbl>");
    }
}

fn run_props(m: &Marks, link: bool, out: &mut String) {
    let format = Marks {
        comment: None,
        ins: None,
        del: None,
        link: None,
        ..m.clone()
    };
    if format.is_plain() && !link {
        return;
    }
    out.push_str("<w:rPr>");
    if link {
        out.push_str(r#"<w:rStyle w:val="Hyperlink"/>"#);
    }
    if let Some(f) = &m.font {
        let f = esc(f);
        out.push_str(&format!(
            r#"<w:rFonts w:ascii="{f}" w:hAnsi="{f}" w:cs="{f}"/>"#
        ));
    }
    if m.bold {
        out.push_str("<w:b/><w:bCs/>");
    }
    if m.italic {
        out.push_str("<w:i/><w:iCs/>");
    }
    if m.strike {
        out.push_str("<w:strike/>");
    }
    if let Some(c) = &m.color {
        out.push_str(&format!(
            r#"<w:color w:val="{}"/>"#,
            esc(c.trim_start_matches('#'))
        ));
    }
    if let Some(s) = m.size.filter(|s| *s > 0.0) {
        let hp = (s * 2.0).round() as i64;
        out.push_str(&format!(r#"<w:sz w:val="{hp}"/><w:szCs w:val="{hp}"/>"#));
    }
    let named = m.highlight.as_ref().and_then(|h| {
        HIGHLIGHTS
            .iter()
            .find(|(_, c)| c.eq_ignore_ascii_case(h))
            .map(|(n, _)| *n)
    });
    if let Some(n) = named {
        out.push_str(&format!(r#"<w:highlight w:val="{n}"/>"#));
    }
    if m.underline {
        out.push_str(r#"<w:u w:val="single"/>"#);
    }
    if let (None, Some(h)) = (named, &m.highlight) {
        out.push_str(&format!(
            r#"<w:shd w:val="clear" w:color="auto" w:fill="{}"/>"#,
            esc(h.trim_start_matches('#'))
        ));
    }
    if m.superscript {
        out.push_str(r#"<w:vertAlign w:val="superscript"/>"#);
    } else if m.subscript {
        out.push_str(r#"<w:vertAlign w:val="subscript"/>"#);
    }
    out.push_str("</w:rPr>");
}

/// Page size, margins and first-page flag of a `w:sectPr` (after the
/// header/footer references). `next_page` marks a section that ends inside
/// the document.
fn sect_props(p: &PageSetup, different_first: bool, next_page: bool) -> String {
    let different_first = p.title_page.unwrap_or(different_first);
    let landscape = p.width_mm > p.height_mm;
    let start = match p.start.as_deref() {
        Some(t @ ("continuous" | "evenPage" | "oddPage" | "nextColumn")) => {
            format!(r#"<w:type w:val="{t}"/>"#)
        }
        _ if next_page => r#"<w:type w:val="nextPage"/>"#.to_string(),
        _ => String::new(),
    };
    let line_numbers = p
        .line_numbers
        .as_ref()
        .map(|l| {
            format!(
                r#"<w:lnNumType w:countBy="{}"{}{} w:restart="{}"/>"#,
                l.count_by.max(1),
                if l.start > 1 {
                    format!(r#" w:start="{}""#, l.start - 1)
                } else {
                    String::new()
                },
                l.distance_mm
                    .map(|d| format!(r#" w:distance="{}""#, mm_to_twips(d)))
                    .unwrap_or_default(),
                match l.restart.as_str() {
                    "continuous" => "continuous",
                    "newSection" => "newSection",
                    _ => "newPage",
                }
            )
        })
        .unwrap_or_default();
    let v_align = match p.v_align.as_deref() {
        Some(v @ ("center" | "both" | "bottom")) => format!(r#"<w:vAlign w:val="{v}"/>"#),
        _ => String::new(),
    };
    // The page border (Writer::with_decoration) goes in front of <w:cols>,
    // so the line numbers stay between it and the columns.
    format!(
        r#"{start}<w:pgSz w:w="{}" w:h="{}"{}/><w:pgMar w:top="{}" w:right="{}" w:bottom="{}" w:left="{}" w:header="{}" w:footer="{}" w:gutter="{}"/>{line_numbers}<w:cols w:space="708"/>{v_align}{}"#,
        mm_to_twips(p.width_mm),
        mm_to_twips(p.height_mm),
        if landscape {
            r#" w:orient="landscape""#
        } else {
            ""
        },
        mm_to_twips(p.margin_top_mm),
        mm_to_twips(p.margin_right_mm),
        mm_to_twips(p.margin_bottom_mm),
        mm_to_twips(p.margin_left_mm),
        mm_to_twips(p.header_mm),
        mm_to_twips(p.footer_mm),
        mm_to_twips(p.gutter_mm),
        if different_first { "<w:titlePg/>" } else { "" },
    )
}

/// `w:pgBorders` in its place in section properties: after `w:pgMar`,
/// before the line numbers and columns.
fn insert_page_borders(props: &str, borders: &str) -> String {
    let at = props
        .find("<w:lnNumType")
        .or_else(|| props.find("<w:cols"))
        .unwrap_or(props.len());
    format!("{}{borders}{}", &props[..at], &props[at..])
}

/// Serialise a document as .docx.
pub fn write(doc: &Document) -> Result<Vec<u8>> {
    // A first-page header exists when the document or a section uses one.
    let any_first = doc.different_first
        || doc
            .blocks
            .iter()
            .any(|b| matches!(b, Block::SectionBreak { page } if page.title_page == Some(true)));
    let mut pkg = PackageWriter::new();
    let mut drawing = 0usize;
    let mut ordered = 0usize;
    let mut footnotes: Vec<String> = Vec::new();
    let mut endnotes: Vec<String> = Vec::new();
    let mut revision = 0u32;
    let mut covered = Covered::default();
    // Header/footer parts get rId4… in the order below: those of the first
    // section (the document's, unless it has its own), then those of later
    // sections that are not linked to the section before.
    let sections: Vec<&PageSetup> = doc
        .blocks
        .iter()
        .filter_map(|b| match b {
            Block::SectionBreak { page } => Some(page),
            _ => None,
        })
        .chain(std::iter::once(&doc.page))
        .collect();
    let base = [
        &doc.header,
        &doc.footer,
        &doc.header_first,
        &doc.footer_first,
        &doc.header_even,
        &doc.footer_even,
    ];
    // (blocks, kind, which, section)
    let mut hf_wanted: Vec<(&Vec<Block>, &'static str, &'static str, usize)> = Vec::new();
    for (s, page) in sections.iter().enumerate() {
        for (i, (kind, which, own)) in page.own_headers().into_iter().enumerate() {
            if (which == "first" && !any_first) || (which == "even" && !doc.different_odd_even) {
                continue;
            }
            let blocks = match (s, own) {
                (_, Some(b)) => b,
                (0, None) => base[i],
                _ => continue,
            };
            // A watermark lives in the headers, so they exist with one.
            if s == 0
                && own.is_none()
                && blocks.is_empty()
                && !(kind == "header" && doc.watermark.is_some())
            {
                continue;
            }
            hf_wanted.push((blocks, kind, which, s));
        }
    }
    let mut section_refs = vec![String::new(); sections.len()];
    for (i, (_, kind, which, s)) in hf_wanted.iter().enumerate() {
        section_refs[*s].push_str(&format!(
            r#"<w:{kind}Reference w:type="{which}" r:id="rIdHf{}"/>"#,
            i + 1
        ));
    }
    let content_twips =
        mm_to_twips(doc.page.width_mm - doc.page.margin_left_mm - doc.page.margin_right_mm);
    let page_borders = doc.page_border.as_ref().map(page_borders_xml);

    let mut hf_parts = Vec::new();
    let (mut headers, mut footers) = (0, 0);
    let hf_list: Vec<_> = hf_wanted
        .iter()
        .map(|(blocks, kind, which, _)| {
            let n = if *kind == "header" {
                &mut headers
            } else {
                &mut footers
            };
            *n += 1;
            let tag = if *kind == "header" { "w:hdr" } else { "w:ftr" };
            (*blocks, tag, *kind, format!("{kind}{n}.xml"), *which)
        })
        .collect();
    for (blocks, tag, kind, file, which) in hf_list {
        let watermark = if kind == "header" {
            doc.watermark.as_ref()
        } else {
            None
        };
        let mut w = Writer {
            page: doc.page.clone(),
            page_borders: page_borders.clone(),
            continuous_next: false,
            pkg: &mut pkg,
            rels: Vec::new(),
            rel_ids: HashMap::new(),
            drawing_id: &mut drawing,
            ordered_nums: &mut ordered,
            current_ordered: None,
            footnotes: &mut footnotes,
            endnotes: &mut endnotes,
            section_refs: Vec::new(),
            section_no: 0,
            comments: CommentRanges::default(),
            covered: &mut covered,
            different_first: doc.different_first,
            revision_id: &mut revision,
            content_twips,
        };
        let mut body = String::new();
        if let Some(wm) = watermark {
            body.push_str(&watermark_xml(wm, which));
        }
        w.blocks(blocks, &mut body);
        if !matches!(blocks.last(), Some(Block::Paragraph(_)))
            && !(blocks.is_empty() && watermark.is_some())
        {
            body.push_str("<w:p/>");
        }
        let rels = w.rels;
        if !rels.is_empty() {
            pkg.add(
                &format!("word/_rels/{file}.rels"),
                None,
                package::rels_xml(&rels),
            );
        }
        pkg.add(
            &format!("word/{file}"),
            Some(&format!("application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml")),
            format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><{tag} {NS}>{body}</{tag}>"#),
        );
        hf_parts.push((kind, file.clone(), which));
    }

    let comments = CommentRanges::of(doc);
    // Comments that are anchored in the text.
    let used: HashSet<u32> = comments.left.keys().copied().collect();
    let mut w = Writer {
        page: doc.page.clone(),
        page_borders: page_borders.clone(),
        continuous_next: false,
        pkg: &mut pkg,
        rels: Vec::new(),
        rel_ids: HashMap::new(),
        drawing_id: &mut drawing,
        ordered_nums: &mut ordered,
        current_ordered: None,
        footnotes: &mut footnotes,
        endnotes: &mut endnotes,
        section_refs: section_refs.clone(),
        section_no: 0,
        comments,
        covered: &mut covered,
        different_first: doc.different_first,
        revision_id: &mut revision,
        content_twips,
    };
    let mut body = String::new();
    w.blocks(&doc.blocks, &mut body);
    let w_continuous_end = w.continuous_next;
    let mut rels = w.rels;
    rels.push((
        "rId1".into(),
        package::REL_STYLES.into(),
        "styles.xml".into(),
        false,
    ));
    rels.push((
        "rId2".into(),
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering".into(),
        "numbering.xml".into(),
        false,
    ));
    rels.push((
        "rId3".into(),
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings".into(),
        "settings.xml".into(),
        false,
    ));
    if !doc.sources.is_empty() {
        rels.push((
            "rIdSources".into(),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml".into(),
            "../customXml/item1.xml".into(),
            false,
        ));
    }
    for (i, (kind, file, _)) in hf_parts.iter().enumerate() {
        let id = format!("rIdHf{}", i + 1);
        rels.push((
            id.clone(),
            format!("http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}"),
            file.to_string(),
            false,
        ));
    }
    let mut last = sect_props(&doc.page, doc.different_first, false);
    if let Some(b) = &page_borders {
        last = insert_page_borders(&last, b);
    }
    if w_continuous_end && !last.starts_with("<w:type") {
        last = format!(r#"<w:type w:val="continuous"/>{last}"#);
    }
    let sect = format!(
        "<w:sectPr>{}{last}</w:sectPr>",
        section_refs.last().cloned().unwrap_or_default()
    );
    let ct = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    if !used.is_empty() {
        let mut x =
            format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments {NS}>"#);
        let para_id = |id: u32| format!("{:08X}", 0x1000_0000_u32.wrapping_add(id));
        let written: Vec<&Comment> = doc
            .comments
            .iter()
            .filter(|c| used.contains(&c.id) || c.parent.is_some_and(|p| used.contains(&p)))
            .collect();
        for c in &written {
            x.push_str(&format!(
                r#"<w:comment w:id="{}" w:author="{}""#,
                c.id,
                esc(if c.author.is_empty() {
                    "Ondura"
                } else {
                    &c.author
                })
            ));
            if !c.date.is_empty() {
                x.push_str(&format!(r#" w:date="{}""#, esc(&c.date)));
            }
            let initials: String = c
                .author
                .split_whitespace()
                .filter_map(|w| w.chars().next())
                .collect();
            x.push_str(&format!(r#" w:initials="{}">"#, esc(&initials)));
            let lines: Vec<&str> = c.text.split('\n').collect();
            for (n, line) in lines.iter().enumerate() {
                // The last paragraph's id links the comment in commentsExtended.
                if n + 1 == lines.len() {
                    x.push_str(&format!(
                        r#"<w:p w14:paraId="{}" w14:textId="77777777"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>"#,
                        para_id(c.id)
                    ));
                } else {
                    x.push_str(r#"<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>"#);
                }
                if n == 0 {
                    x.push_str(r#"<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>"#);
                }
                x.push_str(&format!(
                    r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
                    esc(line)
                ));
            }
            x.push_str("</w:comment>");
        }
        x.push_str("</w:comments>");
        pkg.add("word/comments.xml", Some(&format!("{ct}.comments+xml")), x);
        // Threads (replies) and resolved comments.
        if written.iter().any(|c| c.parent.is_some() || c.done) {
            let mut e = String::from(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w15">"#,
            );
            for c in &written {
                let parent = c
                    .parent
                    .map(|p| format!(r#" w15:paraIdParent="{}""#, para_id(p)))
                    .unwrap_or_default();
                e.push_str(&format!(
                    r#"<w15:commentEx w15:paraId="{}"{parent} w15:done="{}"/>"#,
                    para_id(c.id),
                    u8::from(c.done)
                ));
            }
            e.push_str("</w15:commentsEx>");
            pkg.add(
                "word/commentsExtended.xml",
                Some(&format!("{ct}.commentsExtended+xml")),
                e,
            );
            rels.push((
                "rIdCommentsEx".into(),
                "http://schemas.microsoft.com/office/2011/relationships/commentsExtended".into(),
                "commentsExtended.xml".into(),
                false,
            ));
        }
        rels.push((
            "rIdComments".into(),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments".into(),
            "comments.xml".into(),
            false,
        ));
    }
    let has_notes = !footnotes.is_empty();
    let has_endnotes = !endnotes.is_empty();
    // Footnotes and endnotes share the layout: two separators, then the notes.
    let notes_xml = |root: &str, tag: &str, style: &str, ref_tag: &str, notes: &[String]| {
        let sep = |kind: &str, id: i32, inner: &str| {
            format!(
                r#"<w:{tag} w:type="{kind}" w:id="{id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:{inner}/></w:r></w:p></w:{tag}>"#
            )
        };
        let mut x = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{root} {NS}>{}{}"#,
            sep("separator", -1, "separator"),
            sep("continuationSeparator", 0, "continuationSeparator")
        );
        for (i, text) in notes.iter().enumerate() {
            x.push_str(&format!(r#"<w:{tag} w:id="{}">"#, i + 1));
            for (n, line) in text.split('\n').enumerate() {
                x.push_str(&format!(
                    r#"<w:p><w:pPr><w:pStyle w:val="{style}Text"/></w:pPr>"#
                ));
                if n == 0 {
                    x.push_str(&format!(r#"<w:r><w:rPr><w:rStyle w:val="{style}Reference"/></w:rPr><w:{ref_tag}/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>"#));
                }
                x.push_str(&format!(
                    r#"<w:r><w:t xml:space="preserve">{}</w:t></w:r></w:p>"#,
                    esc(line)
                ));
            }
            x.push_str(&format!("</w:{tag}>"));
        }
        x.push_str(&format!("</w:{root}>"));
        x
    };
    if has_notes {
        pkg.add(
            "word/footnotes.xml",
            Some(&format!("{ct}.footnotes+xml")),
            notes_xml(
                "footnotes",
                "footnote",
                "Footnote",
                "footnoteRef",
                &footnotes,
            ),
        );
        rels.push((
            "rIdFootnotes".into(),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes".into(),
            "footnotes.xml".into(),
            false,
        ));
    }
    if has_endnotes {
        pkg.add(
            "word/endnotes.xml",
            Some(&format!("{ct}.endnotes+xml")),
            notes_xml("endnotes", "endnote", "Endnote", "endnoteRef", &endnotes),
        );
        rels.push((
            "rIdEndnotes".into(),
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes".into(),
            "endnotes.xml".into(),
            false,
        ));
    }
    if !matches!(doc.blocks.last(), Some(Block::Paragraph(_))) {
        body.push_str("<w:p/>");
    }
    let background = doc
        .page_color
        .as_deref()
        .and_then(|c| c.strip_prefix('#'))
        .map(|c| format!(r#"<w:background w:color="{}"/>"#, esc(c)))
        .unwrap_or_default();
    pkg.add(
        "word/document.xml",
        Some(if doc.template {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"
        } else {
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
        }),
        format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {NS}>{background}<w:body>{body}{sect}</w:body></w:document>"#),
    );
    pkg.add(
        "word/_rels/document.xml.rels",
        None,
        package::rels_xml(&rels),
    );
    pkg.add(
        "word/styles.xml",
        Some("application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"),
        styles_xml(doc),
    );
    if !doc.sources.is_empty() {
        pkg.add("customXml/item1.xml", None, sources_xml(&doc.sources));
        pkg.add(
            "customXml/itemProps1.xml",
            Some("application/vnd.openxmlformats-officedocument.customXmlProperties+xml"),
            r#"<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{6E2B8C51-7A3D-4F1B-9C2E-5D4A3B2C1E0F}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://schemas.openxmlformats.org/officeDocument/2006/bibliography"/></ds:schemaRefs></ds:datastoreItem>"#,
        );
        pkg.add(
            "customXml/_rels/item1.xml.rels",
            None,
            package::rels_xml(&[("rId1".into(), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps".into(), "itemProps1.xml".into(), false)]),
        );
    }
    pkg.add(
        "word/numbering.xml",
        Some("application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"),
        numbering_xml(ordered),
    );
    pkg.add(
        "word/settings.xml",
        Some("application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">{}{}{}{}<w:defaultTabStop w:val="708"/>{}{}{}{}{}{}{}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>"#,
            if doc.page_color.is_some() { "<w:displayBackgroundShape/>" } else { "" },
            if doc.mirror_margins { "<w:mirrorMargins/>" } else { "" },
            if doc.gutter_at_top { "<w:gutterAtTop/>" } else { "" },
            doc.protection.as_ref().map(protection_xml).unwrap_or_default(),
            if doc.hyphenation { "<w:autoHyphenation/>" } else { "" },
            if doc.different_odd_even { "<w:evenAndOddHeaders/>" } else { "" },
            if doc.book_fold { "<w:bookFoldPrinting/>" } else { "" },
            if doc.book_fold && doc.book_fold_sheets > 0 {
                format!(r#"<w:bookFoldPrintingSheets w:val="{}"/>"#, doc.book_fold_sheets)
            } else {
                String::new()
            },
            if doc.two_on_one { "<w:printTwoOnOne/>" } else { "" },
            if has_notes { r#"<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>"# } else { "" },
            if has_endnotes { r#"<w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr>"# } else { "" }
        ),
    );
    pkg.add(
        "docProps/core.xml",
        Some("application/vnd.openxmlformats-package.core-properties+xml"),
        package::core_xml(&doc.title, &doc.author),
    );
    pkg.add(
        "_rels/.rels",
        None,
        package::rels_xml(&[
            (
                "rId1".into(),
                package::REL_OFFICE_DOCUMENT.into(),
                "word/document.xml".into(),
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

fn mm_to_emu(mm: f64) -> i64 {
    (mm * 36_000.0).round() as i64
}

/// `w:pgBorders` for a page border.
fn page_borders_xml(b: &PageBorder) -> String {
    let (val, factor) = match b.style.as_str() {
        "double" => ("double", 1.0),
        "dotted" => ("dotted", 1.0),
        "dashed" => ("dashed", 1.0),
        "thick" => ("thick", 1.0),
        _ => ("single", 1.0),
    };
    // Eighths of a point, 2..96.
    let sz = ((b.width_pt * 8.0 * factor).round() as i64).clamp(2, 96);
    let color = b.color.trim_start_matches('#');
    let side = |s: &str| {
        format!(
            r#"<w:{s} w:val="{val}" w:sz="{sz}" w:space="24" w:color="{}"/>"#,
            esc(color)
        )
    };
    format!(
        r#"<w:pgBorders w:offsetFrom="page">{}{}{}{}</w:pgBorders>"#,
        side("top"),
        side("left"),
        side("bottom"),
        side("right")
    )
}

/// Watermark as Word writes it: a VML WordArt shape in the header.
fn watermark_xml(w: &Watermark, which: &str) -> String {
    let color = esc(&w.color);
    format!(
        r##"<w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr><w:r><w:rPr><w:noProof/></w:rPr><w:pict><v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" path="m@7,l@8,m@5,21600l@6,21600e"><v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/><v:f eqn="sum 0 0 @2"/><v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/><v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/><v:f eqn="if @0 @4 21600"/><v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/><v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas><v:path textpathok="t" o:connecttype="custom" o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/><v:textpath on="t" fitshape="t"/><v:handles><v:h position="#0,bottomRight" xrange="6629,14971"/></v:handles><o:lock v:ext="edit" text="t" shapetype="t"/></v:shapetype><v:shape id="PowerPlusWaterMarkObject{}" o:spid="_x0000_s20{}" type="#_x0000_t136" style="position:absolute;margin-left:0;margin-top:0;width:468pt;height:117pt;{}z-index:-251657216;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin" o:allowincell="f" fillcolor="{color}" stroked="f"><v:fill opacity=".5"/><v:textpath style="font-family:&quot;Calibri&quot;;font-size:1pt" string="{}"/></v:shape></w:pict></w:r></w:p>"##,
        if which == "first" { 2 } else { 1 },
        if which == "first" { 50 } else { 49 },
        if w.diagonal { "rotation:315;" } else { "" },
        esc(&w.text),
    )
}

/// `w:documentProtection`; the hash is made from a new password.
fn protection_xml(p: &Protection) -> String {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let edit = match p.edit.as_str() {
        e @ ("readOnly" | "comments" | "trackedChanges" | "forms") => e,
        _ => return String::new(),
    };
    let (hash, salt, spin) = match p.password.as_deref().filter(|pw| !pw.is_empty()) {
        Some(pw) => {
            let salt: Vec<u8> = (0..16).map(|_| rand::random::<u8>()).collect();
            let spin = 100_000;
            (
                b64.encode(Protection::hash_password(pw, &salt, spin)),
                b64.encode(&salt),
                spin,
            )
        }
        None => (p.hash.clone(), p.salt.clone(), p.spin_count),
    };
    if hash.is_empty() {
        return format!(r#"<w:documentProtection w:edit="{edit}" w:enforcement="1"/>"#);
    }
    format!(
        r#"<w:documentProtection w:edit="{edit}" w:enforcement="1" w:algorithmName="SHA-512" w:hashValue="{}" w:saltValue="{}" w:spinCount="{spin}"/>"#,
        esc(&hash),
        esc(&salt)
    )
}

fn styles_xml(doc: &Document) -> String {
    let font = esc(doc.default_font.as_deref().unwrap_or("Calibri"));
    let size = (doc.default_size.unwrap_or(11.0) * 2.0).round() as i64;
    let mut s = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:eastAsia="{font}" w:cs="{font}"/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>"#
    );
    for mut spec in style_specs() {
        if let Some(d) = doc.styles.iter().find(|d| d.id == spec.id) {
            spec.apply(d);
        }
        s.push_str(&spec.xml());
    }
    s.push_str(r#"<w:style w:type="paragraph" w:customStyle="1" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>"#);
    s.push_str(r#"<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>"#);
    s.push_str(r#"<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>"#);
    s.push_str(r#"<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="EndnoteText"><w:name w:val="endnote text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="character" w:styleId="EndnoteReference"><w:name w:val="endnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:qFormat/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>"#);
    for l in 1..=3 {
        s.push_str(&format!(r#"<w:style w:type="paragraph" w:styleId="TOC{l}"><w:name w:val="toc {l}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="100"/><w:ind w:left="{}"/></w:pPr></w:style>"#, (l - 1) * 220));
    }
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="TableofFigures"><w:name w:val="table of figures"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0"/></w:pPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="Index1"><w:name w:val="index 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="220" w:hanging="220"/></w:pPr></w:style>"#);
    s.push_str(r#"<w:style w:type="paragraph" w:styleId="Bibliography"><w:name w:val="Bibliography"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="37"/><w:unhideWhenUsed/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>"#);
    s.push_str("</w:styles>");
    s
}

fn numbering_xml(ordered_lists: usize) -> String {
    let mut s = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">"#,
    );
    s.push_str(
        r#"<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>"#,
    );
    for l in 0..9 {
        let (bullet, font) = match l % 3 {
            0 => ("\u{F0B7}", "Symbol"),
            1 => ("o", "Courier New"),
            _ => ("\u{F0A7}", "Wingdings"),
        };
        s.push_str(&format!(
            r#"<w:lvl w:ilvl="{l}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{bullet}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:hint="default"/></w:rPr></w:lvl>"#,
            720 * (l + 1)
        ));
    }
    s.push_str(r#"</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>"#);
    for l in 0..9 {
        let fmt = match l % 3 {
            0 => "decimal",
            1 => "lowerLetter",
            _ => "lowerRoman",
        };
        s.push_str(&format!(
            r#"<w:lvl w:ilvl="{l}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="%{}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{}" w:hanging="360"/></w:pPr></w:lvl>"#,
            l + 1,
            720 * (l + 1)
        ));
    }
    s.push_str(r#"</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>"#);
    for n in 1..=ordered_lists.max(1) {
        s.push_str(&format!(r#"<w:num w:numId="{}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>"#, n + 1));
    }
    s.push_str("</w:numbering>");
    s
}

const SOURCE_TYPES: [(&str, &str); 4] = [
    ("book", "Book"),
    ("article", "JournalArticle"),
    ("web", "InternetSite"),
    ("report", "Report"),
];

/// `b:Sources` part (Word's source manager).
fn sources_xml(sources: &[Source]) -> String {
    let mut x = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><b:Sources SelectedStyle="\APASixthEditionOfficeOnline.xsl" StyleName="APA" Version="6" xmlns:b="http://schemas.openxmlformats.org/officeDocument/2006/bibliography" xmlns="http://schemas.openxmlformats.org/officeDocument/2006/bibliography">"#,
    );
    for (n, s) in sources.iter().enumerate() {
        let kind = SOURCE_TYPES
            .iter()
            .find(|t| t.0 == s.kind)
            .map(|t| t.1)
            .unwrap_or("Book");
        x.push_str(&format!("<b:Source><b:Tag>{}</b:Tag><b:SourceType>{kind}</b:SourceType><b:Guid>{{6E2B8C51-0000-4000-8000-{:012X}}}</b:Guid>", esc(&s.tag), n + 1));
        let people: Vec<String> = s
            .author
            .split(';')
            .map(str::trim)
            .filter(|a| !a.is_empty())
            .map(|a| match a.split_once(',') {
                Some((last, first)) => format!(
                    "<b:Person><b:Last>{}</b:Last><b:First>{}</b:First></b:Person>",
                    esc(last.trim()),
                    esc(first.trim())
                ),
                None => format!("<b:Person><b:Last>{}</b:Last></b:Person>", esc(a)),
            })
            .collect();
        if !people.is_empty() {
            x.push_str(&format!(
                "<b:Author><b:Author><b:NameList>{}</b:NameList></b:Author></b:Author>",
                people.concat()
            ));
        }
        for (tag, v) in [
            ("Title", &s.title),
            ("Year", &s.year),
            ("Publisher", &s.publisher),
            ("City", &s.city),
            ("JournalName", &s.journal),
            ("Pages", &s.pages),
            ("URL", &s.url),
        ] {
            if !v.is_empty() {
                x.push_str(&format!("<b:{tag}>{}</b:{tag}>", esc(v)));
            }
        }
        x.push_str("</b:Source>");
    }
    x.push_str("</b:Sources>");
    x
}

fn read_sources(root: &Element) -> Vec<Source> {
    let local = |e: &Element| e.name.rsplit(':').next().unwrap_or_default().to_string();
    let child = |e: &Element, n: &str| {
        e.elements()
            .find(|c| local(c) == n)
            .map(|c| c.text().trim().to_string())
            .unwrap_or_default()
    };
    root.elements()
        .filter(|e| local(e) == "Source")
        .map(|e| {
            let kind_raw = child(e, "SourceType");
            let kind = SOURCE_TYPES
                .iter()
                .find(|t| t.1 == kind_raw)
                .map(|t| t.0)
                .unwrap_or("book")
                .to_string();
            let mut people = Vec::new();
            fn persons<'a>(e: &'a Element, out: &mut Vec<&'a Element>) {
                for c in e.elements() {
                    if c.name.rsplit(':').next() == Some("Person") {
                        out.push(c);
                    } else {
                        persons(c, out);
                    }
                }
            }
            if let Some(a) = e.elements().find(|c| local(c) == "Author") {
                persons(a, &mut people);
            }
            let author = people
                .iter()
                .map(|p| {
                    let (l, f) = (child(p, "Last"), child(p, "First"));
                    if f.is_empty() { l } else { format!("{l}, {f}") }
                })
                .collect::<Vec<_>>()
                .join("; ");
            Source {
                tag: child(e, "Tag"),
                kind,
                author,
                title: child(e, "Title"),
                year: child(e, "Year"),
                publisher: child(e, "Publisher"),
                city: child(e, "City"),
                journal: child(e, "JournalName"),
                pages: child(e, "Pages"),
                url: child(e, "URL"),
            }
        })
        .filter(|s| !s.tag.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The comment of a text is the one that was opened last and is still open.
    #[test]
    fn comments_inside_each_other() {
        let mut open = OpenComments::default();
        assert_eq!(open.current(), None);
        open.end(9);
        open.start(1);
        open.start(2);
        open.end(1);
        assert_eq!(open.current(), Some(2));
        open.end(2);
        assert_eq!(open.current(), None);
        // Started again after its end, and ended more often than started.
        open.start(1);
        assert_eq!(open.current(), Some(1));
        open.end(1);
        open.end(1);
        assert_eq!(open.current(), None);
        // A great many of them, the first one closed last.
        for id in 0..200_000 {
            open.start(id);
        }
        for id in (0..200_000).rev() {
            assert_eq!(open.current(), Some(id));
            open.end(id);
        }
        assert_eq!(open.current(), None);
    }

    /// Merged cells of any real table are kept, those without end are not.
    #[test]
    fn merged_cells_have_an_end() {
        let cell = |col_span, row_span| Cell {
            col_span,
            row_span,
            background: None,
            blocks: Vec::new(),
        };
        let table = |cells, rows| {
            let mut rows = vec![Row::default(); rows];
            rows[0].cells = cells;
            Table {
                columns_mm: Vec::new(),
                rows,
            }
        };
        let mut covered = Covered::default();
        let large = table(vec![cell(1, 1001); 200], 1001);
        assert!(covered.fits(&large));
        assert!(covered.fits(&large));
        assert!(!covered.fits(&large));
        assert!(!Covered::default().fits(&table(vec![cell(u32::MAX, 1)], 1)));
        assert!(Covered::default().fits(&table(vec![cell(63, u32::MAX)], 3)));
    }
}
