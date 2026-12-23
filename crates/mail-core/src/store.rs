//! Local SQLite store. The UI reads exclusively from here.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use chrono::{DateTime, TimeZone, Utc};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::error::{Error, Result};
use crate::model::*;
use crate::preview::{html_to_text, preview_from_body};
use crate::provider::{FetchedBody, FolderChanges, RemoteFolder, RemoteMessage};

/// Maximum number of body characters put into the full-text index.
const FTS_BODY_LIMIT: usize = 20_000;

/// A mail can name any number of people and have a subject of any length.
/// More than this many in To or Cc aren't kept (no server takes a message to
/// that many), and a row of a list only carries the first few.
const MAX_PEOPLE: usize = 5_000;
const PEOPLE_IN_LISTS: usize = 20;
/// Characters kept of a subject, a name or a category.
const MAX_TEXT: usize = 2_000;

const SCHEMA_V1: &str = r#"
CREATE TABLE IF NOT EXISTS accounts (
    id          TEXT PRIMARY KEY,
    data        TEXT NOT NULL,
    sort        INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS folders (
    id          TEXT PRIMARY KEY,
    account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    remote_id   TEXT NOT NULL,
    name        TEXT NOT NULL,
    parent_id   TEXT,
    role        TEXT NOT NULL,
    unread      INTEGER NOT NULL DEFAULT 0,
    total       INTEGER NOT NULL DEFAULT 0,
    selectable  INTEGER NOT NULL DEFAULT 1,
    sync_state  TEXT
);
CREATE INDEX IF NOT EXISTS folders_account ON folders(account_id);
CREATE TABLE IF NOT EXISTS messages (
    id              TEXT PRIMARY KEY,
    account_id      TEXT NOT NULL,
    folder_id       TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    remote_id       TEXT NOT NULL,
    subject         TEXT NOT NULL,
    from_name       TEXT,
    from_email      TEXT,
    to_json         TEXT NOT NULL,
    cc_json         TEXT NOT NULL,
    date            INTEGER NOT NULL,
    preview         TEXT NOT NULL,
    is_read         INTEGER NOT NULL,
    is_flagged      INTEGER NOT NULL,
    has_attachments INTEGER NOT NULL,
    importance      TEXT NOT NULL,
    internet_message_id TEXT
);
CREATE INDEX IF NOT EXISTS messages_folder_date ON messages(folder_id, date DESC);
CREATE TABLE IF NOT EXISTS bodies (
    message_id  TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    html        TEXT,
    text        TEXT,
    attachments TEXT NOT NULL,
    raw         BLOB
);
"#;

/// v2: action queue, full-text search, settings.
const SCHEMA_V2: &str = r#"
CREATE TABLE IF NOT EXISTS pending_ops (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id  TEXT NOT NULL,
    folder_id   TEXT,
    remote_id   TEXT,
    kind        TEXT NOT NULL,
    payload     TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT,
    next_try    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pending_ops_account ON pending_ops(account_id, id);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    subject, sender, body, tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, subject, sender, body)
    VALUES (new.rowid, new.subject, COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_email, ''), new.preview);
END;
CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE OF subject, from_name, from_email ON messages BEGIN
    UPDATE messages_fts
       SET subject = new.subject, sender = COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_email, '')
     WHERE rowid = new.rowid;
END;
INSERT INTO messages_fts(rowid, subject, sender, body)
    SELECT m.rowid, m.subject, COALESCE(m.from_name, '') || ' ' || COALESCE(m.from_email, ''), COALESCE(b.text, m.preview)
      FROM messages m LEFT JOIN bodies b ON b.message_id = m.id
     WHERE m.rowid NOT IN (SELECT rowid FROM messages_fts);
"#;

/// v3: conversations, categories, delayed sending.
const SCHEMA_V3: &str = r#"
ALTER TABLE messages ADD COLUMN thread_key TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN categories TEXT NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS messages_thread ON messages(account_id, thread_key);
ALTER TABLE pending_ops ADD COLUMN send_at INTEGER;
"#;

/// v4: pinned and snoozed messages, focused inbox, ignored conversations.
const SCHEMA_V4: &str = r#"
ALTER TABLE messages ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN snooze_until INTEGER;
ALTER TABLE messages ADD COLUMN focused INTEGER;
CREATE INDEX IF NOT EXISTS messages_snooze ON messages(snooze_until) WHERE snooze_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS focus_overrides (
    account_id  TEXT NOT NULL,
    email       TEXT NOT NULL,
    focused     INTEGER NOT NULL,
    PRIMARY KEY (account_id, email)
);
CREATE TABLE IF NOT EXISTS ignored_threads (
    account_id  TEXT NOT NULL,
    thread_key  TEXT NOT NULL,
    PRIMARY KEY (account_id, thread_key)
);
"#;

/// v5: follow-up dates of flagged messages.
const SCHEMA_V5: &str = r#"
ALTER TABLE messages ADD COLUMN flag_start TEXT;
ALTER TABLE messages ADD COLUMN flag_due TEXT;
ALTER TABLE messages ADD COLUMN flag_done INTEGER NOT NULL DEFAULT 0;
"#;

/// Drafts saved while composing: the server copy of each compose session
/// (`draft_key`), replaced on every save and removed once the mail is sent
/// or discarded.
const SCHEMA_V6: &str = r#"
CREATE TABLE IF NOT EXISTS draft_versions (
    draft_key   TEXT PRIMARY KEY,
    account_id  TEXT NOT NULL,
    remote_id   TEXT,
    finished    INTEGER NOT NULL DEFAULT 0,
    updated     INTEGER NOT NULL
);
"#;

/// A message carrying a category ([`Store::messages_with_category`]).
pub struct Categorized {
    pub id: String,
    pub account_id: String,
    pub folder_id: String,
    pub categories: Vec<String>,
}

/// The app's own category list (names and colours chosen in Ondura).
const SCHEMA_V7: &str = r#"
CREATE TABLE IF NOT EXISTS categories (
    name   TEXT PRIMARY KEY COLLATE NOCASE,
    color  TEXT
);
"#;

/// v8: unread messages on the server that are not stored locally (older
/// than the synced window), so the folder count can be derived from the
/// local messages plus these.
const SCHEMA_V8: &str = r#"
ALTER TABLE folders ADD COLUMN unread_beyond INTEGER NOT NULL DEFAULT 0;
"#;

/// v9: senders whose domain passed DMARC at delivery (BIMI logo).
const SCHEMA_V9: &str = r#"
ALTER TABLE messages ADD COLUMN sender_verified INTEGER NOT NULL DEFAULT 0;
"#;

const SCHEMA_VERSION: i64 = 9;

/// Focused inbox classification of a message row: the server's verdict, then
/// the user's choice for the sender, then "people I have written to".
const FOCUS_EXPR: &str = "COALESCE(
    (SELECT o.focused FROM focus_overrides o WHERE o.account_id = m.account_id AND o.email = lower(m.from_email)),
    m.focused,
    CASE WHEN lower(m.from_email) IN (
        SELECT lower(json_extract(j.value, '$.email')) FROM messages s JOIN folders sf ON sf.id = s.folder_id, json_each(s.to_json) j
         WHERE sf.account_id = m.account_id AND sf.role = 'sent'
    ) THEN 1 ELSE 0 END)";

/// Counts for the account status line.
#[derive(Debug, Default, Clone, Copy)]
pub struct OpCounts {
    pub pending: u32,
    pub outbox: u32,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        conn.execute_batch(SCHEMA_V1)?;
        if version < 2 {
            conn.execute_batch(SCHEMA_V2)?;
        }
        if version < 3 {
            conn.execute_batch(SCHEMA_V3)?;
            // Thread keys are derived from the subject; fill them in for existing mail.
            let rows: Vec<(String, String)> = {
                let mut stmt = conn.prepare("SELECT id, subject FROM messages")?;
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?
            };
            let mut stmt = conn.prepare("UPDATE messages SET thread_key = ?2 WHERE id = ?1")?;
            for (id, subject) in rows {
                stmt.execute(params![id, thread_key(&subject)])?;
            }
        }
        if version < 4 {
            conn.execute_batch(SCHEMA_V4)?;
        }
        if version < 5 {
            conn.execute_batch(SCHEMA_V5)?;
        }
        if version < 6 {
            conn.execute_batch(SCHEMA_V6)?;
        }
        if version < 7 {
            conn.execute_batch(SCHEMA_V7)?;
        }
        if version < 8 {
            conn.execute_batch(SCHEMA_V8)?;
        }
        if version < 9 {
            conn.execute_batch(SCHEMA_V9)?;
        }
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        // A panic elsewhere must not make the mailbox unusable: what was going
        // on was rolled back.
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // ---------------------------------------------------------------- settings

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---------------------------------------------------------------- accounts

    pub fn upsert_account(&self, account: &Account) -> Result<()> {
        let data = serde_json::to_string(account)?;
        self.conn().execute(
            "INSERT INTO accounts(id, data, sort) VALUES (?1, ?2, (SELECT COALESCE(MAX(sort), 0) + 1 FROM accounts))
             ON CONFLICT(id) DO UPDATE SET data = excluded.data",
            params![account.id, data],
        )?;
        Ok(())
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT data FROM accounts ORDER BY sort")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(serde_json::from_str(&row?)?);
        }
        Ok(out)
    }

    /// Puts the given accounts in this order. They take the places the same
    /// accounts held so far, so accounts left out (e.g. calendar-only ones)
    /// keep theirs; unknown ids are ignored.
    pub fn reorder_accounts(&self, ids: &[String]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let current: Vec<(String, i64)> = {
            let mut stmt = tx.prepare("SELECT id, sort FROM accounts ORDER BY sort")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let mut wanted: Vec<&String> = Vec::new();
        for id in ids {
            if current.iter().any(|(c, _)| c == id) && !wanted.contains(&id) {
                wanted.push(id);
            }
        }
        let slots: Vec<i64> = current.iter().filter(|(c, _)| wanted.contains(&c)).map(|(_, s)| *s).collect();
        // Slots may repeat (old databases): number from the smallest one upward then.
        let distinct = slots.windows(2).all(|w| w[0] < w[1]);
        for (i, id) in wanted.iter().enumerate() {
            let sort = if distinct { slots[i] } else { slots.first().copied().unwrap_or(0) + i as i64 };
            tx.execute("UPDATE accounts SET sort = ?1 WHERE id = ?2", params![sort, id])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_account(&self, id: &str) -> Result<Account> {
        let data: Option<String> = self
            .conn()
            .query_row("SELECT data FROM accounts WHERE id = ?1", [id], |r| r.get(0))
            .optional()?;
        let data = data.ok_or_else(|| Error::NotFound(format!("account {id}")))?;
        Ok(serde_json::from_str(&data)?)
    }

    pub fn delete_account(&self, id: &str) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM pending_ops WHERE account_id = ?1", [id])?;
        tx.execute("DELETE FROM messages WHERE account_id = ?1", [id])?;
        tx.execute("DELETE FROM folders WHERE account_id = ?1", [id])?;
        tx.execute("DELETE FROM accounts WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    // ----------------------------------------------------------------- folders

    /// Replace the folder list of an account with what the server reported.
    /// Folders that disappeared are removed together with their messages.
    ///
    /// A well-known folder keeps its role when the server reported no folder
    /// with that role this time: the role lookup is a separate request that
    /// can fail on its own (Graph throttles single requests of a `$batch`),
    /// and the inbox must not drop between the other folders until the next
    /// sync.
    pub fn sync_folders(&self, account_id: &str, remote: &[RemoteFolder]) -> Result<Vec<Folder>> {
        {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let stored: Vec<(String, String)> = {
                let mut stmt = tx.prepare("SELECT remote_id, role FROM folders WHERE account_id = ?1 AND role != 'other'")?;
                stmt.query_map([account_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?
            };
            let role_of = |f: &RemoteFolder| {
                if f.role != FolderRole::Other {
                    return f.role;
                }
                stored
                    .iter()
                    .find(|(remote_id, _)| *remote_id == f.remote_id)
                    .map(|(_, role)| FolderRole::parse(role))
                    .filter(|role| !remote.iter().any(|r| r.role == *role))
                    .unwrap_or(FolderRole::Other)
            };
            let ids: Vec<String> = remote.iter().map(|f| folder_id(account_id, &f.remote_id)).collect();
            for (f, id) in remote.iter().zip(&ids) {
                let parent = f.parent_remote_id.as_deref().map(|p| folder_id(account_id, p));
                let role = role_of(f);
                tx.execute(
                    "INSERT INTO folders(id, account_id, remote_id, name, parent_id, role, unread, total, selectable)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                     ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id,
                        role = excluded.role, unread = excluded.unread, total = excluded.total,
                        selectable = excluded.selectable",
                    params![id, account_id, f.remote_id, f.name, parent, role.as_str(), f.unread_count, f.total_count, f.selectable],
                )?;
            }
            let existing: Vec<String> = {
                let mut stmt = tx.prepare("SELECT id FROM folders WHERE account_id = ?1")?;
                stmt.query_map([account_id], |r| r.get(0))?.collect::<Result<_, _>>()?
            };
            for old in existing.into_iter().filter(|id| !ids.contains(id)) {
                tx.execute("DELETE FROM messages WHERE folder_id = ?1", [&old])?;
                tx.execute("DELETE FROM folders WHERE id = ?1", [&old])?;
            }
            tx.commit()?;
        }
        self.list_folders(account_id)
    }

    fn folder_from_row(r: &Row<'_>) -> rusqlite::Result<Folder> {
        Ok(Folder {
            id: r.get("id")?,
            account_id: r.get("account_id")?,
            remote_id: r.get("remote_id")?,
            name: r.get("name")?,
            parent_id: r.get("parent_id")?,
            role: FolderRole::parse(&r.get::<_, String>("role")?),
            unread_count: r.get("unread")?,
            total_count: r.get("total")?,
        })
    }

    /// Folders of an account, well-known folders first, then alphabetically.
    /// Non-selectable IMAP containers are hidden unless they have children.
    pub fn list_folders(&self, account_id: &str) -> Result<Vec<Folder>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT * FROM folders f WHERE account_id = ?1
               AND (selectable = 1 OR EXISTS (SELECT 1 FROM folders c WHERE c.parent_id = f.id))",
        )?;
        let mut folders: Vec<Folder> = stmt.query_map([account_id], Self::folder_from_row)?.collect::<Result<_, _>>()?;
        folders.sort_by(|a, b| {
            a.role
                .sort_key()
                .cmp(&b.role.sort_key())
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(folders)
    }

    pub fn get_folder(&self, id: &str) -> Result<Folder> {
        self.conn()
            .query_row("SELECT * FROM folders WHERE id = ?1", [id], Self::folder_from_row)
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("folder {id}")))
    }

    pub fn folder_by_role(&self, account_id: &str, role: FolderRole) -> Result<Option<Folder>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT * FROM folders WHERE account_id = ?1 AND role = ?2 LIMIT 1",
                params![account_id, role.as_str()],
                Self::folder_from_row,
            )
            .optional()?)
    }

    pub fn folder_sync_state(&self, folder_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT sync_state FROM folders WHERE id = ?1", [folder_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Sets the folder's unread count from its local messages (unread and
    /// not snoozed) plus the unread mail on the server that is not stored
    /// locally. Called after every local change of the read state, so the
    /// badge always matches the list.
    pub fn recount_unread(&self, folder_id: &str) -> Result<()> {
        Self::recount_unread_on(&self.conn(), folder_id)
    }

    fn recount_unread_on(conn: &Connection, folder_id: &str) -> Result<()> {
        conn.execute(
            "UPDATE folders SET unread = unread_beyond + (SELECT COUNT(*) FROM messages
                WHERE folder_id = ?1 AND is_read = 0 AND (snooze_until IS NULL OR snooze_until <= ?2))
              WHERE id = ?1",
            params![folder_id, Utc::now().timestamp()],
        )?;
        Ok(())
    }

    /// After a folder sync: works out how much unread mail the server has
    /// beyond the local messages, then recounts. With `unread_ids` (every
    /// unread message on the server) this is exact: local messages missing
    /// from it are read (or gone) on the server and get marked read, and the
    /// returned remote ids are unread on the server but not stored locally.
    /// Otherwise `server` (unread, total of the folder listing, only right
    /// after it was fetched) gives the difference; `None` keeps the last one.
    pub fn reconcile_unread(&self, folder_id: &str, unread_ids: Option<&[String]>, server: Option<(u32, u32)>) -> Result<Vec<String>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let folder_op: bool = tx
            .query_row(
                "SELECT 1 FROM pending_ops WHERE folder_id = ?1 AND remote_id IS NULL AND kind IN ('empty', 'markread') LIMIT 1",
                [folder_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        let mut missing = Vec::new();
        let beyond: Option<i64> = if folder_op {
            Some(0)
        } else if let Some(ids) = unread_ids {
            let pending: std::collections::HashSet<String> = {
                let mut stmt = tx.prepare("SELECT remote_id FROM pending_ops WHERE folder_id = ?1 AND remote_id IS NOT NULL")?;
                stmt.query_map([folder_id], |r| r.get(0))?.collect::<Result<_, _>>()?
            };
            let local: HashMap<String, bool> = {
                let mut stmt = tx.prepare("SELECT remote_id, is_read FROM messages WHERE folder_id = ?1")?;
                stmt.query_map([folder_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?
            };
            let unread: std::collections::HashSet<&str> = ids.iter().map(String::as_str).collect();
            for (remote_id, is_read) in &local {
                if !is_read && !unread.contains(remote_id.as_str()) && !pending.contains(remote_id) {
                    tx.execute("UPDATE messages SET is_read = 1 WHERE id = ?1", [message_id(folder_id, remote_id)])?;
                }
            }
            missing = ids.iter().filter(|id| !local.contains_key(*id) && !pending.contains(*id)).cloned().collect();
            Some(missing.len() as i64)
        } else if let Some((unread, total)) = server {
            let (count, local_unread): (i64, i64) = tx.query_row(
                "SELECT COUNT(*), COALESCE(SUM(is_read = 0), 0) FROM messages WHERE folder_id = ?1",
                [folder_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            // Everything is stored locally: the local flags decide.
            Some(if count >= total as i64 { 0 } else { (unread as i64 - local_unread).max(0) })
        } else {
            None
        };
        if let Some(b) = beyond {
            tx.execute("UPDATE folders SET unread_beyond = ?2 WHERE id = ?1", params![folder_id, b])?;
        }
        Self::recount_unread_on(&tx, folder_id)?;
        tx.commit()?;
        Ok(missing)
    }

    // ---------------------------------------------------------------- messages

    /// Apply the result of [`crate::MailProvider::sync_folder`] atomically.
    /// Messages with queued local changes keep their local state, so a sync
    /// that runs before the change reached the server does not undo it.
    pub fn apply_changes(&self, folder: &Folder, changes: &FolderChanges) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let pending: HashMap<String, String> = {
            let mut stmt = tx.prepare("SELECT remote_id, kind FROM pending_ops WHERE folder_id = ?1 AND remote_id IS NOT NULL")?;
            stmt.query_map([&folder.id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?
        };
        // A queued folder action decides for every message of the folder.
        let folder_op: Option<String> = tx
            .query_row(
                "SELECT kind FROM pending_ops WHERE folder_id = ?1 AND remote_id IS NULL AND kind IN ('empty', 'markread') ORDER BY id DESC LIMIT 1",
                [&folder.id],
                |r| r.get(0),
            )
            .optional()?;
        let emptied = folder_op.as_deref() == Some("empty");
        let moved_away = |remote: &str| emptied || matches!(pending.get(remote).map(String::as_str), Some("move" | "delete"));

        if changes.reset {
            tx.execute("DELETE FROM messages WHERE folder_id = ?1", [&folder.id])?;
        }
        for m in &changes.upserted {
            if moved_away(&m.remote_id) {
                continue;
            }
            let keep_flags = pending.get(&m.remote_id).is_some_and(|k| k == "flags");
            upsert_message(&tx, folder, m, keep_flags)?;
        }
        for f in &changes.flags {
            if emptied || pending.contains_key(&f.remote_id) {
                continue;
            }
            tx.execute(
                "UPDATE messages SET is_read = ?2, is_flagged = ?3, flag_done = CASE WHEN ?3 THEN 0 ELSE flag_done END WHERE id = ?1",
                params![message_id(&folder.id, &f.remote_id), f.is_read, f.is_flagged],
            )?;
        }
        for r in &changes.removed {
            tx.execute("DELETE FROM messages WHERE id = ?1", [message_id(&folder.id, r)])?;
        }
        if let Some(present) = &changes.present {
            let keep: std::collections::HashSet<String> = present.iter().map(|r| message_id(&folder.id, r)).collect();
            let local: Vec<String> = {
                let mut stmt = tx.prepare("SELECT id FROM messages WHERE folder_id = ?1")?;
                stmt.query_map([&folder.id], |r| r.get(0))?.collect::<Result<_, _>>()?
            };
            for id in local.into_iter().filter(|id| !keep.contains(id)) {
                tx.execute("DELETE FROM messages WHERE id = ?1", [id])?;
            }
        }
        if emptied {
            tx.execute("DELETE FROM messages WHERE folder_id = ?1", [&folder.id])?;
        } else if folder_op.as_deref() == Some("markread") {
            tx.execute("UPDATE messages SET is_read = 1 WHERE folder_id = ?1", [&folder.id])?;
        }
        if let Some(state) = &changes.new_state {
            tx.execute("UPDATE folders SET sync_state = ?2 WHERE id = ?1", params![folder.id, state])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Insert messages fetched with "load older" (never removes anything).
    pub fn insert_messages(&self, folder: &Folder, messages: &[RemoteMessage]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for m in messages {
            upsert_message(&tx, folder, m, false)?;
        }
        tx.commit()?;
        Ok(())
    }

    fn summary_from_row(r: &Row<'_>) -> rusqlite::Result<MessageSummary> {
        let from_email: Option<String> = r.get("from_email")?;
        let to_json: String = r.get("to_json")?;
        let cc_json: String = r.get("cc_json")?;
        let importance: String = r.get("importance")?;
        let subject: String = r.get("subject")?;
        let categories: String = r.get("categories")?;
        Ok(MessageSummary {
            id: r.get("id")?,
            thread_key: thread_key(&subject),
            categories: serde_json::from_str(&categories).unwrap_or_default(),
            account_id: r.get("account_id")?,
            folder_id: r.get("folder_id")?,
            remote_id: r.get("remote_id")?,
            subject,
            from: from_email.map(|e| Address::new(r.get("from_name").ok().flatten(), e)),
            to: serde_json::from_str(&to_json).unwrap_or_default(),
            cc: serde_json::from_str(&cc_json).unwrap_or_default(),
            date: ts(r.get("date")?),
            preview: r.get("preview")?,
            is_read: r.get("is_read")?,
            is_flagged: r.get("is_flagged")?,
            has_attachments: r.get("has_attachments")?,
            importance: match importance.as_str() {
                "high" => Importance::High,
                "low" => Importance::Low,
                _ => Importance::Normal,
            },
            internet_message_id: r.get("internet_message_id")?,
            pinned: r.get("pinned")?,
            snoozed_until: r.get::<_, Option<i64>>("snooze_until")?.map(ts),
            focused: r.get::<_, Option<bool>>("focus").or_else(|_| r.get::<_, Option<bool>>("focused"))?,
            follow_up: FollowUp {
                start: day(r.get("flag_start")?),
                due: day(r.get("flag_due")?),
                done: r.get("flag_done")?,
            },
            sender_verified: r.get("sender_verified")?,
        })
    }

    /// A row of a list: [`Store::get_message`] has all the recipients.
    fn list_row(r: &Row<'_>) -> rusqlite::Result<MessageSummary> {
        let mut m = Self::summary_from_row(r)?;
        m.to.truncate(PEOPLE_IN_LISTS);
        m.cc.truncate(PEOPLE_IN_LISTS);
        Ok(m)
    }

    pub fn list_messages(&self, folder_id: &str, offset: u32, limit: u32) -> Result<Vec<MessageSummary>> {
        self.list_messages_filtered(folder_id, offset, limit, None)
    }

    /// Messages of a folder, pinned ones first, without snoozed ones.
    /// `focused` restricts the list to the "Focused" / "Other" tab.
    pub fn list_messages_filtered(&self, folder_id: &str, offset: u32, limit: u32, focused: Option<bool>) -> Result<Vec<MessageSummary>> {
        let conn = self.conn();
        let sql = format!(
            "SELECT * FROM (SELECT m.*, {FOCUS_EXPR} AS focus FROM messages m
              WHERE m.folder_id = ?1 AND (m.snooze_until IS NULL OR m.snooze_until <= ?4))
              WHERE ?5 IS NULL OR focus = ?5
              ORDER BY pinned DESC, date DESC LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = conn.prepare(&sql)?;
        Ok(stmt
            .query_map(params![folder_id, limit, offset, Utc::now().timestamp(), focused], Self::list_row)?
            .collect::<Result<_, _>>()?)
    }

    pub fn count_messages(&self, folder_id: &str) -> Result<u32> {
        Ok(self
            .conn()
            .query_row("SELECT COUNT(*) FROM messages WHERE folder_id = ?1", [folder_id], |r| r.get(0))?)
    }

    /// Flagged messages of all accounts (the "flagged email" task list).
    pub fn flagged(&self, limit: u32) -> Result<Vec<MessageSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT m.* FROM messages m JOIN folders f ON f.id = m.folder_id
              WHERE m.is_flagged = 1 AND f.role NOT IN ('trash', 'junk') ORDER BY m.date DESC LIMIT ?1",
        )?;
        Ok(stmt.query_map([limit], Self::list_row)?.collect::<Result<_, _>>()?)
    }

    pub fn set_pinned(&self, message_id: &str, pinned: bool) -> Result<()> {
        self.conn().execute("UPDATE messages SET pinned = ?2 WHERE id = ?1", params![message_id, pinned])?;
        Ok(())
    }

    pub fn set_snooze(&self, message_id: &str, until: Option<DateTime<Utc>>) -> Result<()> {
        self.conn()
            .execute("UPDATE messages SET snooze_until = ?2 WHERE id = ?1", params![message_id, until.map(|t| t.timestamp())])?;
        Ok(())
    }

    /// Snoozed messages that are due again.
    pub fn due_snoozes(&self, now: i64) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id FROM messages WHERE snooze_until IS NOT NULL AND snooze_until <= ?1")?;
        Ok(stmt.query_map([now], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    /// All messages that are snoozed right now, next due first.
    pub fn snoozed(&self) -> Result<Vec<MessageSummary>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT * FROM messages WHERE snooze_until > ?1 ORDER BY snooze_until ASC")?;
        Ok(stmt.query_map([Utc::now().timestamp()], Self::list_row)?.collect::<Result<_, _>>()?)
    }

    /// Put a message into "Focused" or "Other"; with `always` every future
    /// message from the sender goes there too.
    pub fn set_focused(&self, message_id: &str, focused: bool, always: bool) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE messages SET focused = ?2 WHERE id = ?1", params![message_id, focused])?;
        if always {
            conn.execute(
                "INSERT INTO focus_overrides(account_id, email, focused)
                 SELECT account_id, lower(from_email), ?2 FROM messages WHERE id = ?1 AND from_email IS NOT NULL
                 ON CONFLICT(account_id, email) DO UPDATE SET focused = excluded.focused",
                params![message_id, focused],
            )?;
        }
        Ok(())
    }

    /// Unread counts of the "Focused" and "Other" tabs of a folder.
    pub fn focus_unread(&self, folder_id: &str) -> Result<(u32, u32)> {
        let sql = format!(
            "SELECT COALESCE(SUM(focus = 1), 0), COALESCE(SUM(focus = 0), 0) FROM
              (SELECT {FOCUS_EXPR} AS focus FROM messages m WHERE m.folder_id = ?1 AND m.is_read = 0
                 AND (m.snooze_until IS NULL OR m.snooze_until <= ?2))"
        );
        Ok(self.conn().query_row(&sql, params![folder_id, Utc::now().timestamp()], |r| Ok((r.get(0)?, r.get(1)?)))?)
    }

    pub fn ignore_thread(&self, account_id: &str, thread_key: &str, ignore: bool) -> Result<()> {
        let conn = self.conn();
        if ignore {
            conn.execute("INSERT OR IGNORE INTO ignored_threads(account_id, thread_key) VALUES (?1, ?2)", params![account_id, thread_key])?;
        } else {
            conn.execute("DELETE FROM ignored_threads WHERE account_id = ?1 AND thread_key = ?2", params![account_id, thread_key])?;
        }
        Ok(())
    }

    pub fn is_thread_ignored(&self, account_id: &str, thread_key: &str) -> Result<bool> {
        Ok(self
            .conn()
            .query_row(
                "SELECT 1 FROM ignored_threads WHERE account_id = ?1 AND thread_key = ?2",
                params![account_id, thread_key],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    /// Ids of all messages from a sender in a folder ("Sweep").
    pub fn messages_from(&self, folder_id: &str, email: &str) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id FROM messages WHERE folder_id = ?1 AND lower(from_email) = lower(?2) ORDER BY date DESC")?;
        Ok(stmt.query_map(params![folder_id, email], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    /// Addresses the user has written to or received mail from, most
    /// frequent first (recipient suggestions).
    pub fn frequent_addresses(&self, query: &str, limit: u32) -> Result<Vec<Address>> {
        let conn = self.conn();
        let pattern = format!("%{}%", query.to_lowercase().replace('%', "\\%").replace('_', "\\_"));
        let mut stmt = conn.prepare(
            "SELECT email, MAX(name), COUNT(*) AS n FROM (
                SELECT lower(json_extract(j.value, '$.email')) AS email, json_extract(j.value, '$.name') AS name
                  FROM messages m JOIN folders f ON f.id = m.folder_id, json_each(m.to_json) j WHERE f.role = 'sent'
                UNION ALL
                SELECT lower(from_email), from_name FROM messages WHERE from_email IS NOT NULL
             ) WHERE email LIKE ?1 ESCAPE '\\' OR lower(name) LIKE ?1 ESCAPE '\\'
             GROUP BY email ORDER BY n DESC LIMIT ?2",
        )?;
        Ok(stmt
            .query_map(params![pattern, limit], |r| Ok(Address::new(r.get(1)?, r.get::<_, String>(0)?)))?
            .collect::<Result<_, _>>()?)
    }

    /// Oldest local message of a folder (remote id and date).
    pub fn oldest_message(&self, folder_id: &str) -> Result<Option<(String, DateTime<Utc>)>> {
        Ok(self
            .conn()
            .query_row(
                "SELECT remote_id, date FROM messages WHERE folder_id = ?1 ORDER BY date ASC LIMIT 1",
                [folder_id],
                |r| Ok((r.get::<_, String>(0)?, ts(r.get(1)?))),
            )
            .optional()?)
    }

    pub fn remote_ids(&self, folder_id: &str) -> Result<std::collections::HashSet<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT remote_id FROM messages WHERE folder_id = ?1")?;
        Ok(stmt.query_map([folder_id], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    /// All messages of a conversation in one account, oldest first (without
    /// deleted items and junk).
    pub fn conversation(&self, account_id: &str, thread_key: &str, limit: u32) -> Result<Vec<MessageSummary>> {
        if thread_key.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT m.* FROM messages m JOIN folders f ON f.id = m.folder_id
              WHERE m.account_id = ?1 AND m.thread_key = ?2 AND f.role NOT IN ('trash', 'junk')
              ORDER BY m.date DESC LIMIT ?3",
        )?;
        let mut list = stmt.query_map(params![account_id, thread_key, limit], Self::list_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        list.reverse();
        Ok(list)
    }

    /// Number of messages per conversation in a folder's account (for the
    /// conversation badge in the message list).
    pub fn thread_counts(&self, account_id: &str, keys: &[String]) -> Result<HashMap<String, u32>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT COUNT(*) FROM messages m JOIN folders f ON f.id = m.folder_id
              WHERE m.account_id = ?1 AND m.thread_key = ?2 AND f.role NOT IN ('trash', 'junk')",
        )?;
        let mut out = HashMap::new();
        for k in keys.iter().filter(|k| !k.is_empty()) {
            let n: u32 = stmt.query_row(params![account_id, k], |r| r.get(0))?;
            out.insert(k.clone(), n);
        }
        Ok(out)
    }

    pub fn set_categories(&self, message_id: &str, categories: &[String]) -> Result<()> {
        self.conn()
            .execute("UPDATE messages SET categories = ?2 WHERE id = ?1", params![message_id, serde_json::to_string(categories)?])?;
        Ok(())
    }

    /// All categories in use (for the category picker).
    pub fn all_categories(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT DISTINCT categories FROM messages WHERE categories != '[]'")?;
        let mut set = std::collections::BTreeSet::new();
        for json in stmt.query_map([], |r| r.get::<_, String>(0))? {
            set.extend(serde_json::from_str::<Vec<String>>(&json?).unwrap_or_default());
        }
        Ok(set.into_iter().collect())
    }

    /// The app's category list.
    pub fn local_categories(&self) -> Result<Vec<crate::model::CategoryDef>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT name, color FROM categories ORDER BY name COLLATE NOCASE")?;
        let rows = stmt.query_map([], |r| Ok(crate::model::CategoryDef { name: r.get(0)?, color: r.get(1)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn set_local_category(&self, name: &str, color: Option<&str>) -> Result<()> {
        self.conn().execute("INSERT INTO categories(name, color) VALUES (?1, ?2) ON CONFLICT(name) DO UPDATE SET name = excluded.name, color = excluded.color", params![name, color])?;
        Ok(())
    }

    pub fn delete_local_category(&self, name: &str) -> Result<()> {
        self.conn().execute("DELETE FROM categories WHERE name = ?1", [name])?;
        Ok(())
    }

    /// Messages that carry the category (case-insensitive).
    pub fn messages_with_category(&self, name: &str) -> Result<Vec<Categorized>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT id, account_id, folder_id, categories FROM messages WHERE categories != '[]'")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, account, folder, json) = row?;
            let cats: Vec<String> = serde_json::from_str(&json).unwrap_or_default();
            if cats.iter().any(|c| c.eq_ignore_ascii_case(name)) {
                out.push(Categorized { id, account_id: account, folder_id: folder, categories: cats });
            }
        }
        Ok(out)
    }

    pub fn message_exists(&self, id: &str) -> Result<bool> {
        Ok(self
            .conn()
            .query_row("SELECT 1 FROM messages WHERE id = ?1", [id], |_| Ok(()))
            .optional()?
            .is_some())
    }

    /// Full-text search over subject, sender and body (FTS5, prefix match on
    /// every word). Falls back to LIKE for queries FTS cannot parse.
    pub fn search(&self, query: &str, account_id: Option<&str>, limit: u32) -> Result<Vec<MessageSummary>> {
        let terms: Vec<String> = query
            .split_whitespace()
            .map(|t| t.replace('"', ""))
            .filter(|t| !t.is_empty())
            .map(|t| format!("\"{t}\"*"))
            .collect();
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let fts_query = terms.join(" ");
        let conn = self.conn();
        let fts = conn
            .prepare(
                "SELECT m.* FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
                 WHERE messages_fts MATCH ?1 AND (?2 IS NULL OR m.account_id = ?2)
                 ORDER BY m.date DESC LIMIT ?3",
            )
            .and_then(|mut stmt| {
                stmt.query_map(params![fts_query, account_id, limit], Self::list_row)?
                    .collect::<Result<Vec<_>, _>>()
            });
        match fts {
            Ok(rows) => Ok(rows),
            Err(_) => {
                let pattern = format!("%{}%", query.replace('%', "\\%").replace('_', "\\_"));
                let mut stmt = conn.prepare(
                    "SELECT * FROM messages
                     WHERE (?2 IS NULL OR account_id = ?2)
                       AND (subject LIKE ?1 ESCAPE '\\' OR from_name LIKE ?1 ESCAPE '\\'
                            OR from_email LIKE ?1 ESCAPE '\\' OR preview LIKE ?1 ESCAPE '\\')
                     ORDER BY date DESC LIMIT ?3",
                )?;
                Ok(stmt
                    .query_map(params![pattern, account_id, limit], Self::list_row)?
                    .collect::<Result<_, _>>()?)
            }
        }
    }

    pub fn get_message(&self, id: &str) -> Result<MessageSummary> {
        self.conn()
            .query_row("SELECT * FROM messages WHERE id = ?1", [id], Self::summary_from_row)
            .optional()?
            .ok_or_else(|| Error::NotFound(format!("message {id}")))
    }

    /// Ids of the newest messages in a folder that have no stored body yet.
    pub fn messages_without_body(&self, folder_id: &str, limit: u32) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT m.id FROM messages m LEFT JOIN bodies b ON b.message_id = m.id
             WHERE m.folder_id = ?1 AND b.message_id IS NULL ORDER BY m.date DESC LIMIT ?2",
        )?;
        Ok(stmt.query_map(params![folder_id, limit], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }

    pub fn get_body(&self, message_id: &str) -> Result<Option<MessageBody>> {
        let row: Option<(Option<String>, Option<String>, String)> = self
            .conn()
            .query_row(
                "SELECT html, text, attachments FROM bodies WHERE message_id = ?1",
                [message_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        Ok(match row {
            Some((html, text, att)) => Some(MessageBody { html, text, attachments: serde_json::from_str(&att)?, security: None }),
            None => None,
        })
    }

    pub fn get_raw(&self, message_id: &str) -> Result<Option<Vec<u8>>> {
        Ok(self
            .conn()
            .query_row("SELECT raw FROM bodies WHERE message_id = ?1", [message_id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    /// Store a downloaded body; also fills in the preview if it was empty and
    /// indexes the text for search.
    pub fn save_body(&self, message_id: &str, fetched: &FetchedBody) -> Result<()> {
        let att = serde_json::to_string(&fetched.body.attachments)?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let exists: bool = tx
            .query_row("SELECT 1 FROM messages WHERE id = ?1", [message_id], |_| Ok(()))
            .optional()?
            .is_some();
        if !exists {
            // Deleted or moved while the body was downloading.
            return Ok(());
        }
        // Encrypted messages are kept encrypted (raw only) and opened again
        // on display, so no plaintext lands in the database or search index.
        let encrypted = fetched.raw.is_some() && fetched.body.security.as_ref().is_some_and(|s| s.encrypted);
        let (html, text) = if encrypted { (None, None) } else { (fetched.body.html.clone(), fetched.body.text.clone()) };
        tx.execute(
            "INSERT OR REPLACE INTO bodies(message_id, html, text, attachments, raw) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![message_id, html, text, att, fetched.raw],
        )?;
        let preview = if encrypted { "🔒 Verschlüsselte Nachricht".to_string() } else { preview_from_body(&fetched.body) };
        tx.execute(
            "UPDATE messages SET preview = ?2 WHERE id = ?1 AND preview = ''",
            params![message_id, preview],
        )?;
        if let Some(r) = &fetched.recipients {
            let from = r.from.as_ref().filter(|a| a.email.len() <= MAX_TEXT);
            tx.execute(
                "UPDATE messages SET to_json = ?2, cc_json = ?3,
                    from_name = COALESCE(?4, from_name), from_email = COALESCE(?5, from_email) WHERE id = ?1",
                params![
                    message_id,
                    people(&r.to)?,
                    people(&r.cc)?,
                    from.and_then(|a| a.name.as_deref()).map(clip),
                    from.map(|a| &a.email),
                ],
            )?;
        }
        if !fetched.body.attachments.iter().all(|a| a.is_inline) {
            tx.execute("UPDATE messages SET has_attachments = 1 WHERE id = ?1", [message_id])?;
        }
        let text = match (&fetched.body.text, &fetched.body.html) {
            _ if encrypted => String::new(),
            (Some(t), _) if !t.trim().is_empty() => t.clone(),
            (_, Some(h)) => html_to_text(h),
            _ => String::new(),
        };
        let text: String = text.chars().take(FTS_BODY_LIMIT).collect();
        tx.execute(
            "UPDATE messages_fts SET body = ?2 WHERE rowid = (SELECT rowid FROM messages WHERE id = ?1)",
            params![message_id, text],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Returns `true` if the state actually changed.
    pub fn set_read(&self, message_id: &str, read: bool) -> Result<bool> {
        let changed = self.conn().execute(
            "UPDATE messages SET is_read = ?2 WHERE id = ?1 AND is_read != ?2",
            params![message_id, read],
        )?;
        Ok(changed > 0)
    }

    /// Flag or unflag; both end a completed follow-up, unflagging also
    /// drops its dates.
    pub fn set_flagged(&self, message_id: &str, flagged: bool) -> Result<()> {
        self.conn().execute(
            "UPDATE messages SET is_flagged = ?2, flag_done = 0,
                    flag_start = CASE WHEN ?2 THEN flag_start END, flag_due = CASE WHEN ?2 THEN flag_due END
              WHERE id = ?1",
            params![message_id, flagged],
        )?;
        Ok(())
    }

    /// Follow-up dates or completion; a completed message is no longer flagged.
    pub fn set_follow_up(&self, message_id: &str, f: &FollowUp) -> Result<()> {
        self.conn().execute(
            "UPDATE messages SET is_flagged = ?2, flag_start = ?3, flag_due = ?4, flag_done = ?5 WHERE id = ?1",
            params![message_id, !f.done, f.start.map(|d| d.to_string()), f.due.map(|d| d.to_string()), f.done],
        )?;
        Ok(())
    }

    /// Every message of a folder read (Ordner › Alle als gelesen markieren).
    pub fn mark_folder_read(&self, folder_id: &str) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE messages SET is_read = 1 WHERE folder_id = ?1", [folder_id])?;
        conn.execute("UPDATE folders SET unread = 0, unread_beyond = 0 WHERE id = ?1", [folder_id])?;
        Ok(())
    }

    /// Removes the messages of a folder (Ordner leeren); returns them.
    pub fn clear_folder(&self, folder_id: &str) -> Result<usize> {
        let conn = self.conn();
        let n = conn.execute("DELETE FROM messages WHERE folder_id = ?1", [folder_id])?;
        conn.execute("UPDATE folders SET unread = 0, unread_beyond = 0 WHERE id = ?1", [folder_id])?;
        Ok(n)
    }

    pub fn delete_message(&self, message_id: &str) -> Result<()> {
        self.conn().execute("DELETE FROM messages WHERE id = ?1", [message_id])?;
        Ok(())
    }

    // ------------------------------------------------------------ action queue

    /// Queue an action for the server. `folder_id`/`remote_id` identify the
    /// affected message so syncs leave its local state alone meanwhile.
    pub fn enqueue_op(&self, account_id: &str, folder_id: Option<&str>, remote_id: Option<&str>, op: &PendingOp) -> Result<i64> {
        self.enqueue_op_at(account_id, folder_id, remote_id, op, None)
    }

    /// Queue an action that must not run before `send_at` (unix seconds).
    pub fn enqueue_op_at(&self, account_id: &str, folder_id: Option<&str>, remote_id: Option<&str>, op: &PendingOp, send_at: Option<i64>) -> Result<i64> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO pending_ops(account_id, folder_id, remote_id, kind, payload, next_try, send_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![account_id, folder_id, remote_id, op.kind(), serde_json::to_string(op)?, send_at.unwrap_or(0)],
        )?;
        Ok(conn.last_insert_rowid())
    }

    /// Takes a queued action back if it is still waiting for a time after
    /// `after` (so it can't be running): "Undo send".
    pub fn take_scheduled_op(&self, id: i64, after: i64) -> Result<Option<PendingOp>> {
        let conn = self.conn();
        let payload: Option<String> = conn.query_row("DELETE FROM pending_ops WHERE id = ?1 AND send_at > ?2 RETURNING payload", params![id, after], |r| r.get(0)).optional()?;
        Ok(payload.and_then(|p| serde_json::from_str(&p).ok()))
    }

    /// Scheduled time of a queued action (delayed sending).
    pub fn op_send_at(&self, id: i64) -> Result<Option<i64>> {
        Ok(self
            .conn()
            .query_row("SELECT send_at FROM pending_ops WHERE id = ?1", [id], |r| r.get::<_, Option<i64>>(0))
            .optional()?
            .flatten()
            .filter(|t| *t > 0))
    }

    /// Queued actions of an account that are due, oldest first.
    pub fn due_ops(&self, account_id: &str, now: i64) -> Result<Vec<(i64, u32, PendingOp)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, attempts, payload FROM pending_ops WHERE account_id = ?1 AND next_try <= ?2 ORDER BY id",
        )?;
        let rows: Vec<(i64, u32, String)> = stmt
            .query_map(params![account_id, now], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<Result<_, _>>()?;
        let mut out = Vec::with_capacity(rows.len());
        for (id, attempts, payload) in rows {
            match serde_json::from_str(&payload) {
                Ok(op) => out.push((id, attempts, op)),
                Err(_) => {
                    conn.execute("DELETE FROM pending_ops WHERE id = ?1", [id])?;
                }
            }
        }
        Ok(out)
    }

    pub fn op_error(&self, id: i64) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT last_error FROM pending_ops WHERE id = ?1", [id], |r| r.get(0))
            .optional()?
            .flatten())
    }

    pub fn complete_op(&self, id: i64) -> Result<()> {
        self.conn().execute("DELETE FROM pending_ops WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn retry_op_later(&self, id: i64, error: &str, next_try: i64) -> Result<()> {
        self.conn().execute(
            "UPDATE pending_ops SET attempts = attempts + 1, last_error = ?2, next_try = ?3 WHERE id = ?1",
            params![id, error, next_try],
        )?;
        Ok(())
    }

    /// Make every queued action of an account due now (e.g. after reconnect).
    pub fn retry_ops_now(&self, account_id: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE pending_ops SET next_try = COALESCE(send_at, 0) WHERE account_id = ?1", [account_id])?;
        Ok(())
    }

    pub fn op_counts(&self, account_id: &str) -> Result<OpCounts> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*), COALESCE(SUM(kind = 'send'), 0) FROM pending_ops WHERE account_id = ?1",
            [account_id],
            |r| Ok(OpCounts { pending: r.get(0)?, outbox: r.get(1)? }),
        )?)
    }

    // ------------------------------------------------------- compose drafts

    /// Server copy of a compose session's draft and whether the session ended.
    pub fn draft_version(&self, key: &str) -> Result<Option<(Option<String>, bool)>> {
        Ok(self
            .conn()
            .query_row("SELECT remote_id, finished FROM draft_versions WHERE draft_key = ?1", [key], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?)
    }

    pub fn set_draft_version(&self, key: &str, account_id: &str, remote_id: Option<&str>, finished: bool) -> Result<()> {
        let now = chrono::Utc::now().timestamp();
        let conn = self.conn();
        conn.execute(
            "INSERT INTO draft_versions(draft_key, account_id, remote_id, finished, updated) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(draft_key) DO UPDATE SET remote_id = excluded.remote_id, finished = excluded.finished, updated = excluded.updated",
            params![key, account_id, remote_id, finished, now],
        )?;
        // Ended sessions are only needed while their last save may still run.
        conn.execute("DELETE FROM draft_versions WHERE finished = 1 AND updated < ?1", [now - 7 * 86_400])?;
        Ok(())
    }

    /// Removes queued, not yet started saves of a compose session's draft.
    pub fn drop_queued_drafts(&self, account_id: &str, key: &str) -> Result<usize> {
        let conn = self.conn();
        let rows: Vec<(i64, String)> = {
            let mut stmt = conn.prepare("SELECT id, payload FROM pending_ops WHERE account_id = ?1 AND kind = 'draft'")?;
            stmt.query_map([account_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?
        };
        let mut dropped = 0;
        for (id, payload) in rows {
            if let Ok(PendingOp::SaveDraft { message }) = serde_json::from_str::<PendingOp>(&payload)
                && message.draft_key.as_deref() == Some(key)
            {
                conn.execute("DELETE FROM pending_ops WHERE id = ?1", [id])?;
                dropped += 1;
            }
        }
        Ok(dropped)
    }

    /// Account ids that have queued actions.
    pub fn accounts_with_ops(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT DISTINCT account_id FROM pending_ops")?;
        Ok(stmt.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?)
    }
}

fn day(text: Option<String>) -> Option<chrono::NaiveDate> {
    text.and_then(|t| t.parse().ok())
}

fn ts(secs: i64) -> DateTime<Utc> {
    Utc.timestamp_opt(secs, 0).single().unwrap_or_default()
}

fn clip(text: &str) -> &str {
    text.char_indices().nth(MAX_TEXT).map_or(text, |(end, _)| &text[..end])
}

/// Recipients as they are stored.
fn people(list: &[Address]) -> Result<String> {
    let kept: Vec<Address> = list
        .iter()
        // Longer than any address: cut off it would be another one.
        .filter(|a| a.email.len() <= MAX_TEXT)
        .take(MAX_PEOPLE)
        .map(|a| Address { name: a.name.as_deref().map(|n| clip(n).to_string()), email: a.email.clone() })
        .collect();
    Ok(serde_json::to_string(&kept)?)
}

fn upsert_message(tx: &rusqlite::Transaction<'_>, folder: &Folder, m: &RemoteMessage, keep_flags: bool) -> Result<()> {
    let id = message_id(&folder.id, &m.remote_id);
    let subject = clip(&m.subject);
    let from = m.from.as_ref().filter(|a| a.email.len() <= MAX_TEXT);
    let importance = match m.importance {
        Importance::High => "high",
        Importance::Low => "low",
        Importance::Normal => "normal",
    };
    tx.execute(
        "INSERT INTO messages(id, account_id, folder_id, remote_id, subject, from_name, from_email, to_json, cc_json,
                              date, preview, is_read, is_flagged, has_attachments, importance, internet_message_id,
                              thread_key, categories, focused, flag_start, flag_due, flag_done, sender_verified)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?18, COALESCE(?19, '[]'), ?20,
                 ?22, ?23, COALESCE(?24, 0), ?25)
         ON CONFLICT(id) DO UPDATE SET subject = excluded.subject, from_name = excluded.from_name,
            from_email = excluded.from_email, to_json = excluded.to_json, cc_json = excluded.cc_json,
            date = excluded.date,
            preview = CASE WHEN excluded.preview = '' THEN messages.preview ELSE excluded.preview END,
            is_read = CASE WHEN ?17 THEN messages.is_read ELSE excluded.is_read END,
            is_flagged = CASE WHEN ?17 THEN messages.is_flagged ELSE excluded.is_flagged END,
            has_attachments = MAX(messages.has_attachments, excluded.has_attachments),
            importance = excluded.importance, internet_message_id = excluded.internet_message_id,
            thread_key = excluded.thread_key,
            focused = COALESCE(messages.focused, excluded.focused),
            categories = CASE WHEN ?19 IS NULL OR ?17 THEN messages.categories ELSE excluded.categories END,
            flag_start = CASE WHEN ?21 AND NOT ?17 THEN excluded.flag_start ELSE messages.flag_start END,
            flag_due = CASE WHEN ?21 AND NOT ?17 THEN excluded.flag_due ELSE messages.flag_due END,
            flag_done = CASE WHEN ?21 AND NOT ?17 THEN excluded.flag_done ELSE messages.flag_done END,
            sender_verified = MAX(messages.sender_verified, excluded.sender_verified)",
        params![
            id,
            folder.account_id,
            folder.id,
            m.remote_id,
            subject,
            from.and_then(|a| a.name.as_deref()).map(clip),
            from.map(|a| &a.email),
            people(&m.to)?,
            people(&m.cc)?,
            m.date.timestamp(),
            m.preview,
            m.is_read,
            m.is_flagged,
            m.has_attachments,
            importance,
            m.internet_message_id.as_deref().filter(|id| id.len() <= MAX_TEXT),
            keep_flags,
            thread_key(subject),
            m.categories.as_ref().map(|c| serde_json::to_string(&c.iter().map(|c| clip(c)).collect::<Vec<_>>())).transpose()?,
            m.focused,
            m.follow_up.is_some(),
            m.follow_up.as_ref().and_then(|f| f.start).map(|d| d.to_string()),
            m.follow_up.as_ref().and_then(|f| f.due).map(|d| d.to_string()),
            m.follow_up.as_ref().map(|f| f.done),
            m.sender_verified,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> Account {
        Account {
            id: "acc1".into(),
            display_name: "Niklas".into(),
            email: "niklas@mirranet.de".into(),
            kind: AccountKind::Imap(ImapConfig {
                imap_host: "mail.mirranet.de".into(),
                imap_port: 993,
                imap_security: Security::Tls,
                smtp_host: "mail.mirranet.de".into(),
                smtp_port: 587,
                smtp_security: Security::StartTls,
                username: "niklas".into(),
            }),
            color: None,
            signature: None,
            dav: None,
        }
    }

    fn remote_folder(id: &str, role: FolderRole) -> RemoteFolder {
        RemoteFolder {
            remote_id: id.into(),
            name: id.into(),
            parent_remote_id: None,
            role,
            unread_count: 1,
            total_count: 2,
            selectable: true,
        }
    }

    fn msg(id: &str, secs: i64) -> RemoteMessage {
        RemoteMessage {
            remote_id: id.into(),
            subject: format!("Subject {id}"),
            from: Some(Address::new(Some("Alice".into()), "alice@example.com")),
            to: vec![],
            cc: vec![],
            date: ts(secs),
            preview: String::new(),
            is_read: false,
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

    fn setup() -> (Store, Folder) {
        let store = Store::open_in_memory().unwrap();
        store.upsert_account(&account()).unwrap();
        let folders = store
            .sync_folders("acc1", &[remote_folder("Archiv", FolderRole::Other), remote_folder("INBOX", FolderRole::Inbox)])
            .unwrap();
        assert_eq!(folders[0].role, FolderRole::Inbox, "inbox sorts first");
        let inbox = folders[0].clone();
        (store, inbox)
    }

    #[test]
    fn unread_count_follows_the_messages() {
        let (store, inbox) = setup();
        let unread = |store: &Store| store.get_folder(&inbox.id).unwrap().unread_count;
        let mut read = msg("2", 200);
        read.is_read = true;
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100), read], ..Default::default() }).unwrap();

        // The folder listing said 1 unread of 2, both are local: the local flags decide.
        store.reconcile_unread(&inbox.id, None, Some((1, 2))).unwrap();
        assert_eq!(unread(&store), 1);
        // Read elsewhere: the flag sync alone brings the badge to 0.
        store
            .apply_changes(&inbox, &FolderChanges { flags: vec![crate::provider::RemoteFlags { remote_id: "1".into(), is_read: true, is_flagged: false }], ..Default::default() })
            .unwrap();
        store.reconcile_unread(&inbox.id, None, None).unwrap();
        assert_eq!(unread(&store), 0, "no stale count after the message was read");

        // A stale server count larger than what exists cannot inflate a fully cached folder.
        store.reconcile_unread(&inbox.id, None, Some((1, 2))).unwrap();
        assert_eq!(unread(&store), 0);
        // 5 messages on the server, 3 unread of which none is local.
        store.reconcile_unread(&inbox.id, None, Some((3, 5))).unwrap();
        assert_eq!(unread(&store), 3);

        // With the list of unread ids: "9" is unread on the server but not local.
        let missing = store.reconcile_unread(&inbox.id, Some(&["9".into()]), None).unwrap();
        assert_eq!(missing, ["9"]);
        assert_eq!(unread(&store), 1);
        store.insert_messages(&inbox, &[msg("9", 10)]).unwrap();
        assert!(store.reconcile_unread(&inbox.id, Some(&["9".into()]), None).unwrap().is_empty());
        assert_eq!(unread(&store), 1);
        // Read on the server, outside the delta window: gone from the unread list.
        store.reconcile_unread(&inbox.id, Some(&[]), None).unwrap();
        assert_eq!(unread(&store), 0);
        assert!(store.get_message(&message_id(&inbox.id, "9")).unwrap().is_read);
    }

    #[test]
    fn a_mail_with_endless_headers_stays_small() {
        let (store, inbox) = setup();
        let mut m = msg("1", 100);
        m.subject = "re:ä".repeat(300_000);
        m.to = (0..20_000).map(|i| Address::new(Some("N".repeat(3_000)), format!("a{i}@example.com"))).collect();
        m.cc = vec![Address::new(None, "x".repeat(100_000)), Address::new(None, "c@example.com")];
        m.from = Some(Address::new(Some("ß".repeat(100_000)), "alice@example.com"));
        m.categories = Some(vec!["k".repeat(100_000)]);
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![m], ..Default::default() }).unwrap();
        let row = store.list_messages(&inbox.id, 0, 10).unwrap().remove(0);
        assert_eq!((row.to.len(), row.cc.len()), (PEOPLE_IN_LISTS, 1));
        assert!(serde_json::to_string(&row).unwrap().len() < 100_000);
        let whole = store.get_message(&row.id).unwrap();
        assert_eq!((whole.to.len(), whole.to[4_999].email.as_str()), (MAX_PEOPLE, "a4999@example.com"));
        assert_eq!(whole.from.unwrap().email, "alice@example.com");
        assert_eq!(whole.subject.chars().count(), MAX_TEXT);
    }

    #[test]
    fn reorders_accounts_in_their_own_places() {
        let store = Store::open_in_memory().unwrap();
        for id in ["a", "b", "c", "d"] {
            store.upsert_account(&Account { id: id.into(), ..account() }).unwrap();
        }
        let ids = |store: &Store| store.list_accounts().unwrap().into_iter().map(|a| a.id).collect::<Vec<_>>();
        store.reorder_accounts(&["c".into(), "a".into()]).unwrap();
        assert_eq!(ids(&store), ["c", "b", "a", "d"]);
        store.reorder_accounts(&["d".into(), "x".into(), "b".into(), "a".into(), "c".into()]).unwrap();
        assert_eq!(ids(&store), ["d", "b", "a", "c"]);
        // Saving an account keeps its place.
        store.upsert_account(&Account { id: "d".into(), ..account() }).unwrap();
        assert_eq!(ids(&store), ["d", "b", "a", "c"]);
    }

    #[test]
    fn pinned_snoozed_and_focused_messages() {
        let (store, inbox) = setup();
        let mut news = msg("3", 300);
        news.from = Some(Address::new(None, "news@shop.example"));
        news.focused = Some(false);
        store
            .apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100), msg("2", 200), news], ..Default::default() })
            .unwrap();
        let id = |r: &str| message_id(&inbox.id, r);
        // Pinned first, then by date.
        store.set_pinned(&id("1"), true).unwrap();
        let list = store.list_messages(&inbox.id, 0, 10).unwrap();
        assert_eq!(list.iter().map(|m| m.remote_id.as_str()).collect::<Vec<_>>(), ["1", "3", "2"]);
        // Snoozed messages are hidden until due.
        store.set_snooze(&id("2"), Some(Utc::now() + chrono::Duration::hours(1))).unwrap();
        assert_eq!(store.list_messages(&inbox.id, 0, 10).unwrap().len(), 2);
        assert_eq!(store.snoozed().unwrap().len(), 1);
        assert!(store.due_snoozes(Utc::now().timestamp()).unwrap().is_empty());
        assert_eq!(store.due_snoozes(Utc::now().timestamp() + 7200).unwrap(), vec![id("2")]);
        // Focused inbox: the newsletter is "other" until the user moves the sender.
        let other = store.list_messages_filtered(&inbox.id, 0, 10, Some(false)).unwrap();
        assert!(other.iter().any(|m| m.remote_id == "3"));
        store.set_focused(&id("3"), true, true).unwrap();
        let focused = store.list_messages_filtered(&inbox.id, 0, 10, Some(true)).unwrap();
        assert!(focused.iter().any(|m| m.remote_id == "3"));
        // Ignored conversations.
        store.ignore_thread("acc1", "subject 1", true).unwrap();
        assert!(store.is_thread_ignored("acc1", "subject 1").unwrap());
        assert_eq!(store.messages_from(&inbox.id, "ALICE@example.com").unwrap().len(), 2);
    }

    #[test]
    fn keeps_verified_senders() {
        let (store, inbox) = setup();
        let mut news = msg("1", 100);
        news.sender_verified = true;
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![news, msg("2", 200)], ..Default::default() }).unwrap();
        let verified = |store: &Store| store.list_messages(&inbox.id, 0, 10).unwrap().into_iter().map(|m| (m.remote_id, m.sender_verified)).collect::<Vec<_>>();
        assert_eq!(verified(&store), [("2".to_string(), false), ("1".to_string(), true)]);
        // A later sync without the mark (IMAP fallback) does not drop it.
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100)], ..Default::default() }).unwrap();
        assert_eq!(verified(&store)[1], ("1".to_string(), true));
    }

    #[test]
    fn well_known_folders_keep_their_role() {
        let (store, inbox) = setup();
        // The role lookup failed: the inbox comes back as an ordinary folder.
        let folders = store
            .sync_folders("acc1", &[remote_folder("Archiv", FolderRole::Other), remote_folder("INBOX", FolderRole::Other)])
            .unwrap();
        assert_eq!(folders[0].id, inbox.id);
        assert_eq!(folders[0].role, FolderRole::Inbox);
        // Another folder is the inbox now: the server wins.
        let folders = store
            .sync_folders("acc1", &[remote_folder("Archiv", FolderRole::Inbox), remote_folder("INBOX", FolderRole::Other)])
            .unwrap();
        assert_eq!(folders[0].remote_id, "Archiv");
        assert_eq!(folders.iter().filter(|f| f.role == FolderRole::Inbox).count(), 1);
    }

    #[test]
    fn folders_and_messages_roundtrip() {
        let (store, inbox) = setup();
        let changes = FolderChanges {
            upserted: vec![msg("1", 100), msg("2", 200)],
            new_state: Some("state-1".into()),
            ..Default::default()
        };
        store.apply_changes(&inbox, &changes).unwrap();
        let list = store.list_messages(&inbox.id, 0, 50).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].remote_id, "2", "newest first");
        assert_eq!(store.folder_sync_state(&inbox.id).unwrap().as_deref(), Some("state-1"));
        assert_eq!(store.oldest_message(&inbox.id).unwrap().unwrap().0, "1");

        store
            .apply_changes(&inbox, &FolderChanges { present: Some(vec!["2".into()]), ..Default::default() })
            .unwrap();
        assert_eq!(store.list_messages(&inbox.id, 0, 50).unwrap().len(), 1);

        store.sync_folders("acc1", &[remote_folder("Archiv", FolderRole::Other)]).unwrap();
        assert!(store.get_folder(&inbox.id).is_err());
    }

    #[test]
    fn full_text_search_includes_bodies() {
        let (store, inbox) = setup();
        store
            .apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100), msg("2", 200)], ..Default::default() })
            .unwrap();
        let id = message_id(&inbox.id, "1");
        let body = MessageBody { html: Some("<p>Die Rechnung für den Serverschrank</p>".into()), text: None, attachments: vec![], security: None };
        store.save_body(&id, &FetchedBody { body, raw: None, recipients: None }).unwrap();

        assert_eq!(store.search("serverschr", None, 10).unwrap().len(), 1, "prefix match in body");
        assert_eq!(store.search("rechnung fur", None, 10).unwrap().len(), 1, "diacritics are folded");
        assert_eq!(store.search("alice", None, 10).unwrap().len(), 2, "sender");
        assert!(store.search("bob", None, 10).unwrap().is_empty());
        store.delete_message(&id).unwrap();
        assert!(store.search("serverschrank", None, 10).unwrap().is_empty(), "index follows deletes");
    }

    #[test]
    fn follow_up_dates() {
        let (store, inbox) = setup();
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100)], ..Default::default() }).unwrap();
        let id = message_id(&inbox.id, "1");
        let due = chrono::NaiveDate::from_ymd_opt(2026, 11, 27);
        store.set_follow_up(&id, &FollowUp { start: due, due, done: false }).unwrap();
        let m = store.get_message(&id).unwrap();
        assert!(m.is_flagged);
        assert_eq!(m.follow_up.due, due);

        // IMAP knows no dates: a sync keeps the local ones.
        let mut flagged = msg("1", 100);
        flagged.is_flagged = true;
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![flagged.clone()], ..Default::default() }).unwrap();
        assert_eq!(store.get_message(&id).unwrap().follow_up.due, due);
        // Exchange and Graph send theirs.
        flagged.follow_up = Some(FollowUp { start: None, due: None, done: true });
        flagged.is_flagged = false;
        store.apply_changes(&inbox, &FolderChanges { upserted: vec![flagged], ..Default::default() }).unwrap();
        let m = store.get_message(&id).unwrap();
        assert!(m.follow_up.done && !m.is_flagged && m.follow_up.due.is_none());

        store.set_flagged(&id, true).unwrap();
        assert!(!store.get_message(&id).unwrap().follow_up.done, "flagging again reopens it");
        store.set_follow_up(&id, &FollowUp { start: due, due, done: false }).unwrap();
        store.set_flagged(&id, false).unwrap();
        assert_eq!(store.get_message(&id).unwrap().follow_up, FollowUp::default(), "clearing the flag drops the dates");
    }

    #[test]
    fn queued_folder_actions_protect_local_state() {
        let (store, inbox) = setup();
        let all = FolderChanges { upserted: vec![msg("1", 100), msg("2", 200)], ..Default::default() };
        store.apply_changes(&inbox, &all).unwrap();

        store.mark_folder_read(&inbox.id).unwrap();
        let op = PendingOp::MarkFolderRead { folder_remote_id: "INBOX".into() };
        let read_op = store.enqueue_op("acc1", Some(&inbox.id), None, &op).unwrap();
        store.apply_changes(&inbox, &all).unwrap();
        assert!(store.get_message(&message_id(&inbox.id, "2")).unwrap().is_read, "unread state from the server is not taken over yet");

        store.clear_folder(&inbox.id).unwrap();
        let op = PendingOp::EmptyFolder { folder_remote_id: "INBOX".into(), trash_remote_id: None };
        let empty_op = store.enqueue_op("acc1", Some(&inbox.id), None, &op).unwrap();
        store.apply_changes(&inbox, &all).unwrap();
        assert!(!store.message_exists(&message_id(&inbox.id, "1")).unwrap(), "emptied folder stays empty");

        store.complete_op(read_op).unwrap();
        store.complete_op(empty_op).unwrap();
        store.apply_changes(&inbox, &all).unwrap();
        assert!(store.message_exists(&message_id(&inbox.id, "1")).unwrap());
    }

    #[test]
    fn pending_ops_protect_local_state() {
        let (store, inbox) = setup();
        store
            .apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100), msg("2", 200)], ..Default::default() })
            .unwrap();
        let id1 = message_id(&inbox.id, "1");
        let id2 = message_id(&inbox.id, "2");

        // Local "read" not yet on the server, message 2 deleted locally.
        store.set_read(&id1, true).unwrap();
        let op = PendingOp::SetFlags { folder_remote_id: "INBOX".into(), message_remote_id: "1".into(), read: Some(true), flagged: None };
        store.enqueue_op("acc1", Some(&inbox.id), Some("1"), &op).unwrap();
        store.delete_message(&id2).unwrap();
        let op = PendingOp::Delete { folder_remote_id: "INBOX".into(), message_remote_id: "2".into() };
        store.enqueue_op("acc1", Some(&inbox.id), Some("2"), &op).unwrap();

        // A sync with the old server state must not undo either change.
        store
            .apply_changes(&inbox, &FolderChanges { upserted: vec![msg("1", 100), msg("2", 200)], ..Default::default() })
            .unwrap();
        assert!(store.get_message(&id1).unwrap().is_read);
        assert!(!store.message_exists(&id2).unwrap());

        let counts = store.op_counts("acc1").unwrap();
        assert_eq!((counts.pending, counts.outbox), (2, 0));
        let due = store.due_ops("acc1", i64::MAX).unwrap();
        assert_eq!(due.len(), 2);
        store.retry_op_later(due[0].0, "offline", i64::MAX).unwrap();
        assert_eq!(store.due_ops("acc1", 0).unwrap().len(), 1);
        store.complete_op(due[1].0).unwrap();
        assert_eq!(store.op_counts("acc1").unwrap().pending, 1);
    }

    #[test]
    fn conversations_categories_and_scheduled_ops() {
        let (store, folder) = setup();
        let mut a = msg("1", 100);
        a.subject = "Angebot".into();
        let mut b = msg("2", 200);
        b.subject = "AW: Angebot".into();
        b.categories = Some(vec!["Rot".into()]);
        let c = msg("3", 300);
        store.insert_messages(&folder, &[a, b, c]).unwrap();
        let id1 = message_id(&folder.id, "1");
        let thread = store.conversation("acc1", "angebot", 10).unwrap();
        assert_eq!(thread.iter().map(|m| m.remote_id.as_str()).collect::<Vec<_>>(), ["1", "2"]);
        assert_eq!(thread[1].categories, ["Rot"]);
        store.set_categories(&id1, &["Blau".to_string()]).unwrap();
        assert_eq!(store.all_categories().unwrap(), ["Blau", "Rot"]);
        assert_eq!(store.thread_counts("acc1", &["angebot".into()]).unwrap()["angebot"], 2);

        // A sync without category information keeps local categories.
        let mut again = msg("1", 100);
        again.subject = "Angebot".into();
        store.insert_messages(&folder, &[again]).unwrap();
        assert_eq!(store.get_message(&id1).unwrap().categories, ["Blau"]);

        // Delayed sending: not due before send_at, and "retry now" keeps the time.
        let op = PendingOp::Delete { folder_remote_id: "INBOX".into(), message_remote_id: "1".into() };
        let id = store.enqueue_op_at("acc1", None, None, &op, Some(5_000)).unwrap();
        assert!(store.due_ops("acc1", 4_999).unwrap().is_empty());
        store.retry_ops_now("acc1").unwrap();
        assert!(store.due_ops("acc1", 4_999).unwrap().is_empty());
        assert_eq!(store.due_ops("acc1", 5_000).unwrap().len(), 1);
        assert_eq!(store.op_send_at(id).unwrap(), Some(5_000));
    }

    #[test]
    fn migrates_v1_database() {
        let path = std::env::temp_dir().join(format!("ondura-migrate-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(SCHEMA_V1).unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            conn.execute("INSERT INTO accounts(id, data) VALUES ('a', ?1)", [serde_json::to_string(&account()).unwrap()]).unwrap();
            conn.execute("INSERT INTO folders(id, account_id, remote_id, name, role) VALUES ('f', 'a', 'INBOX', 'Inbox', 'inbox')", []).unwrap();
            conn.execute(
                "INSERT INTO messages VALUES ('m', 'a', 'f', '1', 'Altes Angebot', 'Bob', 'bob@x.de', '[]', '[]', 1, 'vorschau', 0, 0, 0, 'normal', NULL)",
                [],
            )
            .unwrap();
        }
        let store = Store::open(&path).unwrap();
        assert_eq!(store.search("angebot", None, 10).unwrap().len(), 1, "existing rows are indexed");
        assert_eq!(store.list_accounts().unwrap().len(), 1);
        drop(store);
        let _ = std::fs::remove_file(&path);
    }
}
