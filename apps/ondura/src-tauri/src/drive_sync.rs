//! Ondura Drive: keeps folders on this computer in step with the personal
//! drive of the Ondura account, the way OneDrive does.
//!
//! * The **Ondura folder** (`~/Ondura`, can be moved) mirrors the whole
//!   drive.
//! * **Folder backup**: Desktop, Documents and Pictures of the user profile
//!   are synced where they are, each with a folder of the same name at the
//!   top of the drive (OneDrive's "known folder" backup without moving the
//!   folders). The Ondura folder leaves these out, so nothing is twice on
//!   the computer.
//!
//! Every pass compares the files on both sides with what the last pass
//! saw (`drive/<pair>.json` in the data folder): a change on one side is
//! carried to the other; a change on both sides keeps both (the local file
//! gets the computer's name added); a file deleted on one side is deleted
//! on the other (into the recycle bin on both sides). Passes run every
//! 30 seconds and right away on "Sync now".

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ondura_mail_core::Store;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;

use crate::ondura_account::{Request, query, request};

type CmdResult<T> = Result<T, String>;

const CONFIG_KEY: &str = "drive.config";
const INTERVAL: Duration = Duration::from_secs(30);
/// The server takes files up to this size.
const MAX_FILE: u64 = 100 * 1024 * 1024;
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
    pub paused: bool,
    /// Start Ondura Drive when the user signs in to the computer.
    pub autostart: bool,
    /// Names of the profile folders in the drive, fixed when their backup
    /// is turned on (a later change of the UI language keeps them).
    pub names: BTreeMap<String, String>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            account: None,
            root: None,
            desktop: false,
            documents: false,
            pictures: false,
            paused: false,
            autostart: true,
            names: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub path: String,
    /// `upload`, `download`, `delete-local`, `delete-remote`, `conflict`, `skipped`, `error`
    pub kind: &'static str,
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `off`, `idle`, `syncing`, `paused`, `error`
    pub state: &'static str,
    pub last_sync: Option<i64>,
    pub error: Option<String>,
    pub activity: VecDeque<Activity>,
    /// The folders synced (for the window): `(name, local path)`.
    pub folders: Vec<(String, String)>,
    pub files: usize,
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

pub fn config() -> Config {
    HUB.get()
        .and_then(|h| h.store.setting(CONFIG_KEY).ok().flatten())
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default()
}

fn save_config(c: &Config) -> CmdResult<()> {
    hub()?
        .store
        .set_setting(
            CONFIG_KEY,
            &serde_json::to_string(c).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn set_status(f: impl FnOnce(&mut Status)) {
    let Some(h) = HUB.get() else { return };
    let s = {
        let mut s = h.status.lock().unwrap();
        f(&mut s);
        s.clone()
    };
    if let Some(app) = h.app.lock().unwrap().as_ref() {
        let _ = app.emit("drive-status", &s);
    }
}

fn note(path: &str, kind: &'static str) {
    set_status(|s| {
        s.activity.push_front(Activity {
            path: path.to_string(),
            kind,
            at: now(),
        });
        s.activity.truncate(50);
    });
}

// ------------------------------------------------------------ the pairs --

/// A local folder and its folder in the drive.
#[derive(Debug, Clone)]
struct Pair {
    /// `root`, `desktop`, `documents`, `pictures` (name of the state file).
    id: &'static str,
    local: PathBuf,
    /// Folder at the top of the drive (`None`: the drive itself).
    remote: Option<String>,
}

/// Names of the profile folders in the drive, in the language of the user.
fn profile_names() -> [(&'static str, String); 3] {
    use ondura_i18n::tr;
    [
        ("desktop", tr!("Desktop")),
        ("documents", tr!("Dokumente")),
        ("pictures", tr!("Bilder")),
    ]
}

pub fn default_root() -> PathBuf {
    let home = directories::UserDirs::new()
        .map(|d| d.home_dir().to_path_buf())
        .unwrap_or_else(std::env::temp_dir);
    home.join("Ondura")
}

fn pairs(c: &Config) -> Vec<Pair> {
    let mut out = vec![Pair {
        id: "root",
        local: c
            .root
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(default_root),
        remote: None,
    }];
    let Some(dirs) = directories::UserDirs::new() else {
        return out;
    };
    let names = profile_names();
    let wanted = [
        (c.desktop, dirs.desktop_dir()),
        (c.documents, dirs.document_dir()),
        (c.pictures, dirs.picture_dir()),
    ];
    for ((id, name), (on, path)) in names.into_iter().zip(wanted) {
        if on && let Some(p) = path {
            let name = c.names.get(id).cloned().unwrap_or(name);
            out.push(Pair {
                id,
                local: p.to_path_buf(),
                remote: Some(name),
            });
        }
    }
    out
}

// --------------------------------------------------------------- trees --

#[derive(Debug, Clone)]
struct RemoteNode {
    id: i64,
    folder: bool,
    size: u64,
    updated: i64,
}

#[derive(Debug, Clone)]
struct LocalNode {
    folder: bool,
    size: u64,
    mtime: i64,
}

/// What the last pass saw of a path on both sides.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Seen {
    id: i64,
    folder: bool,
    size: u64,
    /// Remote `updated`.
    r: i64,
    /// Local modification time.
    l: i64,
}

/// Files that are not synced: Office lock and temp files, system files.
pub fn ignored(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    name.starts_with("~$")
        || name.starts_with(".~lock")
        || name.starts_with(".ondura")
        || lower.ends_with(".tmp")
        || lower.ends_with(".partial")
        || matches!(
            lower.as_str(),
            "desktop.ini" | "thumbs.db" | ".ds_store" | "$recycle.bin"
        )
}

fn mtime(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn walk_local(root: &Path) -> BTreeMap<String, LocalNode> {
    let mut out = BTreeMap::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if ignored(&name) {
                continue;
            }
            // Links (and Windows junctions in the profile) are not followed.
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let path = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            if meta.is_dir() {
                out.insert(
                    path.clone(),
                    LocalNode {
                        folder: true,
                        size: 0,
                        mtime: 0,
                    },
                );
                stack.push((e.path(), path));
            } else if meta.is_file() {
                out.insert(
                    path,
                    LocalNode {
                        folder: false,
                        size: meta.len(),
                        mtime: mtime(&meta),
                    },
                );
            }
        }
    }
    out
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
        let v = self
            .req
            .json("GET", "/cloud/items", &query(&q), None)
            .await?;
        Ok(v["items"].as_array().cloned().unwrap_or_default())
    }

    /// The tree below `parent`; top-level names in `skip` are left out.
    async fn walk(
        &self,
        parent: Option<i64>,
        skip: &HashSet<String>,
    ) -> CmdResult<BTreeMap<String, RemoteNode>> {
        let mut out = BTreeMap::new();
        let mut stack = vec![(parent, String::new())];
        while let Some((p, rel)) = stack.pop() {
            for it in self.items(p).await? {
                let name = it["name"].as_str().unwrap_or_default().to_string();
                let kind = it["kind"].as_str().unwrap_or("file");
                // Documents of the web app have no file on disk.
                if kind == "doc" || ignored(&name) || (rel.is_empty() && skip.contains(&name)) {
                    continue;
                }
                let Some(id) = it["id"].as_i64() else {
                    continue;
                };
                let path = if rel.is_empty() {
                    name
                } else {
                    format!("{rel}/{name}")
                };
                let folder = kind == "folder";
                out.insert(
                    path.clone(),
                    RemoteNode {
                        id,
                        folder,
                        size: it["size"].as_u64().unwrap_or(0),
                        updated: it["updated"].as_i64().unwrap_or(0),
                    },
                );
                if folder {
                    stack.push((Some(id), path));
                }
            }
        }
        Ok(out)
    }

    async fn folder(&self, parent: Option<i64>, name: &str) -> CmdResult<i64> {
        let v = self
            .req
            .json(
                "POST",
                "/cloud/folder",
                "",
                Some(&json!({ "drive": self.drive, "parent": parent, "name": name })),
            )
            .await?;
        v["id"].as_i64().ok_or_else(|| "no id".into())
    }

    async fn upload(&self, parent: Option<i64>, name: &str, data: Vec<u8>) -> CmdResult<i64> {
        let mut q = vec![
            ("drive", self.drive.to_string()),
            ("name", name.to_string()),
        ];
        if let Some(p) = parent {
            q.push(("parent", p.to_string()));
        }
        let v = self
            .req
            .upload(
                "/cloud/upload",
                &query(&q),
                "application/octet-stream",
                data,
            )
            .await?;
        v["id"]
            .as_i64()
            .ok_or_else(|| v["error"].as_str().unwrap_or("upload failed").to_string())
    }

    async fn download(&self, id: i64) -> CmdResult<Vec<u8>> {
        Ok(self
            .req
            .bytes(&format!("/cloud/download/{id}"), "")
            .await?
            .1)
    }

    /// Into the drive's recycle bin.
    async fn delete(&self, id: i64) -> CmdResult<()> {
        self.req
            .json("POST", "/cloud/delete", "", Some(&json!({ "item": id })))
            .await
            .map(|_| ())
    }
}

fn state_path(dir: &Path, pair: &Pair) -> PathBuf {
    dir.join(format!("{}.json", pair.id))
}

fn load_state(dir: &Path, pair: &Pair) -> HashMap<String, Seen> {
    std::fs::read(state_path(dir, pair))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_state(dir: &Path, pair: &Pair, state: &HashMap<String, Seen>) {
    let _ = std::fs::create_dir_all(dir);
    let tmp = state_path(dir, pair).with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec(state).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(tmp, state_path(dir, pair));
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
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{stem} ({computer}).{ext}"),
        _ => format!("{name} ({computer})"),
    }
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "PC".into())
}

/// Writes a download next to its place first, so a half file never shows.
fn write_file(path: &Path, data: &[u8]) -> std::io::Result<i64> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = path.with_file_name(format!(
        ".ondura-{}.partial",
        name_of(&path.to_string_lossy())
    ));
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path)?;
    Ok(std::fs::metadata(path).map(|m| mtime(&m)).unwrap_or(0))
}

/// One pass over a pair.
async fn sync_pair(
    remote: &Remote<'_>,
    pair: &Pair,
    skip: &HashSet<String>,
    dir: &Path,
) -> CmdResult<usize> {
    std::fs::create_dir_all(&pair.local).map_err(|e| format!("{}: {e}", pair.local.display()))?;
    // The pair's folder in the drive.
    let base = match &pair.remote {
        None => None,
        Some(name) => {
            let top = remote.items(None).await?;
            match top
                .iter()
                .find(|i| i["name"].as_str() == Some(name) && i["kind"].as_str() == Some("folder"))
                .and_then(|i| i["id"].as_i64())
            {
                Some(id) => Some(id),
                None => Some(remote.folder(None, name).await?),
            }
        }
    };
    let r = remote.walk(base, skip).await?;
    let l = walk_local(&pair.local);
    let mut seen = load_state(dir, pair);
    let mut ids: HashMap<String, i64> = r.iter().map(|(p, n)| (p.clone(), n.id)).collect();
    let mut paths: Vec<String> = r
        .keys()
        .chain(l.keys())
        .chain(seen.keys())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    // Parents before their contents.
    paths.sort();
    let mut gone: Vec<String> = Vec::new();
    let now = now();
    let mut errors: Vec<String> = Vec::new();
    for path in paths {
        if gone.iter().any(|g| path.starts_with(&format!("{g}/"))) {
            seen.remove(&path);
            continue;
        }
        let step = sync_path(remote, pair, &path, &l, &r, &mut seen, &mut ids, base, now).await;
        match step {
            Ok(Some(folder)) => gone.push(folder),
            Ok(None) => {}
            // One file that can't be synced (locked, too large for the
            // quota, in use) doesn't stop the others.
            Err(e) => {
                tracing::warn!(path, error = %e, "not synced");
                note(&path, "error");
                errors.push(format!("{path}: {e}"));
                if errors.len() >= 5 {
                    break;
                }
            }
        }
        // Progress is kept after every change, so an interrupted pass
        // doesn't redo (or undo) what it did.
        save_state(dir, pair, &seen);
    }
    if let Some(e) = errors.first() {
        save_state(dir, pair, &seen);
        return Err(e.clone());
    }
    save_state(dir, pair, &seen);
    Ok(seen.values().filter(|s| !s.folder).count())
}

/// Whether anything below `folder` on one side is new or changed since
/// the last pass (then a folder deleted on the other side is kept).
fn changed_below<N>(
    folder: &str,
    nodes: &BTreeMap<String, N>,
    seen: &HashMap<String, Seen>,
    changed: impl Fn(&N, &Seen) -> bool,
) -> bool {
    let prefix = format!("{folder}/");
    nodes
        .range(prefix.clone()..)
        .take_while(|(p, _)| p.starts_with(&prefix))
        .any(|(p, n)| seen.get(p).is_none_or(|s| changed(n, s)))
}

fn local_changed(n: &LocalNode, s: &Seen) -> bool {
    !n.folder && (s.size != n.size || s.l != n.mtime)
}

/// Remote `updated` of an upload isn't known until the next listing
/// (`r == 0`): then only a different size counts as a change.
fn remote_changed(n: &RemoteNode, s: &Seen) -> bool {
    !n.folder
        && (s.id != n.id
            || if s.r == 0 {
                s.size != n.size
            } else {
                s.r != n.updated || s.size != n.size
            })
}

/// Syncs one path. `Some(folder)`: a folder was deleted with everything
/// in it (its contents are done).
#[allow(clippy::too_many_arguments)]
async fn sync_path(
    remote: &Remote<'_>,
    pair: &Pair,
    path: &str,
    l: &BTreeMap<String, LocalNode>,
    r: &BTreeMap<String, RemoteNode>,
    seen: &mut HashMap<String, Seen>,
    ids: &mut HashMap<String, i64>,
    base: Option<i64>,
    now: i64,
) -> CmdResult<Option<String>> {
    let full = pair.local.join(path);
    let parent = parent_of(path).map_or(Ok(base), |p| {
        ids.get(p)
            .copied()
            .map(Some)
            .ok_or_else(|| "parent folder missing".to_string())
    })?;
    let s = seen.get(path).cloned();
    let io = |e: std::io::Error| e.to_string();
    match (l.get(path), r.get(path)) {
        (Some(ln), Some(rn)) if ln.folder && rn.folder => {
            seen.insert(
                path.into(),
                Seen {
                    id: rn.id,
                    folder: true,
                    size: 0,
                    r: 0,
                    l: 0,
                },
            );
        }
        (Some(ln), Some(rn)) if !ln.folder && !rn.folder => {
            if now - ln.mtime < SETTLE_SECS {
                return Ok(None);
            }
            let Some(s) = s else {
                if ln.size == rn.size {
                    // First pass: the same file on both sides.
                    seen.insert(
                        path.into(),
                        Seen {
                            id: rn.id,
                            folder: false,
                            size: ln.size,
                            r: rn.updated,
                            l: ln.mtime,
                        },
                    );
                    return Ok(None);
                }
                return keep_both(remote, path, &full, ln, rn, parent, seen)
                    .await
                    .map(|_| None);
            };
            match (local_changed(ln, &s), remote_changed(rn, &s)) {
                (false, false) => {
                    if s.r == 0 {
                        seen.insert(path.into(), Seen { r: rn.updated, ..s });
                    }
                }
                (true, false) => {
                    if ln.size > MAX_FILE {
                        note(path, "skipped");
                        return Ok(None);
                    }
                    let data = std::fs::read(&full).map_err(io)?;
                    let id = remote.upload(parent, name_of(path), data).await?;
                    note(path, "upload");
                    seen.insert(
                        path.into(),
                        Seen {
                            id,
                            folder: false,
                            size: ln.size,
                            r: 0,
                            l: ln.mtime,
                        },
                    );
                }
                (false, true) => {
                    let data = remote.download(rn.id).await?;
                    let m = write_file(&full, &data).map_err(io)?;
                    note(path, "download");
                    seen.insert(
                        path.into(),
                        Seen {
                            id: rn.id,
                            folder: false,
                            size: data.len() as u64,
                            r: rn.updated,
                            l: m,
                        },
                    );
                }
                (true, true) => keep_both(remote, path, &full, ln, rn, parent, seen).await?,
            }
        }
        (Some(ln), None) => {
            let deleted = match &s {
                None => false,
                Some(s) if ln.folder => !changed_below(path, l, seen, local_changed) && s.folder,
                Some(s) => !local_changed(ln, s),
            };
            if deleted {
                // Deleted in the drive: into the computer's recycle bin.
                if trash::delete(&full).is_err() {
                    if ln.folder {
                        std::fs::remove_dir_all(&full)
                    } else {
                        std::fs::remove_file(&full)
                    }
                    .map_err(io)?;
                }
                note(path, "delete-local");
                seen.remove(path);
                return Ok(ln.folder.then(|| path.to_string()));
            }
            if ln.folder {
                let id = remote.folder(parent, name_of(path)).await?;
                ids.insert(path.into(), id);
                seen.insert(
                    path.into(),
                    Seen {
                        id,
                        folder: true,
                        size: 0,
                        r: 0,
                        l: 0,
                    },
                );
            } else {
                if now - ln.mtime < SETTLE_SECS {
                    return Ok(None);
                }
                if ln.size > MAX_FILE {
                    note(path, "skipped");
                    return Ok(None);
                }
                let data = std::fs::read(&full).map_err(io)?;
                let id = remote.upload(parent, name_of(path), data).await?;
                note(path, "upload");
                seen.insert(
                    path.into(),
                    Seen {
                        id,
                        folder: false,
                        size: ln.size,
                        r: 0,
                        l: ln.mtime,
                    },
                );
            }
        }
        (None, Some(rn)) => {
            let deleted = match &s {
                None => false,
                Some(s) if rn.folder => !changed_below(path, r, seen, remote_changed) && s.folder,
                Some(s) => !remote_changed(rn, s),
            };
            if deleted {
                // Deleted on the computer: into the drive's recycle bin.
                remote.delete(rn.id).await?;
                note(path, "delete-remote");
                seen.remove(path);
                return Ok(rn.folder.then(|| path.to_string()));
            }
            if rn.folder {
                std::fs::create_dir_all(&full).map_err(io)?;
                seen.insert(
                    path.into(),
                    Seen {
                        id: rn.id,
                        folder: true,
                        size: 0,
                        r: 0,
                        l: 0,
                    },
                );
            } else {
                let data = remote.download(rn.id).await?;
                let m = write_file(&full, &data).map_err(io)?;
                note(path, "download");
                seen.insert(
                    path.into(),
                    Seen {
                        id: rn.id,
                        folder: false,
                        size: data.len() as u64,
                        r: rn.updated,
                        l: m,
                    },
                );
            }
        }
        (None, None) => {
            seen.remove(path);
        }
        // A folder on one side, a file of the same name on the other: left alone.
        _ => {}
    }
    Ok(None)
}

/// A file changed on both sides: the local version is renamed (computer
/// name added) and uploaded too, the drive's version takes its place.
async fn keep_both(
    remote: &Remote<'_>,
    path: &str,
    full: &Path,
    ln: &LocalNode,
    rn: &RemoteNode,
    parent: Option<i64>,
    seen: &mut HashMap<String, Seen>,
) -> CmdResult<()> {
    let io = |e: std::io::Error| e.to_string();
    let other = conflict_name(name_of(path), &computer_name());
    let moved = full.with_file_name(&other);
    std::fs::rename(full, &moved).map_err(io)?;
    let other_path = parent_of(path).map_or(other.clone(), |p| format!("{p}/{other}"));
    if ln.size <= MAX_FILE {
        let data = std::fs::read(&moved).map_err(io)?;
        let id = remote.upload(parent, &other, data).await?;
        let m = std::fs::metadata(&moved).map(|m| mtime(&m)).unwrap_or(0);
        seen.insert(
            other_path,
            Seen {
                id,
                folder: false,
                size: ln.size,
                r: 0,
                l: m,
            },
        );
    }
    let data = remote.download(rn.id).await?;
    let m = write_file(full, &data).map_err(io)?;
    note(path, "conflict");
    seen.insert(
        path.into(),
        Seen {
            id: rn.id,
            folder: false,
            size: data.len() as u64,
            r: rn.updated,
            l: m,
        },
    );
    Ok(())
}

/// One pass over every pair of the configuration.
async fn sync_all(dir: &Path) -> CmdResult<usize> {
    let c = config();
    let Some(key) = c.account.clone() else {
        return Ok(0);
    };
    let (account, password) = request(&key)?;
    let req = Request {
        account: &account,
        password,
    };
    let drives = req.json("GET", "/cloud/drives", "", None).await?;
    let drive = drives["drives"]
        .as_array()
        .and_then(|d| d.iter().find(|x| x["kind"].as_str() == Some("personal")))
        .and_then(|d| d["id"].as_i64())
        .ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto hat keinen persönlichen Speicher."))?;
    let remote = Remote { req, drive };
    let list = pairs(&c);
    // The Ondura folder leaves out the folders that are synced elsewhere.
    let skip: HashSet<String> = list.iter().filter_map(|p| p.remote.clone()).collect();
    let mut files = 0;
    let mut error = None;
    for pair in &list {
        let s = if pair.remote.is_none() {
            skip.clone()
        } else {
            HashSet::new()
        };
        match sync_pair(&remote, pair, &s, dir).await {
            Ok(n) => files += n,
            Err(e) => error = error.or(Some(e)),
        }
    }
    error.map_or(Ok(files), Err)
}

/// Starts the sync loop of this process (Ondura Drive).
pub fn start(app: AppHandle, store: Arc<Store>, data_dir: PathBuf) {
    let hub = Arc::new(Hub {
        store,
        dir: data_dir.join("drive"),
        status: Mutex::new(Status {
            state: "off",
            ..Default::default()
        }),
        wake: Notify::new(),
        app: Mutex::new(Some(app)),
    });
    if HUB.set(Arc::clone(&hub)).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let c = config();
            let folders: Vec<(String, String)> = pairs(&c)
                .iter()
                .map(|p| {
                    (
                        p.remote.clone().unwrap_or_else(|| "Ondura".into()),
                        p.local.to_string_lossy().into_owned(),
                    )
                })
                .collect();
            if c.account.is_none()
                || crate::ondura_account::account(c.account.as_deref().unwrap_or_default()).is_err()
            {
                set_status(|s| {
                    s.state = "off";
                    s.folders = folders.clone();
                });
            } else if c.paused {
                set_status(|s| {
                    s.state = "paused";
                    s.folders = folders.clone();
                });
            } else {
                set_status(|s| {
                    s.state = "syncing";
                    s.folders = folders.clone();
                });
                match sync_all(&hub.dir).await {
                    Ok(n) => set_status(|s| {
                        s.state = "idle";
                        s.error = None;
                        s.last_sync = Some(now());
                        s.files = n;
                    }),
                    Err(e) => set_status(|s| {
                        s.state = "error";
                        s.error = Some(e.clone());
                    }),
                }
            }
            let _ = tokio::time::timeout(INTERVAL, hub.wake.notified()).await;
        }
    });
}

// -------------------------------------------------------- autostart --

/// Starts Ondura Drive at sign-in (`--background`: without a window).
fn set_autostart(on: bool) -> CmdResult<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        // The Store package can't register itself in the Run key.
        if crate::package::is_packaged() {
            return Ok(());
        }
        let program = exe.with_file_name("ondura-drive.exe");
        let program = if program.exists() {
            program
        } else {
            exe.clone()
        };
        let key = r"Software\Microsoft\Windows\CurrentVersion\Run";
        let status = if on {
            std::process::Command::new("reg")
                .args([
                    "add",
                    &format!(r"HKCU\{key}"),
                    "/v",
                    "Ondura Drive",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &format!("\"{}\" --app drive --background", program.display()),
                    "/f",
                ])
                .status()
        } else {
            std::process::Command::new("reg")
                .args([
                    "delete",
                    &format!(r"HKCU\{key}"),
                    "/v",
                    "Ondura Drive",
                    "/f",
                ])
                .status()
        };
        return status.map(|_| ()).map_err(|e| e.to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let dir = directories::BaseDirs::new()
            .map(|d| d.config_dir().join("autostart"))
            .ok_or("no config folder")?;
        let file = dir.join("ondura-drive.desktop");
        if on {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let program = match std::env::var_os("APPIMAGE") {
                Some(image) => PathBuf::from(image),
                None => Some(exe.with_file_name("ondura-drive"))
                    .filter(|p| p.exists())
                    .unwrap_or_else(|| exe.clone()),
            };
            let entry = format!(
                "[Desktop Entry]\nType=Application\nName=Ondura Drive\nExec=\"{}\" --app drive --background\nIcon=ondura-drive\nX-GNOME-Autostart-enabled=true\n",
                program.display()
            );
            std::fs::write(file, entry).map_err(|e| e.to_string())?;
        } else {
            let _ = std::fs::remove_file(file);
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let dir = directories::BaseDirs::new()
            .map(|d| d.home_dir().join("Library/LaunchAgents"))
            .ok_or("no home folder")?;
        let file = dir.join("de.mirranet.ondura.drive.plist");
        if on {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>de.mirranet.ondura.drive</string><key>ProgramArguments</key><array><string>{}</string><string>--app</string><string>drive</string><string>--background</string></array><key>RunAtLoad</key><true/></dict></plist>\n",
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
        let _ = (on, exe);
        Ok(())
    }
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
    /// The profile folders of this computer: `(id, name in the drive, local path)`.
    profile: Vec<(String, String, String)>,
}

#[tauri::command]
pub fn drive_info() -> CmdResult<DriveInfo> {
    let h = hub()?;
    let dirs = directories::UserDirs::new();
    let paths = [
        dirs.as_ref().and_then(|d| d.desktop_dir()),
        dirs.as_ref().and_then(|d| d.document_dir()),
        dirs.as_ref().and_then(|d| d.picture_dir()),
    ];
    let c = config();
    let profile = profile_names()
        .into_iter()
        .zip(paths)
        .filter_map(|((id, name), p)| {
            p.map(|p| {
                (
                    id.to_string(),
                    c.names.get(id).cloned().unwrap_or(name),
                    p.to_string_lossy().into_owned(),
                )
            })
        })
        .collect();
    Ok(DriveInfo {
        config: c,
        status: h.status.lock().unwrap().clone(),
        default_root: default_root().to_string_lossy().into_owned(),
        autostart_supported: !cfg!(windows) || !crate::package::is_packaged(),
        profile,
    })
}

/// Changes the configuration and starts a pass. Turning the sync on for an
/// account (or for another folder) starts fresh: what was seen before
/// belongs to the old setup.
#[tauri::command]
pub fn drive_configure(mut config: Config) -> CmdResult<()> {
    let h = hub()?;
    for (id, name) in profile_names() {
        let on = match id {
            "desktop" => config.desktop,
            "documents" => config.documents,
            _ => config.pictures,
        };
        if on {
            config.names.entry(id.to_string()).or_insert(name);
        }
    }
    let old = self::config();
    if old.account != config.account || old.root != config.root {
        let _ = std::fs::remove_dir_all(&h.dir);
    }
    if old.autostart != config.autostart || (old.account.is_none() && config.account.is_some()) {
        set_autostart(config.autostart && config.account.is_some())?;
    }
    if config.account.is_none() {
        let _ = set_autostart(false);
    }
    save_config(&config)?;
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
    let p = path
        .map(PathBuf::from)
        .unwrap_or_else(|| pairs(&config())[0].local.clone());
    std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(p.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_ignored_files() {
        assert_eq!(
            conflict_name("Bericht.docx", "LAPTOP"),
            "Bericht (LAPTOP).docx"
        );
        assert_eq!(conflict_name("Notizen", "LAPTOP"), "Notizen (LAPTOP)");
        assert_eq!(conflict_name(".profile", "PC"), ".profile (PC)");
        assert!(ignored("~$Bericht.docx"));
        assert!(ignored(".~lock.Tabelle.xlsx#"));
        assert!(ignored("desktop.ini"));
        assert!(ignored("Thumbs.db"));
        assert!(!ignored("Bericht.docx"));
        assert_eq!(parent_of("a/b/c.txt"), Some("a/b"));
        assert_eq!(name_of("a/b/c.txt"), "c.txt");
        assert_eq!(parent_of("c.txt"), None);
    }

    #[test]
    fn walks_local_folders() {
        let dir = std::env::temp_dir().join(format!("ondura-drive-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("Projekte/Alt")).unwrap();
        std::fs::write(dir.join("Projekte/Plan.txt"), b"x").unwrap();
        std::fs::write(dir.join("~$Plan.docx"), b"lock").unwrap();
        let t = walk_local(&dir);
        assert!(t["Projekte"].folder);
        assert!(t["Projekte/Alt"].folder);
        assert_eq!(t["Projekte/Plan.txt"].size, 1);
        assert!(!t.contains_key("~$Plan.docx"));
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
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(old)
            .unwrap();
    }

    async fn tree(remote: &Remote<'_>, name: &str) -> (Option<i64>, BTreeMap<String, RemoteNode>) {
        let top = remote.items(None).await.unwrap();
        let base = top
            .iter()
            .find(|i| i["name"].as_str() == Some(name))
            .unwrap()["id"]
            .as_i64();
        (base, remote.walk(base, &HashSet::new()).await.unwrap())
    }

    #[tokio::test]
    #[ignore]
    async fn syncs_a_folder_both_ways() {
        let Ok(spec) = std::env::var("ONDURA_SERVER_TEST") else {
            return;
        };
        let (rest, password) = spec.rsplit_once(':').unwrap();
        let (server, email) = rest.rsplit_once(':').unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let secrets: Arc<dyn ondura_mail_core::SecretStore> =
            Arc::new(ondura_mail_core::secrets::MemorySecretStore::default());
        crate::ondura_account::init(store, secrets);
        let key = crate::ondura_account::test_account(server, email, password);
        let (account, password) = request(&key).unwrap();
        let req = Request {
            account: &account,
            password,
        };
        let drives = req.json("GET", "/cloud/drives", "", None).await.unwrap();
        let drive = drives["drives"][0]["id"].as_i64().unwrap();
        let remote = Remote { req, drive };

        let tmp = std::env::temp_dir().join(format!("ondura-drive-live-{}", std::process::id()));
        let local = tmp.join("Dokumente");
        let state = tmp.join("state");
        std::fs::create_dir_all(local.join("Projekt")).unwrap();
        std::fs::write(local.join("Plan.txt"), b"eins").unwrap();
        std::fs::write(local.join("Projekt/Notiz.txt"), b"notiz").unwrap();
        age(&local.join("Plan.txt"));
        age(&local.join("Projekt/Notiz.txt"));
        let name = format!("SyncTest {}", std::process::id());
        let pair = Pair {
            id: "documents",
            local: local.clone(),
            remote: Some(name.clone()),
        };
        let none = HashSet::new();
        // 1. Local files go up.
        assert_eq!(sync_pair(&remote, &pair, &none, &state).await.unwrap(), 2);
        let (base, t) = tree(&remote, &name).await;
        assert!(t["Projekt"].folder);
        assert_eq!(t["Plan.txt"].size, 4);
        // A second pass changes nothing.
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(
            tree(&remote, &name).await.1["Plan.txt"].id,
            t["Plan.txt"].id
        );

        // 2. Changed and deleted in the drive: comes down.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        remote
            .upload(base, "Plan.txt", b"zwei!".to_vec())
            .await
            .unwrap();
        remote.delete(t["Projekt/Notiz.txt"].id).await.unwrap();
        remote
            .upload(t.get("Projekt").map(|n| n.id), "Neu.txt", b"neu".to_vec())
            .await
            .unwrap();
        sync_pair(&remote, &pair, &none, &state).await.unwrap();
        assert_eq!(std::fs::read(local.join("Plan.txt")).unwrap(), b"zwei!");
        assert!(!local.join("Projekt/Notiz.txt").exists());
        assert_eq!(
            std::fs::read(local.join("Projekt/Neu.txt")).unwrap(),
            b"neu"
        );

        // 3. Changed on both sides: both are kept.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        remote
            .upload(base, "Plan.txt", b"im Drive".to_vec())
            .await
            .unwrap();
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
        assert!(
            !t.contains_key("Projekt") && !t.contains_key(&other),
            "{:?}",
            t.keys().collect::<Vec<_>>()
        );
        assert!(t.contains_key("Plan.txt"));

        remote.delete(base.unwrap()).await.unwrap();
        std::fs::remove_dir_all(tmp).unwrap();
    }
}
