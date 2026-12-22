//! OPC package (zip) helpers shared by the three formats.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read, Write};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;

use crate::xml::{self, Element};
use crate::{Error, Result};

/// Largest part of a file, unpacked: Office parts are rarely above 200 MB.
const MAX_PART: u64 = 512 * 1024 * 1024;
/// All parts together.
const MAX_ALL: u64 = 1536 * 1024 * 1024;

/// What a file uses more than once becomes a copy for every use in the
/// documents the apps work on: a picture on many slides, the header of many
/// sections, a text of many cells. All these copies together may take this
/// much; a document larger than that would not reach the window anyway.
/// Without the limit a small file that names one picture ten thousand times
/// would fill the memory.
const MAX_COPIES: usize = 384 * 1024 * 1024;

/// Parts of XML that are read once more, such as the header of many sections.
/// That takes much longer than copying.
const MAX_REREAD: usize = 128 * 1024 * 1024;

/// What the applications make of the elements of a file: an empty element of a
/// few bytes becomes a paragraph, a slide or a sheet that takes several hundred.
const MAX_STRUCTURES: usize = 1024 * 1024 * 1024;

/// Most elements, attributes and texts of a text or a presentation. The thickest
/// Word documents, with five thousand pages, have about half of it.
const MAX_TEXT_NODES: usize = 8_000_000;

/// Longest name of a part that is looked at.
const MAX_NAME: usize = 1000;

/// A read-only view on an OPC package.
pub struct Package {
    parts: BTreeMap<String, Vec<u8>>,
    /// Parts taken out before.
    used: RefCell<HashSet<String>>,
    /// Room left for copies, for parts read again and for structures.
    copies: Cell<usize>,
    reread: Cell<usize>,
    structures: Cell<usize>,
    /// Elements, attributes and texts that may still be read.
    nodes: Cell<usize>,
    /// Set once something had to be left out for want of room.
    full: Cell<bool>,
}

/// The relationships of a part, found by id or by kind.
#[derive(Debug, Default)]
pub struct Rels {
    list: Vec<Relationship>,
    by_id: HashMap<String, usize>,
}

impl Rels {
    pub fn get(&self, id: &str) -> Option<&Relationship> {
        self.by_id.get(id).map(|i| &self.list[*i])
    }

    /// The first of a kind, such as `theme`.
    pub fn of_kind(&self, kind: &str) -> Option<&Relationship> {
        self.list.iter().find(|r| r.kind == kind)
    }

    pub fn iter(&self) -> std::slice::Iter<'_, Relationship> {
        self.list.iter()
    }
}

#[derive(Debug, Clone)]
pub struct Relationship {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub external: bool,
}

impl Package {
    /// Opens a text or a presentation.
    pub(crate) fn open_text(bytes: &[u8]) -> Result<Self> {
        let pkg = Self::open(bytes)?;
        pkg.nodes.set(MAX_TEXT_NODES);
        Ok(pkg)
    }

    pub fn open(bytes: &[u8]) -> Result<Self> {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| {
            Error::Format(ondura_i18n::tr!(
                "Die Datei ist kein gültiges Office-Dokument (kein ZIP-Archiv)."
            ))
        })?;
        let mut parts = BTreeMap::new();
        let mut left = MAX_ALL;
        for i in 0..zip.len() {
            let f = zip.by_index(i).map_err(|e| Error::Format(e.to_string()))?;
            if f.is_dir() || f.name().len() > MAX_NAME {
                continue;
            }
            // Guard against zip bombs. The size a file states for its parts is
            // not to be relied on: it is neither reserved in advance nor
            // taken for the size of what comes out.
            let name = f.name().trim_start_matches('/').to_string();
            let most = MAX_PART.min(left);
            let mut data = Vec::new();
            f.take(most + 1)
                .read_to_end(&mut data)
                .map_err(|e| Error::Format(e.to_string()))?;
            if data.len() as u64 > most {
                return Err(too_large());
            }
            left -= data.len() as u64;
            parts.insert(name, data);
        }
        Ok(Self {
            parts,
            used: Default::default(),
            copies: Cell::new(MAX_COPIES),
            reread: Cell::new(MAX_REREAD),
            structures: Cell::new(MAX_STRUCTURES),
            nodes: Cell::new(xml::MAX_NODES),
            full: Cell::new(false),
        })
    }

    /// Asks for room for one more copy of `len` bytes that the file itself
    /// holds only once. `false` once there is none left; the copy is left out
    /// then, and [`Package::checked`] refuses the file.
    pub fn copy(&self, len: usize) -> bool {
        self.take_from(&self.copies, len)
    }

    /// Asks for room for one more `T` of the document.
    pub fn room<T>(&self) -> bool {
        self.take_from(&self.structures, size_of::<T>())
    }

    fn take_from(&self, budget: &Cell<usize>, len: usize) -> bool {
        match budget.get().checked_sub(len) {
            Some(left) => {
                budget.set(left);
                true
            }
            None => {
                self.too_much();
                false
            }
        }
    }

    /// Something had to be left out, because there is no room or because no
    /// application has that much of it.
    pub fn too_much(&self) {
        self.full.set(true);
    }

    /// The file is going to be refused; reading on would be in vain.
    pub fn is_full(&self) -> bool {
        self.full.get()
    }

    /// Called at the end of reading: a document with something left out must
    /// not be opened, since saving it would lose that for good.
    pub fn checked(&self) -> Result<()> {
        if self.full.get() {
            Err(too_large())
        } else {
            Ok(())
        }
    }

    /// The contents of a part; `None` when there is no such part, or no more
    /// room to use it once more.
    fn take(&self, name: &str, budget: &Cell<usize>) -> Option<&[u8]> {
        let name = name.trim_start_matches('/');
        let data = self.parts.get(name)?;
        let again = !self.used.borrow_mut().insert(name.to_string());
        (!again || self.take_from(budget, data.len())).then_some(data.as_slice())
    }

    /// `true` if the package carries a VBA project (.xlsm/.docm/.pptm).
    pub fn has_vba(&self) -> bool {
        [
            "xl/vbaProject.bin",
            "word/vbaProject.bin",
            "ppt/vbaProject.bin",
        ]
        .iter()
        .any(|p| self.has(p))
    }

    pub fn part(&self, name: &str) -> Option<&[u8]> {
        self.take(name, &self.copies)
    }

    pub fn xml(&self, name: &str) -> Result<Option<Element>> {
        let Some(data) = self.take(name, &self.reread) else {
            return Ok(None);
        };
        let mut nodes = self.nodes.get();
        let root = xml::parse_within(data, &mut nodes);
        self.nodes.set(nodes);
        // Readers go on without a part that cannot be read, but not without
        // one that was too large.
        if root.is_err() && nodes == 0 {
            self.too_much();
        }
        root.map(Some)
    }

    pub fn has(&self, name: &str) -> bool {
        self.parts.contains_key(name.trim_start_matches('/'))
    }

    /// Relationships of a part (`word/document.xml` → `word/_rels/document.xml.rels`).
    /// Targets are resolved to package paths.
    pub fn rels(&self, part: &str) -> Result<Rels> {
        let (dir, file) = match part.rfind('/') {
            Some(i) => (&part[..i], &part[i + 1..]),
            None => ("", part),
        };
        let rels_name = if dir.is_empty() {
            format!("_rels/{file}.rels")
        } else {
            format!("{dir}/_rels/{file}.rels")
        };
        let Some(root) = self.xml(&rels_name)? else {
            return Ok(Rels::default());
        };
        let list: Vec<Relationship> = root
            .elements()
            .filter(|e| e.name.ends_with("Relationship"))
            .map(|e| {
                let external = e.attr("TargetMode") == Some("External");
                let target = e.attr("Target").unwrap_or_default().to_string();
                Relationship {
                    id: e.attr("Id").unwrap_or_default().to_string(),
                    kind: e
                        .attr("Type")
                        .unwrap_or_default()
                        .rsplit('/')
                        .next()
                        .unwrap_or_default()
                        .to_string(),
                    target: match resolve(dir, &target) {
                        _ if external => target,
                        // There is no such part.
                        name if name.len() > MAX_NAME => String::new(),
                        name => name,
                    },
                    external,
                }
            })
            .collect();
        let by_id = list
            .iter()
            .enumerate()
            .map(|(i, r)| (r.id.clone(), i))
            .collect();
        Ok(Rels { list, by_id })
    }

    /// Target of the package-level relationship of the given kind (e.g. `officeDocument`).
    pub fn main_part(&self, kind: &str) -> Result<Option<String>> {
        Ok(self.rels("")?.of_kind(kind).map(|r| r.target.clone()))
    }
}

fn too_large() -> Error {
    Error::Format(ondura_i18n::tr!("Ein Teil der Datei ist zu groß."))
}

/// Resolve a relative relationship target against the source part's directory.
pub fn resolve(dir: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut parts: Vec<&str> = if dir.is_empty() {
        Vec::new()
    } else {
        dir.split('/').collect()
    };
    for seg in target.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

pub fn mime_for(name: &str) -> &'static str {
    match name
        .rsplit('.')
        .next()
        .filter(|ext| ext.len() <= 5)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("emf") => "image/x-emf",
        Some("wmf") => "image/x-wmf",
        Some("tif" | "tiff") => "image/tiff",
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("webm") => "video/webm",
        Some("wmv") => "video/x-ms-wmv",
        Some("avi") => "video/x-msvideo",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga") => "audio/ogg",
        Some("weba") => "audio/webm",
        Some("wma") => "audio/x-ms-wma",
        _ => "application/octet-stream",
    }
}

pub fn ext_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpeg",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "video/x-ms-wmv" => "wmv",
        "video/x-msvideo" => "avi",
        "audio/mpeg" => "mp3",
        "audio/mp4" => "m4a",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "wav",
        "audio/ogg" => "ogg",
        "audio/webm" => "weba",
        "audio/x-ms-wma" => "wma",
        _ => "bin",
    }
}

/// `data:` URL for embedded media.
pub fn data_url(mime: &str, data: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(data)
    )
}

/// Decode a `data:` URL into (mime, bytes).
pub fn parse_data_url(url: &str) -> Option<(String, Vec<u8>)> {
    use base64::Engine;
    let rest = url.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let mime = meta
        .split(';')
        .next()
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = if meta.ends_with(";base64") {
        base64::engine::general_purpose::STANDARD
            .decode(data.trim())
            .ok()?
    } else {
        data.as_bytes().to_vec()
    };
    Some((mime, bytes))
}

/// Builder for a new package.
#[derive(Default)]
pub struct PackageWriter {
    parts: Vec<(String, Vec<u8>)>,
    overrides: Vec<(String, String)>,
    defaults: BTreeMap<String, String>,
    /// Names of the pictures, sounds and films by what is in them.
    media: HashMap<([u8; 32], &'static str), String>,
}

impl PackageWriter {
    pub fn new() -> Self {
        let mut w = Self::default();
        w.defaults.insert(
            "rels".into(),
            "application/vnd.openxmlformats-package.relationships+xml".into(),
        );
        w.defaults.insert("xml".into(), "application/xml".into());
        w
    }

    /// Add a part; `content_type` registers an override for it.
    pub fn add(&mut self, name: &str, content_type: Option<&str>, data: impl Into<Vec<u8>>) {
        if let Some(ct) = content_type {
            self.overrides.push((format!("/{name}"), ct.to_string()));
        }
        self.parts.push((name.to_string(), data.into()));
    }

    /// Add a part whose type goes by its extension.
    pub fn add_file(&mut self, name: &str, mime: &str, data: Vec<u8>) {
        let ext = name.rsplit('.').next().unwrap_or("bin").to_string();
        self.defaults.entry(ext).or_insert_with(|| mime.to_string());
        self.parts.push((name.to_string(), data));
    }

    /// Add a picture, sound or film to `folder` and get its file name there. One
    /// that is there already is not stored again: a logo on every page would
    /// make the file many times as large.
    pub fn add_media(&mut self, folder: &str, stem: &str, mime: &str, data: Vec<u8>) -> String {
        let ext = ext_for(mime);
        let key = (Sha256::digest(&data).into(), ext);
        if let Some(name) = self.media.get(&key) {
            return name.clone();
        }
        let name = format!("{stem}{}.{ext}", self.media.len() + 1);
        self.add_file(&format!("{folder}/{name}"), mime, data);
        self.media.insert(key, name.clone());
        name
    }

    pub fn finish(self) -> Result<Vec<u8>> {
        let mut ct = String::from(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
        );
        for (ext, mime) in &self.defaults {
            ct.push_str(&format!(
                r#"<Default Extension="{}" ContentType="{}"/>"#,
                xml::esc(ext),
                xml::esc(mime)
            ));
        }
        for (part, mime) in &self.overrides {
            ct.push_str(&format!(
                r#"<Override PartName="{}" ContentType="{}"/>"#,
                xml::esc(part),
                xml::esc(mime)
            ));
        }
        ct.push_str("</Types>");
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("[Content_Types].xml", opts)
                .map_err(|e| Error::Format(e.to_string()))?;
            zip.write_all(ct.as_bytes())?;
            for (name, data) in &self.parts {
                zip.start_file(name.as_str(), opts)
                    .map_err(|e| Error::Format(e.to_string()))?;
                zip.write_all(data)?;
            }
            zip.finish().map_err(|e| Error::Format(e.to_string()))?;
        }
        Ok(out.into_inner())
    }
}

/// Serialise a relationships part.
pub fn rels_xml(rels: &[(String, String, String, bool)]) -> String {
    let mut s = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    );
    for (id, kind, target, external) in rels {
        s.push_str(&format!(
            r#"<Relationship Id="{}" Type="{}" Target="{}"{}/>"#,
            xml::esc(id),
            xml::esc(kind),
            xml::esc(target),
            if *external {
                r#" TargetMode="External""#
            } else {
                ""
            }
        ));
    }
    s.push_str("</Relationships>");
    s
}

pub const REL_OFFICE_DOCUMENT: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
pub const REL_CORE: &str =
    "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
pub const REL_IMAGE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
pub const REL_HYPERLINK: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
pub const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";

pub const REL_CUSTOM: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
pub const CONTENT_TYPE_CUSTOM: &str =
    "application/vnd.openxmlformats-officedocument.custom-properties+xml";

/// docProps/custom.xml with text properties.
pub fn custom_xml(props: &[(&str, &str)]) -> String {
    let mut s = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">"#,
    );
    for (i, (name, value)) in props.iter().enumerate() {
        s.push_str(&format!(
            r#"<property fmtid="{{D5CDD505-2E9C-101B-9397-08002B2CF9AE}}" pid="{}" name="{}"><vt:lpwstr>{}</vt:lpwstr></property>"#,
            i + 2,
            xml::esc(name),
            xml::esc(value)
        ));
    }
    s.push_str("</Properties>");
    s
}

/// Text properties of docProps/custom.xml.
pub fn read_custom(pkg: &Package) -> Vec<(String, String)> {
    let Ok(Some(root)) = pkg.xml("docProps/custom.xml") else {
        return Vec::new();
    };
    root.elements()
        .filter(|e| e.name.ends_with("property"))
        .filter_map(|p| {
            let name = p.attr("name")?.to_string();
            let v = p.elements().next()?.text();
            Some((name, v))
        })
        .collect()
}

/// docProps/core.xml with title and author.
pub fn core_xml(title: &str, author: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>{}</dc:title><dc:creator>{}</dc:creator></cp:coreProperties>"#,
        xml::esc(title),
        xml::esc(author)
    )
}

/// (title, author) from docProps/core.xml.
pub fn read_core(pkg: &Package) -> (String, String) {
    let Ok(Some(core)) = pkg.xml("docProps/core.xml") else {
        return Default::default();
    };
    (
        core.find("dc:title").map(|e| e.text()).unwrap_or_default(),
        core.find("dc:creator")
            .map(|e| e.text())
            .unwrap_or_default(),
    )
}
