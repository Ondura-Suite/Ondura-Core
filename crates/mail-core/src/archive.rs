//! The mailbox archive format shared with Ondura Server's web app
//! (`GET /mail/api/mailbox/export`): a ZIP file with one folder per mail
//! folder, one untouched `.eml` per message and `ondura-mailbox.json` with
//! arrival times, flags, categories and folder roles. Plus readers for what
//! other programs write: `.mbox` files and their flag headers.

use std::io::BufRead;

use chrono::{DateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};

use crate::model::FolderRole;

/// Name of the manifest entry.
pub const MANIFEST: &str = "ondura-mailbox.json";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Manifest {
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub mailbox: String,
    #[serde(default)]
    pub exported: i64,
    #[serde(default)]
    pub folders: Vec<ManifestFolder>,
    #[serde(default)]
    pub messages: Vec<ManifestMessage>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ManifestFolder {
    pub path: String,
    #[serde(default)]
    pub role: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ManifestMessage {
    pub file: String,
    #[serde(default)]
    pub received: Option<i64>,
    #[serde(default)]
    pub flags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub categories: Vec<String>,
}

/// The server's role name of a folder role (and the folder's name in an
/// archive, so that every export names them alike).
pub fn role_name(role: FolderRole) -> Option<(&'static str, &'static str)> {
    Some(match role {
        FolderRole::Inbox => ("inbox", "Inbox"),
        FolderRole::Drafts => ("drafts", "Drafts"),
        FolderRole::Sent => ("sentitems", "Sent Items"),
        FolderRole::Trash => ("deleteditems", "Deleted Items"),
        FolderRole::Junk => ("junkemail", "Junk Email"),
        FolderRole::Archive => ("archive", "Archive"),
        FolderRole::Other => return None,
    })
}

/// The folder role of a role name from an archive.
pub fn role_of(name: &str) -> Option<FolderRole> {
    Some(match name {
        "inbox" => FolderRole::Inbox,
        "drafts" => FolderRole::Drafts,
        "sentitems" => FolderRole::Sent,
        "deleteditems" => FolderRole::Trash,
        "junkemail" => FolderRole::Junk,
        "archive" => FolderRole::Archive,
        _ => return None,
    })
}

/// The role a top-level folder of another program's archive most likely has.
pub fn guess_role(name: &str) -> Option<FolderRole> {
    let n = name.trim().to_lowercase();
    let n = n.trim_start_matches("[gmail]/").trim_start_matches("inbox.");
    Some(match n {
        "inbox" | "posteingang" => FolderRole::Inbox,
        "drafts" | "draft" | "entwürfe" | "entwurf" => FolderRole::Drafts,
        "sent" | "sent items" | "sent messages" | "sent mail" | "gesendet" | "gesendete elemente" | "gesendete objekte" => FolderRole::Sent,
        "trash" | "deleted" | "deleted items" | "deleted messages" | "bin" | "papierkorb" | "gelöschte elemente" | "gelöschte objekte" => FolderRole::Trash,
        "junk" | "junk email" | "junk e-mail" | "spam" => FolderRole::Junk,
        "archive" | "archiv" => FolderRole::Archive,
        _ => return None,
    })
}

/// One folder name as a path segment, written as Ondura Server does: `/`
/// and `%` escaped, and what the program that unpacks the archive could take
/// for another place than the folder it unpacks to (`..`, a backslash, a
/// drive's colon).
pub fn seg_encode(name: &str) -> String {
    let dots = matches!(name, "." | "..");
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if c.is_ascii_control() || "%/\\:".contains(c) || (dots && c == '.') {
            out.push_str(&format!("%{:02X}", c as u32));
        } else {
            out.push(c);
        }
    }
    out
}

/// The folder name of a path segment. Only the characters `seg_encode`
/// escapes are read back; another program's `%41` stays as it is.
pub fn seg_decode(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    let mut rest = seg;
    while let Some(at) = rest.find('%') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let c = rest.get(..2).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit())).and_then(|h| u8::from_str_radix(h, 16).ok()).map(char::from).filter(|c| c.is_ascii_control() || "%/\\:.".contains(*c));
        match c {
            Some(c) => {
                out.push(c);
                rest = &rest[2..];
            }
            None => out.push('%'),
        }
    }
    out.push_str(rest);
    out
}

/// A file name part made from a subject.
pub fn file_stem(subject: &str) -> String {
    let s: String = subject.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
    s.trim_end_matches(['.', ' ']).to_string()
}

/// Read/flag state as flag names of the manifest.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Flags {
    pub read: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
}

impl Flags {
    pub fn names(self) -> Vec<String> {
        [(self.read, "seen"), (self.flagged, "flagged"), (self.answered, "answered"), (self.draft, "draft")].iter().filter(|(on, _)| *on).map(|(_, n)| n.to_string()).collect()
    }

    pub fn from_names(names: &[String]) -> Self {
        let has = |n: &str| names.iter().any(|x| x.trim_start_matches('\\').eq_ignore_ascii_case(n));
        Flags { read: has("seen"), flagged: has("flagged"), answered: has("answered"), draft: has("draft") }
    }
}

fn header_block(raw: &[u8]) -> &[u8] {
    let end = raw.windows(4).position(|w| w == b"\r\n\r\n").or_else(|| raw.windows(2).position(|w| w == b"\n\n")).unwrap_or(raw.len().min(64 * 1024));
    &raw[..end]
}

fn header_value(head: &[u8], field: &str) -> Option<String> {
    let text = String::from_utf8_lossy(head);
    let mut lines = text.split('\n').map(|l| l.trim_end_matches('\r')).peekable();
    while let Some(line) = lines.next() {
        if line.starts_with([' ', '\t']) {
            continue;
        }
        let Some((k, v)) = line.split_once(':') else { continue };
        if !k.eq_ignore_ascii_case(field) {
            continue;
        }
        let mut v = v.trim().to_string();
        while let Some(next) = lines.peek().filter(|l| l.starts_with([' ', '\t'])) {
            v.push(' ');
            v.push_str(next.trim());
            lines.next();
        }
        return Some(v);
    }
    None
}

/// Flags another program wrote into the message (mbox `Status:` /
/// `X-Status:`, Thunderbird's `X-Mozilla-Status`).
pub fn flags_from_headers(raw: &[u8]) -> Flags {
    let head = header_block(raw);
    let mut f = Flags::default();
    if header_value(head, "Status").is_some_and(|s| s.contains('R')) {
        f.read = true;
    }
    if let Some(s) = header_value(head, "X-Status") {
        f.answered |= s.contains('A');
        f.flagged |= s.contains('F');
        f.draft |= s.contains('T');
    }
    if let Some(v) = header_value(head, "X-Mozilla-Status").and_then(|s| u32::from_str_radix(s.trim(), 16).ok()) {
        f.read |= v & 0x0001 != 0;
        f.answered |= v & 0x0002 != 0;
        f.flagged |= v & 0x0004 != 0;
    }
    f
}

/// The time on an mbox `From ` line (`From a@b Tue Mar  3 09:00:00 2020`).
pub fn from_line_time(line: &str) -> Option<DateTime<Utc>> {
    const MON: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let words: Vec<&str> = line.split_whitespace().collect();
    for i in 0..words.len() {
        let Some(m) = MON.iter().position(|m| words[i].eq_ignore_ascii_case(m)) else { continue };
        let (Some(day), Some(time)) = (words.get(i + 1).and_then(|d| d.parse::<u32>().ok()), words.get(i + 2)) else { continue };
        let year = words[i + 3..].iter().find_map(|w| w.parse::<i32>().ok().filter(|y| *y > 1900));
        let hms: Vec<u32> = time.split(':').filter_map(|x| x.parse().ok()).collect();
        if let (Some(year), [h, mi, rest @ ..]) = (year, hms.as_slice()) {
            return Utc.with_ymd_and_hms(year, m as u32 + 1, day, *h, *mi, rest.first().copied().unwrap_or(0)).single();
        }
    }
    None
}

/// Reads the messages of an mbox file one at a time (mboxrd: `>From `
/// lines lose one `>`). Yields the message and the time of its `From ` line.
pub struct MboxReader<R> {
    input: R,
    next_from: Option<String>,
    done: bool,
}

impl<R: BufRead> MboxReader<R> {
    pub fn new(input: R) -> Self {
        MboxReader { input, next_from: None, done: false }
    }
}

fn is_from(line: &[u8]) -> bool {
    line.starts_with(b"From ")
}

impl<R: BufRead> Iterator for MboxReader<R> {
    type Item = std::io::Result<(Vec<u8>, Option<DateTime<Utc>>)>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        let mut line = Vec::new();
        // The first `From ` line (skip anything before it).
        while self.next_from.is_none() {
            line.clear();
            match self.input.read_until(b'\n', &mut line) {
                Ok(0) => {
                    self.done = true;
                    return None;
                }
                Ok(_) if is_from(&line) => self.next_from = Some(String::from_utf8_lossy(&line).into_owned()),
                Ok(_) => {}
                Err(e) => return Some(Err(e)),
            }
        }
        let from = self.next_from.take().unwrap_or_default();
        let mut msg = Vec::new();
        loop {
            line.clear();
            match self.input.read_until(b'\n', &mut line) {
                Ok(0) => {
                    self.done = true;
                    break;
                }
                Ok(_) if is_from(&line) => {
                    self.next_from = Some(String::from_utf8_lossy(&line).into_owned());
                    break;
                }
                Ok(_) => {
                    let quoted = line.iter().take_while(|b| **b == b'>').count();
                    if quoted > 0 && is_from(&line[quoted..]) {
                        msg.extend_from_slice(&line[1..]);
                    } else {
                        msg.extend_from_slice(&line);
                    }
                }
                Err(e) => return Some(Err(e)),
            }
        }
        // The blank line that separates messages.
        if msg.ends_with(b"\n") {
            msg.pop();
            if msg.ends_with(b"\r") {
                msg.pop();
            }
        }
        Some(Ok((msg, from_line_time(&from))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mbox_messages_dates_and_quoting() {
        let mbox = b"From x@y Tue Mar  3 09:00:00 2020\nSubject: a\nStatus: RO\n\nZeile\n>From Bern\n\nFrom x@y Wed Mar 4 10:30:00 +0000 2020\nSubject: b\n\nZwei\n";
        let msgs: Vec<_> = MboxReader::new(&mbox[..]).map(Result::unwrap).collect();
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].0, b"Subject: a\nStatus: RO\n\nZeile\nFrom Bern\n".to_vec());
        assert_eq!(msgs[0].1.unwrap().timestamp(), 1_583_226_000);
        assert_eq!(msgs[1].1.unwrap().timestamp(), 1_583_317_800);
        assert!(flags_from_headers(&msgs[0].0).read);
    }

    #[test]
    fn flags_and_names() {
        let f = Flags { read: true, flagged: true, ..Default::default() };
        assert_eq!(Flags::from_names(&f.names()), f);
        assert_eq!(flags_from_headers(b"X-Mozilla-Status: 0005\n\n"), Flags { read: true, flagged: true, ..Default::default() });
        assert_eq!(guess_role("Gesendete Elemente"), Some(FolderRole::Sent));
        for name in ["a/b%c", "50%2F", "..", ".", "C:\\Temp", "Tab\there", "100 %", "ä%", "%25", "a..b"] {
            assert_eq!(seg_decode(&seg_encode(name)), name);
        }
        assert_eq!(seg_encode("a/b%c"), "a%2Fb%25c");
        assert_eq!(seg_encode(".."), "%2E%2E");
        assert_eq!(seg_encode("C:\\Temp"), "C%3A%5CTemp");
        assert_eq!(seg_encode("a..b"), "a..b");
        assert_eq!(seg_decode("a%2fb"), "a/b");
        // Names another program wrote, and cut ones.
        assert_eq!(seg_decode("%41 %zz %ä %2"), "%41 %zz %ä %2");
        assert_eq!(file_stem("Re: a/b?"), "Re a b");
    }
}
