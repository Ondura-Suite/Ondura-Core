//! The sync engine mirrors remote state into the [`Store`] and pushes user
//! actions back to the server.
//!
//! * User actions (read, flag, move, delete, send, save draft) are applied to
//!   the store immediately and queued in `pending_ops`. A background flusher
//!   sends them to the server in order and retries with backoff while the
//!   server is unreachable, so the UI never waits for the network.
//! * Every account gets a watcher task: IMAP accounts hold an IDLE connection
//!   on the inbox (new mail arrives within seconds), other accounts poll the
//!   inbox every minute. All folders are synced every few minutes.

use std::collections::{HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use chrono::Utc;
use futures::FutureExt;
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, broadcast};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};

use crate::error::{Error, Result};
use crate::model::*;
use crate::photos::{Kept, PhotoCache};
use crate::preview::attachment_bytes;
use crate::provider::{MailProvider, RemoteFolder, ServerScheduled};
use crate::store::Store;

/// Number of newest messages per folder whose bodies are downloaded eagerly
/// (for previews, search and offline reading).
const PREFETCH_BODIES: u32 = 25;
/// How long an IMAP IDLE command is kept open before it is renewed.
const IDLE_TIMEOUT: Duration = Duration::from_secs(25 * 60);
/// Inbox poll interval for accounts without push.
const POLL_INTERVAL: Duration = Duration::from_secs(60);
/// Default interval for a full sync of all folders (setting `syncIntervalMinutes`).
const DEFAULT_FULL_SYNC_MINUTES: u64 = 5;
/// At most this many unread messages outside the synced window are fetched
/// per folder sync (more come with the next syncs).
const MAX_UNREAD_FETCH: usize = 200;
/// Parked actions (e.g. a message the server refused) are not retried automatically.
const PARKED: i64 = i64::MAX;

/// Events emitted for the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SyncEvent {
    #[serde(rename_all = "camelCase")]
    SyncStarted { account_id: AccountId },
    #[serde(rename_all = "camelCase")]
    FoldersChanged { account_id: AccountId },
    #[serde(rename_all = "camelCase")]
    FolderUpdated { account_id: AccountId, folder_id: FolderId },
    #[serde(rename_all = "camelCase")]
    SyncFinished { account_id: AccountId },
    #[serde(rename_all = "camelCase")]
    Error { account_id: AccountId, message: String },
    #[serde(rename_all = "camelCase")]
    Status { status: AccountStatus },
    #[serde(rename_all = "camelCase")]
    NewMail { account_id: AccountId, folder_id: FolderId, message_id: MessageId, count: usize, from: String, subject: String },
    #[serde(rename_all = "camelCase")]
    MessageSent { account_id: AccountId, subject: String },
    #[serde(rename_all = "camelCase")]
    SendFailed { account_id: AccountId, subject: String, message: String },
    /// Progress of a mailbox export or import (`total` 0: not known).
    #[serde(rename_all = "camelCase")]
    Transfer { account_id: AccountId, done: u64, skipped: u64, total: u64, folder: String },
}

/// What "Sweep" does with the messages of a sender.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SweepAction {
    Delete,
    /// Delete all but the newest one.
    KeepLatest,
    Archive,
    #[serde(rename_all = "camelCase")]
    Move { folder_id: FolderId },
}

/// Messages sent later than this (seconds) are handed to servers that can
/// send them later themselves.
const HAND_OFF_AFTER: i64 = 120;

/// When a queued message is to go out, if that is more than half a minute
/// ahead (servers refuse to schedule anything sooner).
fn later(message: &OutgoingMessage) -> Option<i64> {
    message.send_at.map(|t| t.timestamp()).filter(|t| *t > now() + 30)
}

/// An entry of the outbox as shown in the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub op_id: i64,
    pub message: OutgoingMessage,
    pub error: Option<String>,
    /// Delayed sending: unix seconds when the message goes out.
    pub send_at: Option<i64>,
    /// Kept by the server (sent also while the app is closed): its id there.
    /// `op_id` is 0 then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_id: Option<String>,
}

/// What [`SyncEngine::bulk_messages`] does with every message.
#[derive(Debug, Clone, Copy)]
pub enum BulkAction<'a> {
    /// Into "Deleted items"; permanently when already there (or a draft).
    Delete,
    Archive,
    /// Into this folder of the same account.
    Move(&'a str),
}

/// Outcome of a bulk action: `error` is the first failure, if any.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkOutcome {
    pub done: u64,
    pub failed: u64,
    pub error: Option<String>,
}

pub struct SyncEngine {
    store: Arc<Store>,
    providers: RwLock<HashMap<AccountId, Arc<dyn MailProvider>>>,
    account_locks: Mutex<HashMap<AccountId, Arc<tokio::sync::Mutex<()>>>>,
    flush_locks: Mutex<HashMap<AccountId, Arc<tokio::sync::Mutex<()>>>>,
    status: Mutex<HashMap<AccountId, AccountStatus>>,
    watchers: Mutex<HashMap<AccountId, JoinHandle<()>>>,
    flush: Notify,
    events: broadcast::Sender<SyncEvent>,
    /// Profile pictures by lower-case address (also "has none").
    photos: Arc<PhotoCache>,
}


fn to_remote(folder: &Folder) -> RemoteFolder {
    RemoteFolder {
        remote_id: folder.remote_id.clone(),
        name: folder.name.clone(),
        parent_remote_id: None,
        role: folder.role,
        unread_count: folder.unread_count,
        total_count: folder.total_count,
        selectable: true,
    }
}

fn now() -> i64 {
    Utc::now().timestamp()
}

/// One piece of background work. A panic in it (a mail or an entry nobody
/// thought of) fails this piece, not the loop that keeps every account up to
/// date: that would only start again with the program, and stop at the same
/// mail again.
pub async fn apart<T>(work: impl Future<Output = Result<T>>) -> Result<T> {
    AssertUnwindSafe(work).catch_unwind().await.unwrap_or_else(|_| Err(Error::Other(ondura_i18n::tr!("Interner Fehler in Ondura"))))
}

/// Retry delay for queued actions: 15 s, 30 s, 1 min, … up to 15 min.
fn backoff(attempts: u32) -> i64 {
    (15i64 << attempts.min(6)).min(15 * 60)
}

fn guess_content_type(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "txt" | "log" => "text/plain",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "json" => "application/json",
        "xml" => "application/xml",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "ics" => "text/calendar",
        "eml" => "message/rfc822",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

/// Name of a person's picture in the cache: the address.
pub fn photo_key(email: &str) -> Option<String> {
    let key = email.trim().to_ascii_lowercase();
    key.contains('@').then_some(key)
}

fn logo_key(domain: &str) -> Option<String> {
    let domain = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    domain.contains('.').then(|| format!("bimi:{domain}"))
}

impl SyncEngine {
    pub fn new(store: Arc<Store>) -> Arc<Self> {
        Self::with_photos(store, Arc::new(PhotoCache::in_memory()))
    }

    /// With the pictures kept in `photos` (a file all apps share).
    pub fn with_photos(store: Arc<Store>, photos: Arc<PhotoCache>) -> Arc<Self> {
        let (events, _) = broadcast::channel(512);
        Arc::new(Self {
            store,
            providers: RwLock::default(),
            account_locks: Mutex::default(),
            flush_locks: Mutex::default(),
            status: Mutex::default(),
            watchers: Mutex::default(),
            flush: Notify::new(),
            events,
            photos,
        })
    }

    pub fn store(&self) -> &Arc<Store> {
        &self.store
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SyncEvent> {
        self.events.subscribe()
    }

    pub(crate) fn emit(&self, event: SyncEvent) {
        // No receivers is fine (e.g. in tests).
        let _ = self.events.send(event);
    }

    /// Register an account's adapter. With `watch` a background task keeps the
    /// inbox up to date (IDLE or polling); tests usually pass `false`.
    pub fn register(self: &Arc<Self>, account_id: &str, provider: Arc<dyn MailProvider>, watch: bool) {
        self.providers.write().unwrap().insert(account_id.to_string(), provider);
        self.update_status(account_id, |s| {
            s.error = None;
            s.needs_auth = false;
        });
        if watch {
            let engine = Arc::clone(self);
            let id = account_id.to_string();
            let handle = tokio::spawn(async move { engine.watch_inbox(id).await });
            if let Some(old) = self.watchers.lock().unwrap().insert(account_id.to_string(), handle) {
                old.abort();
            }
        }
        self.flush.notify_one();
    }

    pub fn unregister(&self, account_id: &str) {
        self.providers.write().unwrap().remove(account_id);
        if let Some(h) = self.watchers.lock().unwrap().remove(account_id) {
            h.abort();
        }
        self.status.lock().unwrap().remove(account_id);
    }

    pub fn account_ids(&self) -> Vec<AccountId> {
        self.providers.read().unwrap().keys().cloned().collect()
    }

    pub(crate) fn provider(&self, account_id: &str) -> Result<Arc<dyn MailProvider>> {
        self.providers
            .read()
            .unwrap()
            .get(account_id)
            .cloned()
            .ok_or_else(|| Error::NotFound(format!("account {account_id} is not connected")))
    }

    fn lock_for(map: &Mutex<HashMap<AccountId, Arc<tokio::sync::Mutex<()>>>>, account_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        map.lock().unwrap().entry(account_id.to_string()).or_default().clone()
    }

    // ------------------------------------------------------------------ status

    fn update_status(&self, account_id: &str, f: impl FnOnce(&mut AccountStatus)) {
        let status = {
            let mut map = self.status.lock().unwrap();
            let s = map.entry(account_id.to_string()).or_insert_with(|| AccountStatus {
                account_id: account_id.to_string(),
                ..Default::default()
            });
            f(s);
            if let Ok(c) = self.store.op_counts(account_id) {
                s.pending_ops = c.pending;
                s.outbox = c.outbox;
            }
            s.clone()
        };
        self.emit(SyncEvent::Status { status });
    }

    /// Record an error for the account (shown in the folder pane).
    pub fn set_account_error(&self, account_id: &str, error: &Error) {
        let needs_auth = matches!(error, Error::Auth(_));
        self.update_status(account_id, |s| {
            s.error = Some(error.to_string());
            s.needs_auth = needs_auth;
            s.connection_error = matches!(error, Error::Network(_));
        });
    }

    /// A server operation succeeded: a connection error shown for the
    /// account is outdated now.
    fn mark_reachable(&self, account_id: &str) {
        let outdated = self.status.lock().unwrap().get(account_id).is_some_and(|s| s.connection_error);
        if outdated {
            self.update_status(account_id, |s| {
                s.error = None;
                s.connection_error = false;
            });
        }
    }

    pub fn statuses(&self) -> Vec<AccountStatus> {
        let accounts: Vec<String> = self.store.list_accounts().map(|a| a.into_iter().map(|a| a.id).collect()).unwrap_or_default();
        let map = self.status.lock().unwrap();
        accounts
            .into_iter()
            .map(|id| {
                let mut s = map.get(&id).cloned().unwrap_or_else(|| AccountStatus { account_id: id.clone(), ..Default::default() });
                if let Ok(c) = self.store.op_counts(&id) {
                    s.pending_ops = c.pending;
                    s.outbox = c.outbox;
                }
                if !self.providers.read().unwrap().contains_key(&id) && s.error.is_none() {
                    s.error = Some(ondura_i18n::tr!("Konto ist nicht verbunden"));
                }
                s
            })
            .collect()
    }

    // -------------------------------------------------------------------- sync

    /// Full incremental sync of one account: queued actions first, then the
    /// folder list, then every folder (inbox first). Errors in single folders
    /// do not abort the run.
    pub async fn sync_account(&self, account_id: &str) -> Result<()> {
        let lock = Self::lock_for(&self.account_locks, account_id);
        let Ok(_guard) = lock.try_lock() else {
            debug!(account_id, "sync already running, skipping");
            return Ok(());
        };
        self.emit(SyncEvent::SyncStarted { account_id: account_id.into() });
        self.update_status(account_id, |s| s.syncing = true);
        let _ = apart(self.flush_account(account_id)).await;
        let result = apart(self.sync_account_inner(account_id)).await;
        match &result {
            Ok(()) => self.update_status(account_id, |s| {
                s.syncing = false;
                s.error = None;
                s.needs_auth = false;
                s.connection_error = false;
                s.last_sync = Some(now());
            }),
            Err(e) => {
                warn!(account_id, error = %e, "account sync failed");
                self.update_status(account_id, |s| s.syncing = false);
                self.set_account_error(account_id, e);
                self.emit(SyncEvent::Error { account_id: account_id.into(), message: e.to_string() });
            }
        }
        self.emit(SyncEvent::SyncFinished { account_id: account_id.into() });
        result
    }

    async fn sync_account_inner(&self, account_id: &str) -> Result<()> {
        let provider = self.provider(account_id)?;
        let mut remote = provider.list_folders().await?;
        self.refresh_scheduled(account_id, &*provider).await;
        self.store.sync_folders(account_id, &remote)?;
        self.emit(SyncEvent::FoldersChanged { account_id: account_id.into() });

        remote.retain(|f| f.selectable);
        remote.sort_by_key(|f| f.role.sort_key());
        let mut first_error = None;
        for rf in &remote {
            let folder = self.store.get_folder(&folder_id(account_id, &rf.remote_id))?;
            if let Err(e) = apart(self.sync_one(&*provider, &folder, rf, true)).await {
                warn!(account_id, folder = %folder.name, error = %e, "folder sync failed");
                // A broken connection fails every following folder as well.
                if matches!(e, Error::Network(_) | Error::Auth(_)) {
                    return Err(e);
                }
                first_error.get_or_insert(Error::Protocol(format!("{}: {e}", folder.name)));
            }
        }
        info!(account_id, folders = remote.len(), "account synced");
        match first_error {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// `listed`: `remote` comes straight from the server's folder listing,
    /// so its unread / total counts are current.
    async fn sync_one(&self, provider: &dyn MailProvider, folder: &Folder, remote: &RemoteFolder, listed: bool) -> Result<()> {
        let state = self.store.folder_sync_state(&folder.id)?;
        let changes = provider.sync_folder(remote, state.as_deref()).await?;
        let mut changed = changes.reset
            || !changes.upserted.is_empty()
            || !changes.removed.is_empty()
            || !changes.flags.is_empty()
            || changes.present.is_some();

        // New unread mail in the inbox (not on the very first sync).
        let mut new_mail = Vec::new();
        if state.is_some() && !changes.reset && folder.role == FolderRole::Inbox {
            let cutoff = Utc::now() - chrono::Duration::days(2);
            for m in changes.upserted.iter().filter(|m| !m.is_read && m.date > cutoff) {
                let id = message_id(&folder.id, &m.remote_id);
                if !self.store.message_exists(&id)? {
                    new_mail.push((id, m.from.as_ref().map(|a| a.display().to_string()).unwrap_or_default(), m.subject.clone()));
                }
            }
        }

        self.store.apply_changes(folder, &changes)?;
        let unread_before = self.store.get_folder(&folder.id)?.unread_count;
        let server = listed.then_some((remote.unread_count, remote.total_count));
        let missing = self.store.reconcile_unread(&folder.id, changes.unread.as_deref(), server)?;
        // Unread mail older than the synced window: fetch it, so the list
        // shows what the badge counts.
        if !missing.is_empty() {
            match provider.fetch_messages(remote, &missing[..missing.len().min(MAX_UNREAD_FETCH)]).await {
                Ok(messages) if !messages.is_empty() => {
                    self.store.insert_messages(folder, &messages)?;
                    self.store.reconcile_unread(&folder.id, changes.unread.as_deref(), None)?;
                    changed = true;
                }
                Ok(_) => {}
                Err(e) => debug!(folder = %folder.name, error = %e, "fetching unread messages failed"),
            }
        }
        changed |= self.store.get_folder(&folder.id)?.unread_count != unread_before;
        if !new_mail.is_empty() {
            let ids: Vec<String> = new_mail.iter().map(|(id, _, _)| id.clone()).collect();
            let remaining = self.apply_rules(&ids).await;
            new_mail.retain(|(id, _, _)| remaining.contains(id));
        }
        if changed {
            self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
        }
        if let Some((message_id, from, subject)) = new_mail.first().cloned() {
            self.emit(SyncEvent::NewMail {
                account_id: folder.account_id.clone(),
                folder_id: folder.id.clone(),
                message_id,
                count: new_mail.len(),
                from,
                subject,
            });
        }

        // Prefetch the newest bodies so previews, search and offline reading work.
        if !matches!(folder.role, FolderRole::Junk | FolderRole::Trash) {
            let missing = self.store.messages_without_body(&folder.id, PREFETCH_BODIES)?;
            if !missing.is_empty() {
                let mut remote_ids = Vec::with_capacity(missing.len());
                for id in &missing {
                    remote_ids.push(self.store.get_message(id)?.remote_id);
                }
                match provider.fetch_bodies(&folder.remote_id, &remote_ids).await {
                    Ok(bodies) => {
                        for (remote_id, body) in bodies {
                            self.store.save_body(&message_id(&folder.id, &remote_id), &body)?;
                        }
                        self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
                    }
                    Err(e) => debug!(error = %e, "body prefetch failed"),
                }
            }
        }
        Ok(())
    }

    /// Sync a single folder (e.g. when the user opens it).
    pub async fn sync_folder(&self, folder_id: &str) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        let provider = self.provider(&folder.account_id)?;
        self.sync_one(&*provider, &folder, &to_remote(&folder), false).await?;
        self.mark_reachable(&folder.account_id);
        Ok(())
    }

    /// Fetch up to `limit` messages older than the oldest local one.
    /// Returns how many were added (0 = nothing more on the server).
    pub async fn load_older(&self, folder_id: &str, limit: usize) -> Result<usize> {
        let folder = self.store.get_folder(folder_id)?;
        let provider = self.provider(&folder.account_id)?;
        let oldest = self.store.oldest_message(folder_id)?.map(|(_, d)| d);
        let known = self.store.remote_ids(folder_id)?;
        let messages = provider.fetch_older(&to_remote(&folder), &known, oldest, limit).await?;
        self.mark_reachable(&folder.account_id);
        self.store.insert_messages(&folder, &messages)?;
        if !messages.is_empty() {
            self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
        }
        Ok(messages.len())
    }

    /// Background work: the action queue flusher and the periodic full sync.
    pub fn start(self: &Arc<Self>) {
        let engine = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = engine.flush.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(15)) => {}
                }
                let _ = apart(async {
                    engine.wake_snoozed().await;
                    Ok(())
                })
                .await;
                let accounts = engine.store.accounts_with_ops().unwrap_or_default();
                for account_id in accounts {
                    let _ = apart(engine.flush_account(&account_id)).await;
                }
            }
        });
        let engine = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                for account_id in engine.account_ids() {
                    let _ = engine.sync_account(&account_id).await;
                }
                let minutes = engine
                    .store
                    .setting("syncIntervalMinutes")
                    .ok()
                    .flatten()
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(DEFAULT_FULL_SYNC_MINUTES)
                    .clamp(1, 120);
                tokio::time::sleep(Duration::from_secs(minutes * 60)).await;
            }
        });
    }

    /// Keeps the inbox current: IMAP IDLE where supported, polling otherwise.
    async fn watch_inbox(self: Arc<Self>, account_id: String) {
        let mut failures = 0u32;
        loop {
            let Ok(provider) = self.provider(&account_id) else { return };
            let inbox = match self.store.folder_by_role(&account_id, FolderRole::Inbox) {
                Ok(Some(f)) => f,
                _ => {
                    // Not synced yet.
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    continue;
                }
            };
            match apart(provider.wait_for_change(&inbox.remote_id, IDLE_TIMEOUT)).await {
                Ok(changed) => {
                    failures = 0;
                    if changed {
                        debug!(account_id, "IDLE: inbox changed");
                        let _ = apart(self.sync_folder(&inbox.id)).await;
                    }
                }
                Err(Error::Unsupported(_)) => {
                    tokio::time::sleep(POLL_INTERVAL).await;
                    let _ = apart(self.sync_folder(&inbox.id)).await;
                }
                Err(e) => {
                    failures += 1;
                    debug!(account_id, error = %e, "inbox watch failed");
                    tokio::time::sleep(Duration::from_secs((30 * failures as u64).min(300))).await;
                    let _ = apart(self.sync_folder(&inbox.id)).await;
                }
            }
        }
    }

    // ----------------------------------------------------------------- reading

    /// Message with body; downloads the body if it is not stored yet.
    pub async fn get_message(&self, message_id: &str) -> Result<MessageDetail> {
        let mut body = self.body_of(message_id).await?;
        if let Some(sig) = body.security.as_mut().and_then(|s| s.signature.as_mut()) {
            crate::smime::learn(&self.store, sig);
        }
        Ok(MessageDetail { summary: self.store.get_message(message_id)?, body })
    }

    /// Trust the certificate a message was signed with for `email`, one of
    /// the addresses it names (see [`crate::smime::trust`]).
    pub async fn trust_signer(&self, message_id: &str, email: &str) -> Result<()> {
        let body = self.body_of(message_id).await?;
        let der = body.security.and_then(|s| s.signature).filter(|s| s.valid).and_then(|s| s.certificate);
        let cert = der.and_then(|d| ondura_smime::Certificate::from_der(&d).ok()).ok_or_else(|| Error::NotFound(message_id.into()))?;
        crate::smime::trust(&self.store, &cert, email)
    }

    async fn body_of(&self, message_id: &str) -> Result<MessageBody> {
        let summary = self.store.get_message(message_id)?;
        let stored = self.store.get_body(message_id)?;
        // S/MIME: open again from the raw message so the signature status
        // is current and encrypted content is never stored decrypted.
        let raw = if stored.is_some() { self.store.get_raw(message_id)?.filter(|r| ondura_smime::is_protected(r)) } else { None };
        Ok(match (stored, raw) {
            (_, Some(raw)) => crate::preview::parse_body(&raw),
            (Some(body), None) => body,
            (None, _) => {
                let folder = self.store.get_folder(&summary.folder_id)?;
                let provider = self.provider(&summary.account_id)?;
                let fetched = provider.fetch_body(&folder.remote_id, &summary.remote_id).await?;
                self.mark_reachable(&summary.account_id);
                self.store.save_body(message_id, &fetched)?;
                fetched.body
            }
        })
    }

    pub async fn get_attachment(&self, message_id: &str, attachment_id: &str) -> Result<Vec<u8>> {
        if let Some(raw) = self.store.get_raw(message_id)? {
            let index: usize = attachment_id.parse().map_err(|_| Error::NotFound(attachment_id.into()))?;
            return attachment_bytes(&raw, index).ok_or_else(|| Error::NotFound(attachment_id.into()));
        }
        let summary = self.store.get_message(message_id)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        self.provider(&summary.account_id)?
            .fetch_attachment(&folder.remote_id, &summary.remote_id, attachment_id)
            .await
    }

    // ----------------------------------------------------------------- actions
    //
    // All actions change the store immediately and queue the server side.

    fn enqueue(&self, summary: Option<&MessageSummary>, account_id: &str, op: PendingOp) -> Result<()> {
        self.enqueue_quiet(summary, account_id, op)?;
        self.queued(account_id);
        Ok(())
    }

    /// Stores the op only; [`Self::queued`] tells the UI and the flusher.
    fn enqueue_quiet(&self, summary: Option<&MessageSummary>, account_id: &str, op: PendingOp) -> Result<()> {
        self.store.enqueue_op(
            account_id,
            summary.map(|s| s.folder_id.as_str()),
            summary.map(|s| s.remote_id.as_str()),
            &op,
        )?;
        Ok(())
    }

    fn queued(&self, account_id: &str) {
        self.update_status(account_id, |_| {});
        self.flush.notify_one();
    }

    /// Folder list of an account fetched again (after folder changes).
    pub(crate) async fn refresh_folders(&self, account_id: &str) -> Result<()> {
        let remote = self.provider(account_id)?.list_folders().await?;
        self.store.sync_folders(account_id, &remote)?;
        self.emit(SyncEvent::FoldersChanged { account_id: account_id.into() });
        Ok(())
    }

    /// New folder below `parent_folder_id` (top level for `None`).
    pub async fn create_folder(&self, account_id: &str, parent_folder_id: Option<&str>, name: &str) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Protocol(ondura_i18n::tr!("Der Ordnername ist leer").to_string()));
        }
        let parent = parent_folder_id.map(|id| self.store.get_folder(id)).transpose()?;
        self.provider(account_id)?.create_folder(parent.as_ref().map(|f| f.remote_id.as_str()), name).await?;
        self.refresh_folders(account_id).await
    }

    pub async fn rename_folder(&self, folder_id: &str, name: &str) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Protocol(ondura_i18n::tr!("Der Ordnername ist leer").to_string()));
        }
        self.provider(&folder.account_id)?.rename_folder(&folder.remote_id, name).await?;
        self.refresh_folders(&folder.account_id).await
    }

    pub async fn delete_folder(&self, folder_id: &str) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        self.provider(&folder.account_id)?.delete_folder(&folder.remote_id).await?;
        self.refresh_folders(&folder.account_id).await
    }

    /// Every message of a folder read, on the server with one action.
    pub async fn mark_folder_read(&self, folder_id: &str) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        self.store.mark_folder_read(folder_id)?;
        let op = PendingOp::MarkFolderRead { folder_remote_id: folder.remote_id.clone() };
        self.enqueue_folder(&folder, op)
    }

    /// Every message of an account read (Postfach › Alle als gelesen
    /// markieren): one action per folder that has unread messages.
    /// Returns how many folders were marked.
    pub async fn mark_account_read(&self, account_id: &str) -> Result<usize> {
        let folders: Vec<Folder> = self.store.list_folders(account_id)?.into_iter().filter(|f| f.unread_count > 0).collect();
        for folder in &folders {
            self.store.mark_folder_read(&folder.id)?;
            let op = PendingOp::MarkFolderRead { folder_remote_id: folder.remote_id.clone() };
            self.enqueue_folder(folder, op)?;
        }
        Ok(folders.len())
    }

    /// Empties a folder: into the trash, or permanently for the trash
    /// itself, junk mail and accounts without a trash folder.
    pub async fn empty_folder(&self, folder_id: &str) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        let trash = match folder.role {
            FolderRole::Trash | FolderRole::Junk => None,
            _ => self.store.folder_by_role(&folder.account_id, FolderRole::Trash)?,
        };
        self.store.clear_folder(folder_id)?;
        let op = PendingOp::EmptyFolder { folder_remote_id: folder.remote_id.clone(), trash_remote_id: trash.map(|t| t.remote_id) };
        self.enqueue_folder(&folder, op)
    }

    /// Queues an action on a whole folder; syncs of the folder respect it
    /// until it reached the server.
    fn enqueue_folder(&self, folder: &Folder, op: PendingOp) -> Result<()> {
        self.store.enqueue_op(&folder.account_id, Some(&folder.id), None, &op)?;
        self.update_status(&folder.account_id, |_| {});
        self.flush.notify_one();
        self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
        Ok(())
    }

    pub async fn set_read(&self, message_id: &str, read: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        if !self.store.set_read(message_id, read)? {
            return Ok(());
        }
        self.store.recount_unread(&summary.folder_id)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        let op = PendingOp::SetFlags {
            folder_remote_id: folder.remote_id,
            message_remote_id: summary.remote_id.clone(),
            read: Some(read),
            flagged: None,
        };
        self.enqueue(Some(&summary), &summary.account_id, op)
    }

    pub async fn set_flagged(&self, message_id: &str, flagged: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.set_flagged(message_id, flagged)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        let op = PendingOp::SetFlags {
            folder_remote_id: folder.remote_id,
            message_remote_id: summary.remote_id.clone(),
            read: None,
            flagged: Some(flagged),
        };
        self.enqueue(Some(&summary), &summary.account_id, op)
    }

    /// Flag with follow-up dates (Heute, Morgen, …) or mark complete.
    pub async fn set_follow_up(&self, message_id: &str, follow_up: FollowUp) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.set_follow_up(message_id, &follow_up)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        let op = PendingOp::SetFollowUp { folder_remote_id: folder.remote_id, message_remote_id: summary.remote_id.clone(), follow_up };
        self.enqueue(Some(&summary), &summary.account_id, op)
    }

    pub async fn move_message(&self, message_id: &str, target_folder_id: &str) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        let source = self.store.get_folder(&summary.folder_id)?;
        let target = self.store.get_folder(target_folder_id)?;
        if self.move_quiet(&summary, &source, &target)? {
            self.queued(&summary.account_id);
            self.emit(SyncEvent::FolderUpdated { account_id: source.account_id.clone(), folder_id: source.id.clone() });
        }
        Ok(())
    }

    /// Moves in the store and queues the server side, without an event.
    /// `false` when there was nothing to do (same folder).
    fn move_quiet(&self, summary: &MessageSummary, source: &Folder, target: &Folder) -> Result<bool> {
        if source.account_id != target.account_id {
            return Err(Error::Unsupported(ondura_i18n::tr!("Nachrichten können nicht zwischen Konten verschoben werden")));
        }
        if source.id == target.id {
            return Ok(false);
        }
        self.store.delete_message(&summary.id)?;
        if !summary.is_read {
            self.store.recount_unread(&source.id)?;
        }
        let op = PendingOp::Move {
            folder_remote_id: source.remote_id.clone(),
            message_remote_id: summary.remote_id.clone(),
            target_folder_remote_id: target.remote_id.clone(),
        };
        self.enqueue_quiet(Some(summary), &summary.account_id, op)?;
        Ok(true)
    }

    /// Bulk move / archive / delete (thousands at once): every message is
    /// handled in the store and queued, and each touched folder gets one
    /// event at the end instead of one per message. Messages that are
    /// already gone (deleted meanwhile) count as done.
    pub async fn bulk_messages(&self, message_ids: &[String], action: BulkAction<'_>) -> Result<BulkOutcome> {
        let mut out = BulkOutcome::default();
        let mut touched: Vec<(String, String)> = Vec::new();
        let mut first_error: Option<Error> = None;
        for id in message_ids {
            let summary = match self.store.get_message(id) {
                Ok(s) => s,
                Err(Error::NotFound(_)) => {
                    out.done += 1;
                    continue;
                }
                Err(e) => {
                    out.failed += 1;
                    first_error.get_or_insert(e);
                    continue;
                }
            };
            let res = (|| -> Result<()> {
                let source = self.store.get_folder(&summary.folder_id)?;
                let target = match action {
                    BulkAction::Move(t) => Some(self.store.get_folder(t)?),
                    BulkAction::Archive => Some(
                        self.store
                            .folder_by_role(&summary.account_id, FolderRole::Archive)?
                            .ok_or_else(|| Error::NotFound("Archivordner".into()))?,
                    ),
                    BulkAction::Delete if !matches!(source.role, FolderRole::Trash | FolderRole::Drafts) => {
                        self.store.folder_by_role(&summary.account_id, FolderRole::Trash)?
                    }
                    BulkAction::Delete => None,
                };
                match target {
                    Some(t) => {
                        self.move_quiet(&summary, &source, &t)?;
                    }
                    None => self.delete_quiet(&summary, &source)?,
                }
                let key = (source.account_id.clone(), source.id.clone());
                if !touched.contains(&key) {
                    touched.push(key);
                }
                Ok(())
            })();
            match res {
                Ok(()) => out.done += 1,
                Err(e) => {
                    out.failed += 1;
                    first_error.get_or_insert(e);
                }
            }
        }
        let mut accounts: Vec<&str> = touched.iter().map(|(a, _)| a.as_str()).collect();
        accounts.sort_unstable();
        accounts.dedup();
        for account_id in accounts {
            self.queued(account_id);
        }
        for (account_id, folder_id) in touched {
            self.emit(SyncEvent::FolderUpdated { account_id, folder_id });
        }
        match first_error {
            Some(e) if out.done == 0 => Err(e),
            Some(e) => {
                out.error = Some(e.to_string());
                Ok(out)
            }
            None => Ok(out),
        }
    }

    /// Copies a message into a folder of any account; without `keep_source`
    /// the original is deleted afterwards (moving between accounts). Needs
    /// both servers right away: the message is fetched as MIME and stored
    /// in the target folder as received mail.
    pub async fn copy_message(&self, message_id: &str, target_folder_id: &str, keep_source: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        let source = self.store.get_folder(&summary.folder_id)?;
        let target = self.store.get_folder(target_folder_id)?;
        if !keep_source && source.account_id == target.account_id {
            return self.move_message(message_id, target_folder_id).await;
        }
        if source.id == target.id && !keep_source {
            return Ok(());
        }
        let raw = self.provider(&source.account_id)?.fetch_raw(&source.remote_id, &summary.remote_id).await?;
        self.provider(&target.account_id)?.import_message(&target.remote_id, &raw, summary.is_read).await?;
        if !keep_source {
            self.delete_permanently(&summary, &source)?;
        }
        if let Err(e) = self.sync_folder(&target.id).await {
            warn!(error = %e, "sync after copy");
        }
        self.emit(SyncEvent::FolderUpdated { account_id: target.account_id.clone(), folder_id: target.id.clone() });
        Ok(())
    }

    /// The complete message as MIME (`.eml`).
    /// Bcc recipients of a draft (kept in its source; the list shows none).
    pub async fn draft_bcc(&self, message_id: &str) -> Result<Vec<crate::model::Address>> {
        Ok(crate::preview::parse_headers(&self.message_raw(message_id).await?).bcc)
    }

    pub async fn message_raw(&self, message_id: &str) -> Result<Vec<u8>> {
        let summary = self.store.get_message(message_id)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        self.provider(&summary.account_id)?.fetch_raw(&folder.remote_id, &summary.remote_id).await
    }

    /// Stores MIME messages (`.eml` files) in a folder as received mail.
    pub async fn import_messages(&self, folder_id: &str, messages: &[Vec<u8>]) -> Result<()> {
        let folder = self.store.get_folder(folder_id)?;
        let provider = self.provider(&folder.account_id)?;
        for raw in messages {
            provider.import_message(&folder.remote_id, raw, true).await?;
        }
        if let Err(e) = self.sync_folder(&folder.id).await {
            warn!(error = %e, "sync after import");
        }
        self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
        Ok(())
    }

    /// Moves to "Deleted items"; deletes permanently when already there (or
    /// when the message is a draft).
    pub async fn delete_message(&self, message_id: &str) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        if !matches!(folder.role, FolderRole::Trash | FolderRole::Drafts)
            && let Some(trash) = self.store.folder_by_role(&summary.account_id, FolderRole::Trash)?
        {
            return self.move_message(message_id, &trash.id).await;
        }
        self.delete_permanently(&summary, &folder)
    }

    fn delete_permanently(&self, summary: &MessageSummary, folder: &Folder) -> Result<()> {
        self.delete_quiet(summary, folder)?;
        self.queued(&summary.account_id);
        self.emit(SyncEvent::FolderUpdated { account_id: folder.account_id.clone(), folder_id: folder.id.clone() });
        Ok(())
    }

    fn delete_quiet(&self, summary: &MessageSummary, folder: &Folder) -> Result<()> {
        self.store.delete_message(&summary.id)?;
        if !summary.is_read {
            self.store.recount_unread(&folder.id)?;
        }
        let op = PendingOp::Delete { folder_remote_id: folder.remote_id.clone(), message_remote_id: summary.remote_id.clone() };
        self.enqueue_quiet(Some(summary), &summary.account_id, op)
    }

    pub async fn set_categories(&self, message_id: &str, categories: &[String]) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        let mut cats: Vec<String> = Vec::new();
        for c in categories.iter().map(|c| c.trim()).filter(|c| !c.is_empty()) {
            if !cats.iter().any(|x| x.eq_ignore_ascii_case(c)) {
                cats.push(c.to_string());
            }
        }
        self.store.set_categories(message_id, &cats)?;
        let folder = self.store.get_folder(&summary.folder_id)?;
        let op = PendingOp::SetCategories {
            folder_remote_id: folder.remote_id,
            message_remote_id: summary.remote_id.clone(),
            categories: cats,
        };
        self.enqueue(Some(&summary), &summary.account_id, op)
    }

    /// Pin a message to the top of its folder (local only).
    pub fn set_pinned(&self, message_id: &str, pinned: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.set_pinned(message_id, pinned)?;
        self.emit(SyncEvent::FolderUpdated { account_id: summary.account_id, folder_id: summary.folder_id });
        Ok(())
    }

    /// Hide a message until `until`; it comes back as unread ("Snooze").
    /// `None` brings it back now.
    pub async fn snooze(&self, message_id: &str, until: Option<chrono::DateTime<Utc>>) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.set_snooze(message_id, until.filter(|t| t.timestamp() > now()))?;
        self.store.recount_unread(&summary.folder_id)?;
        if until.is_none() {
            self.set_read(message_id, false).await?;
        }
        self.emit(SyncEvent::FolderUpdated { account_id: summary.account_id, folder_id: summary.folder_id });
        Ok(())
    }

    /// Bring back snoozed messages that are due (called by the flusher loop).
    async fn wake_snoozed(&self) {
        for id in self.store.due_snoozes(now()).unwrap_or_default() {
            let Ok(summary) = self.store.get_message(&id) else { continue };
            let _ = self.store.set_snooze(&id, None);
            let _ = self.set_read(&id, false).await;
            let _ = self.store.recount_unread(&summary.folder_id);
            self.emit(SyncEvent::NewMail {
                account_id: summary.account_id.clone(),
                folder_id: summary.folder_id.clone(),
                message_id: id.clone(),
                count: 1,
                from: summary.from.as_ref().map(|a| a.display().to_string()).unwrap_or_default(),
                subject: summary.subject.clone(),
            });
            self.emit(SyncEvent::FolderUpdated { account_id: summary.account_id, folder_id: summary.folder_id });
        }
    }

    pub fn snoozed(&self) -> Result<Vec<MessageSummary>> {
        self.store.snoozed()
    }

    pub fn list_messages(&self, folder_id: &str, offset: u32, limit: u32, focused: Option<bool>) -> Result<Vec<MessageSummary>> {
        self.store.list_messages_filtered(folder_id, offset, limit, focused)
    }

    /// Move a message between "Focused" and "Other".
    pub fn set_focused(&self, message_id: &str, focused: bool, always: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.set_focused(message_id, focused, always)?;
        self.emit(SyncEvent::FolderUpdated { account_id: summary.account_id, folder_id: summary.folder_id });
        Ok(())
    }

    pub fn focus_unread(&self, folder_id: &str) -> Result<(u32, u32)> {
        self.store.focus_unread(folder_id)
    }

    /// "Ignore conversation": every message of the thread goes to deleted
    /// items, now and when new ones arrive.
    pub async fn ignore_conversation(&self, message_id: &str, ignore: bool) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        self.store.ignore_thread(&summary.account_id, &summary.thread_key, ignore)?;
        if ignore {
            for m in self.store.conversation(&summary.account_id, &summary.thread_key, 1000)? {
                self.delete_message(&m.id).await?;
            }
        }
        Ok(())
    }

    /// "Sweep": act on every message from the sender of `message_id` in its
    /// folder. Returns the number of messages handled.
    pub async fn sweep(&self, message_id: &str, action: SweepAction) -> Result<usize> {
        let summary = self.store.get_message(message_id)?;
        let email = summary.from.as_ref().map(|a| a.email.clone()).ok_or_else(|| Error::NotFound("sender".into()))?;
        let ids = self.store.messages_from(&summary.folder_id, &email)?;
        let ids: Vec<String> = match action {
            SweepAction::KeepLatest => ids.into_iter().skip(1).collect(),
            _ => ids,
        };
        for id in &ids {
            match &action {
                SweepAction::Delete | SweepAction::KeepLatest => self.delete_message(id).await?,
                SweepAction::Archive => self.archive_message(id).await?,
                SweepAction::Move { folder_id } => self.move_message(id, folder_id).await?,
            }
        }
        Ok(ids.len())
    }

    /// Block a sender: a rule moves their mail to junk, and the messages
    /// already received go there now.
    pub async fn block_sender(&self, message_id: &str) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        // Not a sender without a real address: a rule for "e" would move
        // almost all mail.
        let email = summary.from.as_ref().map(|a| a.email.trim().to_string()).filter(|e| is_address(e)).ok_or_else(|| Error::NotFound("sender".into()))?;
        let junk = self
            .store
            .folder_by_role(&summary.account_id, FolderRole::Junk)?
            .ok_or_else(|| Error::NotFound(ondura_i18n::tr!("Junk-E-Mail-Ordner")))?;
        let mut rules = self.rules()?;
        if !rules.iter().any(|r| r.move_to.as_deref() == Some(junk.id.as_str()) && r.from_contains.as_deref().is_some_and(|f| f.eq_ignore_ascii_case(&email))) {
            rules.push(MailRule {
                id: uuid::Uuid::new_v4().to_string(),
                name: ondura_i18n::tr!("Blockiert: {0}", email),
                enabled: true,
                account_id: Some(summary.account_id.clone()),
                from_contains: Some(email.clone()),
                move_to: Some(junk.id.clone()),
                stop: true,
                ..Default::default()
            });
            self.save_rules(&rules)?;
        }
        for id in self.store.messages_from(&summary.folder_id, &email)? {
            self.move_message(&id, &junk.id).await?;
        }
        Ok(())
    }

    /// Recipient suggestions: frequent correspondents plus the directories
    /// (global address list) of the accounts.
    pub async fn search_people(&self, query: &str, limit: usize) -> Result<Vec<DirectoryEntry>> {
        let mut out: Vec<DirectoryEntry> = Vec::new();
        let providers: Vec<Arc<dyn MailProvider>> = self.providers.read().unwrap().values().cloned().collect();
        let lookups = providers.iter().map(|p| p.search_directory(query, limit));
        for found in futures::future::join_all(lookups).await.into_iter().flatten() {
            for e in found {
                if !out.iter().any(|x| x.email.eq_ignore_ascii_case(&e.email)) {
                    out.push(e);
                }
            }
        }
        for a in self.store.frequent_addresses(query, limit as u32)? {
            if !out.iter().any(|x| x.email.eq_ignore_ascii_case(&a.email)) {
                out.push(DirectoryEntry {
                    name: a.name.clone().unwrap_or_else(|| a.email.clone()),
                    email: a.email,
                    job_title: None,
                    department: None,
                    office: None,
                    phone: None,
                    is_group: false,
                });
            }
        }
        out.truncate(limit);
        Ok(out)
    }

    /// Org chart of a person from the first directory that knows them.
    pub async fn org_info(&self, email: &str) -> Result<OrgInfo> {
        let providers: Vec<Arc<dyn MailProvider>> = self.providers.read().unwrap().values().cloned().collect();
        let mut last = Error::Unsupported("org chart".into());
        for p in providers {
            match p.org_info(email).await {
                Ok(info) if info.person.is_some() || info.manager.is_some() || !info.reports.is_empty() => return Ok(info),
                Ok(_) => {}
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    pub fn flagged(&self, limit: u32) -> Result<Vec<MessageSummary>> {
        self.store.flagged(limit)
    }

    /// Profile picture of `email` from any account's server that has one
    /// (Ondura Server). `None`: no server could be asked and nothing is kept.
    pub async fn person_photo(&self, email: &str) -> Option<Kept> {
        let key = photo_key(email)?;
        self.look_up_photo(&key).await
    }

    /// BIMI logo of a sender domain, from an account's server that looks it
    /// up (Ondura Server); only asked for mail the server marked
    /// `sender_verified`. Kept like profile pictures.
    pub async fn sender_logo(&self, domain: &str) -> Option<Kept> {
        let key = logo_key(domain)?;
        self.look_up_photo(&key).await
    }

    /// What is kept on this computer, without asking a server.
    pub fn kept_person_photo(&self, email: &str) -> Option<Kept> {
        self.photos.get(&photo_key(email)?)
    }

    pub fn kept_sender_logo(&self, domain: &str) -> Option<Kept> {
        self.photos.get(&logo_key(domain)?)
    }

    async fn look_up_photo(&self, key: &str) -> Option<Kept> {
        let kept = self.photos.get(key);
        if kept.as_ref().is_some_and(|k| k.fresh) {
            return kept;
        }
        let providers: Vec<Arc<dyn MailProvider>> = self.providers.read().unwrap().values().cloned().collect();
        let (mut asked, mut answered, mut failed) = (false, false, false);
        for p in providers {
            asked = true;
            let answer = match key.strip_prefix("bimi:") {
                Some(domain) => p.sender_logo(domain).await,
                None => p.person_photo(key).await,
            };
            match answer {
                Ok(Some(photo)) => {
                    self.photos.put(key, Some(&photo));
                    return Some(Kept { photo: Some(photo), fresh: true });
                }
                Ok(None) => answered = true,
                Err(Error::Unsupported(_)) => {}
                Err(e) => {
                    failed = true;
                    debug!(error = %e, "picture lookup failed");
                }
            }
        }
        // The server that has the picture may be the one that could not be
        // asked: what is kept stays until all of them say there is none.
        if failed && kept.as_ref().is_some_and(|k| k.photo.is_some()) {
            return kept;
        }
        if answered {
            self.photos.put(key, None);
            return Some(Kept { photo: None, fresh: true });
        }
        // Only accounts that know no pictures: nothing more to find out.
        if asked && !failed {
            return Some(Kept { photo: kept.and_then(|k| k.photo), fresh: true });
        }
        kept
    }

    /// Sets or removes the profile picture of an account's own mailbox.
    pub async fn set_photo(&self, account_id: &str, photo: Option<&Photo>) -> Result<()> {
        self.provider(account_id)?.set_photo(photo).await?;
        if let Ok(account) = self.store.get_account(account_id) {
            self.photos.put(&account.email.trim().to_ascii_lowercase(), photo);
        }
        Ok(())
    }

    pub async fn quota(&self, account_id: &str) -> Result<Quota> {
        self.provider(account_id)?.quota().await
    }

    pub fn categories(&self) -> Result<Vec<String>> {
        self.store.all_categories()
    }

    /// Every known category with its colour: from the servers that keep a
    /// category list (Ondura Server, Microsoft 365; the first one wins), then
    /// the app's own list, then the names in use on messages. Colours read
    /// from a server are remembered for when it cannot be reached.
    pub async fn category_list(&self) -> Result<Vec<crate::model::CategoryDef>> {
        let mut out: Vec<crate::model::CategoryDef> = Vec::new();
        for (_, p) in self.all_providers() {
            match p.category_list().await {
                Ok(list) => {
                    for c in list {
                        if !out.iter().any(|x| x.name.eq_ignore_ascii_case(&c.name)) {
                            out.push(c);
                        }
                    }
                }
                Err(Error::Unsupported(_)) => {}
                Err(e) => debug!(error = %e, "category list unavailable"),
            }
        }
        let local = self.store.local_categories()?;
        for c in &out {
            if c.color.is_some() && !local.iter().any(|l| l.name == c.name && l.color == c.color) {
                self.store.set_local_category(&c.name, c.color.as_deref())?;
            }
        }
        for c in local {
            if !out.iter().any(|x| x.name.eq_ignore_ascii_case(&c.name)) {
                out.push(c);
            }
        }
        for name in self.store.all_categories()? {
            if !out.iter().any(|x| x.name.eq_ignore_ascii_case(&name)) {
                out.push(crate::model::CategoryDef { name, color: None });
            }
        }
        Ok(out)
    }

    fn all_providers(&self) -> Vec<(String, Arc<dyn MailProvider>)> {
        self.providers.read().unwrap().iter().map(|(k, v)| (k.clone(), v.clone())).collect()
    }

    /// Creates a category or changes its colour, in the app and on every
    /// server with a category list.
    pub async fn upsert_category(&self, name: &str, color: Option<&str>) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(Error::Other("category name is empty".into()));
        }
        self.store.set_local_category(name, color)?;
        for (account, p) in self.all_providers() {
            match p.upsert_category(name, color).await {
                Ok(()) | Err(Error::Unsupported(_)) => {}
                Err(e) => warn!(account, error = %e, "category not saved on the server"),
            }
        }
        Ok(())
    }

    /// Renames a category everywhere: the servers' lists, and the messages
    /// carrying it (by the server where it does that itself, otherwise as
    /// queued changes like any categorisation).
    pub async fn rename_category(&self, old: &str, new: &str) -> Result<()> {
        let new = new.trim();
        if new.is_empty() {
            return Err(Error::Other("category name is empty".into()));
        }
        let color = self.category_list().await?.into_iter().find(|c| c.name.eq_ignore_ascii_case(old)).and_then(|c| c.color);
        self.store.delete_local_category(old)?;
        self.store.set_local_category(new, color.as_deref())?;
        let mut done_by_server = HashSet::new();
        for (account, p) in self.all_providers() {
            match p.rename_category(old, new).await {
                Ok(true) => {
                    done_by_server.insert(account);
                }
                Ok(false) | Err(Error::Unsupported(_)) => {}
                Err(e) => warn!(account, error = %e, "category not renamed on the server"),
            }
        }
        self.retag(old, Some(new), &done_by_server).await
    }

    /// Deletes a category everywhere (lists and messages).
    pub async fn delete_category(&self, name: &str) -> Result<()> {
        self.store.delete_local_category(name)?;
        let mut done_by_server = HashSet::new();
        for (account, p) in self.all_providers() {
            match p.delete_category(name).await {
                Ok(true) => {
                    done_by_server.insert(account);
                }
                Ok(false) | Err(Error::Unsupported(_)) => {}
                Err(e) => warn!(account, error = %e, "category not deleted on the server"),
            }
        }
        self.retag(name, None, &done_by_server).await
    }

    /// Replaces (or removes) a category on all local messages. Accounts
    /// whose server already did it only get the local copy updated.
    async fn retag(&self, old: &str, new: Option<&str>, done_by_server: &HashSet<String>) -> Result<()> {
        let mut touched = HashSet::new();
        for crate::store::Categorized { id, account_id: account, folder_id: folder, categories: cats } in self.store.messages_with_category(old)? {
            let mut next: Vec<String> = Vec::new();
            for c in cats {
                let c = if c.eq_ignore_ascii_case(old) {
                    match new {
                        Some(n) => n.to_string(),
                        None => continue,
                    }
                } else {
                    c
                };
                if !next.iter().any(|x| x.eq_ignore_ascii_case(&c)) {
                    next.push(c);
                }
            }
            if done_by_server.contains(&account) {
                self.store.set_categories(&id, &next)?;
                touched.insert((account, folder));
            } else {
                self.set_categories(&id, &next).await?;
            }
        }
        let mut accounts: Vec<&str> = touched.iter().map(|(a, _)| a.as_str()).collect();
        accounts.sort_unstable();
        accounts.dedup();
        for account_id in accounts {
            self.queued(account_id);
        }
        for (account_id, folder_id) in touched {
            self.emit(SyncEvent::FolderUpdated { account_id, folder_id });
        }
        Ok(())
    }

    /// The conversation a message belongs to, oldest first.
    pub fn conversation(&self, message_id: &str) -> Result<Vec<MessageSummary>> {
        let summary = self.store.get_message(message_id)?;
        let list = self.store.conversation(&summary.account_id, &summary.thread_key, 100)?;
        Ok(if list.is_empty() { vec![summary] } else { list })
    }

    pub fn thread_counts(&self, account_id: &str, keys: &[String]) -> Result<HashMap<String, u32>> {
        self.store.thread_counts(account_id, keys)
    }

    /// Search the mailboxes on the servers. Hits are stored locally (like
    /// "load older") so they can be opened like any other message.
    pub async fn search_server(&self, query: &str, limit: usize) -> Result<Vec<MessageSummary>> {
        let accounts: Vec<(AccountId, Arc<dyn MailProvider>)> =
            self.providers.read().unwrap().iter().map(|(k, v)| (k.clone(), Arc::clone(v))).collect();
        let mut out = Vec::new();
        let mut last_error = None;
        for (account_id, provider) in accounts {
            match provider.search(query, limit).await {
                Ok(hits) => {
                    for (folder_remote_id, m) in hits {
                        let Ok(folder) = self.store.get_folder(&folder_id(&account_id, &folder_remote_id)) else { continue };
                        self.store.insert_messages(&folder, std::slice::from_ref(&m))?;
                        if let Ok(summary) = self.store.get_message(&message_id(&folder.id, &m.remote_id)) {
                            out.push(summary);
                        }
                    }
                }
                Err(Error::Unsupported(_)) => {}
                Err(e) => {
                    warn!(account_id, error = %e, "server search failed");
                    last_error = Some(e);
                }
            }
        }
        if out.is_empty()
            && let Some(e) = last_error
        {
            return Err(e);
        }
        out.sort_by_key(|m| std::cmp::Reverse(m.date));
        out.dedup_by(|a, b| a.id == b.id);
        Ok(out)
    }

    // ------------------------------------------------------------------ rules

    /// Automatic replies of an account, read from the server.
    pub async fn auto_reply(&self, account_id: &str) -> Result<crate::model::AutoReply> {
        self.provider(account_id)?.auto_reply().await
    }

    /// Change the automatic replies of an account on the server.
    pub async fn set_auto_reply(&self, account_id: &str, reply: &crate::model::AutoReply) -> Result<()> {
        self.provider(account_id)?.set_auto_reply(reply).await
    }

    /// Rules the app runs itself (on mail arriving while it is running).
    pub fn rules(&self) -> Result<Vec<MailRule>> {
        Ok(self.store.setting("rules")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Rules of all kinds: the app's own and those the accounts' servers run
    /// (id `server:<account>:<id>`, folders as local ids).
    pub async fn all_rules(&self) -> Result<Vec<MailRule>> {
        let mut out = self.rules()?;
        for (account, rules) in self.server_rules().await {
            out.extend(rules.into_iter().map(|r| self.server_rule_to_local(&account, r)));
        }
        Ok(out)
    }

    /// Server rules per account whose server has them.
    async fn server_rules(&self) -> Vec<(String, Vec<MailRule>)> {
        let mut out = Vec::new();
        for (account, p) in self.all_providers() {
            match p.server_rules().await {
                Ok(rules) => out.push((account, rules)),
                Err(Error::Unsupported(_)) => {}
                Err(e) => warn!(account, error = %e, "server rules unavailable"),
            }
        }
        out
    }

    fn server_rule_to_local(&self, account: &str, mut r: MailRule) -> MailRule {
        r.id = format!("server:{account}:{}", r.id);
        r.account_id = Some(account.to_string());
        r.move_to = r.move_to.map(|remote| crate::model::folder_id(account, &remote));
        r
    }

    /// Saves the rule list: rules for one account whose server runs inbox
    /// rules go to that server (so they work while Ondura is closed); all
    /// others are run by the app. Server rules no longer in the list are
    /// deleted there.
    pub async fn save_all_rules(&self, rules: &[MailRule]) -> Result<()> {
        let servers = self.server_rules().await;
        let mut local = Vec::new();
        let mut kept: HashSet<(String, String)> = HashSet::new();
        for rule in rules {
            let server = rule.account_id.as_ref().filter(|a| rule.server_capable() && servers.iter().any(|(acc, _)| acc == *a));
            let Some(account) = server else {
                let mut r = rule.clone();
                if r.id.starts_with("server:") {
                    r.id = uuid::Uuid::new_v4().to_string();
                }
                local.push(r);
                continue;
            };
            let mut r = rule.clone();
            // An existing rule of this server keeps its id; others are new there.
            let prefix = format!("server:{account}:");
            r.id = rule.id.strip_prefix(&prefix).unwrap_or_default().to_string();
            if !r.id.is_empty() {
                kept.insert((account.clone(), r.id.clone()));
            }
            r.move_to = match &rule.move_to {
                Some(local_id) => Some(self.store.get_folder(local_id)?.remote_id),
                None => None,
            };
            self.provider(account)?.save_server_rule(&r).await?;
        }
        for (account, rules) in &servers {
            for r in rules {
                if !kept.contains(&(account.clone(), r.id.clone())) {
                    self.provider(account)?.delete_server_rule(&r.id).await?;
                }
            }
        }
        self.save_rules(&local)
    }

    pub fn save_rules(&self, rules: &[MailRule]) -> Result<()> {
        self.store.set_setting("rules", &serde_json::to_string(rules)?)
    }

    /// Apply the rules to newly arrived messages. Returns the ids that are
    /// still in the inbox afterwards (for the new-mail notification).
    async fn apply_rules(&self, message_ids: &[String]) -> Vec<String> {
        let rules = self.rules().unwrap_or_default();
        let mut remaining = Vec::new();
        for id in message_ids {
            let Ok(summary) = self.store.get_message(id) else { continue };
            if self.store.is_thread_ignored(&summary.account_id, &summary.thread_key).unwrap_or(false) {
                let _ = self.delete_message(id).await;
                continue;
            }
            let mut moved = false;
            for rule in rules.iter().filter(|r| r.matches(&summary)) {
                let result: Result<()> = async {
                    if rule.mark_read {
                        self.set_read(id, true).await?;
                    }
                    if rule.flag {
                        self.set_flagged(id, true).await?;
                    }
                    if let Some(c) = rule.category.as_deref().filter(|c| !c.trim().is_empty()) {
                        let current = self.store.get_message(id)?.categories;
                        let mut cats = current.clone();
                        cats.push(c.to_string());
                        self.set_categories(id, &cats).await?;
                    }
                    if rule.delete {
                        self.delete_message(id).await?;
                        moved = true;
                    } else if let Some(target) = rule.move_to.as_deref() {
                        self.move_message(id, target).await?;
                        moved = true;
                    }
                    Ok(())
                }
                .await;
                if let Err(e) = result {
                    warn!(rule = %rule.name, error = %e, "rule failed");
                }
                if rule.stop || moved {
                    break;
                }
            }
            if !moved {
                remaining.push(id.clone());
            }
        }
        remaining
    }

    pub async fn archive_message(&self, message_id: &str) -> Result<()> {
        let summary = self.store.get_message(message_id)?;
        let archive = self
            .store
            .folder_by_role(&summary.account_id, FolderRole::Archive)?
            .ok_or_else(|| Error::NotFound("Archivordner".into()))?;
        self.move_message(message_id, &archive.id).await
    }

    fn drop_draft(&self, draft_id: Option<&str>) -> Result<()> {
        if let Some(id) = draft_id
            && let Ok(summary) = self.store.get_message(id)
        {
            let folder = self.store.get_folder(&summary.folder_id)?;
            self.delete_permanently(&summary, &folder)?;
        }
        Ok(())
    }

    /// Queue a message for sending. Returns immediately; the result arrives
    /// as [`SyncEvent::MessageSent`] or [`SyncEvent::SendFailed`].
    /// Queues a message for sending; the id of the queued action.
    pub async fn send(&self, account_id: &str, message: &OutgoingMessage) -> Result<i64> {
        self.provider(account_id)?; // fail fast for unknown accounts
        self.drop_draft(message.draft_id.as_deref())?;
        if let Some(key) = &message.draft_key {
            self.finish_draft(account_id, key)?;
        }
        let mut send_at = message.send_at.map(|t| t.timestamp()).filter(|t| *t > now());
        // Much later: offered to the server right away (see `execute`), so it
        // goes out also while the app is closed. Short delays ("undo send")
        // stay here.
        if send_at.is_some_and(|t| t > now() + HAND_OFF_AFTER) {
            send_at = None;
        }
        let id = self.store.enqueue_op_at(account_id, None, None, &PendingOp::Send { message: message.clone() }, send_at)?;
        self.update_status(account_id, |_| {});
        self.flush.notify_one();
        Ok(id)
    }

    /// "Undo send": takes a message back that waits for its time to be sent
    /// (at least a second ahead, so it can't be on its way). The message,
    /// `None` when it is already being sent.
    pub fn unsend(&self, account_id: &str, op_id: i64) -> Result<Option<OutgoingMessage>> {
        let taken = self.store.take_scheduled_op(op_id, now() + 1)?;
        self.update_status(account_id, |_| {});
        Ok(match taken {
            Some(PendingOp::Send { message }) => Some(message),
            _ => None,
        })
    }

    /// Saves a draft. With a `draft_key` (a compose window) it replaces the
    /// window's previous save: queued saves not started yet are dropped, and
    /// the server copy of the last one is deleted once the new one is stored.
    pub async fn save_draft(&self, account_id: &str, message: &OutgoingMessage) -> Result<()> {
        self.provider(account_id)?;
        self.drop_draft(message.draft_id.as_deref())?;
        if let Some(key) = &message.draft_key {
            self.store.drop_queued_drafts(account_id, key)?;
        }
        self.enqueue(None, account_id, PendingOp::SaveDraft { message: message.clone() })
    }

    /// Ends a compose session (sent or discarded): its saved draft is
    /// deleted, and saves still queued or running are dropped.
    pub fn finish_draft(&self, account_id: &str, key: &str) -> Result<()> {
        self.store.drop_queued_drafts(account_id, key)?;
        let previous = self.store.draft_version(key)?.and_then(|(id, _)| id);
        self.store.set_draft_version(key, account_id, None, true)?;
        if let Some(id) = previous {
            self.delete_draft_copy(account_id, &id)?;
        }
        Ok(())
    }

    /// Deletes a saved copy of a compose draft (locally right away).
    fn delete_draft_copy(&self, account_id: &str, remote_id: &str) -> Result<()> {
        let Some(drafts) = self.store.folder_by_role(account_id, FolderRole::Drafts)? else {
            warn!(account_id, "no drafts folder to remove an old draft from");
            return Ok(());
        };
        match self.store.get_message(&message_id(&drafts.id, remote_id)) {
            Ok(summary) => self.delete_permanently(&summary, &drafts),
            Err(_) => {
                let op = PendingOp::Delete { folder_remote_id: drafts.remote_id.clone(), message_remote_id: remote_id.to_string() };
                self.store.enqueue_op(account_id, Some(&drafts.id), Some(remote_id), &op)?;
                self.flush.notify_one();
                Ok(())
            }
        }
    }

    /// The outbox: messages queued here, then those the server keeps to send
    /// later (left out while it can't be reached).
    pub async fn outbox(&self, account_id: &str) -> Result<Vec<OutboxItem>> {
        let mut items = self.local_outbox(account_id)?;
        if let Ok(provider) = self.provider(account_id) {
            for s in self.refresh_scheduled(account_id, &*provider).await {
                let to = s.to.split(',').map(str::trim).filter(|a| !a.is_empty()).map(|a| Address::new(None, a)).collect();
                let message = OutgoingMessage { subject: s.subject, to, ..Default::default() };
                items.push(OutboxItem { op_id: 0, message, error: None, send_at: Some(s.send_at), server_id: Some(s.id) });
            }
        }
        Ok(items)
    }

    /// The server's scheduled messages; their number goes into the status.
    async fn refresh_scheduled(&self, account_id: &str, provider: &dyn MailProvider) -> Vec<ServerScheduled> {
        let list = provider.scheduled().await.unwrap_or_else(|e| {
            debug!(account_id, error = %e, "scheduled messages not listed");
            Vec::new()
        });
        let count = list.len() as u32;
        if self.status.lock().unwrap().get(account_id).map_or(0, |s| s.scheduled) != count {
            self.update_status(account_id, |s| s.scheduled = count);
        }
        list
    }

    /// Takes a message back from the server's schedule; it is filed into
    /// Drafts there and shows up with the next sync of that folder.
    pub async fn cancel_scheduled(&self, account_id: &str, server_id: &str) -> Result<()> {
        let provider = self.provider(account_id)?;
        provider.cancel_scheduled(server_id).await?;
        self.refresh_scheduled(account_id, &*provider).await;
        if let Ok(Some(drafts)) = self.store.folder_by_role(account_id, FolderRole::Drafts) {
            let _ = self.sync_folder(&drafts.id).await;
        }
        Ok(())
    }

    fn local_outbox(&self, account_id: &str) -> Result<Vec<OutboxItem>> {
        Ok(self
            .store
            .due_ops(account_id, PARKED)?
            .into_iter()
            .filter_map(|(op_id, _, op)| match op {
                PendingOp::Send { message } => Some(OutboxItem { op_id, message, error: None, send_at: None, server_id: None }),
                _ => None,
            })
            .map(|mut item| {
                item.error = self.store.op_error(item.op_id).ok().flatten();
                item.send_at = self.store.op_send_at(item.op_id).ok().flatten().filter(|t| *t > now()).or_else(|| later(&item.message));
                item
            })
            .collect())
    }

    pub fn retry_pending(&self, account_id: &str) -> Result<()> {
        self.store.retry_ops_now(account_id)?;
        self.flush.notify_one();
        Ok(())
    }

    pub fn discard_op(&self, account_id: &str, op_id: i64) -> Result<()> {
        self.store.complete_op(op_id)?;
        self.update_status(account_id, |_| {});
        Ok(())
    }

    // ---------------------------------------------------------- queue flusher

    async fn resolve_attachments(&self, message: &OutgoingMessage) -> Result<Vec<ResolvedAttachment>> {
        let mut out = Vec::with_capacity(message.attachments.len());
        for a in &message.attachments {
            out.push(match a {
                OutgoingAttachment::File { path } => {
                    let data = tokio::fs::read(path)
                        .await
                        .map_err(|e| Error::Other(ondura_i18n::tr!("Anhang {0} konnte nicht gelesen werden: {1}", path, e)))?;
                    let name = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| ondura_i18n::tr!("Anhang"));
                    ResolvedAttachment { content_type: guess_content_type(&name).to_string(), name, data }
                }
                OutgoingAttachment::Message { message_id, attachment_id, name, content_type } => ResolvedAttachment {
                    data: self.get_attachment(message_id, attachment_id).await?,
                    name: name.clone(),
                    content_type: content_type.clone(),
                },
                OutgoingAttachment::Text { name, content_type, text } => ResolvedAttachment {
                    data: text.clone().into_bytes(),
                    name: name.clone(),
                    content_type: content_type.clone(),
                },
                OutgoingAttachment::Data { name, content_type, data } => {
                    use base64::Engine;
                    ResolvedAttachment {
                        data: base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| Error::Other(e.to_string()))?,
                        name: name.clone(),
                        content_type: if content_type.is_empty() { guess_content_type(name).to_string() } else { content_type.clone() },
                    }
                }
            });
        }
        Ok(out)
    }

    async fn execute(&self, account_id: &str, provider: &dyn MailProvider, op: &PendingOp) -> Result<()> {
        match op {
            PendingOp::SetFlags { folder_remote_id, message_remote_id, read, flagged } => {
                provider.set_flags(folder_remote_id, message_remote_id, *read, *flagged).await
            }
            PendingOp::Move { folder_remote_id, message_remote_id, target_folder_remote_id } => {
                provider.move_message(folder_remote_id, message_remote_id, target_folder_remote_id).await.map(|_| ())
            }
            PendingOp::Delete { folder_remote_id, message_remote_id } => provider.delete_message(folder_remote_id, message_remote_id).await,
            PendingOp::Send { message } => {
                let attachments = self.resolve_attachments(message).await?;
                if let Some(at) = later(message) {
                    if provider.send_later(message, &attachments, at).await? {
                        self.refresh_scheduled(account_id, provider).await;
                    } else {
                        // The server can't: the message waits here until then.
                        self.store.enqueue_op_at(account_id, None, None, op, Some(at))?;
                    }
                    return Ok(());
                }
                provider.send(message, &attachments).await
            }
            PendingOp::SaveDraft { message } => {
                let key = message.draft_key.as_deref();
                // Sent or discarded meanwhile: nothing to save any more.
                if let Some(k) = key
                    && matches!(self.store.draft_version(k)?, Some((_, true)))
                {
                    return Ok(());
                }
                let attachments = self.resolve_attachments(message).await?;
                let saved = provider.save_draft(message, &attachments).await?;
                if let Some(k) = key {
                    let (previous, finished) = self.store.draft_version(k)?.unwrap_or((None, false));
                    if finished {
                        // The session ended while this copy was being saved.
                        if let Some(id) = &saved {
                            self.delete_draft_copy(account_id, id)?;
                        }
                    } else {
                        self.store.set_draft_version(k, account_id, saved.as_deref(), false)?;
                        // The new copy is on the server: the previous one goes.
                        if let Some(prev) = previous.filter(|p| saved.as_ref() != Some(p)) {
                            self.delete_draft_copy(account_id, &prev)?;
                        }
                    }
                }
                Ok(())
            }
            PendingOp::SetCategories { folder_remote_id, message_remote_id, categories } => {
                provider.set_categories(folder_remote_id, message_remote_id, categories).await
            }
            PendingOp::SetFollowUp { folder_remote_id, message_remote_id, follow_up } => {
                provider.set_follow_up(folder_remote_id, message_remote_id, follow_up).await
            }
            PendingOp::MarkFolderRead { folder_remote_id } => provider.mark_folder_read(folder_remote_id).await,
            PendingOp::EmptyFolder { folder_remote_id, trash_remote_id } => provider.empty_folder(folder_remote_id, trash_remote_id.as_deref()).await,
        }
    }

    /// Send all due queued actions of an account to the server, in order.
    pub async fn flush_account(&self, account_id: &str) -> Result<()> {
        let lock = Self::lock_for(&self.flush_locks, account_id);
        let _guard = lock.lock().await;
        let Ok(provider) = self.provider(account_id) else { return Ok(()) };
        let ops = self.store.due_ops(account_id, now())?;
        if ops.is_empty() {
            return Ok(());
        }
        let mut resync = Vec::new();
        let mut targets: Vec<String> = Vec::new();
        for (id, attempts, op) in ops {
            match apart(self.execute(account_id, &*provider, &op)).await {
                Ok(()) => {
                    self.store.complete_op(id)?;
                    self.mark_reachable(account_id);
                    match &op {
                        // Handed to the server or put back until its time: not sent yet.
                        PendingOp::Send { message } if later(message).is_some() => {}
                        PendingOp::Send { message } => {
                            self.emit(SyncEvent::MessageSent { account_id: account_id.into(), subject: message.subject.clone() });
                            resync.push(FolderRole::Sent);
                        }
                        PendingOp::SaveDraft { .. } => resync.push(FolderRole::Drafts),
                        // Synced once after the batch: thousands of moves
                        // into "Deleted items" must not sync it thousands of times.
                        PendingOp::Move { target_folder_remote_id, .. } | PendingOp::EmptyFolder { trash_remote_id: Some(target_folder_remote_id), .. } => {
                            let fid = folder_id(account_id, target_folder_remote_id);
                            if !targets.contains(&fid) {
                                targets.push(fid);
                            }
                        }
                        _ => {}
                    }
                }
                Err(e @ (Error::Network(_) | Error::Auth(_))) => {
                    // Server unreachable or login broken: keep order, retry later.
                    self.store.retry_op_later(id, &e.to_string(), now() + backoff(attempts))?;
                    self.set_account_error(account_id, &e);
                    break;
                }
                // Deleting or moving a message the server no longer has
                // (deleted elsewhere meanwhile): nothing left to do.
                Err(Error::NotFound(_)) if matches!(op, PendingOp::Delete { .. } | PendingOp::Move { .. }) => {
                    self.store.complete_op(id)?;
                }
                Err(e) => match &op {
                    PendingOp::Send { message } | PendingOp::SaveDraft { message } => {
                        // Keep the message; the user can retry, edit or discard it.
                        self.store.retry_op_later(id, &e.to_string(), PARKED)?;
                        self.emit(SyncEvent::SendFailed { account_id: account_id.into(), subject: message.subject.clone(), message: e.to_string() });
                    }
                    _ => {
                        // The server refused (message gone etc.): drop the action
                        // and let the next sync restore the real state.
                        warn!(account_id, error = %e, kind = op.kind(), "queued action failed, dropping");
                        self.store.complete_op(id)?;
                        self.emit(SyncEvent::Error { account_id: account_id.into(), message: e.to_string() });
                    }
                },
            }
        }
        self.update_status(account_id, |_| {});
        for fid in targets {
            if self.store.get_folder(&fid).is_ok() {
                let _ = self.sync_folder(&fid).await;
            }
        }
        for role in resync {
            if let Ok(Some(f)) = self.store.folder_by_role(account_id, role) {
                let _ = self.sync_folder(&f.id).await;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::sync::atomic::{AtomicU32, Ordering};

    use async_trait::async_trait;
    use chrono::{DateTime, Utc};

    use super::*;
    use crate::provider::{FetchedBody, FolderChanges, RemoteMessage};

    /// Provider whose write operations fail with a network error until
    /// `failures` reaches zero; sends fail permanently if `reject_send`.
    struct Flaky {
        failures: AtomicU32,
        calls: AtomicU32,
        reject_send: bool,
    }

    #[async_trait]
    impl MailProvider for Flaky {
        async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
            Ok(vec![RemoteFolder {
                remote_id: "INBOX".into(),
                name: "Posteingang".into(),
                parent_remote_id: None,
                role: FolderRole::Inbox,
                unread_count: 1,
                total_count: 1,
                selectable: true,
            }])
        }
        async fn sync_folder(&self, _f: &RemoteFolder, _s: Option<&str>) -> Result<FolderChanges> {
            Ok(FolderChanges {
                upserted: vec![RemoteMessage {
                    remote_id: "1".into(),
                    subject: "Hallo".into(),
                    from: None,
                    to: vec![],
                    cc: vec![],
                    date: Utc::now(),
                    preview: "x".into(),
                    is_read: false,
                    is_flagged: false,
                    has_attachments: false,
                    importance: Importance::Normal,
                    internet_message_id: None,
                    categories: None,
                    focused: None,
                    follow_up: None,
                    sender_verified: false,
                }],
                new_state: Some("s".into()),
                ..Default::default()
            })
        }
        async fn fetch_body(&self, _f: &str, _m: &str) -> Result<FetchedBody> {
            Err(Error::Network("offline".into()))
        }
        async fn fetch_older(&self, _f: &RemoteFolder, _k: &HashSet<String>, _d: Option<DateTime<Utc>>, _l: usize) -> Result<Vec<RemoteMessage>> {
            Ok(vec![])
        }
        async fn fetch_attachment(&self, _f: &str, _m: &str, _a: &str) -> Result<Vec<u8>> {
            Err(Error::NotFound("x".into()))
        }
        async fn set_flags(&self, _f: &str, _m: &str, _r: Option<bool>, _fl: Option<bool>) -> Result<()> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if self.failures.load(Ordering::SeqCst) > 0 {
                self.failures.fetch_sub(1, Ordering::SeqCst);
                return Err(Error::Network("offline".into()));
            }
            Ok(())
        }
        async fn mark_folder_read(&self, _f: &str) -> Result<()> {
            Ok(())
        }
        async fn empty_folder(&self, _f: &str, _t: Option<&str>) -> Result<()> {
            Ok(())
        }
        async fn move_message(&self, _f: &str, _m: &str, _t: &str) -> Result<Option<String>> {
            Ok(None)
        }
        async fn delete_message(&self, _f: &str, _m: &str) -> Result<()> {
            Ok(())
        }
        async fn send(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<()> {
            if self.reject_send { Err(Error::Protocol("550 mailbox unavailable".into())) } else { Ok(()) }
        }
        async fn save_draft(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<Option<String>> {
            Ok(None)
        }
    }

    /// A server with one picture, which can be out of reach.
    struct Pictures {
        photo: Mutex<Result<Option<Photo>>>,
        asked: std::sync::atomic::AtomicU32,
    }

    #[async_trait::async_trait]
    impl MailProvider for Pictures {
        async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
            Ok(vec![])
        }
        async fn sync_folder(&self, _f: &RemoteFolder, _s: Option<&str>) -> Result<FolderChanges> {
            Ok(FolderChanges::default())
        }
        async fn fetch_body(&self, _f: &str, _m: &str) -> Result<FetchedBody> {
            Err(Error::NotFound("body".into()))
        }
        async fn fetch_older(&self, _f: &RemoteFolder, _k: &HashSet<String>, _d: Option<DateTime<Utc>>, _l: usize) -> Result<Vec<RemoteMessage>> {
            Ok(vec![])
        }
        async fn fetch_attachment(&self, _f: &str, _m: &str, _a: &str) -> Result<Vec<u8>> {
            Err(Error::NotFound("attachment".into()))
        }
        async fn set_flags(&self, _f: &str, m: &str, _r: Option<bool>, _fl: Option<bool>) -> Result<()> {
            panic!("{m}")
        }
        async fn mark_folder_read(&self, _f: &str) -> Result<()> {
            Ok(())
        }
        async fn empty_folder(&self, _f: &str, _t: Option<&str>) -> Result<()> {
            Ok(())
        }
        async fn move_message(&self, _f: &str, _m: &str, _t: &str) -> Result<Option<String>> {
            Ok(None)
        }
        async fn delete_message(&self, _f: &str, _m: &str) -> Result<()> {
            Ok(())
        }
        async fn send(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<()> {
            Ok(())
        }
        async fn save_draft(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<Option<String>> {
            Ok(None)
        }
        async fn person_photo(&self, _email: &str) -> Result<Option<Photo>> {
            self.asked.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            match &*self.photo.lock().unwrap() {
                Ok(p) => Ok(p.clone()),
                Err(_) => Err(Error::Network("offline".into())),
            }
        }
    }

    #[tokio::test]
    async fn pictures_are_there_before_the_server_answers() {
        let photo = |d: &str| Photo { content_type: "image/png".into(), data: d.into() };
        let server = Arc::new(Pictures { photo: Mutex::new(Ok(Some(photo("one")))), asked: Default::default() });
        let dir = std::env::temp_dir().join(format!("ondura-engine-photos-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("photos.sqlite");
        let start = |known: bool| {
            let engine = SyncEngine::with_photos(Arc::new(Store::open_in_memory().unwrap()), Arc::new(PhotoCache::open(&path)));
            if known {
                engine.register("a", server.clone(), false);
            }
            engine
        };
        let kept = |p: Option<Photo>, fresh| Some(Kept { photo: p, fresh });
        assert_eq!(start(true).kept_person_photo("a@b.c"), None);
        assert_eq!(start(true).person_photo("A@b.c ").await, kept(Some(photo("one")), true));
        // The next start has it without asking, even before the accounts are ready.
        assert_eq!(start(false).kept_person_photo("a@b.c"), kept(Some(photo("one")), true));
        assert_eq!(start(true).person_photo("a@b.c").await, kept(Some(photo("one")), true));
        assert_eq!(server.asked.load(std::sync::atomic::Ordering::Relaxed), 1);

        let age = || rusqlite::Connection::open(&path).unwrap().execute("UPDATE photos SET checked = 0", []).unwrap();
        // Out of reach: the picture stays, and is asked for again.
        age();
        *server.photo.lock().unwrap() = Err(Error::Network("offline".into()));
        assert_eq!(start(true).person_photo("a@b.c").await, kept(Some(photo("one")), false));
        assert_eq!(start(false).person_photo("a@b.c").await, kept(Some(photo("one")), false));
        // Changed, then removed.
        *server.photo.lock().unwrap() = Ok(Some(photo("two")));
        assert_eq!(start(true).person_photo("a@b.c").await, kept(Some(photo("two")), true));
        age();
        *server.photo.lock().unwrap() = Ok(None);
        assert_eq!(start(true).person_photo("a@b.c").await, kept(None, true));
        assert_eq!(start(false).kept_person_photo("a@b.c"), kept(None, true));
        let _ = std::fs::remove_dir_all(dir);
    }

    async fn setup(provider: Arc<Flaky>) -> (Arc<SyncEngine>, Arc<Store>, MessageId) {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .upsert_account(&Account {
                id: "a".into(),
                display_name: "A".into(),
                email: "a@b.c".into(),
                kind: AccountKind::Ews(EwsConfig { url: "x".into(), username: "u".into(), mailbox: None, product: None }),
                color: None,
                signature: None,
                dav: None,
            })
            .unwrap();
        let engine = SyncEngine::new(store.clone());
        engine.register("a", provider, false);
        engine.sync_account("a").await.unwrap(); // body prefetch fails quietly
        let inbox = store.folder_by_role("a", FolderRole::Inbox).unwrap().unwrap();
        let id = message_id(&inbox.id, "1");
        assert!(store.message_exists(&id).unwrap());
        (engine, store, id)
    }

    #[tokio::test]
    async fn queued_actions_survive_network_errors() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(1), calls: AtomicU32::new(0), reject_send: false });
        let (engine, store, id) = setup(provider.clone()).await;

        engine.set_read(&id, true).await.unwrap();
        assert!(store.get_message(&id).unwrap().is_read, "applied locally at once");

        engine.flush_account("a").await.unwrap();
        assert_eq!(store.op_counts("a").unwrap().pending, 1, "kept after a network error");
        assert!(engine.statuses()[0].error.is_some(), "account shows the error");

        // A sync before the retry must not undo the local change.
        let inbox = store.folder_by_role("a", FolderRole::Inbox).unwrap().unwrap();
        engine.sync_folder(&inbox.id).await.unwrap();
        assert!(store.get_message(&id).unwrap().is_read);

        engine.retry_pending("a").unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(store.op_counts("a").unwrap().pending, 0);
        assert_eq!(provider.calls.load(Ordering::SeqCst), 2);
    }

    /// A server with one folder whose mail makes the program stumble.
    struct Stumbling;

    #[async_trait]
    impl MailProvider for Stumbling {
        async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
            let folder = |id: &str, role| RemoteFolder { remote_id: id.into(), name: id.into(), parent_remote_id: None, role, unread_count: 0, total_count: 1, selectable: true };
            Ok(vec![folder("INBOX", FolderRole::Inbox), folder("Archiv", FolderRole::Archive)])
        }
        async fn sync_folder(&self, f: &RemoteFolder, _s: Option<&str>) -> Result<FolderChanges> {
            assert!(f.remote_id != "INBOX", "a mail nobody thought of");
            Ok(FolderChanges { upserted: vec![remote("1", "Hallo")], new_state: Some("s".into()), ..Default::default() })
        }
        async fn fetch_body(&self, _f: &str, _m: &str) -> Result<FetchedBody> {
            Err(Error::NotFound("body".into()))
        }
        async fn fetch_older(&self, _f: &RemoteFolder, _k: &HashSet<String>, _d: Option<DateTime<Utc>>, _l: usize) -> Result<Vec<RemoteMessage>> {
            Ok(vec![])
        }
        async fn fetch_attachment(&self, _f: &str, _m: &str, _a: &str) -> Result<Vec<u8>> {
            Err(Error::NotFound("attachment".into()))
        }
        async fn set_flags(&self, _f: &str, m: &str, _r: Option<bool>, _fl: Option<bool>) -> Result<()> {
            panic!("{m}")
        }
        async fn mark_folder_read(&self, _f: &str) -> Result<()> {
            Ok(())
        }
        async fn empty_folder(&self, _f: &str, _t: Option<&str>) -> Result<()> {
            Ok(())
        }
        async fn move_message(&self, _f: &str, _m: &str, _t: &str) -> Result<Option<String>> {
            Ok(None)
        }
        async fn delete_message(&self, _f: &str, _m: &str) -> Result<()> {
            Ok(())
        }
        async fn send(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<()> {
            Ok(())
        }
        async fn save_draft(&self, _m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<Option<String>> {
            Ok(None)
        }
    }

    #[tokio::test]
    async fn one_mail_does_not_stop_the_sync() {
        let store = Arc::new(Store::open_in_memory().unwrap());
        let kind = AccountKind::Ews(EwsConfig { url: "x".into(), username: "u".into(), mailbox: None, product: None });
        store.upsert_account(&Account { id: "a".into(), display_name: "A".into(), email: "a@b.c".into(), kind, color: None, signature: None, dav: None }).unwrap();
        let engine = SyncEngine::new(store.clone());
        engine.register("a", Arc::new(Stumbling), false);
        assert!(engine.sync_account("a").await.is_err(), "the inbox failed");
        let archive = store.folder_by_role("a", FolderRole::Archive).unwrap().unwrap();
        let id = message_id(&archive.id, "1");
        assert!(store.message_exists(&id).unwrap(), "the other folders are synced");
        assert!(!engine.statuses()[0].syncing);
        // Nor does an action the server's adapter can't carry out.
        engine.set_flagged(&id, true).await.unwrap();
        engine.set_read(&id, false).await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(store.op_counts("a").unwrap().pending, 0);
    }

    #[tokio::test]
    async fn blocks_only_real_addresses() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(0), calls: AtomicU32::new(0), reject_send: false });
        let (engine, store, _) = setup(provider).await;
        let mut folders = provider_folders();
        folders.push(RemoteFolder { remote_id: "Junk".into(), name: "Junk".into(), parent_remote_id: None, role: FolderRole::Junk, unread_count: 0, total_count: 0, selectable: true });
        store.sync_folders("a", &folders).unwrap();
        let inbox = store.folder_by_role("a", FolderRole::Inbox).unwrap().unwrap();
        let from = |id: &str, email: &str| RemoteMessage { from: Some(Address::new(None, email)), ..remote(id, "x") };
        store.insert_messages(&inbox, &[from("10", "e"), from("11", ""), from("12", "spam@example.com")]).unwrap();
        assert!(engine.block_sender(&message_id(&inbox.id, "10")).await.is_err());
        assert!(engine.block_sender(&message_id(&inbox.id, "11")).await.is_err());
        assert!(engine.rules().unwrap().is_empty());
        engine.block_sender(&message_id(&inbox.id, "12")).await.unwrap();
        assert_eq!(engine.rules().unwrap().len(), 1);
    }

    fn provider_folders() -> Vec<RemoteFolder> {
        vec![RemoteFolder { remote_id: "INBOX".into(), name: "Posteingang".into(), parent_remote_id: None, role: FolderRole::Inbox, unread_count: 1, total_count: 1, selectable: true }]
    }

    #[tokio::test]
    async fn whole_account_marked_read() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(0), calls: AtomicU32::new(0), reject_send: false });
        let (engine, store, id) = setup(provider).await;
        assert!(!store.get_message(&id).unwrap().is_read);
        let n = engine.mark_account_read("a").await.unwrap();
        assert_eq!(n, 1, "only folders with unread messages");
        assert!(store.get_message(&id).unwrap().is_read);
        assert!(store.list_folders("a").unwrap().iter().all(|f| f.unread_count == 0));
        assert_eq!(store.op_counts("a").unwrap().pending, 1);
        assert_eq!(engine.mark_account_read("a").await.unwrap(), 0, "nothing left to mark");
    }

    #[tokio::test]
    async fn bulk_delete_skips_messages_already_gone() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(0), calls: AtomicU32::new(0), reject_send: false });
        let (engine, store, id) = setup(provider).await;
        let mut events = engine.subscribe();
        let ids = vec![id.clone(), "gone-meanwhile".to_string(), id.clone()];
        let out = engine.bulk_messages(&ids, BulkAction::Delete).await.unwrap();
        assert_eq!((out.done, out.failed), (3, 0));
        assert!(!store.message_exists(&id).unwrap());
        assert_eq!(store.op_counts("a").unwrap().pending, 1, "one queued action per message");
        let mut folder_events = 0;
        while let Ok(e) = events.try_recv() {
            if matches!(e, SyncEvent::FolderUpdated { .. }) {
                folder_events += 1;
            }
        }
        assert_eq!(folder_events, 1, "one refresh for the whole batch");
    }

    #[tokio::test]
    async fn undo_send_takes_a_waiting_message_back() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(0), calls: AtomicU32::new(0), reject_send: false });
        let (engine, _, _) = setup(provider.clone()).await;
        let later = chrono::Utc::now() + chrono::Duration::seconds(10);
        let msg = OutgoingMessage { subject: "Doch nicht".into(), to: vec![Address::new(None, "x@y.z")], send_at: Some(later), ..Default::default() };
        let op = engine.send("a", &msg).await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(provider.calls.load(Ordering::SeqCst), 0, "waits for its time");
        let back = engine.unsend("a", op).unwrap().expect("taken back");
        assert_eq!(back.subject, "Doch nicht");
        assert!(engine.outbox("a").await.unwrap().is_empty());
        assert!(engine.unsend("a", op).unwrap().is_none(), "only once");

        // A message without a time is on its way and stays.
        let now = engine.send("a", &OutgoingMessage { send_at: None, ..msg }).await.unwrap();
        assert!(engine.unsend("a", now).unwrap().is_none());
    }

    #[tokio::test]
    async fn refused_messages_stay_in_the_outbox() {
        let provider = Arc::new(Flaky { failures: AtomicU32::new(0), calls: AtomicU32::new(0), reject_send: true });
        let (engine, store, _) = setup(provider).await;
        let mut events = engine.subscribe();

        let msg = OutgoingMessage { subject: "Wichtig".into(), to: vec![Address::new(None, "x@y.z")], ..Default::default() };
        engine.send("a", &msg).await.unwrap();
        engine.flush_account("a").await.unwrap();

        let outbox = engine.outbox("a").await.unwrap();
        assert_eq!(outbox.len(), 1);
        assert!(outbox[0].error.as_deref().unwrap().contains("550"));
        assert_eq!(store.op_counts("a").unwrap().outbox, 1);
        let mut failed = false;
        while let Ok(e) = events.try_recv() {
            failed |= matches!(e, SyncEvent::SendFailed { .. });
        }
        assert!(failed, "SendFailed event emitted");

        // Parked: not retried automatically …
        engine.flush_account("a").await.unwrap();
        assert_eq!(engine.outbox("a").await.unwrap().len(), 1);
        // … and can be discarded.
        engine.discard_op("a", outbox[0].op_id).unwrap();
        assert!(engine.outbox("a").await.unwrap().is_empty());
    }

    /// Server with a drafts folder that keeps what was saved.
    #[derive(Default)]
    struct DraftServer {
        next: AtomicU32,
        drafts: Mutex<Vec<(String, String)>>,
        saves: AtomicU32,
        sent: Mutex<Vec<String>>,
        /// Ends compose session "k" while a save is running (send/discard race).
        end_during_save: Mutex<Option<Arc<Store>>>,
        /// Sends later itself: what it keeps, as (id, subject, time).
        schedules: bool,
        kept: Mutex<Vec<(String, String, i64)>>,
    }

    fn remote(id: &str, subject: &str) -> RemoteMessage {
        RemoteMessage {
            remote_id: id.into(),
            subject: subject.into(),
            from: None,
            to: vec![],
            cc: vec![],
            date: Utc::now(),
            preview: String::new(),
            is_read: true,
            is_flagged: false,
            has_attachments: false,
            importance: Importance::Normal,
            internet_message_id: None,
            categories: None,
            focused: None,
            follow_up: None,
            sender_verified: false,
        }
    }

    #[async_trait]
    impl MailProvider for DraftServer {
        async fn list_folders(&self) -> Result<Vec<RemoteFolder>> {
            Ok(vec![RemoteFolder { remote_id: "Drafts".into(), name: "Entwürfe".into(), parent_remote_id: None, role: FolderRole::Drafts, unread_count: 0, total_count: 0, selectable: true }])
        }
        async fn sync_folder(&self, _f: &RemoteFolder, _s: Option<&str>) -> Result<FolderChanges> {
            let drafts = self.drafts.lock().unwrap().clone();
            Ok(FolderChanges {
                upserted: drafts.iter().map(|(id, subject)| remote(id, subject)).collect(),
                present: Some(drafts.iter().map(|(id, _)| id.clone()).collect()),
                new_state: Some("s".into()),
                ..Default::default()
            })
        }
        async fn fetch_body(&self, _f: &str, _m: &str) -> Result<FetchedBody> {
            Err(Error::NotFound("body".into()))
        }
        async fn fetch_older(&self, _f: &RemoteFolder, _k: &HashSet<String>, _d: Option<DateTime<Utc>>, _l: usize) -> Result<Vec<RemoteMessage>> {
            Ok(vec![])
        }
        async fn fetch_attachment(&self, _f: &str, _m: &str, _a: &str) -> Result<Vec<u8>> {
            Err(Error::NotFound("attachment".into()))
        }
        async fn set_flags(&self, _f: &str, _m: &str, _r: Option<bool>, _fl: Option<bool>) -> Result<()> {
            Ok(())
        }
        async fn mark_folder_read(&self, _f: &str) -> Result<()> {
            Ok(())
        }
        async fn empty_folder(&self, _f: &str, _t: Option<&str>) -> Result<()> {
            Ok(())
        }
        async fn move_message(&self, _f: &str, _m: &str, _t: &str) -> Result<Option<String>> {
            Ok(None)
        }
        async fn delete_message(&self, _f: &str, m: &str) -> Result<()> {
            self.drafts.lock().unwrap().retain(|(id, _)| id != m);
            Ok(())
        }
        async fn send(&self, m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<()> {
            self.sent.lock().unwrap().push(m.subject.clone());
            Ok(())
        }
        async fn send_later(&self, m: &OutgoingMessage, _a: &[ResolvedAttachment], at: i64) -> Result<bool> {
            if self.schedules {
                let id = format!("s{}", self.next.fetch_add(1, Ordering::SeqCst));
                self.kept.lock().unwrap().push((id, m.subject.clone(), at));
            }
            Ok(self.schedules)
        }
        async fn scheduled(&self) -> Result<Vec<ServerScheduled>> {
            let kept = self.kept.lock().unwrap();
            Ok(kept.iter().map(|(id, subject, at)| ServerScheduled { id: id.clone(), send_at: *at, subject: subject.clone(), to: "x@y.z, v@w.x".into() }).collect())
        }
        async fn cancel_scheduled(&self, id: &str) -> Result<()> {
            let mut kept = self.kept.lock().unwrap();
            let Some(i) = kept.iter().position(|k| k.0 == id) else { return Err(Error::NotFound(id.into())) };
            let (_, subject, _) = kept.remove(i);
            self.drafts.lock().unwrap().push((id.to_string(), subject));
            Ok(())
        }
        async fn save_draft(&self, m: &OutgoingMessage, _a: &[ResolvedAttachment]) -> Result<Option<String>> {
            self.saves.fetch_add(1, Ordering::SeqCst);
            let id = format!("d{}", self.next.fetch_add(1, Ordering::SeqCst));
            self.drafts.lock().unwrap().push((id.clone(), m.subject.clone()));
            if let Some(store) = self.end_during_save.lock().unwrap().as_ref() {
                store.set_draft_version("k", "a", None, true).unwrap();
            }
            Ok(Some(id))
        }
    }

    async fn draft_setup() -> (Arc<SyncEngine>, Arc<Store>, Arc<DraftServer>) {
        draft_setup_with(false).await
    }

    async fn draft_setup_with(schedules: bool) -> (Arc<SyncEngine>, Arc<Store>, Arc<DraftServer>) {
        let store = Arc::new(Store::open_in_memory().unwrap());
        store
            .upsert_account(&Account {
                id: "a".into(),
                display_name: "A".into(),
                email: "a@b.c".into(),
                kind: AccountKind::Ews(EwsConfig { url: "x".into(), username: "u".into(), mailbox: None, product: None }),
                color: None,
                signature: None,
                dav: None,
            })
            .unwrap();
        let server = Arc::new(DraftServer { schedules, ..Default::default() });
        let engine = SyncEngine::new(store.clone());
        engine.register("a", server.clone(), false);
        engine.sync_account("a").await.unwrap();
        (engine, store, server)
    }

    fn draft(key: &str, subject: &str) -> OutgoingMessage {
        OutgoingMessage { draft_key: Some(key.into()), subject: subject.into(), to: vec![Address::new(None, "x@y.z")], ..Default::default() }
    }

    fn server_drafts(server: &DraftServer) -> Vec<String> {
        server.drafts.lock().unwrap().iter().map(|(_, s)| s.clone()).collect()
    }

    #[tokio::test]
    async fn compose_drafts_replace_each_other() {
        let (engine, store, server) = draft_setup().await;
        engine.save_draft("a", &draft("k1", "Version 1")).await.unwrap();
        engine.flush_account("a").await.unwrap();
        engine.save_draft("a", &draft("k1", "Version 2")).await.unwrap();
        engine.flush_account("a").await.unwrap();
        engine.flush_account("a").await.unwrap(); // the queued delete of version 1
        assert_eq!(server_drafts(&server), ["Version 2"]);
        let drafts = store.folder_by_role("a", FolderRole::Drafts).unwrap().unwrap();
        let local: Vec<String> = store.list_messages(&drafts.id, 0, 10).unwrap().into_iter().map(|m| m.subject).collect();
        assert_eq!(local, ["Version 2"]);

        // Several saves while offline (or before the next flush): only the last is sent.
        let before = server.saves.load(Ordering::SeqCst);
        engine.save_draft("a", &draft("k1", "Version 3")).await.unwrap();
        engine.save_draft("a", &draft("k1", "Version 4")).await.unwrap();
        engine.flush_account("a").await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(server.saves.load(Ordering::SeqCst) - before, 1);
        assert_eq!(server_drafts(&server), ["Version 4"]);

        // Another compose window keeps its own draft.
        engine.save_draft("a", &draft("k2", "Andere")).await.unwrap();
        engine.flush_account("a").await.unwrap();

        // Sending removes the draft of that window only.
        engine.send("a", &draft("k1", "Version 5")).await.unwrap();
        engine.flush_account("a").await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(server_drafts(&server), ["Andere"]);
        assert_eq!(*server.sent.lock().unwrap(), ["Version 5"]);

        // Discarding removes it as well; a late save of an ended window is ignored.
        engine.finish_draft("a", "k2").unwrap();
        engine.flush_account("a").await.unwrap();
        assert!(server_drafts(&server).is_empty());
        engine.store.enqueue_op("a", None, None, &PendingOp::SaveDraft { message: draft("k2", "Zu spät") }).unwrap();
        engine.flush_account("a").await.unwrap();
        assert!(server_drafts(&server).is_empty());
    }

    #[tokio::test]
    async fn a_draft_saved_while_the_window_is_sent_is_removed() {
        let (engine, store, server) = draft_setup().await;
        *server.end_during_save.lock().unwrap() = Some(store.clone());
        engine.save_draft("a", &draft("k", "Entwurf")).await.unwrap();
        engine.flush_account("a").await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert_eq!(server.saves.load(Ordering::SeqCst), 1);
        assert!(server_drafts(&server).is_empty(), "{:?}", server_drafts(&server));
    }

    #[tokio::test]
    async fn categories_renamed_and_deleted_on_messages() {
        let (engine, store, server) = draft_setup().await;
        server.drafts.lock().unwrap().push(("m1".into(), "Mit Kategorie".into()));
        let drafts = store.folder_by_role("a", FolderRole::Drafts).unwrap().unwrap();
        engine.sync_folder(&drafts.id).await.unwrap();
        let m = store.list_messages(&drafts.id, 0, 10).unwrap().remove(0);
        engine.set_categories(&m.id, &["Kunde".into(), "Wichtig".into()]).await.unwrap();
        engine.flush_account("a").await.unwrap();

        // A server without a category list: messages are changed one by one.
        engine.upsert_category("Kunde", Some("#3aa655")).await.unwrap();
        engine.rename_category("kunde", "Kunde A").await.unwrap();
        assert_eq!(store.get_message(&m.id).unwrap().categories, ["Kunde A", "Wichtig"]);
        assert_eq!(store.op_counts("a").unwrap().pending, 1, "queued for the server");
        let list = engine.category_list().await.unwrap();
        assert_eq!(list.iter().find(|c| c.name == "Kunde A").unwrap().color.as_deref(), Some("#3aa655"), "colour moves with the name");
        assert!(!list.iter().any(|c| c.name == "Kunde"));

        engine.delete_category("Wichtig").await.unwrap();
        assert_eq!(store.get_message(&m.id).unwrap().categories, ["Kunde A"]);
        assert!(!engine.category_list().await.unwrap().iter().any(|c| c.name == "Wichtig"));
    }

    #[tokio::test]
    async fn much_later_waits_here_when_the_server_cannot() {
        let (engine, _store, server) = draft_setup().await;
        let at = Utc::now() + chrono::Duration::hours(2);
        let msg = OutgoingMessage { subject: "Morgen".into(), to: vec![Address::new(None, "x@y.z")], send_at: Some(at), ..Default::default() };

        // This server can't: the message waits here, nothing goes out.
        engine.send("a", &msg).await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert!(server.sent.lock().unwrap().is_empty());
        let outbox = engine.outbox("a").await.unwrap();
        assert_eq!(outbox.len(), 1);
        assert_eq!(outbox[0].send_at, Some(at.timestamp()));
        assert!(outbox[0].server_id.is_none());
        engine.discard_op("a", outbox[0].op_id).unwrap();
    }

    #[tokio::test]
    async fn the_server_keeps_messages_sent_much_later() {
        let (engine, _store, server) = draft_setup_with(true).await;
        let mut events = engine.subscribe();
        let at = Utc::now() + chrono::Duration::hours(2);
        let msg = OutgoingMessage { subject: "Morgen".into(), to: vec![Address::new(None, "x@y.z")], send_at: Some(at), ..Default::default() };
        engine.send("a", &msg).await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert!(server.sent.lock().unwrap().is_empty());
        assert_eq!(server.kept.lock().unwrap().len(), 1);
        while let Ok(e) = events.try_recv() {
            assert!(!matches!(e, SyncEvent::MessageSent { .. }), "not sent yet");
        }
        assert_eq!(engine.statuses()[0].scheduled, 1);

        let outbox = engine.outbox("a").await.unwrap();
        assert_eq!(outbox.len(), 1);
        assert_eq!(outbox[0].message.to.len(), 2);
        assert_eq!(outbox[0].send_at, Some(at.timestamp()));
        let id = outbox[0].server_id.clone().expect("kept by the server");

        // Taken back: a draft again.
        engine.cancel_scheduled("a", &id).await.unwrap();
        assert!(engine.outbox("a").await.unwrap().is_empty());
        assert_eq!(engine.statuses()[0].scheduled, 0);
        assert_eq!(server.drafts.lock().unwrap().len(), 1);

        // "Undo send" delays stay here.
        let soon = OutgoingMessage { send_at: Some(Utc::now() + chrono::Duration::seconds(10)), ..msg };
        engine.send("a", &soon).await.unwrap();
        engine.flush_account("a").await.unwrap();
        assert!(server.kept.lock().unwrap().is_empty());
        assert_eq!(engine.outbox("a").await.unwrap().len(), 1);
    }
}
