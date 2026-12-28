//! The dates of files and folders: what is synced to another computer keeps
//! the date it has where it comes from, instead of getting the time of the
//! sync.
//!
//! A file goes up with its date and comes down with it. Files uploaded by
//! releases that didn't send it have the time of the upload in the drive: the
//! computer they come from still knows better and tells the drive
//! (`/cloud/dates`), and the others follow.
//!
//! A folder's date changes with everything put into it, so the pass puts it
//! back at the end ([`Dates::finish`]).

use super::*;

/// Dates less apart than this are the same (some disks count in two
/// seconds).
const SAME: i64 = 2;
/// Told in one request.
const BATCH: usize = 1000;

/// What was told already, by item: a drive one may only read keeps its own.
static TOLD: Mutex<BTreeMap<i64, i64>> = Mutex::new(BTreeMap::new());

/// The dates a pass has to see to.
#[derive(Default)]
pub(super) struct Dates {
    /// Folders in which the pass put or took something away, with the date of
    /// the newest file that came.
    touched: BTreeMap<String, i64>,
    /// Folders that are to get the date they have in the drive.
    folders: BTreeSet<String>,
    /// For the drive: item, its contents, date.
    tell: Vec<(i64, i64, i64)>,
}

impl Dates {
    /// Something came to `path`, or went from there.
    pub(super) fn touch(&mut self, path: &str, date: i64) {
        if let Some(folder) = parent_of(path) {
            let newest = self.touched.entry(folder.to_string()).or_default();
            *newest = date.max(*newest);
        }
    }

    /// The pass made this folder.
    pub(super) fn made(&mut self, path: &str) {
        self.touch(path, 0);
        self.folders.insert(path.to_string());
    }

    /// A folder that is on both sides, with the date of the drive not looked
    /// at yet.
    pub(super) fn folder(&mut self, path: &str, ln: &LocalNode, rn: &RemoteNode) {
        // Here before it was in the drive: it comes from this computer.
        let ours = if ln.born > 0 { ln.born < rn.updated } else { ln.mtime < rn.updated };
        if ours && ln.mtime + SAME < rn.updated {
            self.tell(rn, ln.mtime);
        } else if !ours {
            self.folders.insert(path.to_string());
        }
    }

    /// The date of an unchanged file, once it is another one in the drive
    /// than the last pass saw (`news`). Its date on this computer now.
    pub(super) fn file(&mut self, pair: &Pair, full: &Path, ln: &LocalNode, rn: &RemoteNode, news: bool) -> i64 {
        // Not ours to change: a file another cloud storage keeps in sync.
        if rn.updated <= 0 || (ln.cloud.placeholder && !pair.virt) {
            return ln.mtime;
        }
        if ln.mtime + SAME < rn.updated {
            self.tell(rn, ln.mtime);
        } else if news && rn.updated + SAME < ln.mtime && as_found(full, Some(ln)) && cloud::set_date(full, rn.updated).is_ok() {
            return std::fs::symlink_metadata(full).map(|m| mtime(&m)).unwrap_or(ln.mtime);
        }
        ln.mtime
    }

    fn tell(&mut self, rn: &RemoteNode, date: i64) {
        // Servers that don't number the contents don't take dates.
        let Some(contents) = rn.contents else { return };
        if date > 0 && TOLD.lock().unwrap().insert(rn.id, date) != Some(date) {
            self.tell.push((rn.id, contents, date));
        }
    }

    /// Puts the dates of folders back and tells the drive what it doesn't
    /// know yet.
    pub(super) async fn finish(self, remote: &Remote<'_>, pair: &Pair, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>) {
        let mut wanted: BTreeMap<&str, i64> = BTreeMap::new();
        for (folder, came) in &self.touched {
            if let Some(ln) = l.get(folder).filter(|n| n.folder && n.mtime > 0) {
                wanted.insert(folder, ln.mtime.max(*came));
            }
        }
        let newest = if self.folders.is_empty() { HashMap::new() } else { newest_inside(r) };
        for folder in &self.folders {
            if let Some(rn) = r.get(folder) {
                wanted.insert(folder, folder_date(rn, newest.get(folder.as_str()).copied()));
            }
        }
        for (folder, date) in wanted {
            let full = pair.local.join(folder);
            let Ok(meta) = std::fs::symlink_metadata(&full) else { continue };
            // Never a later one: it is newer because something came.
            if meta.is_dir() && date > 0 && date + SAME < mtime(&meta) && cloud::set_date(&full, date).is_err() {
                continue;
            }
            if self.folders.contains(folder)
                && let (Some(s), Some(rn)) = (seen.get_mut(folder), r.get(folder))
            {
                *s = Seen::folder(rn);
            }
        }
        for some in self.tell.chunks(BATCH) {
            wrote();
            if let Err(e) = remote.req.json("POST", "/cloud/dates", "", Some(&json!({ "drive": remote.drive, "items": some }))).await {
                tracing::debug!(error = %e, "dates not told");
                // Tried again in the next pass.
                let mut told = TOLD.lock().unwrap();
                some.iter().for_each(|(id, ..)| {
                    told.remove(id);
                });
                break;
            }
        }
    }
}

/// The date of the newest file in each folder, at any depth.
fn newest_inside(r: &BTreeMap<String, RemoteNode>) -> HashMap<&str, i64> {
    let mut out: HashMap<&str, i64> = HashMap::new();
    for (path, n) in r.iter().filter(|(_, n)| !n.folder) {
        for (i, _) in path.match_indices('/') {
            let newest = out.entry(&path[..i]).or_default();
            *newest = n.updated.max(*newest);
        }
    }
    out
}

/// A folder's date: the one it has on the computer it comes from. While the
/// drive only knows when it was put there, the date of the newest file in it
/// says more.
fn folder_date(rn: &RemoteNode, newest: Option<i64>) -> i64 {
    match newest {
        Some(newest) if rn.contents != Some(1) && newest > 0 => newest.min(rn.updated),
        _ => rn.updated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_is_as_old_as_what_is_in_it() {
        let node = |folder, updated, contents| RemoteNode { id: 1, parent: None, folder, size: 0, updated, contents, behind: false };
        let r: BTreeMap<String, RemoteNode> = [
            ("A", node(true, 900, Some(0))),
            ("A/B", node(true, 900, Some(0))),
            ("A/B/x.txt", node(false, 300, Some(5))),
            ("A/y.txt", node(false, 200, Some(5))),
            ("Leer", node(true, 900, Some(0))),
            ("Wie dort", node(true, 100, Some(1))),
            ("Wie dort/z.txt", node(false, 50, Some(5))),
            ("Neuer", node(true, 100, None)),
            ("Neuer/z.txt", node(false, 500, None)),
        ]
        .into_iter()
        .map(|(p, n)| (p.to_string(), n))
        .collect();
        let newest = newest_inside(&r);
        let date = |p: &str| folder_date(&r[p], newest.get(p).copied());
        assert_eq!([date("A"), date("A/B"), date("Leer"), date("Wie dort"), date("Neuer")], [300, 300, 900, 100, 100]);
    }
}
