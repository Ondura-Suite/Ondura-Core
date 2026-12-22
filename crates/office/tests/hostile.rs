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
    let file = std::fs::read(format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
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
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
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
                let Some(len) = xml[from..end].find('"') else { break };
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
            if ["color", "fill", "highlight", "background", "shading", "font", "family", "border", "stroke"].iter().any(|k| key.contains(k)) {
                assert!(!s.contains(['<', '"', ';', '{']), "{key} = {s:?} from {place}");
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
        let Ok(xml) = String::from_utf8(parts[i].1.clone()) else { continue };
        if !xml.trim_start_matches('\u{feff}').starts_with('<') {
            continue;
        }
        let kind = parts[i].0.trim_end_matches(".xml").trim_end_matches(|c: char| c.is_ascii_digit()).to_string();
        let mut changed = parts.clone();
        for (place, range) in places(&xml) {
            if !seen.insert((kind.clone(), place.clone())) {
                continue;
            }
            for value in ALWAYS.into_iter().chain([IN_TURN[seen.len() % IN_TURN.len()]]) {
                let value = value.replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
                changed[i].1 = [&xml[..range.start], &value, &xml[range.end..]].concat().into_bytes();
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
    document(&odt::write(&docx::read(&fixture("sample.docx")).unwrap().document).unwrap(), odt::read);
}

#[test]
fn calc() {
    workbook(&ods::write(&xlsx::read(&fixture("sample.xlsx")).unwrap().workbook).unwrap(), ods::read);
}

#[test]
fn impress() {
    presentation(&odp::write(&pptx::read(&fixture("sample.pptx")).unwrap().presentation).unwrap(), odp::read);
}

/// The parameters of an encrypted file stand in it unprotected.
#[test]
fn encrypted() {
    let file = crypto::encrypt(&fixture("sample.xlsx"), "geheim").unwrap();
    assert!(crypto::decrypt(&file, Some("geheim")).is_ok());
    let with = |from: &str, to: &str| {
        let mut changed = file.clone();
        let at: Vec<usize> = (0..file.len() - from.len()).filter(|i| file[*i..].starts_with(from.as_bytes())).collect();
        assert!(!at.is_empty(), "{from}");
        for i in at {
            changed[i..i + to.len()].copy_from_slice(to.as_bytes());
        }
        changed
    };
    // So many rounds for the password would take hours.
    assert!(crypto::decrypt(&with("spinCount=\"100000\" saltSize=\"16\"", "spinCount=\"4294967295\" saltSize=\"6"), Some("geheim")).is_err());
    for (from, to) in [("keyBits=\"256\"", "keyBits=\"999\""), ("keyBits=\"256\"", "keyBits=\"000\""), ("blockSize=\"16\"", "blockSize=\"99\"")] {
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
