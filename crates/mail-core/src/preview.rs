//! Helpers to turn raw RFC 5322 messages and HTML into model types.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, TimeZone, Utc};
use mail_parser::{Addr, Message, MessageParser, MimeHeaders};

use crate::model::{Address, AttachmentInfo, MessageBody};

/// Maximum length of the preview line shown in the message list.
pub const PREVIEW_LEN: usize = 200;

/// Very small HTML-to-text conversion used for previews (not for display).
pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    let mut tag = String::new();
    let mut skip_depth = 0usize; // inside <style>/<script>/<head>
    for c in html.chars() {
        match c {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                let t = tag.trim().to_ascii_lowercase();
                let name: String = t.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
                if matches!(name.as_str(), "style" | "script" | "head") {
                    if t.starts_with('/') {
                        skip_depth = skip_depth.saturating_sub(1);
                    } else if !t.ends_with('/') {
                        skip_depth += 1;
                    }
                }
                if matches!(name.as_str(), "br" | "p" | "div" | "tr" | "li" | "h1" | "h2" | "h3") {
                    out.push(' ');
                }
            }
            _ if in_tag => tag.push(c),
            _ if skip_depth > 0 => {}
            _ => out.push(c),
        }
    }
    decode_entities(&out)
}

fn decode_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&auml;", "ä")
        .replace("&ouml;", "ö")
        .replace("&uuml;", "ü")
        .replace("&Auml;", "Ä")
        .replace("&Ouml;", "Ö")
        .replace("&Uuml;", "Ü")
        .replace("&szlig;", "ß")
}

/// Collapse whitespace and cut to [`PREVIEW_LEN`] characters.
pub fn make_preview(text: &str) -> String {
    let mut out = String::new();
    for word in text.split_whitespace() {
        // No character takes more than four bytes.
        if out.len() > PREVIEW_LEN * 4 {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.extend(word.chars().take(PREVIEW_LEN));
    }
    out.chars().take(PREVIEW_LEN).collect()
}

pub fn preview_from_body(body: &MessageBody) -> String {
    if let Some(text) = body.text.as_deref().filter(|t| !t.trim().is_empty()) {
        make_preview(text)
    } else if let Some(html) = body.html.as_deref() {
        make_preview(&html_to_text(html))
    } else {
        String::new()
    }
}

/// Headers extracted from a raw message (or a raw header block).
#[derive(Debug, Clone, Default)]
pub struct ParsedHeaders {
    pub subject: String,
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    /// Only present in drafts (sent messages carry no Bcc header).
    pub bcc: Vec<Address>,
    pub date: Option<DateTime<Utc>>,
    pub message_id: Option<String>,
    pub is_multipart_mixed: bool,
    pub high_importance: bool,
    pub low_importance: bool,
    /// Newsletter, mailing list or automated mail (for the focused inbox).
    pub bulk: bool,
}

/// Parse a message. Every reader of mail goes through here and never asks
/// the library itself, which does whatever a message asks for: a single one
/// could hold up the program at every start. Messages attached to it are
/// files like any other.
fn parse_message(raw: &[u8]) -> Option<Message<'_>> {
    let parts = crate::mimeparts::take_apart(raw)?;
    if !parts.whole {
        tracing::warn!("a message has more parts or a longer header than are read");
    }
    Some(parts.message)
}

fn addr(a: &Addr<'_>) -> Option<Address> {
    let email = a.address.as_deref()?.to_string();
    Some(Address::new(a.name.as_deref().map(str::to_string), email))
}

fn addresses(v: Option<&mail_parser::Address<'_>>) -> Vec<Address> {
    match v {
        Some(list) => list.iter().filter_map(addr).collect(),
        None => Vec::new(),
    }
}

/// Parse a raw header block (or full message) with `mail-parser`, which
/// takes care of RFC 2047 encoded words and charsets.
pub fn parse_headers(raw: &[u8]) -> ParsedHeaders {
    let Some(msg) = MessageParser::default().parse_headers(crate::mimeparts::header(raw)) else {
        return ParsedHeaders::default();
    };
    let date = msg
        .date()
        .and_then(|d| Utc.timestamp_opt(d.to_timestamp(), 0).single());
    let is_multipart_mixed = msg
        .content_type()
        .map(|ct| ct.ctype().eq_ignore_ascii_case("multipart") && ct.subtype().is_some_and(|s| s.eq_ignore_ascii_case("mixed")))
        .unwrap_or(false);
    let high_importance = msg
        .header_raw("Importance")
        .map(|v| v.trim().eq_ignore_ascii_case("high"))
        .or_else(|| msg.header_raw("X-Priority").map(|v| v.trim().starts_with('1') || v.trim().starts_with('2')))
        .unwrap_or(false);
    let low_importance = msg
        .header_raw("Importance")
        .map(|v| v.trim().eq_ignore_ascii_case("low"))
        .or_else(|| msg.header_raw("X-Priority").map(|v| v.trim().starts_with('4') || v.trim().starts_with('5')))
        .unwrap_or(false);
    let bulk = msg.header_raw("List-Unsubscribe").is_some()
        || msg.header_raw("List-Id").is_some()
        || msg
            .header_raw("Precedence")
            .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "bulk" | "list" | "junk"))
        || msg.header_raw("Auto-Submitted").is_some_and(|v| !v.trim().eq_ignore_ascii_case("no"));
    ParsedHeaders {
        low_importance,
        bulk,
        subject: msg.subject().unwrap_or_default().to_string(),
        from: msg.from().and_then(|f| f.first()).and_then(addr),
        to: addresses(msg.to()),
        cc: addresses(msg.cc()),
        bcc: addresses(msg.bcc()),
        date,
        message_id: msg.message_id().map(|id| format!("<{id}>")),
        is_multipart_mixed,
        high_importance,
    }
}

/// A part of a message as it is stored (for re-creating the message).
#[derive(Debug, Clone)]
pub struct MimePart {
    pub name: String,
    pub content_type: String,
    pub data: Vec<u8>,
    pub inline: bool,
    pub content_id: Option<String>,
}

/// The pieces of a raw message for services that create messages from
/// fields rather than MIME (Microsoft Graph): HTML with its `cid:`
/// references kept, plain text and all attachments with their data.
#[derive(Debug, Clone, Default)]
pub struct MessageParts {
    pub headers: ParsedHeaders,
    pub reply_to: Vec<Address>,
    pub html: Option<String>,
    pub text: Option<String>,
    pub attachments: Vec<MimePart>,
}

pub fn message_parts(raw: &[u8]) -> MessageParts {
    let headers = parse_headers(raw);
    let Some(msg) = parse_message(raw) else {
        return MessageParts { headers, text: Some(String::from_utf8_lossy(raw).into_owned()), ..Default::default() };
    };
    let attachments = msg
        .attachments()
        .map(|part| MimePart {
            name: part.attachment_name().map(str::to_string).unwrap_or_else(|| ondura_i18n::tr!("Anhang")),
            content_type: part
                .content_type()
                .map(|ct| match ct.subtype() {
                    Some(sub) => format!("{}/{}", ct.ctype(), sub),
                    None => ct.ctype().to_string(),
                })
                .unwrap_or_else(|| "application/octet-stream".into()),
            data: part.contents().to_vec(),
            inline: part.content_disposition().is_some_and(|d| d.is_inline()),
            content_id: part.content_id().map(|c| c.trim_start_matches('<').trim_end_matches('>').to_string()),
        })
        .collect();
    MessageParts {
        reply_to: addresses(msg.reply_to()),
        html: msg.body_html(0).map(|s| s.into_owned()),
        text: msg.body_text(0).map(|s| s.into_owned()),
        attachments,
        headers,
    }
}

/// Parse a full raw message into a [`MessageBody`]. S/MIME messages are
/// decrypted and their signatures checked (see [`crate::smime`]).
pub fn parse_body(raw: &[u8]) -> MessageBody {
    if let Some(u) = crate::smime::unprotect(raw) {
        let mut body = parse_plain(&u.raw);
        // The signature itself is no attachment for the reader.
        body.attachments.retain(|a| !matches!(a.content_type.as_str(), "application/pkcs7-signature" | "application/x-pkcs7-signature"));
        body.security = Some(u.info);
        return body;
    }
    parse_plain(raw)
}

fn parse_plain(raw: &[u8]) -> MessageBody {
    let Some(msg) = parse_message(raw) else {
        return MessageBody { html: None, text: Some(String::from_utf8_lossy(raw).into_owned()), attachments: vec![], security: None };
    };
    let mut html = msg.body_html(0).map(|s| s.into_owned());
    let text = msg.body_text(0).map(|s| s.into_owned());
    let mut attachments: Vec<AttachmentInfo> = msg
        .attachments()
        .enumerate()
        .map(|(i, part)| AttachmentInfo {
            id: i.to_string(),
            name: part.attachment_name().map(str::to_string).unwrap_or_else(|| ondura_i18n::tr!("Anhang")),
            content_type: part
                .content_type()
                .map(|ct| match ct.subtype() {
                    Some(sub) => format!("{}/{}", ct.ctype(), sub),
                    None => ct.ctype().to_string(),
                })
                .unwrap_or_else(|| "application/octet-stream".into()),
            size: part.len() as u64,
            is_inline: part.content_disposition().is_some_and(|d| d.is_inline()),
            content_id: part.content_id().map(str::to_string),
        })
        .collect();

    // Embed images referenced as `cid:` so the sandboxed reading pane can
    // show them without access to the message.
    if let Some(h) = html.as_mut().filter(|h| h.contains("cid:")) {
        let mut images: HashMap<String, (usize, &str, &[u8])> = HashMap::new();
        for (i, part) in msg.attachments().enumerate() {
            let info = &attachments[i];
            let Some(cid) = info.content_id.as_deref().map(|c| c.trim_start_matches('<').trim_end_matches('>')).filter(|c| !c.is_empty()) else { continue };
            if info.content_type.starts_with("image/") && part.len() <= MAX_INLINE_IMAGE {
                images.entry(cid.to_string()).or_insert((i, &info.content_type, part.contents()));
            }
        }
        let (embedded, used) = embed_images(h, &images);
        *h = embedded;
        for i in used {
            attachments[i].is_inline = true;
        }
    }
    MessageBody { html, text, attachments, security: None }
}

/// HTML with the `cid:` addresses of `images` replaced by the images, and
/// which of them were used. A picture shown a thousand times would be a
/// thousand copies, so there is a limit for all of them together.
pub fn embed_images(html: &str, images: &HashMap<String, (usize, &str, &[u8])>) -> (String, HashSet<usize>) {
    let mut out = String::with_capacity(html.len());
    let mut used = HashSet::new();
    let mut room = MAX_EMBEDDED;
    let mut rest = html;
    while let Some(at) = rest.find("cid:") {
        let id_at = at + "cid:".len();
        let id = &rest[id_at..];
        let id = &id[..id.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '(' | ')' | '\\')).unwrap_or(id.len())];
        let image = images.get(id).or_else(|| images.get(&percent_decoded(id)));
        out.push_str(&rest[..at]);
        match image.filter(|(_, _, data)| data.len() / 3 * 4 + 100 <= room) {
            Some((i, content_type, data)) => {
                let uri = data_uri(content_type, data);
                room = room.saturating_sub(uri.len());
                out.push_str(&uri);
                used.insert(*i);
            }
            None => out.push_str(&rest[at..id_at + id.len()]),
        }
        rest = &rest[id_at + id.len()..];
    }
    out.push_str(rest);
    (out, used)
}

/// `%40` and the like in a `cid:` address (RFC 2392).
fn percent_decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (b[i], hex) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// All images put into the HTML of one message, as base64.
pub const MAX_EMBEDDED: usize = 60 * 1024 * 1024;

/// Inline images larger than this stay attachments.
pub const MAX_INLINE_IMAGE: usize = 5 * 1024 * 1024;

pub fn data_uri(content_type: &str, data: &[u8]) -> String {
    use base64::Engine;
    format!("data:{content_type};base64,{}", base64::engine::general_purpose::STANDARD.encode(data))
}

/// Raw bytes of attachment number `index` (as numbered by [`parse_body`]).
pub fn attachment_bytes(raw: &[u8], index: usize) -> Option<Vec<u8>> {
    let unprotected = crate::smime::unprotect(raw);
    let raw = unprotected.as_ref().map_or(raw, |u| u.raw.as_slice());
    let msg = parse_message(raw)?;
    msg.attachments().nth(index).map(|p| p.contents().to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_parts_keep_cid_and_attachments() {
        let raw = b"From: Anna <anna@example.com>\r\nTo: Bob <bob@example.com>\r\nReply-To: team@example.com\r\nSubject: Bild\r\n\
Date: Tue, 17 Nov 2026 10:00:00 +0100\r\nMessage-ID: <x1@example.com>\r\nMIME-Version: 1.0\r\n\
Content-Type: multipart/related; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n\
<p><img src=\"cid:logo@x\"></p>\r\n--b\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\n\
Content-Disposition: inline; filename=\"logo.png\"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0K\r\n--b--\r\n";
        let p = message_parts(raw);
        assert_eq!(p.headers.subject, "Bild");
        assert_eq!(p.headers.message_id.as_deref(), Some("<x1@example.com>"));
        assert_eq!(p.reply_to.first().map(|a| a.email.as_str()), Some("team@example.com"));
        assert!(p.html.as_deref().unwrap().contains("cid:logo@x"), "cid references stay for re-creating the message");
        assert_eq!(p.attachments.len(), 1);
        let a = &p.attachments[0];
        assert_eq!((a.name.as_str(), a.content_type.as_str(), a.inline), ("logo.png", "image/png", true));
        assert_eq!(a.content_id.as_deref(), Some("logo@x"));
        assert_eq!(a.data, b"\x89PNG\r\n");
    }

    const RAW: &[u8] = b"From: =?UTF-8?Q?J=C3=BCrgen_M=C3=BCller?= <juergen@example.com>\r\n\
To: Niklas <niklas@mirranet.de>\r\n\
Subject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe?= aus Saarbr\xc3\xbccken\r\n\
Date: Tue, 17 Nov 2026 10:00:00 +0100\r\n\
Message-ID: <abc@example.com>\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><head><style>p{color:red}</style></head><body><p>Hallo&nbsp;Niklas,</p><p>wie geht's?</p></body></html>\r\n";

    #[test]
    fn parses_encoded_headers() {
        let h = parse_headers(RAW);
        assert_eq!(h.subject, "Grüße aus Saarbrücken");
        let from = h.from.unwrap();
        assert_eq!(from.name.as_deref(), Some("Jürgen Müller"));
        assert_eq!(from.email, "juergen@example.com");
        assert_eq!(h.to.len(), 1);
        assert_eq!(h.message_id.as_deref(), Some("<abc@example.com>"));
        assert_eq!(h.date.unwrap().to_rfc3339(), "2026-11-17T09:00:00+00:00");
    }

    #[test]
    fn endless_nesting_does_not_end_the_program() {
        let mut raw = String::from("From: a@example.com\r\nSubject: deep\r\n");
        raw.push_str(&"Content-Type: message/rfc822\r\n\r\n".repeat(100_000));
        raw.push_str("Content-Type: text/plain\r\n\r\nhi\r\n");
        let _ = (parse_body(raw.as_bytes()), message_parts(raw.as_bytes()), attachment_bytes(raw.as_bytes(), 0));
        // An ordinary forwarded message stays an attachment one can open.
        let fwd = b"Subject: fwd\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: message/rfc822\r\n\r\nSubject: inner\r\n\r\nhi\r\n--b--\r\n";
        assert_eq!(attachment_bytes(fwd, 0).unwrap(), b"Subject: inner\r\n\r\nhi");
    }

    #[test]
    fn oversized_mail_is_read_as_far_as_it_goes() {
        let head = "From: a@example.com\r\nSubject: hi\r\n";
        let mixed = "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n\r\nHello\r\n";
        let part = "--b\r\nContent-Type: application/x; name=a\r\n\r\nx\r\n";
        let missing: String = (0..100_000).map(|i| format!("--b\r\nContent-Type: multipart/mixed; boundary=z{i}\r\n\r\nx\r\n")).collect();
        for raw in [
            format!("{head}{mixed}{}", part.repeat(200_000)),
            format!("{head}{mixed}{missing}"),
            format!("{head}To: {}x@example.com\r\n{mixed}", "g:a@b.c;, ".repeat(1_000_000)),
            format!("{head}Content-Type: text/plain{}\r\n\r\nHello", (0..200_000).map(|i| format!("; a{i}*0=b")).collect::<String>()),
        ] {
            let t = std::time::Instant::now();
            let h = parse_headers(raw.as_bytes());
            let body = parse_body(raw.as_bytes());
            assert_eq!((h.subject.as_str(), h.from.unwrap().email.as_str()), ("hi", "a@example.com"));
            assert!(body.attachments.len() <= 10_000 && t.elapsed().as_secs() < 20, "{} {:?}", body.attachments.len(), t.elapsed());
        }
        assert_eq!(make_preview(&format!(" {} b", "ä".repeat(1_000))), "ä".repeat(PREVIEW_LEN));
        assert_eq!(make_preview(&" a\n b ".repeat(200)).len(), PREVIEW_LEN);
    }

    #[test]
    fn embedded_images_have_a_limit() {
        let image = vec![b'x'; 3 * 1024 * 1024];
        let images: HashMap<String, (usize, &str, &[u8])> = [("a@x".to_string(), (4, "image/png", &image[..]))].into();
        let (html, used) = embed_images(&"<img src=\"cid:a%40x\">".repeat(5_000), &images);
        assert_eq!(used, HashSet::from([4]));
        assert!(html.len() < MAX_EMBEDDED + 200_000 && html.contains("cid:a%40x"));
        // Only the whole name counts, and an unknown one stays.
        let small: HashMap<String, (usize, &str, &[u8])> = [("a".to_string(), (0, "image/png", &b"abc"[..])), ("ab".to_string(), (1, "image/gif", &b"abc"[..]))].into();
        assert_eq!(embed_images("<img src=cid:ab><i style='background:url(cid:a)'>cid:abc", &small).0, "<img src=data:image/gif;base64,YWJj><i style='background:url(data:image/png;base64,YWJj)'>cid:abc");
    }

    #[test]
    fn inlines_cid_images() {
        let raw = b"From: a@b.c\r\nSubject: x\r\nMIME-Version: 1.0\r\n\
Content-Type: multipart/related; boundary=\"B\"\r\n\r\n\
--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p><img src=\"cid:logo@x\"></p>\r\n\
--B\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n\
--B--\r\n";
        let body = parse_body(raw);
        let html = body.html.unwrap();
        assert!(html.contains("data:image/png;base64,iVBORw0KGgo="), "{html}");
        assert!(body.attachments[0].is_inline);
    }

    #[test]
    fn builds_preview_from_html() {
        let body = parse_body(RAW);
        let p = preview_from_body(&body);
        assert_eq!(p, "Hallo Niklas, wie geht's?");
    }
}
