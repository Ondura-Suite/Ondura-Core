//! What keeps Ondura Drive from deleting by mistake.
//!
//! "Not there any more" only means "deleted" when nothing else changed since
//! the last pass. So the state of a pair (what the last pass saw) counts only
//! for the place it was made for:
//!
//! * [`Place`] names the account, the drive, the folder in it and the folder
//!   on this computer. A setting that changes one of them starts afresh.
//! * A hidden file with a random name in that folder tells it from another
//!   one at the same path: a folder made again, a disk that isn't there.
//!
//! Afresh means: the two sides are merged. Nothing is deleted then, on
//! neither side. A deletion also needs the hidden file at the moment it is
//! made ([`Mark::still_there`]).
//!
//! What remains are real deletions. Many at once wait for the user
//! ([`may_delete`]), whichever side they come from.
//!
//! Settings change only between two passes ([`halt`]): a pass that runs with
//! the old ones would take what a new setting removed for deleted.

use super::*;

/// Start of the hidden file's name (names like it are never synced, see
/// [`ignored`]).
const MARK: &str = ".ondura-folder-";

/// Where the state of a pair belongs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Place {
    account: String,
    drive: i64,
    base: Option<i64>,
    local: String,
    mark: String,
    /// Taken over from a release before there were places, and no pass has
    /// looked through that state yet.
    old: bool,
}

/// What a pass begins with.
pub(super) struct Opened {
    /// What the last pass saw, or nothing when that belongs to another place.
    pub(super) seen: HashMap<String, Seen>,
    pub(super) mark: Mark,
    /// `seen` is from a release that didn't look after it as well: what is
    /// missing on one side must not count as deleted. Until [`settled`].
    pub(super) old: bool,
}

/// The hidden file of a synced folder.
#[derive(Debug, Clone, Default)]
pub(super) struct Mark(PathBuf);

impl Mark {
    /// Whether this is still the folder the pass began with. Asked before
    /// every deletion.
    pub(super) fn still_there(&self) -> CmdResult<()> {
        match std::fs::symlink_metadata(&self.0) {
            Ok(_) => Ok(()),
            Err(_) => Err(away(self.0.parent().unwrap_or(&self.0))),
        }
    }
}

fn away(folder: &Path) -> String {
    ondura_i18n::tr!("Der Ordner „{0}“ ist nicht erreichbar. Ondura Drive wartet, bis er wieder da ist.", folder.display())
}

fn place_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.place.json"))
}

fn load_place(dir: &Path, id: &str) -> Option<Place> {
    std::fs::read(place_path(dir, id)).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

/// Forgets what was seen of a pair: the next pass merges both sides.
pub(super) fn forget(dir: &Path, id: &str) {
    forget_held(id);
    let _ = std::fs::remove_file(dir.join(format!("{id}.json")));
    let _ = std::fs::remove_file(place_path(dir, id));
}

/// Another account or folder: nothing that was seen counts any more. The
/// hidden files stay, the next pass finds or renews them.
pub(super) fn forget_all(dir: &Path) {
    with_held(|held| held.clear());
    let _ = std::fs::remove_dir_all(dir);
}

/// Whether nearly everything the last pass saw is still on this computer
/// (for a state from before there were places).
fn mostly_there(local: &Path, seen: &HashMap<String, Seen>) -> bool {
    let missing = seen.keys().filter(|p| std::fs::symlink_metadata(local.join(p)).is_err()).count();
    missing <= (seen.len() / 10).max(3) && missing < seen.len()
}

/// Counts folders that got a new hidden file: they may be other folders at
/// the same path, so whoever watches them has to look again.
pub(super) static RENEWED: AtomicU64 = AtomicU64::new(0);

/// Makes the folder of a pair unless it is there. Not when it was there
/// before and the folder around it is gone too: a disk that isn't connected.
pub(super) fn make_folder(local: &Path, known: bool) -> CmdResult<()> {
    if local.is_dir() {
        return Ok(());
    }
    if known && !local.parent().is_some_and(Path::is_dir) {
        return Err(away(local));
    }
    std::fs::create_dir_all(local).map_err(|e| format!("{}: {e}", local.display()))
}

/// Whether a pair was synced before.
pub(super) fn known(dir: &Path, id: &str) -> bool {
    place_path(dir, id).exists() || dir.join(format!("{id}.json")).exists()
}

/// Whether an earlier release wrote down what it saw of a pair, and no pass
/// has looked through that yet.
pub(super) fn unsettled(dir: &Path, id: &str) -> bool {
    match load_place(dir, id) {
        Some(p) => p.old,
        None => dir.join(format!("{id}.json")).exists(),
    }
}

/// What the last pass saw of the folder `local`, and its folder in the
/// drive: only when it is still that one.
pub(super) fn trusted(dir: &Path, id: &str, local: &Path, account: &str) -> Option<(i64, HashMap<String, Seen>)> {
    let p = load_place(dir, id)?;
    let same = !p.old && p.account == account && Path::new(&p.local) == local && !p.mark.is_empty() && local.join(&p.mark).exists();
    let seen = std::fs::read(dir.join(format!("{id}.json"))).ok().and_then(|b| serde_json::from_slice(&b).ok())?;
    p.base.filter(|_| same).map(|base| (base, without_orphans(seen)))
}

fn save_place(dir: &Path, id: &str, place: &Place) -> CmdResult<()> {
    let _ = std::fs::create_dir_all(dir);
    std::fs::write(place_path(dir, id), serde_json::to_vec(place).unwrap_or_default()).map_err(|e| e.to_string())
}

/// The state of an earlier release was looked through and written again.
pub(super) fn settled(dir: &Path, id: &str) -> CmdResult<()> {
    match load_place(dir, id) {
        Some(p) => save_place(dir, id, &Place { old: false, ..p }),
        None => Ok(()),
    }
}

/// Drops what has no folder in the state any more. Releases up to 1.1.110
/// left such entries when a folder went on both sides. Once a folder of that
/// name was in the drive again, they looked like a deletion here.
fn without_orphans(mut seen: HashMap<String, Seen>) -> HashMap<String, Seen> {
    let folders: HashSet<String> = seen.iter().filter(|(_, s)| s.folder).map(|(p, _)| p.clone()).collect();
    seen.retain(|p, _| p.match_indices('/').all(|(i, _)| folders.contains(&p[..i])));
    seen
}

/// The state of a pair for a pass.
pub(super) fn open(dir: &Path, pair: &Pair, account: &str, drive: i64, base: Option<i64>) -> CmdResult<Opened> {
    let there = pair.local.is_dir();
    let old = load_place(dir, &pair.id);
    let seen = without_orphans(load_state(dir, pair));
    make_folder(&pair.local, old.is_some() || !seen.is_empty())?;
    let mut now = Place { account: account.into(), drive, base, local: pair.local.to_string_lossy().into_owned(), mark: String::new(), old: false };
    let marked = |p: &Place| !p.mark.is_empty() && std::fs::symlink_metadata(pair.local.join(&p.mark)).is_ok();
    let trusted = match &old {
        Some(p) => there && marked(p) && Place { mark: String::new(), old: false, ..p.clone() } == now,
        None => seen.is_empty() || (there && mostly_there(&pair.local, &seen)),
    };
    now.mark = match &old {
        Some(p) if marked(p) => p.mark.clone(),
        _ => {
            let name = format!("{MARK}{}", uuid::Uuid::new_v4().simple());
            let file = pair.local.join(&name);
            std::fs::write(&file, b"").map_err(|e| format!("{}: {e}", pair.local.display()))?;
            cloud::hide(&file);
            RENEWED.fetch_add(1, Ordering::Relaxed);
            name
        }
    };
    let mark = Mark(pair.local.join(&now.mark));
    now.old = trusted && old.as_ref().map_or(!seen.is_empty(), |p| p.old);
    let seen = if trusted {
        seen
    } else {
        if !seen.is_empty() {
            tracing::warn!(pair = %pair.id, folder = %pair.local.display(), there, "not the folder of the last pass: merged afresh, nothing is deleted");
            if let Some(app) = app() {
                use ondura_i18n::tr;
                let name = pair.local.file_name().unwrap_or_default().to_string_lossy();
                crate::notify::show(&app, &tr!("Ondura Drive"), &tr!("Der Ordner „{0}“ fehlte oder ist ein anderer als bisher. Er wird neu abgeglichen, gelöscht wird dabei nichts.", name), crate::notify::Target::App("drive"));
            }
        }
        // The state goes first: without the new place it would count again.
        save_state(dir, pair, &HashMap::new());
        HashMap::new()
    };
    if old.as_ref() != Some(&now) {
        save_place(dir, &pair.id, &now)?;
    }
    Ok(Opened { seen, mark, old: now.old })
}

// ------------------------------------------------------- many deletions --

/// Where files were deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    /// On this computer: they are to go in the drive.
    Here,
    /// In the drive (by the web app or another computer): they are to go on
    /// this computer.
    Drive,
}

/// Deletions held back until the user decides.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Held {
    paths: HashSet<String>,
    allowed: bool,
}

type AllHeld = BTreeMap<(String, Side), Held>;

static HELD: Mutex<Option<AllHeld>> = Mutex::new(None);

/// Runs `f` on what is held back. It is kept on disk: a question that isn't
/// answered must still be one after a restart, even when only a few of the
/// files are missing by then.
fn with_held<T>(f: impl FnOnce(&mut AllHeld) -> T) -> T {
    let file = state_dir().ok().map(|d| d.join("held.json"));
    let mut held = HELD.lock().unwrap();
    let held = held.get_or_insert_with(|| {
        let list: Vec<(String, Side, Held)> = file.as_ref().and_then(|f| std::fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        list.into_iter().map(|(pair, side, h)| ((pair, side), h)).collect()
    });
    let before = held.clone();
    let out = f(held);
    if *held != before {
        if let Some(file) = file {
            let list: Vec<(&String, Side, &Held)> = held.iter().map(|((pair, side), h)| (pair, *side, h)).collect();
            let _ = std::fs::create_dir_all(file.parent().unwrap_or(&file));
            if let Err(e) = std::fs::write(&file, serde_json::to_vec(&list).unwrap_or_default()) {
                tracing::warn!(error = %e, "could not keep the question about deleted files");
            }
        }
        publish(held);
    }
    out
}

/// Another setup: nothing is held back any more.
pub(super) fn forget_held(pair: &str) {
    release(pair, Side::Here);
    release(pair, Side::Drive);
}

/// When how many files were deleted.
type Steps = Vec<(i64, usize)>;

/// Files deleted lately without asking, by pair and side. Somebody deleting a
/// big folder is seen in many small steps.
static LATELY: Mutex<BTreeMap<(String, Side), Steps>> = Mutex::new(BTreeMap::new());
const LATELY_SECS: i64 = 600;

/// Whether so many of `total` files are asked about first.
fn many(side: Side, n: usize, total: usize) -> bool {
    match side {
        Side::Here => n >= 200 || (n >= 20 && n * 5 >= total) || (n >= 5 && n >= total),
        // On another computer it was asked already; here only when it looks
        // like a drive that lost its files.
        Side::Drive => (n >= 20 && n * 2 >= total) || (n >= 5 && n >= total),
    }
}

/// What waits for the user, for the window.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub side: Side,
    pub files: usize,
}

fn publish(held: &AllHeld) {
    let count = |side: Side| held.iter().filter(|((_, s), h)| *s == side && !h.allowed).map(|(_, h)| h.paths.len()).sum::<usize>();
    let list: Vec<Question> = [Side::Here, Side::Drive].into_iter().map(|side| Question { side, files: count(side) }).filter(|q| q.files > 0).collect();
    set_status(|s| s.pending_deletes = list);
}

/// Whether the deletions found in this pass (`doomed`, of `total` files) may
/// be carried to the other side. Many at once wait for the user's answer,
/// and so do those that are left of them.
pub(super) fn may_delete(pair: &str, side: Side, doomed: &[String], total: usize) -> bool {
    let key = (pair.to_string(), side);
    let mut lately = LATELY.lock().unwrap();
    let recent = lately.entry(key.clone()).or_default();
    recent.retain(|(at, _)| now() - at < LATELY_SECS);
    let before: usize = recent.iter().map(|(_, n)| n).sum();
    let (may, ask) = with_held(|held| {
        let asked = held.remove(&key);
        if let Some(h) = asked.as_ref().filter(|h| h.allowed) {
            // Not more than what was asked about.
            let more = doomed.iter().filter(|p| !h.paths.contains(*p)).count();
            if !many(side, more, total) {
                recent.clear();
                return (true, false);
            }
        }
        let left = asked.as_ref().is_some_and(|h| !h.allowed && doomed.iter().any(|p| h.paths.contains(p)));
        if !doomed.is_empty() && (left || many(side, doomed.len() + before, total + before)) {
            held.insert(key, Held { paths: doomed.iter().cloned().collect(), allowed: false });
            return (false, asked.is_none_or(|h| h.allowed));
        }
        if !doomed.is_empty() {
            recent.push((now(), doomed.len()));
        }
        (true, false)
    });
    if ask && let Some(app) = app() {
        use ondura_i18n::tr;
        let n = doomed.len();
        let (title, text) = match side {
            Side::Here => (tr!("{0} Dateien gelöscht", n), tr!("Sollen sie auch im Ondura Drive gelöscht werden? Bis Sie entscheiden, bleiben sie dort.")),
            Side::Drive => (tr!("{0} Dateien im Ondura Drive gelöscht", n), tr!("Sollen sie auch auf diesem Computer gelöscht werden? Bis Sie entscheiden, bleiben sie hier.")),
        };
        crate::notify::show(&app, &title, &text, crate::notify::Target::App("drive"));
    }
    may
}

/// "Delete them": the next pass does.
pub(super) fn allow(side: Side) {
    with_held(|held| held.iter_mut().filter(|((_, s), _)| *s == side).for_each(|(_, h)| h.allowed = true));
}

/// The pairs with deletions held back on this side.
pub(super) fn held(side: Side) -> Vec<String> {
    with_held(|held| held.keys().filter(|(_, s)| *s == side).map(|(p, _)| p.clone()).collect())
}

/// "Restore them", and they were.
pub(super) fn release(pair: &str, side: Side) {
    with_held(|held| held.remove(&(pair.to_string(), side)));
}

/// Shows what an earlier start of the program still asks.
pub(super) fn show_held() {
    with_held(|held| publish(held));
}

#[cfg(test)]
pub(super) fn held_files(pair: &str, side: Side) -> Option<usize> {
    with_held(|held| held.get(&(pair.to_string(), side)).map(|h| h.paths.len()))
}

// ------------------------------------------------------ one at a time --

/// Held by a pass, and by a change of the settings.
static PASS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// How many wait for the running pass to stop.
static HALTING: AtomicU64 = AtomicU64::new(0);
static HALT: Notify = Notify::const_new();
/// A transfer that is nearly done may finish.
const GRACE: Duration = Duration::from_secs(2);

/// The end of a pass that was stopped for a change of the settings; the next
/// one goes on where it was.
pub(super) const HALTED: &str = "halted";

pub(super) type Turn = tokio::sync::MutexGuard<'static, ()>;

/// A pass begins.
pub(super) async fn turn() -> Turn {
    PASS.lock().await
}

/// Stops the running pass and keeps the next one away while the returned
/// value lives.
pub(super) async fn halt() -> Turn {
    struct Waiting;
    impl Drop for Waiting {
        fn drop(&mut self) {
            HALTING.fetch_sub(1, Ordering::SeqCst);
        }
    }
    HALTING.fetch_add(1, Ordering::SeqCst);
    let _waiting = Waiting;
    HALT.notify_waiters();
    PASS.lock().await
}

pub(super) fn halting() -> bool {
    HALTING.load(Ordering::SeqCst) > 0
}

/// A transfer, given up when the pass is to stop.
pub(super) async fn unless_halted<T>(transfer: impl Future<Output = CmdResult<T>>) -> CmdResult<T> {
    let stop = async {
        loop {
            let mut told = std::pin::pin!(HALT.notified());
            told.as_mut().enable();
            if halting() {
                break;
            }
            told.await;
        }
        tokio::time::sleep(GRACE).await;
    };
    tokio::select! {
        done = transfer => done,
        () = stop => Err(HALTED.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(paths: &[&str]) -> HashMap<String, Seen> {
        paths.iter().map(|p| (p.to_string(), Seen { id: 1, folder: !p.contains('.'), size: 1, r: 1, l: 1, c: None })).collect()
    }

    #[test]
    fn a_state_counts_only_for_its_place() {
        let tmp = std::env::temp_dir().join(format!("ondura-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (dir, local) = (tmp.join("state"), tmp.join("Ordner"));
        let pair = Pair { id: "root".into(), drive: None, base: None, local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        let write = |names: &[&str]| {
            std::fs::create_dir_all(&local).unwrap();
            names.iter().for_each(|n| std::fs::write(local.join(n), b"x").unwrap());
        };
        let look = |pair: &Pair, account: &str, drive, base| open(&dir, pair, account, drive, base).map(|o| (o.seen.len(), o.mark)).unwrap();

        // From a release before there were places: taken over when the files
        // are there.
        write(&["a.txt", "b.txt"]);
        let state = seen(&["a.txt", "b.txt"]);
        save_state(&dir, &pair, &state);
        let (n, mark) = look(&pair, "k", 1, None);
        assert_eq!(n, 2);
        assert!(mark.still_there().is_ok());
        assert_eq!(look(&pair, "k", 1, None).0, 2);
        assert!(walk_local(&local, &mut Vec::new()).len() == 2, "the hidden file isn't synced");

        // Another account, drive or folder in it.
        for (account, drive, base) in [("k2", 1, None), ("k2", 2, None), ("k2", 2, Some(7))] {
            save_state(&dir, &pair, &state);
            assert_eq!(look(&pair, account, drive, base).0, 0, "{account} {drive} {base:?}");
            assert!(load_state(&dir, &pair).is_empty());
        }
        // Another path.
        save_state(&dir, &pair, &state);
        let moved = Pair { local: tmp.join("Woanders"), ..pair.clone() };
        assert_eq!(look(&moved, "k2", 2, Some(7)).0, 0);
        look(&pair, "k", 1, None);

        // Deleted, and there again without what was in it.
        save_state(&dir, &pair, &state);
        let (_, mark) = look(&pair, "k", 1, None);
        std::fs::remove_dir_all(&local).unwrap();
        assert!(mark.still_there().is_err());
        assert_eq!(look(&pair, "k", 1, None).0, 0);
        save_state(&dir, &pair, &state);
        std::fs::remove_dir_all(&local).unwrap();
        std::fs::create_dir_all(&local).unwrap();
        assert_eq!(look(&pair, "k", 1, None).0, 0);

        // Its disk is away: nothing is made in its place, and nothing is
        // forgotten.
        let disk = Pair { id: "lib-1".into(), local: tmp.join("disk/Ordner"), ..pair.clone() };
        look(&disk, "k", 1, None);
        save_state(&dir, &disk, &state);
        std::fs::rename(tmp.join("disk"), tmp.join("unplugged")).unwrap();
        assert!(open(&dir, &disk, "k", 1, None).is_err());
        assert!(!tmp.join("disk").exists());
        std::fs::rename(tmp.join("unplugged"), tmp.join("disk")).unwrap();
        assert_eq!(look(&disk, "k", 1, None).0, 2);

        // From an earlier release, but most of it is missing.
        let old = Pair { id: "documents".into(), ..pair.clone() };
        write(&["a.txt"]);
        save_state(&dir, &old, &seen(&["a.txt", "1.txt", "2.txt", "3.txt", "4.txt"]));
        assert_eq!(look(&old, "k", 1, None).0, 0);

        // All of it is there: taken over, but not trusted for deletions until
        // a pass has looked through it.
        save_state(&dir, &old, &seen(&["a.txt"]));
        std::fs::remove_file(place_path(&dir, "documents")).unwrap();
        assert!(open(&dir, &old, "k", 1, None).unwrap().old);
        assert!(open(&dir, &old, "k", 1, None).unwrap().old, "the pass was cut off");
        settled(&dir, "documents").unwrap();
        let o = open(&dir, &old, "k", 1, None).unwrap();
        assert!(!o.old && o.seen.len() == 1);

        // What is left of a folder that isn't in the state any more.
        std::fs::create_dir_all(local.join("P/refs")).unwrap();
        save_state(&dir, &old, &seen(&["a.txt", "P/refs", "P/refs/heads", "P/x.txt"]));
        assert_eq!(look(&old, "k", 1, None).0, 1);
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn many_deletions_wait_for_an_answer() {
        let files = |n: usize| (0..n).map(|i| format!("{i}.txt")).collect::<Vec<_>>();
        // A few of many are nothing to ask about.
        assert!(may_delete("q1", Side::Here, &files(19), 1000));
        assert!(may_delete("q2", Side::Here, &files(4), 4));
        assert!(!may_delete("q3", Side::Here, &files(5), 5), "everything");
        assert!(!may_delete("q4", Side::Here, &files(200), 100_000));
        assert!(may_delete("q5", Side::Drive, &files(300), 1000));
        assert!(!may_delete("q6", Side::Drive, &files(500), 1000));

        // One after the other they add up.
        let step = |from: usize| (from..from + 15).map(|i| format!("{i}.txt")).collect::<Vec<_>>();
        assert!(may_delete("q7", Side::Here, &step(0), 60));
        assert!(!may_delete("q7", Side::Here, &step(15), 45));
        // Brought back: no question any more.
        assert!(may_delete("q7", Side::Here, &[], 60));
        assert_eq!(held_files("q7", Side::Here), None);
        // Only some of them: the others are still asked about.
        assert!(!may_delete("q9", Side::Here, &files(30), 100));
        assert!(!may_delete("q9", Side::Here, &files(2), 100));
        assert_eq!(held_files("q9", Side::Here), Some(2));
        forget_held("q9");

        // The answer is for what was asked about, not for all that follows.
        assert!(!may_delete("q8", Side::Here, &files(30), 100));
        allow(Side::Here);
        assert!(!may_delete("q8", Side::Here, &files(90), 100));
        assert_eq!(held_files("q8", Side::Here), Some(90));
        allow(Side::Here);
        assert!(may_delete("q8", Side::Here, &files(91), 100));
        assert!(may_delete("q8", Side::Here, &files(3), 10), "asked and answered");
        ["q3", "q4", "q6"].iter().for_each(|q| forget_held(q));
    }
}
