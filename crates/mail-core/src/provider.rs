//! The abstraction every protocol adapter implements.

use std::collections::HashSet;
use std::time::Duration;

use async_trait::async_trait;
use chrono::{DateTime, Utc};

use crate::error::{Error, Result};
use crate::model::{Address, AutoReply, CategoryDef, DirectoryEntry, MailRule, OrgInfo, Photo, Quota, FolderRole, FollowUp, Importance, MessageBody, OutgoingMessage, ResolvedAttachment};

/// A message the server keeps to send later.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerScheduled {
    pub id: String,
    /// Unix seconds.
    pub send_at: i64,
    pub subject: String,
    /// The recipients as the server lists them.
    pub to: String,
}

/// What a mailbox import knows about a message besides its source.
#[derive(Debug, Clone, Default)]
pub struct ImportMeta {
    pub read: bool,
    pub flagged: bool,
    pub answered: bool,
    pub draft: bool,
    /// Arrival time in the old mailbox; `None`: the message's `Date:`.
    pub received: Option<DateTime<Utc>>,
    pub categories: Vec<String>,
}

/// A folder as reported by the server.
#[derive(Debug, Clone)]
pub struct RemoteFolder {
    pub remote_id: String,
    pub name: String,
    pub parent_remote_id: Option<String>,
    pub role: FolderRole,
    pub unread_count: u32,
    pub total_count: u32,
    /// `false` for IMAP `\Noselect` containers.
    pub selectable: bool,
}

/// A message header as reported by the server.
#[derive(Debug, Clone)]
pub struct RemoteMessage {
    pub remote_id: String,
    pub subject: String,
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub date: DateTime<Utc>,
    /// May be empty; the engine fills it in once the body is downloaded.
    pub preview: String,
    pub is_read: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
    pub importance: Importance,
    pub internet_message_id: Option<String>,
    /// `None` = the adapter does not know categories; local ones are kept.
    pub categories: Option<Vec<String>>,
    /// Server-side focused inbox classification (Microsoft 365), if any.
    pub focused: Option<bool>,
    /// Follow-up dates and completion; `None` = the protocol has none
    /// (IMAP), the local ones are kept.
    pub follow_up: Option<FollowUp>,
    /// The sender's domain passed DMARC under an enforcing policy, as the
    /// server checked at delivery (Ondura Server): its BIMI logo may show.
    pub sender_verified: bool,
}

/// Partial flag information (used for incremental flag refreshes where the
/// adapter does not resend the full header).
#[derive(Debug, Clone)]
pub struct RemoteFlags {
    pub remote_id: String,
    pub is_read: bool,
    pub is_flagged: bool,
}

/// Result of one incremental folder synchronisation.
#[derive(Debug, Default)]
pub struct FolderChanges {
    /// New or changed messages.
    pub upserted: Vec<RemoteMessage>,
    /// Flag-only updates for already known messages.
    pub flags: Vec<RemoteFlags>,
    /// Remote ids that were deleted / moved away.
    pub removed: Vec<String>,
    /// If set, this is the authoritative list of remote ids still present in
    /// the synced window; every other local message gets removed.
    pub present: Option<Vec<String>>,
    /// If `true` all local messages of the folder are dropped before applying.
    pub reset: bool,
    /// Opaque state to pass into the next `sync_folder` call.
    pub new_state: Option<String>,
    /// Remote ids of every unread message of the folder on the server (not
    /// only the synced window), when the adapter can list them cheaply. The
    /// unread count is then derived from them, and unread mail outside the
    /// window is fetched so it shows up in the list.
    pub unread: Option<Vec<String>>,
}

/// Body fetched from the server, optionally with the raw RFC 5322 source
/// (IMAP), which is kept so attachments can be served offline.
#[derive(Debug)]
pub struct FetchedBody {
    pub body: MessageBody,
    pub raw: Option<Vec<u8>>,
    /// Sender/recipients taken from the full message, for adapters whose
    /// list view lacks them (EWS returns no recipient addresses there).
    pub recipients: Option<Recipients>,
}

#[derive(Debug, Clone)]
pub struct Recipients {
    pub from: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
}

/// How much is downloaded ahead at a time. Everybody can send mails, and
/// large ones: what doesn't fit follows with the next sync, a message over
/// [`Ahead::MESSAGE`] only comes when it is opened.
pub struct Ahead(u64);

impl Default for Ahead {
    fn default() -> Self {
        Self(100 << 20)
    }
}

impl Ahead {
    pub const MESSAGE: u64 = 40 << 20;

    /// Whether a message of `size` bytes still fits; it then counts.
    pub fn takes(&mut self, size: u64) -> bool {
        let fits = size <= Self::MESSAGE && size <= self.0;
        self.0 -= if fits { size } else { 0 };
        fits
    }

    /// What to download now, in requests for at most `most` messages and
    /// [`Self::MESSAGE`] bytes each.
    pub fn requests<T: Clone>(ids: &[T], most: usize, size: impl Fn(&T) -> u64) -> Vec<Vec<T>> {
        let mut ahead = Self::default();
        let mut out: Vec<Vec<T>> = Vec::new();
        let mut room = 0;
        for id in ids {
            let size = size(id);
            if !ahead.takes(size) {
                continue;
            }
            match out.last_mut() {
                Some(request) if request.len() < most && size <= room => {
                    request.push(id.clone());
                    room -= size;
                }
                _ => {
                    out.push(vec![id.clone()]);
                    room = Self::MESSAGE - size;
                }
            }
        }
        out
    }
}

/// Adds a body of [`MailProvider::fetch_bodies`]; `false` when the rest has
/// to wait because the server can't be reached. A single message that can't
/// be read doesn't keep the others from coming.
pub fn add_body(out: &mut Vec<(String, FetchedBody)>, id: &str, body: Result<FetchedBody>) -> Result<bool> {
    match body {
        Ok(b) => out.push((id.to_string(), b)),
        Err(e @ (Error::Network(_) | Error::Auth(_))) => return if out.is_empty() { Err(e) } else { Ok(false) },
        Err(e) => tracing::debug!(id, error = %e, "body not downloaded ahead"),
    }
    Ok(true)
}

#[async_trait]
pub trait MailProvider: Send + Sync {
    /// List all folders of the account.
    async fn list_folders(&self) -> Result<Vec<RemoteFolder>>;

    /// Incrementally synchronise a folder. `state` is whatever this adapter
    /// returned as `new_state` last time (or `None` for the initial sync).
    async fn sync_folder(&self, folder: &RemoteFolder, state: Option<&str>) -> Result<FolderChanges>;

    /// Download the full body of a message.
    async fn fetch_body(&self, folder_remote_id: &str, message_remote_id: &str) -> Result<FetchedBody>;

    /// Download several bodies at once (used for prefetching). The default
    /// implementation fetches them one by one; adapters override it with a
    /// single round trip where the protocol allows. Large ones may be left
    /// out: those come with `fetch_body`.
    async fn fetch_bodies(&self, folder_remote_id: &str, message_remote_ids: &[String]) -> Result<Vec<(String, FetchedBody)>> {
        let mut out = Vec::with_capacity(message_remote_ids.len());
        for id in message_remote_ids {
            if !add_body(&mut out, id, self.fetch_body(folder_remote_id, id).await)? {
                break;
            }
        }
        Ok(out)
    }

    /// Messages older than the ones synced so far ("load more").
    /// `known` are the remote ids already stored locally, `oldest_date` the
    /// date of the oldest of them.
    async fn fetch_older(
        &self,
        folder: &RemoteFolder,
        known: &HashSet<String>,
        oldest_date: Option<DateTime<Utc>>,
        limit: usize,
    ) -> Result<Vec<RemoteMessage>>;

    /// Headers of the given messages (unread mail outside the synced window).
    async fn fetch_messages(&self, _folder: &RemoteFolder, _message_remote_ids: &[String]) -> Result<Vec<RemoteMessage>> {
        Err(Error::Unsupported("fetch_messages".into()))
    }

    /// Download an attachment that is not available from a stored raw message.
    async fn fetch_attachment(&self, folder_remote_id: &str, message_remote_id: &str, attachment_id: &str) -> Result<Vec<u8>>;

    /// Change the read / flagged state; `None` leaves the flag untouched.
    async fn set_flags(&self, folder_remote_id: &str, message_remote_id: &str, read: Option<bool>, flagged: Option<bool>) -> Result<()>;

    /// Flag a message with follow-up dates, or mark it complete. Protocols
    /// without follow-up dates (IMAP) only know the flag: a completed
    /// message loses it there, the dates stay local.
    async fn set_follow_up(&self, folder_remote_id: &str, message_remote_id: &str, follow_up: &FollowUp) -> Result<()> {
        self.set_flags(folder_remote_id, message_remote_id, None, Some(!follow_up.done)).await
    }

    /// Mark every message of a folder as read on the server.
    async fn mark_folder_read(&self, folder_remote_id: &str) -> Result<()>;

    /// Remove every message of a folder: moved to `trash_remote_id`, or
    /// deleted permanently for `None`. Subfolders are kept.
    async fn empty_folder(&self, folder_remote_id: &str, trash_remote_id: Option<&str>) -> Result<()>;

    /// Move a message. Returns the new remote id if the server assigns one.
    async fn move_message(&self, folder_remote_id: &str, message_remote_id: &str, target_folder_remote_id: &str) -> Result<Option<String>>;

    /// Permanently delete a message.
    async fn delete_message(&self, folder_remote_id: &str, message_remote_id: &str) -> Result<()>;

    /// Send a message (and store it in "Sent" where the server does not do
    /// that automatically).
    async fn send(&self, message: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<()>;

    /// Hands a message to the server to be sent at `at` (unix seconds), so it
    /// goes out also while this app is closed. `false` where the server can't
    /// do that; the message then waits in the local outbox.
    async fn send_later(&self, _message: &OutgoingMessage, _attachments: &[ResolvedAttachment], _at: i64) -> Result<bool> {
        Ok(false)
    }

    /// Messages the server keeps to send later (see [`Self::send_later`]).
    async fn scheduled(&self) -> Result<Vec<ServerScheduled>> {
        Ok(Vec::new())
    }

    /// Don't send a message kept by the server; it goes back to Drafts.
    async fn cancel_scheduled(&self, _id: &str) -> Result<()> {
        Err(Error::Unsupported(ondura_i18n::tr!("Der Server plant keine Nachrichten")))
    }

    /// Store a message in the drafts folder.
    /// Stores a draft in the drafts folder; returns its remote id where the
    /// protocol tells it (needed to replace it when it is saved again).
    async fn save_draft(&self, message: &OutgoingMessage, attachments: &[ResolvedAttachment]) -> Result<Option<String>>;

    /// The complete message as MIME (RFC 822), for saving it as `.eml` and
    /// copying it to another account. Adapters whose body fetch returns the
    /// raw message need nothing more.
    async fn fetch_raw(&self, folder_remote_id: &str, message_remote_id: &str) -> Result<Vec<u8>> {
        self.fetch_body(folder_remote_id, message_remote_id)
            .await?
            .raw
            .ok_or_else(|| Error::Unsupported(ondura_i18n::tr!("Die Nachricht ist nicht als Ganzes abrufbar")))
    }

    /// Store a MIME message in a folder as a received message (not a
    /// draft): `.eml` import and copies from another account.
    async fn import_message(&self, _folder_remote_id: &str, _raw: &[u8], _read: bool) -> Result<()> {
        Err(Error::Unsupported(ondura_i18n::tr!("Dieses Konto kann keine Nachrichten importieren")))
    }

    /// Like [`import_message`](Self::import_message), keeping what the source
    /// knew: arrival time, flags and categories (mailbox import). Adapters
    /// that can't set more than the read state use the default.
    async fn import_message_with(&self, folder_remote_id: &str, raw: &[u8], meta: &ImportMeta) -> Result<()> {
        self.import_message(folder_remote_id, raw, meta.read).await
    }

    /// Block until the server reports a change in the folder (IMAP IDLE) or
    /// `timeout` passes. Returns `true` on a change. Adapters without push
    /// support return [`Error::Unsupported`] and are polled instead.
    async fn wait_for_change(&self, _folder_remote_id: &str, _timeout: Duration) -> Result<bool> {
        Err(Error::Unsupported("push".into()))
    }

    /// Set the categories of a message on the server. Adapters without
    /// category support keep them locally only.
    async fn set_categories(&self, _folder_remote_id: &str, _message_remote_id: &str, _categories: &[String]) -> Result<()> {
        Ok(())
    }

    /// Search the whole mailbox on the server. Returns the folder remote id
    /// and header of each hit (newest first). Default: no server search.
    async fn search(&self, _query: &str, _limit: usize) -> Result<Vec<(String, RemoteMessage)>> {
        Err(Error::Unsupported("search".into()))
    }

    /// Automatic replies (out of office) as currently set on the server.
    async fn auto_reply(&self) -> Result<AutoReply> {
        Err(Error::Unsupported("automatic replies".into()))
    }

    /// Change the automatic replies on the server.
    async fn set_auto_reply(&self, _reply: &AutoReply) -> Result<()> {
        Err(Error::Unsupported("automatic replies".into()))
    }

    /// Create a folder below `parent_remote_id` (top level for `None`).
    async fn create_folder(&self, _parent_remote_id: Option<&str>, _name: &str) -> Result<()> {
        Err(Error::Unsupported(ondura_i18n::tr!("Dieses Konto kann keine Ordner anlegen")))
    }

    /// Rename a folder (it stays below its parent).
    async fn rename_folder(&self, _remote_id: &str, _name: &str) -> Result<()> {
        Err(Error::Unsupported(ondura_i18n::tr!("Dieses Konto kann keine Ordner umbenennen")))
    }

    /// Delete a folder with its messages and subfolders.
    async fn delete_folder(&self, _remote_id: &str) -> Result<()> {
        Err(Error::Unsupported(ondura_i18n::tr!("Dieses Konto kann keine Ordner löschen")))
    }

    /// Search the organisation's directory (global address list / people).
    async fn search_directory(&self, _query: &str, _limit: usize) -> Result<Vec<DirectoryEntry>> {
        Err(Error::Unsupported("directory".into()))
    }

    /// Manager and direct reports of a person in the directory.
    async fn org_info(&self, _email: &str) -> Result<OrgInfo> {
        Err(Error::Unsupported("org chart".into()))
    }

    /// Mailbox size and quota.
    /// The account's colour categories as the server keeps them.
    async fn category_list(&self) -> Result<Vec<CategoryDef>> {
        Err(Error::Unsupported("category list".into()))
    }

    /// Inbox rules the server runs on delivery (also while Ondura is not
    /// running). Ids and `move_to` are remote ids; rules the app cannot
    /// show (other conditions or actions) are left out.
    async fn server_rules(&self) -> Result<Vec<MailRule>> {
        Err(Error::Unsupported("server rules".into()))
    }

    /// Creates (empty `id`) or updates a server rule.
    async fn save_server_rule(&self, _rule: &MailRule) -> Result<()> {
        Err(Error::Unsupported("server rules".into()))
    }

    async fn delete_server_rule(&self, _id: &str) -> Result<()> {
        Err(Error::Unsupported("server rules".into()))
    }

    /// Adds a category to the server's list or changes its colour.
    async fn upsert_category(&self, _name: &str, _color: Option<&str>) -> Result<()> {
        Err(Error::Unsupported("category list".into()))
    }

    /// Renames a category in the server's list. `Ok(true)`: the server also
    /// renamed it on its messages; `Ok(false)`: only the list changed.
    async fn rename_category(&self, _old: &str, _new: &str) -> Result<bool> {
        Err(Error::Unsupported("category list".into()))
    }

    /// Removes a category from the server's list. `Ok(true)`: the server
    /// also removed it from its messages.
    async fn delete_category(&self, _name: &str) -> Result<bool> {
        Err(Error::Unsupported("category list".into()))
    }

    /// Profile picture of a person the server knows (`None`: has none).
    async fn person_photo(&self, _email: &str) -> Result<Option<Photo>> {
        Err(Error::Unsupported("photos".into()))
    }

    /// BIMI logo of a sender domain, cleaned by the server (`None`: has none).
    async fn sender_logo(&self, _domain: &str) -> Result<Option<Photo>> {
        Err(Error::Unsupported("sender logos".into()))
    }

    /// Sets (`Some`) or removes (`None`) the signed-in user's own picture.
    async fn set_photo(&self, _photo: Option<&Photo>) -> Result<()> {
        Err(Error::Unsupported("photos".into()))
    }

    async fn quota(&self) -> Result<Quota> {
        Err(Error::Unsupported("quota".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_mails_are_not_downloaded_ahead() {
        const MB: u64 = 1 << 20;
        let requests = |sizes: &[u64], most| {
            let ids: Vec<usize> = (0..sizes.len()).collect();
            Ahead::requests(&ids, most, |i| sizes[*i])
        };
        assert_eq!(requests(&[1, 1, 1, 1, 1], 2), [vec![0, 1], vec![2, 3], vec![4]]);
        // One over the limit of a message, then requests of 40 MB, 100 MB in all.
        assert_eq!(requests(&[45 * MB, 30 * MB, 10 * MB, MB, 40 * MB, 20 * MB, 19 * MB], 10), [vec![1, 2], vec![3], vec![4], vec![6]]);
        assert!(requests(&[41 * MB], 10).is_empty());
    }

    #[test]
    fn one_message_does_not_stop_the_others() {
        let body = || Ok(FetchedBody { body: crate::preview::parse_body(b"\r\nx"), raw: None, recipients: None });
        let mut out = Vec::new();
        assert!(add_body(&mut out, "a", Err(Error::Protocol("x".into()))).unwrap());
        assert!(add_body(&mut out, "b", Err(Error::Network("x".into()))).is_err(), "nothing yet: the sync tells");
        assert!(add_body(&mut out, "c", body()).unwrap());
        assert!(!add_body(&mut out, "d", Err(Error::Network("x".into()))).unwrap(), "keep what is there");
        assert_eq!(out.len(), 1);
    }
}
