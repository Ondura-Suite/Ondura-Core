//! Minimal namespace-aware XML DOM for Office Open XML parts.
//!
//! Element names are normalised to canonical prefixes (`w:p`, `a:t`, …)
//! based on the namespace URI, so documents that use unusual prefixes
//! parse the same way.

use quick_xml::XmlVersion;
use quick_xml::events::Event;
use quick_xml::name::ResolveResult;
use quick_xml::reader::NsReader;

use crate::{Error, Result};

/// Canonical prefix for well-known OOXML namespaces.
fn canonical(ns: &[u8]) -> Option<&'static str> {
    Some(match ns {
        b"http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        | b"http://purl.oclc.org/ooxml/wordprocessingml/main" => "w",
        b"http://schemas.openxmlformats.org/officeDocument/2006/relationships"
        | b"http://purl.oclc.org/ooxml/officeDocument/relationships" => "r",
        b"http://schemas.openxmlformats.org/drawingml/2006/main"
        | b"http://purl.oclc.org/ooxml/drawingml/main" => "a",
        b"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" => "wp",
        b"http://schemas.openxmlformats.org/drawingml/2006/picture" => "pic",
        b"http://schemas.openxmlformats.org/presentationml/2006/main"
        | b"http://purl.oclc.org/ooxml/presentationml/main" => "p",
        b"http://schemas.openxmlformats.org/spreadsheetml/2006/main"
        | b"http://purl.oclc.org/ooxml/spreadsheetml/main" => "x",
        b"http://schemas.openxmlformats.org/package/2006/relationships" => "rel",
        b"http://schemas.openxmlformats.org/package/2006/content-types" => "ct",
        b"http://schemas.openxmlformats.org/markup-compatibility/2006" => "mc",
        b"http://schemas.openxmlformats.org/package/2006/metadata/core-properties" => "cp",
        b"http://purl.org/dc/elements/1.1/" => "dc",
        b"http://schemas.microsoft.com/office/word/2010/wordprocessingShape" => "wps",
        b"http://schemas.openxmlformats.org/officeDocument/2006/math" => "m",
        b"http://schemas.microsoft.com/office/word/2010/wordml" => "w14",
        b"http://schemas.microsoft.com/office/word/2012/wordml" => "w15",
        b"urn:schemas-microsoft-com:vml" => "v",
        b"http://schemas.openxmlformats.org/drawingml/2006/chart"
        | b"http://purl.oclc.org/ooxml/drawingml/chart" => "c",
        b"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
        | b"http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing" => "xdr",
        b"http://schemas.microsoft.com/office/drawing/2008/diagram" => "dsp",
        // OpenDocument
        b"urn:oasis:names:tc:opendocument:xmlns:office:1.0" => "office",
        b"urn:oasis:names:tc:opendocument:xmlns:style:1.0" => "style",
        b"urn:oasis:names:tc:opendocument:xmlns:text:1.0" => "text",
        b"urn:oasis:names:tc:opendocument:xmlns:table:1.0" => "table",
        b"urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" => "draw",
        b"urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" => "fo",
        b"urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" => "svg",
        b"urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" => "presentation",
        b"urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" => "number",
        b"urn:oasis:names:tc:opendocument:xmlns:meta:1.0" => "meta",
        b"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" => "manifest",
        b"urn:oasis:names:tc:opendocument:xmlns:smil-compatible:1.0" => "smil",
        b"urn:oasis:names:tc:opendocument:xmlns:animation:1.0" => "anim",
        b"http://www.w3.org/1999/xlink" => "xlink",
        b"urn:oasis:names:tc:opendocument:xmlns:config:1.0" => "config",
        b"urn:oasis:names:tc:opendocument:xmlns:chart:1.0" => "chart",
        b"urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" => "calcext",
        b"urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" => "loext",
        b"urn:ondura:office:1.0" => "ondura",
        _ => return None,
    })
}

#[derive(Debug, Clone, Default)]
pub struct Element {
    /// Canonical qualified name, e.g. `w:p`; unknown namespaces keep the local name.
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
}

#[derive(Debug, Clone)]
pub enum Node {
    Element(Element),
    Text(String),
}

impl Element {
    /// Serialise with the canonical prefixes (namespace declarations are
    /// expected on the document root that the XML is inserted into).
    pub fn to_xml(&self) -> String {
        let mut out = String::new();
        self.write_xml(&mut out);
        out
    }

    fn write_xml(&self, out: &mut String) {
        out.push('<');
        out.push_str(&self.name);
        for (k, v) in &self.attrs {
            if k.starts_with("xmlns") {
                continue;
            }
            out.push_str(&format!(r#" {k}="{}""#, esc(v)));
        }
        if self.children.is_empty() {
            out.push_str("/>");
            return;
        }
        out.push('>');
        for c in &self.children {
            match c {
                Node::Element(e) => e.write_xml(out),
                Node::Text(t) => out.push_str(&esc(t)),
            }
        }
        out.push_str(&format!("</{}>", self.name));
    }

    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn elements(&self) -> impl Iterator<Item = &Element> {
        self.children.iter().filter_map(|c| match c {
            Node::Element(e) => Some(e),
            Node::Text(_) => None,
        })
    }

    pub fn child(&self, name: &str) -> Option<&Element> {
        self.elements().find(|e| e.name == name)
    }

    pub fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Element> + 'a {
        self.elements().filter(move |e| e.name == name)
    }

    /// First descendant (depth first) with the given name.
    pub fn find(&self, name: &str) -> Option<&Element> {
        for e in self.elements() {
            if e.name == name {
                return Some(e);
            }
            if let Some(f) = e.find(name) {
                return Some(f);
            }
        }
        None
    }

    /// All descendants with the given name, but none inside another of them:
    /// their texts together are no longer than the document.
    pub fn find_all<'a>(&'a self, name: &str, out: &mut Vec<&'a Element>) {
        for e in self.elements() {
            if e.name == name {
                out.push(e);
            } else {
                e.find_all(name, out);
            }
        }
    }

    /// All descendants with the given name, also inside one another.
    pub fn find_nested<'a>(&'a self, name: &str, out: &mut Vec<&'a Element>) {
        for e in self.elements() {
            if e.name == name {
                out.push(e);
            }
            e.find_nested(name, out);
        }
    }

    /// Concatenated text content.
    pub fn text(&self) -> String {
        let mut s = String::new();
        self.collect_text(&mut s);
        s
    }

    fn collect_text(&self, s: &mut String) {
        for c in &self.children {
            match c {
                Node::Text(t) => s.push_str(t),
                Node::Element(e) => e.collect_text(s),
            }
        }
    }

    /// About how many bytes the element and everything in it take.
    pub fn weight(&self) -> usize {
        let attrs: usize = self
            .attrs
            .iter()
            .map(|(k, v)| size_of::<(String, String)>() + k.len() + v.len())
            .sum();
        let children: usize = self
            .children
            .iter()
            .map(|c| match c {
                Node::Text(t) => size_of::<Node>() + t.len(),
                Node::Element(e) => e.weight(),
            })
            .sum();
        size_of::<Node>() + self.name.len() + attrs + children
    }

    /// `w:val` style attribute of a child element (`<w:jc w:val="center"/>`).
    pub fn child_val(&self, child: &str) -> Option<&str> {
        self.child(child)
            .and_then(|c| c.attr("w:val").or_else(|| c.attr("val")))
    }
}

/// How deep elements may nest. Real documents stay far below this; the
/// readers walk the tree by calling themselves, and a file nested a hundred
/// thousand deep would otherwise overflow the stack and take the app down.
pub const MAX_DEPTH: usize = 200;

/// Most elements, attributes and pieces of text of a file. Each takes about a
/// hundred bytes of memory, however short it is, and packed they are next to
/// nothing: half a megabyte could ask for 20 GB. A workbook of eight million
/// cells stays below.
pub const MAX_NODES: usize = 40_000_000;

/// Most attributes of an element, and most namespaces declared around one.
/// Every name is looked up among them, one after the other; real documents have
/// a few dozen.
const MAX_ATTRIBUTES: usize = 1000;
const MAX_NAMESPACES: usize = 1000;

pub fn parse(bytes: &[u8]) -> Result<Element> {
    parse_within(bytes, &mut { MAX_NODES })
}

fn take(nodes: &mut usize, n: usize) -> Result<()> {
    match nodes.checked_sub(n) {
        Some(left) => {
            *nodes = left;
            Ok(())
        }
        None => {
            *nodes = 0;
            Err(Error::Xml("the document has too many elements".into()))
        }
    }
}

/// Adds text to an element. What stands together is one text, also where an
/// entity such as `&amp;` interrupts it.
fn push_text(el: &mut Element, text: &str, nodes: &mut usize) -> Result<()> {
    match el.children.last_mut() {
        Some(Node::Text(t)) => t.push_str(text),
        _ => {
            take(nodes, 1)?;
            el.children.push(Node::Text(text.to_string()));
        }
    }
    Ok(())
}

/// Like [`parse`], for a document that may have `nodes` elements, attributes
/// and texts. What it has is taken off; nothing is left if it has more.
pub(crate) fn parse_within(bytes: &[u8], nodes: &mut usize) -> Result<Element> {
    let mut reader = NsReader::from_reader(bytes);
    reader.config_mut().trim_text(false);
    let mut stack: Vec<Element> = vec![Element {
        name: "#document".into(),
        ..Default::default()
    }];
    // Namespaces declared by the open elements, each with the ones around it.
    let mut declared: Vec<usize> = vec![0];
    let mut buf = Vec::new();
    loop {
        let (ns, event) = reader
            .read_resolved_event_into(&mut buf)
            .map_err(|e| Error::Xml(e.to_string()))?;
        let empty = matches!(event, Event::Empty(_));
        match (ns, event) {
            (ns, Event::Start(start)) | (ns, Event::Empty(start)) => {
                let local = String::from_utf8_lossy(start.local_name().as_ref()).into_owned();
                let name = match ns {
                    ResolveResult::Bound(n) => canonical(n.as_ref())
                        .map(|p| format!("{p}:{local}"))
                        .unwrap_or(local),
                    _ => local,
                };
                let mut attrs = Vec::new();
                let mut namespaces = declared.last().copied().unwrap_or(0);
                // Of two attributes with one name the first is found; comparing
                // each with all others here would take too long.
                for a in start.attributes().with_checks(false).flatten() {
                    if a.key.as_namespace_binding().is_some() {
                        namespaces += 1;
                        continue;
                    }
                    if attrs.len() == MAX_ATTRIBUTES {
                        return Err(Error::Xml("too many attributes".into()));
                    }
                    take(nodes, 1)?;
                    let (rns, lname) = reader.resolver().resolve_attribute(a.key);
                    let lname = String::from_utf8_lossy(lname.as_ref()).into_owned();
                    let key = match rns {
                        ResolveResult::Bound(n) => match canonical(n.as_ref()) {
                            Some(p) => format!("{p}:{lname}"),
                            None if n.as_ref() == b"http://www.w3.org/XML/1998/namespace" => {
                                format!("xml:{lname}")
                            }
                            None => lname,
                        },
                        _ => lname,
                    };
                    let value = a
                        .normalized_value(XmlVersion::Implicit1_0)
                        .map(|v| v.into_owned())
                        .unwrap_or_default();
                    attrs.push((key, value));
                }
                attrs.shrink_to_fit();
                take(nodes, 1)?;
                if namespaces > MAX_NAMESPACES {
                    return Err(Error::Xml("too many namespaces".into()));
                }
                let el = Element {
                    name,
                    attrs,
                    children: Vec::new(),
                };
                if empty {
                    stack.last_mut().unwrap().children.push(Node::Element(el));
                } else {
                    if stack.len() > MAX_DEPTH {
                        return Err(Error::Xml("elements are nested too deeply".into()));
                    }
                    stack.push(el);
                    declared.push(namespaces);
                }
            }
            (_, Event::End(_)) => {
                let mut el = stack
                    .pop()
                    .ok_or_else(|| Error::Xml("unbalanced XML".into()))?;
                el.children.shrink_to_fit();
                declared.pop();
                stack
                    .last_mut()
                    .ok_or_else(|| Error::Xml("unbalanced XML".into()))?
                    .children
                    .push(Node::Element(el));
            }
            (_, Event::Text(t)) => {
                let t = t.decode().map_err(|e| Error::Xml(e.to_string()))?;
                push_text(stack.last_mut().unwrap(), &t, nodes)?;
            }
            (_, Event::GeneralRef(r)) => {
                let name = r.decode().map_err(|e| Error::Xml(e.to_string()))?;
                let text = match name.as_ref() {
                    "amp" => "&".to_string(),
                    "lt" => "<".to_string(),
                    "gt" => ">".to_string(),
                    "quot" => "\"".to_string(),
                    "apos" => "'".to_string(),
                    n if n.starts_with("#x") => u32::from_str_radix(&n[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(String::from)
                        .unwrap_or_default(),
                    n if n.starts_with('#') => n[1..]
                        .parse()
                        .ok()
                        .and_then(char::from_u32)
                        .map(String::from)
                        .unwrap_or_default(),
                    _ => String::new(),
                };
                push_text(stack.last_mut().unwrap(), &text, nodes)?;
            }
            (_, Event::CData(t)) => {
                push_text(
                    stack.last_mut().unwrap(),
                    &String::from_utf8_lossy(&t),
                    nodes,
                )?;
            }
            (_, Event::Eof) => break,
            _ => {}
        }
        buf.clear();
    }
    let doc = stack
        .pop()
        .ok_or_else(|| Error::Xml("empty document".into()))?;
    doc.children
        .into_iter()
        .find_map(|c| match c {
            Node::Element(e) => Some(e),
            Node::Text(_) => None,
        })
        .ok_or_else(|| Error::Xml("no root element".into()))
}

/// Escape text for element content and attribute values.
pub fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            // Characters not allowed in XML 1.0.
            c if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') => {}
            c => o.push(c),
        }
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endless_nesting_is_refused() {
        let deep = format!("{}{}", "<a>".repeat(200_000), "</a>".repeat(200_000));
        assert!(parse(deep.as_bytes()).is_err());
        let fine = format!("{}{}", "<a>".repeat(150), "</a>".repeat(150));
        assert!(parse(fine.as_bytes()).is_ok());
    }

    #[test]
    fn elements_are_counted() {
        let xml = br#"<a b="1" xmlns:x="y">t&amp;u<c/><c/></a>"#;
        // Two elements more than the one around them, an attribute, a text.
        let mut nodes = 5;
        let root = parse_within(xml, &mut nodes).unwrap();
        assert_eq!((nodes, root.text().as_str()), (0, "t&u"));
        assert_eq!(root.children.len(), 3);
        let mut nodes = 4;
        assert!(parse_within(xml, &mut nodes).is_err());
        assert_eq!(nodes, 0);
    }

    /// Names are looked up among all attributes and namespaces of an element.
    #[test]
    fn attributes_have_an_end() {
        let with = |n: usize, prefix: &str| {
            let attrs: String = (0..n).map(|i| format!(r#" {prefix}{i}="v""#)).collect();
            parse(format!("<a{attrs}><b/></a>").as_bytes())
        };
        let root = with(MAX_ATTRIBUTES, "a").unwrap();
        assert_eq!(root.attr("a999"), Some("v"));
        assert!(with(MAX_ATTRIBUTES + 1, "a").is_err());
        assert!(with(200_000, "a").is_err());
        assert!(with(50, "xmlns:n").is_ok());
        assert!(with(20_000, "xmlns:n").is_err());
        // Of two with one name the first counts.
        assert_eq!(parse(br#"<a b="1" b="2"/>"#).unwrap().attr("b"), Some("1"));
    }

    #[test]
    fn found_elements_do_not_overlap() {
        let root = parse(b"<r><p>a<p>b<q>c</q></p></p><p>d</p></r>").unwrap();
        let texts = |found: Vec<&Element>| found.iter().map(|e| e.text()).collect::<Vec<_>>();
        let (mut outer, mut all) = (Vec::new(), Vec::new());
        root.find_all("p", &mut outer);
        root.find_nested("p", &mut all);
        assert_eq!(texts(outer), ["abc", "d"]);
        assert_eq!(texts(all), ["abc", "bc", "d"]);
    }
}
