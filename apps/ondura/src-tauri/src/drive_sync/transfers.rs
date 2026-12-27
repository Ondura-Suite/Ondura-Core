//! What is being transferred right now, for the window: every file, whatever
//! asked for it (a pass, a file opened while it is only online, "Always keep
//! on this device"), and how far the jobs with many files are.
//!
//! None of it is stored: [`shown`] adds it to the status each time that goes
//! to the window.

use super::*;

/// A file on its way.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    /// In its synced folder, like [`Activity::path`].
    pub path: String,
    /// `upload` or `download`
    pub kind: &'static str,
    pub done: u64,
    pub size: u64,
}

/// Many files on their way: how far it is.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    /// The name of the folder they are in.
    pub folder: String,
    /// `upload` or `download`
    pub kind: &'static str,
    pub done_files: usize,
    pub files: usize,
    pub done_bytes: u64,
    pub bytes: u64,
}

struct RunningFile {
    id: u64,
    full: PathBuf,
    shown: Transfer,
}

struct RunningJob {
    id: u64,
    folder: PathBuf,
    /// Without what is there of the files on their way.
    job: Job,
}

static FILES: Mutex<Vec<RunningFile>> = Mutex::new(Vec::new());
static JOBS: Mutex<Vec<RunningJob>> = Mutex::new(Vec::new());

fn next_id() -> u64 {
    static LAST: AtomicU64 = AtomicU64::new(0);
    LAST.fetch_add(1, Ordering::Relaxed)
}

/// A file being transferred, until this is dropped.
pub(super) struct Running(u64);

impl Running {
    /// `path`: in the synced folder, `full`: on this computer.
    pub(super) fn start(kind: &'static str, path: &str, full: &Path, size: u64) -> Running {
        let id = next_id();
        FILES.lock().unwrap().push(RunningFile { id, full: full.to_path_buf(), shown: Transfer { path: path.into(), kind, done: 0, size } });
        tell();
        Running(id)
    }

    /// For the request that moves the bytes: to be told how many more did.
    pub(super) fn progress(&self) -> impl Fn(u64) + Send + Sync + Unpin + 'static {
        let id = self.0;
        move |n| {
            if let Some(f) = FILES.lock().unwrap().iter_mut().find(|f| f.id == id) {
                f.shown.done = (f.shown.done + n).min(f.shown.size);
            }
            tell();
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        FILES.lock().unwrap().retain(|f| f.id != self.0);
        tell();
    }
}

/// A job with many files, until this is dropped.
pub(super) struct Work(u64);

impl Work {
    pub(super) fn start(kind: &'static str, folder: &Path, files: usize, bytes: u64) -> Work {
        let id = next_id();
        let name = folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        JOBS.lock().unwrap().push(RunningJob { id, folder: folder.to_path_buf(), job: Job { folder: name, kind, done_files: 0, files, done_bytes: 0, bytes } });
        tell();
        Work(id)
    }

    fn change(&self, f: impl FnOnce(&mut Job)) {
        if let Some(j) = JOBS.lock().unwrap().iter_mut().find(|j| j.id == self.0) {
            f(&mut j.job);
        }
        tell();
    }

    pub(super) fn done(&self, files: usize, bytes: u64) {
        self.change(|j| {
            j.done_files = (j.done_files + files).min(j.files);
            j.done_bytes = (j.done_bytes + bytes).min(j.bytes);
        });
    }

    /// Counted again: this much is left.
    pub(super) fn left(&self, files: usize, bytes: u64) {
        self.change(|j| (j.files, j.bytes) = (j.done_files + files, j.done_bytes + bytes));
    }

    /// Not transferred after all.
    pub(super) fn less(&self, files: usize, bytes: u64) {
        self.change(|j| {
            j.files = j.files.saturating_sub(files).max(j.done_files);
            j.bytes = j.bytes.saturating_sub(bytes).max(j.done_bytes);
        });
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        JOBS.lock().unwrap().retain(|j| j.id != self.0);
        tell();
    }
}

/// What a pass is going to transfer in one synced folder, by path.
pub(super) struct Planned {
    paths: HashMap<String, Pending>,
    up: Option<Work>,
    down: Option<Work>,
}

impl Planned {
    pub(super) fn start(root: &Path, paths: HashMap<String, Pending>) -> Planned {
        let job = |kind, of: fn(&Pending) -> (usize, u64)| {
            let mine = || paths.iter().map(|(path, p)| (path, of(p))).filter(|(_, (files, _))| *files > 0);
            let (files, bytes) = mine().fold((0, 0), |sum, (_, n)| (sum.0 + n.0, sum.1 + n.1));
            (files > 0).then(|| Work::start(kind, &root.join(shared_folder(mine().map(|(path, _)| path.as_str()))), files, bytes))
        };
        let (up, down) = (job("upload", |p| (p.up_files, p.up_bytes)), job("download", |p| (p.down_files, p.down_bytes)));
        Planned { paths, up, down }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.paths.is_empty()
    }

    /// Files to upload at `path`.
    pub(super) fn uploads(&self, path: &str) -> usize {
        self.paths.get(path).map_or(0, |p| p.up_files)
    }

    /// `path` is off the list: transferred, or not in this pass.
    pub(super) fn over(&mut self, path: &str, transferred: bool) {
        let Some(p) = self.paths.remove(path) else { return };
        for (work, files, bytes) in [(&self.up, p.up_files, p.up_bytes), (&self.down, p.down_files, p.down_bytes)] {
            if let Some(work) = work.as_ref().filter(|_| files > 0) {
                if transferred { work.done(files, bytes) } else { work.less(files, bytes) }
            }
        }
    }
}

/// The deepest folder that holds all `paths`.
fn shared_folder<'a>(mut paths: impl Iterator<Item = &'a str>) -> &'a str {
    let folder = |p: &'a str| p.rsplit_once('/').map_or("", |(folder, _)| folder);
    let Some(mut shared) = paths.next().map(folder) else { return "" };
    for p in paths {
        while !shared.is_empty() && !p.strip_prefix(shared).is_some_and(|rest| rest.starts_with('/')) {
            shared = folder(shared);
        }
    }
    shared
}

/// The status as the window shows it: with what is on its way, and
/// "syncing" as long as anything is.
pub(super) fn shown(mut s: Status) -> Status {
    let files: Vec<(PathBuf, Transfer)> = FILES.lock().unwrap().iter().map(|f| (f.full.clone(), f.shown.clone())).collect();
    let mut jobs: Vec<(PathBuf, Job)> = JOBS.lock().unwrap().iter().map(|j| (j.folder.clone(), j.job.clone())).collect();
    let mut pending = Pending::default();
    let mut add = |kind: &str, files: usize, bytes: u64| {
        pending.add(&if kind == "upload" { Pending { up_files: files, up_bytes: bytes, ..Default::default() } } else { Pending { down_files: files, down_bytes: bytes, ..Default::default() } });
    };
    for (full, f) in &files {
        // Of the innermost folder, when one job is inside another.
        match jobs.iter_mut().filter(|(folder, j)| j.kind == f.kind && full.starts_with(folder)).max_by_key(|(folder, _)| folder.components().count()) {
            Some((_, j)) => j.done_bytes = (j.done_bytes + f.done).min(j.bytes),
            None => add(f.kind, 1, f.size - f.done),
        }
    }
    for (_, j) in &jobs {
        add(j.kind, j.files - j.done_files, j.bytes - j.done_bytes);
    }
    if !(files.is_empty() && pending.is_empty()) && matches!(s.state, "idle" | "checking" | "error") {
        s.state = "syncing";
    }
    s.pending = (!pending.is_empty()).then_some(pending);
    s.transfers = files.into_iter().map(|(_, f)| f).collect();
    // For a single file its own line says it all.
    s.jobs = jobs.into_iter().map(|(_, j)| j).filter(|j| j.files > 1 && j.done_files < j.files).collect();
    s
}

/// The end of [`tell`].
static TELL: OnceLock<std::sync::mpsc::SyncSender<()>> = OnceLock::new();

/// The status changed: the window and the tray get to know.
pub(super) fn tell() {
    if let Some(t) = TELL.get() {
        // Full: it is going to be told already.
        let _ = t.try_send(());
    }
}

/// Tells the window and the tray, a few times a second at most: a download
/// reports every piece. One thread for all, so that what is told last is
/// how it is.
pub(super) fn keep_telling(hub: Arc<Hub>) {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    if TELL.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        let mut tray = "";
        while rx.recv().is_ok() {
            let s = hub.status.lock().unwrap().clone();
            let s = shown(s);
            let app = hub.app.lock().unwrap().clone();
            if let Some(app) = app {
                let _ = app.emit("drive-status", &s);
                if tray != s.state {
                    tray = s.state;
                    crate::drive_tray(&app, s.state, s.error.as_deref());
                }
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    });
}

/// "Always keep on this device" and "Free up space" in the Explorer.
#[derive(Default)]
pub(super) struct Pins {
    /// The folders being downloaded.
    jobs: HashMap<PathBuf, Work>,
    /// Files that couldn't be downloaded or freed, and when: tried again
    /// later.
    failed: HashMap<PathBuf, std::time::Instant>,
    /// The last round broke off: there is more to do.
    unfinished: bool,
    /// The folders of the last round, when that began, and how long it took
    /// to look through them.
    last: Option<(Vec<PathBuf>, std::time::Instant, Duration)>,
}

/// Something changed in the synced folders since they were looked through.
pub(super) static CHANGED: AtomicBool = AtomicBool::new(false);
/// A folder can't be watched: its changes aren't reported.
pub(super) static UNWATCHED: AtomicBool = AtomicBool::new(false);

/// Wait this long after a download that failed.
const AGAIN: Duration = Duration::from_secs(60);
/// The folders are looked through again after this long: more may have been
/// chosen, or less.
const ROUND: Duration = Duration::from_secs(15);
/// Looking through the folders takes at most one part in this many of the
/// time, however many files there are and however often they change.
const SHARE: u32 = 20;

/// A file to be kept on this device.
struct Wanted {
    /// The folder chosen, else the one it is in.
    job: PathBuf,
    full: PathBuf,
    size: u64,
}

impl Pins {
    /// Nothing is to be kept on this device any more, or not now.
    pub(super) fn stop(&mut self) {
        self.jobs.clear();
        self.last = None;
    }

    /// A round, if there may be something to do. Whether there may be more.
    pub(super) fn look(&mut self, roots: Vec<PathBuf>) -> bool {
        if !self.due(&roots, CHANGED.load(Ordering::Relaxed) || UNWATCHED.load(Ordering::Relaxed)) {
            return false;
        }
        // First: what changes from here on is for the next round.
        CHANGED.store(false, Ordering::Relaxed);
        self.round(roots)
    }

    fn due(&self, roots: &[PathBuf], changed: bool) -> bool {
        let Some((before, at, took)) = &self.last else { return true };
        if before != roots {
            return true;
        }
        let since = at.elapsed();
        since >= *took * SHARE && (changed || self.unfinished || since >= INTERVAL || self.failed.values().any(|at| at.elapsed() >= AGAIN))
    }

    /// One look through the sync roots. Whether there may be more to do.
    fn round(&mut self, roots: Vec<PathBuf>) -> bool {
        let began = std::time::Instant::now();
        self.unfinished = false;
        self.failed.retain(|_, at| at.elapsed() < AGAIN);
        let (mut wanted, mut unwanted) = (Vec::new(), Vec::new());
        for root in &roots {
            let tree = glance_local(root);
            for (rel, n) in &tree {
                if n.folder || !n.cloud.placeholder {
                    continue;
                }
                let full = root.join(rel);
                if n.cloud.pinned && n.cloud.dehydrated {
                    if !self.failed.contains_key(&full) {
                        wanted.push(Wanted { job: root.join(chosen(&tree, rel)), full, size: n.size });
                    }
                } else if n.cloud.unpinned && !n.cloud.dehydrated && !self.failed.contains_key(&full) {
                    unwanted.push(full);
                }
            }
        }
        self.last = Some((roots, began, began.elapsed()));
        for full in unwanted {
            // Meanwhile it may be gone, or to be kept.
            if !std::fs::symlink_metadata(&full).is_ok_and(|m| {
                let s = cloud::state(&m);
                s.placeholder && s.unpinned && !s.dehydrated
            }) {
                continue;
            }
            if let Err(e) = cloud::dehydrate(&full) {
                tracing::warn!(error = %e, path = %full.display(), "could not free up space");
                self.failed.insert(full, std::time::Instant::now());
            }
        }
        let mut left: HashMap<&Path, (usize, u64)> = HashMap::new();
        for w in &wanted {
            let sum = left.entry(&w.job).or_default();
            *sum = (sum.0 + 1, sum.1 + w.size);
        }
        self.jobs.retain(|folder, _| left.contains_key(folder.as_path()));
        for (folder, (files, bytes)) in left {
            match self.jobs.get(folder) {
                Some(work) => work.left(files, bytes),
                None => {
                    self.jobs.insert(folder.to_path_buf(), Work::start("download", folder, files, bytes));
                }
            }
        }
        let (start, mut came, mut lost) = (std::time::Instant::now(), false, 0);
        for w in wanted {
            // Paused, or the settings are about to change.
            if start.elapsed() > ROUND || guard::halting() || config().paused {
                self.unfinished = true;
                break;
            }
            // Meanwhile it may be here, gone, or no longer to be kept.
            if !std::fs::symlink_metadata(&w.full).is_ok_and(|m| {
                let s = cloud::state(&m);
                s.pinned && s.dehydrated
            }) {
                continue;
            }
            match cloud::hydrate(&w.full) {
                Ok(()) => {
                    (came, lost) = (true, 0);
                    if let Some(work) = self.jobs.get(&w.job) {
                        work.done(1, w.size);
                    }
                }
                Err(e) => {
                    tracing::warn!(error = %e, path = %w.full.display(), "could not keep on this device");
                    self.failed.insert(w.full, std::time::Instant::now());
                    lost += 1;
                    // The connection or the server, not the file.
                    if lost == 3 {
                        self.unfinished = true;
                        return false;
                    }
                }
            }
        }
        came
    }
}

/// The folder that was chosen to be kept on this device for the file at
/// `rel`: the outermost one, else (the file itself) the one it is in.
fn chosen<'a>(tree: &BTreeMap<String, LocalNode>, rel: &'a str) -> &'a str {
    rel.match_indices('/').map(|(i, _)| &rel[..i]).find(|folder| tree.get(*folder).is_some_and(|n| n.cloud.pinned)).unwrap_or(rel.rsplit_once('/').map_or("", |(folder, _)| folder))
}

/// The synced folder a file of this computer is in, and its path there.
pub(super) fn place(c: &Config, full: &Path) -> Option<(PathBuf, String)> {
    let parts = |p: &Path| p.components().map(|c| folded(&c.as_os_str().to_string_lossy())).collect::<Vec<_>>();
    let all = parts(full);
    let root = pairs(c).into_iter().map(|p| p.local).filter(|root| all.starts_with(&parts(root))).max_by_key(|root| root.components().count())?;
    let rel: Vec<_> = full.components().skip(root.components().count()).map(|c| c.as_os_str().to_string_lossy()).collect();
    (!rel.is_empty()).then(|| (root, rel.join("/")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The lists are shared by all tests of this process: only what is below
    /// `dir` counts here.
    fn now(dir: &Path) -> (Vec<Transfer>, Vec<(PathBuf, Job)>) {
        let files = FILES.lock().unwrap().iter().filter(|f| f.full.starts_with(dir)).map(|f| f.shown.clone()).collect();
        let jobs = JOBS.lock().unwrap().iter().filter(|j| j.folder.starts_with(dir)).map(|j| (j.folder.clone(), j.job.clone())).collect();
        (files, jobs)
    }

    #[test]
    fn a_job_counts_files_and_bytes() {
        let dir = PathBuf::from("/planned/OnduraDrive");
        let up = |bytes| Pending { up_files: 1, up_bytes: bytes, ..Default::default() };
        let paths = [("Bilder/2024/a.jpg", up(10)), ("Bilder/2025/b.jpg", up(20)), ("Bilder/2025/c.jpg", up(30)), ("Plan.txt", Pending { down_files: 1, down_bytes: 5, ..Default::default() })];
        let mut planned = Planned::start(&dir, paths.into_iter().map(|(p, n)| (p.to_string(), n)).collect());
        assert_eq!((planned.uploads("Bilder/2024/a.jpg"), planned.uploads("Plan.txt"), planned.uploads("x")), (1, 0, 0));
        let job = |kind, done_files, files, done_bytes, bytes| Job { folder: if kind == "upload" { "Bilder" } else { "OnduraDrive" }.into(), kind, done_files, files, done_bytes, bytes };
        assert_eq!(now(&dir).1, [(dir.join("Bilder"), job("upload", 0, 3, 0, 60)), (dir.clone(), job("download", 0, 1, 0, 5))]);
        planned.over("Bilder/2025/b.jpg", true);
        planned.over("Bilder/2025/b.jpg", true);
        planned.over("Bilder/2024/a.jpg", false);
        assert_eq!(now(&dir).1[0].1, job("upload", 1, 2, 20, 50));
        drop(planned);
        assert_eq!(now(&dir).1, []);
    }

    #[test]
    fn a_file_counts_for_the_innermost_job() {
        let dir = PathBuf::from("/innermost/OnduraDrive");
        let outer = Work::start("download", &dir, 2, 100);
        let inner = Work::start("download", &dir.join("Bilder"), 3, 1000);
        let file = Running::start("download", "Bilder/a.jpg", &dir.join("Bilder/a.jpg"), 400);
        let progress = file.progress();
        progress(150);
        progress(100);
        let job = |s: &Status, name: &str| s.jobs.iter().find(|j| j.folder == name).map(|j| (j.done_files, j.files, j.done_bytes, j.bytes));
        let s = shown(Status { state: "idle", ..Default::default() });
        assert_eq!(s.state, "syncing");
        assert!(s.transfers.contains(&Transfer { path: "Bilder/a.jpg".into(), kind: "download", done: 250, size: 400 }));
        assert_eq!((job(&s, "OnduraDrive"), job(&s, "Bilder")), (Some((0, 2, 0, 100)), Some((0, 3, 250, 1000))));
        assert!(s.pending.is_some_and(|p| p.down_files >= 5 && p.down_bytes >= 850));
        // Never more than there is.
        progress(1000);
        assert_eq!(now(&dir).0[0].done, 400);
        drop(file);
        inner.done(1, 400);
        inner.left(5, 900);
        assert_eq!(now(&dir).1[1].1, Job { folder: "Bilder".into(), kind: "download", done_files: 1, files: 6, done_bytes: 400, bytes: 1300 });
        // Paused stays paused, whatever is opened.
        assert_eq!(shown(Status { state: "paused", ..Default::default() }).state, "paused");
        drop((outer, inner));
        assert_eq!(now(&dir), (vec![], vec![]));
    }

    #[test]
    fn folders_are_looked_through_after_a_change() {
        let roots = [PathBuf::from("/pins/OnduraDrive")];
        let ago = |secs| std::time::Instant::now().checked_sub(Duration::from_secs(secs)).unwrap();
        let looked = |secs, took| Pins { last: Some((roots.to_vec(), ago(secs), Duration::from_secs(took))), ..Default::default() };
        assert!(Pins::default().due(&roots, false), "after the start");
        // Nothing happened: only now and then.
        assert!(!looked(60, 0).due(&roots, false));
        assert!(looked(INTERVAL.as_secs() + 1, 0).due(&roots, false));
        // A change, but not all the time when there are many files.
        assert!(looked(5, 0).due(&roots, true));
        assert!(!looked(5, 1).due(&roots, true));
        assert!(looked(21, 1).due(&roots, true));
        assert!(looked(5, 1).due(&[PathBuf::from("/pins/Andere")], false), "other folders");
        // More to do, or to be tried again.
        assert!(Pins { unfinished: true, ..looked(5, 0) }.due(&roots, false));
        let failed = |secs| Pins { failed: [(roots[0].join("a.jpg"), ago(secs))].into(), ..looked(70, 0) };
        assert!(!failed(30).due(&roots, false));
        assert!(failed(61).due(&roots, false));
    }

    /// Windows reports "Always keep on this device" and "Free up space", and
    /// a glance at the folder shows them.
    #[cfg(windows)]
    #[test]
    fn windows_reports_what_is_to_be_kept() {
        use ::notify::Watcher;
        let root = std::env::temp_dir().join(format!("ondura-pins-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let key = format!("pins-{}", std::process::id());
        let fetch = |_: &cloud::Wanted, sink: &mut dyn FnMut(&[u8]) -> Result<(), String>| sink(&[7; 10_000]);
        if let Err(e) = cloud::register(&root, &key, "Ondura test", Arc::new(fetch)) {
            println!("no sync root here: {e}");
            return;
        }
        cloud::create_folder(&root, "Bilder", 1, 1_700_000_000).unwrap();
        cloud::create_file(&root.join("Bilder"), "a.jpg", 2, 10_000, 1_700_000_000).unwrap();
        let file = root.join("Bilder").join("a.jpg");
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = ::notify::recommended_watcher(tx).unwrap();
        watcher.watch(&root, ::notify::RecursiveMode::Recursive).unwrap();
        let choose = |args: [&str; 2]| {
            while rx.try_recv().is_ok() {}
            assert!(std::process::Command::new("attrib").args(args).arg(&file).status().unwrap().success());
            let until = std::time::Instant::now() + Duration::from_secs(10);
            while !rx.recv_timeout(until.saturating_duration_since(std::time::Instant::now())).expect("reported").unwrap().paths.contains(&file) {}
        };
        let state = || {
            let (glance, all) = (glance_local(&root)["Bilder/a.jpg"].cloud, walk_local(&root, &mut Vec::new())["Bilder/a.jpg"].cloud);
            let of = |s: LocalState| (s.placeholder, s.pinned, s.unpinned, s.dehydrated);
            assert_eq!(of(glance), of(all));
            of(all)
        };
        choose(["+P", "-U"]);
        assert_eq!(state(), (true, true, false, true));
        let mut pins = Pins::default();
        pins.round(vec![root.clone()]);
        assert_eq!(state(), (true, true, false, false));
        choose(["-P", "+U"]);
        pins.round(vec![root.clone()]);
        assert_eq!(state(), (true, false, true, true));
        drop(watcher);
        cloud::unregister(&root, &key);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn folders() {
        let shared = |p: &[&'static str]| shared_folder(p.iter().copied());
        assert_eq!(shared(&["a.txt"]), "");
        assert_eq!(shared(&["Bilder/a.jpg"]), "Bilder");
        assert_eq!(shared(&["Bilder/2024/a.jpg", "Bilder/2024/x/b.jpg", "Bilder/2025/a.jpg"]), "Bilder");
        assert_eq!(shared(&["Bilder/a.jpg", "Bilder 2/a.jpg"]), "");

        let node = |folder, pinned| LocalNode { folder, size: 1, mtime: 0, born: 0, cloud: LocalState { pinned, ..Default::default() } };
        let tree: BTreeMap<String, LocalNode> = [("A", node(true, false)), ("A/B", node(true, true)), ("A/B/C", node(true, true)), ("A/B/C/x.txt", node(false, true)), ("A/y.txt", node(false, true))].map(|(p, n)| (p.to_string(), n)).into();
        assert_eq!((chosen(&tree, "A/B/C/x.txt"), chosen(&tree, "A/y.txt"), chosen(&tree, "z.txt")), ("A/B", "A", ""));
    }
}
