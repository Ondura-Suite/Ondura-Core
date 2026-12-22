//! SpreadsheetML (.xlsx) ⇄ [`Workbook`] for Ondura Tabellen.
//!
//! Formulas are kept as text (English function names, as stored in the
//! file); the app evaluates them and passes the computed values back for
//! the cached `<v>` elements when saving.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::chart::{self, Chart};
use crate::chartex;
use crate::package::{self, Package, PackageWriter, Rels};
use crate::page::PageSetup;
use crate::plain;
use crate::structured;
use crate::xlfn;
use crate::xml::{Element, esc};
use crate::{Error, Once, Result};

// ---------------------------------------------------------------- model --

/// Rows and columns of a sheet, in Excel as in LibreOffice.
pub(crate) const MAX_ROWS: u32 = 1_048_576;
pub(crate) const MAX_COLS: u32 = 16_384;
/// A range in a file is a few characters long and may still name the whole
/// sheet with its 17 billion cells. So many are looked at one by one.
pub(crate) const MAX_STEPS: u64 = 5_000_000;
/// Results of Excel's data tables in one sheet; each is a formula here.
const MAX_TABLE_CELLS: u64 = 200_000;
/// Most cell formats and differential formats; Excel ends at 65,490.
const MAX_STYLES: usize = 65_536;
/// Longest code of a number format, as in Excel.
pub(crate) const MAX_FORMAT: usize = 255;
/// Characters of a sheet's name, which stands in every address. Excel allows 31.
pub(crate) const MAX_SHEET_NAME: usize = 255;

/// Custom document property with Ondura's extra workbook features.
pub(crate) const EXTRAS_PROPERTY: &str = "OnduraExtras";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Workbook {
    /// Workbook structure protected (sheets cannot be added, moved, …).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub protect_structure: bool,
    pub sheets: Vec<Sheet>,
    /// Shared cell formats; `Cell::s` indexes into this list. Index 0 is
    /// the default format.
    #[serde(default)]
    pub styles: Vec<CellStyle>,
    #[serde(default)]
    pub active: usize,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Defined names (named ranges and constants).
    #[serde(default)]
    pub names: Vec<DefinedName>,
    /// Ondura features without an Excel counterpart that other apps keep
    /// (slicers, sheet views, threaded comments, in-cell checkboxes, data
    /// queries): JSON, stored as a custom document property.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extras: Option<String>,
    /// Manual calculation (Berechnungsoptionen > Manuell).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual_calc: bool,
}

impl Default for Workbook {
    fn default() -> Self {
        Self {
            protect_structure: false,
            sheets: vec![Sheet::new("Tabelle1")],
            styles: vec![CellStyle::default()],
            active: 0,
            title: String::new(),
            author: String::new(),
            names: Vec::new(),
            extras: None,
            manual_calc: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DefinedName {
    pub name: String,
    /// What the name refers to, as a formula without `=` (e.g. `Tabelle1!$A$1:$B$5`).
    pub formula: String,
    /// Sheet index for sheet-scoped names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<usize>,
    /// Hidden names (e.g. the solver model `solver_*`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutoFilter {
    /// Filtered range including the header row, e.g. `A1:D20`.
    pub range: String,
    #[serde(default)]
    pub columns: Vec<FilterColumn>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FilterColumn {
    /// Column offset inside the filter range.
    pub col: u32,
    /// Displayed values that are shown; `""` stands for blank cells.
    #[serde(default)]
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CondFormat {
    /// Space-separated ranges (`sqref`).
    pub range: String,
    #[serde(default)]
    pub rules: Vec<CondRule>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CondRule {
    /// `cellIs`, `expression`, `containsText`, `notContainsText`,
    /// `beginsWith`, `endsWith`, `containsBlanks`, `notContainsBlanks`,
    /// `duplicateValues`, `uniqueValues`, `top10`, `aboveAverage`,
    /// `colorScale` or `dataBar`.
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator: Option<String>,
    /// Formulas relative to the top-left cell of the first range.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub formulas: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rank: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bottom: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub percent: bool,
    /// `aboveAverage` rule highlighting values below the average.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub below: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stop: bool,
    /// Differential format (bold, italic, colours, borders).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<CellStyle>,
    /// Colour scale stops (2 or 3) or the data bar colour.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub colors: Vec<String>,
}

/// Position of a floating object: top-left cell plus offset, and size,
/// all in CSS pixels at 100 % zoom.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Anchor {
    pub col: u32,
    pub row: u32,
    pub dx: f64,
    pub dy: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetChart {
    #[serde(flatten)]
    pub chart: Chart,
    pub anchor: Anchor,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetImage {
    /// `data:` URL.
    pub src: String,
    pub anchor: Anchor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Alternative text for screen readers (`descr`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

/// A shape or text box in the drawing layer.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SheetShape {
    /// `rect`, `roundRect`, `ellipse`, `triangle`, `rightArrow`, `star5`,
    /// `line` or `textBox`.
    pub kind: String,
    pub anchor: Anchor,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// Formatting of the text (WordArt, signature lines); `None` = defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_style: Option<ShapeTextStyle>,
}

/// Character and paragraph format of a shape's text.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ShapeTextStyle {
    /// Points.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// `left`, `center`, `right`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub name: String,
    /// Cells by A1 reference.
    #[serde(default)]
    pub cells: BTreeMap<String, Cell>,
    /// Column widths in CSS pixels by 0-based column index.
    #[serde(default)]
    pub cols: BTreeMap<u32, f64>,
    /// Row heights in CSS pixels by 0-based row index.
    #[serde(default)]
    pub rows: BTreeMap<u32, f64>,
    #[serde(default)]
    pub hidden_cols: Vec<u32>,
    #[serde(default)]
    pub hidden_rows: Vec<u32>,
    /// Merged ranges, e.g. `A1:C1`.
    #[serde(default)]
    pub merges: Vec<String>,
    #[serde(default)]
    pub freeze_rows: u32,
    #[serde(default)]
    pub freeze_cols: u32,
    #[serde(default = "yes")]
    pub show_grid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_filter: Option<AutoFilter>,
    #[serde(default)]
    pub cond_formats: Vec<CondFormat>,
    #[serde(default)]
    pub charts: Vec<SheetChart>,
    #[serde(default)]
    pub images: Vec<SheetImage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shapes: Vec<SheetShape>,
    #[serde(default)]
    pub validations: Vec<Validation>,
    #[serde(default)]
    pub sparklines: Vec<Sparkline>,
    /// Excel tables ("intelligente Tabellen").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<SheetTable>,
    /// What-if scenarios (Szenario-Manager).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scenarios: Vec<Scenario>,
    /// Cell notes (Notizen).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<Note>,
    /// Cell hyperlinks.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<Link>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protection: Option<Protection>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Colour of the sheet tab (`#RRGGBB`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_color: Option<String>,
    /// Outline (grouping) levels of rows and columns.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub row_levels: BTreeMap<u32, u8>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub col_levels: BTreeMap<u32, u8>,
    /// Page layout; `None` = defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<PageSetup>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Note {
    pub cell: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// Always shown (not only on hover).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub visible: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Link {
    pub cell: String,
    /// URL, `mailto:…` or a place in the workbook (`#Tabelle2!A1`).
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
}

/// Sheet protection ("Blatt schützen"); the password is only stored as a hash.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Protection {
    /// Legacy 16-bit Excel hash (hex), as written by Ondura.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    /// Modern hash (Excel 2013+): algorithm, base64 hash and salt, spin count.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub salt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spin_count: Option<u32>,
    /// Allowed although protected.
    pub format_cells: bool,
    pub insert_rows: bool,
    pub delete_rows: bool,
    pub sort: bool,
    pub auto_filter: bool,
    pub select_locked: bool,
    /// OpenDocument key: base64 digest of the password and its algorithm URI.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub odf_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub odf_algorithm: Option<String>,
}

/// A named set of values for input cells.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Scenario {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// Input cells (A1) and their values as text.
    pub cells: Vec<ScenarioCell>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenarioCell {
    pub cell: String,
    pub value: String,
}

/// An Excel table (ListObject): a named range with header, optional
/// totals row and a table style.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SheetTable {
    pub name: String,
    /// Whole table including header and totals rows, e.g. `A1:D20`.
    pub range: String,
    pub header_row: bool,
    pub totals_row: bool,
    /// `TableStyleMedium2` …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    pub banded_rows: bool,
    pub banded_cols: bool,
    pub first_col: bool,
    pub last_col: bool,
    /// Filter buttons in the header row.
    pub filter: bool,
    /// Active filter criteria (columns relative to the table).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub filter_columns: Vec<FilterColumn>,
    pub columns: Vec<TableColumn>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct TableColumn {
    pub name: String,
    /// sum, average, count, countNums, max, min, stdDev, var, custom
    #[serde(skip_serializing_if = "Option::is_none")]
    pub totals_function: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub totals_label: Option<String>,
    /// Formula of a calculated column (without "=").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub formula: Option<String>,
}

/// First row and column, last row and column.
type Area = (u32, u32, u32, u32);

impl SheetTable {
    pub(crate) fn rect(&self) -> Option<Area> {
        parse_range(&self.range).filter(|_| self.range.contains(':'))
    }
}

/// Where the tables of a sheet are.
pub(crate) struct TablePlaces<'a>(Vec<(Area, &'a str)>);

impl<'a> TablePlaces<'a> {
    pub fn of(tables: &'a [SheetTable]) -> Self {
        let place = |t: &'a SheetTable| Some((t.rect()?, t.name.as_str()));
        Self(tables.iter().filter_map(place).collect())
    }

    /// Name of the table a cell belongs to.
    pub fn at(&self, r: u32, c: u32) -> Option<&'a str> {
        let inside = |(r1, c1, r2, c2)| r >= r1 && r <= r2 && c >= c1 && c <= c2;
        self.0.iter().find(|t| inside(t.0)).map(|t| t.1)
    }
}

/// Comments part and VML drawing of a sheet's notes.
fn notes_xml(sheet: &Sheet, n: usize) -> (String, String) {
    let mut authors = Once::default();
    let by: Vec<usize> = sheet
        .notes
        .iter()
        .map(|n| authors.add(n.author.clone().unwrap_or_default()))
        .collect();
    let mut c = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors>"#,
    );
    for a in &authors.list {
        c.push_str(&format!("<author>{}</author>", esc(a)));
    }
    c.push_str("</authors><commentList>");
    let mut v = format!(
        r#"<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="{n}"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>"#
    );
    for (i, (note, aid)) in sheet.notes.iter().zip(by).enumerate() {
        let author = &authors.list[aid];
        c.push_str(&format!(
            r#"<comment ref="{}" authorId="{aid}"><text>"#,
            esc(&note.cell)
        ));
        if !author.is_empty() {
            c.push_str(&format!(r#"<r><rPr><b/><sz val="9"/><rFont val="Segoe UI"/></rPr><t xml:space="preserve">{}:</t></r><r><rPr><sz val="9"/><rFont val="Segoe UI"/></rPr><t xml:space="preserve">&#10;{}</t></r>"#, esc(author), esc(&note.text)));
        } else {
            c.push_str(&format!(r#"<r><rPr><sz val="9"/><rFont val="Segoe UI"/></rPr><t xml:space="preserve">{}</t></r>"#, esc(&note.text)));
        }
        c.push_str("</text></comment>");
        let (r, col) = parse_ref(&note.cell).unwrap_or((0, 0));
        v.push_str(&format!(
            r##"<v:shape id="_x0000_s{}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:{};visibility:{}" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>{}, 15, {}, 2, {}, 15, {}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>{r}</x:Row><x:Column>{col}</x:Column>{}</x:ClientData></v:shape>"##,
            n * 1024 + i + 1,
            i + 1,
            if note.visible { "visible" } else { "hidden" },
            col + 1,
            r.saturating_sub(1),
            col + 3,
            r + 3,
            if note.visible { "<x:Visible/>" } else { "" }
        ));
    }
    c.push_str("</commentList></comments>");
    v.push_str("</xml>");
    (c, v)
}

/// `C$5` (row fixed) or `$B6` (column fixed) for data table formulas.
fn cell_ref_rel(r: u32, c: u32, fix_row: bool) -> String {
    if fix_row {
        format!("{}${}", col_name(c), r + 1)
    } else {
        format!("${}{}", col_name(c), r + 1)
    }
}

/// Data validation of a range (`dataValidation`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Validation {
    /// Space-separated ranges.
    pub range: String,
    /// `list`, `whole`, `decimal`, `date`, `time`, `textLength` or `custom`.
    pub kind: String,
    /// `between`, `notBetween`, `equal`, `notEqual`, `greaterThan`,
    /// `lessThan`, `greaterThanOrEqual`, `lessThanOrEqual`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operator: Option<String>,
    /// Formula 1 and 2 without `=` (a list is `"a,b,c"` or a reference).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub formulas: Vec<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub allow_blank: bool,
    /// List validation without the drop-down arrow.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hide_dropdown: bool,
    /// `stop` (default), `warning` or `information`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_style: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
}

/// A sparkline (Excel 2010 extension): a tiny chart of `source` in `cell`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Sparkline {
    pub cell: String,
    /// Data range, e.g. `Tabelle1!B2:G2`.
    pub source: String,
    /// `line`, `column` or `stacked` (win/loss).
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative_color: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub markers: bool,
}

fn yes() -> bool {
    true
}

impl Sheet {
    pub fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            cells: BTreeMap::new(),
            cols: BTreeMap::new(),
            rows: BTreeMap::new(),
            hidden_cols: Vec::new(),
            hidden_rows: Vec::new(),
            merges: Vec::new(),
            freeze_rows: 0,
            freeze_cols: 0,
            show_grid: true,
            auto_filter: None,
            cond_formats: Vec::new(),
            charts: Vec::new(),
            images: Vec::new(),
            shapes: Vec::new(),
            validations: Vec::new(),
            sparklines: Vec::new(),
            tables: Vec::new(),
            scenarios: Vec::new(),
            notes: Vec::new(),
            links: Vec::new(),
            protection: None,
            hidden: false,
            row_levels: BTreeMap::new(),
            col_levels: BTreeMap::new(),
            page: None,
            tab_color: None,
        }
    }

    /// The results of array formulas are recalculated, not kept: empties the
    /// cells their ranges cover, as far as the `steps` for the workbook go.
    pub(crate) fn clear_spilled(&mut self, ranges: &[(u32, u32, u32, u32)], steps: &mut u64) {
        for &(r1, c1, r2, c2) in ranges {
            // The cells of the range or, where those are fewer, of the sheet.
            let area = cells_of((r1, c1, r2, c2));
            let filled = self.cells.len() as u64;
            let Some(left) = steps.checked_sub(area.min(filled)) else {
                break;
            };
            *steps = left;
            let mut covered: Vec<(u32, u32)> = if area <= filled {
                (r1..=r2)
                    .flat_map(|r| (c1..=c2).map(move |c| (r, c)))
                    .collect()
            } else {
                let cells = self.cells.keys().filter_map(|k| parse_ref(k));
                cells
                    .filter(|(r, c)| (r1..=r2).contains(r) && (c1..=c2).contains(c))
                    .collect()
            };
            covered.retain(|rc| *rc != (r1, c1));
            for (r, c) in covered {
                let k = cell_ref(r, c);
                if let Some(cell) = self.cells.get_mut(&k)
                    && cell.f.is_none()
                {
                    cell.v = None;
                    cell.e = None;
                    if cell.s == 0 {
                        self.cells.remove(&k);
                    }
                }
            }
        }
    }

    /// The columns (or rows) of the sheet laid end to end.
    pub(crate) fn ruler(&self, cols: bool) -> Ruler {
        let (hidden, own, usual, count) = if cols {
            (&self.hidden_cols, &self.cols, 64.0, MAX_COLS)
        } else {
            (&self.hidden_rows, &self.rows, 20.0, MAX_ROWS)
        };
        let mut sizes: BTreeMap<u32, f64> = own.clone();
        sizes.extend(hidden.iter().map(|i| (*i, 0.0)));
        let mut more = 0.0;
        let special = sizes.into_iter().map(|(i, size)| {
            more += size - usual;
            (i, more)
        });
        Ruler {
            usual,
            count,
            special: special.collect(),
        }
    }
}

/// Where the columns or rows of a sheet begin, in pixels.
pub(crate) struct Ruler {
    usual: f64,
    count: u32,
    /// Those of another size than usual, and how much longer than usual all of
    /// them together are up to there.
    special: Vec<(u32, f64)>,
}

impl Ruler {
    /// Distance from the start of the sheet to the start of a column or row.
    fn start(&self, i: u32) -> f64 {
        let before = self.special.partition_point(|(s, _)| *s < i);
        let more = before.checked_sub(1).map_or(0.0, |b| self.special[b].1);
        f64::from(i) * self.usual + more
    }

    /// Distance from `off` behind the start of `from` to `off2` behind the
    /// start of `to`.
    fn span(&self, from: u32, off: f64, to: u32, off2: f64) -> f64 {
        (self.start(to.max(from)) - self.start(from) - off + off2).max(1.0)
    }

    /// The column or row at a distance from the start of `from`, and what is
    /// left of the distance there.
    pub(crate) fn walk(&self, from: u32, px: f64) -> (u32, f64) {
        let at = self.start(from) + px;
        // The last one that begins no later.
        let (mut low, mut high) = (from, self.count - 1);
        while low < high {
            let middle = high - (high - low) / 2;
            if self.start(middle) <= at {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        (low, (at - self.start(low)).max(0.0))
    }
}

const EMU_PER_PX: f64 = 9525.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Value {
    Bool(bool),
    Number(f64),
    Text(String),
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<Value>,
    /// Formula without the leading `=`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    /// Error value such as `#DIV/0!`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub e: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub s: usize,
    /// Spill range of a dynamic array formula (`A1:B5`); the other cells of
    /// the range hold its results.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spill: Option<String>,
}

fn is_zero(v: &usize) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", default)]
pub struct CellStyle {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
    /// Points ×10 (to keep the style hashable).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size10: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// `left`, `center`, `right`, `justify`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h_align: Option<String>,
    /// `top`, `middle`, `bottom` (default).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub v_align: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub wrap: bool,
    /// Excel number format code; `None` = General.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<String>,
    /// Border style per side: `thin`, `medium`, `thick`, `double`, `dashed`, `dotted`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_top: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_bottom: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_left: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub border_right: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indent: Option<u32>,
    /// Text orientation in degrees as stored in xlsx: 1–90 counter-clockwise,
    /// 91–180 clockwise (90 + angle), 255 = stacked vertical text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rotation: Option<u32>,
    /// Cell protection: `Some(false)` = not locked (cells are locked by default).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    /// Formula hidden when the sheet is protected.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hide_formula: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loaded {
    pub workbook: Workbook,
    pub warnings: Vec<String>,
}

// ------------------------------------------------------------ references --

/// 0-based column index → letters (`0` → `A`, `27` → `AB`).
pub fn col_name(mut c: u32) -> String {
    let mut s = Vec::new();
    loop {
        s.push(b'A' + (c % 26) as u8);
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}

/// `B3` → (row 2, col 1), both 0-based. Nothing outside of a sheet.
pub fn parse_ref(r: &str) -> Option<(u32, u32)> {
    let r = r.trim().trim_start_matches('$');
    let split = r.find(|c: char| c.is_ascii_digit() || c == '$')?;
    let (letters, digits) = r.split_at(split);
    if !(1..=3).contains(&letters.len()) || !letters.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let mut col = 0u32;
    for ch in letters.chars() {
        col = col * 26 + (ch.to_ascii_uppercase() as u32 - 'A' as u32 + 1);
    }
    let row: u32 = digits.trim_start_matches('$').parse().ok()?;
    ((1..=MAX_ROWS).contains(&row) && col <= MAX_COLS).then(|| (row - 1, col - 1))
}

/// `A1:C3` or `B2` → first row, first column, last row, last column,
/// whichever corners the range names.
pub(crate) fn parse_range(r: &str) -> Option<(u32, u32, u32, u32)> {
    let (a, b) = r.split_once(':').unwrap_or((r, r));
    let ((r1, c1), (r2, c2)) = (parse_ref(a)?, parse_ref(b)?);
    Some((r1.min(r2), c1.min(c2), r1.max(r2), c1.max(c2)))
}

/// Print area or title rows/columns as a defined name writes them: `A1:C9`,
/// `1:2`, `A:B` → `$A$1:$C$9`, `$1:$2`, `$A:$B`. Anything else, from a file or
/// typed, is none.
fn print_range(r: &str) -> Option<String> {
    let parts: Vec<String> = r
        .split(':')
        .map(|p| {
            let letters = p.bytes().take_while(u8::is_ascii_alphabetic).count();
            let (col, row) = p.split_at(letters);
            let ok = !p.is_empty()
                && col.len() <= 3
                && row.len() <= 7
                && row.bytes().all(|b| b.is_ascii_digit());
            ok.then(|| {
                [col, row]
                    .into_iter()
                    .filter(|x| !x.is_empty())
                    .map(|x| format!("${x}"))
                    .collect()
            })
        })
        .collect::<Option<_>>()?;
    (parts.len() <= 2).then(|| parts.join(":"))
}

/// Width of a column or height of a row in pixels. Excel ends at 1790,
/// LibreOffice at one metre.
pub(crate) fn side_px(px: f64) -> f64 {
    px.clamp(0.0, 4000.0)
}

/// Number of cells of a range from [`parse_range`].
pub(crate) fn cells_of((r1, c1, r2, c2): (u32, u32, u32, u32)) -> u64 {
    (r2 - r1 + 1) as u64 * (c2 - c1 + 1) as u64
}

pub fn cell_ref(row: u32, col: u32) -> String {
    format!("{}{}", col_name(col), row + 1)
}

/// Move the relative references of a formula by (dr, dc) – used to expand
/// shared formulas. Absolute parts (`$A$1`) stay; text in quotes is untouched.
pub fn shift_formula(f: &str, dr: i64, dc: i64) -> String {
    let chars: Vec<char> = f.chars().collect();
    let mut out = String::with_capacity(f.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '"' {
            // String literal ("" escapes a quote).
            out.push(c);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                if chars[i] == '"' {
                    if i + 1 < chars.len() && chars[i + 1] == '"' {
                        out.push('"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if c == '\'' {
            // Quoted sheet name.
            out.push(c);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                i += 1;
                if chars[i - 1] == '\'' {
                    break;
                }
            }
            continue;
        }
        let prev_ident = i > 0
            && (chars[i - 1].is_ascii_alphanumeric() || chars[i - 1] == '_' || chars[i - 1] == '.');
        if !prev_ident && (c == '$' || c.is_ascii_alphabetic()) {
            // Try to read [$]LETTERS[$]DIGITS not followed by '(' or a letter.
            let start = i;
            let mut j = i;
            let col_abs = chars.get(j) == Some(&'$');
            if col_abs {
                j += 1;
            }
            let ls = j;
            while j < chars.len() && chars[j].is_ascii_alphabetic() {
                j += 1;
            }
            let letters: String = chars[ls..j].iter().collect();
            let row_abs = chars.get(j) == Some(&'$');
            if row_abs {
                j += 1;
            }
            let ds = j;
            while j < chars.len() && chars[j].is_ascii_digit() {
                j += 1;
            }
            let digits: String = chars[ds..j].iter().collect();
            let next_ok = j >= chars.len()
                || !(chars[j].is_ascii_alphanumeric() || chars[j] == '(' || chars[j] == '_');
            if !letters.is_empty()
                && letters.len() <= 3
                && !digits.is_empty()
                && next_ok
                && let Some((r, cc)) = parse_ref(&format!("{letters}{digits}"))
            {
                {
                    let nc = if col_abs { cc as i64 } else { cc as i64 + dc };
                    let nr = if row_abs { r as i64 } else { r as i64 + dr };
                    if nc < 0 || nr < 0 {
                        out.push_str("#REF!");
                    } else {
                        if col_abs {
                            out.push('$');
                        }
                        out.push_str(&col_name(nc as u32));
                        if row_abs {
                            out.push('$');
                        }
                        out.push_str(&(nr + 1).to_string());
                    }
                    i = j;
                    continue;
                }
            }
            // Not a reference: copy the identifier.
            let mut k = start;
            while k < chars.len()
                && (chars[k].is_ascii_alphanumeric()
                    || chars[k] == '_'
                    || chars[k] == '.'
                    || chars[k] == '$')
            {
                out.push(chars[k]);
                k += 1;
            }
            i = k.max(start + 1);
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

// --------------------------------------------------------------- reading --

pub const BUILTIN_FORMATS: [(u32, &str); 25] = [
    (1, "0"),
    (2, "0.00"),
    (3, "#,##0"),
    (4, "#,##0.00"),
    (9, "0%"),
    (10, "0.00%"),
    (11, "0.00E+00"),
    (12, "# ?/?"),
    (13, "# ??/??"),
    (14, "dd.mm.yyyy"),
    (15, "d-mmm-yy"),
    (16, "d-mmm"),
    (17, "mmm-yy"),
    (18, "h:mm AM/PM"),
    (19, "h:mm:ss AM/PM"),
    (20, "hh:mm"),
    (21, "hh:mm:ss"),
    (22, "dd.mm.yyyy hh:mm"),
    (37, "#,##0 ;(#,##0)"),
    (38, "#,##0 ;[Red](#,##0)"),
    (39, "#,##0.00;(#,##0.00)"),
    (40, "#,##0.00;[Red](#,##0.00)"),
    (45, "mm:ss"),
    (46, "[h]:mm:ss"),
    (49, "@"),
];

const INDEXED: [&str; 64] = [
    "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "000000",
    "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF", "800000", "008000",
    "000080", "808000", "800080", "008080", "C0C0C0", "808080", "9999FF", "993366", "FFFFCC",
    "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF", "000080", "FF00FF", "FFFF00", "00FFFF",
    "800080", "800000", "008080", "0000FF", "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF",
    "FF99CC", "CC99FF", "FFCC99", "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600",
    "666699", "969696", "003366", "339966", "003300", "333300", "993300", "993366", "333399",
    "333333",
];

struct StyleTables {
    fonts: Vec<Element>,
    fills: Vec<Option<String>>,
    borders: Vec<[Option<String>; 4]>,
    num_fmts: HashMap<u32, String>,
    theme: Vec<String>,
}

fn rgb_to_hls(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if (max - min).abs() < 1e-9 {
        return (0.0, l, 0.0);
    }
    let d = max - min;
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
    (h, l, s)
}

fn hls_to_rgb(h: f64, l: f64, s: f64) -> (f64, f64, f64) {
    if s == 0.0 {
        return (l, l, l);
    }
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
    (f(h + 1.0 / 3.0), f(h), f(h - 1.0 / 3.0))
}

fn apply_tint(hex: &str, tint: f64) -> String {
    let v = u32::from_str_radix(hex, 16).unwrap_or(0);
    let (r, g, b) = (
        ((v >> 16) & 255) as f64 / 255.0,
        ((v >> 8) & 255) as f64 / 255.0,
        (v & 255) as f64 / 255.0,
    );
    let (h, mut l, s) = rgb_to_hls(r, g, b);
    l = if tint < 0.0 {
        l * (1.0 + tint)
    } else {
        l * (1.0 - tint) + tint
    };
    let (r, g, b) = hls_to_rgb(h, l.clamp(0.0, 1.0), s);
    format!(
        "{:02x}{:02x}{:02x}",
        (r * 255.0).round() as u8,
        (g * 255.0).round() as u8,
        (b * 255.0).round() as u8
    )
}

/// Name of a border's line (`thin`, `mediumDashDot`, …).
fn border_style(side: Option<&Element>) -> Option<String> {
    side?
        .attr("style")
        .filter(|s| *s != "none" && !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphabetic()))
        .map(String::from)
}

impl StyleTables {
    fn color(&self, e: Option<&Element>) -> Option<String> {
        let e = e?;
        let base = if let Some(rgb) = e.attr("rgb") {
            plain::argb(rgb)?[1..].to_string()
        } else if let Some(t) = e.attr("theme").and_then(|t| t.parse::<usize>().ok()) {
            // SpreadsheetML swaps the light/dark pairs of the scheme.
            let idx = match t {
                0 => 1,
                1 => 0,
                2 => 3,
                3 => 2,
                n => n,
            };
            self.theme.get(idx)?.clone()
        } else {
            // 64/65 are the system foreground/background colours.
            let i = e
                .attr("indexed")
                .and_then(|t| t.parse::<usize>().ok())
                .filter(|i| *i < 64)?;
            INDEXED.get(i)?.to_string()
        };
        let base = match e.attr("tint").and_then(plain::measure) {
            Some(t) if t.abs() > 1e-6 => apply_tint(&base, t),
            _ => base,
        };
        Some(format!("#{}", base.to_ascii_lowercase()))
    }
}

/// Parse a .xlsx file.
pub fn read(bytes: &[u8]) -> Result<Loaded> {
    let pkg = Package::open(bytes)?;
    let main = pkg
        .main_part("officeDocument")?
        .filter(|p| pkg.has(p))
        .or_else(|| {
            pkg.has("xl/workbook.xml")
                .then(|| "xl/workbook.xml".to_string())
        })
        .ok_or_else(|| Error::Format("Keine Excel-Arbeitsmappe gefunden.".into()))?;
    let wb = pkg
        .xml(&main)?
        .ok_or_else(|| Error::Format("Arbeitsmappe fehlt".into()))?;
    let rels = pkg.rels(&main)?;
    let by_kind = |k: &str| rels.of_kind(k).map(|r| r.target.clone());
    let mut warnings = BTreeSet::new();
    if pkg.has_vba() {
        warnings.insert(ondura_i18n::tr!("Die Datei enthält VBA-Makros. Ondura führt sie nicht aus; beim Speichern werden sie nicht übernommen. Eigene Makros legen Sie unter Ansicht/Entwicklertools › Makros an.").to_string());
    }

    // Texts of the cells, and whether a cell has them already.
    let shared: Vec<(String, std::cell::Cell<bool>)> =
        match by_kind("sharedStrings").and_then(|t| pkg.xml(&t).ok().flatten()) {
            Some(sst) => sst
                .children_named("x:si")
                .map(|si| match si.child("x:t") {
                    Some(t) => t.text(),
                    None => si
                        .children_named("x:r")
                        .filter_map(|r| r.child("x:t"))
                        .map(|t| t.text())
                        .collect(),
                })
                .map(|t| (t, std::cell::Cell::new(false)))
                .collect(),
            None => Vec::new(),
        };
    let shared_text = |i: usize| {
        let (text, used) = shared.get(i)?;
        (!used.replace(true) || pkg.copy(text.len())).then(|| text.clone())
    };

    let theme: Vec<String> = by_kind("theme")
        .and_then(|t| pkg.xml(&t).ok().flatten())
        .and_then(|th| th.find("a:clrScheme").cloned())
        .map(|cs| {
            cs.elements()
                .map(|c| {
                    c.child("a:srgbClr")
                        .and_then(|x| x.attr("val"))
                        .or_else(|| c.child("a:sysClr").and_then(|x| x.attr("lastClr")))
                        .and_then(plain::color)
                        .map_or_else(|| "000000".into(), |c| c[1..].to_string())
                })
                .collect()
        })
        .unwrap_or_default();

    let mut styles = vec![CellStyle::default()];
    let mut xf_map: Vec<usize> = Vec::new();
    let mut default_font: Option<(String, u32)> = None;
    let mut dxfs: Vec<CellStyle> = Vec::new();
    let mut style_tables: Option<StyleTables> = None;
    if let Some(st) = by_kind("styles").and_then(|t| pkg.xml(&t).ok().flatten()) {
        let mut tables = StyleTables {
            fonts: Vec::new(),
            fills: Vec::new(),
            borders: Vec::new(),
            num_fmts: HashMap::new(),
            theme,
        };
        if let Some(nf) = st.child("x:numFmts") {
            for f in nf.children_named("x:numFmt") {
                if let (Some(id), Some(code)) = (
                    f.attr("numFmtId").and_then(|v| v.parse().ok()),
                    f.attr("formatCode").filter(|c| c.len() <= MAX_FORMAT),
                ) {
                    tables.num_fmts.insert(id, code.to_string());
                }
            }
        }
        if let Some(fonts) = st.child("x:fonts") {
            tables.fonts = fonts.children_named("x:font").cloned().collect();
        }
        if let Some(fills) = st.child("x:fills") {
            tables.fills = fills
                .children_named("x:fill")
                .map(|f| {
                    let p = f.child("x:patternFill")?;
                    if matches!(p.attr("patternType"), None | Some("none")) {
                        return None;
                    }
                    tables
                        .color(p.child("x:fgColor"))
                        .or_else(|| tables.color(p.child("x:bgColor")))
                })
                .collect();
        }
        if let Some(borders) = st.child("x:borders") {
            tables.borders = borders
                .children_named("x:border")
                .map(|b| {
                    let side = |n: &str| border_style(b.child(n));
                    [
                        side("x:top"),
                        side("x:bottom"),
                        side("x:left").or_else(|| side("x:start")),
                        side("x:right").or_else(|| side("x:end")),
                    ]
                })
                .collect();
        }
        if let Some(f0) = tables.fonts.first() {
            let name = f0
                .child("x:name")
                .and_then(|n| n.attr("val"))
                .and_then(plain::font)
                .unwrap_or_else(|| "Calibri".into());
            let size = f0
                .child("x:sz")
                .and_then(|n| n.attr("val"))
                .and_then(plain::measure)
                .unwrap_or(11.0);
            default_font = Some((name, (size * 10.0).round() as u32));
        }
        if let Some(list) = st.child("x:dxfs") {
            for dxf in list.children_named("x:dxf") {
                if dxfs.len() == MAX_STYLES {
                    pkg.too_much();
                    break;
                }
                let mut s = CellStyle::default();
                if let Some(font) = dxf.child("x:font") {
                    let flag = |n: &str| {
                        font.child(n)
                            .map(|e| !matches!(e.attr("val"), Some("0" | "false")))
                            .unwrap_or(false)
                    };
                    s.bold = flag("x:b");
                    s.italic = flag("x:i");
                    s.strike = flag("x:strike");
                    s.underline = font
                        .child("x:u")
                        .map(|u| u.attr("val") != Some("none"))
                        .unwrap_or(false);
                    s.color = tables.color(font.child("x:color"));
                }
                if let Some(p) = dxf.child("x:fill").and_then(|f| f.child("x:patternFill")) {
                    s.fill = tables
                        .color(p.child("x:bgColor"))
                        .or_else(|| tables.color(p.child("x:fgColor")));
                }
                s.num_fmt = dxf
                    .child("x:numFmt")
                    .and_then(|n| n.attr("formatCode"))
                    .filter(|c| c.len() <= MAX_FORMAT)
                    .map(String::from);
                if let Some(b) = dxf.child("x:border") {
                    let side = |n: &str| border_style(b.child(n));
                    [s.border_top, s.border_bottom, s.border_left, s.border_right] = [
                        side("x:top"),
                        side("x:bottom"),
                        side("x:left"),
                        side("x:right"),
                    ];
                }
                dxfs.push(s);
            }
        }
        let mut index: HashMap<CellStyle, usize> = HashMap::new();
        index.insert(CellStyle::default(), 0);
        if let Some(xfs) = st.child("x:cellXfs") {
            for xf in xfs.children_named("x:xf") {
                if xf_map.len() == MAX_STYLES {
                    pkg.too_much();
                    break;
                }
                let mut s = CellStyle::default();
                let num: u32 = xf
                    .attr("numFmtId")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                if num != 0 {
                    s.num_fmt = tables.num_fmts.get(&num).cloned().or_else(|| {
                        BUILTIN_FORMATS
                            .iter()
                            .find(|(i, _)| *i == num)
                            .map(|(_, c)| c.to_string())
                    });
                }
                if let Some(font) = xf
                    .attr("fontId")
                    .and_then(|v| v.parse::<usize>().ok())
                    .and_then(|i| tables.fonts.get(i))
                {
                    let flag = |n: &str| {
                        font.child(n)
                            .map(|e| !matches!(e.attr("val"), Some("0" | "false")))
                            .unwrap_or(false)
                    };
                    s.bold = flag("x:b");
                    s.italic = flag("x:i");
                    s.strike = flag("x:strike");
                    s.underline = font
                        .child("x:u")
                        .map(|u| u.attr("val") != Some("none"))
                        .unwrap_or(false);
                    let name = font
                        .child("x:name")
                        .and_then(|n| n.attr("val"))
                        .and_then(plain::font);
                    let size = font
                        .child("x:sz")
                        .and_then(|n| n.attr("val"))
                        .and_then(plain::measure)
                        .map(|v| (v * 10.0).round() as u32);
                    if let Some((dn, ds)) = &default_font {
                        s.font = name.filter(|n| n != dn);
                        s.size10 = size.filter(|v| v != ds);
                    }
                    s.color = tables
                        .color(font.child("x:color"))
                        .filter(|c| c != "#000000");
                }
                s.fill = xf
                    .attr("fillId")
                    .and_then(|v| v.parse::<usize>().ok())
                    .and_then(|i| tables.fills.get(i).cloned().flatten());
                if let Some(b) = xf
                    .attr("borderId")
                    .and_then(|v| v.parse::<usize>().ok())
                    .and_then(|i| tables.borders.get(i))
                {
                    [s.border_top, s.border_bottom, s.border_left, s.border_right] = b.clone();
                }
                if let Some(pr) = xf.child("x:protection") {
                    s.locked = pr.attr("locked").map(|v| v != "0" && v != "false");
                    s.hide_formula = matches!(pr.attr("hidden"), Some("1" | "true"));
                }
                if let Some(al) = xf.child("x:alignment") {
                    s.h_align = al
                        .attr("horizontal")
                        .filter(|h| !matches!(*h, "general"))
                        .map(|h| match h {
                            "centerContinuous" | "distributed" => "center".to_string(),
                            "fill" => "left".to_string(),
                            other => other.to_string(),
                        });
                    s.v_align = al.attr("vertical").filter(|v| *v != "bottom").map(|v| {
                        if v == "center" {
                            "middle".to_string()
                        } else {
                            v.to_string()
                        }
                    });
                    s.wrap = matches!(al.attr("wrapText"), Some("1" | "true"));
                    s.indent = al
                        .attr("indent")
                        .and_then(|v| v.parse().ok())
                        .filter(|v| *v > 0);
                    s.rotation = al
                        .attr("textRotation")
                        .and_then(|v| v.parse().ok())
                        .filter(|v| *v > 0 && (*v <= 180 || *v == 255));
                }
                let idx = *index.entry(s.clone()).or_insert_with(|| {
                    styles.push(s);
                    styles.len() - 1
                });
                xf_map.push(idx);
            }
        }
        style_tables = Some(tables);
    }

    let mut sheets = Vec::new();
    let protect_structure = wb
        .child("x:workbookProtection")
        .is_some_and(|p| matches!(p.attr("lockStructure"), Some("1" | "true")));
    let manual_calc = wb
        .child("x:calcPr")
        .and_then(|c| c.attr("calcMode"))
        .is_some_and(|m| m == "manual");
    let mut active = 0usize;
    if let Some(v) = wb.find("x:workbookView") {
        active = v
            .attr("activeTab")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
    }
    let mut names = Vec::new();
    // Print areas and titles by sheet position: (name, formula).
    let mut print_names: HashMap<usize, Vec<(&str, String)>> = HashMap::new();
    if let Some(d) = wb.find("x:definedNames") {
        for n in d.children_named("x:definedName") {
            let name = n.attr("name").unwrap_or_default();
            if let (Some("_xlnm.Print_Area" | "_xlnm.Print_Titles"), Some(si)) = (
                Some(name),
                n.attr("localSheetId").and_then(|v| v.parse().ok()),
            ) {
                print_names.entry(si).or_default().push((name, n.text()));
                continue;
            }
            if name.is_empty() || name.starts_with("_xlnm") || name.starts_with("_xlfn") {
                continue;
            }
            let formula = xlfn::strip(n.text().trim().trim_start_matches('='));
            if formula.contains("#REF!") {
                continue;
            }
            names.push(DefinedName {
                name: name.to_string(),
                formula,
                sheet: n.attr("localSheetId").and_then(|v| v.parse().ok()),
                hidden: matches!(n.attr("hidden"), Some("1" | "true")),
            });
        }
    }
    let chart_sheets: HashSet<&str> = rels
        .iter()
        .filter(|r| r.kind == "chartsheet")
        .map(|r| r.target.as_str())
        .collect();
    // Steps for the results of array formulas and for data tables.
    let mut spill_steps = MAX_STEPS;
    let mut table_cells = MAX_TABLE_CELLS;
    let sheet_list = wb.child("x:sheets");
    let sheet_list = sheet_list.iter().flat_map(|s| s.children_named("x:sheet"));
    for (pos, sh) in sheet_list.enumerate() {
        let name = plain::short(sh.attr("name").unwrap_or("Tabelle"), MAX_SHEET_NAME);
        let Some(target) = sh
            .attr("r:id")
            .and_then(|id| rels.get(id))
            .map(|r| r.target.clone())
        else {
            continue;
        };
        if chart_sheets.contains(target.as_str()) || target.contains("chartsheet") {
            warnings
                .insert(ondura_i18n::tr!("Diagrammblätter werden nicht unterstützt.").to_string());
            continue;
        }
        let Some(ws) = pkg.xml(&target)? else {
            continue;
        };
        if !pkg.room::<Sheet>() {
            break;
        }
        let srels = pkg.rels(&target)?;
        let mut sheet = Sheet::new(&name);
        sheet.hidden = sh.attr("state").is_some_and(|s| s != "visible");
        sheet.tab_color = ws
            .child("x:sheetPr")
            .and_then(|p| p.child("x:tabColor"))
            .and_then(|c| c.attr("rgb"))
            .and_then(plain::argb);
        if let Some(view) = ws.find("x:sheetView") {
            sheet.show_grid = view.attr("showGridLines") != Some("0");
            if let Some(pane) = view
                .child("x:pane")
                .filter(|p| matches!(p.attr("state"), Some("frozen" | "frozenSplit")))
            {
                let split = |n: &str, most: u32| {
                    let v = pane.attr(n).and_then(plain::measure);
                    (v.unwrap_or(0.0) as u32).min(most)
                };
                sheet.freeze_cols = split("xSplit", MAX_COLS);
                sheet.freeze_rows = split("ySplit", MAX_ROWS);
            }
        }
        for (c, cols) in column_settings(&ws) {
            let hidden = matches!(c.attr("hidden"), Some("1" | "true"));
            let width = c.attr("width").and_then(plain::measure);
            let level: u8 = c
                .attr("outlineLevel")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            for i in cols {
                if let Some(w) = width {
                    sheet.cols.insert(i, side_px(w * 7.0 + 5.0).round());
                }
                if hidden {
                    sheet.hidden_cols.push(i);
                }
                if level > 0 {
                    sheet.col_levels.insert(i, level.min(7));
                }
            }
        }
        let mut shared_f: HashMap<&str, (String, u32, u32)> = HashMap::new();
        // Results of dynamic array formulas are recalculated, not kept.
        let mut spill_ranges: Vec<(u32, u32, u32, u32)> = Vec::new();
        // Excel data tables (What-if) become MULTIPLE.OPERATIONS formulas.
        #[allow(clippy::type_complexity)]
        let mut data_tables: Vec<((u32, u32), String, bool, bool, String, String)> = Vec::new();
        if let Some(data) = ws.child("x:sheetData") {
            for row in data.children_named("x:row") {
                let rnum: Option<u32> = row
                    .attr("r")
                    .and_then(|v| v.parse().ok())
                    .filter(|r| (1..=MAX_ROWS).contains(r));
                if let (Some(r), Some(ht)) = (rnum, row.attr("ht").and_then(plain::measure))
                    && matches!(row.attr("customHeight"), Some("1" | "true"))
                {
                    sheet.rows.insert(r - 1, side_px(ht * 4.0 / 3.0).round());
                }
                if let Some(r) = rnum
                    && matches!(row.attr("hidden"), Some("1" | "true"))
                {
                    sheet.hidden_rows.push(r - 1);
                }
                if let (Some(r), Some(l)) = (
                    rnum,
                    row.attr("outlineLevel")
                        .and_then(|v| v.parse::<u8>().ok())
                        .filter(|l| *l > 0),
                ) {
                    sheet.row_levels.insert(r - 1, l.min(7));
                }
                let row_style = row
                    .attr("s")
                    .and_then(|v| v.parse::<usize>().ok())
                    .filter(|_| matches!(row.attr("customFormat"), Some("1" | "true")));
                let mut next_col = 0u32;
                for c in row.children_named("x:c") {
                    let (r0, c0) = match c.attr("r").and_then(parse_ref) {
                        Some(x) => x,
                        None if next_col >= MAX_COLS => continue,
                        None => (rnum.unwrap_or(1) - 1, next_col),
                    };
                    next_col = c0 + 1;
                    let key = cell_ref(r0, c0);
                    let xf = c
                        .attr("s")
                        .and_then(|v| v.parse::<usize>().ok())
                        .or(row_style)
                        .unwrap_or(0);
                    let mut cell = Cell {
                        s: xf_map.get(xf).copied().unwrap_or(0),
                        ..Default::default()
                    };
                    let v = c.child("x:v").map(|v| v.text());
                    match c.attr("t").unwrap_or("n") {
                        "s" => {
                            cell.v = v
                                .and_then(|i| i.trim().parse::<usize>().ok())
                                .and_then(shared_text)
                                .map(Value::Text)
                        }
                        "str" => cell.v = v.map(Value::Text),
                        "inlineStr" => cell.v = c.child("x:is").map(|is| Value::Text(is.text())),
                        "b" => cell.v = v.map(|v| Value::Bool(v.trim() == "1")),
                        "e" => cell.e = v,
                        "d" => cell.v = v.map(Value::Text),
                        _ => cell.v = v.and_then(|v| plain::number(v.trim())).map(Value::Number),
                    }
                    if let Some(f) = c.child("x:f") {
                        let text = f.text();
                        if f.attr("t") == Some("dataTable") {
                            data_tables.push((
                                (r0, c0),
                                f.attr("ref").unwrap_or_default().to_string(),
                                matches!(f.attr("dt2D"), Some("1" | "true")),
                                matches!(f.attr("dtr"), Some("1" | "true")),
                                f.attr("r1").unwrap_or_default().to_string(),
                                f.attr("r2").unwrap_or_default().to_string(),
                            ));
                        } else if f.attr("t") == Some("shared") {
                            let si = f.attr("si").unwrap_or_default();
                            if !text.trim().is_empty() {
                                shared_f.insert(si, (text.clone(), r0, c0));
                                cell.f = Some(text);
                            } else if let Some((base, br, bc)) = shared_f.get(si)
                                && pkg.copy(base.len())
                            {
                                cell.f = Some(shift_formula(
                                    base,
                                    r0 as i64 - *br as i64,
                                    c0 as i64 - *bc as i64,
                                ));
                            }
                        } else if !text.trim().is_empty() {
                            if f.attr("t") == Some("array")
                                && let Some(range) = f.attr("ref").and_then(parse_range)
                                && cells_of(range) > 1
                            {
                                let (r1, c1, r2, c2) = range;
                                spill_ranges.push(range);
                                cell.spill =
                                    Some(format!("{}:{}", cell_ref(r1, c1), cell_ref(r2, c2)));
                            }
                            cell.f = Some(text);
                        }
                        if let Some(f) = &mut cell.f {
                            *f = xlfn::strip(f);
                        }
                    }
                    if cell.v.is_some() || cell.f.is_some() || cell.e.is_some() || cell.s != 0 {
                        sheet.cells.insert(key, cell);
                    }
                }
            }
        }
        sheet.clear_spilled(&spill_ranges, &mut spill_steps);
        for (_, range, two_d, row_input, r1, r2) in data_tables {
            let Some((top, left, bottom, right)) = parse_range(&range) else {
                continue;
            };
            if top == 0 || left == 0 {
                continue;
            }
            // Too many: the results in the file stay as they are.
            let area = cells_of((top, left, bottom, right));
            let Some(rest) = table_cells.checked_sub(area) else {
                continue;
            };
            table_cells = rest;
            let abs = |r: u32, c: u32| format!("${}${}", col_name(c), r + 1);
            let input = |s: &str| parse_ref(s).map(|(r, c)| abs(r, c));
            let (Some(i1), i2) = (input(&r1), input(&r2)) else {
                continue;
            };
            for r in top..=bottom {
                for c in left..=right {
                    let f = if two_d {
                        let Some(i2) = &i2 else { continue };
                        format!(
                            "MULTIPLE.OPERATIONS({},{i1},{},{i2},{})",
                            abs(top - 1, left - 1),
                            cell_ref_rel(top - 1, c, true),
                            cell_ref_rel(r, left - 1, false)
                        )
                    } else if row_input {
                        format!(
                            "MULTIPLE.OPERATIONS({},{i1},{})",
                            cell_ref_rel(r, left - 1, false),
                            cell_ref_rel(top - 1, c, true)
                        )
                    } else {
                        format!(
                            "MULTIPLE.OPERATIONS({},{i1},{})",
                            cell_ref_rel(top - 1, c, true),
                            cell_ref_rel(r, left - 1, false)
                        )
                    };
                    let cell = sheet.cells.entry(cell_ref(r, c)).or_default();
                    cell.f = Some(f);
                }
            }
        }
        if let Some(sc) = ws.child("x:scenarios") {
            for s in sc.children_named("x:scenario") {
                sheet.scenarios.push(Scenario {
                    name: s.attr("name").unwrap_or_default().to_string(),
                    comment: s.attr("comment").map(String::from),
                    cells: s
                        .children_named("x:inputCells")
                        .filter_map(|c| {
                            Some(ScenarioCell {
                                cell: c.attr("r")?.to_string(),
                                value: c.attr("val").unwrap_or_default().to_string(),
                            })
                        })
                        .collect(),
                });
            }
        }
        if let Some(m) = ws.child("x:mergeCells") {
            sheet.merges = m
                .children_named("x:mergeCell")
                .filter_map(|c| parse_range(c.attr("ref")?))
                .map(|(r1, c1, r2, c2)| format!("{}:{}", cell_ref(r1, c1), cell_ref(r2, c2)))
                .collect();
        }
        if let Some(af) = ws
            .child("x:autoFilter")
            .and_then(|a| a.attr("ref").map(|r| (a, r)))
        {
            let (af, range) = af;
            if af
                .children_named("x:filterColumn")
                .any(|fc| fc.child("x:filters").is_none())
            {
                warnings.insert(ondura_i18n::tr!("Benutzerdefinierte Filterkriterien werden als ausgeblendete Zeilen übernommen.").to_string());
            }
            let columns = read_filter_columns(af);
            sheet.auto_filter = Some(AutoFilter {
                range: range.to_string(),
                columns,
            });
        }
        for cf in ws.children_named("x:conditionalFormatting") {
            let Some(range) = cf.attr("sqref") else {
                continue;
            };
            let mut rules: Vec<(u32, CondRule)> = Vec::new();
            for r in cf.children_named("x:cfRule") {
                let kind = r.attr("type").unwrap_or_default();
                let supported = [
                    "cellIs",
                    "expression",
                    "containsText",
                    "notContainsText",
                    "beginsWith",
                    "endsWith",
                    "containsBlanks",
                    "notContainsBlanks",
                    "duplicateValues",
                    "uniqueValues",
                    "top10",
                    "aboveAverage",
                    "colorScale",
                    "dataBar",
                ];
                if !supported.contains(&kind) {
                    warnings.insert(ondura_i18n::tr!("Symbolsätze und einige Regeln der bedingten Formatierung werden nicht unterstützt.").to_string());
                    continue;
                }
                if !pkg.room::<CondRule>() {
                    break;
                }
                let flag = |n: &str| matches!(r.attr(n), Some("1" | "true"));
                let mut rule = CondRule {
                    kind: kind.to_string(),
                    operator: r.attr("operator").map(String::from),
                    formulas: r.children_named("x:formula").map(|f| f.text()).collect(),
                    text: r.attr("text").map(String::from),
                    rank: r.attr("rank").and_then(|v| v.parse().ok()),
                    bottom: flag("bottom"),
                    percent: flag("percent"),
                    below: r
                        .attr("aboveAverage")
                        .is_some_and(|v| v == "0" || v == "false"),
                    stop: flag("stopIfTrue"),
                    style: r
                        .attr("dxfId")
                        .and_then(|v| v.parse::<usize>().ok())
                        .and_then(|i| dxfs.get(i).cloned()),
                    colors: Vec::new(),
                };
                if let Some(scale) = r.child("x:colorScale").or_else(|| r.child("x:dataBar")) {
                    rule.colors = scale
                        .children_named("x:color")
                        .filter_map(|c| style_tables.as_ref().and_then(|t| t.color(Some(c))))
                        .collect();
                }
                rules.push((
                    r.attr("priority")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(u32::MAX),
                    rule,
                ));
            }
            rules.sort_by_key(|(p, _)| *p);
            if !rules.is_empty() {
                sheet.cond_formats.push(CondFormat {
                    range: range.to_string(),
                    rules: rules.into_iter().map(|(_, r)| r).collect(),
                });
            }
        }
        let drawing = ws.child("x:drawing").and_then(|d| d.attr("r:id"));
        if let Some(drawing) = drawing.and_then(|rid| srels.get(rid)) {
            read_drawing(&pkg, &drawing.target, &mut sheet, &mut warnings)?;
        }
        read_review(&pkg, &srels, &ws, &mut sheet)?;
        sheet.page = PageSetup::from_xlsx(&ws);
        for (kind, formula) in print_names.get(&pos).into_iter().flatten() {
            let page = sheet.page.get_or_insert_with(PageSetup::default);
            for part in formula.split(',') {
                let r = part
                    .rsplit_once('!')
                    .map(|x| x.1)
                    .unwrap_or(part)
                    .trim()
                    .replace('$', "");
                if print_range(&r).is_none() {
                    continue;
                }
                if *kind == "_xlnm.Print_Area" {
                    page.print_area = Some(r);
                } else if r.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                    page.title_rows = Some(r);
                } else {
                    page.title_cols = Some(r);
                }
            }
        }
        if let Some(dv) = ws.child("x:dataValidations") {
            for v in dv.children_named("x:dataValidation") {
                let Some(range) = v.attr("sqref") else {
                    continue;
                };
                if !pkg.room::<Validation>() {
                    break;
                }
                let flag = |n: &str| matches!(v.attr(n), Some("1" | "true"));
                let text = |n: &str| v.attr(n).filter(|t| !t.is_empty()).map(String::from);
                sheet.validations.push(Validation {
                    range: range.to_string(),
                    kind: v.attr("type").unwrap_or("none").to_string(),
                    operator: v.attr("operator").map(String::from),
                    formulas: ["x:formula1", "x:formula2"]
                        .iter()
                        .filter_map(|f| v.child(f))
                        .map(|f| f.text())
                        .collect(),
                    allow_blank: flag("allowBlank"),
                    // Excel's attribute is inverted: showDropDown="1" hides it.
                    hide_dropdown: flag("showDropDown"),
                    error_style: v.attr("errorStyle").map(String::from),
                    error_title: text("errorTitle"),
                    error: text("error"),
                    prompt_title: text("promptTitle"),
                    prompt: text("prompt"),
                });
            }
            sheet
                .validations
                .retain(|v| v.kind != "none" || v.prompt.is_some());
        }
        // Sparklines live in the x14 extension (namespaced elements arrive
        // with their local names).
        let mut groups = Vec::new();
        ws.find_all("sparklineGroup", &mut groups);
        for g in groups {
            let color = |n: &str| g.child(n).and_then(|c| c.attr("rgb")).and_then(plain::argb);
            let mut items = Vec::new();
            g.find_all("sparkline", &mut items);
            for sp in items {
                let (Some(source), Some(cell)) = (
                    sp.child("f").map(|f| f.text()),
                    sp.child("sqref").map(|f| f.text()),
                ) else {
                    continue;
                };
                if !pkg.room::<Sparkline>() {
                    break;
                }
                sheet.sparklines.push(Sparkline {
                    cell: cell.trim().to_string(),
                    source: source.trim().to_string(),
                    kind: g
                        .attr("type")
                        .filter(|t| matches!(*t, "column" | "stacked"))
                        .unwrap_or("line")
                        .to_string(),
                    color: color("colorSeries"),
                    negative_color: color("colorNegative"),
                    markers: matches!(g.attr("markers"), Some("1" | "true")),
                });
            }
        }
        if let Some(parts) = ws.child("x:tableParts") {
            for tp in parts.children_named("x:tablePart") {
                let Some(t) = tp.attr("r:id").and_then(|id| srels.get(id)) else {
                    continue;
                };
                let Some(tx) = pkg.xml(&t.target)? else {
                    continue;
                };
                if let Some(table) = read_table(&tx)
                    && pkg.room::<SheetTable>()
                {
                    sheet.tables.push(table);
                }
            }
            // "This row" references are kept the short way: [@Spalte].
            if !sheet.tables.is_empty() {
                let tables = TablePlaces::of(&sheet.tables);
                let mut steps = 20 * MAX_STEPS;
                for (k, cell) in sheet.cells.iter_mut() {
                    let Some(f) = cell.f.as_mut().filter(|f| structured::this_row(f)) else {
                        continue;
                    };
                    // Out of steps: the reference names its table then.
                    steps = steps.saturating_sub(sheet.tables.len() as u64);
                    let place = parse_ref(k).filter(|_| steps > 0);
                    let own = place.and_then(|(r, c)| tables.at(r, c));
                    *f = structured::from_file(f, own);
                }
            }
        }
        sheets.push(sheet);
    }
    if sheets.is_empty() {
        sheets.push(Sheet::new("Tabelle1"));
    }
    let (title, author) = package::read_core(&pkg);
    let active = active.min(sheets.len() - 1);
    names.retain(|n| n.sheet.is_none_or(|s| s < sheets.len()));
    pkg.checked()?;
    Ok(Loaded {
        workbook: Workbook {
            protect_structure,
            manual_calc,
            sheets,
            styles,
            active,
            title,
            author,
            names,
            extras: package::read_custom(&pkg)
                .into_iter()
                .find(|(k, _)| k == EXTRAS_PROPERTY)
                .map(|(_, v)| v),
        },
        warnings: warnings.into_iter().collect(),
    })
}

fn xdr_pos(e: &Element) -> (u32, f64, u32, f64) {
    let num = |n: &str| {
        e.child(n)
            .map(|v| v.text())
            .and_then(|v| plain::measure(v.trim()))
            .unwrap_or(0.0)
    };
    (
        (num("xdr:col") as u32).min(MAX_COLS - 1),
        num("xdr:colOff") / EMU_PER_PX,
        (num("xdr:row") as u32).min(MAX_ROWS - 1),
        num("xdr:rowOff") / EMU_PER_PX,
    )
}

/// Notes, hyperlinks, protection and column outline levels of a worksheet.
fn read_review(pkg: &Package, srels: &Rels, ws: &Element, sheet: &mut Sheet) -> Result<()> {
    // Notes (comments part).
    if let Some(c) = srels.of_kind("comments")
        && let Some(cx) = pkg.xml(&c.target)?
    {
        let authors: Vec<String> = cx
            .child("x:authors")
            .map(|a| {
                a.children_named("x:author")
                    .map(|x| plain::short(&x.text(), 255))
                    .collect()
            })
            .unwrap_or_default();
        if let Some(list) = cx.child("x:commentList") {
            for cm in list.children_named("x:comment") {
                let Some(cell) = cm.attr("ref") else { continue };
                let mut ts = Vec::new();
                if let Some(t) = cm.child("x:text") {
                    t.find_all("x:t", &mut ts);
                }
                let text: String = ts.iter().map(|t| t.text()).collect();
                let author = cm
                    .attr("authorId")
                    .and_then(|i| i.parse::<usize>().ok())
                    .and_then(|i| authors.get(i).cloned())
                    .filter(|a| !a.is_empty());
                // Excel starts a note with "Author:" in bold; keep the text only.
                let text = match &author {
                    Some(a) => text
                        .strip_prefix(&format!("{a}:"))
                        .map(|t| t.trim_start_matches(['\n', '\r']).to_string())
                        .unwrap_or(text),
                    None => text,
                };
                if !pkg.room::<Note>() {
                    break;
                }
                sheet.notes.push(Note {
                    cell: cell.to_string(),
                    text,
                    author,
                    visible: false,
                });
            }
        }
        // Shown notes: the VML shape is not hidden.
        if let Some(v) = srels.of_kind("vmlDrawing")
            && let Some(raw) = pkg.part(&v.target)
        {
            let vml = String::from_utf8_lossy(raw);
            let mut note_at: HashMap<String, usize> = HashMap::new();
            for (i, n) in sheet.notes.iter().enumerate() {
                note_at.entry(n.cell.clone()).or_insert(i);
            }
            for shape in vml.split("<v:shape ").skip(1) {
                let row = shape
                    .split("<x:Row>")
                    .nth(1)
                    .and_then(|x| x.split('<').next())
                    .and_then(|x| x.trim().parse::<u32>().ok());
                let col = shape
                    .split("<x:Column>")
                    .nth(1)
                    .and_then(|x| x.split('<').next())
                    .and_then(|x| x.trim().parse::<u32>().ok());
                let visible = shape.contains("<x:Visible")
                    || !shape
                        .split('>')
                        .next()
                        .unwrap_or("")
                        .contains("visibility:hidden");
                if let (Some(r), Some(c), true) = (row, col, visible)
                    && r < MAX_ROWS
                    && c < MAX_COLS
                    && let Some(i) = note_at.get(&cell_ref(r, c))
                {
                    sheet.notes[*i].visible = true;
                }
            }
        }
    }
    // Hyperlinks.
    if let Some(hl) = ws.child("x:hyperlinks") {
        for h in hl.children_named("x:hyperlink") {
            let Some(cell) = h.attr("ref") else { continue };
            let target = if let Some(rel) = h.attr("r:id").and_then(|id| srels.get(id)) {
                if !pkg.copy(size_of::<Link>() + rel.target.len()) {
                    break;
                }
                let mut t = rel.target.clone();
                if let Some(loc) = h.attr("location") {
                    t = format!("{t}#{loc}");
                }
                t
            } else if let Some(loc) = h.attr("location") {
                format!("#{loc}")
            } else {
                continue;
            };
            // A link on a range applies to its first cell.
            let first = cell.split(':').next().unwrap_or(cell).to_string();
            sheet.links.push(Link {
                cell: first,
                target,
                tooltip: h.attr("tooltip").map(String::from),
            });
        }
    }
    // Protection.
    if let Some(p) = ws
        .child("x:sheetProtection")
        .filter(|p| matches!(p.attr("sheet"), Some("1" | "true")))
    {
        // "0" means the action is not protected (allowed).
        let allowed = |a: &str, default_allowed: bool| {
            p.attr(a)
                .map(|v| v == "0" || v == "false")
                .unwrap_or(default_allowed)
        };
        sheet.protection = Some(Protection {
            password: p.attr("password").map(String::from),
            algorithm: p.attr("algorithmName").map(String::from),
            hash: p.attr("hashValue").map(String::from),
            salt: p.attr("saltValue").map(String::from),
            spin_count: p.attr("spinCount").and_then(|v| v.parse().ok()),
            format_cells: allowed("formatCells", false),
            insert_rows: allowed("insertRows", false),
            delete_rows: allowed("deleteRows", false),
            sort: allowed("sort", false),
            auto_filter: allowed("autoFilter", false),
            select_locked: allowed("selectLockedCells", true),
            ..Default::default()
        });
    }
    Ok(())
}

/// The `x:col` elements of a worksheet with the columns (from 0) they are for.
/// Settings for all columns up to the last are taken for the first thousand,
/// and a column has only one setting.
fn column_settings(ws: &Element) -> Vec<(&Element, std::ops::Range<u32>)> {
    let mut left = MAX_COLS;
    let cols = ws.child("x:cols");
    let cols = cols.iter().flat_map(|c| c.children_named("x:col"));
    cols.map_while(|c| {
        let n = |a: &str| c.attr(a).and_then(|v| v.parse::<u32>().ok());
        let first = n("min").unwrap_or(1).clamp(1, MAX_COLS) - 1;
        let end = n("max").unwrap_or(first + 1).min(MAX_COLS);
        let end = end.clamp(first, first + 1001);
        left = left.checked_sub(end - first)?;
        Some((c, first..end))
    })
    .collect()
}

fn read_filter_columns(af: &Element) -> Vec<FilterColumn> {
    let mut columns = Vec::new();
    for fc in af.children_named("x:filterColumn") {
        let col = fc.attr("colId").and_then(|v| v.parse().ok()).unwrap_or(0);
        if let Some(f) = fc.child("x:filters") {
            let mut values: Vec<String> = f
                .children_named("x:filter")
                .filter_map(|v| v.attr("val"))
                .map(String::from)
                .collect();
            if matches!(f.attr("blank"), Some("1" | "true")) {
                values.push(String::new());
            }
            columns.push(FilterColumn { col, values });
        }
    }
    columns
}

fn auto_filter_xml(af: &AutoFilter) -> String {
    let mut x = format!(r#"<autoFilter ref="{}""#, esc(&af.range));
    if af.columns.is_empty() {
        x.push_str("/>");
        return x;
    }
    x.push('>');
    for fc in &af.columns {
        let blank = fc.values.iter().any(|v| v.is_empty());
        x.push_str(&format!(
            r#"<filterColumn colId="{}"><filters{}>"#,
            fc.col,
            if blank { r#" blank="1""# } else { "" }
        ));
        for v in fc.values.iter().filter(|v| !v.is_empty()) {
            x.push_str(&format!(r#"<filter val="{}"/>"#, esc(v)));
        }
        x.push_str("</filters></filterColumn>");
    }
    x.push_str("</autoFilter>");
    x
}

/// Range of a table without its totals row (the range its filter covers).
fn table_filter_range(t: &SheetTable) -> Option<String> {
    let (r1, c1, r2, c2) = t.rect()?;
    Some(format!(
        "{}:{}",
        cell_ref(r1, c1),
        cell_ref(r2 - u32::from(t.totals_row && r2 > r1), c2)
    ))
}

fn table_xml(t: &SheetTable, id: usize) -> String {
    let mut x = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="{id}" name="{}" displayName="{}" ref="{}"{}{}>"#,
        esc(&t.name),
        esc(&t.name),
        esc(&t.range),
        if t.header_row {
            ""
        } else {
            r#" headerRowCount="0""#
        },
        if t.totals_row {
            r#" totalsRowCount="1""#
        } else {
            r#" totalsRowShown="0""#
        },
    );
    if t.header_row && t.filter {
        x.push_str(&auto_filter_xml(&AutoFilter {
            range: table_filter_range(t).unwrap_or_default(),
            columns: t.filter_columns.clone(),
        }));
    }
    x.push_str(&format!(r#"<tableColumns count="{}">"#, t.columns.len()));
    for (i, c) in t.columns.iter().enumerate() {
        x.push_str(&format!(
            r#"<tableColumn id="{}" name="{}""#,
            i + 1,
            esc(&c.name)
        ));
        if let Some(f) = &c.totals_function {
            x.push_str(&format!(r#" totalsRowFunction="{}""#, esc(f)));
        }
        if let Some(l) = &c.totals_label {
            x.push_str(&format!(r#" totalsRowLabel="{}""#, esc(l)));
        }
        match &c.formula {
            Some(f) => x.push_str(&format!(
                "><calculatedColumnFormula>{}</calculatedColumnFormula></tableColumn>",
                esc(&xlfn::add(&structured::to_file(f, Some(&t.name))))
            )),
            None => x.push_str("/>"),
        }
    }
    x.push_str("</tableColumns>");
    x.push_str(&format!(
        r#"<tableStyleInfo name="{}" showFirstColumn="{}" showLastColumn="{}" showRowStripes="{}" showColumnStripes="{}"/></table>"#,
        esc(t.style.as_deref().unwrap_or("TableStyleMedium2")),
        u8::from(t.first_col),
        u8::from(t.last_col),
        u8::from(t.banded_rows),
        u8::from(t.banded_cols)
    ));
    x
}

/// A table part (`xl/tables/tableN.xml`); its filter becomes the sheet's.
fn read_table(t: &Element) -> Option<SheetTable> {
    let range = t.attr("ref")?.to_string();
    let name = t.attr("displayName").or(t.attr("name"))?.to_string();
    let header_row = t.attr("headerRowCount") != Some("0");
    let totals_row = t.attr("totalsRowCount").is_some_and(|v| v != "0")
        || t.attr("totalsRowShown") == Some("1") && t.attr("totalsRowCount").is_some();
    let info = t.child("x:tableStyleInfo");
    let flag = |a: &str| {
        info.and_then(|i| i.attr(a))
            .is_some_and(|v| v == "1" || v == "true")
    };
    let columns = t
        .child("x:tableColumns")
        .map(|cs| {
            cs.children_named("x:tableColumn")
                .map(|c| TableColumn {
                    name: c.attr("name").unwrap_or_default().to_string(),
                    totals_function: c
                        .attr("totalsRowFunction")
                        .filter(|f| *f != "none")
                        .map(String::from),
                    totals_label: c.attr("totalsRowLabel").map(String::from),
                    formula: c.child("x:calculatedColumnFormula").map(|f| {
                        structured::from_file(
                            &xlfn::strip(f.text().trim()),
                            t.attr("displayName").or(t.attr("name")),
                        )
                    }),
                })
                .collect()
        })
        .unwrap_or_default();
    let filter = t.child("x:autoFilter");
    Some(SheetTable {
        name,
        range,
        header_row,
        totals_row,
        style: info.and_then(|i| i.attr("name")).map(String::from),
        banded_rows: flag("showRowStripes"),
        banded_cols: flag("showColumnStripes"),
        first_col: flag("showFirstColumn"),
        last_col: flag("showLastColumn"),
        filter: filter.is_some(),
        filter_columns: filter.map(read_filter_columns).unwrap_or_default(),
        columns,
    })
}

/// Charts and pictures of a worksheet drawing part.
fn read_drawing(
    pkg: &Package,
    part: &str,
    sheet: &mut Sheet,
    warnings: &mut BTreeSet<String>,
) -> Result<()> {
    let Some(root) = pkg.xml(part)? else {
        return Ok(());
    };
    let rels = pkg.rels(part)?;
    let (across, down) = (sheet.ruler(true), sheet.ruler(false));
    for a in root.elements() {
        let Some(from) = a.child("xdr:from").map(xdr_pos) else {
            if a.name == "xdr:absoluteAnchor" {
                warnings.insert(
                    ondura_i18n::tr!("Absolut positionierte Objekte werden nicht angezeigt.")
                        .to_string(),
                );
            }
            continue;
        };
        let (col, dx, row, dy) = from;
        let (w, h) = match a.child("xdr:to").map(xdr_pos) {
            Some((c2, dx2, r2, dy2)) => {
                (across.span(col, dx, c2, dx2), down.span(row, dy, r2, dy2))
            }
            None => {
                let ext = a.child("xdr:ext");
                let v = |n: &str| {
                    ext.and_then(|e| e.attr(n))
                        .and_then(plain::measure)
                        .unwrap_or(0.0)
                        / EMU_PER_PX
                };
                (v("cx").max(10.0), v("cy").max(10.0))
            }
        };
        let anchor = Anchor {
            col,
            row,
            dx,
            dy,
            w,
            h,
        };
        // Excel 2016 charts (waterfall, histogram, funnel) come wrapped in
        // markup compatibility with a fallback shape.
        let chartex_frame = a
            .child("mc:AlternateContent")
            .and_then(|ac| ac.child("mc:Choice"))
            .and_then(|c| c.child("xdr:graphicFrame"));
        if let Some(frame) = chartex_frame {
            let rel = frame
                .find("a:graphicData")
                .and_then(|g| g.elements().next())
                .and_then(|c| c.attr("r:id"))
                .and_then(|id| rels.get(id));
            match rel
                .map(|r| pkg.xml(&r.target))
                .transpose()?
                .flatten()
                .and_then(|x| chartex::read(&x, pkg))
            {
                Some(chart) => sheet.charts.push(SheetChart { chart, anchor }),
                None => {
                    warnings.insert(
                        ondura_i18n::tr!("Einige Diagrammtypen werden nicht unterstützt.")
                            .to_string(),
                    );
                }
            }
        } else if let Some(frame) = a.child("xdr:graphicFrame") {
            let chart_rel = frame
                .find("c:chart")
                .and_then(|c| c.attr("r:id"))
                .and_then(|id| rels.get(id));
            match chart_rel
                .map(|r| pkg.xml(&r.target))
                .transpose()?
                .flatten()
                .and_then(|x| chart::read(&x, pkg))
            {
                Some((chart, partial)) => {
                    if partial {
                        warnings.insert(ondura_i18n::tr!(
                            "Kombinierte Diagramme werden als einfacher Diagrammtyp angezeigt."
                        ));
                    }
                    sheet.charts.push(SheetChart { chart, anchor });
                }
                None => {
                    warnings.insert(
                        ondura_i18n::tr!("Einige Diagrammtypen werden nicht unterstützt.")
                            .to_string(),
                    );
                }
            }
        } else if let Some(pic) = a.child("xdr:pic") {
            let target = pic
                .find("a:blip")
                .and_then(|b| b.attr("r:embed"))
                .and_then(|id| rels.get(id));
            if let Some(data) = target.and_then(|t| pkg.part(&t.target)) {
                let cnv = pic.find("xdr:cNvPr");
                let name = cnv.and_then(|c| c.attr("name")).map(String::from);
                let alt = cnv
                    .and_then(|c| c.attr("descr"))
                    .filter(|d| !d.is_empty())
                    .map(String::from);
                sheet.images.push(SheetImage {
                    src: package::data_url(package::mime_for(&target.unwrap().target), data),
                    anchor,
                    name,
                    alt,
                });
            }
        } else if let Some(sp) = a.child("xdr:sp").or_else(|| a.child("xdr:cxnSp")) {
            let pr = sp.child("xdr:spPr");
            let geom = pr
                .and_then(|p| p.child("a:prstGeom"))
                .and_then(|g| g.attr("prst"))
                .unwrap_or("rect");
            let text_box = sp
                .find("xdr:cNvSpPr")
                .and_then(|c| c.attr("txBox"))
                .is_some_and(|v| v == "1" || v == "true");
            let kind = match geom {
                _ if text_box => "textBox",
                "roundRect" | "ellipse" | "triangle" | "rightArrow" | "star5" => geom,
                "line" | "straightConnector1" => "line",
                _ => "rect",
            };
            let color = |e: Option<&Element>| -> Option<String> {
                let e = e?;
                if e.child("a:noFill").is_some() {
                    return None;
                }
                e.child("a:solidFill")
                    .and_then(|f| f.child("a:srgbClr"))
                    .and_then(|c| c.attr("val"))
                    .and_then(plain::color)
            };
            let ln = pr.and_then(|p| p.child("a:ln"));
            let explicit = |e: Option<&Element>| {
                e.is_some_and(|e| e.child("a:noFill").is_some() || e.child("a:solidFill").is_some())
            };
            let fill = if explicit(pr) {
                color(pr)
            } else if kind == "textBox" || kind == "line" {
                None
            } else {
                Some("#4472c4".into())
            };
            let line = if explicit(ln) {
                color(ln)
            } else {
                Some(
                    if kind == "textBox" {
                        "#000000"
                    } else {
                        "#2f528f"
                    }
                    .into(),
                )
            };
            let mut ts = Vec::new();
            let text_style = sp.child("xdr:txBody").and_then(|tx| {
                let rpr = tx.find("a:rPr");
                let algn = tx.find("a:pPr").and_then(|p| p.attr("algn"));
                let st = ShapeTextStyle {
                    size: rpr
                        .and_then(|r| r.attr("sz"))
                        .and_then(plain::measure)
                        .map(|v| v / 100.0)
                        .filter(|v| (*v - 11.0).abs() > 0.01),
                    bold: rpr.and_then(|r| r.attr("b")) == Some("1"),
                    italic: rpr.and_then(|r| r.attr("i")) == Some("1"),
                    color: rpr
                        .and_then(|r| r.find("a:srgbClr"))
                        .and_then(|c| c.attr("val"))
                        .and_then(plain::color),
                    font: rpr
                        .and_then(|r| r.child("a:latin"))
                        .and_then(|l| l.attr("typeface"))
                        .and_then(plain::font),
                    align: match algn {
                        Some("ctr") => Some("center".into()),
                        Some("r") => Some("right".into()),
                        Some("l") => Some("left".into()),
                        _ => None,
                    },
                };
                (st != ShapeTextStyle::default()).then_some(st)
            });
            if let Some(tx) = sp.child("xdr:txBody") {
                for p in tx.children_named("a:p") {
                    let mut t = Vec::new();
                    p.find_all("a:t", &mut t);
                    ts.push(t.iter().map(|x| x.text()).collect::<String>());
                }
            }
            sheet.shapes.push(SheetShape {
                kind: kind.into(),
                anchor,
                fill: if kind == "line" { None } else { fill },
                line,
                text: ts.join("\n").trim_end().to_string(),
                text_style,
            });
        } else if a.child("xdr:grpSp").is_some() {
            warnings
                .insert(ondura_i18n::tr!("Gruppierte Formen werden nicht angezeigt.").to_string());
        }
    }
    Ok(())
}

// --------------------------------------------------------------- writing --

/// Number of the first number format that is not built in.
const OWN_FORMATS: u32 = 164;

#[derive(Default)]
struct StyleWriter {
    fonts: Once,
    fills: Once,
    borders: Once,
    num_fmts: Once,
    xfs: Once,
    dxfs: Once,
}

fn argb(c: &str) -> String {
    format!("FF{}", c.trim_start_matches('#').to_ascii_uppercase())
}

impl StyleWriter {
    fn new() -> Self {
        let mut w = Self::default();
        w.fonts.add(r#"<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>"#.into());
        w.fills
            .add(r#"<fill><patternFill patternType="none"/></fill>"#.into());
        w.fills
            .add(r#"<fill><patternFill patternType="gray125"/></fill>"#.into());
        w.borders
            .add("<border><left/><right/><top/><bottom/><diagonal/></border>".into());
        w
    }

    fn xf(&mut self, s: &CellStyle) -> usize {
        let mut font = String::from("<font>");
        if s.bold {
            font.push_str("<b/>");
        }
        if s.italic {
            font.push_str("<i/>");
        }
        if s.strike {
            font.push_str("<strike/>");
        }
        if s.underline {
            font.push_str("<u/>");
        }
        font.push_str(&format!(
            r#"<sz val="{}"/>"#,
            s.size10.map(|v| v as f64 / 10.0).unwrap_or(11.0)
        ));
        match &s.color {
            Some(c) => font.push_str(&format!(r#"<color rgb="{}"/>"#, argb(c))),
            None => font.push_str(r#"<color theme="1"/>"#),
        }
        font.push_str(&format!(
            r#"<name val="{}"/><family val="2"/>"#,
            esc(s.font.as_deref().unwrap_or("Calibri"))
        ));
        if s.font.is_none() {
            font.push_str(r#"<scheme val="minor"/>"#);
        }
        font.push_str("</font>");
        let font_id = self.fonts.add(font);
        let fill_id = match &s.fill {
            Some(c) => self.fills.add(format!(
                r#"<fill><patternFill patternType="solid"><fgColor rgb="{}"/><bgColor indexed="64"/></patternFill></fill>"#,
                argb(c)
            )),
            None => 0,
        };
        let side = |tag: &str, v: &Option<String>| match v {
            Some(st) => format!(
                r#"<{tag} style="{}"><color indexed="64"/></{tag}>"#,
                esc(st)
            ),
            None => format!("<{tag}/>"),
        };
        let border = format!(
            "<border>{}{}{}{}<diagonal/></border>",
            side("left", &s.border_left),
            side("right", &s.border_right),
            side("top", &s.border_top),
            side("bottom", &s.border_bottom)
        );
        let border_id = self.borders.add(border);
        let num_id = match &s.num_fmt {
            None => 0,
            Some(code) if code == "General" => 0,
            Some(code) => match BUILTIN_FORMATS.iter().find(|(_, c)| c == code) {
                Some((id, _)) if *id != 14 && *id != 22 => *id,
                _ => OWN_FORMATS + self.num_fmts.add(code.clone()) as u32,
            },
        };
        let mut xf = format!(
            r#"<xf numFmtId="{num_id}" fontId="{font_id}" fillId="{fill_id}" borderId="{border_id}" xfId="0""#
        );
        if num_id != 0 {
            xf.push_str(r#" applyNumberFormat="1""#);
        }
        if font_id != 0 {
            xf.push_str(r#" applyFont="1""#);
        }
        if fill_id != 0 {
            xf.push_str(r#" applyFill="1""#);
        }
        if border_id != 0 {
            xf.push_str(r#" applyBorder="1""#);
        }
        let has_align = s.h_align.is_some()
            || s.v_align.is_some()
            || s.wrap
            || s.indent.is_some()
            || s.rotation.is_some();
        let protection = (s.locked == Some(false) || s.hide_formula).then(|| {
            format!(
                "<protection{}{}/>",
                if s.locked == Some(false) {
                    r#" locked="0""#
                } else {
                    ""
                },
                if s.hide_formula { r#" hidden="1""# } else { "" }
            )
        });
        if protection.is_some() {
            xf.push_str(r#" applyProtection="1""#);
        }
        if has_align {
            xf.push_str(r#" applyAlignment="1"><alignment"#);
            if let Some(h) = &s.h_align {
                xf.push_str(&format!(r#" horizontal="{}""#, esc(h)));
            }
            if let Some(v) = &s.v_align {
                xf.push_str(&format!(
                    r#" vertical="{}""#,
                    if v == "middle" { "center" } else { v.as_str() }
                ));
            }
            if s.wrap {
                xf.push_str(r#" wrapText="1""#);
            }
            if let Some(i) = s.indent {
                xf.push_str(&format!(r#" indent="{i}""#));
            }
            if let Some(r) = s.rotation {
                xf.push_str(&format!(r#" textRotation="{r}""#));
            }
            xf.push_str(&format!("/>{}</xf>", protection.unwrap_or_default()));
        } else if let Some(p) = protection {
            xf.push_str(&format!(">{p}</xf>"));
        } else {
            xf.push_str("/>");
        }
        self.xfs.add(xf)
    }

    /// Differential format for conditional formatting.
    fn dxf(&mut self, s: &CellStyle) -> usize {
        let mut x = String::from("<dxf>");
        if s.bold || s.italic || s.strike || s.underline || s.color.is_some() {
            x.push_str("<font>");
            if s.bold {
                x.push_str("<b/>");
            }
            if s.italic {
                x.push_str("<i/>");
            }
            if s.strike {
                x.push_str("<strike/>");
            }
            if s.underline {
                x.push_str("<u/>");
            }
            if let Some(c) = &s.color {
                x.push_str(&format!(r#"<color rgb="{}"/>"#, argb(c)));
            }
            x.push_str("</font>");
        }
        if let Some(c) = &s.fill {
            x.push_str(&format!(r#"<fill><patternFill patternType="solid"><fgColor rgb="{0}"/><bgColor rgb="{0}"/></patternFill></fill>"#, argb(c)));
        }
        let sides = [
            ("left", &s.border_left),
            ("right", &s.border_right),
            ("top", &s.border_top),
            ("bottom", &s.border_bottom),
        ];
        if sides.iter().any(|(_, v)| v.is_some()) {
            x.push_str("<border>");
            for (tag, v) in sides {
                match v {
                    Some(st) => x.push_str(&format!(
                        r#"<{tag} style="{}"><color indexed="64"/></{tag}>"#,
                        esc(st)
                    )),
                    None => x.push_str(&format!("<{tag}/>")),
                }
            }
            x.push_str("</border>");
        }
        x.push_str("</dxf>");
        self.dxfs.add(x)
    }

    fn xml(&self) -> String {
        let mut s = String::from(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
        );
        let formats = &self.num_fmts.list;
        if !formats.is_empty() {
            s.push_str(&format!(r#"<numFmts count="{}">"#, formats.len()));
            for (id, code) in (OWN_FORMATS..).zip(formats) {
                s.push_str(&format!(
                    r#"<numFmt numFmtId="{id}" formatCode="{}"/>"#,
                    esc(code)
                ));
            }
            s.push_str("</numFmts>");
        }
        for (tag, list) in [
            ("fonts", &self.fonts.list),
            ("fills", &self.fills.list),
            ("borders", &self.borders.list),
        ] {
            s.push_str(&format!(
                r#"<{tag} count="{}">{}</{tag}>"#,
                list.len(),
                list.concat()
            ));
        }
        s.push_str(r#"<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>"#);
        s.push_str(&format!(
            r#"<cellXfs count="{}">{}</cellXfs>"#,
            self.xfs.list.len(),
            self.xfs.list.concat()
        ));
        s.push_str(r#"<cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles>"#);
        s.push_str(&format!(
            r#"<dxfs count="{}">{}</dxfs>"#,
            self.dxfs.list.len(),
            self.dxfs.list.concat()
        ));
        s.push_str(r#"<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>"#);
        s
    }
}

fn number(v: f64) -> String {
    if v.is_finite() {
        // Shortest representation that round-trips.
        let s = format!("{v}");
        if s.contains('e') { format!("{v:E}") } else { s }
    } else {
        "0".into()
    }
}

/// Split `Sheet!A1:B2` into the sheet index and range.
fn split_ref<'a>(wb: &Workbook, default: usize, r: &'a str) -> Option<(usize, &'a str)> {
    match r.rsplit_once('!') {
        Some((sheet, range)) => {
            let name = sheet.trim_matches('\'').replace("''", "'");
            wb.sheets
                .iter()
                .position(|s| s.name.eq_ignore_ascii_case(&name))
                .map(|i| (i, range))
        }
        None => Some((default, r)),
    }
}

/// Current cell values of a reference, row by row, as displayed text. `None`
/// too when there are no `steps` left to look the cells up.
fn ref_values(wb: &Workbook, default: usize, r: &str, steps: &mut u64) -> Option<Vec<String>> {
    let (si, range) = split_ref(wb, default, r)?;
    let (r1, c1, r2, c2) = parse_range(range)?;
    let sheet = &wb.sheets[si];
    let mut out = Vec::new();
    // Whole rows, up to 10,001 of them and about a hundred thousand values.
    let rows = (100_000 / (c2 - c1 + 1)).clamp(1, 10_001);
    let r2 = r2.min(r1 + rows - 1);
    *steps = steps.checked_sub(cells_of((r1, c1, r2, c2)))?;
    for r in r1..=r2 {
        for c in c1..=c2 {
            out.push(
                match sheet.cells.get(&cell_ref(r, c)).and_then(|c| c.v.as_ref()) {
                    Some(Value::Number(n)) => number(*n),
                    Some(Value::Text(t)) => {
                        *steps = steps.checked_sub(t.len() as u64 / 16)?;
                        t.clone()
                    }
                    Some(Value::Bool(b)) => {
                        if *b {
                            "WAHR".into()
                        } else {
                            "FALSCH".into()
                        }
                    }
                    None => String::new(),
                },
            );
        }
    }
    Some(out)
}

/// `xdr:sp` (or `xdr:cxnSp` for lines) of a shape.
fn shape_xml(sh: &SheetShape, id: u32) -> String {
    let hex = |c: &Option<String>| {
        c.as_deref()
            .map(|c| c.trim_start_matches('#').to_uppercase())
    };
    let fill = match hex(&sh.fill) {
        Some(c) => format!(
            r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#,
            esc(&c)
        ),
        None => "<a:noFill/>".into(),
    };
    let line = match hex(&sh.line) {
        Some(c) => format!(
            r#"<a:ln w="12700"><a:solidFill><a:srgbClr val="{}"/></a:solidFill></a:ln>"#,
            esc(&c)
        ),
        None => "<a:ln><a:noFill/></a:ln>".into(),
    };
    let w = (sh.anchor.w * EMU_PER_PX) as i64;
    let h = (sh.anchor.h * EMU_PER_PX) as i64;
    if sh.kind == "line" {
        return format!(
            r#"<xdr:cxnSp macro=""><xdr:nvCxnSpPr><xdr:cNvPr id="{id}" name="Gerade Verbindung {id}"/><xdr:cNvCxnSpPr/></xdr:nvCxnSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom>{line}</xdr:spPr></xdr:cxnSp>"#
        );
    }
    let text_box = sh.kind == "textBox";
    let geom = match sh.kind.as_str() {
        "roundRect" | "ellipse" | "triangle" | "rightArrow" | "star5" => sh.kind.as_str(),
        _ => "rect",
    };
    let st = sh.text_style.clone().unwrap_or_default();
    let color = st
        .color
        .as_deref()
        .map(|c| c.trim_start_matches('#').to_uppercase())
        .unwrap_or_else(|| {
            if text_box || sh.fill.is_none() {
                "000000"
            } else {
                "FFFFFF"
            }
            .into()
        });
    let sz = (st.size.unwrap_or(11.0) * 100.0).round() as i64;
    let algn = match st.align.as_deref() {
        Some("center") => "ctr",
        Some("right") => "r",
        Some(_) => "l",
        None if text_box => "l",
        None => "ctr",
    };
    let rpr = format!(
        r#"<a:rPr lang="de-DE" sz="{sz}"{}{}><a:solidFill><a:srgbClr val="{}"/></a:solidFill>{}</a:rPr>"#,
        if st.bold { r#" b="1""# } else { "" },
        if st.italic { r#" i="1""# } else { "" },
        esc(&color),
        st.font
            .as_deref()
            .map(|f| format!(r#"<a:latin typeface="{}"/>"#, esc(f)))
            .unwrap_or_default()
    );
    let paras: String = sh
        .text
        .split('\n')
        .map(|t| {
            if t.is_empty() {
                format!(r#"<a:p><a:endParaRPr lang="de-DE" sz="{sz}"/></a:p>"#)
            } else {
                format!(
                    r#"<a:p><a:pPr algn="{algn}"/><a:r>{rpr}<a:t>{}</a:t></a:r></a:p>"#,
                    esc(t)
                )
            }
        })
        .collect();
    format!(
        r#"<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="{id}" name="{} {id}"/><xdr:cNvSpPr{}/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="{geom}"><a:avLst/></a:prstGeom>{fill}{line}</xdr:spPr><xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip" wrap="square" rtlCol="0" anchor="{}"/><a:lstStyle/>{paras}</xdr:txBody></xdr:sp>"#,
        if text_box { "Textfeld" } else { "Form" },
        if text_box { r#" txBox="1""# } else { "" },
        if text_box { "t" } else { "ctr" }
    )
}

/// Number of columns of a range reference.
fn ref_width(wb: &Workbook, default: usize, r: &str) -> usize {
    let Some((_, range)) = split_ref(wb, default, r) else {
        return 1;
    };
    parse_range(range).map_or(1, |(_, c1, _, c2)| (c2 - c1 + 1) as usize)
}

/// Chart with its caches refreshed from the workbook. Once the `steps` of the
/// workbook are used up they stay as they are.
fn refreshed(wb: &Workbook, si: usize, chart: &Chart, steps: &mut u64) -> Chart {
    let mut c = chart.clone();
    let mut values = |r: &Option<String>| ref_values(wb, si, r.as_deref()?, steps);
    for s in &mut c.series {
        if let Some(v) = values(&s.name_ref) {
            s.name = v.into_iter().next();
        }
        if let Some(v) = values(&s.cat_ref) {
            let width = s
                .cat_ref
                .as_deref()
                .map(|r| ref_width(wb, si, r))
                .unwrap_or(1);
            if width > 1 && (c.kind == "treemap" || c.kind == "sunburst") {
                // One category path per row; empty cells repeat the parent above.
                let mut last: Vec<String> = vec![String::new(); width];
                s.levels = v
                    .chunks(width)
                    .map(|row| {
                        let mut path = Vec::with_capacity(width);
                        let mut changed = false;
                        for (i, x) in row.iter().enumerate() {
                            if !x.is_empty() || changed {
                                changed |= !x.is_empty();
                                last[i] = x.clone();
                            }
                            path.push(last[i].clone());
                        }
                        path
                    })
                    .collect();
                s.categories = s
                    .levels
                    .iter()
                    .map(|p| p.last().cloned().unwrap_or_default())
                    .collect();
            } else {
                s.categories = v;
            }
        }
        if let Some(v) = values(&s.val_ref) {
            s.values = v.iter().map(|x| x.parse().ok()).collect();
        }
    }
    c
}

/// Default formula of text and blank rules, relative to `cell`.
fn rule_formula(rule: &CondRule, cell: &str) -> Option<String> {
    let t = rule.text.clone().unwrap_or_default().replace('"', "\"\"");
    Some(match rule.kind.as_str() {
        "containsText" => format!(r#"NOT(ISERROR(SEARCH("{t}",{cell})))"#),
        "notContainsText" => format!(r#"ISERROR(SEARCH("{t}",{cell}))"#),
        "beginsWith" => format!(r#"LEFT({cell},LEN("{t}"))="{t}""#),
        "endsWith" => format!(r#"RIGHT({cell},LEN("{t}"))="{t}""#),
        "containsBlanks" => format!("LEN(TRIM({cell}))=0"),
        "notContainsBlanks" => format!("LEN(TRIM({cell}))>0"),
        _ => return None,
    })
}

fn xdr_marker(tag: &str, col: u32, dx: f64, row: u32, dy: f64) -> String {
    format!(
        "<xdr:{tag}><xdr:col>{col}</xdr:col><xdr:colOff>{}</xdr:colOff><xdr:row>{row}</xdr:row><xdr:rowOff>{}</xdr:rowOff></xdr:{tag}>",
        (dx * EMU_PER_PX).round() as i64,
        (dy * EMU_PER_PX).round() as i64
    )
}

fn anchor_xml((across, down): &(Ruler, Ruler), a: &Anchor, body: &str) -> String {
    let (c2, dx2) = across.walk(a.col, a.dx + a.w);
    let (r2, dy2) = down.walk(a.row, a.dy + a.h);
    format!(
        r#"<xdr:twoCellAnchor editAs="oneCell">{}{}{body}<xdr:clientData/></xdr:twoCellAnchor>"#,
        xdr_marker("from", a.col, a.dx, a.row, a.dy),
        xdr_marker("to", c2, dx2, r2, dy2)
    )
}

/// Serialise a workbook as .xlsx.
pub fn write(wb: &Workbook) -> Result<Vec<u8>> {
    let mut pkg = PackageWriter::new();
    let mut styles = StyleWriter::new();
    let default_style = CellStyle::default();
    let mut xf_ids: Vec<usize> = Vec::with_capacity(wb.styles.len());
    // Style 0 must map to xf 0.
    for s in &wb.styles {
        xf_ids.push(styles.xf(s));
    }
    if xf_ids.is_empty() {
        xf_ids.push(styles.xf(&default_style));
    }
    let mut sst: Vec<String> = Vec::new();
    let mut sst_index: HashMap<String, usize> = HashMap::new();
    let mut sst_count = 0usize;

    let n_sheets = wb.sheets.len();
    let mut sheet_entries = String::new();
    let mut wb_rels = Vec::new();
    let mut used_names = BTreeSet::new();
    let mut defined: Vec<String> = Vec::new();
    let mut dynamic_arrays = false;
    let (mut drawing_count, mut chart_count) = (0, 0);
    let mut table_count = 0usize;
    let mut comment_count = 0usize;
    // Cells that are looked up for the charts.
    let mut chart_steps = MAX_STEPS;
    for (n, sheet) in wb.sheets.iter().enumerate() {
        let mut name: String = sheet
            .name
            .chars()
            .filter(|c| !matches!(c, '\\' | '/' | '?' | '*' | '[' | ']' | ':'))
            .take(31)
            .collect();
        if name.trim().is_empty() || !used_names.insert(name.to_lowercase()) {
            name = format!("Tabelle{}", n + 1);
            used_names.insert(name.to_lowercase());
        }
        let file = format!("worksheets/sheet{}.xml", n + 1);
        let rid = format!("rId{}", n + 1);
        sheet_entries.push_str(&format!(
            r#"<sheet name="{}" sheetId="{}"{} r:id="{rid}"/>"#,
            esc(&name),
            n + 1,
            if sheet.hidden {
                r#" state="hidden""#
            } else {
                ""
            }
        ));
        wb_rels.push((
            rid,
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"
                .to_string(),
            file.clone(),
            false,
        ));

        let mut sheet_rels: Vec<(String, String, String, bool)> = Vec::new();
        // Cells grouped by row, ordered by column.
        let mut rows: BTreeMap<u32, Vec<(u32, &Cell)>> = BTreeMap::new();
        let mut max = (0u32, 0u32);
        for (k, c) in &sheet.cells {
            if let Some((r, col)) = parse_ref(k) {
                rows.entry(r).or_default().push((col, c));
                max = (max.0.max(r), max.1.max(col));
            }
        }
        for r in sheet
            .rows
            .keys()
            .chain(sheet.hidden_rows.iter())
            .chain(sheet.row_levels.keys())
        {
            rows.entry(*r).or_default();
        }
        let mut x = String::from(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
        );
        let page = sheet.page.clone().unwrap_or_default();
        x.push_str(&page.xlsx_sheet_pr(sheet.tab_color.as_deref()));
        x.push_str(&format!(
            r#"<dimension ref="A1:{}"/><sheetViews><sheetView"#,
            cell_ref(max.0, max.1)
        ));
        if !sheet.show_grid {
            x.push_str(r#" showGridLines="0""#);
        }
        if n == wb.active {
            x.push_str(r#" tabSelected="1""#);
        }
        x.push_str(r#" workbookViewId="0">"#);
        if sheet.freeze_rows > 0 || sheet.freeze_cols > 0 {
            let pane = match (sheet.freeze_rows > 0, sheet.freeze_cols > 0) {
                (true, true) => "bottomRight",
                (true, false) => "bottomLeft",
                _ => "topRight",
            };
            x.push_str("<pane");
            if sheet.freeze_cols > 0 {
                x.push_str(&format!(r#" xSplit="{}""#, sheet.freeze_cols));
            }
            if sheet.freeze_rows > 0 {
                x.push_str(&format!(r#" ySplit="{}""#, sheet.freeze_rows));
            }
            x.push_str(&format!(
                r#" topLeftCell="{}" activePane="{pane}" state="frozen"/>"#,
                cell_ref(sheet.freeze_rows, sheet.freeze_cols)
            ));
        }
        x.push_str(&format!(
            r#"</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"{}{}/>"#,
            sheet
                .row_levels
                .values()
                .max()
                .map(|l| format!(r#" outlineLevelRow="{l}""#))
                .unwrap_or_default(),
            sheet
                .col_levels
                .values()
                .max()
                .map(|l| format!(r#" outlineLevelCol="{l}""#))
                .unwrap_or_default()
        ));
        let hidden_cols: HashSet<u32> = sheet.hidden_cols.iter().copied().collect();
        let hidden_rows: HashSet<u32> = sheet.hidden_rows.iter().copied().collect();
        let mut col_ids: BTreeSet<u32> = sheet.cols.keys().copied().collect();
        col_ids.extend(sheet.hidden_cols.iter().copied());
        col_ids.extend(sheet.col_levels.keys().copied());
        if !col_ids.is_empty() {
            x.push_str("<cols>");
            for c in col_ids {
                let px = sheet.cols.get(&c).copied().unwrap_or(64.0);
                let width = ((px - 5.0).max(0.0) / 7.0 * 256.0).round() / 256.0;
                x.push_str(&format!(
                    r#"<col min="{0}" max="{0}" width="{width}" customWidth="1""#,
                    c + 1
                ));
                if hidden_cols.contains(&c) {
                    x.push_str(r#" hidden="1""#);
                }
                if let Some(l) = sheet.col_levels.get(&c) {
                    x.push_str(&format!(r#" outlineLevel="{l}""#));
                }
                x.push_str("/>");
            }
            x.push_str("</cols>");
        }
        x.push_str("<sheetData>");
        let tables = TablePlaces::of(&sheet.tables);
        for (r, mut cells) in rows {
            cells.sort_by_key(|(c, _)| *c);
            x.push_str(&format!(r#"<row r="{}""#, r + 1));
            if let Some(h) = sheet.rows.get(&r) {
                x.push_str(&format!(
                    r#" ht="{}" customHeight="1""#,
                    (h * 0.75 * 4.0).round() / 4.0
                ));
            }
            if hidden_rows.contains(&r) {
                x.push_str(r#" hidden="1""#);
            }
            if let Some(l) = sheet.row_levels.get(&r) {
                x.push_str(&format!(r#" outlineLevel="{l}""#));
            }
            x.push('>');
            for (c, cell) in cells {
                let r_attr = cell_ref(r, c);
                let s = xf_ids.get(cell.s).copied().unwrap_or(0);
                let s_attr = if s != 0 {
                    format!(r#" s="{s}""#)
                } else {
                    String::new()
                };
                let f = cell
                    .f
                    .as_ref()
                    .filter(|f| {
                        !f.trim_start_matches('=')
                            .to_ascii_uppercase()
                            .starts_with("MULTIPLE.OPERATIONS(")
                    })
                    .map(|f| {
                        let own = f.contains('@').then(|| tables.at(r, c)).flatten();
                        let text = structured::to_file(f.trim_start_matches('='), own);
                        let text = esc(&xlfn::add(&text));
                        match &cell.spill {
                            Some(range) => {
                                format!(r#"<f t="array" ref="{}">{text}</f>"#, esc(range))
                            }
                            None => format!("<f>{text}</f>"),
                        }
                    })
                    .unwrap_or_default();
                // Dynamic array formulas point to the XLDAPR cell metadata.
                let s_attr = if cell.f.is_some() && cell.spill.is_some() {
                    dynamic_arrays = true;
                    format!(r#"{s_attr} cm="1""#)
                } else {
                    s_attr
                };
                if let Some(e) = &cell.e {
                    x.push_str(&format!(
                        r#"<c r="{r_attr}"{s_attr} t="e">{f}<v>{}</v></c>"#,
                        esc(e)
                    ));
                    continue;
                }
                match &cell.v {
                    Some(Value::Number(v)) => x.push_str(&format!(
                        r#"<c r="{r_attr}"{s_attr}>{f}<v>{}</v></c>"#,
                        number(*v)
                    )),
                    Some(Value::Bool(b)) => x.push_str(&format!(
                        r#"<c r="{r_attr}"{s_attr} t="b">{f}<v>{}</v></c>"#,
                        u8::from(*b)
                    )),
                    Some(Value::Text(t)) if cell.f.is_some() => x.push_str(&format!(
                        r#"<c r="{r_attr}"{s_attr} t="str">{f}<v>{}</v></c>"#,
                        esc(t)
                    )),
                    Some(Value::Text(t)) => {
                        sst_count += 1;
                        let idx = *sst_index.entry(t.clone()).or_insert_with(|| {
                            sst.push(t.clone());
                            sst.len() - 1
                        });
                        x.push_str(&format!(
                            r#"<c r="{r_attr}"{s_attr} t="s"><v>{idx}</v></c>"#
                        ));
                    }
                    None if !f.is_empty() => {
                        x.push_str(&format!(r#"<c r="{r_attr}"{s_attr}>{f}</c>"#))
                    }
                    None => x.push_str(&format!(r#"<c r="{r_attr}"{s_attr}/>"#)),
                }
            }
            x.push_str("</row>");
        }
        x.push_str("</sheetData>");
        if let Some(p) = &sheet.protection {
            x.push_str(r#"<sheetProtection"#);
            if let Some(pw) = &p.password {
                x.push_str(&format!(r#" password="{}""#, esc(pw)));
            }
            if let (Some(a), Some(h), Some(salt)) = (&p.algorithm, &p.hash, &p.salt) {
                x.push_str(&format!(
                    r#" algorithmName="{}" hashValue="{}" saltValue="{}" spinCount="{}""#,
                    esc(a),
                    esc(h),
                    esc(salt),
                    p.spin_count.unwrap_or(100_000)
                ));
            }
            x.push_str(r#" sheet="1" objects="1" scenarios="1""#);
            for (attr, allowed) in [
                ("formatCells", p.format_cells),
                ("insertRows", p.insert_rows),
                ("deleteRows", p.delete_rows),
                ("sort", p.sort),
                ("autoFilter", p.auto_filter),
            ] {
                if allowed {
                    x.push_str(&format!(r#" {attr}="0""#));
                }
            }
            if !p.select_locked {
                x.push_str(r#" selectLockedCells="1""#);
            }
            x.push_str("/>");
        }
        if !sheet.scenarios.is_empty() {
            x.push_str(r#"<scenarios current="0" show="0">"#);
            for sc in &sheet.scenarios {
                x.push_str(&format!(
                    r#"<scenario name="{}" count="{}" user="Ondura""#,
                    esc(&sc.name),
                    sc.cells.len()
                ));
                if let Some(c) = &sc.comment {
                    x.push_str(&format!(r#" comment="{}""#, esc(c)));
                }
                x.push('>');
                for c in &sc.cells {
                    x.push_str(&format!(
                        r#"<inputCells r="{}" val="{}"/>"#,
                        esc(&c.cell),
                        esc(&c.value)
                    ));
                }
                x.push_str("</scenario>");
            }
            x.push_str("</scenarios>");
        }
        if let Some(af) = &sheet.auto_filter {
            x.push_str(&auto_filter_xml(af));
            let (a, b) = af.range.split_once(':').unwrap_or((&af.range, &af.range));
            let abs = |r: &str| {
                parse_ref(r)
                    .map(|(r, c)| format!("${}${}", col_name(c), r + 1))
                    .unwrap_or_default()
            };
            defined.push(format!(r#"<definedName name="_xlnm._FilterDatabase" localSheetId="{n}" hidden="1">'{}'!{}:{}</definedName>"#, esc(&name.replace('\'', "''")), abs(a), abs(b)));
        }
        if !sheet.merges.is_empty() {
            x.push_str(&format!(r#"<mergeCells count="{}">"#, sheet.merges.len()));
            for m in &sheet.merges {
                x.push_str(&format!(r#"<mergeCell ref="{}"/>"#, esc(m)));
            }
            x.push_str("</mergeCells>");
        }
        let mut priority = 0;
        for cf in &sheet.cond_formats {
            if cf.rules.is_empty() {
                continue;
            }
            let first = cf.range.split_whitespace().next().unwrap_or("A1");
            let top_left = first.split(':').next().unwrap_or("A1").replace('$', "");
            x.push_str(&format!(
                r#"<conditionalFormatting sqref="{}">"#,
                esc(&cf.range)
            ));
            for rule in &cf.rules {
                priority += 1;
                x.push_str(&format!(r#"<cfRule type="{}""#, esc(&rule.kind)));
                let scale = matches!(rule.kind.as_str(), "colorScale" | "dataBar");
                if !scale {
                    let id = styles.dxf(rule.style.as_ref().unwrap_or(&CellStyle::default()));
                    x.push_str(&format!(r#" dxfId="{id}""#));
                }
                x.push_str(&format!(r#" priority="{priority}""#));
                if rule.stop {
                    x.push_str(r#" stopIfTrue="1""#);
                }
                let op = rule.operator.clone().or_else(|| match rule.kind.as_str() {
                    "containsText" | "notContainsText" | "beginsWith" | "endsWith" => {
                        Some(rule.kind.replace("notContainsText", "notContains"))
                    }
                    _ => None,
                });
                if let Some(op) = op {
                    x.push_str(&format!(r#" operator="{}""#, esc(&op)));
                }
                if let Some(t) = &rule.text {
                    x.push_str(&format!(r#" text="{}""#, esc(t)));
                }
                if rule.kind == "top10" {
                    x.push_str(&format!(r#" rank="{}""#, rule.rank.unwrap_or(10)));
                    if rule.bottom {
                        x.push_str(r#" bottom="1""#);
                    }
                    if rule.percent {
                        x.push_str(r#" percent="1""#);
                    }
                }
                if rule.kind == "aboveAverage" && rule.below {
                    x.push_str(r#" aboveAverage="0""#);
                }
                x.push('>');
                let formulas = if rule.formulas.is_empty() {
                    rule_formula(rule, &top_left).into_iter().collect()
                } else {
                    rule.formulas.clone()
                };
                for f in formulas {
                    x.push_str(&format!(
                        "<formula>{}</formula>",
                        esc(f.trim_start_matches('='))
                    ));
                }
                match rule.kind.as_str() {
                    "colorScale" => {
                        let colors: Vec<String> = if rule.colors.len() >= 2 {
                            rule.colors.clone()
                        } else {
                            vec!["#f8696b".into(), "#ffeb84".into(), "#63be7b".into()]
                        };
                        x.push_str("<colorScale>");
                        x.push_str(r#"<cfvo type="min"/>"#);
                        if colors.len() > 2 {
                            x.push_str(r#"<cfvo type="percentile" val="50"/>"#);
                        }
                        x.push_str(r#"<cfvo type="max"/>"#);
                        for c in colors.iter().take(3) {
                            x.push_str(&format!(r#"<color rgb="{}"/>"#, argb(c)));
                        }
                        x.push_str("</colorScale>");
                    }
                    "dataBar" => {
                        let c = rule
                            .colors
                            .first()
                            .cloned()
                            .unwrap_or_else(|| "#638ec6".into());
                        x.push_str(&format!(r#"<dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="{}"/></dataBar>"#, argb(&c)));
                    }
                    _ => {}
                }
                x.push_str("</cfRule>");
            }
            x.push_str("</conditionalFormatting>");
        }
        if !sheet.validations.is_empty() {
            x.push_str(&format!(
                r#"<dataValidations count="{}">"#,
                sheet.validations.len()
            ));
            for v in &sheet.validations {
                x.push_str(&format!(r#"<dataValidation type="{}""#, esc(&v.kind)));
                if let Some(s) = &v.error_style {
                    x.push_str(&format!(r#" errorStyle="{}""#, esc(s)));
                }
                if let Some(o) = &v.operator {
                    x.push_str(&format!(r#" operator="{}""#, esc(o)));
                }
                if v.allow_blank {
                    x.push_str(r#" allowBlank="1""#);
                }
                if v.hide_dropdown {
                    x.push_str(r#" showDropDown="1""#);
                }
                x.push_str(r#" showInputMessage="1" showErrorMessage="1""#);
                for (attr, val) in [
                    ("errorTitle", &v.error_title),
                    ("error", &v.error),
                    ("promptTitle", &v.prompt_title),
                    ("prompt", &v.prompt),
                ] {
                    if let Some(t) = val {
                        x.push_str(&format!(r#" {attr}="{}""#, esc(t)));
                    }
                }
                x.push_str(&format!(r#" sqref="{}">"#, esc(&v.range)));
                for (i, f) in v.formulas.iter().take(2).enumerate() {
                    x.push_str(&format!(
                        "<formula{0}>{1}</formula{0}>",
                        i + 1,
                        esc(f.trim_start_matches('='))
                    ));
                }
                x.push_str("</dataValidation>");
            }
            x.push_str("</dataValidations>");
        }
        if !sheet.links.is_empty() {
            x.push_str("<hyperlinks>");
            for l in &sheet.links {
                x.push_str(&format!(r#"<hyperlink ref="{}""#, esc(&l.cell)));
                if let Some(loc) = l.target.strip_prefix('#') {
                    x.push_str(&format!(r#" location="{}""#, esc(loc)));
                } else {
                    let rid = format!("rId{}", sheet_rels.len() + 1);
                    sheet_rels.push((rid.clone(), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink".into(), l.target.clone(), true));
                    x.push_str(&format!(r#" r:id="{rid}""#));
                }
                if let Some(t) = &l.tooltip {
                    x.push_str(&format!(r#" tooltip="{}""#, esc(t)));
                }
                x.push_str("/>");
            }
            x.push_str("</hyperlinks>");
        }
        x.push_str(&page.xlsx_print());
        x.push_str(&page.xlsx_breaks());
        let quoted = format!("'{}'", esc(&name.replace('\'', "''")));
        if let Some(a) = page.print_area.as_deref().and_then(print_range) {
            defined.push(format!(r#"<definedName name="_xlnm.Print_Area" localSheetId="{n}">{quoted}!{a}</definedName>"#));
        }
        let titles: Vec<String> = [&page.title_cols, &page.title_rows]
            .into_iter()
            .flatten()
            .filter_map(|t| Some(format!("{quoted}!{}", print_range(t)?)))
            .collect();
        if !titles.is_empty() {
            defined.push(format!(
                r#"<definedName name="_xlnm.Print_Titles" localSheetId="{n}">{}</definedName>"#,
                titles.join(",")
            ));
        }
        if !sheet.charts.is_empty() || !sheet.images.is_empty() || !sheet.shapes.is_empty() {
            drawing_count += 1;
            let dname = format!("drawing{drawing_count}.xml");
            let mut d = String::from(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">"#,
            );
            let mut drels = Vec::new();
            let mut id = 1;
            let rulers = (sheet.ruler(true), sheet.ruler(false));
            for ch in &sheet.charts {
                chart_count += 1;
                id += 1;
                let rid = format!("rId{}", drels.len() + 1);
                if chart::is_chartex(&ch.chart.kind) {
                    pkg.add(
                        &format!("xl/charts/chartEx{chart_count}.xml"),
                        Some(chartex::CONTENT_TYPE),
                        chartex::write(&refreshed(wb, n, &ch.chart, &mut chart_steps)),
                    );
                    drels.push((
                        rid.clone(),
                        chartex::REL.to_string(),
                        format!("../charts/chartEx{chart_count}.xml"),
                        false,
                    ));
                    let body = chartex::frame_xml(
                        id,
                        &rid,
                        (ch.anchor.w * EMU_PER_PX) as i64,
                        (ch.anchor.h * EMU_PER_PX) as i64,
                    );
                    d.push_str(&anchor_xml(&rulers, &ch.anchor, &body));
                    continue;
                }
                pkg.add(
                    &format!("xl/charts/chart{chart_count}.xml"),
                    Some("application/vnd.openxmlformats-officedocument.drawingml.chart+xml"),
                    chart::write(&refreshed(wb, n, &ch.chart, &mut chart_steps), None),
                );
                drels.push((
                    rid.clone(),
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart"
                        .to_string(),
                    format!("../charts/chart{chart_count}.xml"),
                    false,
                ));
                let body = format!(
                    r#"<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="{id}" name="Diagramm {}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="{rid}"/></a:graphicData></a:graphic></xdr:graphicFrame>"#,
                    id - 1
                );
                d.push_str(&anchor_xml(&rulers, &ch.anchor, &body));
            }
            for img in &sheet.images {
                let Some((mime, data)) = package::parse_data_url(&img.src) else {
                    continue;
                };
                id += 1;
                let file = pkg.add_media("xl/media", "image", &mime, data);
                let rid = format!("rId{}", drels.len() + 1);
                drels.push((
                    rid.clone(),
                    package::REL_IMAGE.to_string(),
                    format!("../media/{file}"),
                    false,
                ));
                let name = img
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Bild {}", id - 1));
                let body = format!(
                    r#"<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="{id}" name="{}"{}/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>"#,
                    esc(&name),
                    img.alt
                        .as_deref()
                        .filter(|a| !a.is_empty())
                        .map(|a| format!(r#" descr="{}""#, esc(a)))
                        .unwrap_or_default(),
                    (img.anchor.w * EMU_PER_PX) as i64,
                    (img.anchor.h * EMU_PER_PX) as i64
                );
                d.push_str(&anchor_xml(&rulers, &img.anchor, &body));
            }
            for sh in &sheet.shapes {
                id += 1;
                d.push_str(&anchor_xml(&rulers, &sh.anchor, &shape_xml(sh, id)));
            }
            d.push_str("</xdr:wsDr>");
            pkg.add(
                &format!("xl/drawings/{dname}"),
                Some("application/vnd.openxmlformats-officedocument.drawing+xml"),
                d,
            );
            pkg.add(
                &format!("xl/drawings/_rels/{dname}.rels"),
                None,
                package::rels_xml(&drels),
            );
            sheet_rels.push((
                "rId1".into(),
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing"
                    .into(),
                format!("../drawings/{dname}"),
                false,
            ));
            x.push_str(r#"<drawing r:id="rId1"/>"#);
        }
        if !sheet.notes.is_empty() {
            comment_count += 1;
            let (comments, vml) = notes_xml(sheet, comment_count);
            pkg.add(
                &format!("xl/comments{comment_count}.xml"),
                Some("application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"),
                comments,
            );
            pkg.add(
                &format!("xl/drawings/vmlDrawing{comment_count}.vml"),
                Some("application/vnd.openxmlformats-officedocument.vmlDrawing"),
                vml,
            );
            let cid = format!("rId{}", sheet_rels.len() + 1);
            sheet_rels.push((
                cid,
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"
                    .into(),
                format!("../comments{comment_count}.xml"),
                false,
            ));
            let vid = format!("rId{}", sheet_rels.len() + 1);
            sheet_rels.push((
                vid.clone(),
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing"
                    .into(),
                format!("../drawings/vmlDrawing{comment_count}.vml"),
                false,
            ));
            x.push_str(&format!(r#"<legacyDrawing r:id="{vid}"/>"#));
        }
        if !sheet.tables.is_empty() {
            x.push_str(&format!(r#"<tableParts count="{}">"#, sheet.tables.len()));
            for t in &sheet.tables {
                table_count += 1;
                let rid = format!("rId{}", sheet_rels.len() + 1);
                pkg.add(
                    &format!("xl/tables/table{table_count}.xml"),
                    Some("application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"),
                    table_xml(t, table_count),
                );
                sheet_rels.push((
                    rid.clone(),
                    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/table"
                        .into(),
                    format!("../tables/table{table_count}.xml"),
                    false,
                ));
                x.push_str(&format!(r#"<tablePart r:id="{rid}"/>"#));
            }
            x.push_str("</tableParts>");
        }
        if !sheet.sparklines.is_empty() {
            x.push_str(r#"<extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:sparklineGroups xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">"#);
            for sp in &sheet.sparklines {
                let kind = match sp.kind.as_str() {
                    "column" => r#" type="column""#,
                    "stacked" => r#" type="stacked""#,
                    _ => "",
                };
                let c = |v: &Option<String>, d: &str| argb(v.as_deref().unwrap_or(d));
                x.push_str(&format!(
                    r#"<x14:sparklineGroup{kind} displayEmptyCellsAs="gap"{}><x14:colorSeries rgb="{}"/><x14:colorNegative rgb="{}"/><x14:colorAxis rgb="FF000000"/><x14:colorMarkers rgb="{}"/><x14:colorFirst rgb="FFD00000"/><x14:colorLast rgb="FFD00000"/><x14:colorHigh rgb="FFD00000"/><x14:colorLow rgb="FFD00000"/><x14:sparklines><x14:sparkline><xm:f>{}</xm:f><xm:sqref>{}</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup>"#,
                    if sp.markers { r#" markers="1""# } else { "" },
                    c(&sp.color, "#376092"),
                    c(&sp.negative_color, "#d00000"),
                    c(&sp.color, "#376092"),
                    esc(&sp.source),
                    esc(&sp.cell)
                ));
            }
            x.push_str("</x14:sparklineGroups></ext></extLst>");
        }
        x.push_str("</worksheet>");
        if !sheet_rels.is_empty() {
            pkg.add(
                &format!("xl/worksheets/_rels/sheet{}.xml.rels", n + 1),
                None,
                package::rels_xml(&sheet_rels),
            );
        }
        pkg.add(
            &format!("xl/{file}"),
            Some("application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"),
            x,
        );
    }

    if dynamic_arrays {
        let id = format!("rId{}", wb.sheets.len() + 3);
        wb_rels.push((
            id,
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata"
                .into(),
            "metadata.xml".into(),
            false,
        ));
        pkg.add(
            "xl/metadata.xml",
            Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"),
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>"#.to_string(),
        );
    }
    for dn in &wb.names {
        let local = dn
            .sheet
            .filter(|s| *s < n_sheets)
            .map(|s| format!(r#" localSheetId="{s}""#))
            .unwrap_or_default();
        defined.push(format!(
            r#"<definedName name="{}"{local}{}>{}</definedName>"#,
            esc(&dn.name),
            if dn.hidden { r#" hidden="1""# } else { "" },
            esc(&xlfn::add(dn.formula.trim_start_matches('=')))
        ));
    }
    let mut sst_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{sst_count}" uniqueCount="{}">"#,
        sst.len()
    );
    for s in &sst {
        let preserve = s.starts_with(' ') || s.ends_with(' ') || s.contains('\n');
        sst_xml.push_str(&format!(
            "<si><t{}>{}</t></si>",
            if preserve {
                r#" xml:space="preserve""#
            } else {
                ""
            },
            esc(s)
        ));
    }
    sst_xml.push_str("</sst>");
    let n = wb.sheets.len();
    wb_rels.push((
        format!("rId{}", n + 1),
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles".into(),
        "styles.xml".into(),
        false,
    ));
    wb_rels.push((
        format!("rId{}", n + 2),
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings".into(),
        "sharedStrings.xml".into(),
        false,
    ));
    pkg.add(
        "xl/sharedStrings.xml",
        Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"),
        sst_xml,
    );
    pkg.add(
        "xl/styles.xml",
        Some("application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"),
        styles.xml(),
    );
    pkg.add(
        "xl/workbook.xml",
        Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
        format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr defaultThemeVersion="164011"/>{}<bookViews><workbookView activeTab="{}"/></bookViews><sheets>{sheet_entries}</sheets>{}<calcPr calcId="191029"{}/></workbook>"#,
            if wb.protect_structure { r#"<workbookProtection lockStructure="1"/>"# } else { "" },
            wb.active.min(n.saturating_sub(1)),
            if defined.is_empty() { String::new() } else { format!("<definedNames>{}</definedNames>", defined.concat()) },
            if wb.manual_calc { r#" calcMode="manual""# } else { r#" fullCalcOnLoad="1""# }
        ),
    );
    pkg.add(
        "xl/_rels/workbook.xml.rels",
        None,
        package::rels_xml(&wb_rels),
    );
    pkg.add(
        "docProps/core.xml",
        Some("application/vnd.openxmlformats-package.core-properties+xml"),
        package::core_xml(&wb.title, &wb.author),
    );
    let mut root_rels = vec![
        (
            "rId1".into(),
            package::REL_OFFICE_DOCUMENT.into(),
            "xl/workbook.xml".into(),
            false,
        ),
        (
            "rId2".into(),
            package::REL_CORE.into(),
            "docProps/core.xml".into(),
            false,
        ),
    ];
    if let Some(extras) = wb.extras.as_deref().filter(|e| !e.is_empty()) {
        pkg.add(
            "docProps/custom.xml",
            Some(package::CONTENT_TYPE_CUSTOM),
            package::custom_xml(&[(EXTRAS_PROPERTY, extras)]),
        );
        root_rels.push((
            "rId3".into(),
            package::REL_CUSTOM.into(),
            "docProps/custom.xml".into(),
            false,
        ));
    }
    pkg.add("_rels/.rels", None, package::rels_xml(&root_rels));
    pkg.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn references() {
        assert_eq!(col_name(0), "A");
        assert_eq!(col_name(25), "Z");
        assert_eq!(col_name(26), "AA");
        assert_eq!(col_name(16383), "XFD");
        assert_eq!(parse_ref("AB12"), Some((11, 27)));
        assert_eq!(parse_ref("$C$3"), Some((2, 2)));
        assert_eq!(parse_ref("A0"), None);
    }

    #[test]
    fn shifts_shared_formulas() {
        assert_eq!(
            shift_formula("SUM(A1:B2)*$C$1+C1", 2, 1),
            "SUM(B3:C4)*$C$1+D3"
        );
        assert_eq!(
            shift_formula("IF(A1=\"B2\",LOG10(A1),Tabelle2!A1)", 1, 0),
            "IF(A2=\"B2\",LOG10(A2),Tabelle2!A2)"
        );
        assert_eq!(shift_formula("'My A1'!A1+A$1", 1, 1), "'My A1'!B2+B$1");
        assert_eq!(shift_formula("A1", -1, 0), "#REF!");
    }

    #[test]
    fn rulers_measure_like_walking() {
        let mut s = Sheet::new("T");
        s.cols = BTreeMap::from([(1, 10.0), (3, 0.0), (4, 120.5), (9, 64.0)]);
        s.hidden_cols = vec![4, 6, 7];
        let ruler = s.ruler(true);
        let size = |i: u32| match s.hidden_cols.contains(&i) {
            true => 0.0,
            false => s.cols.get(&i).copied().unwrap_or(64.0),
        };
        for from in 0..12 {
            for to in from..14 {
                let plain: f64 = (from..to).map(size).sum();
                assert_eq!(ruler.span(from, 3.0, to, 5.0), (plain + 2.0).max(1.0));
            }
            for px in (0..900).step_by(7).map(f64::from) {
                let (mut i, mut left) = (from, px);
                while left >= size(i) {
                    left -= size(i);
                    i += 1;
                }
                assert_eq!(ruler.walk(from, px), (i, left), "{px} from {from}");
            }
        }
        // To the edge of the sheet and no further.
        assert_eq!(ruler.walk(0, 1e12).0, MAX_COLS - 1);
        assert_eq!(ruler.walk(5, -20.0), (5, 0.0));
    }

    #[test]
    fn tables_by_place() {
        let table = |name: &str, range: &str| SheetTable {
            name: name.into(),
            range: range.into(),
            ..Default::default()
        };
        let tables = [
            table("Eins", "B2:D5"),
            table("Kaputt", "B2"),
            table("Zwei", "$B$8:$B$9"),
        ];
        let places = TablePlaces::of(&tables);
        assert_eq!(places.at(1, 1), Some("Eins"));
        assert_eq!(places.at(4, 3), Some("Eins"));
        assert_eq!(places.at(5, 3), None);
        assert_eq!(places.at(7, 1), Some("Zwei"));
    }

    /// A chart with more values than are worth looking up keeps those it has.
    #[test]
    fn chart_values_have_an_end() {
        let mut sheet = Sheet::new("T");
        sheet.cells.insert(
            "A1".into(),
            Cell {
                v: Some(Value::Number(7.0)),
                ..Default::default()
            },
        );
        let wb = Workbook {
            sheets: vec![sheet],
            ..Default::default()
        };
        let series = chart::Series {
            val_ref: Some("T!$A$1:$A$3".into()),
            values: vec![Some(1.0)],
            ..Default::default()
        };
        let c = Chart {
            kind: "line".into(),
            series: vec![series.clone(), series],
            ..Default::default()
        };
        let mut steps = 5;
        let new = refreshed(&wb, 0, &c, &mut steps);
        assert_eq!(new.series[0].values, [Some(7.0), None, None]);
        assert_eq!(new.series[1].values, [Some(1.0)]);
    }

    #[test]
    fn tint() {
        assert_eq!(apply_tint("4472C4", 0.0), "4472c4");
        assert_eq!(apply_tint("FFFFFF", -0.5), "808080");
    }
}
