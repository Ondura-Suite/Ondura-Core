//! Ondura Drive: keeps folders on this computer in step with the personal
//! drive of the Ondura account.
//!
//! * The **Ondura folder** (`~/OnduraDrive`, can be moved) mirrors the whole
//!   drive. On Windows it is a cloud sync root (see drive_cloud.rs): files
//!   are placeholders that are downloaded when opened, the Explorer shows
//!   their state and offers "Always keep on this device" / "Free up space".
//! * **Folder backup**: Desktop, Documents and Pictures, and (off by default)
//!   Music, Videos and Downloads. On Windows they move into the Ondura folder (see
//!   moves.rs). Elsewhere they are synced where they are, each with a folder
//!   of the same name at the top of the drive, and the Ondura folder leaves
//!   those out. The server is told which folders of the drive these are
//!   (`/cloud/profile-folder`): the web app marks them and keeps them from
//!   being deleted, renamed or moved there. Should one disappear from the
//!   drive anyway, it is made again and filled from this computer instead of
//!   its files being deleted here.
//!
//! Every pass compares the files on both sides with what the last pass
//! saw (`drive/<pair>.json` in the data folder): a change on one side is
//! carried to the other; a change on both sides keeps both (the local file
//! gets the computer's name added); a file deleted on one side is deleted
//! on the other (into the recycle bin on both sides). guard.rs sees to it
//! that a folder that is gone, moved or set up differently isn't taken for
//! deleted files.
//!
//! A pass can take hours, and other computers work in the same drive: what it
//! writes over or deletes there has to be what it saw at the beginning. The
//! server is told what that was and refuses everything else (`over`,
//! `known`); the next pass finds what the other computer did.
//!
//! Files keep the date they have where they come from: it goes up with them
//! (`modified`), and what comes down gets it.
//!
//! Like OneDrive, a pass runs when something changed, not on a timer: the
//! file system reports changes in the synced folders (ReadDirectoryChangesW,
//! inotify, FSEvents through the `notify` crate), and the server reports
//! changes in the drive (`/cloud/wait`, a long poll). A pass every few
//! minutes only catches what both may have missed.

use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ondura_mail_core::Store;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

use crate::drive_cloud::{self as cloud, LocalState};
use crate::ondura_account::{Request, changed_meanwhile, query, request};

mod dates;
mod guard;
mod moves;
mod states;
mod transfers;

pub use guard::{Question, Side};
pub use moves::Origin;

type CmdResult<T> = Result<T, String>;

const CONFIG_KEY: &str = "drive.config";
/// Safety net: a pass even when nothing reported a change.
const INTERVAL: Duration = Duration::from_secs(300);
/// Local changes are collected this long after the last one (an app saving
/// a file writes several times), and until they are no longer too fresh for
/// the pass ([`SETTLE_SECS`]): it would leave them to the timer.
const QUIET: Duration = Duration::from_millis(SETTLE_SECS as u64 * 1000 + 500);
/// The server takes files up to this size in one request; bigger ones are
/// sent in pieces.
const MAX_FILE: u64 = 100 * 1024 * 1024;
/// Size of the pieces of a big file.
const CHUNK: usize = 64 * 1024 * 1024;
/// Files grow to this size on the server (pieces appended).
const LARGEST: u64 = 4 * 1024 * 1024 * 1024;
/// Bytes of downloads that failed in this pass; it ends when they reach
/// [`GIVE_UP`] (the disk is full).
static LOST: AtomicU64 = AtomicU64::new(0);
const GIVE_UP: u64 = 500 * 1024 * 1024;
/// Files changed this recently may still be written: next pass.
const SETTLE_SECS: i64 = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// The Ondura account synced (`None`: off).
    pub account: Option<String>,
    /// The Ondura folder.
    pub root: Option<String>,
    pub desktop: bool,
    pub documents: bool,
    pub pictures: bool,
    /// Music and Videos: off unless turned on (also in configurations
    /// written before they existed).
    pub music: bool,
    pub videos: bool,
    /// Off unless turned on, like those.
    pub downloads: bool,
    pub paused: bool,
    /// Paused for a while: resumes by itself then (Unix time).
    pub paused_until: Option<i64>,
    /// Start Ondura Drive when the user signs in to the computer.
    pub autostart: bool,
    /// Names of the profile folders in the drive, fixed when their backup
    /// is turned on (a later change of the UI language keeps them).
    pub names: BTreeMap<String, String>,
    /// Windows: profile folders that moved into the Ondura folder, and where
    /// they were before.
    pub origins: BTreeMap<String, Origin>,
    /// Files On-Demand (Windows): files are downloaded when opened.
    pub on_demand: bool,
    /// Folders at the top of the drive that stay online only ("Choose
    /// folders" of OneDrive).
    pub excluded: Vec<String>,
    /// Libraries of sites synced too ("Sync" in SharePoint), each in its
    /// own folder under "Ondura Sites" next to the Ondura folder.
    pub libraries: Vec<SyncedLibrary>,
    /// Folders others shared, added to the Ondura folder ("Add shortcut to
    /// My files" of OneDrive).
    pub shortcuts: Vec<Shortcut>,
    /// Pause on a metered connection (Windows).
    pub pause_metered: bool,
    /// Show the account's notices (shares, mentions, assigned tasks …) as
    /// system notifications ("when people share with me").
    pub notices: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Shortcut {
    pub drive: i64,
    pub folder: i64,
    /// The folder's name in the Ondura folder.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedLibrary {
    pub drive: i64,
    /// The local folder's name ("Site - Library").
    pub name: String,
}

impl Default for Config {
    fn default() -> Self {
        Config { account: None, root: None, desktop: false, documents: false, pictures: false, music: false, videos: false, downloads: false, paused: false, autostart: true, names: BTreeMap::new(), origins: BTreeMap::new(), on_demand: true, excluded: Vec::new(), libraries: Vec::new(), shortcuts: Vec::new(), pause_metered: true, paused_until: None, notices: true }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub path: String,
    /// `upload`, `download`, `delete-local`, `delete-remote`, `conflict`, `skipped`, `error`
    pub kind: &'static str,
    pub at: i64,
    /// Size of the file transferred (uploads, downloads, conflicts).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// What is still to be transferred.
#[derive(Debug, Clone, Copy, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub up_files: usize,
    pub up_bytes: u64,
    pub down_files: usize,
    pub down_bytes: u64,
}

impl Pending {
    fn is_empty(&self) -> bool {
        self.up_files == 0 && self.down_files == 0
    }

    fn add(&mut self, o: &Pending) {
        self.up_files += o.up_files;
        self.up_bytes += o.up_bytes;
        self.down_files += o.down_files;
        self.down_bytes += o.down_bytes;
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `off`, `idle`, `checking` (a pass that has found nothing to do
    /// yet; shown as up to date), `syncing`, `paused`, `error`
    pub state: &'static str,
    pub last_sync: Option<i64>,
    pub error: Option<String>,
    pub activity: VecDeque<Activity>,
    /// The folders synced (for the window): `(name, local path)`.
    pub folders: Vec<(String, String)>,
    pub files: usize,
    /// Bytes in the drive and the quota (`0`: unlimited), when known.
    pub used: Option<u64>,
    pub quota: Option<u64>,
    /// Many files deleted at once, while they wait for the user to confirm
    /// ("You deleted many files").
    pub pending_deletes: Vec<Question>,
    /// Files that were on this computer already and are newer than the
    /// drive's: waiting for the user to choose.
    pub newer: Vec<Newer>,
    /// Paused because the connection is metered.
    pub metered: bool,
    /// Files the last pass couldn't sync: `(local path, why)`.
    pub problems: Vec<(String, String)>,
    /// What is still to be uploaded and downloaded (`None`: nothing).
    /// Grows as a pass reaches each synced folder. This and the next two
    /// are filled in by [`transfers::shown`].
    pub pending: Option<Pending>,
    /// The files on their way.
    pub transfers: Vec<transfers::Transfer>,
    /// How far the folders with many of them are.
    pub jobs: Vec<transfers::Job>,
}

impl Status {
    /// What was done last. A file tried again: only how it went this time.
    fn log(&mut self, a: Activity) {
        self.activity.retain(|b| b.kind != "error" || b.path != a.path);
        self.activity.push_front(a);
        self.activity.truncate(50);
    }

    /// The problems a pass left. What isn't one any more (synced in the
    /// meantime, or gone) isn't listed as failed either.
    fn passed(&mut self, problems: Vec<(String, String)>) {
        self.activity.retain(|a| a.kind != "error" || problems.iter().any(|(p, _)| Path::new(p).ends_with(&a.path)));
        self.problems = problems;
    }
}

/// Problems of the running pass.
static PROBLEMS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// `path` of a pair for the user, with the separators of the system.
fn shown(pair: &Pair, path: &str) -> String {
    path.split('/').filter(|name| !name.is_empty()).fold(pair.local.clone(), |p, name| p.join(name)).to_string_lossy().into_owned()
}

/// `path` of a pair isn't synced, and why.
fn problem(pair: &Pair, path: &str, why: String) {
    let mut list = PROBLEMS.lock().unwrap();
    if list.len() < 200 {
        list.push((shown(pair, path), why));
    }
}

/// What the server refused because the drive wasn't as the pass had seen it
/// ([`changed_meanwhile`]): in how many passes in a row, and when last.
static REFUSED: Mutex<BTreeMap<String, (u32, std::time::Instant)>> = Mutex::new(BTreeMap::new());

fn refused(pair: &Pair, path: &str) {
    let mut list = REFUSED.lock().unwrap();
    let times = list.get(&shown(pair, path)).map_or(0, |(n, _)| *n);
    list.insert(shown(pair, path), (times + 1, std::time::Instant::now()));
}

/// Whether `path` is left alone for now. Once or twice another computer was
/// faster; after that there is another reason, and a big file would be sent
/// again and again. It is shown, and tried after a longer while each time.
fn refused_often(pair: &Pair, path: &str) -> bool {
    let list = REFUSED.lock().unwrap();
    !list.is_empty() && list.get(&shown(pair, path)).is_some_and(|(n, last)| *n > 2 && last.elapsed() < INTERVAL * *n)
}

/// A file that differs from the drive's and is newer, found when a folder is
/// synced for the first time.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Newer {
    /// The file on this computer.
    pub path: String,
    pub size: u64,
    pub modified: i64,
    pub drive_size: u64,
    pub drive_modified: i64,
}

/// Those of the running pass.
static NEWER: Mutex<Vec<Newer>> = Mutex::new(Vec::new());
/// Asked about in one go.
const MOST_NEWER: usize = 1000;

/// What to do with a file that is newer here than in the drive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Keep {
    /// This computer's; the drive's becomes an earlier version.
    Here,
    /// The drive's; this computer's goes to the recycle bin.
    Drive,
    Both,
}

/// The user's answers, by the file on this computer.
static ANSWERS: Mutex<BTreeMap<String, Keep>> = Mutex::new(BTreeMap::new());

/// Answers the question about newer files (`paths`: those of the question it
/// is for).
#[tauri::command]
pub fn drive_keep(keep: Keep, paths: Vec<String>) -> CmdResult<()> {
    let h = hub()?;
    let paths: HashSet<String> = paths.into_iter().collect();
    ANSWERS.lock().unwrap().extend(paths.iter().map(|p| (p.clone(), keep)));
    set_status(|s| s.newer.retain(|n| !paths.contains(&n.path)));
    h.wake.notify_one();
    Ok(())
}

/// "Delete them" or "Restore them" for files deleted in bulk.
#[tauri::command]
pub async fn drive_mass_delete(delete: bool, side: Side) -> CmdResult<()> {
    let h = hub()?;
    if delete {
        guard::allow(side);
    } else {
        // Not while a pass writes what it has seen.
        let _turn = guard::halt().await;
        let c = config();
        let held = guard::held(side);
        for pair in pairs(&c).into_iter().filter(|p| held.contains(&p.id)) {
            match side {
                Side::Here => bring_back_here(&h.dir, &pair),
                Side::Drive => bring_back_there(&h.dir, &c, &pair).await?,
            }
            guard::release(&pair.id, side);
        }
    }
    h.wake.notify_one();
    Ok(())
}

/// Forgets what is missing on this computer: the next pass takes it for new
/// in the drive. Folders too, or those without files would still go there.
fn bring_back_here(dir: &Path, pair: &Pair) {
    let mut seen = load_state(dir, pair);
    seen.retain(|p, _| std::fs::symlink_metadata(pair.local.join(p)).is_ok());
    save_state(dir, pair, &seen);
}

/// Takes what is missing in the drive out of its recycle bin. What isn't
/// there any more is forgotten, so the next pass uploads it again.
async fn bring_back_there(dir: &Path, c: &Config, pair: &Pair) -> CmdResult<()> {
    let key = c.account.clone().ok_or("not signed in")?;
    let (account, password) = request(&key)?;
    let req = Request { account: &account, password };
    let drive = match pair.drive {
        Some(d) => d,
        None => personal_drive(&req).await?,
    };
    let remote = Remote { req, drive };
    let base = match &pair.remote {
        None => pair.base,
        Some(name) => Some(remote.top_folder(name).await?.ok_or("no such folder")?),
    };
    let nodes = remote.walk(base, &HashSet::new()).await?.nodes;
    let mut seen = load_state(dir, pair);
    let mut missing: Vec<(String, i64)> = seen.iter().filter(|(p, _)| !nodes.contains_key(*p)).map(|(p, s)| (p.clone(), s.id)).collect();
    missing.sort();
    let mut back: Vec<String> = Vec::new();
    for (path, id) in &missing {
        // With its folder.
        if back.iter().any(|b| path.starts_with(&format!("{b}/"))) {
            continue;
        }
        wrote();
        if remote.req.json("POST", "/cloud/trash/restore", "", Some(&json!({ "item": id }))).await.is_ok() {
            back.push(path.clone());
        } else {
            seen.remove(path);
        }
    }
    save_state(dir, pair, &seen);
    Ok(())
}

struct Hub {
    store: Arc<Store>,
    dir: PathBuf,
    status: Mutex<Status>,
    wake: Notify,
    app: Mutex<Option<AppHandle>>,
}

static HUB: OnceLock<Arc<Hub>> = OnceLock::new();

fn hub() -> CmdResult<&'static Arc<Hub>> {
    HUB.get().ok_or_else(|| "not ready".to_string())
}

fn app() -> Option<AppHandle> {
    HUB.get().and_then(|h| h.app.lock().unwrap().clone())
}

/// The settings store of this process (every Ondura process opens the same
/// one, so the office apps see the Ondura Drive configuration too).
static STORE: OnceLock<Arc<Store>> = OnceLock::new();
/// Where Ondura Drive keeps what it has seen (read by the other processes
/// for links and versions of synced files).
static STATE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init(store: Arc<Store>, data_dir: &Path) {
    let _ = STORE.set(store);
    let _ = STATE_DIR.set(data_dir.join("drive"));
}

fn state_dir() -> CmdResult<PathBuf> {
    STATE_DIR.get().cloned().or_else(|| HUB.get().map(|h| h.dir.clone())).ok_or_else(|| "Ondura Drive is not running".into())
}

pub fn config() -> Config {
    STORE.get().cloned().or_else(|| HUB.get().map(|h| Arc::clone(&h.store))).and_then(|s| s.setting(CONFIG_KEY).ok().flatten()).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

/// A sharing link of a synced file ("Share" in the office apps).
#[tauri::command]
pub async fn drive_share_link(path: String, write: bool) -> CmdResult<String> {
    share(Path::new(&path), write).await
}

/// Whether a file is in a folder Ondura Drive keeps in sync (for AutoSave
/// in the office apps).
#[tauri::command]
pub fn drive_is_synced(path: String) -> bool {
    let c = config();
    c.account.is_some() && !c.paused && pairs(&c).iter().any(|p| Path::new(&path).starts_with(&p.local))
}

fn save_config(c: &Config) -> CmdResult<()> {
    hub()?.store.set_setting(CONFIG_KEY, &serde_json::to_string(c).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn unix_now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn now() -> i64 {
    unix_now()
}

fn set_status(f: impl FnOnce(&mut Status)) {
    let Some(h) = HUB.get() else { return };
    f(&mut h.status.lock().unwrap());
    transfers::tell();
}

fn note(path: &str, kind: &'static str) {
    note_sized(path, kind, None);
}

/// `note` with the size of the file transferred.
fn note_sized(path: &str, kind: &'static str, size: Option<u64>) {
    set_status(|s| {
        s.log(Activity { path: path.to_string(), kind, at: now(), size });
        // Something to transfer: the check becomes a sync.
        if s.state == "checking" && matches!(kind, "upload" | "download" | "delete-local" | "delete-remote") {
            s.state = "syncing";
        }
    });
    if kind == "conflict"
        && let Some(app) = app()
    {
        use ondura_i18n::tr;
        crate::notify::show(&app, &tr!("Ondura Drive"), &tr!("„{0}“ wurde hier und im Ondura Drive geändert. Beide Fassungen sind erhalten.", name_of(path)), crate::notify::Target::App("drive"));
    }
}

// ------------------------------------------------------------ the pairs --

/// A local folder and its folder in the drive.
#[derive(Debug, Clone)]
struct Pair {
    /// `root`, `desktop`, `documents`, `pictures`, `lib-<drive>` (name of
    /// the state file).
    id: String,
    /// A library (`None`: the personal drive).
    drive: Option<i64>,
    /// A folder of that drive instead of the whole drive (a shortcut to a
    /// folder shared with the user).
    base: Option<i64>,
    local: PathBuf,
    /// Folder at the top of the drive (`None`: the drive itself).
    remote: Option<String>,
    /// Files On-Demand: placeholders instead of downloads (Windows).
    virt: bool,
    /// Folders at the top that are Desktop, Documents … of this computer
    /// (`documents`, its name): when one is missing on one side, something
    /// else happened than the user deleting it.
    kept: Vec<(&'static str, String)>,
}

/// Names of the profile folders in the drive, in the language of the user.
fn profile_names() -> [(&'static str, String); 6] {
    use ondura_i18n::tr;
    [("desktop", tr!("Desktop")), ("documents", tr!("Dokumente")), ("pictures", tr!("Bilder")), ("music", tr!("Musik")), ("videos", tr!("Videos")), ("downloads", tr!("Downloads"))]
}

/// Where the profile folders are on this computer, in the order of
/// [`profile_names`].
fn profile_paths() -> [Option<PathBuf>; 6] {
    let dirs = directories::UserDirs::new();
    let p = |id: &str, f: fn(&directories::UserDirs) -> Option<&Path>| cloud::known_folder(id).or_else(|| dirs.as_ref().and_then(f).map(Path::to_path_buf));
    [p("desktop", |d| d.desktop_dir()), p("documents", |d| d.document_dir()), p("pictures", |d| d.picture_dir()), p("music", |d| d.audio_dir()), p("videos", |d| d.video_dir()), p("downloads", |d| d.download_dir())]
}

fn home() -> PathBuf {
    directories::UserDirs::new().map(|d| d.home_dir().to_path_buf()).unwrap_or_else(std::env::temp_dir)
}

/// Where the Ondura folder goes unless the user picks another place.
pub fn default_root() -> PathBuf {
    home().join("OnduraDrive")
}

/// The default up to release 1.0.115, kept by setups made then (see
/// [`keep_legacy_root`]).
fn legacy_root() -> PathBuf {
    home().join("Ondura")
}

/// A configuration without a folder means the default. That changed from
/// "~/Ondura" to "~/OnduraDrive" in 1.0.116, so the folder meant is fixed
/// in the configuration: "~/OnduraDrive" if it is there (set up with
/// 1.0.116), otherwise "~/Ondura" (set up earlier). Files already synced
/// then stay in sync instead of being taken for deleted.
fn keep_legacy_root(c: &mut Config) -> bool {
    pin_root(c, &default_root(), &legacy_root())
}

fn pin_root(c: &mut Config, new: &Path, legacy: &Path) -> bool {
    if c.root.is_some() || c.account.is_none() {
        return false;
    }
    let root = if new.is_dir() || !legacy.is_dir() { new } else { legacy };
    c.root = Some(root.to_string_lossy().into_owned());
    true
}

fn root_of(c: &Config) -> PathBuf {
    c.root.as_ref().map(PathBuf::from).unwrap_or_else(default_root)
}

/// Whether the Ondura folder is a cloud sync root (Windows).
fn virtualized(c: &Config) -> bool {
    c.on_demand && cloud::supported()
}

/// Windows: whether a profile folder is in the Ondura folder (see
/// [`moves`]). It is synced as a part of that then.
fn moved_into_root(c: &Config, id: &str) -> bool {
    cloud::known_folder(id).is_some_and(|p| moves::inside(&p, &root_of(c)))
}

fn profile_on(c: &Config, id: &str) -> bool {
    match id {
        "desktop" => c.desktop,
        "documents" => c.documents,
        "pictures" => c.pictures,
        "music" => c.music,
        "videos" => c.videos,
        "downloads" => c.downloads,
        _ => false,
    }
}

fn pairs(c: &Config) -> Vec<Pair> {
    let root = root_of(c);
    let kept = profile_names().into_iter().filter(|(id, _)| profile_on(c, id)).filter_map(|(id, _)| cloud::known_folder(id).filter(|p| p.parent().is_some_and(|p| moves::inside(p, &root) && moves::inside(&root, p))).and_then(|p| Some((id, p.file_name()?.to_str()?.to_string())))).collect();
    let mut out = vec![Pair { id: "root".into(), drive: None, base: None, local: root.clone(), remote: None, virt: virtualized(c), kept }];
    for sc in &c.shortcuts {
        out.push(Pair { id: format!("sc-{}", sc.folder), drive: Some(sc.drive), base: Some(sc.folder), local: root.join(safe_name(&sc.name)), remote: None, virt: virtualized(c), kept: Vec::new() });
    }
    let libs = libraries_root(c);
    for l in &c.libraries {
        out.push(Pair { id: format!("lib-{}", l.drive), drive: Some(l.drive), base: None, local: libs.join(safe_name(&l.name)), remote: None, virt: virtualized(c), kept: Vec::new() });
    }
    for ((id, name), path) in profile_names().into_iter().zip(profile_paths()) {
        if profile_on(c, id)
            && !moved_into_root(c, id)
            && let Some(p) = path
        {
            let name = c.names.get(id).cloned().unwrap_or(name);
            out.push(Pair { id: id.to_string(), drive: None, base: None, local: p, remote: Some(name), virt: false, kept: Vec::new() });
        }
    }
    out
}

/// Where synced site libraries go: "Ondura Sites" next to the Ondura folder
/// (not inside it: that is the cloud sync root on Windows).
fn libraries_root(c: &Config) -> PathBuf {
    let root = root_of(c);
    root.parent().map(|p| p.join("Ondura Sites")).unwrap_or_else(|| root.with_file_name("Ondura Sites"))
}

/// The folder of a library or shortcut: its name without characters Windows
/// doesn't allow. Folders set up earlier are found by this, so a name must
/// never come out differently (all files in it would look deleted).
fn safe_name(name: &str) -> String {
    let s: String = name.chars().map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() { '_' } else { c }).collect();
    let s = s.trim().trim_end_matches('.').to_string();
    if s.is_empty() {
        "Library".into()
    } else if cfg!(windows) && !crate::names::fits(&s) {
        // "CON", "Projekt ." (a folder there was never possible).
        format!("_{}", s.trim_end())
    } else {
        s
    }
}

// --------------------------------------------------------------- trees --

#[derive(Debug, Clone)]
struct RemoteNode {
    id: i64,
    /// The folder it is in; `None` at the top of the drive.
    parent: Option<i64>,
    folder: bool,
    size: u64,
    updated: i64,
    /// Another number whenever a file gets new contents, and only then. For
    /// a folder 1 when `updated` is the date it has on a computer. `None`
    /// from servers that don't tell.
    contents: Option<i64>,
    /// Something older in its folder has the same name: new contents under
    /// this name would go there.
    behind: bool,
}

#[derive(Debug, Clone)]
struct LocalNode {
    folder: bool,
    size: u64,
    mtime: i64,
    /// When it was made on this disk (0: the disk doesn't tell).
    born: i64,
    cloud: LocalState,
}

/// What the last pass saw of a path on both sides.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Seen {
    id: i64,
    folder: bool,
    size: u64,
    /// Remote `updated`.
    r: i64,
    /// Local modification time.
    l: i64,
    /// Remote `contents`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    c: Option<i64>,
}

impl Seen {
    fn folder(n: &RemoteNode) -> Seen {
        Seen { id: n.id, folder: true, size: 0, r: n.updated, l: 0, c: n.contents }
    }
}

/// Files that are not synced: Office lock and temp files, downloads that
/// aren't complete, system files.
pub fn ignored(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with("~$") || name.starts_with(".~lock") || name.starts_with(".ondura") || lower.ends_with(".tmp") || lower.ends_with(".partial") || lower.ends_with(".crdownload") || lower.ends_with(".opdownload") || matches!(lower.as_str(), "desktop.ini" | ".directory" | "thumbs.db" | ".ds_store" | "$recycle.bin")
}

/// The path of `name` in the folder `rel` (empty: the top).
fn join(rel: &str, name: &str) -> String {
    if rel.is_empty() { name.to_string() } else { format!("{rel}/{name}") }
}

/// Whether one of the folders above `path` is in `folders`.
fn below(folders: &HashSet<String>, path: &str) -> bool {
    path.match_indices('/').any(|(i, _)| folders.contains(&path[..i]))
}

fn mtime(meta: &std::fs::Metadata) -> i64 {
    seconds(meta.modified())
}

fn seconds(time: std::io::Result<SystemTime>) -> i64 {
    time.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The local tree (only metadata: reading would download placeholders).
/// `unfit`: what can't be in a drive under its name.
fn walk_local(root: &Path, unfit: &mut Vec<String>) -> BTreeMap<String, LocalNode> {
    walk(root, unfit, |e| std::fs::symlink_metadata(e.path()))
}

/// The same from what the folders themselves say of their files. On Windows
/// that opens no file, which makes it many times cheaper, but size and date
/// of a file being written may be old: not for deciding what to sync.
fn glance_local(root: &Path) -> BTreeMap<String, LocalNode> {
    walk(root, &mut Vec::new(), std::fs::DirEntry::metadata)
}

fn walk(root: &Path, unfit: &mut Vec<String>, look: impl Fn(&std::fs::DirEntry) -> std::io::Result<std::fs::Metadata>) -> BTreeMap<String, LocalNode> {
    let mut out = BTreeMap::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let raw = e.file_name();
            let name = raw.to_string_lossy().into_owned();
            if ignored(&name) {
                continue;
            }
            // Links (and Windows junctions in the profile) are not followed,
            // and what is neither file nor folder is left out: reading a
            // pipe waits for whoever writes to it.
            let Ok(meta) = look(&e) else { continue };
            let state = cloud::state(&meta);
            if meta.file_type().is_symlink() {
                continue;
            }
            let path = join(&rel, &name);
            if raw.to_str().is_none() || !crate::names::fits_drive(&name) {
                unfit.push(path);
                continue;
            }
            if meta.is_dir() {
                out.insert(path.clone(), LocalNode { folder: true, size: 0, mtime: mtime(&meta), born: seconds(meta.created()), cloud: state });
                stack.push((e.path(), path));
            } else if meta.is_file() {
                out.insert(path, LocalNode { folder: false, size: meta.len(), mtime: mtime(&meta), born: seconds(meta.created()), cloud: state });
            }
        }
    }
    out
}

/// A whole drive as the server lists it (`/cloud/tree`).
struct Listing {
    items: Vec<Value>,
    /// The number of its last change. What is changed, made or moved later
    /// has a higher one. `None` from servers that don't tell.
    newest: Option<i64>,
}

/// The last tree of each drive (`/cloud/tree`): the change number it was
/// read at, [`WRITES`] then, when, and the items. A pass reuses it while the
/// drive has not changed, so a pass started by a local change, and every
/// further folder pair of the same drive, costs the server nothing.
type Tree = (u64, u64, std::time::Instant, Arc<Listing>);
static TREES: Mutex<BTreeMap<i64, Tree>> = Mutex::new(BTreeMap::new());
/// The change numbers of the drives as the server reported them last
/// (`/cloud/wait`, see [`watch_remote`]).
static REMOTE_SEQ: Mutex<BTreeMap<i64, u64>> = Mutex::new(BTreeMap::new());
/// Changes this app made in a drive (counted before the server reports them).
static WRITES: AtomicU64 = AtomicU64::new(0);
/// At most this old, whatever the numbers say.
const TREE_MAX_AGE: Duration = Duration::from_secs(15 * 60);

/// Something is about to change in a drive: a kept tree is out of date.
fn wrote() {
    WRITES.fetch_add(1, Ordering::Relaxed);
}

/// The kept tree of `drive`, while the server reports the number it was
/// read at and this app changed nothing since (`writes`: [`WRITES`] now).
fn kept_tree(drive: i64, writes: u64) -> Option<Arc<Listing>> {
    let seq = REMOTE_SEQ.lock().unwrap().get(&drive).copied()?;
    let trees = TREES.lock().unwrap();
    let (s, w, at, tree) = trees.get(&drive)?;
    (*s == seq && *w == writes && at.elapsed() < TREE_MAX_AGE).then(|| Arc::clone(tree))
}

struct Remote<'a> {
    req: Request<'a>,
    drive: i64,
}

impl Remote<'_> {
    async fn items(&self, parent: Option<i64>) -> CmdResult<Vec<Value>> {
        let mut q = vec![("drive", self.drive.to_string())];
        if let Some(p) = parent {
            q.push(("parent", p.to_string()));
        }
        let v = self.req.json("GET", "/cloud/items", &query(&q), None).await?;
        Ok(v["items"].as_array().cloned().unwrap_or_default())
    }

    /// The tree below `parent`; top-level names in `skip` are left out. One
    /// request for the whole drive (`/cloud/tree`), or folder by folder with
    /// older servers.
    async fn walk(&self, parent: Option<i64>, skip: &HashSet<String>) -> CmdResult<RemoteTree> {
        if let Some(all) = self.tree().await {
            // Not an empty folder: one that was deleted, or isn't shared any
            // more.
            if parent.is_some_and(|p| !all.items.iter().any(|i| i["id"].as_i64() == Some(p))) {
                return Err(ondura_i18n::tr!("Diesen Ordner gibt es im Ondura Drive nicht mehr, oder Sie haben keinen Zugriff mehr darauf. Auf diesem Computer bleibt er, wie er ist."));
            }
            return Ok(RemoteTree { newest: all.newest, ..RemoteTree::of(&all.items, parent, skip) });
        }
        let mut tree = RemoteTree::default();
        let mut stack = vec![(parent, String::new())];
        while let Some((p, rel)) = stack.pop() {
            for it in self.items(p).await? {
                stack.extend(tree.add(&it, p, &rel, skip));
            }
        }
        Ok(tree)
    }

    /// The whole drive in one request, kept while the drive is unchanged;
    /// `None` from servers without `/cloud/tree`.
    async fn tree(&self) -> Option<Arc<Listing>> {
        let writes = WRITES.load(Ordering::Relaxed);
        if let Some(tree) = kept_tree(self.drive, writes) {
            return Some(tree);
        }
        let v = self.req.json("GET", "/cloud/tree", &query(&[("drive", self.drive.to_string())]), None).await.ok()?;
        let tree = Arc::new(Listing { items: v["items"].as_array()?.clone(), newest: v["mark"].as_i64() });
        match v["seq"].as_u64() {
            Some(seq) => TREES.lock().unwrap().insert(self.drive, (seq, writes, std::time::Instant::now(), Arc::clone(&tree))),
            None => TREES.lock().unwrap().remove(&self.drive),
        };
        Some(tree)
    }

    /// Waits (long poll) until the drive changes; the new change number,
    /// `None` when the server doesn't offer it.
    #[cfg(test)]
    async fn wait(&self, known: Option<u64>) -> CmdResult<Option<u64>> {
        let known: BTreeMap<i64, u64> = known.map(|k| (self.drive, k)).into_iter().collect();
        Ok(wait_drives(&self.req, &[self.drive], &known).await?.and_then(|m| m.get(&self.drive).copied()))
    }

    /// The folder of that name at the top of the drive.
    async fn top_folder(&self, name: &str) -> CmdResult<Option<i64>> {
        Ok(self.items(None).await?.iter().find(|i| i["name"].as_str() == Some(name) && i["kind"].as_str() == Some("folder")).and_then(|i| i["id"].as_i64()))
    }

    /// The folder of that name, made when it isn't there (another computer
    /// may have been faster).
    async fn folder(&self, parent: Option<i64>, name: &str, modified: Option<i64>) -> CmdResult<i64> {
        wrote();
        let v = self.req.json("POST", "/cloud/folder", "", Some(&json!({ "drive": self.drive, "parent": parent, "name": name, "modified": modified, "existing": true }))).await?;
        v["id"].as_i64().ok_or_else(|| "no id".into())
    }

    #[cfg(test)]
    async fn upload(&self, parent: Option<i64>, name: &str, data: Vec<u8>, modified: i64) -> CmdResult<(i64, Option<i64>)> {
        self.upload_told(parent, name, data, modified, None, |_| ()).await
    }

    /// The new item and its `contents`; `modified`: the date of the file.
    /// `over`: what it may take the place of (see [`over`]). `sent` is told
    /// how many more bytes are on their way.
    async fn upload_told(&self, parent: Option<i64>, name: &str, data: Vec<u8>, modified: i64, over: Option<String>, sent: impl Fn(u64) + Send + Sync + Unpin + 'static) -> CmdResult<(i64, Option<i64>)> {
        wrote();
        let mut q = vec![("drive", self.drive.to_string()), ("name", name.to_string())];
        q.extend(parent.map(|p| ("parent", p.to_string())));
        q.extend(over.map(|o| ("over", o)));
        self.send(q, data, modified, sent).await
    }

    async fn send(&self, mut q: Vec<(&str, String)>, data: Vec<u8>, modified: i64, sent: impl Fn(u64) + Send + Sync + Unpin + 'static) -> CmdResult<(i64, Option<i64>)> {
        if modified > 0 {
            q.push(("modified", modified.to_string()));
        }
        let v = guard::unless_halted(self.req.upload_told("/cloud/upload", &query(&q), "application/octet-stream", data, sent)).await?;
        let id = v["id"].as_i64().ok_or("upload failed")?;
        Ok((id, v["contents"].as_i64()))
    }

    /// Adds `data` to the end of one's own file (big files go in pieces).
    async fn append(&self, id: i64, data: Vec<u8>, modified: i64, sent: impl Fn(u64) + Send + Sync + Unpin + 'static) -> CmdResult<Option<i64>> {
        wrote();
        Ok(self.send(vec![("append", id.to_string())], data, modified, sent).await?.1)
    }

    /// Downloads into `path` (through a hidden partial file, so the file is
    /// never seen half written) with the date it has in the drive; its size
    /// and modification time. `None`: what is at `path` is no longer what the
    /// pass found there (`old`).
    async fn download_file(&self, id: i64, path: &Path, old: Option<&LocalNode>, date: i64, progress: impl Fn(u64)) -> CmdResult<Option<(u64, i64)>> {
        use std::io::Write;
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        // By its number: a long name has no room for more.
        let tmp = path.with_file_name(format!(".ondura-{id}.partial"));
        let mut file = std::io::BufWriter::with_capacity(1 << 20, std::fs::File::create(&tmp).map_err(|e| e.to_string())?);
        let mut came = 0;
        let got = guard::unless_halted(self.req.download_to(&format!("/cloud/download/{id}"), "", |chunk| {
            came += chunk.len() as u64;
            progress(chunk.len() as u64);
            file.write_all(chunk).map_err(|e| e.to_string())
        }))
        .await;
        let done = got.and_then(|n| file.flush().map(|_| n).map_err(|e| e.to_string()));
        drop(file);
        let size = match done {
            Ok(n) => n,
            Err(e) => {
                LOST.fetch_add(came, Ordering::Relaxed);
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
        };
        if !as_found(path, old) {
            let _ = std::fs::remove_file(&tmp);
            return Ok(None);
        }
        if date > 0 {
            let _ = cloud::set_date(&tmp, date);
        }
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        Ok(Some((size, std::fs::metadata(path).map(|m| mtime(&m)).unwrap_or(0))))
    }

    #[cfg(test)]
    async fn download(&self, id: i64) -> CmdResult<Vec<u8>> {
        Ok(self.req.bytes(&format!("/cloud/download/{id}"), "").await?.1)
    }

    /// Into the drive's recycle bin.
    async fn delete(&self, id: i64) -> CmdResult<()> {
        self.delete_seen(id, None).await
    }

    /// The same, unless it or something in it was changed, made or moved there
    /// since the pass looked ([`RemoteTree::newest`]).
    async fn delete_seen(&self, id: i64, newest: Option<i64>) -> CmdResult<()> {
        wrote();
        self.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": id, "known": newest }))).await.map(|_| ())
    }
}

/// Waits (long poll) until one of the drives changes; their change numbers,
/// `None` when the server doesn't offer this.
async fn wait_drives(req: &Request<'_>, drives: &[i64], known: &BTreeMap<i64, u64>) -> CmdResult<Option<BTreeMap<i64, u64>>> {
    let list = drives.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let mut q = vec![("drives", list)];
    if !known.is_empty() {
        q.push(("known", known.iter().map(|(d, s)| format!("{d}:{s}")).collect::<Vec<_>>().join(",")));
    }
    let v = req.json("GET", "/cloud/wait", &query(&q), None).await?;
    let Some(seq) = v["seq"].as_object() else { return Ok(None) };
    let out: BTreeMap<i64, u64> = seq.iter().filter_map(|(k, v)| Some((k.parse().ok()?, v.as_u64()?))).collect();
    Ok(if out.is_empty() { None } else { Some(out) })
}

/// What a file sent under a name may take the place of there (`over` of
/// `/cloud/upload`): this item with these contents, or nothing. `None` with
/// servers that don't tell the contents.
fn over(there: Option<&RemoteNode>) -> Option<String> {
    there.map_or(Some("new".into()), |n| n.contents.map(|c| format!("{}:{c}", n.id)))
}

/// The server's (English) reasons for refusing something, in the user's language.
fn server_error(e: &str) -> String {
    use ondura_i18n::tr;
    match e {
        "Checked out by someone else." | "checked out by someone else" => tr!("Jemand anderes hat die Datei ausgecheckt."),
        "not enough storage" => tr!("Im Ondura Drive ist nicht genug Speicherplatz frei."),
        "file too large" => tr!("Die Datei ist zu groß für den Ondura Server."),
        "read-only" => tr!("Hier dürfen Sie nur lesen."),
        "upload failed" => tr!("Das Hochladen ist fehlgeschlagen."),
        other => other.to_string(),
    }
}

/// What is in a drive (or in a folder of it), by path.
#[derive(Default)]
struct RemoteTree {
    nodes: BTreeMap<String, RemoteNode>,
    /// What has the name of another item in its folder. The drive allows
    /// that, a computer doesn't: here is one of them.
    doubles: Vec<(String, RemoteNode)>,
    /// What can't be on this computer under its name.
    unfit: Vec<String>,
    /// The items taken up: one that is listed below itself has no end.
    ids: HashSet<i64>,
    /// See [`Listing::newest`]. `None` as well when it was read folder by
    /// folder, each at another moment.
    newest: Option<i64>,
    /// Big files on their way ([`PIECES`]), and when their last piece came.
    pieces: Vec<(i64, i64)>,
    /// Documents of the web app. They have no file on disk, but a name, and
    /// asked for that the server takes them.
    docs: HashSet<String>,
}

impl RemoteTree {
    /// From the flat item list of `/cloud/tree`: what is below `base`.
    fn of(items: &[Value], base: Option<i64>, skip: &HashSet<String>) -> RemoteTree {
        let mut children: HashMap<Option<i64>, Vec<&Value>> = HashMap::new();
        for it in items {
            children.entry(it["parent"].as_i64()).or_default().push(it);
        }
        let mut tree = RemoteTree::default();
        let mut stack = vec![(base, String::new())];
        while let Some((p, rel)) = stack.pop() {
            for it in children.get(&p).map(Vec::as_slice).unwrap_or_default() {
                stack.extend(tree.add(it, p, &rel, skip));
            }
        }
        tree
    }

    /// Takes up an item of the folder `rel` (`parent`); a folder is returned
    /// with its path, its contents are next. `skip`: names left out at the top.
    fn add(&mut self, it: &Value, parent: Option<i64>, rel: &str, skip: &HashSet<String>) -> Option<(Option<i64>, String)> {
        let name = it["name"].as_str().unwrap_or_default();
        let kind = it["kind"].as_str().unwrap_or("file");
        if name.starts_with(PIECES) && kind == "file" {
            self.pieces.extend(it["id"].as_i64().zip(it["contents"].as_i64()));
        }
        let path = join(rel, name);
        if kind == "doc" {
            self.docs.insert(path);
            return None;
        }
        if ignored(name) || (rel.is_empty() && skip.contains(name)) {
            return None;
        }
        if !crate::names::fits_drive(name) {
            self.unfit.push(path);
            return None;
        }
        let id = it["id"].as_i64().filter(|id| self.ids.insert(*id))?;
        let folder = kind == "folder";
        let node = RemoteNode { id, parent, folder, size: it["size"].as_u64().unwrap_or(0), updated: it["updated"].as_i64().unwrap_or(0), contents: it["contents"].as_i64(), behind: false };
        match self.nodes.entry(path.clone()) {
            Entry::Vacant(place) => {
                place.insert(node);
            }
            // The older one, which the server takes as well when it is asked
            // for the name.
            Entry::Occupied(mut there) => {
                let other = if node.id < there.get().id { there.insert(node) } else { node };
                self.doubles.push((path.clone(), other));
            }
        }
        folder.then_some((Some(id), path))
    }

    /// Of two with one name the one synced so far stays the one that is here:
    /// a file that was changed here doesn't become the other one. When that
    /// one is gone, another computer sent the file anew ([`send_big`]): the
    /// newest. Two folders are one here, with what is in both.
    fn stay_with(&mut self, seen: &HashMap<String, Seen>) {
        for (path, other) in &mut self.doubles {
            if let Some(node) = self.nodes.get_mut(path)
                && seen.get(path).is_some_and(|s| s.id == other.id || (other.id > node.id && !self.ids.contains(&s.id)))
            {
                std::mem::swap(node, other);
            }
        }
        for (path, other) in &self.doubles {
            if let Some(node) = self.nodes.get_mut(path) {
                node.behind |= other.parent == node.parent && other.id < node.id;
            }
        }
        // What is in a folder can't be here when a file has its name.
        let files: HashSet<String> = self.doubles.iter().filter(|(p, other)| other.folder && self.nodes.get(p).is_some_and(|n| !n.folder)).map(|(p, _)| p.clone()).collect();
        if !files.is_empty() {
            self.nodes.retain(|p, _| !below(&files, p));
            self.doubles.retain(|(p, _)| !below(&files, p));
        }
    }

    /// What is left of big files whose upload was cut off for good.
    fn cut_off(&self) -> Vec<i64> {
        let old = |sent: i64| self.newest.is_some_and(|n| n - sent > LEFT_OVER);
        self.pieces.iter().filter(|(_, sent)| old(*sent)).map(|(id, _)| *id).collect()
    }

    /// The items that aren't here because something else has their name.
    /// Without folders, whose contents are here, and without files that are
    /// like the one that is here.
    fn left_out(&self) -> impl Iterator<Item = &(String, RemoteNode)> {
        self.doubles.iter().filter(|(p, other)| self.nodes.get(p).is_some_and(|n| n.folder != other.folder || !n.folder && (n.size != other.size || (n.updated - other.updated).abs() > 2)))
    }
}

// ----------------------------------------------------- upper, lower case --

/// Whether this folder takes `Plan` and `plan` for the same name (Windows,
/// macOS, memory sticks): asked with a name that is there.
fn folds_case(root: &Path, l: &BTreeMap<String, LocalNode>) -> bool {
    let other = |name: &str| name.chars().map(|c| if c.is_ascii_lowercase() { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() }).collect::<String>();
    let here = |path: PathBuf| std::fs::symlink_metadata(path).is_ok();
    match l.keys().filter(|p| !p.contains('/')).find(|p| other(p) != **p) {
        Some(name) => !l.contains_key(&other(name)) && here(root.join(other(name))),
        None => root.file_name().is_some_and(|n| here(root.with_file_name(other(&n.to_string_lossy())))),
    }
}

/// A path as such a file system compares it: letter by letter, in capitals.
fn folded(path: &str) -> String {
    path.chars()
        .map(|c| {
            let mut up = c.to_uppercase();
            if up.len() == 1 { up.next().unwrap_or(c) } else { c }
        })
        .collect()
}

/// Items of the drive whose names this folder can't tell apart: one of them
/// is synced (the one synced so far, else the one in the spelling found
/// here), the others are taken out on both sides and returned, so they are
/// neither written over it nor taken for deleted.
fn one_spelling(l: &BTreeMap<String, LocalNode>, r: &mut BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>) -> Vec<String> {
    let mut paths: Vec<&String> = r.keys().collect();
    paths.sort_by_cached_key(|p| (p.matches('/').count(), !seen.contains_key(*p), !l.contains_key(*p)));
    let mut taken = HashSet::new();
    let mut out = HashSet::new();
    for p in paths {
        if !below(&out, p) && !taken.insert(folded(p)) {
            out.insert(p.clone());
        }
    }
    if !out.is_empty() {
        r.retain(|p, _| !out.contains(p) && !below(&out, p));
        seen.retain(|p, _| !out.contains(p) && !below(&out, p));
    }
    let mut out: Vec<String> = out.into_iter().collect();
    out.sort();
    out
}

/// The local tree in the spelling of the drive: `plan.docx` here is
/// `Plan.docx` there, not another file.
fn as_in_drive(mut l: BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>) -> BTreeMap<String, LocalNode> {
    let there: HashMap<String, &String> = r.keys().map(|p| (folded(p), p)).collect();
    let other: Vec<(String, String)> = l.keys().map(|p| (p.clone(), respelled(p, &there))).filter(|(p, q)| p != q && !l.contains_key(q)).collect();
    for (p, q) in other {
        if let Some(n) = l.remove(&p) {
            l.insert(q, n);
        }
    }
    l
}

/// `path` as far as the drive has it in another spelling.
fn respelled(path: &str, there: &HashMap<String, &String>) -> String {
    if let Some(p) = there.get(&folded(path)) {
        return (*p).clone();
    }
    match path.rsplit_once('/') {
        Some((folder, name)) => format!("{}/{name}", respelled(folder, there)),
        None => path.to_string(),
    }
}

fn state_path(dir: &Path, pair: &Pair) -> PathBuf {
    dir.join(format!("{}.json", pair.id))
}

fn load_state(dir: &Path, pair: &Pair) -> HashMap<String, Seen> {
    std::fs::read(state_path(dir, pair)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_state(dir: &Path, pair: &Pair, state: &HashMap<String, Seen>) {
    let _ = std::fs::create_dir_all(dir);
    let tmp = state_path(dir, pair).with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec(state).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(tmp, state_path(dir, pair));
    }
}

/// [`save_state`], unless that is what the file says already: it has several
/// megabytes with many files, and most passes find nothing new.
fn save_news(dir: &Path, pair: &Pair, state: &HashMap<String, Seen>) {
    let written = std::fs::read(state_path(dir, pair)).ok().and_then(|b| serde_json::from_slice::<HashMap<String, Seen>>(&b).ok());
    if written.as_ref() != Some(state) {
        save_state(dir, pair, state);
    }
}

fn parent_of(path: &str) -> Option<&str> {
    path.rsplit_once('/').map(|(p, _)| p)
}

fn name_of(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, n)| n)
}

/// `Bericht.docx` → `Bericht (PC-NAME).docx`, for a file changed on both sides.
pub fn conflict_name(name: &str, computer: &str) -> String {
    let name = &crate::names::shorten(name, crate::names::LONGEST.saturating_sub(computer.len() + 3));
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{stem} ({computer}).{ext}"),
        _ => format!("{name} ({computer})"),
    }
}

pub(crate) fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "PC".into())
}

/// Tells the server which folder of the drive a profile folder of this
/// computer is backed up into (or that the backup ended), so the web app
/// marks it and keeps it from being deleted, renamed or moved there. Again
/// every 12 hours while the app runs: a computer that stops reporting stops
/// locking the folder after a while. Servers without it answer with an
/// error, which is left alone.
async fn report_profile_folder(remote: &Remote<'_>, kind: &str, item: i64, on: bool) {
    static SENT: Mutex<Option<HashMap<(String, i64), i64>>> = Mutex::new(None);
    const AGAIN: i64 = 12 * 3600;
    let key = (kind.to_string(), item);
    if on && SENT.lock().unwrap().get_or_insert_with(HashMap::new).get(&key).is_some_and(|t| now() - t < AGAIN) {
        return;
    }
    let body = json!({ "item": item, "kind": kind, "device": computer_name(), "on": on });
    if remote.req.json("POST", "/cloud/profile-folder", "", Some(&body)).await.is_ok() {
        let mut sent = SENT.lock().unwrap();
        let map = sent.get_or_insert_with(HashMap::new);
        if on {
            map.insert(key, now());
        } else {
            map.remove(&key);
        }
    }
}

/// The backup of profile folders ended (or the account was signed out):
/// the server forgets that this computer backs them up.
async fn unreport_profile_folders(account: &str, names: Vec<String>) {
    let Ok((acc, password)) = request(account) else { return };
    let req = Request { account: &acc, password };
    let Ok(drive) = personal_drive(&req).await else { return };
    let remote = Remote { req, drive };
    let Ok(top) = remote.items(None).await else { return };
    for (kind, name) in names.iter().filter_map(|n| n.split_once('\t')) {
        if let Some(id) = top.iter().find(|i| i["name"].as_str() == Some(name) && i["kind"].as_str() == Some("folder")).and_then(|i| i["id"].as_i64()) {
            report_profile_folder(&remote, kind, id, false).await;
        }
    }
}

/// Runs a blocking Cloud Files call off the async runtime.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// What a pass over a pair knows and finds out on its way.
struct Pass {
    mark: guard::Mark,
    /// See [`RemoteTree::newest`].
    newest: Option<i64>,
    /// See [`RemoteTree::docs`].
    docs: HashSet<String>,
    /// Many files were deleted here (in the drive): none is deleted on the
    /// other side until the user has decided.
    hold_here: bool,
    hold_drive: bool,
    dates: dates::Dates,
}

/// One pass over a pair.
async fn sync_pair(remote: &Remote<'_>, pair: &Pair, skip: &HashSet<String>, dir: &Path) -> CmdResult<usize> {
    // The pair's folder in the drive.
    let base = match (&pair.remote, pair.base) {
        (_, Some(folder)) => Some(folder),
        (None, None) => None,
        (Some(name), None) => {
            let id = match remote.top_folder(name).await? {
                Some(id) => id,
                None => {
                    // Not on a disk that isn't there.
                    guard::make_folder(&pair.local, guard::known(dir, &pair.id))?;
                    let id = remote.folder(None, name, None).await?;
                    // The folder was deleted, renamed or moved online: start
                    // afresh instead of taking every file for deleted there
                    // (which would delete them on this computer).
                    if !load_state(dir, pair).is_empty() {
                        tracing::warn!(folder = %name, "profile folder gone from the drive, uploading it again");
                        save_state(dir, pair, &HashMap::new());
                    }
                    id
                }
            };
            if profile_names().iter().any(|(k, _)| *k == pair.id) {
                report_profile_folder(remote, &pair.id, id, true).await;
            }
            Some(id)
        }
    };
    let renewed = guard::RENEWED.load(Ordering::Relaxed);
    let guard::Opened { mut seen, mark, old } = guard::open(dir, pair, &remote.req.account.key, remote.drive, base)?;
    // Another folder than before at this place, or a disk that is back.
    if pair.virt && (guard::RENEWED.load(Ordering::Relaxed) != renewed || !cloud::connected(&pair.local)) {
        let local = pair.local.clone();
        blocking(move || {
            cloud::disconnect(&local);
            register_roots(&config());
            Ok(())
        })
        .await?;
    }
    let saved = std::fs::metadata(state_path(dir, pair)).map_or(0, |m| mtime(&m));
    let mut tree = remote.walk(base, skip).await?;
    tree.stay_with(&seen);
    // Left out at the top: on both sides.
    let wanted = |p: &String| !skip.contains(p.split('/').next().unwrap_or(p));
    let local_tree = || {
        let mut unfit = Vec::new();
        let mut l = walk_local(&pair.local, &mut unfit);
        l.retain(|p, _| wanted(p));
        unfit.retain(wanted);
        (l, unfit)
    };
    let (mut l, mut unfit) = local_tree();
    // Also what was synced here until a setting changed: it is neither
    // missing nor deleted.
    moves::set_aside(dir, &mut seen, |p| skip.contains(p.split('/').next().unwrap_or(p)));
    let folds = folds_case(&pair.local, &l);
    let mut twice = if folds { one_spelling(&l, &mut tree.nodes, &mut seen) } else { Vec::new() };
    // Renamed or moved on one side: the same on the other (instead of a
    // delete and a new copy, which would lose versions and links).
    let (mut moved_up, mut moved_down) = (false, false);
    for _ in 0..3 {
        let (up, down) = follow_moves(remote, pair, base, &l, &tree.nodes, &mut seen, saved).await;
        moved_up |= up;
        if !down {
            break;
        }
        // Then what was moved here.
        moved_down = true;
        (l, unfit) = local_tree();
    }
    if moved_up {
        tree = remote.walk(base, skip).await?;
        tree.stay_with(&seen);
    }
    if folds {
        if moved_up {
            twice = one_spelling(&l, &mut tree.nodes, &mut seen);
        }
        l = as_in_drive(l, &tree.nodes);
    }
    if moved_up || moved_down {
        save_state(dir, pair, &seen);
    }
    // Names that can't be on the other side, or not beside each other, are
    // left out on both sides and shown with the reason.
    {
        use ondura_i18n::tr;
        for p in &tree.unfit {
            problem(pair, p, tr!("Dieser Name ist auf diesem Computer nicht möglich. Bitte benennen Sie das Element im Ondura Drive um."));
        }
        for p in &unfit {
            problem(pair, p, tr!("Dieser Name ist im Ondura Drive nicht möglich. Bitte benennen Sie das Element um."));
        }
        for p in &twice {
            problem(pair, p, tr!("Im Ondura Drive gibt es diesen Namen auch in anderer Groß- und Kleinschreibung. Auf diesem Computer ist nur einer davon möglich, bitte benennen Sie den anderen um."));
        }
        for (p, _) in tree.left_out() {
            problem(pair, p, tr!("Im Ondura Drive gibt es diesen Namen in diesem Ordner zweimal. Auf diesem Computer ist nur einer davon möglich, bitte benennen Sie den anderen um."));
        }
    }
    let hidden: HashSet<i64> = tree.doubles.iter().filter(|(_, n)| !n.folder).map(|(_, n)| n.id).collect();
    for id in tree.cut_off() {
        let _ = remote.delete_seen(id, tree.newest).await;
    }
    let r = tree.nodes;
    if old {
        // Nothing counts as deleted by what an earlier release wrote down:
        // what is on one side only comes back on the other, once.
        let both = |p: &String, s: &Seen| r.get(p).is_some_and(|n| n.id == s.id) && l.get(p).is_some_and(|n| n.folder || n.mtime >= s.l);
        seen.retain(|p, s| both(p, s));
        save_state(dir, pair, &seen);
        guard::settled(dir, &pair.id)?;
    }
    for (kind, name) in &pair.kept {
        if let Some(there) = r.get(name) {
            report_profile_folder(remote, kind, there.id, true).await;
        }
        if !(l.contains_key(name) && r.contains_key(name)) && seen.remove(name).is_some() {
            tracing::warn!(folder = %name, "a profile folder is missing on one side: it comes back");
            forget_below(&mut seen, name);
        }
    }
    // Files that got the name of another one in the drive aren't deleted
    // there: until one of the two is renamed they stay here as they are, and
    // the folders they are in. (Changed ones are uploaded under their name.)
    let mut waiting: HashSet<String> = seen.iter().filter(|(p, s)| !s.folder && hidden.contains(&s.id) && !r.contains_key(*p) && l.get(*p).is_some_and(|n| !local_changed(n, s))).map(|(p, _)| p.clone()).collect();
    let folders: HashSet<&str> = waiting.iter().flat_map(|p| p.match_indices('/').map(|(i, _)| &p[..i])).filter(|p| !r.contains_key(*p) && !changed_below(p, &l, &seen, local_changed)).collect();
    let folders: Vec<String> = folders.into_iter().map(str::to_string).collect();
    waiting.extend(folders);
    let mut ids: HashMap<String, i64> = r.iter().map(|(p, n)| (p.clone(), n.id)).collect();
    let mut paths: Vec<String> = r.keys().chain(l.keys()).chain(seen.keys()).cloned().collect::<HashSet<_>>().into_iter().collect();
    // Parents before their contents.
    paths.sort();
    // Files deleted on one side since the last pass: many at once wait for a
    // confirmation (a folder moved away or deleted by mistake).
    let files = seen.values().filter(|s| !s.folder).count();
    let deleted_in = |side: Side| -> Vec<String> {
        let gone = |p: &String, s: &Seen| match side {
            Side::Here => !l.contains_key(p) && r.get(p).is_some_and(|n| !n.folder) && as_found(&pair.local.join(p), None),
            Side::Drive => !r.contains_key(p) && !waiting.contains(p) && l.get(p).is_some_and(|n| !n.folder && !local_changed(n, s)),
        };
        seen.iter().filter(|(p, s)| !s.folder && gone(p, s)).map(|(p, _)| p.clone()).collect()
    };
    let mut pass = Pass {
        mark,
        newest: tree.newest,
        docs: tree.docs,
        hold_here: !guard::may_delete(&pair.id, Side::Here, &deleted_in(Side::Here), files),
        hold_drive: !guard::may_delete(&pair.id, Side::Drive, &deleted_in(Side::Drive), files),
        dates: dates::Dates::default(),
    };
    // Folders that went in this pass, and those left alone: with everything in them.
    let (mut gone, mut left): (HashSet<String>, HashSet<String>) = Default::default();
    let now = now();
    let mut errors: Vec<String> = Vec::new();
    let mut halted = false;
    let mut failed_up = 0;
    LOST.store(0, Ordering::Relaxed);
    // What is left to transfer, for the window.
    let mut planned = transfers::Planned::start(&pair.local, plan(pair, &l, &r, &seen, now));
    if !planned.is_empty() {
        set_status(|s| {
            if s.state == "checking" {
                s.state = "syncing";
            }
        });
    }
    for path in paths {
        // The settings are about to change: the next pass goes on.
        if guard::halting() {
            halted = true;
            break;
        }
        if below(&gone, &path) {
            seen.remove(&path);
            continue;
        }
        // Uploads that keep failing (no space left, a library one may only
        // read) send everything each time: tried again in the next pass.
        if below(&left, &path) || waiting.contains(&path) || (failed_up >= 5 && planned.uploads(&path) > 0) {
            planned.over(&path, false);
            continue;
        }
        if refused_often(pair, &path) {
            problem(pair, &path, changed_meanwhile());
            planned.over(&path, false);
            left.insert(path);
            continue;
        }
        let before = seen.get(&path).cloned();
        let step = sync_path(remote, pair, &path, &l, &r, &mut seen, &mut ids, base, now, &mut pass).await;
        // Another computer was faster: the next pass sees what it did.
        if step.as_ref().is_err_and(|e| *e == changed_meanwhile()) {
            tracing::info!(path, "changed in the drive since the pass began");
            refused(pair, &path);
            planned.over(&path, false);
            left.insert(path);
            continue;
        }
        if step.is_ok() {
            REFUSED.lock().unwrap().remove(&shown(pair, &path));
        }
        // A file that can't be read (in use, only at another cloud storage)
        // says nothing about the next one.
        if step.is_err() && planned.uploads(&path) > 0 && l.get(&path).is_some_and(|n| !foreign(pair, n)) && std::fs::File::open(pair.local.join(&path)).is_ok() {
            failed_up += 1;
        }
        // Done (or failed): off the list either way.
        planned.over(&path, step.is_ok());
        let changed = seen.get(&path) != before.as_ref() || matches!(step, Ok(Step::Deleted));
        match step {
            Ok(Step::Done) => {}
            Ok(Step::Deleted) => {
                // At once: what a pass that is cut off now left behind would
                // look like a deletion when the folder is there again.
                forget_below(&mut seen, &path);
                gone.insert(path.clone());
            }
            Ok(Step::Occupied) => {
                problem(pair, &path, ondura_i18n::tr!("Auf diesem Computer gibt es an dieser Stelle schon etwas anderes mit diesem Namen."));
                left.insert(path.clone());
            }
            Ok(Step::Left) => {
                left.insert(path.clone());
            }
            Err(e) if e == guard::HALTED => {
                halted = true;
                break;
            }
            // One file that can't be synced (locked, too large for the
            // quota, in use) doesn't stop the others.
            Err(e) => {
                let e = server_error(&e);
                tracing::warn!(path, error = %e, "not synced");
                note(&path, "error");
                errors.push(format!("{path}: {e}"));
                problem(pair, &path, e);
                left.insert(path.clone());
                // Unless it is the server or the connection.
                if LOST.load(Ordering::Relaxed) > GIVE_UP || (errors.len().is_multiple_of(5) && remote.req.json("GET", "/storage", "", None).await.is_err()) {
                    break;
                }
            }
        }
        // Progress is kept after every change, so an interrupted pass
        // doesn't redo (or undo) what it did; a path with nothing to do
        // writes nothing (with 20 000 files the state was written 20 000
        // times per pass, which made the first pass after a start slow).
        if changed {
            save_state(dir, pair, &seen);
        }
    }
    // Not what a pass that was cut off left over.
    drop(planned);
    save_news(dir, pair, &seen);
    std::mem::take(&mut pass.dates).finish(remote, pair, &l, &r, &mut seen).await;
    save_news(dir, pair, &seen);
    if pair.virt && !halted {
        let (root, l, seen) = (pair.local.clone(), l, seen.clone());
        let marked = tokio::task::spawn_blocking(move || states::settle(&root, &l, &seen)).await.unwrap_or_default();
        if marked > 0 {
            tracing::debug!(marked, "marked as in sync");
        }
    }
    if halted {
        return Err(guard::HALTED.into());
    }
    if let Some(e) = errors.first() {
        return Err(e.clone());
    }
    Ok(seen.values().filter(|s| !s.folder).count())
}

/// Renames and moves since the last pass: in the drive (an item's id at a
/// new path) they are done on the computer; on the computer (a file or
/// folder gone from its place and the same appearing elsewhere) they are
/// done in the drive. `seen` follows. Returns whether something was moved
/// in the drive and on the computer: one after the other, what was moved
/// here has to wait until what was moved there is done. `saved`: when the
/// state was written.
async fn follow_moves(remote: &Remote<'_>, pair: &Pair, base: Option<i64>, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>, saved: i64) -> (bool, bool) {
    let (mut up, mut down) = (false, false);
    let rekey = |seen: &mut HashMap<String, Seen>, from: &str, to: &str| {
        let moved = seen.remove(from);
        if moved.as_ref().is_some_and(|s| s.folder) {
            let prefix = format!("{from}/");
            let keys: Vec<String> = seen.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
            for k in keys {
                if let Some(v) = seen.remove(&k) {
                    seen.insert(format!("{to}{}", &k[from.len()..]), v);
                }
            }
        }
        seen.extend(moved.map(|s| (to.to_string(), s)));
    };
    let by_id: HashMap<i64, &String> = r.iter().map(|(p, n)| (n.id, p)).collect();
    // Moved in the drive. Shallow paths first, so a renamed folder takes its contents along.
    let mut gone: Vec<(String, Seen)> = seen.iter().filter(|(p, _)| !r.contains_key(*p)).map(|(p, s)| (p.clone(), s.clone())).collect();
    gone.sort_by_key(|(p, _)| p.matches('/').count());
    let mut done: HashSet<String> = HashSet::new();
    for (from, s) in gone {
        if below(&done, &from) {
            continue;
        }
        let Some(to) = by_id.get(&s.id).map(|t| t.to_string()) else { continue };
        if seen.contains_key(&to) || l.contains_key(&to) {
            continue;
        }
        let Some(ln) = l.get(&from) else { continue };
        // Changed here meanwhile: the normal pass keeps both.
        if !ln.folder && (ln.size != s.size || ln.mtime != s.l) {
            continue;
        }
        let (a, b) = (pair.local.join(&from), pair.local.join(&to));
        if (as_found(&b, None) || same_entry(&a, &b))
            && !behind_link(&pair.local, &to)
            && let Some(parent) = b.parent()
            && std::fs::create_dir_all(parent).is_ok()
            && std::fs::rename(&a, &b).is_ok()
        {
            rekey(seen, &from, &to);
            note(&to, "download");
            done.insert(from);
            down = true;
        }
    }
    if down {
        return (up, down);
    }
    // Moved on the computer: what is new here and not in the drive.
    let gone = |p: &String, s: &Seen| !l.contains_key(p) && r.get(p).is_some_and(|n| n.id == s.id);
    if !seen.iter().any(|(p, s)| gone(p, s)) {
        return (up, down);
    }
    let mut new = New::find(pair, l, saved, l.keys().filter(|p| !seen.contains_key(*p) && !r.contains_key(*p)));
    let mut done: HashSet<String> = HashSet::new();
    // Moved or made in this pass: the folder's new place and its id.
    let mut placed: HashMap<String, i64> = HashMap::new();
    let mut waits = false;
    // Folders first, with everything in them; those in a folder that is new
    // itself once that one has had its turn.
    for (folders, make) in [(true, false), (true, true), (false, true)] {
        if folders && make && !waits {
            continue;
        }
        let came_along = |p: &str| p.match_indices('/').any(|(i, _)| placed.contains_key(&p[..i]));
        let mut missing: Vec<(String, Seen)> = seen.iter().filter(|(p, s)| s.folder == folders && (gone(p, s) || (!l.contains_key(*p) && came_along(p)))).map(|(p, s)| (p.clone(), s.clone())).collect();
        missing.sort_by_cached_key(|(p, _)| (p.matches('/').count(), p.clone()));
        new.gone(&missing);
        for (from, s) in missing {
            if below(&done, &from) {
                continue;
            }
            let there = by_id.get(&s.id).and_then(|p| r.get(*p));
            let Some(to) = new.place_of(remote, pair, &from, &s, there, seen).await else { continue };
            // The settings are about to change: the next pass goes on.
            if guard::halting() {
                return (up, down);
            }
            let moved = async {
                // The folders on the way that are new as well.
                let (mut way, mut at) = (Vec::new(), parent_of(&to));
                let mut parent = loop {
                    let Some(p) = at else { break base };
                    if let Some(id) = placed.get(p).copied().or_else(|| r.get(p).filter(|n| n.folder).map(|n| n.id)).or_else(|| seen.get(p).filter(|s| s.folder).map(|s| s.id)) {
                        break Some(id);
                    }
                    way.push(p);
                    at = parent_of(p);
                };
                // Not beside a file of that name, or under another one than here.
                if !way.is_empty() && (!make || way.iter().any(|p| r.contains_key(*p) || name_of(p).trim() != name_of(p))) {
                    return Ok(false);
                }
                for p in way.into_iter().rev() {
                    let id = remote.folder(parent, name_of(p), l.get(p).map(|n| n.mtime).filter(|t| *t > 0)).await?;
                    seen.insert(p.into(), Seen { id, folder: true, size: 0, r: 0, l: 0, c: None });
                    placed.insert(p.into(), id);
                    up = true;
                    parent = Some(id);
                }
                if parent_of(&from) != parent_of(&to) {
                    wrote();
                    remote.req.json("POST", "/cloud/move", "", Some(&json!({ "item": s.id, "parent": parent }))).await?;
                }
                if name_of(&from) != name_of(&to) {
                    wrote();
                    remote.req.json("POST", "/cloud/rename", "", Some(&json!({ "item": s.id, "name": name_of(&to) }))).await?;
                }
                Ok::<_, String>(true)
            }
            .await;
            match moved {
                Ok(true) => {
                    rekey(seen, &from, &to);
                    note(&to, "upload");
                    if s.folder {
                        placed.insert(to, s.id);
                    }
                    done.insert(from);
                    up = true;
                }
                Ok(false) => waits = true,
                Err(e) => tracing::warn!(error = %e, from, to, "move not done in the drive"),
            }
        }
    }
    (up, down)
}

/// Files up to this size are compared before a new one counts as one that was
/// moved, as long as there is doubt.
const COMPARED: u64 = 64 * 1024 * 1024;

/// What is new on this computer: it may have been somewhere else before.
struct New<'a> {
    l: &'a BTreeMap<String, LocalNode>,
    /// When the state was written. What was made later isn't in it.
    saved: i64,
    /// By item, where Windows knows that (Files On-Demand).
    items: HashMap<i64, &'a String>,
    folders: Vec<&'a String>,
    /// By size and date.
    files: HashMap<(u64, i64), Vec<&'a String>>,
    /// How many of the new files, and of those that are gone, have a date. An
    /// archive often gives all it unpacks the same one.
    dates: (HashMap<i64, usize>, HashMap<i64, usize>),
    digests: HashMap<&'a String, String>,
}

impl<'a> New<'a> {
    fn find(pair: &Pair, l: &'a BTreeMap<String, LocalNode>, saved: i64, paths: impl Iterator<Item = &'a String>) -> New<'a> {
        let mut new = New { l, saved, items: HashMap::new(), folders: Vec::new(), files: HashMap::new(), dates: Default::default(), digests: HashMap::new() };
        for p in paths {
            let n = &l[p];
            if pair.virt
                && n.cloud.placeholder
                && let Some((id, _)) = cloud::item_of(&pair.local.join(p))
            {
                new.items.insert(id, p);
            } else if n.folder {
                new.folders.push(p);
            } else {
                new.files.entry((n.size, n.mtime)).or_default().push(p);
                *new.dates.0.entry(n.mtime).or_default() += 1;
            }
        }
        new
    }

    fn gone(&mut self, missing: &[(String, Seen)]) {
        self.dates.1.clear();
        for (_, s) in missing.iter().filter(|(_, s)| !s.folder) {
            *self.dates.1.entry(s.l).or_default() += 1;
        }
    }

    /// Where the file or folder seen as `s` at `from` went; `there`: what it
    /// is in the drive now.
    async fn place_of(&mut self, remote: &Remote<'_>, pair: &Pair, from: &str, s: &Seen, there: Option<&RemoteNode>, seen: &HashMap<String, Seen>) -> Option<String> {
        // Not where something else went, or what came along with its folder.
        let free = |to: &str| !seen.contains_key(to);
        if let Some(to) = self.items.get(&s.id) {
            return Some(to.to_string()).filter(|to| free(to) && self.l[to].folder == s.folder);
        }
        let mut like: Vec<&'a String> = if s.folder {
            if self.folders.is_empty() {
                return None;
            }
            // The files it had (names and sizes) are in it (more may have
            // been added since).
            let prefix = format!("{from}/");
            let had: Vec<(&str, u64)> = seen.iter().filter(|(_, x)| !x.folder).filter_map(|(p, x)| Some((p.strip_prefix(&prefix)?, x.size))).collect();
            let has = |to: &str| had.iter().all(|(rest, size)| self.l.get(&format!("{to}/{rest}")).is_some_and(|n| !n.folder && n.size == *size));
            self.folders.iter().copied().filter(|to| !had.is_empty() && free(to) && self.l[*to].born <= self.saved && has(to)).collect()
        } else {
            self.files.get(&(s.size, s.l)).into_iter().flatten().copied().filter(|to| free(to)).collect()
        };
        // Moved rather than renamed, renamed rather than both.
        like.sort_by_key(|to| (name_of(to) != name_of(from), parent_of(to) != parent_of(from)));
        let first = like.first()?;
        if s.folder || s.size == 0 {
            return Some(first.to_string());
        }
        let named = |to: &str| name_of(to) == name_of(from);
        // One went, one came, and that one isn't new on this disk. (Some
        // network drives give a file's oldest date for that.)
        let one = |dates: &HashMap<i64, usize>| dates.get(&s.l) == Some(&1);
        let sure = one(&self.dates.0) && one(&self.dates.1) && (s.l + 1..self.saved).contains(&self.l[*first].born);
        if !sure
            && s.size <= COMPARED
            && there.is_some_and(|n| n.contents.is_some() && n.contents == s.c)
            && let Ok(there) = digest_there(remote, s.id).await
        {
            for to in &like {
                if !self.digests.contains_key(to)
                    && !self.l[*to].cloud.dehydrated
                    && let Ok(here) = digest_here(&pair.local.join(to)).await
                {
                    self.digests.insert(to, here);
                }
                match self.digests.get(to) {
                    Some(here) if *here == there => return Some(to.to_string()),
                    Some(_) => {}
                    // In use, or only online.
                    None if named(to) => return Some(to.to_string()),
                    None => {}
                }
            }
            return None;
        }
        Some(first.to_string()).filter(|to| named(to) || like.len() == 1)
    }
}

/// What a pass over these trees will transfer, by path: an estimate for
/// the window ("340 MB left to upload"), made before the pass. It follows
/// `sync_path` for the paths whose content moves; placeholders (Files
/// On-Demand) transfer nothing.
fn plan(pair: &Pair, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &HashMap<String, Seen>, now: i64) -> HashMap<String, Pending> {
    let mut out: HashMap<String, Pending> = HashMap::new();
    let settled = |n: &LocalNode| now - n.mtime >= SETTLE_SECS || n.cloud.dehydrated;
    for (path, ln) in l.iter().filter(|(_, n)| !n.folder) {
        let rn = r.get(path);
        let up = ln.size <= LARGEST
            && now - ln.mtime >= SETTLE_SECS
            && match (seen.get(path), rn) {
                (None, None) => true,
                // Different on both sides at the first pass: both kept.
                (None, Some(rn)) => !rn.folder && rn.size != ln.size,
                (Some(s), Some(rn)) => !rn.folder && local_changed(ln, s),
                // Changed here, deleted in the drive: uploaded again.
                (Some(s), None) => local_changed(ln, s),
            };
        if up {
            let p = out.entry(path.clone()).or_default();
            p.up_files += 1;
            p.up_bytes += ln.size;
        }
    }
    if pair.virt {
        return out;
    }
    for (path, rn) in r.iter().filter(|(_, n)| !n.folder) {
        let down = match (l.get(path), seen.get(path)) {
            (None, None) => true,
            (None, Some(s)) => remote_changed(rn, s),
            (Some(ln), Some(s)) => !ln.folder && settled(ln) && remote_changed(rn, s),
            (Some(ln), None) => !ln.folder && settled(ln) && ln.size != rn.size,
        };
        if down {
            let p = out.entry(path.clone()).or_default();
            p.down_files += 1;
            p.down_bytes += rn.size;
        }
    }
    out
}

/// Whether `full` is still what the pass found there (`None`: nothing). It
/// can take minutes to get to a file, and Windows and macOS find a file
/// under another spelling of its name as well.
fn as_found(full: &Path, found: Option<&LocalNode>) -> bool {
    match (std::fs::symlink_metadata(full), found) {
        (Err(e), None) => e.kind() == std::io::ErrorKind::NotFound,
        (Ok(m), Some(n)) => m.is_dir() == n.folder && (n.folder || (m.len() == n.size && mtime(&m) == n.mtime)),
        _ => false,
    }
}

/// `a` under another spelling (`Plan` renamed to `plan`), not another file.
fn same_entry(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (std::fs::symlink_metadata(a), std::fs::symlink_metadata(b)) {
            (Ok(x), Ok(y)) => a.parent() == b.parent() && (x.dev(), x.ino()) == (y.dev(), y.ino()) && (x.is_dir() || x.nlink() == 1),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        folded(&a.to_string_lossy()) == folded(&b.to_string_lossy())
    }
}

/// Whether a folder on the way to `path` is a link: what is behind it isn't
/// synced, and an item of the drive must not get there by its name.
fn behind_link(root: &Path, path: &str) -> bool {
    path.match_indices('/').any(|(i, _)| std::fs::symlink_metadata(root.join(&path[..i])).is_ok_and(|m| m.file_type().is_symlink()))
}

/// Whether anything below `folder` on one side is new or changed since
/// the last pass (then a folder deleted on the other side is kept).
fn changed_below<N>(folder: &str, nodes: &BTreeMap<String, N>, seen: &HashMap<String, Seen>, changed: impl Fn(&N, &Seen) -> bool) -> bool {
    let prefix = format!("{folder}/");
    nodes.range(prefix.clone()..).take_while(|(p, _)| p.starts_with(&prefix)).any(|(p, n)| seen.get(p).is_none_or(|s| changed(n, s)))
}

fn local_changed(n: &LocalNode, s: &Seen) -> bool {
    !n.folder && (s.size != n.size || s.l != n.mtime)
}

/// By the number of its contents, which a new name or date leaves. For what
/// was seen before the server had such numbers, and with servers that have
/// none, by date and size; `updated` of an upload isn't known until the next
/// listing (`r == 0`): then only a different size counts.
fn remote_changed(n: &RemoteNode, s: &Seen) -> bool {
    if n.folder {
        return false;
    }
    if s.id != n.id {
        return true;
    }
    match (s.c, n.contents) {
        (Some(before), Some(now)) => before != now,
        // Unchanged since the server has them; an earlier date is the
        // original one, told by another computer.
        (None, Some(0)) => s.size != n.size || (s.r != 0 && n.updated > s.r),
        _ => s.size != n.size || (s.r != 0 && s.r != n.updated),
    }
}

/// Brings a drive file to this computer: a placeholder (Files On-Demand)
/// or the downloaded content. `None`: what is there changed meanwhile, the
/// next pass sees to it.
async fn bring_down(remote: &Remote<'_>, pair: &Pair, full: &Path, rn: &RemoteNode, exists: Option<&LocalNode>) -> CmdResult<Option<Seen>> {
    if !as_found(full, exists) {
        return Ok(None);
    }
    let new = |size: u64, l: i64| Seen { id: rn.id, folder: false, size, r: rn.updated, l, c: rn.contents };
    if pair.virt {
        let (dir, name, full2) = (full.parent().unwrap_or(&pair.local).to_path_buf(), full.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(), full.to_path_buf());
        let (id, size, updated) = (rn.id, rn.size, rn.updated);
        let pinned = exists.is_some_and(|n| n.cloud.pinned);
        match exists {
            Some(n) if n.cloud.placeholder => {
                let found = n.clone();
                if !blocking(move || cloud::replace_content(&full2, id, size, updated, |f| as_found(f, Some(&found)))).await? {
                    return Ok(None);
                }
            }
            Some(n) => {
                // A plain file (from before Files On-Demand): replaced by the
                // placeholder, and kept until that is there.
                let old = full.with_file_name(format!(".ondura-{id}.partial"));
                std::fs::rename(full, &old).map_err(|e| e.to_string())?;
                if !as_found(&old, Some(n)) {
                    // Saved this moment.
                    return cloud::rename_new(&old, full).map(|()| None).map_err(|e| e.to_string());
                }
                if let Err(e) = blocking(move || cloud::create_file(&dir, &name, id, size, updated)).await {
                    let _ = std::fs::rename(&old, full);
                    return Err(e);
                }
                let _ = std::fs::remove_file(&old);
            }
            None => blocking(move || cloud::create_file(&dir, &name, id, size, updated)).await?,
        }
        if pinned {
            let f = full.to_path_buf();
            let _ = blocking(move || cloud::hydrate(&f)).await;
        }
        let m = std::fs::symlink_metadata(full).map(|m| mtime(&m)).unwrap_or(rn.updated);
        return Ok(Some(new(rn.size, m)));
    }
    let running = transfers::Running::start("download", &path_in(pair, full), full, rn.size);
    let got = remote.download_file(rn.id, full, exists, rn.updated, running.progress()).await?;
    Ok(got.map(|(size, m)| new(size, m)))
}

/// `full` in the folder of the pair, as in the activity.
fn path_in(pair: &Pair, full: &Path) -> String {
    let rel = full.strip_prefix(&pair.local).unwrap_or(full);
    rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// Sends a local file (`path` in the drive) to the drive; on a sync root it
/// becomes the in-sync placeholder of the new item.
/// `replace`: the drive's item of the same name, as the pass saw it. A big
/// file takes its place, and so does one whose name the server would take for
/// something else.
#[allow(clippy::too_many_arguments)]
async fn send_up(remote: &Remote<'_>, pair: &Pair, full: &Path, path: &str, parent: Option<i64>, ln: &LocalNode, replace: Option<&RemoteNode>, pass: &Pass) -> CmdResult<Seen> {
    let name = name_of(path);
    let beside = replace.is_some_and(|there| there.behind) || pass.docs.contains(path);
    let unreadable = |e: std::io::Error| if foreign(pair, ln) { ondura_i18n::tr!("Diese Datei liegt nur online bei einem anderen Cloudspeicher und lässt sich hier nicht lesen. Laden Sie sie dort herunter, dann wird sie synchronisiert.") } else { e.to_string() };
    let running = transfers::Running::start("upload", &path_in(pair, full), full, ln.size);
    let (id, contents) = if ln.size > MAX_FILE || beside {
        send_big(remote, full, name, &pieces_name(pair, name), parent, replace, beside, pass.newest, ln.mtime, &running).await?
    } else {
        let data = std::fs::read(full).map_err(unreadable)?;
        remote.upload_told(parent, name, data, ln.mtime, over(replace), running.progress()).await?
    };
    // Saved again while it was sent: a change for the next pass.
    let same = std::fs::symlink_metadata(full).is_ok_and(|m| m.len() == ln.size && mtime(&m) == ln.mtime);
    if pair.virt && same {
        let f = full.to_path_buf();
        if let Err(e) = blocking(move || cloud::mark_in_sync(&f, id)).await {
            tracing::warn!(error = %e, path = %full.display(), "could not mark as in sync");
        }
    }
    let m = std::fs::symlink_metadata(full).ok().filter(|_| same).map(|m| mtime(&m)).unwrap_or(ln.mtime);
    Ok(Seen { id, folder: false, size: ln.size, r: 0, l: m, c: contents })
}

/// How the hidden names of big files on their way begin.
const PIECES: &str = ".ondura-upload-";
/// So much after its last piece something else was changed in the drive, and
/// the file still isn't complete: it won't be any more (three days).
const LEFT_OVER: i64 = 3 * 24 * 3600 * 1_000_000;

/// The hidden name of a big file on its way: the same at the next try, which
/// begins anew, but another one on every computer. Two that send the same file
/// would add their pieces to one.
fn pieces_name(pair: &Pair, name: &str) -> String {
    let device = hub().map(|h| crate::ondura_account::device_id(&h.store)).unwrap_or_default();
    let own = ring::digest::digest(&ring::digest::SHA256, format!("{device} {}", pair.local.display()).as_bytes());
    let own: String = own.as_ref().iter().take(4).map(|b| format!("{b:02x}")).collect();
    crate::names::shorten(&format!("{PIECES}{own}-{name}"), crate::names::LONGEST)
}

/// A file over the server's request size: sent in pieces under a hidden
/// name (which sync clients leave out), then put in place, so nobody sees
/// it half written. An older drive item of the same name (`replace`) goes to
/// the recycle bin, `beside`: something else has the name as well.
#[allow(clippy::too_many_arguments)]
async fn send_big(remote: &Remote<'_>, full: &Path, name: &str, hidden: &str, parent: Option<i64>, replace: Option<&RemoteNode>, beside: bool, newest: Option<i64>, modified: i64, running: &transfers::Running) -> CmdResult<(i64, Option<i64>)> {
    use std::io::Read;
    let mut file = std::fs::File::open(full).map_err(|e| e.to_string())?;
    let piece = |file: &mut std::fs::File| -> CmdResult<Vec<u8>> {
        let mut buf = Vec::with_capacity(CHUNK);
        file.by_ref().take(CHUNK as u64).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    };
    let first = piece(&mut file)?;
    let (id, mut contents) = remote.upload_told(parent, hidden, first, modified, None, running.progress()).await?;
    let rest = async {
        loop {
            let next = piece(&mut file)?;
            if next.is_empty() {
                break;
            }
            contents = remote.append(id, next, modified, running.progress()).await?;
        }
        if let Some(old) = replace {
            remote.delete_seen(old.id, newest).await?;
        }
        // Not beside what another computer sent, only beside what was there.
        let taken = if beside { None } else { Some("refuse") };
        wrote();
        remote.req.json("POST", "/cloud/rename", "", Some(&json!({ "item": id, "name": name, "taken": taken }))).await.map(|_| ())
    };
    if let Err(e) = rest.await {
        let _ = remote.delete(id).await;
        return Err(e);
    }
    Ok((id, contents))
}

/// A file another cloud storage (one used before) keeps online only: it can
/// only be read while that is still running.
fn foreign(pair: &Pair, n: &LocalNode) -> bool {
    n.cloud.dehydrated && !pair.virt
}

/// What became of a path in a pass.
enum Step {
    /// The same on both sides, or something for the next pass.
    Done,
    /// A folder was deleted, with everything in it.
    Deleted,
    /// Something else is in its place on this computer.
    Occupied,
    /// Left alone in this pass, with everything in it.
    Left,
}

/// Whether a file that is on both sides without having been synced yet is
/// the same one, down to the last byte: taken for the same, one of them
/// would go with the next change of the other.
async fn same_file(remote: &Remote<'_>, full: &Path, ln: &LocalNode, rn: &RemoteNode) -> CmdResult<bool> {
    if ln.size != rn.size {
        return Ok(false);
    }
    // Reading one that is only online would download it.
    if ln.size == 0 || ln.cloud.dehydrated || (ln.mtime - rn.updated).abs() <= 2 {
        return Ok(true);
    }
    if rn.contents.is_some() {
        return Ok(digest_there(remote, rn.id).await? == digest_here(full).await?);
    }
    // An older server: the contents themselves, as far as they are alike.
    use std::io::Read;
    let mut here = std::io::BufReader::with_capacity(1 << 20, std::fs::File::open(full).map_err(|e| e.to_string())?);
    let mut part = Vec::new();
    const OTHER: &str = "another file";
    let got = guard::unless_halted(remote.req.download_to(&format!("/cloud/download/{}", rn.id), "", |chunk| {
        part.resize(chunk.len(), 0);
        here.read_exact(&mut part).map_err(|e| e.to_string())?;
        if part == chunk { Ok(()) } else { Err(OTHER.into()) }
    }))
    .await;
    match got {
        Err(e) if e == OTHER => Ok(false),
        other => other.map(|_| true),
    }
}

/// The SHA-256 of a file in the drive.
async fn digest_there(remote: &Remote<'_>, id: i64) -> CmdResult<String> {
    // Not as JSON: the server reads all of a big file for it.
    let mut answer = Vec::new();
    guard::unless_halted(remote.req.download_to(&format!("/cloud/digest/{id}"), "", |chunk| {
        answer.extend_from_slice(chunk);
        Ok(())
    }))
    .await?;
    let there: Value = serde_json::from_slice(&answer).map_err(|e| e.to_string())?;
    there["sha256"].as_str().map(str::to_string).ok_or_else(|| "no digest".into())
}

/// The SHA-256 of a file on this computer.
async fn digest_here(full: &Path) -> CmdResult<String> {
    let file = full.to_path_buf();
    tokio::task::spawn_blocking(move || digest(&file)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

/// The SHA-256 of a file.
fn digest(file: &Path) -> std::io::Result<String> {
    use std::io::Read;
    let (mut file, mut hash, mut part) = (std::fs::File::open(file)?, ring::digest::Context::new(&ring::digest::SHA256), vec![0; 1 << 20]);
    loop {
        match file.read(&mut part)? {
            0 => return Ok(hash.finish().as_ref().iter().map(|b| format!("{b:02x}")).collect()),
            n => hash.update(&part[..n]),
        }
    }
}

/// Files that are on both sides at the first pass and differ: the newer one
/// isn't replaced or renamed without asking.
#[allow(clippy::too_many_arguments)]
async fn first_meeting(remote: &Remote<'_>, pair: &Pair, path: &str, full: &Path, ln: &LocalNode, rn: &RemoteNode, parent: Option<i64>, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>, pass: &mut Pass) -> CmdResult<()> {
    if ln.cloud.dehydrated && pair.virt {
        // Nothing of it is on this computer but its name.
        if let Some(new) = bring_down(remote, pair, full, rn, Some(ln)).await? {
            seen.insert(path.into(), new);
        }
        return Ok(());
    }
    let shown = shown(pair, path);
    let keep = if ln.mtime <= rn.updated + 2 {
        Keep::Both
    } else if let Some(answer) = ANSWERS.lock().unwrap().remove(&shown) {
        answer
    } else {
        let mut newer = NEWER.lock().unwrap();
        if newer.len() < MOST_NEWER {
            newer.push(Newer { path: shown, size: ln.size, modified: ln.mtime, drive_size: rn.size, drive_modified: rn.updated });
        }
        return Ok(());
    };
    match keep {
        Keep::Both => keep_both(remote, pair, path, full, ln, rn, parent, l, r, seen, pass).await?,
        Keep::Here => {
            let new = send_up(remote, pair, full, path, parent, ln, Some(rn), pass).await?;
            note_sized(path, "upload", Some(ln.size));
            seen.insert(path.into(), new);
        }
        Keep::Drive => {
            if as_found(full, Some(ln)) {
                trash::delete(full).map_err(|e| e.to_string())?;
                pass.dates.touch(path, rn.updated);
                if let Some(new) = bring_down(remote, pair, full, rn, None).await? {
                    note_sized(path, "download", Some(rn.size));
                    seen.insert(path.into(), new);
                }
            }
        }
    }
    Ok(())
}

/// Syncs one path.
#[allow(clippy::too_many_arguments)]
async fn sync_path(remote: &Remote<'_>, pair: &Pair, path: &str, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>, ids: &mut HashMap<String, i64>, base: Option<i64>, now: i64, pass: &mut Pass) -> CmdResult<Step> {
    let full = pair.local.join(path);
    // Of what is on one side at least, so its folder is there as well.
    let parent = |ids: &HashMap<String, i64>| parent_of(path).map_or(Ok(base), |p| ids.get(p).copied().map(Some).ok_or_else(|| ondura_i18n::tr!("Der Ordner darüber ist noch nicht im Ondura Drive.")));
    let s = seen.get(path).cloned();
    let io = |e: std::io::Error| e.to_string();
    match (l.get(path), r.get(path)) {
        (Some(ln), Some(rn)) if ln.folder && rn.folder => {
            if pair.virt && !ln.cloud.placeholder {
                let (f, id) = (full.clone(), rn.id);
                let _ = blocking(move || cloud::mark_in_sync(&f, id)).await;
            }
            if s.as_ref().is_some_and(|s| !s.folder || s.id != rn.id) {
                // Another one than the last pass saw, made anew under the same
                // name: what it hasn't got was not deleted from it.
                forget_below(seen, path);
            }
            if s.is_none_or(|s| (s.r, s.c) != (rn.updated, rn.contents)) {
                pass.dates.folder(path, ln, rn);
            }
            seen.insert(path.into(), Seen::folder(rn));
        }
        (Some(ln), Some(rn)) if !ln.folder && !rn.folder => {
            if now - ln.mtime < SETTLE_SECS && !ln.cloud.dehydrated {
                return Ok(Step::Done);
            }
            // Its own: there may be two folders of that name.
            let parent = rn.parent;
            let both = |l: i64| Seen { id: rn.id, folder: false, size: ln.size, r: rn.updated, l, c: rn.contents };
            // On a sync root every file is a placeholder (a plain one is from
            // before Files On-Demand).
            let mark = async || {
                if pair.virt && !ln.cloud.placeholder {
                    let (f, id) = (full.clone(), rn.id);
                    if let Err(e) = blocking(move || cloud::mark_in_sync(&f, id)).await {
                        tracing::warn!(error = %e, path, "could not mark as in sync");
                    }
                }
            };
            let Some(s) = s else {
                if !same_file(remote, &full, ln, rn).await? {
                    return first_meeting(remote, pair, path, &full, ln, rn, parent, l, r, seen, pass).await.map(|()| Step::Done);
                }
                mark().await;
                seen.insert(path.into(), both(pass.dates.file(pair, &full, ln, rn, true)));
                return Ok(Step::Done);
            };
            match (local_changed(ln, &s), remote_changed(rn, &s)) {
                (false, false) => {
                    mark().await;
                    let news = (s.r, s.c) != (rn.updated, rn.contents);
                    let date = pass.dates.file(pair, &full, ln, rn, news);
                    if news || date != s.l {
                        seen.insert(path.into(), both(date));
                    }
                }
                (true, false) => {
                    if ln.size > LARGEST {
                        note(path, "skipped");
                        return Ok(Step::Done);
                    }
                    let new = send_up(remote, pair, &full, path, parent, ln, Some(rn), pass).await?;
                    note_sized(path, "upload", Some(ln.size));
                    seen.insert(path.into(), new);
                }
                (false, true) => {
                    if let Some(new) = bring_down(remote, pair, &full, rn, Some(ln)).await? {
                        // Kept on this device: noted when it was downloaded.
                        if !(pair.virt && ln.cloud.pinned) {
                            note_sized(path, "download", Some(rn.size));
                        }
                        pass.dates.touch(path, rn.updated);
                        seen.insert(path.into(), new);
                    }
                }
                // The same change on both sides (an upload that was cut off
                // after it arrived) is none.
                (true, true) if same_file(remote, &full, ln, rn).await? => {
                    mark().await;
                    seen.insert(path.into(), both(ln.mtime));
                }
                (true, true) => keep_both(remote, pair, path, &full, ln, rn, parent, l, r, seen, pass).await?,
            }
        }
        (Some(ln), None) => {
            let deleted = match &s {
                None => false,
                Some(s) if ln.folder => !changed_below(path, l, seen, local_changed) && s.folder,
                Some(s) => !local_changed(ln, s),
            };
            // Only its name is here, and there is nothing of it in the drive.
            let empty = s.is_none() && !ln.folder && ln.cloud.dehydrated && pair.virt;
            if deleted && pass.hold_drive {
                return Ok(Step::Done);
            }
            if deleted || empty {
                // Changed since the pass began: the next one uploads it.
                if !as_found(&full, Some(ln)) {
                    return Ok(Step::Done);
                }
                pass.mark.still_there()?;
                // Deleted in the drive: into the computer's recycle bin (a
                // file that is only in the cloud just goes).
                if (ln.cloud.dehydrated && pair.virt) || trash::delete(&full).is_err() {
                    if ln.folder { remove_known(&pair.local, path, l) } else { std::fs::remove_file(&full) }.map_err(io)?;
                }
                note(path, "delete-local");
                pass.dates.touch(path, 0);
                seen.remove(path);
                return Ok(if ln.folder { Step::Deleted } else { Step::Done });
            }
            // The drive drops spaces around a name: under what is left of
            // this one there is another file already.
            let name = name_of(path).trim();
            if name != name_of(path) {
                let there = join(parent_of(path).unwrap_or_default(), name);
                if l.contains_key(&there) || r.contains_key(&there) {
                    return Ok(Step::Occupied);
                }
            }
            if ln.folder {
                // Deleted there while something in it changed here: all of it
                // stays, not only that.
                if s.is_some() {
                    forget_below(seen, path);
                }
                let id = remote.folder(parent(ids)?, name_of(path), Some(ln.mtime).filter(|t| *t > 0)).await?;
                ids.insert(path.into(), id);
                if pair.virt {
                    let f = full.clone();
                    let _ = blocking(move || cloud::mark_in_sync(&f, id)).await;
                }
                seen.insert(path.into(), Seen { id, folder: true, size: 0, r: 0, l: 0, c: None });
            } else {
                if now - ln.mtime < SETTLE_SECS {
                    return Ok(Step::Done);
                }
                if ln.size > LARGEST {
                    note(path, "skipped");
                    return Ok(Step::Done);
                }
                let new = send_up(remote, pair, &full, path, parent(ids)?, ln, None, pass).await?;
                note_sized(path, "upload", Some(ln.size));
                seen.insert(path.into(), new);
            }
        }
        (None, Some(rn)) => {
            // Not in the tree, but there after all: another spelling of a
            // name, a link (what is behind it isn't synced), something new
            // since the pass began. Neither written over nor taken for
            // deleted.
            match std::fs::symlink_metadata(&full) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(io(e)),
                Ok(_) => return Ok(Step::Occupied),
            }
            let deleted = match &s {
                None => false,
                // Made anew under the same name since: not the one that was
                // deleted here.
                Some(s) if rn.folder => s.folder && s.id == rn.id && !changed_below(path, r, seen, remote_changed),
                Some(s) => !remote_changed(rn, s),
            };
            if deleted && pass.hold_here {
                return Ok(Step::Done);
            }
            if deleted {
                pass.mark.still_there()?;
                // Deleted on the computer: into the drive's recycle bin.
                match remote.delete_seen(rn.id, pass.newest).await {
                    Ok(()) => {}
                    // Another computer backs up a profile folder into it: it
                    // comes back here instead of being emptied file by file.
                    Err(e) if rn.folder && e.contains("profile folder") => {
                        seen.remove(path);
                        forget_below(seen, path);
                        return Ok(Step::Left);
                    }
                    Err(e) => return Err(e),
                }
                note(path, "delete-remote");
                seen.remove(path);
                return Ok(if rn.folder { Step::Deleted } else { Step::Done });
            }
            if rn.folder {
                // Deleted here while something in it changed there: all of it
                // comes back, not only that.
                if s.is_some() {
                    forget_below(seen, path);
                }
                if pair.virt {
                    let (dir, name, id, date) = (full.parent().unwrap_or(&pair.local).to_path_buf(), name_of(path).to_string(), rn.id, rn.updated);
                    blocking(move || cloud::create_folder(&dir, &name, id, date)).await?;
                } else {
                    std::fs::create_dir_all(&full).map_err(io)?;
                }
                pass.dates.made(path);
                seen.insert(path.into(), Seen { id: rn.id, folder: true, size: 0, r: 0, l: 0, c: None });
            } else if let Some(new) = bring_down(remote, pair, &full, rn, None).await? {
                if !pair.virt {
                    note_sized(path, "download", Some(rn.size));
                }
                pass.dates.touch(path, rn.updated);
                seen.insert(path.into(), new);
            }
        }
        (None, None) => {
            seen.remove(path);
        }
        // A folder on one side, a file of the same name on the other.
        (Some(_), Some(_)) => return Ok(Step::Occupied),
    }
    Ok(Step::Done)
}

/// Forgets what was seen in `folder`.
fn forget_below(seen: &mut HashMap<String, Seen>, folder: &str) {
    let inside = format!("{folder}/");
    seen.retain(|p, _| !p.starts_with(&inside));
}

/// A folder that was deleted in the drive, on a disk without a recycle bin:
/// the files the pass knew go, and the folders that are empty then. What
/// came since, or isn't synced, stays.
fn remove_known(root: &Path, folder: &str, l: &BTreeMap<String, LocalNode>) -> std::io::Result<()> {
    let prefix = format!("{folder}/");
    let mut folders = vec![folder];
    for (p, n) in l.range(prefix.clone()..).take_while(|(p, _)| p.starts_with(&prefix)) {
        if n.folder {
            folders.push(p);
        } else if as_found(&root.join(p), Some(n)) {
            std::fs::remove_file(root.join(p))?;
        }
    }
    for p in folders.iter().rev() {
        let p = root.join(p);
        if moves::only_traces(&p) {
            moves::drop_traces(&p);
        }
    }
    Ok(())
}

/// Takes the folder `name` off this computer, whose files are in the drive
/// (`known`: [`all_uploaded`]). What isn't synced, or came this moment, is
/// nowhere else: that goes into the recycle bin, or stays.
fn take_off(root: &Path, name: &str, known: &BTreeMap<String, LocalNode>) -> CmdResult<()> {
    remove_known(root, name, known).map_err(|e| e.to_string())?;
    let rest = root.join(name);
    if rest.exists()
        && let Err(e) = trash::delete(&rest)
    {
        tracing::warn!(error = %e, folder = name, "files that aren't synced stay here");
    }
    Ok(())
}

/// A file changed on both sides: the local version is renamed (computer
/// name added) and uploaded too, the drive's version takes its place.
#[allow(clippy::too_many_arguments)]
async fn keep_both(remote: &Remote<'_>, pair: &Pair, path: &str, full: &Path, ln: &LocalNode, rn: &RemoteNode, parent: Option<i64>, l: &BTreeMap<String, LocalNode>, r: &BTreeMap<String, RemoteNode>, seen: &mut HashMap<String, Seen>, pass: &mut Pass) -> CmdResult<()> {
    let folder = parent_of(path).unwrap_or_default();
    // Not over the copy of an earlier conflict.
    let computer = computer_name();
    let free = |name: &String| {
        let there = join(folder, name);
        !l.contains_key(&there) && !r.contains_key(&there) && as_found(&full.with_file_name(name), None)
    };
    let other = std::iter::once(conflict_name(name_of(path), &computer)).chain((2..1000).map(|n| conflict_name(name_of(path), &format!("{computer} {n}")))).find(free).ok_or("no free name for the copy")?;
    let moved = full.with_file_name(&other);
    std::fs::rename(full, &moved).map_err(|e| e.to_string())?;
    pass.dates.touch(path, ln.mtime);
    if ln.size <= LARGEST {
        let other = join(folder, &other);
        let new = send_up(remote, pair, &moved, &other, parent, ln, None, pass).await?;
        seen.insert(other, new);
    }
    if let Some(new) = bring_down(remote, pair, full, rn, None).await? {
        note_sized(path, "conflict", Some(rn.size));
        seen.insert(path.into(), new);
    }
    Ok(())
}

/// The personal drive of the account.
async fn personal_drive(req: &Request<'_>) -> CmdResult<i64> {
    let drives = req.json("GET", "/cloud/drives", "", None).await?;
    drives["drives"].as_array().and_then(|d| d.iter().find(|x| x["kind"].as_str() == Some("personal"))).and_then(|d| d["id"].as_i64()).ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto hat keinen persönlichen Speicher."))
}

/// One pass over every pair of the configuration.
async fn sync_all(dir: &Path) -> CmdResult<usize> {
    let _turn = guard::turn().await;
    PROBLEMS.lock().unwrap().clear();
    NEWER.lock().unwrap().clear();
    let state = dir.to_path_buf();
    let result = match blocking(move || moves::run(&state)).await {
        Ok(()) => sync_all_pairs(dir).await,
        Err(e) => Err(e),
    };
    let problems = std::mem::take(&mut *PROBLEMS.lock().unwrap());
    let mut newer = std::mem::take(&mut *NEWER.lock().unwrap());
    if result.as_ref().is_err_and(|e| e == guard::HALTED) {
        // Not all of it was looked at.
        return result;
    }
    {
        // Answered while the pass ran: for the next one.
        let mut answers = ANSWERS.lock().unwrap();
        if result.is_ok() {
            answers.retain(|path, _| newer.iter().any(|n| n.path == *path));
        }
        newer.retain(|n| !answers.contains_key(&n.path));
    }
    let n = newer.len();
    let mut asked = false;
    set_status(|s| {
        s.passed(problems);
        asked = !s.newer.is_empty();
        s.newer = newer;
    });
    if n > 0
        && !asked
        && let Some(app) = app()
    {
        use ondura_i18n::tr;
        let text = if n == 1 { tr!("1 Datei auf diesem Computer ist neuer als im Ondura Drive. Bis Sie entscheiden, bleiben beide, wie sie sind.") } else { tr!("{0} Dateien auf diesem Computer sind neuer als im Ondura Drive. Bis Sie entscheiden, bleiben beide, wie sie sind.", n) };
        crate::notify::show(&app, &tr!("Welche Dateien möchten Sie behalten?"), &text, crate::notify::Target::App("drive"));
    }
    result
}

async fn sync_all_pairs(dir: &Path) -> CmdResult<usize> {
    let c = config();
    let Some(key) = c.account.clone().filter(|_| !c.paused) else { return Err(guard::HALTED.into()) };
    let (account, password) = request(&key)?;
    let req = Request { account: &account, password };
    let drive = personal_drive(&req).await?;
    let remote = Remote { req, drive };
    let list = pairs(&c);
    // The Ondura folder leaves out the folders that are synced elsewhere and
    // those kept online only.
    let skip: HashSet<String> = list.iter().filter(|p| p.drive.is_none()).filter_map(|p| p.remote.clone()).chain(c.excluded.iter().filter(|n| !list[0].kept.iter().any(|(_, k)| k == *n)).cloned()).chain(c.shortcuts.iter().map(|s| safe_name(&s.name))).collect();
    let mut files = 0;
    let mut error = None;
    for pair in &list {
        let result = match pair.drive {
            Some(lib) => {
                let other = Remote { req: Request { account: &account, password: remote.req.password.clone() }, drive: lib };
                sync_pair(&other, pair, &HashSet::new(), dir).await.map_err(|e| format!("{}: {e}", name_of(&pair.local.to_string_lossy())))
            }
            None => {
                let s = if pair.remote.is_none() { skip.clone() } else { HashSet::new() };
                sync_pair(&remote, pair, &s, dir).await
            }
        };
        match result {
            Ok(n) => {
                files += n;
                if pair.remote.is_some() {
                    let (dir, c, pair) = (dir.to_path_buf(), c.clone(), pair.clone());
                    blocking(move || {
                        moves::tidy(&dir, &c, &pair);
                        Ok(())
                    })
                    .await?;
                }
            }
            Err(_) if guard::halting() => return Err(guard::HALTED.into()),
            Err(e) => error = error.or(Some(e)),
        }
    }
    // Storage in use, now and then.
    static LAST: Mutex<i64> = Mutex::new(0);
    let due = {
        let mut last = LAST.lock().unwrap();
        let due = now() - *last > 300;
        if due {
            *last = now();
        }
        due
    };
    if due && let Ok(v) = remote.req.json("GET", "/storage", "", None).await {
        let (used, quota) = (v["files"].as_u64(), v["quota"].as_u64());
        set_status(|s| (s.used, s.quota) = (used, quota));
        if let (Some(u), Some(q)) = (used, quota) {
            warn_quota(u, q);
        }
    }
    error.map_or(Ok(files), Err)
}

/// "Your storage is almost full" at 90 % (once a day).
fn warn_quota(used: u64, quota: u64) {
    const KEY: &str = "drive.quota_warned";
    if quota == 0 || used * 10 < quota * 9 {
        return;
    }
    let Some(h) = HUB.get() else { return };
    let last: i64 = h.store.setting(KEY).ok().flatten().and_then(|v| v.parse().ok()).unwrap_or(0);
    if now() - last < 86_400 {
        return;
    }
    let _ = h.store.set_setting(KEY, &now().to_string());
    if let Some(app) = h.app.lock().unwrap().clone() {
        use ondura_i18n::tr;
        let pct = (used * 100 / quota).min(100);
        let (title, body) = if used >= quota {
            (tr!("Ihr Ondura Drive ist voll"), tr!("Neue und geänderte Dateien werden nicht mehr hochgeladen. Löschen Sie Dateien oder leeren Sie den Papierkorb."))
        } else {
            (tr!("Ihr Ondura Drive ist fast voll"), tr!("{0} % des Speichers sind belegt.", pct))
        };
        crate::notify::show(&app, &title, &body, crate::notify::Target::App("drive"));
    }
}

/// The account's notices as system notifications, from the tray process
/// only (the app windows show them in their bell).
fn watch_notices() {
    tauri::async_runtime::spawn(async {
        loop {
            if let Err(e) = check_notices().await {
                tracing::debug!(error = %e, "could not check the notices");
            }
            tokio::time::sleep(Duration::from_secs(120)).await;
        }
    });
}

async fn check_notices() -> CmdResult<()> {
    const KEY: &str = "drive.notice_seen";
    let c = config();
    let (Some(key), true) = (c.account.clone(), c.notices) else { return Ok(()) };
    let Some(h) = HUB.get() else { return Ok(()) };
    let (account, password) = request(&key)?;
    let req = Request { account: &account, password };
    let v = req.json("GET", "/activity", "", None).await?;
    let items = v["items"].as_array().cloned().unwrap_or_default();
    let top = items.iter().filter_map(|i| i["id"].as_i64()).max().unwrap_or(0);
    let seen: Option<i64> = h.store.setting(KEY).ok().flatten().and_then(|v| v.parse().ok());
    if seen.is_none_or(|s| top > s) {
        let _ = h.store.set_setting(KEY, &top.to_string());
    }
    // The first look only remembers where the list stands.
    let Some(seen) = seen else { return Ok(()) };
    let new: Vec<&Value> = items.iter().filter(|i| i["id"].as_i64().is_some_and(|id| id > seen) && !i["read"].as_bool().unwrap_or(false) && i["kind"].as_str() != Some("chat_mention")).collect();
    let Some(app) = h.app.lock().unwrap().clone() else { return Ok(()) };
    if new.len() > 3 {
        use ondura_i18n::tr;
        crate::notify::show(&app, "Ondura", &tr!("{0} neue Benachrichtigungen", new.len()), crate::notify::Target::App("mail"));
        return Ok(());
    }
    for n in new.into_iter().rev() {
        let s = |k: &str| n[k].as_str().unwrap_or_default().to_string();
        let link = s("link");
        let target = match notice_file(&link) {
            Some(item) => notice_document(&req, &key, item).await.unwrap_or(crate::notify::Target::App(notice_app(&link))),
            None => crate::notify::Target::App(notice_app(&link)),
        };
        crate::notify::show(&app, &notice_text(&s("kind"), &s("actor"), &s("subject")), &s("detail"), target);
    }
    Ok(())
}

/// One line for a notice, by kind (as the bell in the apps writes it).
fn notice_text(kind: &str, actor: &str, subject: &str) -> String {
    use ondura_i18n::tr;
    match kind {
        "mention" | "chat_mention" => tr!("{0} hat Sie in „{1}“ erwähnt", actor, subject),
        "doc_shared" => tr!("{0} hat „{1}“ mit Ihnen geteilt", actor, subject),
        "notebook_shared" => tr!("{0} hat das Notizbuch „{1}“ mit Ihnen geteilt", actor, subject),
        "folder_access" => tr!("{0} hat Ihnen Zugriff auf „{1}“ gegeben", actor, subject),
        "library_member" => tr!("{0} hat Sie zur Bibliothek „{1}“ hinzugefügt", actor, subject),
        "site_member" => tr!("{0} hat Sie zur Website „{1}“ hinzugefügt", actor, subject),
        "calendar_shared" => tr!("{0} hat den Kalender „{1}“ mit Ihnen geteilt", actor, subject),
        "approval_requested" => tr!("{0} bittet um Freigabe von „{1}“", actor, subject),
        "approved" => tr!("{0} hat „{1}“ freigegeben", actor, subject),
        "rejected" => tr!("{0} hat „{1}“ abgelehnt", actor, subject),
        "task_assigned" | "plan_assigned" => tr!("{0} hat Ihnen „{1}“ zugewiesen", actor, subject),
        "task_completed" => tr!("{0} hat „{1}“ erledigt", actor, subject),
        "plan_comment" | "list_comment" => tr!("{0} hat „{1}“ kommentiert", actor, subject),
        "room_request" => tr!("{0} möchte den Raum „{1}“ buchen", actor, subject),
        "call_missed" => tr!("Verpasster Anruf von {0}", actor),
        "send_failed" => tr!("„{0}“ konnte nicht gesendet werden", subject),
        _ if actor.is_empty() => subject.to_string(),
        _ => format!("{actor}: {subject}"),
    }
}

/// The file of a notice's link `/files#open=<item>` (mentions in Office comments).
fn notice_file(link: &str) -> Option<i64> {
    link.strip_prefix("/files#open=")?.split(['&', '#']).next()?.parse().ok()
}

/// A file of the server opened in its office app.
async fn notice_document(req: &Request<'_>, key: &str, item: i64) -> Option<crate::notify::Target> {
    let v = req.json("GET", "/cloud/office/item", &query(&[("item", item.to_string())]), None).await.ok()?;
    let name = v["name"].as_str()?.to_string();
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let app = match ext.as_str() {
        "docx" | "odt" => "text",
        "xlsx" | "xlsm" | "ods" => "sheets",
        "pptx" | "odp" => "slides",
        "pdf" => "pdf",
        _ => return None,
    };
    let parent = v["parent"].as_i64().map(|p| p.to_string()).unwrap_or_default();
    let it = ondura_mail_graph::drive::DriveItem { id: format!("{item}@{parent}"), drive_id: v["drive"].as_i64()?.to_string(), name, folder: false, size: 0, modified: None, modified_by: None, web_url: None, child_count: None };
    Some(crate::notify::Target::Document { app, path: crate::cloud::path_of(key, &it) })
}

/// The app of the suite that shows a notice's link.
fn notice_app(link: &str) -> &'static str {
    let first = link.trim_start_matches('/').split(['/', '#', '?']).next().unwrap_or_default();
    match first {
        "meet" | "chat" => "meet",
        // `sharepoint`: the address of Sites before Ondura Server 1.0.112.
        "sites" | "sharepoint" | "files" => "sites",
        "notes" => "notes",
        "tasks" if link.contains("#plan=") => "planner",
        "calendar" => "calendar",
        "contacts" => "contacts",
        "tasks" => "tasks",
        _ => "mail",
    }
}

/// Folders at the top of the drive (for "Choose folders").
#[tauri::command]
pub async fn drive_folders() -> CmdResult<Vec<String>> {
    let key = config().account.ok_or("not signed in")?;
    let (account, password) = request(&key)?;
    let req = Request { account: &account, password };
    let drive = personal_drive(&req).await?;
    let remote = Remote { req, drive };
    let mut names: Vec<String> = remote.items(None).await?.iter().filter(|i| i["kind"].as_str() == Some("folder")).filter_map(|i| i["name"].as_str().map(str::to_string)).filter(|n| !ignored(n) && crate::names::fits_drive(n)).collect();
    names.sort_by_key(|n| n.to_lowercase());
    Ok(names)
}

/// Fails when a file in the folder `name` of `root` has changes that are not
/// on the server yet (`prefix`: the folder in `seen`).
fn all_uploaded(seen: &HashMap<String, Seen>, prefix: &str, root: &Path, name: &str) -> CmdResult<BTreeMap<String, LocalNode>> {
    if crate::names::leads_out(name) {
        return Err("not a folder".into());
    }
    let mut unfit = Vec::new();
    let l = walk_local(&root.join(name), &mut unfit);
    let new = l.iter().any(|(rel, n)| !n.folder && seen.get(&join(prefix, rel)).is_none_or(|s| local_changed(n, s)));
    if new || !unfit.is_empty() {
        return Err(ondura_i18n::tr!("Im Ordner „{0}“ gibt es Änderungen, die noch nicht hochgeladen sind. Bitte zuerst synchronisieren.", name));
    }
    Ok(l.into_iter().map(|(rel, n)| (join(name, &rel), n)).collect())
}

/// A folder that is to stay online only: its local copy goes, unless
/// something in it hasn't been uploaded yet.
fn drop_local_folder(dir: &Path, root: &Path, name: &str) -> CmdResult<()> {
    let local = root.join(name);
    if !local.exists() {
        return Ok(());
    }
    let pair = Pair { id: "root".into(), drive: None, base: None, local: root.to_path_buf(), remote: None, virt: false, kept: Vec::new() };
    let mut seen = load_state(dir, &pair);
    let known = all_uploaded(&seen, name, root, name)?;
    let prefix = format!("{name}/");
    // Forgotten first: cut off in between, the folder would look deleted.
    seen.retain(|p, _| p != name && !p.starts_with(&prefix));
    save_state(dir, &pair, &seen);
    take_off(root, name, &known)
}

/// Downloads a file opened while only in the cloud (Windows callback thread).
fn fetch_on_demand(file: &cloud::Wanted, sink: &mut dyn FnMut(&[u8]) -> CmdResult<()>) -> CmdResult<()> {
    let c = config();
    let key = c.account.clone().ok_or("not signed in")?;
    let id = file.id;
    let (root, path) = transfers::place(&c, &file.path).unwrap_or_else(|| (PathBuf::new(), file.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    let running = transfers::Running::start("download", &path, &root.join(&path), file.size);
    let progress = running.progress();
    let done = tauri::async_runtime::block_on(async move {
        let (account, password) = request(&key)?;
        let req = Request { account: &account, password };
        let mut sink = |chunk: &[u8]| {
            progress(chunk.len() as u64);
            sink(chunk)
        };
        req.download_to(&format!("/cloud/download/{id}"), "", &mut sink).await.map(|_| ())
    });
    match &done {
        Ok(()) => note_sized(&path, "download", Some(file.size)),
        Err(_) => {
            // It may have changed in the drive: a pass brings its new size.
            if let Ok(h) = hub() {
                h.wake.notify_one();
            }
        }
    }
    done
}

/// Sets up the system integration for the configuration: the sync root
/// (Windows), sidebar entry and context menu.
fn integrate(c: &Config) {
    let root = root_of(c);
    let libs = libraries_root(c);
    match &c.account {
        Some(_) => {
            register_roots(c);
            cloud::context_menu(&[&root, &libs], true);
            cloud::sidebar(&root, true);
            if root.is_dir() {
                cloud::folder_icon(&root, true);
            }
            for (id, _) in profile_names() {
                if profile_on(c, id) && moved_into_root(c, id) && let Some(folder) = cloud::known_folder(id).filter(|f| f.is_dir()) {
                    moves::show_large(id, &folder);
                }
            }
        }
        None => {
            cloud::context_menu(&[&root, &libs], false);
            cloud::sidebar(&root, false);
            cloud::folder_icon(&root, false);
        }
    }
}

/// Makes the Ondura folder and those of the libraries, and sync roots of
/// them (Windows).
fn register_roots(c: &Config) {
    let Some(key) = &c.account else { return };
    let dir = state_dir().unwrap_or_default();
    let email = crate::ondura_account::account(key).map(|a| a.email).unwrap_or_default();
    let mut roots = vec![(root_of(c), "root".to_string(), key.clone(), format!("Ondura - {email}"))];
    // Each synced library is a sync root of its own.
    roots.extend(c.libraries.iter().map(|l| (libraries_root(c).join(safe_name(&l.name)), format!("lib-{}", l.drive), library_root_key(key, l.drive), format!("Ondura - {}", l.name))));
    for (path, id, key, name) in roots {
        // Not on a disk that isn't there.
        let made = guard::make_folder(&path, guard::known(&dir, &id));
        let done = made.and_then(|()| if virtualized(c) { cloud::register(&path, &key, &name, Arc::new(fetch_on_demand)) } else { Ok(()) });
        if let Err(e) = done {
            tracing::warn!(error = %e, folder = %path.display(), "could not set up a folder of the Ondura Drive");
        }
    }
}

/// The part of a library's sync root id after the account.
fn library_root_key(key: &str, drive: i64) -> String {
    format!("{key}-lib{drive}")
}

/// "Always keep on this device" / "Free up space" in the Explorer take
/// effect within seconds, not only with the next pass. Windows reports them
/// as a change of the file ([`watch_local`]), so the folders are only looked
/// through after one.
fn watch_pins() {
    std::thread::spawn(|| {
        let mut pins = transfers::Pins::default();
        loop {
            let c = config();
            if c.account.is_none() || c.paused || !virtualized(&c) {
                pins.stop();
            } else if pins.look(pairs(&c).into_iter().filter(|p| p.virt).map(|p| p.local).collect()) {
                continue;
            }
            std::thread::sleep(Duration::from_secs(4));
        }
    });
}

/// The folders synced right now.
fn watched_folders() -> Vec<PathBuf> {
    let c = config();
    if c.account.is_none() || c.paused {
        return Vec::new();
    }
    pairs(&c).into_iter().map(|p| p.local).collect()
}

/// Local changes start a pass (after a short quiet time).
fn watch_local(hub: Arc<Hub>) {
    use ::notify::{RecursiveMode, Watcher};
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<::notify::Result<::notify::Event>>();
        let mut watcher = match ::notify::recommended_watcher(tx) {
            Ok(w) => w,
            Err(e) => {
                tracing::warn!(error = %e, "no file system notifications; Ondura Drive syncs every few minutes");
                transfers::UNWATCHED.store(true, Ordering::Relaxed);
                return;
            }
        };
        let mut watching: Vec<PathBuf> = Vec::new();
        let mut renewed = 0;
        // The last change no pass was started for yet.
        let mut changed: Option<std::time::Instant> = None;
        loop {
            // The synced folders change with the configuration. Those that
            // are missing are for the pass: it knows whether they were here.
            let mut want = watched_folders();
            want.retain(|p| p.is_dir());
            // Another folder at the same place isn't the one watched.
            let made = guard::RENEWED.load(Ordering::Relaxed);
            if want != watching || made != renewed {
                for p in &watching {
                    let _ = watcher.unwatch(p);
                }
                let mut unwatched = false;
                for p in &want {
                    if let Err(e) = watcher.watch(p, RecursiveMode::Recursive) {
                        tracing::warn!(error = %e, path = %p.display(), "can't watch folder");
                        unwatched = true;
                    }
                }
                transfers::UNWATCHED.store(unwatched, Ordering::Relaxed);
                // What changed before they were watched.
                transfers::CHANGED.store(true, Ordering::Relaxed);
                // One that went, or is back.
                if want != watching {
                    hub.wake.notify_one();
                }
                (watching, renewed) = (want, made);
            }
            match rx.recv_timeout(changed.map_or(Duration::from_secs(2), |t| QUIET.saturating_sub(t.elapsed()))) {
                // With all that came meanwhile: a folder copied here reports
                // thousands.
                Ok(first) => {
                    for event in std::iter::once(first).chain(rx.try_iter().take(10_000)).flatten() {
                        // Our own partial downloads and Office's lock files don't count.
                        // Too much at once to tell: anything may have changed.
                        let relevant = event.need_rescan() || event.paths.iter().any(|p| p.file_name().is_some_and(|n| !ignored(&n.to_string_lossy())));
                        if relevant && !matches!(event.kind, ::notify::EventKind::Access(_)) {
                            transfers::CHANGED.store(true, Ordering::Relaxed);
                            changed = Some(std::time::Instant::now());
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return,
            }
            if changed.is_some_and(|t| t.elapsed() >= QUIET) {
                changed = None;
                hub.wake.notify_one();
            }
        }
    });
}

/// Changes in the drive (by the web app, another computer, the office
/// apps) start a pass: the server answers the long poll when they happen.
fn watch_remote(hub: Arc<Hub>) {
    tauri::async_runtime::spawn(async move {
        // The account and drives waited for, and their last change numbers.
        let mut known: Option<(String, Vec<i64>, BTreeMap<i64, u64>)> = None;
        loop {
            let c = config();
            let Some(key) = c.account.clone().filter(|_| !c.paused) else {
                known = None;
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            };
            let asked = std::time::Instant::now();
            let result = async {
                let (account, password) = request(&key)?;
                let req = Request { account: &account, password };
                let mut drives = vec![personal_drive(&req).await?];
                drives.extend(c.libraries.iter().map(|l| l.drive));
                let k = known.as_ref().filter(|(k, d, _)| *k == key && *d == drives).map(|(_, _, s)| s.clone()).unwrap_or_default();
                let seq = wait_drives(&req, &drives, &k).await?;
                Ok::<_, String>((drives, seq))
            }
            .await;
            match result {
                Ok((drives, Some(seq))) => {
                    let first = known.as_ref().is_none_or(|(k, d, _)| *k != key || *d != drives);
                    let changed = known.as_ref().is_some_and(|(_, _, s)| *s != seq);
                    if first {
                        // Another account or other drives: no kept tree applies.
                        TREES.lock().unwrap().clear();
                    }
                    *REMOTE_SEQ.lock().unwrap() = seq.clone();
                    known = Some((key, drives, seq));
                    if changed && !first {
                        hub.wake.notify_one();
                    }
                    // The answer normally takes until something changes: a
                    // server that has one at once isn't asked without end.
                    if !first && asked.elapsed() < Duration::from_secs(1) {
                        tokio::time::sleep(Duration::from_secs(if changed { 1 } else { 10 })).await;
                    }
                }
                // An older server: the timer has to do.
                Ok((_, None)) => tokio::time::sleep(Duration::from_secs(300)).await,
                Err(e) => {
                    // Changes may go unreported now: read the trees afresh.
                    REMOTE_SEQ.lock().unwrap().clear();
                    tracing::debug!(error = %e, "waiting for drive changes failed");
                    tokio::time::sleep(Duration::from_secs(30)).await;
                }
            }
        }
    });
}

/// Starts the sync loop of this process (Ondura Drive).
const SNAPSHOT_KEY: &str = "drive.snapshot";

/// What the window shows of the last pass, kept for the next start: it
/// shows at once instead of only after the first pass.
#[derive(Serialize, Deserialize, Default)]
struct Snapshot {
    last_sync: Option<i64>,
    files: usize,
    used: Option<u64>,
    quota: Option<u64>,
    activity: Vec<(String, String, i64)>,
    /// Sizes of the activity entries, by position. A separate field, so
    /// snapshots written before sizes were shown still load (no sizes).
    #[serde(default)]
    sizes: Vec<Option<u64>>,
}

fn save_snapshot(store: &Store, s: &Status) {
    let snap = Snapshot { last_sync: s.last_sync, files: s.files, used: s.used, quota: s.quota, activity: s.activity.iter().map(|a| (a.path.clone(), a.kind.to_string(), a.at)).collect(), sizes: s.activity.iter().map(|a| a.size).collect() };
    let _ = store.set_setting(SNAPSHOT_KEY, &serde_json::to_string(&snap).unwrap_or_default());
}

fn load_snapshot(store: &Store) -> Status {
    let snap: Snapshot = store.setting(SNAPSHOT_KEY).ok().flatten().and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let kind = |k: &str| -> &'static str {
        match k {
            "upload" => "upload",
            "download" => "download",
            "delete-local" => "delete-local",
            "delete-remote" => "delete-remote",
            "conflict" => "conflict",
            "skipped" => "skipped",
            _ => "error",
        }
    };
    Status {
        state: "off",
        last_sync: snap.last_sync,
        files: snap.files,
        used: snap.used,
        quota: snap.quota,
        activity: snap.activity.into_iter().enumerate().map(|(i, (path, k, at))| Activity { path, kind: kind(&k), at, size: snap.sizes.get(i).copied().flatten() }).collect(),
        ..Default::default()
    }
}

/// Until the next pass after `failed` ones in a row that couldn't sync
/// everything: soon at first (a connection that broke off), then as usual.
fn next_pass(failed: u32) -> Duration {
    match failed {
        0 => INTERVAL,
        n => Duration::from_secs(10 * 3u64.pow((n - 1).min(4))).min(INTERVAL),
    }
}

pub fn start(app: AppHandle, store: Arc<Store>, data_dir: PathBuf) {
    let status = load_snapshot(&store);
    let hub = Arc::new(Hub { store, dir: data_dir.join("drive"), status: Mutex::new(status), wake: Notify::new(), app: Mutex::new(Some(app)) });
    if HUB.set(Arc::clone(&hub)).is_err() {
        return;
    }
    let mut c = config();
    if keep_legacy_root(&mut c)
        && let Err(e) = save_config(&c)
    {
        tracing::warn!(error = %e, "could not keep the Ondura folder of an earlier release");
    }
    transfers::keep_telling(Arc::clone(&hub));
    guard::show_held();
    integrate(&config());
    watch_pins();
    watch_local(Arc::clone(&hub));
    watch_remote(Arc::clone(&hub));
    watch_notices();
    tauri::async_runtime::spawn(async move {
        let mut failed = 0;
        loop {
            let failed_before = std::mem::take(&mut failed);
            let c = config();
            let folders: Vec<(String, String)> = pairs(&c)
                .iter()
                .map(|p| {
                    let name = match (&p.remote, p.drive) {
                        (Some(r), _) => r.clone(),
                        (None, Some(_)) => p.local.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                        (None, None) => "Ondura".into(),
                    };
                    (name, p.local.to_string_lossy().into_owned())
                })
                .collect();
            if c.account.is_none() || crate::ondura_account::account(c.account.as_deref().unwrap_or_default()).is_err() {
                set_status(|s| {
                    s.state = "off";
                    s.folders = folders.clone();
                });
            } else if c.paused && c.paused_until.is_some_and(|t| now() >= t) {
                // The pause is over. Not over a change made this moment.
                let _turn = guard::turn().await;
                let c = config();
                if c.paused && c.paused_until.is_some_and(|t| now() >= t) {
                    let _ = save_config(&Config { paused: false, paused_until: None, ..c });
                }
                continue;
            } else if c.paused {
                set_status(|s| {
                    s.state = "paused";
                    s.metered = false;
                    s.folders = folders.clone();
                });
            } else if c.pause_metered && cloud::metered() {
                set_status(|s| {
                    s.state = "paused";
                    s.metered = true;
                    s.folders = folders.clone();
                });
            } else {
                // After a pass before (also before this start), a pass is a
                // check until it finds something to transfer.
                set_status(|s| {
                    s.state = if s.last_sync.is_some() { "checking" } else { "syncing" };
                    s.metered = false;
                    s.folders = folders.clone();
                });
                match sync_all(&hub.dir).await {
                    Ok(n) => {
                        set_status(|s| {
                            s.state = "idle";
                            s.error = None;
                            s.last_sync = Some(now());
                            s.files = n;
                        });
                        save_snapshot(&hub.store, &hub.status.lock().unwrap());
                    }
                    // Stopped for a change of the settings: once more with those.
                    Err(e) if e == guard::HALTED => continue,
                    Err(e) => {
                        failed = failed_before + 1;
                        set_status(|s| {
                            s.state = "error";
                            s.error = Some(e.clone());
                        });
                    }
                }
                // Profile folders that had to wait for this pass.
                let dir = hub.dir.clone();
                if failed == 0 && tokio::task::spawn_blocking(move || moves::waiting(&dir)).await.unwrap_or(false) {
                    continue;
                }
            }
            let _ = tokio::time::timeout(next_pass(failed), hub.wake.notified()).await;
        }
    });
}

// -------------------------------------------------------- autostart --

/// Starts Ondura Drive at sign-in (`--background`: without a window).
fn set_autostart(on: bool) -> CmdResult<()> {
    set_login_item("drive", "Ondura Drive", on)
}

/// Starts the program of `app` (`drive`, `meet`) at sign-in with
/// `--background`, named `name` in the system's list of such programs.
pub(crate) fn set_login_item(app: &str, name: &str, on: bool) -> CmdResult<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        // The Store package can't register itself in the Run key.
        if crate::package::is_packaged() {
            return Ok(());
        }
        let program = Some(exe.with_file_name(format!("ondura-{app}.exe"))).filter(|p| p.exists()).unwrap_or_else(|| exe.clone());
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let status = if on {
            cloud::hidden("reg").args(["add", key, "/v", name, "/t", "REG_SZ", "/d", &format!("\"{}\" --app {app} --background", program.display()), "/f"]).status()
        } else {
            cloud::hidden("reg").args(["delete", key, "/v", name, "/f"]).status()
        };
        return status.map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let dir = directories::BaseDirs::new().map(|d| d.config_dir().join("autostart")).ok_or("no config folder")?;
        let file = dir.join(format!("ondura-{app}.desktop"));
        if on {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let program = match std::env::var_os("APPIMAGE") {
                Some(image) => PathBuf::from(image),
                None => Some(exe.with_file_name(format!("ondura-{app}"))).filter(|p| p.exists()).unwrap_or_else(|| exe.clone()),
            };
            let entry = format!("[Desktop Entry]\nType=Application\nName={name}\nExec=\"{}\" --app {app} --background\nIcon=ondura-{app}\nX-GNOME-Autostart-enabled=true\n", program.display());
            std::fs::write(file, entry).map_err(|e| e.to_string())?;
        } else {
            let _ = std::fs::remove_file(file);
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let dir = directories::BaseDirs::new().map(|d| d.home_dir().join("Library/LaunchAgents")).ok_or("no home folder")?;
        let file = dir.join(format!("de.mirranet.ondura.{app}.plist"));
        if on {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>de.mirranet.ondura.{app}</string><key>ProgramArguments</key><array><string>{}</string><string>--app</string><string>{app}</string><string>--background</string></array><key>RunAtLoad</key><true/></dict></plist>\n",
                exe.display()
            );
            std::fs::write(file, plist).map_err(|e| e.to_string())?;
        } else {
            let _ = std::fs::remove_file(file);
        }
        return Ok(());
    }
    #[allow(unreachable_code)]
    {
        let _ = (app, name, on, exe);
        Ok(())
    }
}

// ---------------------------------------------- Explorer context menu --

/// The drive item of a path in the Ondura folder (from the last pass).
/// The synced item behind a local path, whether it is a folder, and the
/// library it is in (`None`: the personal drive).
fn item_of(path: &Path) -> CmdResult<(Seen, bool)> {
    item_in(path).map(|(s, f, _)| (s, f))
}

fn item_in(path: &Path) -> CmdResult<(Seen, bool, Option<i64>)> {
    let c = config();
    // The innermost synced folder holding the path (Documents inside the
    // Ondura folder is its own pair on Linux).
    let pair = pairs(&c).into_iter().filter(|p| path.starts_with(&p.local)).max_by_key(|p| p.local.components().count()).ok_or_else(|| ondura_i18n::tr!("Die Datei liegt nicht im Ondura-Ordner."))?;
    let rel = path.strip_prefix(&pair.local).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/");
    let seen = load_state(&state_dir()?, &pair);
    let s = seen.get(&rel).cloned().ok_or_else(|| ondura_i18n::tr!("Die Datei ist noch nicht synchronisiert."))?;
    let folder = s.folder;
    Ok((s, folder, pair.drive))
}

/// "Copy Ondura link" (context menu of the Explorer): a sharing link of
/// the file in the clipboard.
pub async fn share(path: &Path, write: bool) -> CmdResult<String> {
    let key = config().account.ok_or("not signed in")?;
    let (item, _) = item_of(path)?;
    let (account, password) = request(&key)?;
    let req = Request { account: &account, password };
    let v = req.json("POST", "/cloud/link", "", Some(&json!({ "item": item.id, "write": write, "expires_days": 0 }))).await?;
    let token = v["token"].as_str().ok_or("no link")?;
    Ok(format!("{}/mail#s={token}", account.server))
}

/// "View online": the folder of the file in the web app.
pub fn online_url(path: &Path) -> CmdResult<String> {
    let key = config().account.ok_or("not signed in")?;
    let account = crate::ondura_account::account(&key)?;
    let (item, folder, library) = item_in(path)?;
    let folder_id = if folder {
        Some(item.id)
    } else {
        let parent = path.parent().map(|p| p.to_path_buf());
        parent.and_then(|p| item_of(&p).ok()).map(|(s, _)| s.id)
    };
    Ok(match (library, folder_id) {
        (Some(lib), Some(id)) => format!("{}/sites/{lib}/{id}", account.server),
        (Some(lib), None) => format!("{}/sites/{lib}", account.server),
        (None, Some(id)) => format!("{}/files/{id}", account.server),
        (None, None) => format!("{}/files", account.server),
    })
}

/// Starts syncing a site library ("Sync" in Ondura Sites); its local folder.
fn add_library(key: &str, drive: i64, name: &str) -> CmdResult<PathBuf> {
    use ondura_i18n::tr;
    let mut c = config();
    match &c.account {
        None => return Err(tr!("Richten Sie zuerst Ondura Drive ein, dann können Bibliotheken synchronisiert werden.")),
        Some(k) if k != key => return Err(tr!("Ondura Drive synchronisiert ein anderes Ondura-Konto.")),
        _ => {}
    }
    if !c.libraries.iter().any(|l| l.drive == drive) {
        let mut folder = name.trim().to_string();
        // Two libraries can't share a folder.
        let taken = |f: &str| c.libraries.iter().any(|l| safe_name(&l.name).eq_ignore_ascii_case(&safe_name(f)));
        let mut n = 2;
        while taken(&folder) {
            folder = format!("{} ({n})", name.trim());
            n += 1;
        }
        c.libraries.push(SyncedLibrary { drive, name: folder });
        save_config(&c)?;
        integrate(&c);
        hub()?.wake.notify_one();
    }
    let lib = c.libraries.iter().find(|l| l.drive == drive).ok_or("no library")?;
    let path = libraries_root(&c).join(safe_name(&lib.name));
    guard::make_folder(&path, guard::known(&state_dir()?, &format!("lib-{drive}")))?;
    Ok(path)
}

/// "Add shortcut to My files" for a folder shared with the user; its local
/// folder (inside the Ondura folder).
fn add_shortcut(key: &str, drive: i64, folder: i64, name: &str) -> CmdResult<PathBuf> {
    use ondura_i18n::tr;
    let mut c = config();
    match &c.account {
        None => return Err(tr!("Richten Sie zuerst Ondura Drive ein, dann können Bibliotheken synchronisiert werden.")),
        Some(k) if k != key => return Err(tr!("Ondura Drive synchronisiert ein anderes Ondura-Konto.")),
        _ => {}
    }
    let root = root_of(&c);
    if !c.shortcuts.iter().any(|s| s.folder == folder) {
        // Not over a folder of the drive or another shortcut.
        let taken = |f: &str| root.join(safe_name(f)).exists() || c.shortcuts.iter().any(|s| safe_name(&s.name).eq_ignore_ascii_case(&safe_name(f)));
        let mut local = name.trim().to_string();
        let mut n = 2;
        while taken(&local) {
            local = format!("{} ({n})", name.trim());
            n += 1;
        }
        c.shortcuts.push(Shortcut { drive, folder, name: local });
        save_config(&c)?;
        hub()?.wake.notify_one();
    }
    let sc = c.shortcuts.iter().find(|s| s.folder == folder).ok_or("no shortcut")?;
    let path = root.join(safe_name(&sc.name));
    guard::make_folder(&path, guard::known(&state_dir()?, &format!("sc-{folder}")))?;
    Ok(path)
}

/// "Add shortcut to My files" in Ondura Sites: handed to the Ondura Drive process.
#[tauri::command]
pub fn drive_add_shortcut(app: AppHandle, key: String, drive: i64, folder: i64, name: String) -> CmdResult<()> {
    let args = vec!["--add-shortcut".to_string(), folder.to_string(), "--drive".into(), drive.to_string(), "--account".into(), key, name_arg(&name)];
    if crate::windows::process_app() == "drive" {
        let mut all = vec!["ondura".to_string()];
        all.extend(args);
        handle_args(&app, &all);
        return Ok(());
    }
    crate::windows::open_elsewhere("drive", &args).map_err(|e| e.to_string())
}

/// A removed shortcut: its local folder goes (it would otherwise be
/// uploaded into the own drive), unless something in it isn't uploaded.
fn drop_shortcut(dir: &Path, c: &Config, sc: &Shortcut) -> CmdResult<()> {
    let (root, name) = (root_of(c), safe_name(&sc.name));
    let pair = Pair { id: format!("sc-{}", sc.folder), drive: Some(sc.drive), base: Some(sc.folder), local: root.join(&name), remote: None, virt: false, kept: Vec::new() };
    if !pair.local.exists() {
        guard::forget(dir, &pair.id);
        return Ok(());
    }
    let known = all_uploaded(&load_state(dir, &pair), "", &root, &name)?;
    guard::forget(dir, &pair.id);
    take_off(&root, &name, &known)
}

/// A name other people chose, for a command line: in one piece with its
/// option, so that it can't be taken for one.
fn name_arg(name: &str) -> String {
    format!("--name={}", crate::names::shorten(&name.replace(|c: char| c.is_control(), " "), crate::names::LONGEST))
}

/// "Sync" of a site library: handed to the Ondura Drive process.
#[tauri::command]
pub fn drive_sync_library(app: AppHandle, key: String, drive: i64, name: String) -> CmdResult<()> {
    let args = vec!["--sync-library".to_string(), drive.to_string(), "--account".into(), key, name_arg(&name)];
    if crate::windows::process_app() == "drive" {
        let mut all = vec!["ondura".to_string()];
        all.extend(args);
        handle_args(&app, &all);
        return Ok(());
    }
    crate::windows::open_elsewhere("drive", &args).map_err(|e| e.to_string())
}

/// The folders of the synced libraries (for the settings).
fn library_folders(c: &Config) -> Vec<(i64, String, String)> {
    let root = libraries_root(c);
    c.libraries.iter().map(|l| (l.drive, l.name.clone(), root.join(safe_name(&l.name)).to_string_lossy().into_owned())).collect()
}

/// The item behind a file in the Ondura folder, for the version history
/// window of the Explorer's context menu.
#[tauri::command]
pub fn drive_item_of(path: String) -> CmdResult<serde_json::Value> {
    let key = config().account.ok_or("not signed in")?;
    let (item, folder) = item_of(Path::new(&path))?;
    let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(json!({ "key": key, "item": item.id, "name": name, "folder": folder }))
}

/// Handles `--share`, `--online` and `--versions <path>` of the context menu;
/// `true` if the command line was one of these.
pub fn handle_args(app: &AppHandle, args: &[String]) -> bool {
    let find = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
    let name = || args.iter().find_map(|a| a.strip_prefix("--name=")).unwrap_or_default().to_string();
    if let Some(p) = find("--share") {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use ondura_i18n::tr;
            use tauri_plugin_clipboard_manager::ClipboardExt;
            let name = Path::new(&p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            match share(Path::new(&p), false).await {
                Ok(link) => {
                    let _ = app.clipboard().write_text(link);
                    crate::notify::show(&app, &tr!("Link kopiert"), &tr!("Der Link zu „{0}“ ist in der Zwischenablage.", name), crate::notify::Target::App("drive"));
                }
                Err(e) => crate::notify::show(&app, &tr!("Ondura Drive"), &e, crate::notify::Target::App("drive")),
            }
        });
        return true;
    }
    if let Some(folder) = find("--add-shortcut").and_then(|d| d.parse::<i64>().ok()) {
        let (key, name, drive) = (find("--account").unwrap_or_default(), name(), find("--drive").and_then(|d| d.parse::<i64>().ok()).unwrap_or(0));
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use ondura_i18n::tr;
            let (k, n) = (key.clone(), name.clone());
            let turn = guard::halt().await;
            let added = tokio::task::spawn_blocking(move || add_shortcut(&k, drive, folder, &n)).await.unwrap_or_else(|e| Err(e.to_string()));
            drop(turn);
            match added {
                Ok(path) => {
                    crate::notify::show(&app, &tr!("Ondura Drive"), &tr!("„{0}“ ist jetzt im Ondura-Ordner.", name), crate::notify::Target::App("drive"));
                    let _ = drive_open(app.clone(), Some(path.to_string_lossy().into_owned()));
                }
                Err(e) => {
                    crate::notify::show(&app, &tr!("Ondura Drive"), &e, crate::notify::Target::App("drive"));
                    let _ = crate::windows::open_app_window(&app, "drive");
                }
            }
        });
        return true;
    }
    if let Some(drive) = find("--sync-library").and_then(|d| d.parse::<i64>().ok()) {
        let (key, name) = (find("--account").unwrap_or_default(), name());
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use ondura_i18n::tr;
            // Registering the sync root (Windows) blocks: off the async threads.
            let (k, n) = (key.clone(), name.clone());
            let turn = guard::halt().await;
            let added = tokio::task::spawn_blocking(move || add_library(&k, drive, &n)).await.unwrap_or_else(|e| Err(e.to_string()));
            drop(turn);
            match added {
                Ok(path) => {
                    crate::notify::show(&app, &tr!("Ondura Drive"), &tr!("„{0}“ wird jetzt mit diesem Computer synchronisiert.", name), crate::notify::Target::App("drive"));
                    let _ = drive_open(app.clone(), Some(path.to_string_lossy().into_owned()));
                }
                Err(e) => {
                    crate::notify::show(&app, &tr!("Ondura Drive"), &e, crate::notify::Target::App("drive"));
                    let _ = crate::windows::open_app_window(&app, "drive");
                }
            }
        });
        return true;
    }
    if let Some(p) = find("--share-dialog") {
        if let Err(e) = crate::windows::open_drive_share(app, &p) {
            tracing::warn!("share window: {e}");
        }
        return true;
    }
    if let Some(p) = find("--versions") {
        if let Err(e) = crate::windows::open_drive_versions(app, &p) {
            tracing::warn!("versions window: {e}");
        }
        return true;
    }
    if let Some(p) = find("--online") {
        use tauri_plugin_opener::OpenerExt;
        match online_url(Path::new(&p)) {
            Ok(url) => {
                let _ = app.opener().open_url(url, None::<&str>);
            }
            Err(e) => crate::notify::show(app, &ondura_i18n::tr!("Ondura Drive"), &e, crate::notify::Target::App("drive")),
        }
        return true;
    }
    false
}

// ----------------------------------------------------------- commands --

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    config: Config,
    status: Status,
    default_root: String,
    /// Whether Ondura Drive can start itself at sign-in (not the Store package).
    autostart_supported: bool,
    /// Files On-Demand are available (Windows).
    on_demand_supported: bool,
    /// Metered connections are recognised (Windows).
    metered_supported: bool,
    /// Backed-up profile folders move into the Ondura folder (Windows).
    folders_move: bool,
    /// The profile folders of this computer: `(id, name in the drive, local path)`.
    profile: Vec<(String, String, String)>,
    /// Synced site libraries: `(drive, folder name, local path)`.
    libraries: Vec<(i64, String, String)>,
    /// Shortcuts to shared folders: `(folder, name, local path)`.
    shortcuts: Vec<(i64, String, String)>,
}

#[tauri::command]
pub fn drive_info() -> CmdResult<DriveInfo> {
    let status = hub()?.status.lock().unwrap().clone();
    let status = transfers::shown(status);
    let c = config();
    let profile = profile_names().into_iter().zip(profile_paths()).filter_map(|((id, name), p)| p.map(|p| (id.to_string(), c.names.get(id).cloned().unwrap_or(name), p.to_string_lossy().into_owned()))).collect();
    Ok(DriveInfo {
        status,
        default_root: default_root().to_string_lossy().into_owned(),
        autostart_supported: !cfg!(windows) || !crate::package::is_packaged(),
        on_demand_supported: cloud::supported(),
        metered_supported: cfg!(windows),
        folders_move: cloud::folders_move(),
        profile,
        libraries: library_folders(&c),
        shortcuts: c.shortcuts.iter().map(|s| (s.folder, s.name.clone(), root_of(&c).join(safe_name(&s.name)).to_string_lossy().into_owned())).collect(),
        config: c,
    })
}

/// The configuration with the settings of `change` (the names of
/// [`Config`]), all others as they are.
fn with_change(old: &Config, change: serde_json::Map<String, Value>) -> CmdResult<Config> {
    let mut all = serde_json::to_value(old).map_err(|e| e.to_string())?;
    for (name, value) in change {
        match all.get_mut(&name) {
            Some(v) => *v = value,
            None => return Err(format!("no setting \"{name}\"")),
        }
    }
    serde_json::from_value(all).map_err(|e| e.to_string())
}

/// Runs `f`, which refuses while something isn't uploaded: then once more
/// after a pass that uploads it.
async fn once_uploaded(dir: &Path, f: impl Fn() -> CmdResult<()>) -> CmdResult<()> {
    if f().is_ok() {
        return Ok(());
    }
    // Not longer than somebody waits for a button.
    let _ = tokio::time::timeout(Duration::from_secs(60), sync_all_pairs(dir)).await;
    f()
}

/// Changes settings (only those in `change`: the window may show older ones
/// than there are) and starts a pass with them. No pass runs meanwhile. What
/// a setting takes away is forgotten before it goes, so that it never looks
/// deleted; another account or folder starts fresh.
#[tauri::command]
pub async fn drive_configure(change: serde_json::Map<String, Value>) -> CmdResult<()> {
    let h = hub()?;
    let _turn = guard::halt().await;
    let old = self::config();
    let mut config = with_change(&old, change)?;
    for (id, name) in profile_names() {
        if profile_on(&config, id) {
            config.names.entry(id.to_string()).or_insert(name);
        }
    }
    // The folder is always written down while syncing, so a later change
    // of the default can't move it.
    if config.account.is_some() && config.root.is_none() {
        config.root = Some(default_root().to_string_lossy().into_owned());
    }
    let root = root_of(&config);
    let old_root = root_of(&old);
    let moved = old.account != config.account || old_root != root || old.on_demand != config.on_demand;
    // Libraries belong to the account; one no longer synced keeps its folder
    // ("Stop sync") but forgets what was seen.
    if old.account != config.account {
        config.libraries.clear();
        config.shortcuts.clear();
    }
    if moved {
        // What was seen belongs to the old setup.
        guard::forget_all(&h.dir);
    } else {
        // Shortcuts taken away: their folders leave the Ondura folder.
        for sc in old.shortcuts.iter().filter(|s| !config.shortcuts.iter().any(|n| n.folder == s.folder)) {
            once_uploaded(&h.dir, || drop_shortcut(&h.dir, &old, sc)).await?;
        }
        // Folders now kept online only lose their local copy.
        if config.account.is_some() {
            for name in config.excluded.iter().filter(|n| !old.excluded.contains(n)) {
                once_uploaded(&h.dir, || drop_local_folder(&h.dir, &root, name)).await?;
            }
        }
    }
    let gone: Vec<SyncedLibrary> = old.libraries.iter().filter(|l| moved || !config.libraries.iter().any(|n| n.drive == l.drive)).cloned().collect();
    for l in &gone {
        guard::forget(&h.dir, &format!("lib-{}", l.drive));
        if let Some(key) = old.account.clone().filter(|_| virtualized(&old)) {
            let (r, k) = (libraries_root(&old).join(safe_name(&l.name)), library_root_key(&key, l.drive));
            let _ = tokio::task::spawn_blocking(move || cloud::unregister(&r, &k)).await;
        }
    }
    if moved
        && let Some(key) = &old.account
        && virtualized(&old)
    {
        let (r, k) = (old_root.clone(), key.clone());
        let _ = tokio::task::spawn_blocking(move || cloud::unregister(&r, &k)).await;
    }
    for (id, name) in profile_names() {
        if profile_on(&old, id) == profile_on(&config, id) {
            continue;
        }
        // A backup that begins or ends: nothing of an earlier one counts.
        guard::forget(&h.dir, id);
        if profile_on(&config, id) {
            moves::retry(id);
        } else if !moved {
            // Windows: back to where it was.
            let (dir, mut c, name) = (h.dir.clone(), config.clone(), old.names.get(id).cloned().unwrap_or(name));
            config = tokio::task::spawn_blocking(move || moves::stop(&dir, &mut c, id, &name).map(|()| c)).await.map_err(|e| e.to_string())??;
        }
    }
    // A folder that is backed up can't be kept online only.
    let backed_up: Vec<String> = profile_names().into_iter().filter(|(id, _)| profile_on(&config, id)).map(|(id, name)| config.names.get(id).cloned().unwrap_or(name)).collect();
    config.excluded.retain(|n| !backed_up.contains(n));
    // Profile folders no longer backed up from here (or the account signed
    // out or changed): no longer marked as this computer's in the web app.
    if let Some(acc) = old.account.clone() {
        let gone: Vec<String> = profile_names()
            .into_iter()
            .filter(|(id, _)| profile_on(&old, id) && (config.account.as_ref() != Some(&acc) || !profile_on(&config, id)))
            .map(|(id, name)| format!("{id}\t{}", old.names.get(id).cloned().unwrap_or(name)))
            .collect();
        if !gone.is_empty() {
            tauri::async_runtime::spawn(async move { unreport_profile_folders(&acc, gone).await });
        }
    }
    if old.autostart != config.autostart || (old.account.is_none() && config.account.is_some()) {
        set_autostart(config.autostart && config.account.is_some())?;
    }
    if config.account.is_none() {
        let _ = set_autostart(false);
    }
    save_config(&config)?;
    if moved || old.libraries != config.libraries {
        let c = config.clone();
        let _ = tokio::task::spawn_blocking(move || integrate(&c)).await;
    }
    h.wake.notify_one();
    Ok(())
}

#[tauri::command]
pub fn drive_sync_now() -> CmdResult<()> {
    hub()?.wake.notify_one();
    Ok(())
}

/// Opens the Ondura folder (or another synced folder) in the file manager.
#[tauri::command]
pub fn drive_open(app: AppHandle, path: Option<String>) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let p = path.map(PathBuf::from).unwrap_or_else(|| root_of(&config()));
    guard::make_folder(&p, config().account.is_some())?;
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Where a file of the recent activity is. Those from before a profile folder
/// moved into the Ondura folder are named from that folder on.
fn find_synced(c: &Config, path: &str) -> Option<PathBuf> {
    pairs(c).into_iter().map(|p| p.local).chain(profile_paths().into_iter().flatten().filter(|p| moves::inside(p, &root_of(c)))).map(|p| p.join(path)).find(|p| p.exists())
}

/// A file of the recent activity: opened, or shown in its folder.
#[tauri::command]
pub fn drive_open_activity(app: AppHandle, path: String, reveal: bool) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let c = config();
    let full = find_synced(&c, &path).ok_or_else(|| ondura_i18n::tr!("„{0}“ gibt es auf diesem Computer nicht mehr.", name_of(&path)))?;
    // A program or script (of anyone in a shared library) isn't started
    // from the list: it is shown in its folder.
    if reveal || crate::names::runs_code(name_of(&path)) {
        app.opener().reveal_item_in_dir(&full).map_err(|e| e.to_string())
    } else {
        app.opener().open_path(full.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
    }
}

/// "Share" or "Version history" for a file of the recent activity.
// Async: a window created from a synchronous command stays blank on Windows (see commands::open_app).
#[tauri::command]
pub async fn drive_activity_tool(app: AppHandle, path: String, kind: String) -> CmdResult<()> {
    let c = config();
    let full = find_synced(&c, &path).ok_or_else(|| ondura_i18n::tr!("„{0}“ gibt es auf diesem Computer nicht mehr.", name_of(&path)))?;
    let full = full.to_string_lossy().into_owned();
    let r = if kind == "share" { crate::windows::open_drive_share(&app, &full) } else { crate::windows::open_drive_versions(&app, &full) };
    r.map_err(|e| e.to_string())
}

/// "Quit Ondura Drive" of the panel.
#[tauri::command]
pub fn drive_quit(app: AppHandle) {
    crate::request_quit(&app);
}

/// The drive's recycle bin, in a window of its own.
// Async: a window created from a synchronous command stays blank on Windows (see commands::open_app).
#[tauri::command]
pub async fn drive_open_trash(app: AppHandle) -> CmdResult<()> {
    let key = config().account.ok_or("not signed in")?;
    crate::windows::open_drive_trash(&app, &key).map_err(|e| e.to_string())
}

/// The settings of Ondura Drive, in a window of their own.
// Async: a window created from a synchronous command stays blank on Windows (see commands::open_app).
#[tauri::command]
pub async fn drive_open_settings(app: AppHandle) -> CmdResult<()> {
    crate::windows::open_drive_settings(&app).map_err(|e| e.to_string())
}

/// The drive in the web app.
#[tauri::command]
pub fn drive_open_online(app: AppHandle) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let key = config().account.ok_or("not signed in")?;
    let account = crate::ondura_account::account(&key)?;
    app.opener().open_url(format!("{}/files", account.server), None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_file_is_tried_again_soon_and_forgotten_once_synced() {
        assert_eq!([0, 1, 2, 3, 4, 5, 4000].map(|n| next_pass(n).as_secs()), [300, 10, 30, 90, 270, 300, 300]);

        let entry = |path: &str, kind| Activity { path: path.into(), kind, at: 0, size: None };
        let kinds = |s: &Status| s.activity.iter().map(|a| (a.path.clone(), a.kind)).collect::<Vec<_>>();
        let root = std::env::temp_dir().join("Bilder");
        let problem = |path: &str| (root.join(path).to_string_lossy().into_owned(), "why".to_string());
        let mut s = Status::default();
        s.log(entry("Screenshots/a.png", "error"));
        s.log(entry("b.png", "error"));
        s.passed(vec![problem("Screenshots/a.png"), problem("b.png")]);
        // Failed once more: listed once.
        s.log(entry("b.png", "error"));
        assert_eq!(kinds(&s), [("b.png".into(), "error"), ("Screenshots/a.png".into(), "error")]);
        s.log(entry("Screenshots/a.png", "upload"));
        assert_eq!(kinds(&s), [("Screenshots/a.png".into(), "upload"), ("b.png".into(), "error")]);
        // Deleted here in the meantime.
        s.passed(Vec::new());
        assert_eq!(kinds(&s), [("Screenshots/a.png".into(), "upload")]);
        assert!(s.problems.is_empty());
    }

    #[test]
    fn plans_what_a_pass_transfers() {
        let pair = Pair { id: "root".into(), drive: None, base: None, local: PathBuf::from("/tmp/x"), remote: None, virt: false, kept: Vec::new() };
        let file = |size: u64, mtime: i64| LocalNode { folder: false, size, mtime, born: 0, cloud: LocalState::default() };
        let rfile = |id: i64, size: u64, updated: i64| RemoteNode { id, parent: None, folder: false, size, updated, contents: None, behind: false };
        let seen_of = |id: i64, size: u64| Seen { id, folder: false, size, r: 10, l: 10, c: None };
        let now = 1000;
        let l: BTreeMap<String, LocalNode> = [
            ("neu.txt".to_string(), file(100, 10)),
            ("gleich.txt".to_string(), file(5, 10)),
            ("geaendert.txt".to_string(), file(70, 20)),
            ("frisch.txt".to_string(), file(9, now)),
        ]
        .into();
        let r: BTreeMap<String, RemoteNode> = [
            ("gleich.txt".to_string(), rfile(1, 5, 10)),
            ("geaendert.txt".to_string(), rfile(2, 60, 10)),
            ("online.txt".to_string(), rfile(3, 4000, 50)),
        ]
        .into();
        let seen: HashMap<String, Seen> = [("gleich.txt".to_string(), seen_of(1, 5)), ("geaendert.txt".to_string(), seen_of(2, 60))].into();
        let p = plan(&pair, &l, &r, &seen, now);
        // New and changed here: up; new in the drive: down; unchanged and
        // still being written: nothing.
        assert_eq!(p.get("neu.txt"), Some(&Pending { up_files: 1, up_bytes: 100, ..Default::default() }));
        assert_eq!(p.get("geaendert.txt"), Some(&Pending { up_files: 1, up_bytes: 70, ..Default::default() }));
        assert_eq!(p.get("online.txt"), Some(&Pending { down_files: 1, down_bytes: 4000, ..Default::default() }));
        assert!(!p.contains_key("gleich.txt") && !p.contains_key("frisch.txt"));
        // Files On-Demand: drive files become placeholders, nothing to download.
        let virt = Pair { virt: true, ..pair };
        assert!(!plan(&virt, &l, &r, &seen, now).contains_key("online.txt"));
    }

    #[test]
    fn earlier_setups_keep_their_folder() {
        assert!(default_root().ends_with("OnduraDrive"));
        assert!(legacy_root().ends_with("Ondura"));
        let dir = std::env::temp_dir().join(format!("ondura-root-{}", std::process::id()));
        let (new, legacy) = (dir.join("OnduraDrive"), dir.join("Ondura"));
        let syncing = || Config { account: Some("a".into()), ..Default::default() };
        // Set up before 1.0.116: the old folder is kept.
        std::fs::create_dir_all(&legacy).unwrap();
        let mut c = syncing();
        assert!(pin_root(&mut c, &new, &legacy));
        assert_eq!(c.root.as_deref().map(Path::new), Some(legacy.as_path()));
        // Set up with 1.0.116 (default meant "OnduraDrive"): that one.
        std::fs::create_dir_all(&new).unwrap();
        let mut c = syncing();
        assert!(pin_root(&mut c, &new, &legacy));
        assert_eq!(c.root.as_deref().map(Path::new), Some(new.as_path()));
        // A folder of one's own, or no sync yet: nothing changes.
        let mut own = Config { root: Some("/data/Cloud".into()), ..syncing() };
        assert!(!pin_root(&mut own, &new, &legacy));
        assert_eq!(own.root.as_deref(), Some("/data/Cloud"));
        let mut fresh = Config::default();
        assert!(!pin_root(&mut fresh, &new, &legacy));
        assert_eq!(fresh.root, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_and_ignored_files() {
        assert_eq!(conflict_name("Bericht.docx", "LAPTOP"), "Bericht (LAPTOP).docx");
        assert_eq!(conflict_name("Notizen", "LAPTOP"), "Notizen (LAPTOP)");
        assert_eq!(conflict_name(".profile", "PC"), ".profile (PC)");
        let long = conflict_name(&format!("{}.docx", "ä".repeat(120)), "LAPTOP");
        assert!(long.len() <= 255 && long.ends_with("ä (LAPTOP).docx"), "{long}");
        assert!(ignored("~$Bericht.docx"));
        assert!(ignored(".~lock.Tabelle.xlsx#"));
        assert!(ignored("desktop.ini"));
        assert!(ignored(".directory"));
        assert!(ignored("Thumbs.db"));
        assert!(ignored("Unbestätigt 4711.crdownload"));
        assert!(!ignored("Bericht.docx"));
        assert_eq!(parent_of("a/b/c.txt"), Some("a/b"));
        assert_eq!(name_of("a/b/c.txt"), "c.txt");
        assert_eq!(parent_of("c.txt"), None);
    }

    #[test]
    fn a_state_is_only_written_when_it_changed() {
        let dir = std::env::temp_dir().join(format!("ondura-news-{}", std::process::id()));
        let pair = Pair { id: "root".into(), drive: None, base: None, local: dir.join("Ordner"), remote: None, virt: false, kept: Vec::new() };
        let file = state_path(&dir, &pair);
        let written = || std::fs::metadata(&file).unwrap().modified().unwrap();
        let mut seen: HashMap<String, Seen> = HashMap::new();
        save_news(&dir, &pair, &seen);
        assert!(file.exists(), "also an empty one: it says that the folder was synced");
        seen.insert("a.txt".into(), Seen { id: 1, folder: false, size: 1, r: 2, l: 3, c: None });
        save_news(&dir, &pair, &seen);
        assert_eq!(load_state(&dir, &pair), seen);
        let old = SystemTime::now() - Duration::from_secs(60);
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(old).unwrap();
        let before = written();
        save_news(&dir, &pair, &seen);
        assert_eq!(written(), before);
        seen.get_mut("a.txt").unwrap().l = 4;
        save_news(&dir, &pair, &seen);
        assert_eq!(load_state(&dir, &pair), seen);
        std::fs::write(&file, b"{").unwrap();
        save_news(&dir, &pair, &seen);
        assert_eq!(load_state(&dir, &pair), seen, "a broken one");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A big file on its way is only taken for left over when much later
    /// something else was changed, by the server's clock.
    #[test]
    fn a_cut_off_upload_is_cleared_away_later() {
        let day = 24 * 3600 * 1_000_000;
        let file = |id: i64, name: &str, sent: Value| json!({ "id": id, "parent": 1, "kind": "file", "name": name, "size": 5, "contents": sent });
        let items = [
            json!({ "id": 1, "kind": "folder", "name": "Videos", "contents": 0 }),
            file(2, ".ondura-upload-0a1b2c3d-Film.mp4", json!(10 * day)),
            file(3, ".ondura-upload-0a1b2c3d-Neu.mp4", json!(12 * day)),
            file(4, ".ondura-upload-Alt.mp4", Value::Null),
            file(5, "Fertig.mp4", json!(day)),
        ];
        let tree = |newest: Option<i64>| RemoteTree { newest, ..RemoteTree::of(&items, None, &HashSet::new()) };
        assert_eq!(tree(Some(14 * day)).nodes.keys().collect::<Vec<_>>(), ["Videos", "Videos/Fertig.mp4"]);
        assert_eq!(tree(Some(13 * day)).cut_off(), [0; 0]);
        assert_eq!(tree(Some(14 * day)).cut_off(), [2]);
        assert_eq!(tree(Some(16 * day)).cut_off(), [2, 3]);
        // A server that doesn't tell, or a drive that isn't known completely.
        assert_eq!(tree(None).cut_off(), [0; 0]);
    }

    #[test]
    fn walks_local_folders() {
        let dir = std::env::temp_dir().join(format!("ondura-drive-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("Projekte/Alt")).unwrap();
        std::fs::write(dir.join("Projekte/Plan.txt"), b"x").unwrap();
        std::fs::write(dir.join("~$Plan.docx"), b"lock").unwrap();
        let t = walk_local(&dir, &mut Vec::new());
        assert!(t["Projekte"].folder);
        assert!(t["Projekte/Alt"].folder);
        assert_eq!(t["Projekte/Plan.txt"].size, 1);
        assert!(!t.contains_key("~$Plan.docx"));
        assert_eq!(format!("{t:?}"), format!("{:?}", glance_local(&dir)));
        std::fs::remove_dir_all(dir).unwrap();
    }
}

/// Against a running Ondura Server:
/// `ONDURA_SERVER_TEST=http://127.0.0.1:8080:test@example.com:secret
/// cargo test -p ondura drive_sync -- --ignored`.
#[cfg(test)]
mod live {
    use super::*;

    fn age(path: &Path) {
        let old = SystemTime::now() - Duration::from_secs(60);
        std::fs::File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
    }

    async fn tree(remote: &Remote<'_>, name: &str) -> (Option<i64>, BTreeMap<String, RemoteNode>) {
        let top = remote.items(None).await.unwrap();
        let base = top.iter().find(|i| i["name"].as_str() == Some(name)).unwrap()["id"].as_i64();
        (base, remote.walk(base, &HashSet::new()).await.unwrap().nodes)
    }

    /// Tells this run from others in the names of folders, also from one that
    /// left something behind.
    fn run() -> u128 {
        static RUN: OnceLock<u128> = OnceLock::new();
        *RUN.get_or_init(|| SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis())
    }

    /// The account of `ONDURA_SERVER_TEST`.
    fn signed_in() -> Option<(crate::ondura_account::OnduraAccount, String)> {
        let spec = std::env::var("ONDURA_SERVER_TEST").ok()?;
        let (rest, password) = spec.rsplit_once(':')?;
        let (server, email) = rest.rsplit_once(':')?;
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(Arc::new(Store::open_in_memory().unwrap()), secrets);
        request(&crate::ondura_account::test_account(server, email, password)).ok()
    }

    /// What the Explorer shows for a file that is only in the cloud.
    #[tokio::test]
    #[ignore]
    async fn previews_come_from_the_server() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let base = remote.folder(None, &format!("Vorschau {}", run()), None).await.unwrap();
        let photo = remote.upload(Some(base), "Foto.bmp", crate::drive_thumbs::picture(900, 600, [0, 0, 255]), now()).await.unwrap();
        let other = remote.upload(Some(base), "Paket.zip", b"PK".to_vec(), now()).await.unwrap();
        let preview = remote.req.preview(photo.0).await.unwrap().unwrap();
        assert!(preview.starts_with(&[0xff, 0xd8]) || preview.starts_with(b"\x89PNG"), "{:?}", &preview[..8]);
        assert_eq!(remote.req.preview(other.0).await, Ok(None));
        let wrong = Request { account: &account, password: "falsch".into() };
        assert_eq!(wrong.preview(photo.0).await, Err(401));
        remote.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": base }))).await.unwrap();
    }

    /// Someone else fills a shared folder; what is on this computer beside
    /// it stays as it is.
    #[cfg(unix)]
    #[tokio::test]
    #[ignore]
    async fn names_of_others_lead_nowhere() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-names-{}", run()));
        let (local, state, away) = (tmp.join("Sync"), tmp.join("state"), tmp.join("Woanders"));
        std::fs::create_dir_all(&local).unwrap();
        std::fs::create_dir_all(&away).unwrap();
        std::os::unix::fs::symlink(&away, local.join("Verweis")).unwrap();
        let base = remote.folder(None, &format!("NamesTest {}", run()), None).await.unwrap();
        // A folder with the name of the link, a program for behind it, and
        // files that can't be written, before one that can.
        let there = remote.folder(Some(base), "Verweis", None).await.unwrap();
        remote.upload(Some(there), "start.sh", b"echo".to_vec(), now()).await.unwrap();
        let deep = remote.folder(Some(base), "A", None).await.unwrap();
        for i in 0..7 {
            remote.upload(Some(deep), &format!("{i}.txt"), b"x".to_vec(), now()).await.unwrap();
        }
        remote.upload(Some(base), "zuletzt.txt", b"da".to_vec(), now()).await.unwrap();
        std::fs::write(local.join("A"), b"eine Datei").unwrap();
        age(&local.join("A"));
        let pair = Pair { id: format!("sc-{base}"), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        for _ in 0..2 {
            sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
            assert_eq!(std::fs::read_dir(&away).unwrap().count(), 0, "written through the link");
            assert_eq!(std::fs::read(local.join("A")).unwrap(), b"eine Datei");
            assert_eq!(std::fs::read(local.join("zuletzt.txt")).unwrap(), b"da");
        }
        // Moved there in the drive: not moved behind the link either.
        let t = remote.walk(Some(base), &HashSet::new()).await.unwrap().nodes;
        assert!(t.contains_key("Verweis/start.sh") && t.contains_key("A/6.txt"), "nothing deleted in the drive");
        remote.req.json("POST", "/cloud/move", "", Some(&json!({ "item": t["zuletzt.txt"].id, "parent": there }))).await.unwrap();
        sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
        assert_eq!(std::fs::read_dir(&away).unwrap().count(), 0);
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// On a disk that takes `Plan` and `plan` for the same (`ONDURA_FOLD_TEST`:
    /// a folder on one, where the temp folder isn't).
    #[tokio::test]
    #[ignore]
    async fn two_spellings_of_a_name() {
        let Some((account, password)) = signed_in() else { return };
        let tmp = std::env::var("ONDURA_FOLD_TEST").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir()).join(format!("ondura-drive-fold-{}", run()));
        let (local, state) = (tmp.join("sync"), tmp.join("state"));
        std::fs::create_dir_all(&local).unwrap();
        if !folds_case(&local, &BTreeMap::new()) {
            eprintln!("this disk tells them apart");
            return;
        }
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let base = remote.folder(None, &format!("FoldTest {}", run()), None).await.unwrap();
        let pair = Pair { id: format!("sc-{base}"), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        let none = HashSet::new();
        let names = async || remote.walk(Some(base), &HashSet::new()).await.unwrap().nodes.into_keys().collect::<Vec<_>>();

        // New here and never sent, while others have it in capitals.
        std::fs::write(local.join("notiz.txt"), b"von hier").unwrap();
        age(&local.join("notiz.txt"));
        remote.upload(Some(base), "NOTIZ.txt", b"von dort, laenger".to_vec(), now()).await.unwrap();
        // Two files and two folders that only differ in case.
        remote.upload(Some(base), "PLAN.txt", b"gross".to_vec(), now()).await.unwrap();
        remote.upload(Some(base), "plan.txt", b"klein".to_vec(), now()).await.unwrap();
        for (folder, file) in [("Docs", "a.txt"), ("docs", "b.txt")] {
            let id = remote.folder(Some(base), folder, None).await.unwrap();
            remote.upload(Some(id), file, folder.as_bytes().to_vec(), now()).await.unwrap();
        }
        let before = names().await;
        for _ in 0..3 {
            sync_pair(&remote, &pair, &none, &state).await.unwrap();
        }
        // Nothing of theirs is gone, and ours is kept beside it.
        let after = names().await;
        assert!(before.iter().all(|n| after.contains(n)), "{before:?} {after:?}");
        let mut files: Vec<Vec<u8>> = std::fs::read_dir(&local).unwrap().flatten().filter(|e| e.path().is_file() && !ignored(&e.file_name().to_string_lossy())).map(|e| std::fs::read(e.path()).unwrap()).collect();
        files.sort();
        assert_eq!(files.iter().filter(|f| f.starts_with(b"von ")).collect::<Vec<_>>(), [&b"von dort, laenger".to_vec(), &b"von hier".to_vec()]);
        assert_eq!(files.len(), 3, "one of the plans");
        assert_eq!(std::fs::read_dir(local.join("docs")).unwrap().count(), 1, "one of the folders");

        // Deleted here: the one that was here goes, the other comes.
        std::fs::remove_file(local.join("plan.txt")).unwrap();
        for _ in 0..2 {
            sync_pair(&remote, &pair, &none, &state).await.unwrap();
        }
        let now = names().await;
        assert_eq!(now.iter().filter(|n| n.eq_ignore_ascii_case("plan.txt")).count(), 1, "{now:?}");
        assert!(local.join("plan.txt").exists());
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_kept_tree_is_used_only_while_nothing_changed() {
        let drive = 987_001;
        let tree = Arc::new(Listing { items: vec![json!({ "id": 1, "parent": null, "kind": "file", "name": "a.txt" })], newest: Some(3) });
        let writes = WRITES.load(Ordering::Relaxed);
        TREES.lock().unwrap().insert(drive, (7, writes, std::time::Instant::now(), Arc::clone(&tree)));
        // No number from the server yet: read afresh.
        assert!(kept_tree(drive, writes).is_none());
        REMOTE_SEQ.lock().unwrap().insert(drive, 7);
        assert!(kept_tree(drive, writes).is_some_and(|t| t.items.len() == 1 && t.newest == Some(3)));
        // Changed on the server.
        REMOTE_SEQ.lock().unwrap().insert(drive, 8);
        assert!(kept_tree(drive, writes).is_none());
        REMOTE_SEQ.lock().unwrap().insert(drive, 7);
        // Changed by this app, before the server reports it.
        wrote();
        assert!(kept_tree(drive, WRITES.load(Ordering::Relaxed)).is_none());
        // Too old.
        let old = std::time::Instant::now().checked_sub(TREE_MAX_AGE + Duration::from_secs(1)).unwrap();
        TREES.lock().unwrap().insert(drive, (7, WRITES.load(Ordering::Relaxed), old, tree));
        assert!(kept_tree(drive, WRITES.load(Ordering::Relaxed)).is_none());
    }

    #[tokio::test]
    #[ignore]
    async fn syncs_a_site_library() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drives = req.json("GET", "/cloud/drives", "", None).await.unwrap();
        let lib = drives["drives"].as_array().unwrap().iter().find(|d| d["kind"] == "library" && d["role"] != "viewer").and_then(|d| d["id"].as_i64()).expect("a library");
        let personal = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive: lib };

        let tmp = std::env::temp_dir().join(format!("ondura-drive-lib-{}", run()));
        let local = tmp.join("Team - Dokumente");
        let state = tmp.join("state");
        let name = format!("LibTest {}.txt", run());
        std::fs::create_dir_all(&local).unwrap();
        std::fs::write(local.join(&name), b"team").unwrap();
        age(&local.join(&name));
        let pair = Pair { id: format!("lib-{lib}"), drive: Some(lib), base: None, local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
        let t = remote.walk(None, &HashSet::new()).await.unwrap().nodes;
        assert_eq!(t[&name].size, 4);

        // One long poll covers the personal drive and the library.
        let known = wait_drives(&remote.req, &[personal, lib], &BTreeMap::new()).await.unwrap().unwrap();
        assert!(known.contains_key(&lib) && known.contains_key(&personal));
        tokio::time::sleep(Duration::from_millis(1100)).await;
        remote.upload(None, &name, b"changed".to_vec(), now()).await.unwrap();
        let now = wait_drives(&remote.req, &[personal, lib], &known).await.unwrap().unwrap();
        assert_ne!(now[&lib], known[&lib]);
        assert_eq!(now[&personal], known[&personal]);
        sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
        assert_eq!(std::fs::read(local.join(&name)).unwrap(), b"changed");

        remote.delete(t[&name].id).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A synced folder that is gone, or somewhere else, isn't "everything
    /// deleted": nothing goes in the drive, and the files come back.
    #[tokio::test]
    #[ignore]
    async fn a_missing_folder_deletes_nothing() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-gone-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        std::fs::create_dir_all(local.join("Unter")).unwrap();
        for f in ["a.txt", "Unter/b.txt", "Unter/c.txt"] {
            std::fs::write(local.join(f), f.as_bytes()).unwrap();
            age(&local.join(f));
        }
        let name = format!("GoneTest {}", run());
        let pair = Pair { id: format!("gone-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let all = tree(&remote, &name).await.1;
        assert_eq!(all.len(), 4);
        let ids = |t: &BTreeMap<String, RemoteNode>| t.iter().map(|(p, n)| (p.clone(), n.id)).collect::<Vec<_>>();

        // The whole folder is gone.
        std::fs::remove_dir_all(&local).unwrap();
        for _ in 0..2 {
            sync_pair(&remote, &pair, &none, &state).await.unwrap();
        }
        assert_eq!(ids(&tree(&remote, &name).await.1), ids(&all));
        assert_eq!(std::fs::read(local.join("Unter/b.txt")).unwrap(), b"Unter/b.txt");

        // Another folder in its place (Documents moved by another program).
        let other = Pair { local: tmp.join("Woanders"), ..pair.clone() };
        std::fs::create_dir_all(&other.local).unwrap();
        std::fs::write(other.local.join("neu.txt"), b"neu").unwrap();
        age(&other.local.join("neu.txt"));
        for _ in 0..2 {
            sync_pair(&remote, &other, &none, &state).await.unwrap();
        }
        let t = tree(&remote, &name).await.1;
        assert_eq!(t.len(), 5);
        assert!(other.local.join("Unter/c.txt").exists());

        let (base, _) = tree(&remote, &name).await;
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// "Restore" after many files were deleted here brings back everything,
    /// folders without files too (`.git/refs`).
    #[tokio::test]
    #[ignore]
    async fn restoring_keeps_empty_folders() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-empty-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        std::fs::create_dir_all(local.join("P/.git/refs/heads")).unwrap();
        std::fs::create_dir_all(local.join("P/.git/objects/info")).unwrap();
        std::fs::create_dir_all(local.join("Leer")).unwrap();
        for i in 0..60 {
            let f = local.join(format!("P/.git/objects/{i}"));
            std::fs::write(&f, b"x").unwrap();
            age(&f);
        }
        let name = format!("EmptyTest {}", run());
        let pair = Pair { id: format!("empty-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let all = tree(&remote, &name).await.1;
        for f in ["P", "Leer"] {
            std::fs::remove_dir_all(local.join(f)).unwrap();
        }
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(guard::held_files(&pair.id, Side::Here), Some(60));
        bring_back_here(&state, &pair);
        guard::release(&pair.id, Side::Here);
        for _ in 0..2 {
            sync_pair(&remote, &pair, &none, &state).await.unwrap();
        }
        let now = tree(&remote, &name).await.1;
        let lost: Vec<&String> = all.keys().filter(|p| !now.contains_key(*p)).collect();
        assert!(lost.is_empty(), "deleted in the drive: {lost:?}");
        assert!(local.join("P/.git/refs/heads").is_dir() && local.join("Leer").is_dir());

        let (base, _) = tree(&remote, &name).await;
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A folder that went on two computers and is made again on one of them:
    /// the other must not take what it remembers of it for a deletion. Up to
    /// 1.1.110 folders without files (`.git/refs`) went to the recycle bin.
    #[tokio::test]
    #[ignore]
    async fn a_folder_made_again_is_not_deleted() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-again-{}", run()));
        let name = format!("AgainTest {}", run());
        let pc = |n: usize| (Pair { id: format!("again-{}-{n}", run()), drive: None, base: None, local: tmp.join(format!("pc{n}/Ordner")), remote: Some(name.clone()), virt: false, kept: Vec::new() }, tmp.join(format!("pc{n}/state")));
        let (one, two) = (pc(1), pc(2));
        let make = |pair: &Pair| {
            for d in ["P/.git/refs/heads", "P/.git/refs/tags", "P/.git/objects/info"] {
                std::fs::create_dir_all(pair.local.join(d)).unwrap();
            }
            for f in ["P/.git/config", "P/.git/refs/heads/main", "P/a.txt"] {
                std::fs::write(pair.local.join(f), f).unwrap();
                age(&pair.local.join(f));
            }
        };
        let none = HashSet::new();
        let sync = async |(pair, state): &(Pair, PathBuf)| sync_pair(&remote, pair, &none, state).await.unwrap();
        // Something else, so that few of all files go.
        for i in 0..30 {
            std::fs::create_dir_all(&one.0.local).unwrap();
            std::fs::write(one.0.local.join(format!("{i}.txt")), b"x").unwrap();
            age(&one.0.local.join(format!("{i}.txt")));
        }
        make(&one.0);
        sync(&one).await;
        sync(&two).await;
        let all: Vec<String> = tree(&remote, &name).await.1.into_keys().collect();
        std::fs::remove_dir_all(one.0.local.join("P")).unwrap();
        std::fs::remove_dir_all(two.0.local.join("P")).unwrap();
        sync(&one).await;
        sync(&two).await;
        assert!(!tree(&remote, &name).await.1.contains_key("P"), "deleted on purpose");
        make(&one.0);
        for pc in [&one, &two, &one, &two] {
            sync(pc).await;
        }
        assert_eq!(tree(&remote, &name).await.1.into_keys().collect::<Vec<_>>(), all);
        assert!(two.0.local.join("P/.git/refs/tags").is_dir() && two.0.local.join("P/.git/objects/info").is_dir());

        // Deleted here while a file in it changed there: all of it is back,
        // not only that file.
        std::fs::remove_dir_all(two.0.local.join("P")).unwrap();
        std::fs::write(one.0.local.join("P/a.txt"), b"changed there").unwrap();
        age(&one.0.local.join("P/a.txt"));
        for pc in [&one, &two, &one] {
            sync(pc).await;
        }
        assert_eq!(tree(&remote, &name).await.1.into_keys().collect::<Vec<_>>(), all);
        assert_eq!(std::fs::read(two.0.local.join("P/a.txt")).unwrap(), b"changed there");
        // The other way round.
        std::fs::remove_dir_all(one.0.local.join("P")).unwrap();
        sync(&one).await;
        std::fs::write(two.0.local.join("P/a.txt"), b"once more").unwrap();
        age(&two.0.local.join("P/a.txt"));
        for wait in [0, SETTLE_SECS as u64 + 1] {
            // Files from an older server are as old as their download, and
            // go up once they are settled.
            tokio::time::sleep(Duration::from_secs(wait)).await;
            for pc in [&two, &one] {
                sync(pc).await;
            }
        }
        assert_eq!(tree(&remote, &name).await.1.into_keys().collect::<Vec<_>>(), all);
        assert!(one.0.local.join("P/.git/refs/heads/main").exists() && two.0.local.join("P/.git/config").exists());

        let (base, _) = tree(&remote, &name).await;
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Files and folders have the same date on every computer, and in the
    /// drive the one from where they come. What an earlier release uploaded
    /// without it gets it afterwards.
    #[tokio::test]
    #[ignore]
    async fn dates_stay() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-dates-{}", run()));
        let name = format!("DatesTest {}", run());
        let pc = |n: usize| (Pair { id: format!("dates-{}-{n}", run()), drive: None, base: None, local: tmp.join(format!("pc{n}")), remote: Some(name.clone()), virt: false, kept: Vec::new() }, tmp.join(format!("state{n}")));
        let (one, two) = (pc(1), pc(2));
        let none = HashSet::new();
        let sync = async |(pair, state): &(Pair, PathBuf)| sync_pair(&remote, pair, &none, state).await.unwrap();
        let date = |(pair, _): &(Pair, PathBuf), rel: &str| mtime(&std::fs::metadata(pair.local.join(rel)).unwrap());
        let base = remote.folder(None, &name, None).await.unwrap();
        // Uploaded by an earlier release: with the time of the upload.
        let album = remote.folder(Some(base), "Album", None).await.unwrap();
        remote.req.upload("/cloud/upload", &query(&[("drive", drive.to_string()), ("parent", album.to_string()), ("name", "alt.jpg".into())]), "application/octet-stream", b"alt".to_vec()).await.unwrap();
        if tree(&remote, &name).await.1["Album/alt.jpg"].contents.is_none() {
            remote.delete(base).await.unwrap();
            return;
        }
        // The other computer had it from there: with today's date.
        sync(&two).await;
        assert!(date(&two, "Album/alt.jpg") > now() - 100);
        tokio::time::sleep(Duration::from_secs(SETTLE_SECS as u64 + 1)).await;
        // The one it comes from.
        let (photo, folder) = (1_300_000_000, 1_400_000_000);
        std::fs::create_dir_all(one.0.local.join("Album/2011")).unwrap();
        for (rel, text) in [("Album/alt.jpg", "alt"), ("Album/2011/neu.jpg", "neu")] {
            std::fs::write(one.0.local.join(rel), text).unwrap();
            cloud::set_date(&one.0.local.join(rel), photo).unwrap();
        }
        for rel in ["Album/2011", "Album"] {
            cloud::set_date(&one.0.local.join(rel), folder).unwrap();
        }
        for _ in 0..2 {
            sync(&one).await;
            sync(&two).await;
        }
        let t = tree(&remote, &name).await.1;
        for pc in [&one, &two] {
            let dates = ["Album/alt.jpg", "Album/2011/neu.jpg", "Album/2011"].map(|p| date(pc, p));
            assert_eq!(dates, [photo, photo, folder], "{}", pc.0.local.display());
        }
        assert_eq!(["Album/alt.jpg", "Album/2011/neu.jpg", "Album/2011"].map(|p| t[p].updated), [photo, photo, folder]);
        // Nothing to do after that: a date alone isn't a change.
        let (before, changes) = (tree(&remote, &name).await.1.into_values().map(|n| (n.id, n.updated, n.contents)).collect::<Vec<_>>(), WRITES.load(Ordering::Relaxed));
        sync(&one).await;
        sync(&two).await;
        assert_eq!(before, tree(&remote, &name).await.1.into_values().map(|n| (n.id, n.updated, n.contents)).collect::<Vec<_>>());
        assert_eq!(changes, WRITES.load(Ordering::Relaxed));
        // Something new in a folder: the folder is as new, everywhere.
        std::fs::write(one.0.local.join("Album/2011/dazu.jpg"), b"dazu").unwrap();
        age(&one.0.local.join("Album/2011/dazu.jpg"));
        sync(&one).await;
        sync(&two).await;
        assert_eq!((date(&two, "Album/2011/neu.jpg"), date(&two, "Album/2011/dazu.jpg")), (photo, date(&one, "Album/2011/dazu.jpg")));
        assert!(date(&two, "Album/2011") >= date(&two, "Album/2011/dazu.jpg"));
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Files of the same size aren't the same file, and one that is newer
    /// here than in the drive waits for an answer.
    #[tokio::test]
    #[ignore]
    async fn asks_about_newer_files() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-newer-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        std::fs::create_dir_all(&local).unwrap();
        let name = format!("NewerTest {}", run());
        let base = remote.folder(None, &name, None).await.unwrap();
        let old = now() - 1000;
        for f in ["here.txt", "there.txt", "both.txt", "older.txt", "same.txt"] {
            remote.upload(Some(base), f, b"drive".to_vec(), if f == "older.txt" { now() } else { old }).await.unwrap();
            std::fs::write(local.join(f), if f == "same.txt" { b"drive" } else { b"local" }).unwrap();
            age(&local.join(f));
        }
        if tree(&remote, &name).await.1["same.txt"].contents.is_none() {
            // An older server gives every file the time of the upload.
            remote.delete(base).await.unwrap();
            return;
        }
        let pair = Pair { id: format!("newer-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        NEWER.lock().unwrap().clear();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let mut asked: Vec<String> = std::mem::take(&mut *NEWER.lock().unwrap()).into_iter().map(|n| n.path).collect();
        asked.sort();
        let at = |f: &str| local.join(f).to_string_lossy().into_owned();
        assert_eq!(asked, [at("both.txt"), at("here.txt"), at("there.txt")]);
        let read = |f: &str| std::fs::read_to_string(local.join(f)).unwrap();
        assert_eq!(read("here.txt"), "local");
        // The drive's is newer: it takes the place, the other one stays too.
        assert_eq!(read("older.txt"), "drive");
        assert_eq!(read(&conflict_name("older.txt", &computer_name())), "local");

        ANSWERS.lock().unwrap().extend([(at("here.txt"), Keep::Here), (at("there.txt"), Keep::Drive), (at("both.txt"), Keep::Both)]);
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert!(NEWER.lock().unwrap().is_empty());
        let t = tree(&remote, &name).await.1;
        let there = async |f: &str| String::from_utf8(remote.download(t[f].id).await.unwrap()).unwrap();
        assert_eq!((read("here.txt"), there("here.txt").await), ("local".into(), "local".into()));
        assert_eq!((read("there.txt"), there("there.txt").await), ("drive".into(), "drive".into()));
        assert_eq!((read("both.txt"), there("both.txt").await), ("drive".into(), "drive".into()));
        assert_eq!(there(&conflict_name("both.txt", &computer_name())).await, "local");
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    #[ignore]
    async fn holds_back_mass_deletions() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-mass-{}", run()));
        let local = tmp.join("Ordner");
        let state = tmp.join("state");
        std::fs::create_dir_all(local.join("Viele")).unwrap();
        for i in 0..60 {
            let f = local.join(format!("Viele/{i}.txt"));
            std::fs::write(&f, b"x").unwrap();
            age(&f);
        }
        let name = format!("MassTest {}", run());
        let pair = Pair { id: format!("mass-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(tree(&remote, &name).await.1.len(), 61);

        // The folder goes on the computer: nothing goes in the drive yet.
        std::fs::remove_dir_all(local.join("Viele")).unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(tree(&remote, &name).await.1.len(), 61);
        assert_eq!(guard::held_files(&pair.id, Side::Here), Some(60));

        // Confirmed: deleted.
        guard::allow(Side::Here);
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(tree(&remote, &name).await.1.len(), 0);
        assert_eq!(guard::held_files(&pair.id, Side::Here), None);
        let (base, _) = tree(&remote, &name).await;
        if let Some(b) = base {
            remote.delete(b).await.unwrap();
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    #[ignore]
    async fn syncs_a_shortcut_to_a_folder() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drives = req.json("GET", "/cloud/drives", "", None).await.unwrap();
        let lib = drives["drives"].as_array().unwrap().iter().find(|d| d["kind"] == "library" && d["role"] != "viewer").and_then(|d| d["id"].as_i64()).expect("a library");
        let remote = Remote { req, drive: lib };
        let folder = remote.folder(None, &format!("Geteilt {}", run()), None).await.unwrap();
        remote.upload(Some(folder), "Liste.txt", b"eins".to_vec(), now()).await.unwrap();
        remote.upload(None, &format!("Daneben {}.txt", run()), b"x".to_vec(), now()).await.unwrap();
        let tmp = std::env::temp_dir().join(format!("ondura-drive-sc-{}", run()));
        let local = tmp.join("Geteilt");
        let state = tmp.join("state");
        let pair = Pair { id: format!("sc-{folder}"), drive: Some(lib), base: Some(folder), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
        // Only the folder's contents come down.
        let mut names: Vec<String> = std::fs::read_dir(&local).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.retain(|n| !ignored(n));
        assert_eq!(names, vec!["Liste.txt".to_string()]);
        std::fs::write(local.join("Neu.txt"), b"neu").unwrap();
        age(&local.join("Neu.txt"));
        sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
        let t = remote.walk(Some(folder), &HashSet::new()).await.unwrap().nodes;
        assert!(t.contains_key("Neu.txt"));
        remote.delete(folder).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    #[ignore]
    async fn follows_renames_and_moves() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-mv-{}", run()));
        let local = tmp.join("Ordner");
        let state = tmp.join("state");
        std::fs::create_dir_all(local.join("Alt")).unwrap();
        for f in ["Alt/a.txt", "Alt/b.txt", "c.txt"] {
            std::fs::write(local.join(f), f.as_bytes()).unwrap();
            age(&local.join(f));
        }
        let name = format!("MoveTest {}", run());
        let pair = Pair { id: format!("mv-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t0 = tree(&remote, &name).await.1;

        // Renamed and moved on the computer: the same items in the drive.
        std::fs::rename(local.join("Alt"), local.join("Neu")).unwrap();
        std::fs::rename(local.join("c.txt"), local.join("Neu/c2.txt")).unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t1 = tree(&remote, &name).await.1;
        assert_eq!(t1["Neu"].id, t0["Alt"].id);
        assert_eq!(t1["Neu/a.txt"].id, t0["Alt/a.txt"].id);
        assert_eq!(t1["Neu/c2.txt"].id, t0["c.txt"].id);
        assert!(!t1.contains_key("Alt") && !t1.contains_key("c.txt"));

        // Renamed in the drive: renamed on the computer.
        remote.req.json("POST", "/cloud/rename", "", Some(&json!({ "item": t1["Neu"].id, "name": "Neuer" }))).await.unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert!(local.join("Neuer/a.txt").exists() && !local.join("Neu").exists());
        assert_eq!(tree(&remote, &name).await.1["Neuer/a.txt"].id, t0["Alt/a.txt"].id);

        let (base, _) = tree(&remote, &name).await;
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Files of the same size and date, like an archive unpacks them: each
    /// goes in the drive where it went here, and a new one isn't taken for
    /// one that was deleted.
    #[tokio::test]
    #[ignore]
    async fn alike_files_are_told_apart() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-alike-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        let write = |rel: &str, text: &str| {
            let p = local.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            cloud::set_date(&p, 1_600_000_000).unwrap();
        };
        let to = |from: &str, to: &str| {
            std::fs::create_dir_all(local.join(to).parent().unwrap()).unwrap();
            std::fs::rename(local.join(from), local.join(to)).unwrap();
        };
        for (rel, text) in [("Alt/a.dll", "aaaa"), ("Alt/b.dll", "bbbb"), ("Alt/c.dll", "cccc"), ("Alt/bleibt.txt", "bleibt"), ("Neu/da.dll", "dada"), ("v1/stand.txt", "1.0.1"), ("v2/da.txt", "da")] {
            write(rel, text);
        }
        let name = format!("Alike {}", run());
        let pair = Pair { id: format!("alike-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let (base, t0) = tree(&remote, &name).await;
        // Every item of the drive, so that two of the same name are seen.
        let all = async || {
            let mut out = Vec::new();
            let all = remote.tree().await.unwrap();
            let folders: HashSet<i64> = all.items.iter().filter(|i| i["parent"].as_i64() == base).filter_map(|i| i["id"].as_i64()).collect();
            for it in all.items.iter().filter(|i| i["kind"] == "file" && i["parent"].as_i64().is_some_and(|p| folders.contains(&p))) {
                let text = remote.download(it["id"].as_i64().unwrap()).await.unwrap();
                out.push((it["name"].as_str().unwrap().to_string(), String::from_utf8(text).unwrap()));
            }
            out.sort();
            out
        };

        // Together to a folder that is there.
        to("Alt/a.dll", "Neu/a.dll");
        to("Alt/b.dll", "Neu/b.dll");
        to("Alt/c.dll", "Neu/c.dll");
        // One goes, another one comes.
        std::fs::remove_file(local.join("v1/stand.txt")).unwrap();
        write("v2/stand.txt", "1.0.2");
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t1 = tree(&remote, &name).await.1;
        let want: Vec<(String, String)> = [("a.dll", "aaaa"), ("b.dll", "bbbb"), ("bleibt.txt", "bleibt"), ("c.dll", "cccc"), ("da.dll", "dada"), ("da.txt", "da"), ("stand.txt", "1.0.2")].map(|(a, b)| (a.to_string(), b.to_string())).into();
        assert_eq!(all().await, want);
        for f in ["a.dll", "b.dll", "c.dll"] {
            assert_eq!(t1[&format!("Neu/{f}")].id, t0[&format!("Alt/{f}")].id, "{f}");
        }

        // Renamed, all at once.
        to("Neu/a.dll", "Neu/z.dll");
        to("Neu/b.dll", "Neu/y.dll");
        to("Neu/c.dll", "Neu/x.dll");
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t2 = tree(&remote, &name).await.1;
        for (new, old) in [("z", "a"), ("y", "b"), ("x", "c")] {
            assert_eq!(t2[&format!("Neu/{new}.dll")].id, t0[&format!("Alt/{old}.dll")].id, "{new}");
        }

        // Into a new folder, in a new folder.
        for f in ["x.dll", "y.dll", "z.dll"] {
            to(&format!("Neu/{f}"), &format!("Tief/Tiefer/{f}"));
        }
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t3 = tree(&remote, &name).await.1;
        for f in ["x.dll", "y.dll", "z.dll"] {
            assert_eq!(t3[&format!("Tief/Tiefer/{f}")].id, t2[&format!("Neu/{f}")].id, "{f}");
        }

        // One is deleted, one like it renamed and moved.
        std::fs::remove_file(local.join("Tief/Tiefer/x.dll")).unwrap();
        to("Tief/Tiefer/z.dll", "Neu/neu.dll");
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t4 = tree(&remote, &name).await.1;
        assert_eq!(t4["Neu/neu.dll"].id, t3["Tief/Tiefer/z.dll"].id);
        assert!(!t4.contains_key("Tief/Tiefer/x.dll"));

        // Another release of the same files, instead of the one before: the
        // whole folder, and then its only file.
        for (old, new, text) in [("v2", "v3", "1.0.3"), ("v3/stand.txt", "Neu/stand.txt", "1.0.4")] {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if old == "v2" {
                std::fs::remove_dir_all(local.join(old)).unwrap();
                write("v3/da.txt", "da");
                write("v3/stand.txt", text);
            } else {
                std::fs::remove_file(local.join(old)).unwrap();
                write(new, text);
            }
            sync_pair(&remote, &pair, &none, &state).await.unwrap();
            let all = all().await;
            assert_eq!(all.iter().filter(|(n, _)| n == "stand.txt").map(|(_, t)| t.as_str()).collect::<Vec<_>>(), [text], "{all:?}");
        }
        let t5 = tree(&remote, &name).await.1;
        assert_eq!(walk_local(&local, &mut Vec::new()).keys().collect::<Vec<_>>(), t5.keys().collect::<Vec<_>>());
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Two computers send another file of the same name at the same moment,
    /// one in pieces: the pieces don't mix, and both files are kept.
    #[tokio::test]
    #[ignore]
    async fn big_files_of_two_computers_stay_apart() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-big-two-{}", run()));
        let base = remote.folder(None, &format!("Two big {}", run()), None).await.unwrap();
        let pcs: [(Pair, PathBuf); 2] = [0, 1].map(|n| (Pair { id: format!("big-{}-{n}", run()), drive: None, base: Some(base), local: tmp.join(format!("pc{n}/Videos")), remote: None, virt: false, kept: Vec::new() }, tmp.join(format!("pc{n}/state"))));
        // The size and every byte tell whose file it is.
        let write = |n: usize, byte: u8| {
            let p = pcs[n].0.local.join("Film.mp4");
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, vec![byte; MAX_FILE as usize + byte as usize]).unwrap();
            age(&p);
        };
        let whose = |data: Vec<u8>| {
            assert!(data.len() == MAX_FILE as usize + data[0] as usize && data.iter().all(|b| *b == data[0]), "{} bytes, mixed", data.len());
            data[0]
        };
        let here = |n: usize| walk_local(&pcs[n].0.local, &mut Vec::new()).into_keys().map(|p| (whose(std::fs::read(pcs[n].0.local.join(&p)).unwrap()), p)).collect::<BTreeMap<_, _>>();
        let pass = async |n: usize| sync_pair(&remote, &pcs[n].0, &HashSet::new(), &pcs[n].1).await.unwrap();
        // New on both, then changed on both.
        for (round, bytes) in [[1, 2], [3, 4]].into_iter().enumerate() {
            write(0, bytes[0]);
            write(1, bytes[1]);
            tokio::join!(pass(0), pass(1));
            for n in [0, 1, 0] {
                pass(n).await;
            }
            let mut there = BTreeMap::new();
            for it in remote.items(Some(base)).await.unwrap() {
                there.insert(whose(remote.download(it["id"].as_i64().unwrap()).await.unwrap()), it["name"].as_str().unwrap().to_string());
            }
            assert!(bytes.iter().all(|b| there.contains_key(b)) && there.len() == 2 + round, "{there:?}");
            assert_eq!((here(0), here(1)), (there.clone(), there));
        }
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Another computer was faster: it changed the drive after this pass had
    /// looked at it. Nothing of what it did is written over or deleted, the
    /// next pass brings both together.
    #[tokio::test]
    #[ignore]
    async fn another_computer_was_faster() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-faster-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        let write = |rel: &str, text: &str| {
            let p = local.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            age(&p);
        };
        let base = remote.folder(None, &format!("Faster {}", run()), None).await.unwrap();
        let pair = Pair { id: format!("faster-{}", run()), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        for f in ["beide.txt", "weg.txt", "wandert.txt", "Hinein/a.txt", "Darin/a.txt", "Dazu/Tief/a.txt", "Fort/a.txt", "Fort/Tief/a.txt"] {
            write(f, "alt");
        }
        let pass = async || {
            PROBLEMS.lock().unwrap().clear();
            sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
            assert_eq!(PROBLEMS.lock().unwrap().iter().map(|(p, _)| p.clone()).collect::<Vec<_>>(), [""; 0]);
        };
        let here = || walk_local(&local, &mut Vec::new()).iter().filter(|(_, n)| !n.folder).map(|(p, _)| format!("{p}={}", std::fs::read_to_string(local.join(p)).unwrap())).collect::<Vec<_>>();
        let tree = async || remote.walk(Some(base), &HashSet::new()).await.unwrap();
        let there = async || {
            let tree = tree().await;
            assert!(tree.doubles.is_empty(), "{:?}", tree.doubles);
            let mut out = Vec::new();
            for (p, n) in tree.nodes.iter().filter(|(_, n)| !n.folder) {
                out.push(format!("{p}={}", String::from_utf8(remote.download(n.id).await.unwrap()).unwrap()));
            }
            out
        };
        pass().await;
        let first = tree().await.nodes;
        let id = |path: &str| first[path].id;
        let looked = remote.tree().await.unwrap();

        // The other computer, while this one still has what it looked at.
        let send = async |folder: i64, name: &str, text: &str| remote.upload(Some(folder), name, text.as_bytes().to_vec(), now()).await.unwrap().0;
        send(base, "neu.txt", "dort").await;
        send(base, "beide.txt", "dort").await;
        send(base, "weg.txt", "dort").await;
        remote.req.json("POST", "/cloud/move", "", Some(&json!({ "item": id("wandert.txt"), "parent": id("Hinein") }))).await.unwrap();
        send(id("Darin"), "a.txt", "dort").await;
        send(id("Dazu/Tief"), "neu.txt", "dort").await;
        let made = remote.folder(Some(base), "Urlaub", None).await.unwrap();
        send(made, "1.jpg", "dort").await;
        remote.delete(id("Fort")).await.unwrap();
        let theirs = there().await;
        // Here, at the same time.
        write("neu.txt", "hier");
        write("beide.txt", "hier");
        std::fs::remove_file(local.join("weg.txt")).unwrap();
        for f in ["Hinein", "Darin", "Dazu"] {
            std::fs::remove_dir_all(local.join(f)).unwrap();
        }
        write("Urlaub/2.jpg", "hier");
        write("Fort/a.txt", "hier");
        write("Fort/Tief/neu.txt", "hier");
        let mine = here();
        REMOTE_SEQ.lock().unwrap().insert(drive, 7);
        TREES.lock().unwrap().insert(drive, (7, WRITES.load(Ordering::Relaxed), std::time::Instant::now(), looked));
        pass().await;
        REMOTE_SEQ.lock().unwrap().clear();
        assert_eq!(here(), mine);
        let mut both = theirs.clone();
        both.push("Urlaub/2.jpg=hier".into());
        both.sort();
        assert_eq!(there().await, both);

        for _ in 0..3 {
            pass().await;
        }
        let copy = |name: &str| format!("{}=hier", conflict_name(name, &computer_name()));
        let mut end: Vec<String> = ["Urlaub/1.jpg=dort", "Urlaub/2.jpg=hier", "neu.txt=dort", "beide.txt=dort", "weg.txt=dort"].map(String::from).into();
        end.extend([copy("neu.txt"), copy("beide.txt")]);
        // A folder deleted on one side stays with everything when something in
        // it was changed on the other; a file moved into it stays.
        end.extend(["Darin/a.txt=dort", "Dazu/Tief/a.txt=alt", "Dazu/Tief/neu.txt=dort", "Fort/a.txt=hier", "Fort/Tief/a.txt=alt", "Fort/Tief/neu.txt=hier", "Hinein/wandert.txt=alt"].map(String::from));
        end.sort();
        assert_eq!(here(), end);
        assert_eq!(there().await, end);
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// What is refused in every pass is shown after a while and left alone,
    /// instead of being sent without end.
    #[tokio::test]
    #[ignore]
    async fn refused_again_and_again() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-refused-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        let base = remote.folder(None, &format!("Refused {}", run()), None).await.unwrap();
        let pair = Pair { id: format!("refused-{}", run()), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        let write = |text: &str| {
            std::fs::create_dir_all(&local).unwrap();
            std::fs::write(local.join("Plan.txt"), text).unwrap();
            age(&local.join("Plan.txt"));
        };
        // How much a pass sent, and what it couldn't sync.
        let pass = async || {
            PROBLEMS.lock().unwrap().clear();
            let before = WRITES.load(Ordering::Relaxed);
            sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
            (WRITES.load(Ordering::Relaxed) - before, PROBLEMS.lock().unwrap().len())
        };
        write("alt");
        assert_eq!(pass().await.1, 0);
        let looked = remote.tree().await.unwrap();
        remote.upload(Some(base), "Plan.txt", b"dort".to_vec(), now()).await.unwrap();
        write("hier");
        for (sent, problems) in [(1, 0), (1, 0), (1, 0), (0, 1), (0, 1)] {
            REMOTE_SEQ.lock().unwrap().insert(drive, 7);
            TREES.lock().unwrap().insert(drive, (7, WRITES.load(Ordering::Relaxed), std::time::Instant::now(), Arc::clone(&looked)));
            assert_eq!(pass().await, (sent, problems));
        }
        REMOTE_SEQ.lock().unwrap().clear();
        // Later it is tried again.
        let name = shown(&pair, "Plan.txt");
        let ago = std::time::Instant::now().checked_sub(INTERVAL * 3).unwrap();
        assert_eq!(REFUSED.lock().unwrap().insert(name.clone(), (3, ago)).unwrap().0, 3);
        assert_eq!(pass().await.1, 0);
        assert!(!REFUSED.lock().unwrap().contains_key(&name));
        let (_, there) = tree(&remote, &format!("Refused {}", run())).await;
        assert_eq!(there.into_keys().collect::<Vec<_>>(), walk_local(&local, &mut Vec::new()).into_keys().collect::<Vec<_>>());
        assert_eq!(std::fs::read_to_string(local.join("Plan.txt")).unwrap(), "dort");
        assert_eq!(std::fs::read_to_string(local.join(conflict_name("Plan.txt", &computer_name()))).unwrap(), "hier");
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A document of the web app can have the name of a file: both are in the
    /// drive, the file is on the computer.
    #[tokio::test]
    #[ignore]
    async fn a_document_has_the_name_of_a_file() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-document-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        let base = remote.folder(None, &format!("Document {}", run()), None).await.unwrap();
        let pair = Pair { id: format!("document-{}", run()), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
        for name in ["Film", "Plan"] {
            remote.req.json("POST", "/cloud/doc", "", Some(&json!({ "drive": drive, "parent": base, "name": name }))).await.unwrap();
        }
        // The files in the drive; the documents are always there.
        let there = async || {
            let items = remote.items(Some(base)).await.unwrap();
            assert_eq!(items.iter().filter(|i| i["kind"] == "doc").count(), 2);
            items.iter().filter(|i| i["kind"] == "file").map(|i| (i["name"].as_str().unwrap().to_string(), i["size"].as_u64().unwrap())).collect::<BTreeMap<_, _>>()
        };
        let pass = async || {
            PROBLEMS.lock().unwrap().clear();
            let before = WRITES.load(Ordering::Relaxed);
            sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
            assert_eq!(*PROBLEMS.lock().unwrap(), []);
            WRITES.load(Ordering::Relaxed) - before
        };
        std::fs::create_dir_all(&local).unwrap();
        // New, and then changed.
        for more in [1, 2] {
            let files = BTreeMap::from([("Film".to_string(), MAX_FILE + more), ("Plan".to_string(), more)]);
            for (name, size) in &files {
                std::fs::write(local.join(name), vec![7; *size as usize]).unwrap();
                age(&local.join(name));
            }
            assert!(pass().await > 0);
            assert_eq!(there().await, files);
            assert_eq!(pass().await, 0);
        }
        std::fs::remove_file(local.join("Plan")).unwrap();
        pass().await;
        assert_eq!(there().await.into_keys().collect::<Vec<_>>(), ["Film"]);
        remote.delete(base).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Two of one name in a folder, which the drive allows: one of them is on
    /// the computer, a change of it stays, and nothing of the other gets lost.
    #[tokio::test]
    #[ignore]
    async fn two_of_one_name_lose_nothing() {
        let Some((account, password)) = signed_in() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-twice-{}", run()));
        let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
        let write = |rel: &str, text: &str| {
            let p = local.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            age(&p);
        };
        write("a.txt", "erste");
        write("b.txt", "zweite!");
        write("Fotos/x.jpg", "x");
        let name = format!("Twice {}", run());
        let pair = Pair { id: format!("twice-{}", run()), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let (base, t0) = tree(&remote, &name).await;
        // All files in the drive, also those behind another one.
        let there = async || {
            let all = remote.tree().await.unwrap();
            let folders: HashSet<Option<i64>> = all.items.iter().filter(|i| i["parent"].as_i64() == base).map(|i| i["id"].as_i64()).chain([base]).collect();
            let mut out = Vec::new();
            for it in all.items.iter().filter(|i| i["kind"] == "file" && folders.contains(&i["parent"].as_i64())) {
                let id = it["id"].as_i64().unwrap();
                out.push((id, format!("{}={}", it["name"].as_str().unwrap(), String::from_utf8(remote.download(id).await.unwrap()).unwrap())));
            }
            out.sort_by(|a, b| a.1.cmp(&b.1));
            out
        };
        let here = || {
            let mut out: Vec<String> = walk_local(&local, &mut Vec::new()).iter().filter(|(_, n)| !n.folder).map(|(p, _)| format!("{p}={}", std::fs::read_to_string(local.join(p)).unwrap())).collect();
            out.sort();
            out
        };
        // The paths that have a problem at the end.
        let passes = async || {
            for _ in 0..3 {
                PROBLEMS.lock().unwrap().clear();
                sync_pair(&remote, &pair, &none, &state).await.unwrap();
            }
            PROBLEMS.lock().unwrap().iter().map(|(p, _)| p.rsplit(['/', '\\']).next().unwrap().to_string()).collect::<Vec<_>>()
        };
        let rename = async |item: i64, name: &str| remote.req.json("POST", "/cloud/rename", "", Some(&json!({ "item": item, "name": name }))).await.unwrap();
        let (a, b, x) = (t0["a.txt"].id, t0["b.txt"].id, t0["Fotos/x.jpg"].id);
        let is = |all: &[(i64, &str)]| all.iter().map(|(id, f)| (*id, f.to_string())).collect::<Vec<_>>();

        // One gets the name of the other: both stay as they are here, and
        // the person is told.
        rename(a, "b.txt").await;
        assert_eq!(passes().await, ["b.txt"]);
        assert_eq!(there().await, is(&[(a, "b.txt=erste"), (b, "b.txt=zweite!"), (x, "x.jpg=x")]));
        assert_eq!(here(), ["Fotos/x.jpg=x", "a.txt=erste", "b.txt=zweite!"]);
        // A change here stays, and doesn't go to the other one.
        tokio::time::sleep(Duration::from_secs(2)).await;
        write("b.txt", "geändert");
        assert_eq!(passes().await, ["b.txt"]);
        assert_eq!(here(), ["Fotos/x.jpg=x", "a.txt=erste", "b.txt=geändert"]);
        let all = there().await;
        assert_eq!(all.iter().map(|(_, f)| f.as_str()).collect::<Vec<_>>(), ["b.txt=erste", "b.txt=geändert", "x.jpg=x"]);
        assert_eq!(all[0].0, a);
        // Told apart again.
        rename(a, "c.txt").await;
        assert_eq!(passes().await, [""; 0]);
        assert_eq!(here(), ["Fotos/x.jpg=x", "b.txt=geändert", "c.txt=erste"]);

        // A second folder of the same name: what is in both is in one here,
        // and each file goes back to where it is.
        let more = remote.req.json("POST", "/cloud/folder", "", Some(&json!({ "drive": drive, "parent": base, "name": "Fotos 2" }))).await.unwrap()["id"].as_i64().unwrap();
        let y = remote.upload(Some(more), "y.jpg", b"y".to_vec(), now()).await.unwrap().0;
        let other = remote.upload(Some(more), "x.jpg", b"anderes".to_vec(), now()).await.unwrap().0;
        rename(more, "Fotos").await;
        assert_eq!(passes().await, ["x.jpg"]);
        assert!(here().contains(&"Fotos/x.jpg=x".to_string()) && here().contains(&"Fotos/y.jpg=y".to_string()), "{:?}", here());
        tokio::time::sleep(Duration::from_secs(2)).await;
        write("Fotos/x.jpg", "x neu");
        write("Fotos/y.jpg", "y neu");
        write("Fotos/z.jpg", "z");
        passes().await;
        let all = there().await;
        for (id, f) in [(x, "x.jpg=x neu"), (y, "y.jpg=y neu"), (other, "x.jpg=anderes")] {
            assert!(all.contains(&(id, f.to_string())), "{f} in {all:?}");
        }
        assert_eq!(all.iter().filter(|(_, f)| f.contains(".jpg=")).count(), 4, "{all:?}");
        for f in ["Fotos/x.jpg=x neu", "Fotos/y.jpg=y neu", "Fotos/z.jpg=z"] {
            assert!(here().contains(&f.to_string()), "{f} in {:?}", here());
        }
        // Deleted here: that one goes, and the other one comes.
        std::fs::remove_file(local.join("Fotos/x.jpg")).unwrap();
        assert_eq!(passes().await, [""; 0]);
        assert!(here().contains(&"Fotos/x.jpg=anderes".to_string()), "{:?}", here());
        assert!(!there().await.iter().any(|(id, _)| *id == x));
        remote.delete(base.unwrap()).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    #[ignore]
    async fn profile_folder_deleted_online_is_uploaded_again() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let tmp = std::env::temp_dir().join(format!("ondura-drive-pf-{}", run()));
        let local = tmp.join("Bilder");
        let state = tmp.join("state");
        std::fs::create_dir_all(&local).unwrap();
        for f in ["a.jpg", "b.jpg"] {
            std::fs::write(local.join(f), f.as_bytes()).unwrap();
            age(&local.join(f));
        }
        let name = format!("ProfilTest {}", run());
        let pair = Pair { id: "pictures".into(), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let (base, t0) = tree(&remote, &name).await;
        assert!(t0.contains_key("a.jpg"));
        // Marked as this computer's Pictures folder, and guarded.
        let top = remote.items(None).await.unwrap();
        let it = top.iter().find(|i| i["id"].as_i64() == base).unwrap();
        assert_eq!(it["profile"]["kind"], "pictures");
        assert!(remote.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": base }))).await.is_err());

        // Released and deleted online anyway: the files stay on the computer
        // and go up again.
        remote.req.json("POST", "/cloud/profile-folder", "", Some(&json!({ "item": base, "device": computer_name(), "on": false }))).await.unwrap();
        remote.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": base }))).await.unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert!(local.join("a.jpg").exists() && local.join("b.jpg").exists());
        let (base2, t1) = tree(&remote, &name).await;
        assert_ne!(base2, base);
        assert!(t1.contains_key("a.jpg") && t1.contains_key("b.jpg"));

        remote.req.json("POST", "/cloud/profile-folder", "", Some(&json!({ "item": base2, "device": computer_name(), "on": false }))).await.unwrap();
        remote.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": base2 }))).await.unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn notices_open_their_app() {
        assert_eq!(notice_app("/meet#c=4"), "meet");
        assert_eq!(notice_app("/sites/3/Docs"), "sites");
        assert_eq!(notice_app("/sharepoint/3/Docs"), "sites");
        assert_eq!(notice_app("/tasks#plan=7"), "planner");
        assert_eq!(notice_app("/tasks"), "tasks");
        assert_eq!(notice_app("/calendar?ev=1"), "calendar");
        assert_eq!(notice_app("/files#doc=2"), "sites");
        assert_eq!(notice_app("/mail#m=9"), "mail");
        assert_eq!(notice_file("/files#open=42"), Some(42));
        assert_eq!(notice_file("/files#doc=2"), None);
        assert!(notice_text("doc_shared", "Anna", "Bericht").contains("Bericht"));
        assert_eq!(notice_text("something_new", "Anna", "X"), "Anna: X");
        assert_eq!(notice_text("something_new", "", "X"), "X");
    }

    #[test]
    fn names_that_leave_the_folder_are_not_synced() {
        let items: Vec<Value> = serde_json::from_value(json!([
            { "id": 1, "parent": null, "name": "Berichte", "kind": "folder" },
            { "id": 2, "parent": 1, "name": "q1.pdf", "kind": "file", "size": 3 },
            { "id": 3, "parent": 1, "name": "..", "kind": "folder" },
            { "id": 4, "parent": 3, "name": "start.bat", "kind": "file" },
            { "id": 5, "parent": null, "name": "../../start.bat", "kind": "file" },
            { "id": 6, "parent": null, "name": "..\\..\\start.bat", "kind": "file" },
            { "id": 7, "parent": null, "name": "a\nb.txt", "kind": "file" },
            { "id": 8, "parent": null, "name": "", "kind": "file" }
        ]))
        .unwrap();
        let tree = RemoteTree::of(&items, None, &HashSet::new());
        assert_eq!(tree.nodes.into_keys().collect::<Vec<_>>(), ["Berichte", "Berichte/q1.pdf"]);
        // Shown to the person, with the reason.
        assert_eq!(tree.unfit.len(), 5, "{:?}", tree.unfit);
    }

    #[test]
    fn an_item_below_itself_ends() {
        let items: Vec<Value> = serde_json::from_value(json!([
            { "id": 1, "parent": 2, "name": "a", "kind": "folder" },
            { "id": 2, "parent": 1, "name": "b", "kind": "folder" },
            { "id": 3, "parent": 2, "name": "c.txt", "kind": "file" },
            { "id": 4, "parent": 4, "name": "d", "kind": "folder" }
        ]))
        .unwrap();
        let paths = |base| RemoteTree::of(&items, base, &HashSet::new()).nodes.into_keys().collect::<Vec<_>>();
        assert_eq!(paths(Some(1)), ["b", "b/a", "b/c.txt"]);
        assert_eq!(paths(Some(4)), ["d"]);
        assert!(paths(None).is_empty());
    }

    #[test]
    fn of_two_with_one_name_the_synced_one_is_here() {
        let items: Vec<Value> = serde_json::from_value(json!([
            { "id": 1, "parent": null, "name": "Fotos", "kind": "folder" },
            { "id": 7, "parent": 1, "name": "a.jpg", "kind": "file", "size": 1 },
            { "id": 9, "parent": null, "name": "Fotos", "kind": "folder" },
            { "id": 3, "parent": 9, "name": "a.jpg", "kind": "file", "size": 2 },
            { "id": 4, "parent": 9, "name": "b.jpg", "kind": "file", "size": 1 },
            { "id": 5, "parent": null, "name": "Plan", "kind": "file", "size": 1 },
            { "id": 6, "parent": null, "name": "Plan", "kind": "folder" },
            { "id": 8, "parent": 6, "name": "c.txt", "kind": "file", "size": 1 }
        ]))
        .unwrap();
        let with = |seen: &[(&str, i64)]| {
            let mut tree = RemoteTree::of(&items, None, &HashSet::new());
            tree.stay_with(&seen.iter().map(|(p, id)| (p.to_string(), Seen { id: *id, folder: false, size: 0, r: 0, l: 0, c: None })).collect());
            let out: Vec<String> = tree.left_out().map(|(p, n)| format!("{p} {}", n.id)).collect();
            (tree.nodes.iter().map(|(p, n)| format!("{p} {} in {}", n.id, n.parent.unwrap_or(0))).collect::<Vec<_>>(), out)
        };
        // The older ones, wherever they are in the list. A folder is no
        // problem, what is in both is here.
        let (here, out) = with(&[]);
        assert_eq!(here, ["Fotos 1 in 0", "Fotos/a.jpg 3 in 9", "Fotos/b.jpg 4 in 9", "Plan 5 in 0"]);
        assert_eq!(HashSet::<String>::from_iter(out), HashSet::from(["Fotos/a.jpg 7".into(), "Plan 6".into()]));
        // Those synced so far.
        let (here, out) = with(&[("Fotos", 9), ("Fotos/a.jpg", 7), ("Plan", 6)]);
        assert_eq!(here, ["Fotos 9 in 0", "Fotos/a.jpg 7 in 1", "Fotos/b.jpg 4 in 9", "Plan 6 in 0", "Plan/c.txt 8 in 6"]);
        assert_eq!(HashSet::<String>::from_iter(out), HashSet::from(["Fotos/a.jpg 3".into(), "Plan 5".into()]));
    }

    fn here(names: &[&str]) -> BTreeMap<String, LocalNode> {
        names.iter().map(|n| (n.to_string(), LocalNode { folder: !n.contains('.'), size: 1, mtime: 1, born: 0, cloud: LocalState::default() })).collect()
    }

    fn there(names: &[&str]) -> BTreeMap<String, RemoteNode> {
        names.iter().enumerate().map(|(i, n)| (n.to_string(), RemoteNode { id: i as i64 + 1, parent: None, folder: !n.contains('.'), size: 1, updated: 1, contents: None, behind: false })).collect()
    }

    fn known(names: &[&str]) -> HashMap<String, Seen> {
        names.iter().map(|n| (n.to_string(), Seen { id: 1, folder: !n.contains('.'), size: 1, r: 1, l: 1, c: None })).collect()
    }

    #[test]
    fn names_that_differ_only_in_case() {
        // Windows: only one of them has room. The one that is here stays,
        // the other is neither written over it nor taken for deleted.
        let mut r = there(&["Docs", "Docs/a.txt", "PLAN.docx", "docs", "docs/b.txt", "docs/tief", "docs/tief/c.txt", "plan.docx"]);
        let mut seen = known(&["PLAN.docx", "plan.docx", "docs", "docs/b.txt", "docs/alt.txt"]);
        let out = one_spelling(&here(&["Docs", "Docs/b.txt", "plan.docx"]), &mut r, &mut seen);
        // Someone's new "Docs" doesn't take the place of the "docs" synced so far.
        assert_eq!(out, ["Docs", "PLAN.docx"]);
        assert_eq!(r.into_keys().collect::<Vec<_>>(), ["docs", "docs/b.txt", "docs/tief", "docs/tief/c.txt", "plan.docx"]);
        assert!(!seen.contains_key("PLAN.docx") && seen.contains_key("plan.docx") && seen.contains_key("docs/alt.txt"));

        // Synced before, else found here, else the first.
        let mut r = there(&["A.txt", "a.txt", "B.txt", "b.txt", "C.txt", "c.txt"]);
        let out = one_spelling(&here(&["c.txt"]), &mut r, &mut known(&["b.txt"]));
        assert_eq!(out, ["B.txt", "C.txt", "a.txt"]);
        // Different names are not touched.
        let mut r = there(&["Straße.txt", "Strasse.txt", "Übersicht", "Übersicht/x.txt"]);
        assert!(one_spelling(&here(&[]), &mut r, &mut known(&[])).is_empty() && r.len() == 4);
        let mut r = there(&["ÜBERSICHT", "Übersicht"]);
        assert_eq!(one_spelling(&here(&[]), &mut r, &mut known(&[])), ["Übersicht"]);
    }

    #[test]
    fn another_spelling_here_is_the_same_file() {
        let r = there(&["Projekte", "Projekte/Plan.docx", "Projekte/Alt"]);
        let l = as_in_drive(here(&["PROJEKTE", "PROJEKTE/plan.docx", "PROJEKTE/neu.txt", "PROJEKTE/ALT", "PROJEKTE/ALT/x.txt", "Notiz.txt"]), &r);
        assert_eq!(l.into_keys().collect::<Vec<_>>(), ["Notiz.txt", "Projekte", "Projekte/Alt", "Projekte/Alt/x.txt", "Projekte/Plan.docx", "Projekte/neu.txt"]);
        // Both spellings are here (a folder that tells them apart).
        let l = as_in_drive(here(&["a.txt", "A.txt"]), &there(&["a.txt"]));
        assert_eq!(l.into_keys().collect::<Vec<_>>(), ["A.txt", "a.txt"]);
    }

    #[test]
    fn asks_the_disk_before_it_writes_or_deletes() {
        let dir = std::env::temp_dir().join(format!("ondura-drive-found-{}", run()));
        std::fs::create_dir_all(dir.join("Projekte/Alt")).unwrap();
        std::fs::write(dir.join("Projekte/Plan.txt"), b"eins").unwrap();
        let l = walk_local(&dir, &mut Vec::new());
        let (plan, full) = (&l["Projekte/Plan.txt"], dir.join("Projekte/Plan.txt"));
        assert!(as_found(&full, Some(plan)) && !as_found(&full, None));
        assert!(as_found(&dir.join("Projekte/Neu.txt"), None) && !as_found(&dir.join("Projekte/Neu.txt"), Some(plan)));
        assert!(as_found(&dir.join("Projekte"), Some(&l["Projekte"])) && !as_found(&dir.join("Projekte"), Some(plan)));
        assert!(!folds_case(&dir, &l) || cfg!(any(windows, target_os = "macos")));
        // Written to since: neither replaced nor deleted.
        std::fs::write(&full, b"zwei!").unwrap();
        assert!(!as_found(&full, Some(plan)));
        remove_known(&dir, "Projekte", &l).unwrap();
        assert!(full.exists() && !dir.join("Projekte/Alt").exists());
        let l = walk_local(&dir, &mut Vec::new());
        remove_known(&dir, "Projekte", &l).unwrap();
        assert!(!dir.join("Projekte").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// A folder that is to be online only from now on, or a shortcut that
    /// goes: what isn't in the drive isn't deleted with it.
    #[test]
    fn only_what_is_in_the_drive_goes() {
        let dir = std::env::temp_dir().join(format!("ondura-drive-off-{}", run()));
        for f in ["a.txt", "Tief/b.txt", "Tief/.DS_Store", "Leer/Thumbs.db", "Laden/film.crdownload", "Laden/c.txt"] {
            let f = dir.join("Ordner").join(f);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, b"x").unwrap();
        }
        let seen: HashMap<String, Seen> = walk_local(&dir, &mut Vec::new()).into_iter().map(|(p, n)| (p, Seen { id: 1, folder: n.folder, size: n.size, r: 1, l: n.mtime, c: None })).collect();
        let known = all_uploaded(&seen, "Ordner", &dir, "Ordner").unwrap();
        // Saved this moment.
        std::fs::write(dir.join("Ordner/a.txt"), b"neu").unwrap();
        remove_known(&dir, "Ordner", &known).unwrap();
        assert_eq!(std::fs::read(dir.join("Ordner/a.txt")).unwrap(), b"neu");
        assert!(dir.join("Ordner/Laden/film.crdownload").exists() && !dir.join("Ordner/Laden/c.txt").exists());
        assert!(!dir.join("Ordner/Tief").exists() && !dir.join("Ordner/Leer").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Reading a pipe would wait for somebody to write to it.
    #[cfg(unix)]
    #[test]
    fn pipes_are_left_alone() {
        use std::os::unix::ffi::OsStrExt;
        let dir = std::env::temp_dir().join(format!("ondura-drive-pipe-{}", run()));
        std::fs::create_dir_all(&dir).unwrap();
        let pipe = std::ffi::CString::new(dir.join("Leitung").as_os_str().as_bytes()).unwrap();
        // SAFETY: a path that ends with a zero.
        assert_eq!(unsafe { libc::mkfifo(pipe.as_ptr(), 0o600) }, 0);
        let mut unfit = Vec::new();
        assert!(walk_local(&dir, &mut unfit).is_empty() && unfit.is_empty());
        // Nor taken for deleted, when there was a file of that name.
        assert!(!as_found(&dir.join("Leitung"), None));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_lead_nowhere() {
        let dir = std::env::temp_dir().join(format!("ondura-drive-link-{}", run()));
        std::fs::create_dir_all(dir.join("Sync/Ordner")).unwrap();
        std::fs::create_dir_all(dir.join("Woanders")).unwrap();
        std::os::unix::fs::symlink(dir.join("Woanders"), dir.join("Sync/Verweis")).unwrap();
        let root = dir.join("Sync");
        assert!(behind_link(&root, "Verweis/x.txt") && behind_link(&root, "Verweis/a/b.txt"));
        assert!(!behind_link(&root, "Ordner/x.txt") && !behind_link(&root, "Verweis") && !behind_link(&root, "Neu/x.txt"));
        // Not in the tree, but something is there.
        assert!(!walk_local(&root, &mut Vec::new()).contains_key("Verweis") && !as_found(&root.join("Verweis"), None));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn names_the_drive_cannot_hold_stay_here() {
        use std::os::unix::ffi::OsStrExt;
        let dir = std::env::temp_dir().join(format!("ondura-drive-unfit-{}", run()));
        std::fs::create_dir_all(dir.join("Ordner")).unwrap();
        for name in [&b"gut.txt"[..], b"a\\b.txt", b"zeile\n.txt", b"latin-\xfc.txt"] {
            std::fs::write(dir.join("Ordner").join(std::ffi::OsStr::from_bytes(name)), b"x").unwrap();
        }
        let mut unfit = Vec::new();
        let l = walk_local(&dir, &mut unfit);
        assert_eq!(l.into_keys().collect::<Vec<_>>(), ["Ordner", "Ordner/gut.txt"]);
        assert_eq!(unfit.len(), 3);
        // Such a folder isn't removed as if everything in it were in the drive.
        let seen = known(&["Ordner/gut.txt"]);
        assert!(all_uploaded(&seen, "Ordner", &dir, "Ordner").is_err());
        assert!(all_uploaded(&seen, "", &dir, "..").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn library_folder_names() {
        assert_eq!(safe_name("Team: Dokumente/2026"), "Team_ Dokumente_2026");
        assert_eq!(safe_name("  Projekt. "), "Projekt");
        assert_eq!(safe_name("???"), "___");
        assert_eq!(safe_name(""), "Library");
    }

    /// What the window shows while `work` runs: how far each transfer was.
    async fn watched<T>(work: impl Future<Output = T>) -> (T, Vec<transfers::Transfer>) {
        let over = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop = over.clone();
        let watch = std::thread::spawn(move || {
            let mut all: Vec<transfers::Transfer> = Vec::new();
            while !stop.load(Ordering::Relaxed) {
                let s = transfers::shown(Status { state: "checking", ..Default::default() });
                assert_eq!(s.state, if s.transfers.is_empty() && s.pending.is_none() { "checking" } else { "syncing" });
                all.extend(s.transfers.into_iter().filter(|t| t.done > 0));
                all.dedup();
                std::thread::sleep(Duration::from_millis(2));
            }
            all
        });
        let done = work.await;
        over.store(true, Ordering::Relaxed);
        (done, watch.join().unwrap())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore]
    async fn sends_big_files_in_pieces() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };

        let tmp = std::env::temp_dir().join(format!("ondura-drive-big-{}", run()));
        let local = tmp.join("Videos");
        let state = tmp.join("state");
        std::fs::create_dir_all(&local).unwrap();
        // 150 MB: three pieces.
        let size = 150 * 1024 * 1024;
        let data: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
        std::fs::write(local.join("Film.mp4"), &data).unwrap();
        age(&local.join("Film.mp4"));
        let name = format!("BigTest {}", run());
        let pair = Pair { id: "documents".into(), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();
        // The window can follow it: always more, up to all of it.
        let follows = |all: &[transfers::Transfer], kind: &str| {
            let mine: Vec<u64> = all.iter().filter(|t| t.kind == kind && t.path == "Film.mp4" && t.size == size as u64).map(|t| t.done).collect();
            assert!(mine.len() > 5 && mine.is_sorted() && mine[0] < size as u64 / 2 && mine.last().is_some_and(|n| *n > size as u64 / 2), "{kind}: {mine:?}");
        };
        let (n, shown) = watched(sync_pair(&remote, &pair, &none, &state)).await;
        assert_eq!(n.unwrap(), 1);
        follows(&shown, "upload");
        let (_, t) = tree(&remote, &name).await;
        assert_eq!(t["Film.mp4"].size, size as u64);
        assert!(!t.keys().any(|k| k.contains(".ondura-upload")), "no hidden piece left");
        assert_eq!(remote.download(t["Film.mp4"].id).await.unwrap(), data);
        // Another computer gets it written straight to disk.
        let other = Pair { id: "documents".into(), drive: None, base: None, local: tmp.join("Anderer"), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let (n, shown) = watched(sync_pair(&remote, &other, &none, &tmp.join("state2"))).await;
        n.unwrap();
        follows(&shown, "download");
        assert_eq!(transfers::shown(Status::default()).transfers, []);
        assert!(std::fs::read(tmp.join("Anderer/Film.mp4")).unwrap() == data, "downloaded intact");
        assert!(!std::fs::read_dir(tmp.join("Anderer")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".partial")));

        // Changed: the new content takes the old one's place.
        let mut changed = data.clone();
        changed[size - 1] = 7;
        std::fs::write(local.join("Film.mp4"), &changed).unwrap();
        age(&local.join("Film.mp4"));
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let (_, t2) = tree(&remote, &name).await;
        assert_eq!(t2.len(), 1);
        assert_eq!(remote.download(t2["Film.mp4"].id).await.unwrap().last(), Some(&7));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    #[ignore]
    async fn syncs_a_folder_both_ways() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };

        let tmp = std::env::temp_dir().join(format!("ondura-drive-live-{}", run()));
        let local = tmp.join("Dokumente");
        let state = tmp.join("state");
        std::fs::create_dir_all(local.join("Projekt")).unwrap();
        std::fs::write(local.join("Plan.txt"), b"eins").unwrap();
        std::fs::write(local.join("Projekt/Notiz.txt"), b"notiz").unwrap();
        age(&local.join("Plan.txt"));
        age(&local.join("Projekt/Notiz.txt"));
        let name = format!("SyncTest {}", run());
        let pair = Pair { id: "documents".into(), drive: None, base: None, local: local.clone(), remote: Some(name.clone()), virt: false, kept: Vec::new() };
        let none = HashSet::new();

        // 1. Local files go up.
        assert_eq!(sync_pair(&remote, &pair, &none, &state).await.unwrap(), 2);
        let (base, t) = tree(&remote, &name).await;
        assert!(t["Projekt"].folder);
        assert_eq!(t["Plan.txt"].size, 4);
        // A second pass changes nothing.
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(tree(&remote, &name).await.1["Plan.txt"].id, t["Plan.txt"].id);

        // 2. Changed and deleted in the drive: comes down (and the server
        // reports the change at once).
        let seq = remote.wait(None).await.unwrap().unwrap();
        tokio::time::sleep(Duration::from_millis(1100)).await;
        remote.upload(base, "Plan.txt", b"zwei!".to_vec(), now()).await.unwrap();
        let t0 = std::time::Instant::now();
        assert_ne!(remote.wait(Some(seq)).await.unwrap(), Some(seq));
        assert!(t0.elapsed() < Duration::from_secs(5));
        remote.delete(t["Projekt/Notiz.txt"].id).await.unwrap();
        remote.upload(t.get("Projekt").map(|n| n.id), "Neu.txt", b"neu".to_vec(), now()).await.unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(std::fs::read(local.join("Plan.txt")).unwrap(), b"zwei!");
        assert!(!local.join("Projekt/Notiz.txt").exists());
        assert_eq!(std::fs::read(local.join("Projekt/Neu.txt")).unwrap(), b"neu");

        // 3. Changed on both sides: both are kept.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        remote.upload(base, "Plan.txt", b"im Drive".to_vec(), now()).await.unwrap();
        std::fs::write(local.join("Plan.txt"), b"am Computer").unwrap();
        age(&local.join("Plan.txt"));
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let other = conflict_name("Plan.txt", &computer_name());
        assert_eq!(std::fs::read(local.join("Plan.txt")).unwrap(), b"im Drive");
        assert_eq!(std::fs::read(local.join(&other)).unwrap(), b"am Computer");
        assert!(tree(&remote, &name).await.1.contains_key(&other));

        // 4. Deleted on the computer: deleted in the drive.
        std::fs::remove_dir_all(local.join("Projekt")).unwrap();
        std::fs::remove_file(local.join(&other)).unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        let t = tree(&remote, &name).await.1;
        assert!(!t.contains_key("Projekt") && !t.contains_key(&other), "{:?}", t.keys().collect::<Vec<_>>());
        assert!(t.contains_key("Plan.txt"));

        remote.req.json("POST", "/cloud/profile-folder", "", Some(&json!({ "item": base, "device": computer_name(), "on": false }))).await.unwrap();
        remote.delete(base.unwrap()).await.unwrap();
        std::fs::remove_dir_all(tmp).unwrap();
    }
}

/// The life of one computer: settings, profile folders and the Ondura
/// folder change, and nothing may get lost by it. A process of its own
/// (`cargo test … settings_delete_nothing -- --ignored`), it sets up Ondura
/// Drive as the program does.
#[cfg(all(test, not(windows)))]
mod life {
    use super::*;

    struct Pc {
        tmp: PathBuf,
        hub: Arc<Hub>,
        account: crate::ondura_account::OnduraAccount,
        password: String,
        drive: i64,
    }

    impl Pc {
        async fn pass(&self) {
            for _ in 0..3 {
                sync_all(&self.hub.dir).await.unwrap();
                if !moves::waiting(&self.hub.dir) {
                    return;
                }
            }
            panic!("folders wait for ever");
        }

        async fn set(&self, change: Value) {
            drive_configure(change.as_object().unwrap().clone()).await.unwrap();
        }

        fn remote(&self) -> Remote<'_> {
            Remote { req: Request { account: &self.account, password: self.password.clone() }, drive: self.drive }
        }

        /// Everything in the drive; what is in the recycle bin.
        async fn there(&self) -> (Vec<String>, Vec<String>) {
            let r = self.remote();
            let bin = r.req.json("GET", "/cloud/trash", &query(&[("drive", self.drive.to_string())]), None).await.unwrap();
            (r.walk(None, &HashSet::new()).await.unwrap().nodes.into_keys().collect(), bin["items"].as_array().unwrap().iter().map(|i| i["name"].as_str().unwrap().to_string()).collect())
        }

        fn write(&self, rel: &str, text: &str) {
            let p = self.tmp.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            std::fs::File::options().write(true).open(&p).unwrap().set_modified(SystemTime::now() - Duration::from_secs(3600)).unwrap();
        }

        fn read(&self, rel: &str) -> String {
            std::fs::read_to_string(self.tmp.join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
        }

        fn documents(&self) -> PathBuf {
            cloud::known_folder("documents").unwrap()
        }

        async fn nothing_lost(&self, all: &[String], when: &str) {
            let (there, bin) = self.there().await;
            let lost: Vec<&String> = all.iter().filter(|p| !there.contains(p)).collect();
            assert!(lost.is_empty() && bin.is_empty(), "{when}: gone {lost:?}, in the recycle bin {bin:?}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn settings_delete_nothing() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else { return };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let tmp = std::env::temp_dir().join(format!("ondura-life-{}", std::process::id()));
        // Bookmarks, menus and autostart go there as well.
        // SAFETY: nothing else runs in this process.
        unsafe {
            for name in ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"] {
                std::env::set_var(name, tmp.join("home"));
            }
        }
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(Arc::clone(&store), secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let drive = personal_drive(&Request { account: &account, password: password.clone() }).await.unwrap();
        let hub = Arc::new(Hub { store, dir: tmp.join("state"), status: Mutex::new(Status::default()), wake: Notify::new(), app: Mutex::new(None) });
        assert!(HUB.set(Arc::clone(&hub)).is_ok(), "runs in a process of its own");
        let pc = Pc { tmp: tmp.clone(), hub, account, password, drive };
        // An empty drive to begin with.
        let r = pc.remote();
        for i in r.items(None).await.unwrap() {
            // Of a run before this one: backed-up folders can't be deleted.
            for (kind, _) in profile_names() {
                report_profile_folder(&r, kind, i["id"].as_i64().unwrap(), false).await;
            }
            r.delete(i["id"].as_i64().unwrap()).await.unwrap();
        }
        r.req.json("POST", "/cloud/trash/empty", "", Some(&json!({ "drive": drive }))).await.unwrap();

        for (id, name) in [("desktop", "Desktop"), ("documents", "Documents"), ("pictures", "Pictures"), ("music", "Music"), ("videos", "Videos")] {
            std::fs::create_dir_all(tmp.join("home").join(name)).unwrap();
            cloud::set_known_folder(id, &tmp.join("home").join(name)).unwrap();
        }
        let names: BTreeMap<&str, String> = profile_names().into_iter().collect();
        let docs = names["documents"].clone();
        // Another computer backed up its documents before.
        let up = r.folder(None, &docs, None).await.unwrap();
        for i in 0..30 {
            r.upload(Some(up), &format!("alt {i}.txt"), format!("alt {i}").into_bytes(), now() - 9000).await.unwrap();
        }
        r.folder(Some(up), "Leer", None).await.unwrap();

        // Set up without a backup: the folder comes into the Ondura folder.
        let root = tmp.join("disk/OnduraDrive");
        pc.set(json!({ "account": key, "root": root, "autostart": false })).await;
        pc.pass().await;
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/alt 3.txt")), "alt 3");

        // Backed up where it is, as up to 1.1.110. The copy in the Ondura
        // folder goes, and is no problem either.
        for i in 0..30 {
            pc.write(&format!("home/Documents/P/{i}.txt"), &format!("hier {i}"));
        }
        std::fs::create_dir_all(tmp.join("home/Documents/P/.git/refs/heads")).unwrap();
        pc.write("home/Documents/alt 1.txt", "alt 1 von hier");
        pc.set(json!({ "documents": true })).await;
        pc.pass().await;
        pc.pass().await;
        assert_eq!(pc.hub.status.lock().unwrap().problems, []);
        // An older server gives files the time of their upload: newer than here.
        let dates = r.items(Some(up)).await.unwrap()[0]["contents"].is_i64();
        assert_eq!(pc.hub.status.lock().unwrap().newer.len(), usize::from(dates));
        drive_keep(Keep::Here, vec![tmp.join("home/Documents/alt 1.txt").to_string_lossy().into_owned()]).unwrap();
        pc.pass().await;
        pc.pass().await;
        assert!(!root.join(&docs).exists());
        assert_eq!(pc.read("home/Documents/alt 7.txt"), "alt 7");
        let all = pc.there().await.0;
        assert!(all.contains(&format!("{docs}/P/.git/refs/heads")) && all.len() >= 66, "{all:?}");
        pc.nothing_lost(&all, "backed up in place").await;

        // The update: what was written down has no place yet.
        for id in ["root", "documents"] {
            std::fs::remove_file(tmp.join(format!("state/{id}.place.json"))).unwrap();
        }
        cloud::MOVES.store(true, Ordering::Relaxed);
        pc.write("home/Documents/offline.txt", "geschrieben, als Ondura aus war");
        pc.pass().await;
        assert_eq!(pc.documents(), root.join(&docs));
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/P/3.txt")), "hier 3");
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/offline.txt")), "geschrieben, als Ondura aus war");
        assert_eq!(std::fs::read_link(tmp.join("home/Documents")).unwrap(), root.join(&docs), "nothing stays at the old place, and it leads to the new one");
        let moved = tree_ids(&pc).await;
        pc.pass().await;
        assert_eq!(moved, tree_ids(&pc).await, "nothing was uploaded again");
        let all = pc.there().await.0;
        assert!(all.contains(&format!("{docs}/offline.txt")));
        pc.nothing_lost(&all, "moved").await;

        // The moved folder is gone: it comes back.
        std::fs::remove_dir_all(root.join(&docs)).unwrap();
        pc.pass().await;
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/P/3.txt")), "hier 3");
        pc.nothing_lost(&all, "moved folder missing").await;

        // Another program takes it: stays there, and is synced there.
        let taken = tmp.join("home/Anderer Speicher/Dokumente");
        std::fs::create_dir_all(taken.parent().unwrap()).unwrap();
        std::fs::rename(root.join(&docs), &taken).unwrap();
        cloud::set_known_folder("documents", &taken).unwrap();
        pc.pass().await;
        pc.pass().await;
        assert_eq!(pc.documents(), taken);
        pc.write("home/Anderer Speicher/Dokumente/dort.txt", "dort");
        pc.pass().await;
        let all = pc.there().await.0;
        assert!(all.contains(&format!("{docs}/dort.txt")));
        pc.nothing_lost(&all, "taken by another program").await;

        // Off and on again: it moves once more, now from a folder another
        // cloud storage keeps, whose originals stay.
        *cloud::FOREIGN.lock().unwrap() = Some(tmp.join("home/Anderer Speicher"));
        pc.set(json!({ "documents": false })).await;
        pc.pass().await;
        assert_eq!(pc.documents(), taken);
        pc.set(json!({ "documents": true })).await;
        pc.pass().await;
        assert_eq!(pc.documents(), root.join(&docs));
        assert_eq!((pc.read("home/Anderer Speicher/Dokumente/dort.txt"), pc.read(&format!("disk/OnduraDrive/{docs}/dort.txt"))), ("dort".into(), "dort".into()));
        pc.pass().await;
        pc.nothing_lost(&all, "off and on").await;

        // Settings that change while a pass runs.
        for (i, change) in [json!({ "documents": false }), json!({ "excluded": [docs] }), json!({ "excluded": [] }), json!({ "documents": true }), json!({ "pictures": true }), json!({ "onDemand": false }), json!({ "paused": true }), json!({ "paused": false }), json!({ "root": tmp.join("disk2/OnduraDrive") }), json!({ "root": root }), json!({ "account": null }), json!({ "account": key, "documents": true })].into_iter().enumerate() {
            for f in 0..5 {
                pc.write(&format!("home/Pictures/{i} {f}.png"), "bild");
            }
            let dir = pc.hub.dir.clone();
            let running = tokio::spawn(async move { sync_all(&dir).await });
            tokio::time::sleep(Duration::from_millis(15 * i as u64)).await;
            pc.set(change.clone()).await;
            let _ = running.await;
            if !config().paused && config().account.is_some() {
                pc.pass().await;
                pc.pass().await;
            }
            pc.nothing_lost(&all, &format!("{change}")).await;
        }
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/P/3.txt")), "hier 3");

        // The disk is away, and back.
        std::fs::rename(tmp.join("disk"), tmp.join("away")).unwrap();
        assert!(sync_all(&pc.hub.dir).await.is_err());
        assert!(!tmp.join("disk").exists());
        std::fs::rename(tmp.join("away"), tmp.join("disk")).unwrap();
        pc.pass().await;
        pc.nothing_lost(&all, "disk away").await;

        // A file just saved goes up with the pass it starts, not only when
        // the timer comes round.
        watch_local(Arc::clone(&pc.hub));
        tokio::time::sleep(Duration::from_secs(1)).await;
        // Those of the settings, and that the folders are watched now.
        let _ = tokio::time::timeout(Duration::from_millis(100), pc.hub.wake.notified()).await;
        std::fs::write(root.join("Bildschirmfoto.png"), "gerade eben").unwrap();
        tokio::time::timeout(Duration::from_secs(10), pc.hub.wake.notified()).await.expect("noticed");
        pc.pass().await;
        assert!(pc.there().await.0.contains(&"Bildschirmfoto.png".to_string()));

        // The backup ends: the folder is where it was, with what is in it,
        // and the drive keeps everything.
        pc.set(json!({ "documents": false, "pictures": false })).await;
        pc.pass().await;
        assert!(pc.documents().starts_with(tmp.join("home")), "{:?}", pc.documents());
        assert_eq!(std::fs::read_to_string(pc.documents().join("P/3.txt")).unwrap(), "hier 3");
        assert_eq!(pc.read(&format!("disk/OnduraDrive/{docs}/P/3.txt")), "hier 3");
        pc.nothing_lost(&all, "backup ended").await;
        assert_eq!(pc.hub.status.lock().unwrap().problems, []);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    async fn tree_ids(pc: &Pc) -> Vec<(String, i64, Option<i64>)> {
        pc.remote().walk(None, &HashSet::new()).await.unwrap().nodes.into_iter().filter(|(_, n)| !n.folder).map(|(p, n)| (p, n.id, n.contents)).collect()
    }
}

/// Two computers on one account, doing this and that at random: files change,
/// folders are deleted, restored, renamed, lost with their disk, and passes
/// are cut off. What nobody deleted must not end up in the drive's recycle
/// bin. `ROUNDS` lives, from the number `SEED` on. Needs an account for
/// itself: it empties the recycle bin.
#[cfg(test)]
mod several {
    use super::*;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self, n: u64) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) % n
        }
    }

    fn account() -> Option<(crate::ondura_account::OnduraAccount, String)> {
        let spec = std::env::var("ONDURA_SERVER_TEST").ok()?;
        let (rest, password) = spec.rsplit_once(':')?;
        let (server, email) = rest.rsplit_once(':')?;
        let secrets: Arc<dyn ondura_mail_core::SecretStore> = Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(Arc::new(Store::open_in_memory().unwrap()), secrets);
        request(&crate::ondura_account::test_account(server, email, password)).ok()
    }

    fn old(path: &Path) {
        let _ = std::fs::File::options().write(true).open(path).unwrap().set_modified(SystemTime::now() - Duration::from_secs(60));
    }

    async fn bin(remote: &Remote<'_>) -> Vec<Value> {
        remote.req.json("GET", "/cloud/trash", &query(&[("drive", remote.drive.to_string())]), None).await.unwrap()["items"].as_array().cloned().unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn nothing_goes_that_nobody_deleted() {
        let Some((account, password)) = account() else { return };
        let req = Request { account: &account, password: password.clone() };
        let drive = personal_drive(&req).await.unwrap();
        let rounds: u64 = std::env::var("ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
        let first: u64 = std::env::var("SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
        for seed in first..first + rounds {
            let mut rng = Rng(seed * 7919);
            let mut log: Vec<String> = Vec::new();
            let remote = Remote { req: Request { account: &account, password: password.clone() }, drive };
            let _ = remote.req.json("POST", "/cloud/trash/empty", "", Some(&json!({ "drive": drive }))).await;
            let tmp = std::env::temp_dir().join(format!("ondura-fuzz-{}-{seed}", std::process::id()));
            let name = format!("Fuzz {} {seed}", std::process::id());
            let base = remote.req.json("POST", "/cloud/folder", "", Some(&json!({ "drive": drive, "parent": null, "name": name }))).await.unwrap()["id"].as_i64().unwrap();
            let pcs: Vec<(Pair, PathBuf)> = (0..2)
                .map(|n| (Pair { id: format!("fz{seed}-{n}"), drive: None, base: Some(base), local: tmp.join(format!("pc{n}/Dokumente")), remote: None, virt: false, kept: Vec::new() }, tmp.join(format!("pc{n}/state"))))
                .collect();
            for (p, _) in &pcs {
                std::fs::create_dir_all(&p.local).unwrap();
            }
            let repo = |root: &Path, n: u64| {
                let git = root.join(format!("repo{n}/.git"));
                for d in ["hooks", "objects/info", "objects/pack", "refs/heads", "refs/tags"] {
                    std::fs::create_dir_all(git.join(d)).unwrap();
                }
                for f in ["config", "index", "hooks/pre-commit", "objects/pack/p.pack", "packed-refs"] {
                    if !git.join(f).exists() {
                        std::fs::write(git.join(f), format!("{f}{}", if f == "index" { n } else { 0 })).unwrap();
                        old(&git.join(f));
                    }
                }
                std::fs::create_dir_all(root.join(format!("Leer{n}"))).unwrap();
            };
            // Both have some of it before the first sync.
            for (p, _) in &pcs {
                for n in 0..3 {
                    if rng.next(3) > 0 {
                        repo(&p.local, n);
                    }
                }
            }
            for step in 0..12 {
                log.push(format!("    {:?}", bin(&remote).await.iter().map(|i| i["name"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>()));
                let i = rng.next(2) as usize;
                let (p, _) = &pcs[i];
                let n = rng.next(4);
                let _ = std::fs::create_dir_all(p.local.parent().unwrap());
                match rng.next(13) {
                    10 | 11 => {
                        log.push(format!("{step}: pc{i} loses the folder {}", n % 2));
                        let _ = std::fs::remove_dir_all(&p.local);
                        if n % 2 == 1 {
                            std::fs::create_dir_all(&p.local).unwrap();
                        }
                    }
                    12 => {
                        log.push(format!("{step}: pc{i}'s disk is away for a pass"));
                        let (disk, away) = (p.local.parent().unwrap().join("Dokumente"), tmp.join("away"));
                        let _ = std::fs::create_dir_all(&disk);
                        std::fs::rename(&disk, &away).unwrap();
                        let _ = sync_pair(&remote, p, &HashSet::new(), &pcs[i].1).await;
                        let _ = std::fs::remove_dir_all(&disk);
                        std::fs::rename(&away, &disk).unwrap();
                    }
                    0 | 1 => {
                        log.push(format!("{step}: pc{i} makes repo{n}"));
                        repo(&p.local, n);
                    }
                    2 | 3 => {
                        let f = p.local.join(format!("repo{n}/.git/index"));
                        if f.exists() {
                            log.push(format!("{step}: pc{i} changes repo{n}/.git/index"));
                            std::fs::write(&f, format!("index changed {step}")).unwrap();
                            old(&f);
                        }
                    }
                    4 => {
                        let (a, b) = (p.local.join(format!("repo{n}")), p.local.join(format!("repo{n}x")));
                        if a.exists() && !b.exists() {
                            log.push(format!("{step}: pc{i} renames repo{n}"));
                            std::fs::rename(a, b).unwrap();
                        }
                    }
                    5 | 6 => {
                        let a = p.local.join(format!("repo{n}"));
                        if a.exists() {
                            log.push(format!("{step}: pc{i} deletes repo{n}"));
                            std::fs::remove_dir_all(a).unwrap();
                        }
                    }
                    7 | 8 => {
                        let all = bin(&remote).await;
                        log.push(format!("{step}: restores {:?}", all.iter().map(|i| i["name"].as_str().unwrap()).collect::<Vec<_>>()));
                        for i in all {
                            let _ = remote.req.json("POST", "/cloud/trash/restore", "", Some(&json!({ "item": i["id"] }))).await;
                        }
                    }
                    _ => {}
                }
                match rng.next(3) {
                    0 => {
                        log.push(format!("{step}: both sync"));
                        let (a, b) = (Remote { req: Request { account: &account, password: password.clone() }, drive }, Remote { req: Request { account: &account, password: password.clone() }, drive });
                        let none = HashSet::new();
                        let _ = tokio::join!(sync_pair(&a, &pcs[0].0, &none, &pcs[0].1), sync_pair(&b, &pcs[1].0, &none, &pcs[1].1));
                    }
                    k => {
                        let i = (k - 1) as usize;
                        let cut = rng.next(4) == 0;
                        log.push(format!("{step}: pc{i} syncs{}", if cut { ", cut off" } else { "" }));
                        let none = HashSet::new();
                        let pass = sync_pair(&remote, &pcs[i].0, &none, &pcs[i].1);
                        if cut {
                            let _ = tokio::time::timeout(Duration::from_millis(5 + rng.next(60)), pass).await;
                        } else {
                            let _ = pass.await;
                        }
                    }
                }
            }
            for round in 0..4 {
                log.push(format!("end {round}: {:?}", bin(&remote).await.iter().map(|i| i["name"].as_str().unwrap_or_default().to_string()).collect::<Vec<_>>()));
                for (p, state) in &pcs {
                    let _ = sync_pair(&remote, p, &HashSet::new(), state).await;
                }
            }
            let gone: Vec<String> = bin(&remote).await.iter().map(|i| i["name"].as_str().unwrap_or_default().to_string()).filter(|n| !log.iter().any(|l| l.contains(&format!("renames {}", n.trim_end_matches('x'))) || l.contains(&format!("deletes {n}")))).collect();
            let _ = remote.req.json("POST", "/cloud/delete", "", Some(&json!({ "item": base }))).await;
            let _ = std::fs::remove_dir_all(&tmp);
            assert!(gone.is_empty(), "seed {seed}: in the recycle bin {gone:?}\n{}", log.join("\n"));
        }
    }

    /// Two people on two computers and somebody in the web app, who gives
    /// things names that are taken: a change stays on the computer it was made
    /// on, nothing goes that nobody deleted or wrote over, and once the names
    /// are told apart everything is the same everywhere.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn names_given_twice() {
        const NAMES: [&str; 2] = ["1.txt", "2.txt"];
        const FOLDERS: [&str; 2] = ["A", "B"];
        let Some((account, password)) = account() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let post = async |to: &str, what: Value| remote.req.json("POST", to, "", Some(&what)).await;
        let rounds: u64 = std::env::var("ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
        let first: u64 = std::env::var("SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
        for seed in first..first + rounds {
            let mut rng = Rng(seed * 15_485_863);
            let mut log: Vec<String> = Vec::new();
            let tmp = std::env::temp_dir().join(format!("ondura-twice-{}-{seed}", std::process::id()));
            let base = remote.folder(None, &format!("Twice {} {seed}", std::process::id()), None).await.unwrap();
            let pcs: Vec<(Pair, PathBuf)> = (0..2)
                .map(|n| (Pair { id: format!("tw{seed}-{n}"), drive: None, base: Some(base), local: tmp.join(format!("pc{n}/Ordner")), remote: None, virt: false, kept: Vec::new() }, tmp.join(format!("pc{n}/state"))))
                .collect();
            for (p, _) in &pcs {
                std::fs::create_dir_all(&p.local).unwrap();
            }
            let here = |i: usize| walk_local(&pcs[i].0.local, &mut Vec::new());
            let files = |i: usize| -> BTreeMap<String, String> { here(i).into_iter().filter(|(_, n)| !n.folder).map(|(p, _)| (p.clone(), std::fs::read_to_string(pcs[i].0.local.join(p)).unwrap())).collect() };
            // Everything below the folder, whatever its name.
            let items = async || {
                let all = remote.tree().await.unwrap();
                let mut below = HashSet::from([base]);
                while all.items.iter().any(|i| i["parent"].as_i64().is_some_and(|p| below.contains(&p)) && below.insert(i["id"].as_i64().unwrap())) {}
                all.items.iter().filter(|i| i["parent"].as_i64().is_some_and(|p| below.contains(&p))).cloned().collect::<Vec<_>>()
            };
            let folders = async || items().await.iter().filter(|i| i["kind"] == "folder").map(|i| i["id"].as_i64().unwrap()).chain([base]).collect::<Vec<_>>();
            let text = async |id: &Value| String::from_utf8(remote.download(id.as_i64().unwrap()).await.unwrap()).unwrap();
            // What has to be somewhere, and what on this computer.
            let mut texts: HashSet<String> = HashSet::new();
            let mut fresh: [HashSet<String>; 2] = Default::default();
            let mut made = 0;
            for step in 0..14 {
                for _ in 0..1 + rng.next(3) {
                    let i = rng.next(2) as usize;
                    let root = &pcs[i].0.local;
                    let mut gone = |text: &String, fresh: &mut [HashSet<String>; 2]| {
                        texts.remove(text);
                        fresh[i].remove(text);
                    };
                    match rng.next(12) {
                        0..=3 => {
                            made += 1;
                            let there = files(i);
                            let to = match there.keys().nth(rng.next(8) as usize) {
                                Some(p) => p.clone(),
                                None => ["", "A/", "A/A/"][rng.next(3) as usize].to_string() + NAMES[rng.next(2) as usize],
                            };
                            let new = format!("{seed}.{made} {}", "x".repeat(rng.next(3) as usize));
                            log.push(format!("{step}: pc{i} writes {to}: {new}"));
                            let to = root.join(to);
                            if let Ok(before) = std::fs::read_to_string(&to) {
                                gone(&before, &mut fresh);
                            }
                            std::fs::create_dir_all(to.parent().unwrap()).unwrap();
                            std::fs::write(&to, &new).unwrap();
                            cloud::set_date(&to, now() - 10_000 + made * 10).unwrap();
                            texts.insert(new.clone());
                            fresh[i].insert(new);
                        }
                        4 => {
                            if let Some((p, text)) = files(i).iter().nth(rng.next(6) as usize) {
                                log.push(format!("{step}: pc{i} deletes {p}: {text}"));
                                std::fs::remove_file(root.join(p)).unwrap();
                                gone(text, &mut fresh);
                            }
                        }
                        5 => {
                            let all: Vec<(String, LocalNode)> = here(i).into_iter().collect();
                            if let Some((from, n)) = all.get(rng.next(8) as usize) {
                                let name = if n.folder { FOLDERS[rng.next(2) as usize] } else { NAMES[rng.next(2) as usize] };
                                let to = join(parent_of(from).unwrap_or_default(), name);
                                if !root.join(&to).exists() {
                                    log.push(format!("{step}: pc{i} calls {from} {to}"));
                                    std::fs::rename(root.join(from), root.join(&to)).unwrap();
                                }
                            }
                        }
                        6 | 7 => {
                            let (all, name) = (folders().await, FOLDERS[rng.next(2) as usize]);
                            let parent = all[rng.next(all.len() as u64) as usize];
                            let new = remote.folder(Some(parent), name, None).await.unwrap();
                            log.push(format!("{step}: web: folder {name} {new} in {parent}"));
                        }
                        k => {
                            let all = items().await;
                            let Some(it) = all.get(rng.next(1 + all.len() as u64) as usize) else { continue };
                            if k < 10 {
                                let beside: Vec<&Value> = all.iter().filter(|i| i["parent"] == it["parent"] && i["kind"] == it["kind"] && i["id"] != it["id"]).collect();
                                let Some(name) = beside.get(rng.next(1 + beside.len() as u64) as usize).map(|i| &i["name"]) else { continue };
                                log.push(format!("{step}: web: {} {} is called {name}", it["name"], it["id"]));
                                wrote();
                                post("/cloud/rename", json!({ "item": it["id"], "name": name })).await.unwrap();
                            } else {
                                let to = folders().await;
                                let to = to[rng.next(to.len() as u64) as usize];
                                wrote();
                                let done = post("/cloud/move", json!({ "item": it["id"], "parent": to })).await.is_ok();
                                log.push(format!("{step}: web: {} {} moves to {to}: {done}", it["name"], it["id"]));
                            }
                        }
                    }
                }
                let pass = async |i: usize| (i, sync_pair(&remote, &pcs[i].0, &HashSet::new(), &pcs[i].1).await);
                let done = match rng.next(4) as usize {
                    i @ (0 | 1) => vec![pass(i).await],
                    _ => <[_; 2]>::from(tokio::join!(pass(0), pass(1))).into(),
                };
                for (i, r) in done {
                    let mine = files(i);
                    log.push(format!("{step}: pc{i} syncs: {r:?}\n      {mine:?}"));
                    for text in &fresh[i] {
                        assert!(mine.values().any(|t| t == text), "seed {seed}: “{text}” isn't on pc{i} any more\n{}", log.join("\n"));
                    }
                    if r.is_ok() {
                        fresh[i].clear();
                    }
                }
                let mut all: HashSet<String> = files(0).into_values().chain(files(1).into_values()).collect();
                let mut told = Vec::new();
                for it in items().await {
                    let text = if it["kind"] == "file" { text(&it["id"]).await } else { String::new() };
                    told.push(format!("{}/{} {}: {text}", it["parent"], it["name"].as_str().unwrap(), it["id"]));
                    all.insert(text);
                }
                log.push(format!("{step}: drive: {told:?}"));
                for text in &texts {
                    assert!(all.contains(text), "seed {seed}: “{text}” is gone\n{}", log.join("\n"));
                }
            }
            // Told apart by whoever sees them in the web app.
            let mut names = HashSet::new();
            for it in items().await {
                if !names.insert((it["parent"].as_i64(), it["name"].to_string())) {
                    log.push(format!("web: {} {} gets a name of its own", it["name"], it["id"]));
                    wrote();
                    post("/cloud/rename", json!({ "item": it["id"], "name": format!("{}{}", it["id"], if it["kind"] == "file" { ".txt" } else { "" }) })).await.unwrap();
                }
            }
            for _ in 0..5 {
                for (n, (pair, state)) in pcs.iter().enumerate() {
                    NEWER.lock().unwrap().clear();
                    let r = sync_pair(&remote, pair, &HashSet::new(), state).await;
                    log.push(format!("end: pc{n} syncs: {r:?}\n      {:?}", files(n)));
                    ANSWERS.lock().unwrap().extend(NEWER.lock().unwrap().drain(..).map(|n| (n.path, Keep::Both)));
                    guard::allow(Side::Here);
                    guard::allow(Side::Drive);
                }
            }
            let mut there = BTreeMap::new();
            for (p, n) in remote.walk(Some(base), &HashSet::new()).await.unwrap().nodes.into_iter().filter(|(_, n)| !n.folder) {
                there.insert(p, text(&json!(n.id)).await);
            }
            for i in 0..2 {
                assert_eq!(files(i), there, "seed {seed}: pc{i} and the drive\n{}", log.join("\n"));
            }
            for text in &texts {
                assert!(there.values().any(|t| t == text), "seed {seed}: “{text}” is gone at the end\n{}", log.join("\n"));
            }
            remote.delete(base).await.unwrap();
            let _ = std::fs::remove_dir_all(&tmp);
        }
    }

    /// Files that all have the same size and one of two dates, moved, renamed,
    /// deleted and made at random: after each pass the drive has the same, and
    /// each file is still the one it was.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn moved_files_stay_the_same() {
        let Some((account, password)) = account() else { return };
        let req = Request { account: &account, password };
        let drive = personal_drive(&req).await.unwrap();
        let remote = Remote { req, drive };
        let rounds: u64 = std::env::var("ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(10);
        let first: u64 = std::env::var("SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
        for seed in first..first + rounds {
            let mut rng = Rng(seed * 104_729);
            let mut log: Vec<String> = Vec::new();
            let tmp = std::env::temp_dir().join(format!("ondura-moves-{}-{seed}", std::process::id()));
            let (local, state) = (tmp.join("Ordner"), tmp.join("state"));
            std::fs::create_dir_all(&local).unwrap();
            let base = remote.folder(None, &format!("Moves {} {seed}", std::process::id()), None).await.unwrap();
            let pair = Pair { id: format!("mv{seed}"), drive: None, base: Some(base), local: local.clone(), remote: None, virt: false, kept: Vec::new() };
            let mut made = 0;
            let mut ids: HashMap<String, i64> = HashMap::new();
            for step in 0..10 {
                for _ in 0..1 + rng.next(6) {
                    let l = walk_local(&local, &mut Vec::new());
                    let folders: Vec<&String> = l.iter().filter(|(_, n)| n.folder).map(|(p, _)| p).collect();
                    let files: Vec<&String> = l.iter().filter(|(_, n)| !n.folder).map(|(p, _)| p).collect();
                    // A name used once only: the same size and date under a
                    // name that was there before is no change.
                    made += 1;
                    let place = |rng: &mut Rng| match rng.next(4) {
                        0 => String::new(),
                        1 => format!("Neu{made}/Tief"),
                        _ if folders.is_empty() => String::new(),
                        _ => folders[rng.next(folders.len() as u64) as usize].clone(),
                    };
                    match rng.next(10) {
                        0..=2 => {
                            let to = join(&place(&mut rng), &format!("{made}.dll"));
                            let f = local.join(&to);
                            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
                            std::fs::write(&f, format!("{seed:04}{made:04}")).unwrap();
                            cloud::set_date(&f, 1_500_000_000 + rng.next(2) as i64).unwrap();
                            log.push(format!("{step}: makes {to}"));
                        }
                        3..=6 if !files.is_empty() => {
                            let from = files[rng.next(files.len() as u64) as usize];
                            let to = join(&place(&mut rng), &if rng.next(2) == 0 { format!("{made}.dll") } else { name_of(from).to_string() });
                            if !l.contains_key(&to) && !log.iter().any(|l| l.ends_with(&format!(" {to}"))) {
                                std::fs::create_dir_all(local.join(&to).parent().unwrap()).unwrap();
                                std::fs::rename(local.join(from), local.join(&to)).unwrap();
                                log.push(format!("{step}: {from} to {to}"));
                            }
                        }
                        7 if !files.is_empty() => {
                            let f = files[rng.next(files.len() as u64) as usize];
                            std::fs::remove_file(local.join(f)).unwrap();
                            log.push(format!("{step}: deletes {f}"));
                        }
                        8 if !folders.is_empty() => {
                            let from = folders[rng.next(folders.len() as u64) as usize];
                            let to = join(&place(&mut rng), &format!("Ordner{made}"));
                            if !to.starts_with(&format!("{from}/")) {
                                std::fs::create_dir_all(local.join(&to).parent().unwrap()).unwrap();
                                std::fs::rename(local.join(from), local.join(&to)).unwrap();
                                log.push(format!("{step}: folder {from} to {to}"));
                            }
                        }
                        _ => {}
                    }
                }
                log.push(format!("{step}: syncs"));
                sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
                if guard::held_files(&pair.id, Side::Here).is_some() {
                    guard::allow(Side::Here);
                    sync_pair(&remote, &pair, &HashSet::new(), &state).await.unwrap();
                }
                let here: BTreeMap<String, Option<String>> = walk_local(&local, &mut Vec::new()).into_iter().map(|(p, n)| (p.clone(), (!n.folder).then(|| std::fs::read_to_string(local.join(&p)).unwrap()))).collect();
                let (mut there, mut now) = (BTreeMap::new(), HashMap::new());
                for (p, n) in remote.walk(Some(base), &HashSet::new()).await.unwrap().nodes {
                    let text = if n.folder { None } else { Some(String::from_utf8(remote.download(n.id).await.unwrap()).unwrap()) };
                    if let Some(text) = &text {
                        assert!(now.insert(text.clone(), n.id).is_none(), "seed {seed}: {p} is there twice\n{}", log.join("\n"));
                    }
                    there.insert(p, text);
                }
                assert_eq!(here, there, "seed {seed}\n{}", log.join("\n"));
                let others: Vec<&String> = now.iter().filter(|(t, id)| ids.get(*t).is_some_and(|old| old != *id)).map(|(t, _)| t).collect();
                assert!(others.is_empty(), "seed {seed}: not the same any more: {others:?}\n{}", log.join("\n"));
                ids = now;
            }
            remote.delete(base).await.unwrap();
            let _ = std::fs::remove_dir_all(&tmp);
        }
    }
}
