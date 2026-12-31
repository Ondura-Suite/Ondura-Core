//! Profile pictures and sender logos kept on this computer.
//!
//! Every app of the suite is a process of its own. A file they share means
//! a picture is there the moment a window opens, and the servers are asked
//! once for all of them. Losing the file costs nothing but asking again.

use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};

use crate::Result;
use crate::model::Photo;

/// How long an answer (also "has none") counts before the server is asked
/// again. The picture itself is kept until the server says otherwise.
pub const PHOTO_TTL: Duration = Duration::from_secs(30 * 60);
/// What the file may hold: one entry per sender ever seen adds up.
const MAX_PHOTOS: i64 = 2_000;
const MAX_BYTES: i64 = 64 * 1024 * 1024;

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS photos (
    key          TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data         BLOB,
    size         INTEGER NOT NULL,
    checked      INTEGER NOT NULL
);";

/// What is known about a picture.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    /// `None`: the server said there is none.
    pub photo: Option<Photo>,
    /// Asked for within [`PHOTO_TTL`].
    pub fresh: bool,
}

pub struct PhotoCache {
    conn: Mutex<Connection>,
}

impl PhotoCache {
    /// The cache in `path`. A file that can't be read is started over; if
    /// that fails too, pictures are kept for this session only.
    pub fn open(path: &Path) -> Self {
        let attempt = || Self::init(Connection::open(path)?);
        attempt()
            .or_else(|e| {
                tracing::warn!(error = %e, "the picture cache can't be read, starting over");
                let _ = std::fs::remove_file(path);
                attempt()
            })
            .unwrap_or_else(|_| Self::in_memory())
    }

    pub fn in_memory() -> Self {
        Self::init(Connection::open_in_memory().expect("SQLite in memory")).expect("picture cache in memory")
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(2))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What is kept for `key`, `None` if nobody asked yet.
    pub fn get(&self, key: &str) -> Option<Kept> {
        self.at(key, chrono::Utc::now().timestamp())
    }

    fn at(&self, key: &str, now: i64) -> Option<Kept> {
        self.conn()
            .query_row("SELECT content_type, data, checked FROM photos WHERE key = ?1", [key], |r| {
                let content_type: String = r.get(0)?;
                let data: Option<Vec<u8>> = r.get(1)?;
                let checked: i64 = r.get(2)?;
                // A clock that was set back must not keep an answer for years.
                Ok(Kept { photo: data.map(|data| Photo { content_type, data }), fresh: (0..PHOTO_TTL.as_secs() as i64).contains(&(now - checked)) })
            })
            .optional()
            .unwrap_or_default()
    }

    /// Keeps the server's answer for `key`.
    pub fn put(&self, key: &str, photo: Option<&Photo>) {
        if let Err(e) = self.store(key, photo, chrono::Utc::now().timestamp()) {
            tracing::debug!(error = %e, "could not keep a picture");
        }
    }

    fn store(&self, key: &str, photo: Option<&Photo>, now: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO photos(key, content_type, data, size, checked) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, size = excluded.size, checked = excluded.checked",
            params![key, photo.map_or("", |p| &p.content_type), photo.map(|p| &p.data), photo.map_or(0, |p| p.data.len() as i64), now],
        )?;
        let (count, bytes): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM photos", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        if count > MAX_PHOTOS || bytes > MAX_BYTES {
            // The longest unused go, down to three quarters.
            conn.execute(
                "DELETE FROM photos WHERE key IN (SELECT key FROM
                    (SELECT key, ROW_NUMBER() OVER w AS n, SUM(size) OVER w AS total FROM photos WINDOW w AS (ORDER BY checked DESC, key ROWS UNBOUNDED PRECEDING))
                  WHERE n > ?1 OR total > ?2)",
                params![MAX_PHOTOS * 3 / 4, MAX_BYTES * 3 / 4],
            )?;
        }
        Ok(())
    }

    /// Forgets everything (an account was removed: its server's pictures
    /// have no business here any more).
    pub fn clear(&self) {
        if let Err(e) = self.conn().execute("DELETE FROM photos", []) {
            tracing::warn!(error = %e, "could not empty the picture cache");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(data: &[u8]) -> Photo {
        Photo { content_type: "image/png".into(), data: data.to_vec() }
    }

    #[test]
    fn pictures_outlive_the_app() {
        let dir = std::env::temp_dir().join(format!("ondura-photos-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("photos.sqlite");
        let first = PhotoCache::open(&path);
        assert_eq!(first.get("a@b.c"), None);
        first.put("a@b.c", Some(&png(b"one")));
        first.put("nobody@b.c", None);
        // Another app has the file open at the same time.
        let second = PhotoCache::open(&path);
        assert_eq!(second.get("a@b.c"), Some(Kept { photo: Some(png(b"one")), fresh: true }));
        assert_eq!(second.get("nobody@b.c"), Some(Kept { photo: None, fresh: true }));
        second.put("a@b.c", None);
        assert_eq!(first.get("a@b.c").unwrap().photo, None);
        drop((first, second));

        std::fs::write(&path, vec![b'x'; 4096]).unwrap();
        let again = PhotoCache::open(&path);
        assert_eq!(again.get("a@b.c"), None);
        again.put("a@b.c", Some(&png(b"two")));
        assert_eq!(PhotoCache::open(&path).get("a@b.c").unwrap().photo, Some(png(b"two")));
        again.clear();
        assert_eq!(again.get("a@b.c"), None);
        drop(again);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_answers_are_asked_again() {
        let c = PhotoCache::in_memory();
        c.store("a@b.c", Some(&png(b"one")), 10_000).unwrap();
        assert!(c.at("a@b.c", 10_000 + 1799).unwrap().fresh);
        assert_eq!(c.at("a@b.c", 10_000 + 1800), Some(Kept { photo: Some(png(b"one")), fresh: false }));
        assert!(!c.at("a@b.c", 9_000).unwrap().fresh);
    }

    #[test]
    fn the_file_stays_small() {
        let c = PhotoCache::in_memory();
        for i in 0..=MAX_PHOTOS {
            c.store(&format!("{i}@b.c"), None, i).unwrap();
        }
        assert_eq!(c.get("0@b.c"), None);
        assert!(c.get(&format!("{MAX_PHOTOS}@b.c")).is_some());
        let big = png(&vec![0; 1024 * 1024]);
        for i in 0..70 {
            c.store(&format!("big{i}@b.c"), Some(&big), 10_000 + i).unwrap();
        }
        let bytes: i64 = c.conn().query_row("SELECT SUM(size) FROM photos", [], |r| r.get(0)).unwrap();
        assert!(bytes <= MAX_BYTES);
        assert_eq!(c.get("big0@b.c"), None);
        assert!(c.get("big69@b.c").unwrap().photo.is_some());
    }
}
