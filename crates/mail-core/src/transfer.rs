//! Exporting a whole account to a mailbox archive and importing archives
//! (or `.mbox` / `.eml` files of other programs) into an account. Works for
//! every account type: messages are listed and fetched through the account's
//! [`MailProvider`] and stored with
//! [`import_message_with`](MailProvider::import_message_with), which keeps
//! arrival times and flags where the protocol allows it (IMAP, Ondura,
//! Exchange).

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use chrono::{DateTime, Datelike, TimeZone, Timelike, Utc};
use serde::Serialize;
use tracing::warn;

use crate::archive::{self, Flags, Manifest, ManifestFolder, ManifestMessage, MANIFEST};
use crate::model::FolderRole;
use crate::provider::{ImportMeta, MailProvider, RemoteFolder, RemoteMessage};
use crate::sync::{SyncEngine, SyncEvent};
use crate::{Error, Result};

/// Set to stop the running export or import.
static CANCEL: AtomicBool = AtomicBool::new(false);

/// What an export or import did.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferSummary {
    pub done: u64,
    pub skipped: u64,
    pub failed: u64,
}

fn cancelled() -> Error {
    Error::Other(ondura_i18n::tr!("Abgebrochen").to_string())
}

fn check() -> Result<()> {
    if CANCEL.load(Ordering::Relaxed) { Err(cancelled()) } else { Ok(()) }
}

fn io(e: impl std::fmt::Display) -> Error {
    Error::Other(e.to_string())
}

/// Every message of a folder, by paging "older" until nothing new comes.
async fn all_messages(p: &dyn MailProvider, f: &RemoteFolder) -> Result<Vec<RemoteMessage>> {
    let mut known = HashSet::new();
    let mut out = Vec::new();
    let mut oldest: Option<DateTime<Utc>> = None;
    loop {
        check()?;
        let batch = p.fetch_older(f, &known, oldest, 500).await?;
        let mut new = 0;
        for m in batch {
            if known.insert(m.remote_id.clone()) {
                oldest = Some(oldest.map_or(m.date, |o| o.min(m.date)));
                out.push(m);
                new += 1;
            }
        }
        if new == 0 {
            return Ok(out);
        }
    }
}

fn norm_id(id: &str) -> String {
    format!("id:{}", id.trim().trim_matches(['<', '>']).to_lowercase())
}

/// What identifies a message that has no Message-ID (cron mail, some
/// notifications and drafts): subject, sender and time to the second.
fn fingerprint(subject: &str, from: Option<&str>, at: i64) -> String {
    let subject = subject.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    format!("fp:{subject}\u{1}{}\u{1}{at}", from.unwrap_or_default().to_lowercase())
}

/// The keys under which a message in the target folder is known.
fn remote_keys(m: &RemoteMessage) -> Vec<String> {
    let mut keys = vec![fingerprint(&m.subject, m.from.as_ref().map(|a| a.email.as_str()), m.date.timestamp())];
    keys.extend(m.internet_message_id.as_deref().map(norm_id));
    keys
}

/// What an entry of an archive may always unpack to, and how many times its
/// packed size beyond that. Mail hardly packs better than 20 to 1.
const UNPACKED: u64 = 256 << 20;
const PACKED: u64 = 50;

/// One entry of an archive. What size it states isn't trusted, and what
/// unpacks to far more than mail can is refused.
fn unpack(zip: &mut zip::ZipArchive<std::fs::File>, i: usize) -> Result<Vec<u8>> {
    let e = zip.by_index(i).map_err(io)?;
    let most = e.compressed_size().saturating_mul(PACKED).max(UNPACKED);
    let mut v = Vec::new();
    e.take(most.saturating_add(1)).read_to_end(&mut v).map_err(io)?;
    if v.len() as u64 > most {
        return Err(Error::Other("an entry of the archive unpacks to too much".into()));
    }
    Ok(v)
}

/// Archive paths of the account's folders. Folders with a role go to the
/// top level under the role's name (Gmail keeps them below "[Gmail]").
fn folder_paths(folders: &[RemoteFolder]) -> Vec<(RemoteFolder, String)> {
    let by_id: HashMap<&str, &RemoteFolder> = folders.iter().map(|f| (f.remote_id.as_str(), f)).collect();
    let mut out: Vec<(RemoteFolder, String)> = folders
        .iter()
        .map(|f| {
            let mut segs = Vec::new();
            let mut cur = Some(f);
            let mut guard = 0;
            while let Some(c) = cur {
                if let Some((_, name)) = archive::role_name(c.role) {
                    segs.push(name.to_string());
                    break;
                }
                segs.push(archive::seg_encode(&c.name));
                cur = c.parent_remote_id.as_deref().and_then(|p| by_id.get(p).copied());
                guard += 1;
                if guard > 64 {
                    break;
                }
            }
            segs.reverse();
            (f.clone(), segs.join("/"))
        })
        .collect();
    out.sort_by_key(|(_, p)| p.to_lowercase());
    out
}

fn zip_time(d: DateTime<Utc>) -> zip::DateTime {
    zip::DateTime::from_date_and_time(d.year().clamp(1980, 2107) as u16, d.month() as u8, d.day() as u8, d.hour() as u8, d.minute() as u8, d.second() as u8).unwrap_or_default()
}

/// The account's folders, created where an import needs them.
struct Targets {
    folders: Vec<RemoteFolder>,
    by_path: HashMap<String, String>,
    known: HashMap<String, HashSet<String>>,
}

impl Targets {
    fn find(&self, parent: Option<&str>, name: &str) -> Option<String> {
        self.folders.iter().find(|f| f.parent_remote_id.as_deref() == parent && f.name.eq_ignore_ascii_case(name)).map(|f| f.remote_id.clone())
    }

    fn by_role(&self, role: FolderRole) -> Option<String> {
        self.folders.iter().find(|f| f.role == role).map(|f| f.remote_id.clone())
    }

    /// The folder for a path of names; `roles[i]` is the role the archive
    /// gave the i-th folder.
    async fn resolve(&mut self, p: &dyn MailProvider, path: &[String], roles: &[Option<FolderRole>]) -> Result<String> {
        let key = path.join("\u{1}");
        if let Some(id) = self.by_path.get(&key) {
            return Ok(id.clone());
        }
        let mut parent: Option<String> = None;
        for (i, name) in path.iter().enumerate() {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            let role = roles.get(i).copied().flatten().or_else(|| if i == 0 { archive::guess_role(name) } else { None });
            if let Some(id) = role.and_then(|r| self.by_role(r)) {
                parent = Some(id);
                continue;
            }
            if let Some(id) = self.find(parent.as_deref(), name) {
                parent = Some(id);
                continue;
            }
            p.create_folder(parent.as_deref(), name).await?;
            self.folders = p.list_folders().await?;
            parent = Some(self.find(parent.as_deref(), name).ok_or_else(|| Error::NotFound(name.to_string()))?);
        }
        let id = match parent {
            Some(id) => id,
            None => self.by_role(FolderRole::Inbox).ok_or_else(|| Error::NotFound("Inbox".into()))?,
        };
        self.by_path.insert(key, id.clone());
        Ok(id)
    }

    async fn known(&mut self, p: &dyn MailProvider, folder: &str) -> Result<&mut HashSet<String>> {
        if !self.known.contains_key(folder) {
            let f = self.folders.iter().find(|f| f.remote_id == folder).cloned().ok_or_else(|| Error::NotFound(folder.to_string()))?;
            let ids = all_messages(p, &f).await?.iter().flat_map(remote_keys).collect();
            self.known.insert(folder.to_string(), ids);
        }
        Ok(self.known.get_mut(folder).expect("inserted"))
    }
}

/// One message to import.
struct Incoming {
    path: Vec<String>,
    roles: Vec<Option<FolderRole>>,
    raw: Vec<u8>,
    received: Option<DateTime<Utc>>,
    /// `None`: read from the message's headers.
    flags: Option<Flags>,
    categories: Vec<String>,
}

impl SyncEngine {
    /// Stops a running [`export_mailbox`](Self::export_mailbox) or
    /// [`import_mailbox`](Self::import_mailbox).
    pub fn cancel_transfer(&self) {
        CANCEL.store(true, Ordering::Relaxed);
    }

    fn progress(&self, account_id: &str, s: &TransferSummary, total: u64, folder: &str) {
        self.emit(SyncEvent::Transfer { account_id: account_id.into(), done: s.done, skipped: s.skipped, total, folder: folder.to_string() });
    }

    /// Writes every message of the account to a mailbox archive (ZIP) at `path`.
    pub async fn export_mailbox(&self, account_id: &str, path: &Path) -> Result<TransferSummary> {
        CANCEL.store(false, Ordering::Relaxed);
        let p = self.provider(account_id)?;
        let folders = folder_paths(&p.list_folders().await?);
        let total: u64 = folders.iter().map(|(f, _)| f.total_count as u64).sum();
        let tmp = path.with_extension("zip.part");
        let file = std::fs::File::create(&tmp).map_err(io)?;
        let result = self.write_export(account_id, &*p, &folders, total, file).await;
        match result {
            Ok((summary, mut zip, manifest)) => {
                let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).last_modified_time(zip_time(Utc::now()));
                zip.start_file(MANIFEST, opts).map_err(io)?;
                zip.write_all(&serde_json::to_vec_pretty(&manifest)?).map_err(io)?;
                zip.finish().map_err(io)?;
                std::fs::rename(&tmp, path).map_err(io)?;
                Ok(summary)
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                Err(e)
            }
        }
    }

    async fn write_export(
        &self,
        account_id: &str,
        p: &dyn MailProvider,
        folders: &[(RemoteFolder, String)],
        total: u64,
        file: std::fs::File,
    ) -> Result<(TransferSummary, zip::ZipWriter<std::fs::File>, Manifest)> {
        let mut zip = zip::ZipWriter::new(file);
        let account = self.store().get_account(account_id).map(|a| a.email).unwrap_or_default();
        let mut manifest = Manifest { format: "ondura-mailbox".into(), version: 1, mailbox: account, exported: Utc::now().timestamp(), ..Default::default() };
        let mut s = TransferSummary::default();
        let mut seen_paths = HashSet::new();
        for (folder, path) in folders {
            // Two folders on one path (say two with the Sent role): the
            // second gets a number instead of being left out.
            let mut path = path.clone();
            let base = path.clone();
            let mut k = 2;
            while !seen_paths.insert(path.to_lowercase()) {
                path = format!("{base} ({k})");
                k += 1;
            }
            let path = &path;
            let role = archive::role_name(folder.role).filter(|_| k == 2).map(|(r, _)| r.to_string());
            manifest.folders.push(ManifestFolder { path: path.clone(), role });
            let dir = zip::write::SimpleFileOptions::default().last_modified_time(zip_time(Utc::now()));
            zip.add_directory(format!("{path}/"), dir).map_err(io)?;
            if !folder.selectable {
                continue;
            }
            self.progress(account_id, &s, total, &folder.name);
            let mut msgs = all_messages(p, folder).await?;
            msgs.sort_by_key(|m| m.date);
            let mut names = HashSet::new();
            let mut n = 0usize;
            for chunk in msgs.chunks(25) {
                check()?;
                let ids: Vec<String> = chunk.iter().map(|m| m.remote_id.clone()).collect();
                let mut bodies: HashMap<String, Option<Vec<u8>>> = match p.fetch_bodies(&folder.remote_id, &ids).await {
                    Ok(b) => b.into_iter().map(|(id, b)| (id, b.raw)).collect(),
                    Err(e) => {
                        warn!(error = %e, "export: fetching bodies one by one");
                        HashMap::new()
                    }
                };
                for m in chunk {
                    let raw = match bodies.remove(&m.remote_id).flatten() {
                        Some(r) => r,
                        None => match p.fetch_raw(&folder.remote_id, &m.remote_id).await {
                            Ok(r) => r,
                            Err(e) => {
                                warn!(error = %e, "export: message skipped");
                                s.failed += 1;
                                continue;
                            }
                        },
                    };
                    n += 1;
                    let stem = archive::file_stem(&m.subject);
                    let mut name = if stem.is_empty() { format!("{path}/{n:06}.eml") } else { format!("{path}/{n:06} {stem}.eml") };
                    if !names.insert(name.to_lowercase()) {
                        name = format!("{path}/{n:06}-{}.eml", names.len());
                    }
                    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).last_modified_time(zip_time(m.date)).large_file(raw.len() as u64 >= u32::MAX as u64);
                    zip.start_file(name.as_str(), opts).map_err(io)?;
                    zip.write_all(&raw).map_err(io)?;
                    let flags = Flags { read: m.is_read, flagged: m.is_flagged, ..Default::default() };
                    manifest.messages.push(ManifestMessage { file: name, received: Some(m.date.timestamp()), flags: flags.names(), categories: m.categories.clone().unwrap_or_default() });
                    s.done += 1;
                }
                self.progress(account_id, &s, total, &folder.name);
            }
        }
        Ok((s, zip, manifest))
    }

    /// Imports mailbox archives (ZIP from Ondura or of `.eml`/`.mbox` files),
    /// `.mbox` files and `.eml` files into the account. Messages whose
    /// Message-ID is already in the target folder are skipped.
    pub async fn import_mailbox(&self, account_id: &str, files: &[PathBuf]) -> Result<TransferSummary> {
        CANCEL.store(false, Ordering::Relaxed);
        let p = self.provider(account_id)?;
        let mut t = Targets { folders: p.list_folders().await?, by_path: HashMap::new(), known: HashMap::new() };
        let mut s = TransferSummary::default();
        let result = self.import_files(account_id, &*p, &mut t, &mut s, files).await;
        if let Err(e) = self.refresh_folders(account_id).await {
            warn!(error = %e, "folders after import");
        }
        if let Err(e) = self.sync_account(account_id).await {
            warn!(error = %e, "sync after import");
        }
        result.map(|_| s)
    }

    async fn import_files(&self, account_id: &str, p: &dyn MailProvider, t: &mut Targets, s: &mut TransferSummary, files: &[PathBuf]) -> Result<()> {
        for file in files {
            check()?;
            let label = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let lower = label.to_lowercase();
            let mut head = [0u8; 4];
            let is_zip = std::fs::File::open(file).and_then(|mut f| f.read_exact(&mut head)).is_ok() && head[..2] == *b"PK";
            if is_zip {
                self.import_zip(account_id, p, t, s, file).await?;
            } else if lower.ends_with(".eml") {
                let raw = std::fs::read(file).map_err(io)?;
                self.put(account_id, p, t, s, &label, Incoming { path: vec![], roles: vec![], raw, received: None, flags: None, categories: vec![] }).await?;
            } else {
                // mbox (also without extension, as Thunderbird keeps them).
                let name = label.trim_end_matches(".mbox").trim_end_matches(".mbx").to_string();
                let reader = archive::MboxReader::new(std::io::BufReader::new(std::fs::File::open(file).map_err(io)?));
                for m in reader {
                    check()?;
                    let (raw, received) = m.map_err(io)?;
                    self.put(account_id, p, t, s, &name, Incoming { path: vec![name.clone()], roles: vec![], raw, received, flags: None, categories: vec![] }).await?;
                }
            }
        }
        Ok(())
    }

    async fn import_zip(&self, account_id: &str, p: &dyn MailProvider, t: &mut Targets, s: &mut TransferSummary, file: &Path) -> Result<()> {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(file).map_err(io)?).map_err(io)?;
        let names: Vec<String> = (0..zip.len()).map(|i| zip.name_for_index(i).unwrap_or_default().to_string()).collect();
        let mut manifest = Manifest::default();
        let mut prefix = String::new();
        if let Some(i) = names.iter().position(|n| n == MANIFEST || n.ends_with(&format!("/{MANIFEST}"))) {
            manifest = serde_json::from_slice(&unpack(&mut zip, i)?).unwrap_or_default();
            prefix = names[i][..names[i].len() - MANIFEST.len()].to_string();
        }
        let roles: HashMap<String, FolderRole> = manifest.folders.iter().filter_map(|f| Some((f.path.clone(), archive::role_of(f.role.as_deref()?)?))).collect();
        let meta: HashMap<String, ManifestMessage> = manifest.messages.iter().map(|m| (m.file.clone(), m.clone())).collect();
        let dest = |dir: &str| -> (Vec<String>, Vec<Option<FolderRole>>) {
            let segs: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
            (segs.iter().map(|s| archive::seg_decode(s)).collect(), (0..segs.len()).map(|i| roles.get(&segs[..=i].join("/")).copied()).collect())
        };
        // Folders first, so empty ones come along too.
        for f in &manifest.folders {
            // No empty Outbox on servers that have none (it's created when
            // it holds messages).
            if f.role.as_deref() == Some("outbox") || f.path.eq_ignore_ascii_case("outbox") {
                continue;
            }
            let (path, r) = dest(&f.path);
            t.resolve(p, &path, &r).await?;
        }
        for (i, full) in names.iter().enumerate() {
            check()?;
            let rel = full.strip_prefix(prefix.as_str()).unwrap_or(full);
            let lower = rel.to_lowercase();
            if lower.ends_with('/') || lower.starts_with("__macosx/") {
                continue;
            }
            let dir = rel.rfind('/').map(|k| &rel[..k]).unwrap_or("");
            if lower.ends_with(".eml") {
                let raw = match unpack(&mut zip, i) {
                    Ok(raw) => raw,
                    Err(e) => {
                        warn!(error = %e, "import: message skipped");
                        s.failed += 1;
                        continue;
                    }
                };
                let (path, r) = dest(dir);
                let m = meta.get(rel);
                let inc = Incoming {
                    path,
                    roles: r,
                    raw,
                    received: m.and_then(|m| m.received).and_then(|t| Utc.timestamp_opt(t, 0).single()),
                    flags: m.map(|m| Flags::from_names(&m.flags)),
                    categories: m.map(|m| m.categories.clone()).unwrap_or_default(),
                };
                self.put(account_id, p, t, s, dir, inc).await?;
            } else if lower.ends_with(".mbox") || lower.ends_with(".mbx") || (lower.ends_with("/mbox") && dir.to_lowercase().ends_with(".mbox")) {
                let folder = if lower.ends_with("/mbox") { dir[..dir.len() - 5].to_string() } else { rel[..rel.rfind('.').unwrap_or(rel.len())].to_string() };
                let data = unpack(&mut zip, i)?;
                let (path, r) = dest(&folder);
                for m in archive::MboxReader::new(std::io::Cursor::new(data)) {
                    check()?;
                    let (raw, received) = m.map_err(io)?;
                    self.put(account_id, p, t, s, &folder, Incoming { path: path.clone(), roles: r.clone(), raw, received, flags: None, categories: vec![] }).await?;
                }
            }
        }
        Ok(())
    }

    async fn put(&self, account_id: &str, p: &dyn MailProvider, t: &mut Targets, s: &mut TransferSummary, label: &str, m: Incoming) -> Result<()> {
        if m.raw.iter().all(u8::is_ascii_whitespace) {
            return Ok(());
        }
        let folder = t.resolve(p, &m.path, &m.roles).await?;
        // Known by Message-ID, or without one by subject, sender and time
        // (the target lists either the Date header or the arrival time).
        let h = crate::preview::parse_headers(&m.raw);
        let from = h.from.as_ref().map(|a| a.email.as_str());
        let mut keys: Vec<String> = h.message_id.as_deref().map(norm_id).into_iter().collect();
        if keys.is_empty() {
            keys.extend([h.date, m.received].into_iter().flatten().map(|d| fingerprint(&h.subject, from, d.timestamp())));
        }
        let known = t.known(p, &folder).await?;
        if keys.iter().any(|k| known.contains(k)) {
            s.skipped += 1;
        } else {
            let flags = m.flags.unwrap_or_else(|| archive::flags_from_headers(&m.raw));
            let meta = ImportMeta { read: flags.read, flagged: flags.flagged, answered: flags.answered, draft: flags.draft, received: m.received, categories: m.categories };
            match p.import_message_with(&folder, &m.raw, &meta).await {
                Ok(()) => {
                    s.done += 1;
                    t.known(p, &folder).await?.extend(keys);
                }
                Err(e @ (Error::Network(_) | Error::Auth(_))) => return Err(e),
                Err(e) => {
                    warn!(error = %e, "import: message not stored");
                    s.failed += 1;
                }
            }
        }
        if (s.done + s.skipped + s.failed).is_multiple_of(10) {
            self.progress(account_id, s, 0, label);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rf(id: &str, name: &str, parent: Option<&str>, role: FolderRole) -> RemoteFolder {
        RemoteFolder { remote_id: id.into(), name: name.into(), parent_remote_id: parent.map(Into::into), role, unread_count: 0, total_count: 0, selectable: true }
    }

    #[test]
    fn archives_dont_fill_the_memory() {
        let dir = std::env::temp_dir().join(format!("ondura-unpack-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.zip");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        w.start_file("a.eml", opts).unwrap();
        w.write_all(b"Subject: a\r\n\r\nHallo\r\n").unwrap();
        w.start_file("b.eml", opts).unwrap();
        let zeros = vec![0u8; 1 << 20];
        for _ in 0..(UNPACKED >> 20) + 1 {
            w.write_all(&zeros).unwrap();
        }
        w.finish().unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        assert_eq!(unpack(&mut z, 0).unwrap(), b"Subject: a\r\n\r\nHallo\r\n");
        assert!(unpack(&mut z, 1).is_err());
        // An entry that states an enormous size.
        let mut raw = std::fs::read(&path).unwrap();
        let at = raw.windows(4).position(|w| w == b"PK\x01\x02").unwrap();
        raw[at + 24..at + 28].copy_from_slice(&0xffff_fffe_u32.to_le_bytes());
        std::fs::write(&path, raw).unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        assert!(unpack(&mut z, 0).is_ok_and(|v| v.len() < 100));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn role_folders_go_to_the_top() {
        let f = vec![
            rf("INBOX", "Posteingang", None, FolderRole::Inbox),
            rf("INBOX/a", "Projekte/2020", Some("INBOX"), FolderRole::Other),
            rf("[Gmail]", "[Gmail]", None, FolderRole::Other),
            rf("[Gmail]/Sent", "Gesendet", Some("[Gmail]"), FolderRole::Sent),
        ];
        let paths: Vec<String> = folder_paths(&f).into_iter().map(|(_, p)| p).collect();
        assert_eq!(paths, vec!["[Gmail]", "Inbox", "Inbox/Projekte%2F2020", "Sent Items"]);
    }
}
