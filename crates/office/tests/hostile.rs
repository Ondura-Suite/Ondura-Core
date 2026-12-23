//! Files from others: whatever stands in an attribute or a text of an Office
//! file, the readers answer with a document or an error, never with a panic or
//! after minutes. And what the apps put into styles is a colour or the name of
//! a font, nothing that ends the style and starts something else.

use std::collections::BTreeSet;
use std::io::{Cursor, Read, Write};
use std::ops::Range;

use ondura_office::{crypto, docx, odp, ods, odt, pptx, xlsx};
use serde_json::Value;

/// Would end an attribute and start an element of its own.
const MARK: &str = "x;\"/><b class=probe>";
/// Put into every place, and one of the others in turn.
const ALWAYS: [&str; 2] = [MARK, "4294967295"];
const IN_TURN: [&str; 3] = ["A1:XFD1048576", "NaN", "-1e308"];

/// A sample file; of the hundreds of styles in the Word one the first are
/// enough here, as the file is read a thousand times.
fn fixture(name: &str) -> Vec<u8> {
    let file = std::fs::read(format!(
        "{}/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let mut parts = parts(&file);
    parts.retain(|(name, _)| name != "word/stylesWithEffects.xml");
    for (name, data) in &mut parts {
        if name == "word/styles.xml" {
            let xml = std::str::from_utf8(data).unwrap();
            let end = xml.match_indices("<w:style ").nth(30).unwrap().0;
            *data = format!("{}</w:styles>", &xml[..end]).into_bytes();
        }
    }
    zipped(&parts)
}

fn parts(file: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut zip = zip::ZipArchive::new(Cursor::new(file)).unwrap();
    (0..zip.len())
        .map(|i| {
            let mut f = zip.by_index(i).unwrap();
            let mut data = Vec::new();
            f.read_to_end(&mut data).unwrap();
            (f.name().to_string(), data)
        })
        .collect()
}

fn zipped(parts: &[(String, Vec<u8>)]) -> Vec<u8> {
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in parts {
        zip.start_file(name.as_str(), stored).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

/// Where a value stands in an XML part: attributes (`element@name`) and texts
/// (`element`).
fn places(xml: &str) -> Vec<(String, Range<usize>)> {
    let mut out = Vec::new();
    let mut element = String::new();
    let mut i = 0;
    while i < xml.len() {
        if !xml[i..].starts_with('<') {
            let end = xml[i..].find('<').map_or(xml.len(), |n| i + n);
            if !xml[i..end].trim().is_empty() {
                out.push((element.clone(), i..end));
            }
            i = end;
            continue;
        }
        let end = xml[i..].find('>').map_or(xml.len(), |n| i + n);
        let tag = &xml[i + 1..end];
        if !tag.starts_with(['/', '?', '!']) {
            element = tag.split([' ', '/', '\n']).next().unwrap().to_string();
            let mut at = i + 1 + element.len();
            while let Some(eq) = xml[at..end].find("=\"") {
                let name = xml[at..at + eq].trim();
                let from = at + eq + 2;
                let Some(len) = xml[from..end].find('"') else {
                    break;
                };
                if !name.starts_with("xmlns") {
                    out.push((format!("{element}@{name}"), from..from + len));
                }
                at = from + len + 1;
            }
        }
        i = end + 1;
    }
    out
}

/// The app puts these into styles and drawings as they are.
fn check_styles(v: &Value, key: &str, place: &str) {
    match v {
        Value::String(s) => {
            let key = key.to_lowercase();
            if [
                "color",
                "fill",
                "highlight",
                "background",
                "shading",
                "font",
                "family",
                "border",
                "stroke",
            ]
            .iter()
            .any(|k| key.contains(k))
            {
                assert!(
                    !s.contains(['<', '"', ';', '{']),
                    "{key} = {s:?} from {place}"
                );
            }
        }
        Value::Array(a) => a.iter().for_each(|x| check_styles(x, key, place)),
        Value::Object(o) => o.iter().for_each(|(k, x)| check_styles(x, k, place)),
        _ => {}
    }
}

/// Puts every value into every place of a file, one at a time. `read` gives
/// the model, `save` writes it back.
fn try_all<M: serde::Serialize>(file: &[u8], read: impl Fn(&[u8]) -> Option<M>, save: impl Fn(&M)) {
    let parts = parts(file);
    assert!(read(file).is_some());
    let mut seen = BTreeSet::new();
    let mut count = 0;
    for i in 0..parts.len() {
        let Ok(xml) = String::from_utf8(parts[i].1.clone()) else {
            continue;
        };
        if !xml.trim_start_matches('\u{feff}').starts_with('<') {
            continue;
        }
        let kind = parts[i]
            .0
            .trim_end_matches(".xml")
            .trim_end_matches(|c: char| c.is_ascii_digit())
            .to_string();
        let mut changed = parts.clone();
        for (place, range) in places(&xml) {
            if !seen.insert((kind.clone(), place.clone())) {
                continue;
            }
            for value in ALWAYS
                .into_iter()
                .chain([IN_TURN[seen.len() % IN_TURN.len()]])
            {
                let value = value
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
                    .replace('"', "&quot;");
                changed[i].1 = [&xml[..range.start], &value, &xml[range.end..]]
                    .concat()
                    .into_bytes();
                if let Some(model) = read(&zipped(&changed)) {
                    check_styles(&serde_json::to_value(&model).unwrap(), "", &place);
                    count += 1;
                    if count % 16 == 0 {
                        save(&model);
                    }
                }
            }
        }
    }
    assert!(count > 100, "only {count}");
}

fn document(file: &[u8], read: fn(&[u8]) -> ondura_office::Result<docx::Loaded>) {
    try_all(
        file,
        |b| read(b).ok().map(|l| l.document),
        |m| {
            docx::read(&docx::write(m).unwrap()).unwrap();
            odt::read(&odt::write(m).unwrap()).unwrap();
        },
    );
}

fn workbook(file: &[u8], read: fn(&[u8]) -> ondura_office::Result<xlsx::Loaded>) {
    try_all(
        file,
        |b| read(b).ok().map(|l| l.workbook),
        |m| {
            xlsx::read(&xlsx::write(m).unwrap()).unwrap();
            ods::read(&ods::write(m).unwrap()).unwrap();
        },
    );
}

fn presentation(file: &[u8], read: fn(&[u8]) -> ondura_office::Result<pptx::Loaded>) {
    try_all(
        file,
        |b| read(b).ok().map(|l| l.presentation),
        |m| {
            pptx::read(&pptx::write(m).unwrap()).unwrap();
            odp::read(&odp::write(m).unwrap()).unwrap();
        },
    );
}

#[test]
fn word() {
    document(&fixture("sample.docx"), docx::read);
}

#[test]
fn excel() {
    workbook(&fixture("sample.xlsx"), xlsx::read);
}

#[test]
fn powerpoint() {
    presentation(&fixture("sample.pptx"), pptx::read);
}

#[test]
fn writer() {
    document(
        &odt::write(&docx::read(&fixture("sample.docx")).unwrap().document).unwrap(),
        odt::read,
    );
}

#[test]
fn calc() {
    workbook(
        &ods::write(&xlsx::read(&fixture("sample.xlsx")).unwrap().workbook).unwrap(),
        ods::read,
    );
}

#[test]
fn impress() {
    presentation(
        &odp::write(&pptx::read(&fixture("sample.pptx")).unwrap().presentation).unwrap(),
        odp::read,
    );
}

// ---------------------------------------------- small files, much in them --

/// Where the first element of a kind stands.
fn element(xml: &str, name: &str) -> Range<usize> {
    let start = xml
        .match_indices(&format!("<{name}"))
        .map(|(i, _)| i)
        .find(|i| xml[i + 1 + name.len()..].starts_with([' ', '>', '/']))
        .unwrap_or_else(|| panic!("no {name}"));
    let tag = start + xml[start..].find('>').unwrap() + 1;
    if xml[..tag].ends_with("/>") {
        return start..tag;
    }
    let end = format!("</{name}>");
    start..start + xml[start..].find(&end).unwrap() + end.len()
}

/// A file with a part changed.
fn with(file: &[u8], part: &str, change: impl Fn(&str) -> String) -> Vec<u8> {
    let mut parts = parts(file);
    let (_, data) = parts
        .iter_mut()
        .find(|(name, _)| name == part)
        .unwrap_or_else(|| panic!("no {part}"));
    *data = change(std::str::from_utf8(data).unwrap()).into_bytes();
    zipped(&parts)
}

/// The first element of a kind in a part `n` times instead of once.
fn often(file: &[u8], part: &str, name: &str, n: usize) -> Vec<u8> {
    with(file, part, |xml| {
        let e = element(xml, name);
        [&xml[..e.start], &xml[e.clone()].repeat(n), &xml[e.end..]].concat()
    })
}

/// A picture of so many bytes.
fn picture(len: usize) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn paragraph(content: docx::Inline) -> docx::Block {
    docx::Block::Paragraph(docx::Paragraph {
        content: vec![content],
        ..Default::default()
    })
}

fn text(text: String) -> docx::Inline {
    docx::Inline::Text {
        text,
        marks: Default::default(),
    }
}

/// One picture on every page is what templates do; a small file with
/// thousands of them would fill the memory.
#[test]
fn a_picture_many_times() {
    let picture = docx::Inline::Image {
        src: picture(4 << 20),
        width: 10.0,
        height: 10.0,
        alt: String::new(),
    };
    let doc = docx::Document {
        blocks: vec![paragraph(picture)],
        ..Default::default()
    };
    let file = docx::write(&doc).unwrap();
    let ten = docx::read(&often(&file, "word/document.xml", "w:drawing", 10)).unwrap();
    assert_eq!(
        serde_json::to_string(&ten.document)
            .unwrap()
            .matches("data:image/png")
            .count(),
        10
    );
    assert!(docx::read(&often(&file, "word/document.xml", "w:drawing", 200)).is_err());
    // Saved it is in the file once, as before.
    let pictures = |file: &[u8]| parts(file).iter().filter(|p| p.1.len() >= 4 << 20).count();
    assert_eq!(pictures(&docx::write(&ten.document).unwrap()), 1);
    assert_eq!(pictures(&odt::write(&ten.document).unwrap()), 1);
}

/// A text that stands once in the file and in many cells.
#[test]
fn a_text_in_many_cells() {
    let long = "Text ".repeat(200_000);
    let mut sheet = xlsx::Sheet::new("T");
    sheet.cells.insert(
        "A1".into(),
        xlsx::Cell {
            v: Some(xlsx::Value::Text(long.clone())),
            ..Default::default()
        },
    );
    let wb = xlsx::Workbook {
        sheets: vec![sheet],
        ..Default::default()
    };
    let file = xlsx::write(&wb).unwrap();
    let cells = |n: usize| {
        with(&file, "xl/worksheets/sheet1.xml", |xml| {
            let e = element(xml, "c");
            let row: String = (1..=n)
                .map(|i| xml[e.clone()].replace("A1", &format!("A{i}")))
                .collect();
            [&xml[..e.start], &row, &xml[e.end..]].concat()
        })
    };
    let ten = xlsx::read(&cells(10)).unwrap().workbook;
    assert_eq!(ten.sheets[0].cells["A10"].v, Some(xlsx::Value::Text(long)));
    assert!(xlsx::read(&cells(1000)).is_err());
    let file = ods::write(&wb).unwrap();
    let repeated = |n: usize| {
        with(&file, "content.xml", |xml| {
            xml.replace(
                "<table:table-cell ",
                &format!(r#"<table:table-cell table:number-columns-repeated="{n}" "#),
            )
        })
    };
    assert_eq!(
        ods::read(&repeated(10)).unwrap().workbook.sheets[0]
            .cells
            .len(),
        10
    );
    assert!(ods::read(&repeated(1000)).is_err());
}

/// The name of a sheet stands in every address.
#[test]
fn a_long_sheet_name() {
    let wb = xlsx::Workbook {
        sheets: vec![xlsx::Sheet::new("Anfang"), xlsx::Sheet::new("Ende")],
        ..Default::default()
    };
    let long = |xml: &str| xml.replace("\"Anfang\"", &format!("\"{}\"", "Ä".repeat(100_000)));
    let excel = with(&xlsx::write(&wb).unwrap(), "xl/workbook.xml", long);
    let calc = with(&ods::write(&wb).unwrap(), "content.xml", long);
    for l in [xlsx::read(&excel).unwrap(), ods::read(&calc).unwrap()] {
        assert_eq!(l.workbook.sheets[0].name, "Ä".repeat(255));
        assert_eq!(l.workbook.sheets[1].name, "Ende");
    }
}

/// The same with the cells of a table and the headers of sections.
#[test]
fn a_text_in_many_places_of_a_document() {
    let long = "Text ".repeat(200_000);
    let cell = docx::Cell {
        col_span: 1,
        row_span: 1,
        background: None,
        blocks: vec![paragraph(text(long.clone()))],
    };
    let row = docx::Row {
        cells: vec![cell],
        ..Default::default()
    };
    let table = docx::Table {
        rows: vec![row],
        ..Default::default()
    };
    let doc = docx::Document {
        blocks: vec![docx::Block::Table(table)],
        ..Default::default()
    };
    let file = odt::write(&doc).unwrap();
    let repeated = |columns: usize, rows: usize| {
        let cell = format!(r#"<table:table-cell table:number-columns-repeated="{columns}" "#);
        let file = with(&file, "content.xml", |xml| {
            xml.replace("<table:table-cell ", &cell)
        });
        often(&file, "content.xml", "table:table-row", rows)
    };
    assert!(odt::read(&repeated(10, 1)).is_ok());
    assert!(odt::read(&repeated(63, 12)).is_err());

    let page = docx::PageSetup {
        header: Some(vec![paragraph(text(long))]),
        ..Default::default()
    };
    let doc = docx::Document {
        blocks: vec![docx::Block::SectionBreak { page }],
        ..Default::default()
    };
    let file = docx::write(&doc).unwrap();
    let sections = |n: usize| docx::read(&often(&file, "word/document.xml", "w:p", n));
    let breaks = |d: &docx::Document| {
        d.blocks
            .iter()
            .filter(|b| matches!(b, docx::Block::SectionBreak { .. }))
            .count()
    };
    assert_eq!(breaks(&sections(10).unwrap().document), 10);
    assert!(sections(1000).is_err());
}

/// What is a number in a file and in the window is written out when a document
/// is saved: the cells below a merged one, the empty ones of a short row.
#[test]
fn saving_wide_and_long_tables() {
    let cell = |row_span: u32| docx::Cell {
        col_span: 1,
        row_span,
        background: None,
        blocks: vec![paragraph(text("x".into()))],
    };
    let row = |cells: Vec<docx::Cell>| docx::Row {
        cells,
        ..Default::default()
    };
    let document = |tables: Vec<docx::Table>| docx::Document {
        blocks: tables.into_iter().map(docx::Block::Table).collect(),
        ..Default::default()
    };
    let texts = |d: &docx::Document| serde_json::to_string(d).unwrap().matches(r#""x""#).count();
    let size = |file: &[u8]| parts(file).iter().map(|p| p.1.len()).sum::<usize>();

    let short = document(vec![docx::Table {
        columns_mm: vec![10.0; 1000],
        rows: vec![row(vec![cell(1)]); 1000],
    }]);
    let file = odt::write(&short).unwrap();
    assert!(size(&file) < 1_000_000, "{}", size(&file));
    let again = odt::read(&file).unwrap().document;
    let docx::Block::Table(table) = &again.blocks[0] else {
        panic!()
    };
    assert_eq!(
        (table.columns_mm.len(), table.rows.len(), texts(&again)),
        (1000, 1000, 1000)
    );

    // Cells that reach over all other rows, here over far more than there are.
    let mut rows = vec![row(Vec::new()); 100];
    rows[0].cells = vec![cell(u32::MAX); 100];
    let merged = document(vec![docx::Table {
        columns_mm: Vec::new(),
        rows,
    }]);
    for (file, read) in [
        (docx::write(&merged), docx::read as fn(&[u8]) -> _),
        (odt::write(&merged), odt::read),
    ] {
        let again = read(&file.unwrap()).unwrap().document;
        assert_eq!(texts(&again), 100);
        assert_eq!(
            serde_json::to_string(&again)
                .unwrap()
                .matches(r#""rowSpan":100"#)
                .count(),
            100
        );
    }
}

/// Column breaks end a paragraph in OpenDocument.
#[test]
fn saving_many_column_breaks() {
    let mut content = Vec::new();
    for _ in 0..20_000 {
        content.extend([text("x".into()), docx::Inline::ColumnBreak]);
    }
    content.push(text("last".into()));
    let doc = docx::Document {
        blocks: vec![docx::Block::Paragraph(docx::Paragraph {
            content,
            ..Default::default()
        })],
        ..Default::default()
    };
    let again = odt::read(&odt::write(&doc).unwrap()).unwrap().document;
    assert_eq!(
        serde_json::to_string(&again)
            .unwrap()
            .matches(r#""x""#)
            .count(),
        20_000
    );
}

/// What a master shows stands on all its slides, and a slide can be named more
/// than once.
#[test]
fn a_text_on_many_slides() {
    let run = pptx::Run {
        text: "Text ".repeat(200_000),
        ..Default::default()
    };
    let shape = pptx::Shape {
        id: 2,
        kind: "rect".into(),
        w: 100.0,
        h: 100.0,
        paragraphs: vec![pptx::Para {
            runs: vec![run],
            ..Default::default()
        }],
        ..Default::default()
    };
    let slide = pptx::Slide {
        shapes: vec![shape],
        ..Default::default()
    };
    let p = pptx::Presentation {
        slides: vec![slide],
        ..Default::default()
    };
    let file = pptx::write(&p).unwrap();
    let slides = |n: usize| pptx::read(&often(&file, "ppt/presentation.xml", "p:sldId", n));
    assert_eq!(slides(10).unwrap().presentation.slides.len(), 10);
    assert!(slides(200).is_err());
    // The text moved from the slide to its master.
    let file = odp::write(&p).unwrap();
    let parts = parts(&file);
    let content =
        std::str::from_utf8(&parts.iter().find(|p| p.0 == "content.xml").unwrap().1).unwrap();
    let shape = &content[element(content, "draw:custom-shape")];
    let file = with(&file, "content.xml", |xml| xml.replace(shape, ""));
    let file = with(&file, "styles.xml", |xml| {
        let master = &xml[element(xml, "style:master-page")];
        let open = master.strip_suffix("/>").unwrap();
        xml.replace(master, &format!("{open}>{shape}</style:master-page>"))
    });
    let slides = |n: usize| odp::read(&often(&file, "content.xml", "draw:page", n));
    let ten = slides(10).unwrap().presentation;
    assert!(
        ten.slides
            .iter()
            .all(|s| s.shapes[0].paragraphs[0].runs[0].text.len() == 1_000_000)
    );
    assert!(slides(1000).is_err());
}

/// The parameters of an encrypted file stand in it unprotected.
#[test]
fn encrypted() {
    let file = crypto::encrypt(&fixture("sample.xlsx"), "geheim").unwrap();
    assert!(crypto::decrypt(&file, Some("geheim")).unwrap().intact);
    // Encrypted by another program (msoffcrypto-tool): the same checksum.
    let other = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/encrypted.xlsx");
    let other = crypto::decrypt(&std::fs::read(other).unwrap(), Some("geheim")).unwrap();
    assert!(other.intact && xlsx::read(&other.package).is_ok());
    let with = |from: &str, to: &str| {
        let mut changed = file.clone();
        let at: Vec<usize> = (0..file.len() - from.len())
            .filter(|i| file[*i..].starts_with(from.as_bytes()))
            .collect();
        assert!(!at.is_empty(), "{from}");
        for i in at {
            changed[i..i + to.len()].copy_from_slice(to.as_bytes());
        }
        changed
    };
    // So many rounds for the password would take hours.
    assert!(
        crypto::decrypt(
            &with(
                "spinCount=\"100000\" saltSize=\"16\"",
                "spinCount=\"4294967295\" saltSize=\"6"
            ),
            Some("geheim")
        )
        .is_err()
    );
    for (from, to) in [
        ("keyBits=\"256\"", "keyBits=\"999\""),
        ("keyBits=\"256\"", "keyBits=\"000\""),
        ("blockSize=\"16\"", "blockSize=\"99\""),
    ] {
        let _ = crypto::decrypt(&with(from, to), Some("geheim"));
    }
    // Any byte of the file changed; one round is enough for that.
    let quick = with("spinCount=\"100000\"", "spinCount=\"000001\"");
    for i in (0..quick.len()).step_by(7) {
        let mut changed = quick.clone();
        changed[i] ^= 0x55;
        let _ = crypto::decrypt(&changed, Some("geheim"));
    }
}
