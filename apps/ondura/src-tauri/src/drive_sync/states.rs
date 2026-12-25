//! What the Explorer shows beside the files and folders of a sync root
//! (Windows).
//!
//! Its arrows ("sync pending") stand for everything that isn't marked as in
//! sync, and for each folder something like that is in. A pass marks what it
//! transfers; the rest is seen to here, after the pass:
//!
//! * files and folders that are the same on both sides, but lost their mark (a
//!   folder something was put into, a file that was open when it was to be
//!   marked);
//! * files that are never synced (desktop.ini, lock files of Office): they are
//!   marked as left out.

use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};

/// What was seen to since the program started, with the date it had then.
static DONE: Mutex<BTreeSet<u64>> = Mutex::new(BTreeSet::new());

/// Calls `f` unless that was done for the path with this date.
fn once(path: &Path, date: i64, f: impl FnOnce() -> Result<(), String>) {
    let mut h = DefaultHasher::new();
    (path, date).hash(&mut h);
    let key = h.finish();
    if DONE.lock().unwrap().contains(&key) {
        return;
    }
    match f() {
        Ok(()) => {
            DONE.lock().unwrap().insert(key);
        }
        // In use, perhaps: the next pass tries again.
        Err(e) => tracing::debug!(error = %e, path = %path.display(), "the Explorer may show arrows here"),
    }
}

/// After a pass over the sync root `root` that found `l` there. Returns how
/// many were not marked as in sync.
pub(super) fn settle(root: &Path, l: &BTreeMap<String, LocalNode>, seen: &HashMap<String, Seen>) -> usize {
    let mut marked = 0;
    for (path, n) in l {
        // Not what is still to be synced.
        if !seen.get(path).is_some_and(|s| s.folder == n.folder && (n.folder || !local_changed(n, s))) {
            continue;
        }
        let full = root.join(path);
        once(&full, n.mtime, || {
            marked += cloud::settle(&full, (!n.folder).then_some((n.size, n.mtime)))? as usize;
            Ok(())
        });
    }
    for folder in std::iter::once("").chain(l.iter().filter(|(_, n)| n.folder).map(|(p, _)| p.as_str())) {
        for e in std::fs::read_dir(root.join(folder)).into_iter().flatten().flatten().filter(|e| ignored(&e.file_name().to_string_lossy())) {
            let made = e.metadata().map(|m| seconds(m.created())).unwrap_or_default();
            once(&e.path(), made, || cloud::leave_out(&e.path()));
        }
    }
    marked
}
