//! Desktop, Documents, Pictures … in the Ondura folder (Windows).
//!
//! When their backup is on, Windows is told that these folders are in the
//! Ondura folder, and what is in them moves there. The Ondura folder then has
//! everything in one place, with Files On-Demand. Elsewhere, and where Windows
//! doesn't allow it, the folders are synced where they are.
//!
//! Moving is the one thing here that touches files nobody has a copy of yet,
//! so:
//!
//! * nothing is ever written over: a different file in the way keeps its
//!   name, the one that comes gets the computer's name added;
//! * to another disk a file is copied, compared, and only then removed;
//! * folders another cloud storage keeps are only copied, the originals stay;
//! * what can't be moved now (a file in use) stays, is shown, and is tried
//!   again before each pass;
//! * no pass runs meanwhile, and what the last pass saw is taken over only
//!   for files that have arrived ([`Move`] is on disk until then). Whatever
//!   is missing after an interruption is merged again, never deleted.
//!
//! Some programs wrote down where a folder is instead of asking Windows. The
//! old place becomes a link to the new one for them, and what they put there
//! in the meantime comes along ([`old_places`]).

use super::*;

/// Room left on the disk the files go to.
const RESERVE: u64 = 1 << 30;

/// Where one of these folders was before it moved into the Ondura folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Origin {
    pub path: String,
    /// The Ondura folder it moved into. Not in it any more: somebody took it
    /// out again, and it stays there.
    pub root: String,
    /// Where the link leads that is at `path` now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// What happens to files that are only in the cloud.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Online {
    /// They are read, which downloads them.
    Read,
    /// They stay where they are.
    Stay,
    /// They go: the drive has them.
    Drop,
}

/// A folder on its way.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Move {
    /// `documents` …
    pub(super) id: String,
    /// Its name in the Ondura folder.
    pub(super) name: String,
    pub(super) from: PathBuf,
    pub(super) to: PathBuf,
    /// The originals stay.
    pub(super) copy: bool,
    pub(super) online: Online,
    /// The user stopped the backup: out of the Ondura folder again.
    pub(super) back: bool,
    /// What is still to be done, as far as it is known (paths below `from`).
    pub(super) left: Option<BTreeSet<String>>,
    /// The folder is synced at its new place already: nothing there makes
    /// room, not even files that are only online.
    #[serde(default)]
    pub(super) late: bool,
}

impl Move {
    /// Whether it goes to a place in the Ondura folder that isn't synced yet:
    /// what is only online there came from the drive.
    fn goes_into_drive(&self) -> bool {
        !self.late && !self.back && self.online != Online::Drop
    }

    /// What is to be told about it goes by where it was.
    fn shown(&self) -> Pair {
        Pair { id: self.id.clone(), drive: None, base: None, local: self.from.clone(), remote: None, virt: false, kept: Vec::new() }
    }
}

fn journal(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.move.json"))
}

/// Paths a copy has brought over already, one in a line: the user may have
/// changed them since.
fn copied(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.copied.txt"))
}

pub(super) fn save(dir: &Path, m: &Move) -> CmdResult<()> {
    let _ = std::fs::create_dir_all(dir);
    let tmp = journal(dir, &m.id).with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec(m).unwrap_or_default()).and_then(|()| std::fs::rename(&tmp, journal(dir, &m.id))).map_err(|e| e.to_string())
}

pub(super) fn load(dir: &Path, id: &str) -> Option<Move> {
    std::fs::read(journal(dir, id)).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

pub(super) fn end(dir: &Path, id: &str) {
    let _ = std::fs::remove_file(journal(dir, id));
    let _ = std::fs::remove_file(copied(dir, id));
}

/// Whether `path` is `folder` or in it, as the system compares names.
pub(super) fn inside(path: &Path, folder: &Path) -> bool {
    if cfg!(windows) { Path::new(&folded(&path.to_string_lossy())).starts_with(folded(&folder.to_string_lossy())) } else { path.starts_with(folder) }
}

// -------------------------------------------------- carrying the files --

/// What came of it.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Carried {
    pub(super) files: usize,
    /// Not moved: path and why.
    pub(super) left: Vec<(String, String)>,
    /// Only in the cloud, and left there.
    pub(super) online: usize,
}

/// Files the user knows nothing of, or that belong to an open document.
fn unnoticed(rel: &str) -> bool {
    ignored(name_of(rel))
}

struct Carrier<'a> {
    m: &'a Move,
    /// What was uploaded of the copy in the Ondura folder (`from` when that
    /// one goes, else `to`): unchanged since, it isn't needed any more.
    uploaded: &'a HashMap<String, Seen>,
    /// Another disk.
    far: bool,
    done: HashSet<String>,
    log: Option<std::fs::File>,
    out: Carried,
}

fn at(folder: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(folder.to_path_buf(), |p, name| p.join(name))
}

fn node(meta: &std::fs::Metadata) -> LocalNode {
    LocalNode { folder: meta.is_dir(), size: if meta.is_dir() { 0 } else { meta.len() }, mtime: mtime(meta), born: 0, cloud: cloud::state(meta) }
}

/// Takes the contents of `m.from` to `m.to`. Fails only when it is to stop
/// ([`guard::HALTED`]) or `from` can't be read.
pub(super) fn carry(dir: &Path, m: &Move, uploaded: &HashMap<String, Seen>) -> CmdResult<Carried> {
    use std::io::Write;
    std::fs::create_dir_all(&m.to).map_err(|e| format!("{}: {e}", m.to.display()))?;
    let _ = std::fs::create_dir_all(dir);
    let done: HashSet<String> = std::fs::read_to_string(copied(dir, &m.id)).unwrap_or_default().lines().map(str::to_string).collect();
    let log = if m.copy { Some(std::fs::OpenOptions::new().create(true).append(true).open(copied(dir, &m.id)).map_err(|e| e.to_string())?) } else { None };
    let mut c = Carrier { m, uploaded, far: false, done, log, out: Carried::default() };
    match &m.left {
        None => {
            c.folder("")?;
        }
        Some(left) => {
            for rel in left {
                // Its folder may have gone meanwhile, or come to be.
                if let Some(folder) = parent_of(rel) {
                    std::fs::create_dir_all(at(&m.to, folder)).map_err(|e| e.to_string())?;
                }
                c.entry(rel)?;
            }
        }
    }
    if let Some(log) = &mut c.log {
        let _ = log.flush();
    }
    Ok(c.out)
}

impl Carrier<'_> {
    fn leave(&mut self, rel: &str, why: String) {
        if !unnoticed(rel) {
            self.out.left.push((rel.to_string(), why));
        }
    }

    /// The contents of a folder that is on both sides.
    fn folder(&mut self, rel: &str) -> CmdResult<()> {
        let from = at(&self.m.from, rel);
        let entries = match std::fs::read_dir(if rel.is_empty() { &self.m.from } else { &from }) {
            Ok(e) => e,
            Err(e) if rel.is_empty() => return Err(format!("{}: {e}", self.m.from.display())),
            Err(e) => {
                self.leave(rel, e.to_string());
                return Ok(());
            }
        };
        let mut names: Vec<std::ffi::OsString> = Vec::new();
        for e in entries {
            match e {
                Ok(e) => names.push(e.file_name()),
                Err(e) => self.leave(rel, e.to_string()),
            }
        }
        names.sort();
        for name in names {
            match name.to_str() {
                Some(name) => self.entry(&join(rel, name))?,
                // Such a name can't be written down.
                None => self.leave(&join(rel, &name.to_string_lossy()), ondura_i18n::tr!("Dieser Name ist nicht lesbar. Bitte verschieben Sie das Element selbst.")),
            }
        }
        Ok(())
    }

    fn entry(&mut self, rel: &str) -> CmdResult<()> {
        if guard::halting() {
            return Err(guard::HALTED.into());
        }
        let (from, to) = (at(&self.m.from, rel), at(&self.m.to, rel));
        let meta = match std::fs::symlink_metadata(&from) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => {
                self.leave(rel, e.to_string());
                return Ok(());
            }
        };
        // Links stay: "My Music" in Documents, for old programs. Our own
        // files are for the folder they are in.
        if meta.file_type().is_symlink() || name_of(rel).starts_with(".ondura") || (!rel.contains('/') && name_of(rel).eq_ignore_ascii_case("desktop.ini")) || self.done.contains(rel) {
            return Ok(());
        }
        let here = node(&meta);
        let there = std::fs::symlink_metadata(&to).ok();
        if here.folder {
            return self.whole_folder(rel, &from, &to, &here, there.as_ref());
        }
        if here.cloud.dehydrated {
            match self.m.online {
                Online::Read => {}
                Online::Stay => {
                    self.out.online += 1;
                    return Ok(());
                }
                Online::Drop => {
                    if let Err(e) = std::fs::remove_file(&from) {
                        self.leave(rel, e.to_string());
                    }
                    return Ok(());
                }
            }
        }
        if self.m.online == Online::Drop && self.is_uploaded(rel, &here) {
            if let Err(e) = std::fs::remove_file(&from) {
                self.leave(rel, e.to_string());
            }
            return Ok(());
        }
        if let Err(e) = self.file(rel, &from, &to, &here, there.as_ref()) {
            let why = if here.cloud.dehydrated { ondura_i18n::tr!("Diese Datei liegt nur online bei einem anderen Cloudspeicher und lässt sich hier nicht lesen. Laden Sie sie dort herunter, dann wird sie synchronisiert.") } else { e.to_string() };
            self.leave(rel, why);
        }
        Ok(())
    }

    fn is_uploaded(&self, rel: &str, n: &LocalNode) -> bool {
        self.uploaded.get(rel).is_some_and(|s| !s.folder && !local_changed(n, s))
    }

    fn whole_folder(&mut self, rel: &str, from: &Path, to: &Path, here: &LocalNode, there: Option<&std::fs::Metadata>) -> CmdResult<()> {
        match there {
            // At once, when it is on the same disk and nothing in it is open.
            None if !self.m.copy && self.m.online == Online::Read && !self.far => match cloud::rename_new(from, to) {
                Ok(()) => {
                    self.out.files += walk_local(to, &mut Vec::new()).values().filter(|n| !n.folder).count();
                    return Ok(());
                }
                Err(e) => self.far |= e.kind() == std::io::ErrorKind::CrossesDevices,
            },
            Some(t) if !t.is_dir() || t.file_type().is_symlink() => {
                // A file where the folder is to go: that gets another name.
                match free_name(to).and_then(|other| cloud::rename_new(to, &other)) {
                    Ok(()) => {}
                    Err(e) => {
                        self.leave(rel, e.to_string());
                        return Ok(());
                    }
                }
            }
            _ => {}
        }
        let made = !to.is_dir();
        // An old copy may have folders that are gone since: only for files.
        if self.m.online != Online::Drop
            && let Err(e) = std::fs::create_dir_all(to)
        {
            self.leave(rel, e.to_string());
            return Ok(());
        }
        self.folder(rel)?;
        if made && here.mtime > 0 && to.is_dir() {
            let _ = cloud::set_date(to, here.mtime);
        }
        if !self.m.copy {
            // Only when it is empty.
            let _ = std::fs::remove_dir(from);
        }
        Ok(())
    }

    fn file(&mut self, rel: &str, from: &Path, to: &Path, here: &LocalNode, there: Option<&std::fs::Metadata>) -> std::io::Result<()> {
        let mut to = to.to_path_buf();
        if let Some(t) = there {
            let t = if t.file_type().is_symlink() { None } else { Some(node(t)) };
            match t {
                // Only its name is there, the content is in the drive. The
                // next pass compares the two.
                Some(t) if t.cloud.dehydrated && self.m.goes_into_drive() => std::fs::remove_file(&to)?,
                // Or with another cloud storage.
                Some(t) if t.cloud.dehydrated => to = free_name(&to)?,
                Some(t) if !t.folder && t.size == here.size && digest(from)? == digest(&to)? => {
                    if here.mtime < t.mtime {
                        let _ = cloud::set_date(&to, here.mtime);
                    }
                    return self.came(rel, from);
                }
                // From an earlier sync and unchanged since.
                Some(t) if self.m.online != Online::Drop && !t.folder && self.is_uploaded(rel, &t) => std::fs::remove_file(&to)?,
                _ => to = free_name(&to)?,
            }
        }
        if let Some(folder) = to.parent() {
            std::fs::create_dir_all(folder)?;
        }
        if !self.m.copy && !self.far {
            match cloud::rename_new(from, &to) {
                Ok(()) => {
                    self.out.files += 1;
                    return Ok(());
                }
                Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => self.far = true,
                Err(e) => return Err(e),
            }
        }
        // Beside it first, so that nobody finds half a file under its name.
        let part = to.with_file_name(format!(".ondura-{}.partial", uuid::Uuid::new_v4().simple()));
        let copy = || {
            std::fs::copy(from, &part)?;
            let _ = cloud::set_date(&part, here.mtime);
            let now = node(&std::fs::symlink_metadata(from)?);
            if (now.size, now.mtime) != (here.size, here.mtime) || digest(from)? != digest(&part)? {
                return Err(std::io::Error::other(ondura_i18n::tr!("Die Datei wird gerade geändert.")));
            }
            cloud::rename_new(&part, &to)
        };
        if let Err(e) = copy() {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
        self.out.files += 1;
        self.came(rel, from)
    }

    /// `rel` is at its new place.
    fn came(&mut self, rel: &str, from: &Path) -> std::io::Result<()> {
        use std::io::Write;
        match &mut self.log {
            Some(log) => writeln!(log, "{rel}"),
            None => std::fs::remove_file(from),
        }
    }
}

/// A name beside `to` that isn't taken, with the computer's name.
fn free_name(to: &Path) -> std::io::Result<PathBuf> {
    let (name, computer) = (to.file_name().unwrap_or_default().to_string_lossy().into_owned(), computer_name());
    std::iter::once(conflict_name(&name, &computer))
        .chain((2..1000).map(|n| conflict_name(&name, &format!("{computer} {n}"))))
        .map(|n| to.with_file_name(n))
        .find(|p| std::fs::symlink_metadata(p).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound))
        .ok_or_else(|| std::io::Error::other("no free name"))
}

/// Bytes a move has to write, `None` when it only renames.
fn to_write(m: &Move) -> Option<u64> {
    if !m.copy {
        // Asked with an empty file: the same disk or not.
        let (a, b) = (m.from.join(".ondura-disk.partial"), m.to.join(".ondura-disk.partial"));
        let near = std::fs::write(&a, b"").and_then(|()| cloud::rename_new(&a, &b)).is_ok();
        let _ = std::fs::remove_file(&a);
        let _ = std::fs::remove_file(&b);
        if near {
            return None;
        }
    }
    Some(walk_local(&m.from, &mut Vec::new()).values().filter(|n| m.online == Online::Read || !n.cloud.dehydrated).map(|n| n.size).sum())
}

// ------------------------------------------------------ which and when --

/// Why a folder is synced where it is instead.
fn stays(c: &Config, id: &str, name: &str, from: &Path) -> bool {
    let root = root_of(c);
    let others = ["desktop", "documents", "pictures", "music", "videos", "downloads"].into_iter().filter(|o| *o != id).filter_map(|o| cloud::known_folder(o).map(|p| (o, p)));
    !cloud::folders_move()
        || c.account.is_none()
        // A name that can't be used as it is on this computer.
        || safe_name(name) != name
        || c.shortcuts.iter().any(|s| safe_name(&s.name).eq_ignore_ascii_case(name))
        // Taken out of the Ondura folder by the user or another program.
        || c.origins.get(id).is_some_and(|o| inside(&root, Path::new(&o.root)) && inside(Path::new(&o.root), &root))
        // In the network, a whole disk, the home folder or around the Ondura folder.
        || from.to_string_lossy().starts_with(r"\\")
        || from.parent().is_none()
        || inside(&home(), from)
        || inside(&root, from)
        // Another of these folders is in it (or the same) and doesn't go first.
        || others.into_iter().any(|(o, p)| inside(&p, from) && (!profile_on(c, o) || inside(from, &p)))
}

/// Folders that couldn't be moved, and when: tried again later.
static FAILED: Mutex<BTreeMap<String, i64>> = Mutex::new(BTreeMap::new());
const AGAIN: i64 = 3600;

/// The folders to move now, the innermost first.
fn wanted(dir: &Path, c: &Config) -> Vec<Move> {
    let mut out: Vec<Move> = Vec::new();
    for (id, name) in profile_names() {
        if !profile_on(c, id) || load(dir, id).is_some() || moved_into_root(c, id) || FAILED.lock().unwrap().get(id).is_some_and(|t| now() - t < AGAIN) {
            continue;
        }
        let name = c.names.get(id).cloned().unwrap_or(name);
        let Some(from) = cloud::known_folder(id).filter(|p| p.is_dir()) else { continue };
        // What an earlier release wrote down about it is looked through by a
        // pass first.
        if stays(c, id, &name, &from) || guard::unsettled(dir, id) {
            continue;
        }
        let copy = cloud::of_another_cloud(&from);
        // Out of an Ondura folder used before: what is only online there can't
        // be read any more, and comes from the drive.
        let ours = c.origins.get(id).is_some_and(|o| inside(&from, Path::new(&o.root)));
        let online = if ours { Online::Stay } else { Online::Read };
        out.push(Move { id: id.into(), to: root_of(c).join(&name), name, from, copy, online, back: false, left: None, late: false });
    }
    out.sort_by_key(|m| std::cmp::Reverse(m.from.components().count()));
    out
}

/// Whether a pass left folders that can move now.
pub(super) fn waiting(dir: &Path) -> bool {
    let c = config();
    c.account.is_some() && !c.paused && !wanted(dir, &c).is_empty()
}

/// Moves the folders that are to be in the Ondura folder there, and goes on
/// with those on their way. Between two passes only.
pub(super) fn run(dir: &Path) -> CmdResult<()> {
    for (id, _) in profile_names() {
        let Some(m) = load(dir, id) else { continue };
        let shown = m.shown();
        if let Err(e) = go_on(dir, m) {
            if e == guard::HALTED {
                return Err(e);
            }
            // Once more before the next pass. This one sees to the rest.
            tracing::warn!(error = %e, folder = id, "a folder is still on its way");
            problem(&shown, "", e);
        }
    }
    for m in wanted(dir, &config()) {
        let id = m.id.clone();
        if let Err(e) = begin(dir, m) {
            if e == guard::HALTED {
                return Err(e);
            }
            tracing::warn!(error = %e, folder = id, "a folder stays where it is");
            FAILED.lock().unwrap().insert(id, now());
        }
    }
    match old_places(dir) {
        Err(e) if e != guard::HALTED => {
            tracing::warn!(error = %e, "the old places of the folders are left for later");
            Ok(())
        }
        other => other,
    }
}

/// The backup of a folder begins or ends: what went wrong before doesn't
/// count any more.
pub(super) fn retry(id: &str) {
    FAILED.lock().unwrap().remove(id);
}

fn begin(dir: &Path, m: Move) -> CmdResult<()> {
    std::fs::create_dir_all(&m.to).map_err(|e| format!("{}: {e}", m.to.display()))?;
    room(&m)?;
    // From here on the drive's folder of that name belongs to this one. What
    // the Ondura folder knew of it is only good for telling which files there
    // are old copies.
    let root = Pair { id: "root".into(), drive: None, base: None, local: root_of(&config()), remote: None, virt: false, kept: Vec::new() };
    let mut seen = load_state(dir, &root);
    set_aside(dir, &mut seen, |p| p == m.name || p.starts_with(&format!("{}/", m.name)));
    save_state(dir, &root, &seen);
    save(dir, &m)?;
    cloud::copy_look(&m.from, &m.to);
    show_large(&m.id, &m.to);
    if let Err(e) = cloud::set_known_folder(&m.id, &m.to) {
        end(dir, &m.id);
        return Err(e);
    }
    go_on(dir, m)
}

/// Pictures and Videos open with large previews, as at their old places.
pub(super) fn show_large(id: &str, folder: &Path) {
    let kind = match id {
        "pictures" => "Pictures",
        "videos" => "Videos",
        _ => return,
    };
    if let Err(e) = cloud::show_as(folder, kind) {
        tracing::warn!(error = %e, folder = id, "could not set how the Explorer shows it");
    }
}

/// Remembers where a folder was, for the day its backup ends.
fn note_origin(m: &Move) -> CmdResult<()> {
    let mut c = config();
    let root = root_of(&c);
    let before = c.origins.get(&m.id);
    if before.is_some_and(|o| Path::new(&o.root) == root) {
        return Ok(());
    }
    let path = match before {
        // It was in another Ondura folder up to now.
        Some(o) if inside(&m.from, Path::new(&o.root)) => o.path.clone(),
        // Not back to a cloud storage that isn't used any more.
        _ if m.copy => default_place(&m.id).to_string_lossy().into_owned(),
        _ => m.from.to_string_lossy().into_owned(),
    };
    let link = before.and_then(|o| o.link.clone());
    c.origins.insert(m.id.clone(), Origin { path, root: root.to_string_lossy().into_owned(), link });
    save_config(&c)
}

fn default_place(id: &str) -> PathBuf {
    cloud::default_folder(id).unwrap_or_else(|| {
        let mut name = id.to_string();
        name[..1].make_ascii_uppercase();
        home().join(name)
    })
}

/// The backup of a folder ends: it is where it was before, with a copy of
/// what is on this computer. Everything also stays in the Ondura folder and
/// in the drive.
pub(super) fn stop(dir: &Path, c: &mut Config, id: &str, name: &str) -> CmdResult<()> {
    retry(id);
    let origin = c.origins.get(id).cloned();
    if let Some(from) = cloud::known_folder(id).filter(|_| moved_into_root(c, id)) {
        let to = origin.as_ref().map(|o| PathBuf::from(&o.path)).filter(|p| !inside(p, &root_of(c))).unwrap_or_else(|| default_place(id));
        // A real folder again, not the link to the one it leaves.
        if leads_to(&to).is_some_and(|t| same_place(&t, &from) || origin.as_ref().is_some_and(|o| o.is_link(&t))) {
            cloud::unlink(&to).map_err(|e| format!("{}: {e}", to.display()))?;
        }
        std::fs::create_dir_all(&to).map_err(|e| format!("{}: {e}", to.display()))?;
        let m = Move { id: id.into(), name: name.into(), from, to, copy: true, online: Online::Stay, back: true, left: None, late: false };
        room(&m)?;
        end(dir, id);
        save(dir, &m)?;
        if let Err(e) = cloud::set_known_folder(id, &m.to) {
            end(dir, id);
            return Err(e);
        }
    } else {
        end(dir, id);
    }
    c.origins.remove(id);
    Ok(())
}

/// Whether the files fit on the disk they go to.
pub(super) fn room(m: &Move) -> CmdResult<()> {
    if let (Some(size), Some(free)) = (to_write(m), cloud::free_space(&m.to))
        && size.saturating_add(RESERVE) > free
    {
        return Err(ondura_i18n::tr!("Auf dem Laufwerk von „{0}“ ist nicht genug Platz.", m.to.display()));
    }
    Ok(())
}

fn go_on(dir: &Path, mut m: Move) -> CmdResult<()> {
    let id = m.id.clone();
    // That can take a while.
    set_status(|s| {
        if s.state == "checking" {
            s.state = "syncing";
        }
    });
    // Cut off between two steps. (Not when only a few files are left: it may
    // have been put elsewhere since.)
    if m.left.is_none() && cloud::known_folder(&id).is_some_and(|p| p != m.to) {
        // Windows would take a place that isn't there as well.
        std::fs::create_dir_all(&m.to).map_err(|e| format!("{}: {e}", m.to.display()))?;
        cloud::set_known_folder(&id, &m.to)?;
    }
    if !m.back {
        note_origin(&m)?;
    }
    let old = if m.back { HashMap::new() } else { below_name(load_aside(dir), &m.name) };
    let first = m.left.is_none();
    let carried = match carry(dir, &m, &old) {
        Ok(c) => c,
        Err(e) if e == guard::HALTED => return Err(e),
        // Perhaps its disk is away.
        Err(e) if m.from.is_dir() || !m.from.parent().is_some_and(Path::is_dir) => {
            tracing::warn!(error = %e, folder = id, "not everything could be moved yet");
            return Ok(());
        }
        // There is nothing (any more).
        Err(_) => Carried::default(),
    };
    tracing::info!(folder = id, files = carried.files, left = carried.left.len(), online = carried.online, "profile folder moved");
    follow(&m.from, &m.to);
    if first && !m.back {
        take_over(dir, &m)?;
    }
    let shown = m.shown();
    for (path, why) in &carried.left {
        problem(&shown, path, why.clone());
    }
    if first && let Some(app) = app() {
        use ondura_i18n::tr;
        let text = match (m.back, carried.online) {
            (false, _) => tr!("„{0}“ ist jetzt im Ondura-Ordner.", m.name),
            (true, 0) => String::new(),
            (true, n) => tr!("Dateien, die nur online sind, bleiben im Ondura-Ordner: {0} aus „{1}“.", n, m.name),
        };
        if !text.is_empty() {
            crate::notify::show(&app, &tr!("Ondura Drive"), &text, crate::notify::Target::App("drive"));
        }
    }
    if carried.left.is_empty() {
        end(dir, &id);
        if !m.copy {
            clean_up(&m.from);
        }
    } else {
        m.left = Some(carried.left.into_iter().map(|(p, _)| p).collect());
        save(dir, &m)?;
    }
    Ok(())
}

// ------------------------------------------------------ the old places --

/// Folders inside of these that have a place of their own in Windows, once
/// something set it: they would stay behind.
const INNER: [&str; 7] = ["screenshots", "camera-roll", "saved-pictures", "photo-albums", "playlists", "captures", "recorded-calls"];

/// Tells Windows that what it looks for in `from` is in `to` now.
fn follow(from: &Path, to: &Path) {
    for id in INNER {
        let Some(old) = cloud::known_folder(id).filter(|p| inside(p, from) && !inside(p, to)) else { continue };
        let new = to.join(old.components().skip(from.components().count()).collect::<PathBuf>());
        if let Err(e) = std::fs::create_dir_all(&new).map_err(|e| e.to_string()).and_then(|()| cloud::set_known_folder(id, &new)) {
            // The link leads there as well.
            tracing::debug!(error = %e, folder = id, "a folder in a moved one keeps its old place");
        }
    }
}

fn same_place(a: &Path, b: &Path) -> bool {
    inside(a, b) && inside(b, a)
}

/// Where a link leads; `None` for a folder, and where there is nothing.
fn leads_to(path: &Path) -> Option<PathBuf> {
    let link = std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink());
    let to = std::fs::read_link(path).ok().filter(|_| link)?;
    Some(to.to_str().and_then(|t| t.strip_prefix(r"\\?\")).map(PathBuf::from).unwrap_or(to))
}

impl Origin {
    fn is_link(&self, target: &Path) -> bool {
        self.link.as_ref().is_some_and(|l| same_place(Path::new(l), target))
    }
}

/// Sees to the places the folders had before: see the top. Between two
/// passes only.
fn old_places(dir: &Path) -> CmdResult<()> {
    let c = config();
    for (id, name) in profile_names() {
        let (Some(origin), Some(new)) = (c.origins.get(id), cloud::known_folder(id)) else { continue };
        let old = PathBuf::from(&origin.path);
        let link = if !moved_into_root(&c, id) {
            // Somebody put the folder elsewhere: programs find that one, and
            // at the old place there may be a real folder again.
            if leads_to(&old).is_some_and(|t| origin.is_link(&t)) {
                if let Err(e) = cloud::unlink(&old) {
                    tracing::warn!(error = %e, folder = id, "the link at the old place stays");
                    continue;
                }
                if same_place(&old, &new) {
                    std::fs::create_dir(&old).map_err(|e| format!("{}: {e}", old.display()))?;
                }
            }
            None
        } else if !profile_on(&c, id) || load(dir, id).is_some() || !new.is_dir() || inside(&old, &new) || inside(&new, &old) || inside(&old, &root_of(&c)) {
            continue;
        } else {
            let name = c.names.get(id).cloned().unwrap_or(name);
            match old_place(dir, id, &name, &old, &new, origin) {
                Ok(true) => Some(new.to_string_lossy().into_owned()),
                Ok(false) => continue,
                Err(e) if e == guard::HALTED => return Err(e),
                Err(e) => {
                    tracing::debug!(error = %e, folder = id, "no link at the old place yet");
                    continue;
                }
            }
        };
        if link != origin.link {
            let mut c = config();
            if let Some(o) = c.origins.get_mut(id) {
                o.link = link;
                save_config(&c)?;
            }
        }
    }
    Ok(())
}

/// Brings what is in `old` to `new` and makes it a link there. Whether it is
/// one now.
fn old_place(dir: &Path, id: &str, name: &str, old: &Path, new: &Path, origin: &Origin) -> CmdResult<bool> {
    let io = |e: std::io::Error| format!("{}: {e}", old.display());
    let missing = || std::fs::symlink_metadata(old).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
    let aside = old.with_file_name(format!(".ondura-old-{}", old.file_name().unwrap_or_default().to_string_lossy()));
    if !missing() && only_traces(&aside) {
        drop_traces(&aside);
    }
    match leads_to(old) {
        Some(t) if same_place(&t, new) => return Ok(true),
        // Ours, to where the folder was up to now.
        Some(t) if origin.is_link(&t) => cloud::unlink(old).map_err(io)?,
        // Somebody else's.
        Some(_) => return Ok(false),
        // Cut off while it was replaced.
        None if missing() && aside.is_dir() => cloud::rename_new(&aside, old).map_err(io)?,
        None => {}
    }
    follow(old, new);
    // Used for another of these folders meanwhile.
    if ["desktop", "documents", "pictures", "music", "videos", "downloads"].into_iter().any(|o| cloud::known_folder(o).is_some_and(|p| inside(&p, old))) {
        return Ok(false);
    }
    if !missing() && !only_traces(old) {
        let m = Move { id: format!("{id}-late"), name: name.into(), from: old.into(), to: new.into(), copy: false, online: Online::Read, back: false, left: None, late: true };
        room(&m)?;
        let carried = carry(dir, &m, &HashMap::new())?;
        if carried.files > 0 {
            tracing::info!(folder = id, files = carried.files, "brought files from the old place");
        }
        for (path, why) in carried.left {
            problem(&m.shown(), &path, why);
        }
    }
    // Not every disk can have links.
    let key = format!("{id} link");
    if FAILED.lock().unwrap().get(&key).is_some_and(|t| now() - t < AGAIN) {
        return Ok(false);
    }
    let link = || {
        cloud::link(old, new).map_err(|e| {
            FAILED.lock().unwrap().insert(key.clone(), now());
            io(e)
        })
    };
    if missing() {
        return link().map(|()| true);
    }
    if !only_traces(old) || std::fs::symlink_metadata(&aside).is_ok() {
        return Ok(false);
    }
    // Out of the way first: a file somebody puts there this moment is never
    // deleted.
    cloud::rename_new(old, &aside).map_err(io)?;
    let linked = if only_traces(&aside) { link().map(|()| true) } else { Ok(false) };
    if linked != Ok(true) {
        cloud::rename_new(&aside, old).map_err(io)?;
        return linked;
    }
    drop_traces(&aside);
    Ok(true)
}

/// What the system and Ondura Drive put into a folder themselves.
fn trace(e: &std::fs::DirEntry) -> bool {
    let name = e.file_name().to_string_lossy().to_ascii_lowercase();
    match e.file_type() {
        Ok(t) if t.is_symlink() => cloud::is_system_link(&e.path()),
        Ok(t) => t.is_file() && (matches!(name.as_str(), "desktop.ini" | "thumbs.db" | ".ds_store" | ".directory") || name.starts_with(".ondura-folder-")),
        Err(_) => false,
    }
}

pub(super) fn only_traces(folder: &Path) -> bool {
    std::fs::read_dir(folder).is_ok_and(|mut all| all.all(|e| e.is_ok_and(|e| trace(&e))))
}

pub(super) fn drop_traces(folder: &Path) {
    for e in std::fs::read_dir(folder).into_iter().flatten().flatten().filter(trace) {
        let link = e.file_type().is_ok_and(|t| t.is_symlink());
        let _ = if link { cloud::unlink(&e.path()) } else { std::fs::remove_file(e.path()) };
    }
    // Such folders are marked read only.
    #[cfg(windows)]
    if let Ok(mut p) = std::fs::metadata(folder).map(|m| m.permissions()) {
        #[allow(clippy::permissions_set_readonly_false)]
        p.set_readonly(false);
        let _ = std::fs::set_permissions(folder, p);
    }
    if let Err(e) = std::fs::remove_dir(folder) {
        tracing::debug!(error = %e, folder = %folder.display(), "an emptied folder stays");
    }
}

/// Our own files in a folder that isn't synced any more.
fn clean_up(folder: &Path) {
    for e in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if e.file_name().to_string_lossy().starts_with(".ondura-folder-") {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// What the last pass saw where the folder was counts at its new place, for
/// what has arrived there as it was.
fn take_over(dir: &Path, m: &Move) -> CmdResult<()> {
    if let Some((base, seen)) = guard::trusted(dir, &m.id, &m.from, config().account.as_deref().unwrap_or_default()) {
        let root = Pair { id: "root".into(), drive: None, base: None, local: root_of(&config()), remote: None, virt: false, kept: Vec::new() };
        let mut all = load_state(dir, &root);
        all.insert(m.name.clone(), Seen { id: base, folder: true, size: 0, r: 0, l: 0, c: None });
        let mut arrived: Vec<(String, Seen)> = seen.into_iter().filter(|(p, s)| std::fs::symlink_metadata(at(&m.to, p)).is_ok_and(|meta| meta.is_dir() == s.folder && !local_changed(&node(&meta), s))).collect();
        // Folders before what is in them.
        arrived.sort_by(|a, b| a.0.cmp(&b.0));
        all.extend(arrived.into_iter().map(|(p, s)| (format!("{}/{p}", m.name), s)));
        save_state(dir, &root, &all);
    }
    guard::forget(dir, &m.id);
    Ok(())
}

// ------------------------------------------- old copies in the way --

fn aside(dir: &Path) -> PathBuf {
    dir.join("aside.json")
}

fn load_aside(dir: &Path) -> HashMap<String, Seen> {
    std::fs::read(aside(dir)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Takes entries out of the state of the Ondura folder that don't belong to
/// it any more, and remembers them: a copy that is still what was uploaded
/// may go.
pub(super) fn set_aside(dir: &Path, seen: &mut HashMap<String, Seen>, which: impl Fn(&str) -> bool) {
    let gone: Vec<String> = seen.keys().filter(|p| which(p)).cloned().collect();
    if gone.is_empty() {
        return;
    }
    let mut old = load_aside(dir);
    old.extend(gone.into_iter().filter_map(|p| seen.remove_entry(&p)));
    let _ = std::fs::create_dir_all(dir);
    if let Err(e) = std::fs::write(aside(dir), serde_json::to_vec(&old).unwrap_or_default()) {
        tracing::warn!(error = %e, "could not remember what was in a folder");
    }
}

fn below_name(all: HashMap<String, Seen>, name: &str) -> HashMap<String, Seen> {
    let inside = format!("{name}/");
    all.into_iter().filter_map(|(p, s)| p.strip_prefix(&inside).map(|rest| (rest.to_string(), s))).collect()
}

/// A folder that is synced where it is, but was in the Ondura folder before
/// its backup was on: that copy goes. Files only it has come along.
pub(super) fn tidy(dir: &Path, c: &Config, pair: &Pair) {
    let (root, Some(name)) = (root_of(c), &pair.remote) else { return };
    let from = root.join(name);
    if from.is_dir() && stays(c, &pair.id, name, &pair.local) && !inside(&pair.local, &from) && !inside(&from, &pair.local) {
        drop_copy(dir, name, &from, &pair.local);
    }
}

fn drop_copy(dir: &Path, name: &str, from: &Path, to: &Path) {
    let m = Move { id: "copy".into(), name: name.into(), from: from.into(), to: to.into(), copy: false, online: Online::Drop, back: false, left: None, late: false };
    match carry(dir, &m, &below_name(load_aside(dir), name)) {
        Ok(c) if c.left.is_empty() => {
            // What is never synced stays, and the folder with it.
            clean_up(from);
            let _ = std::fs::remove_dir(from);
        }
        Ok(c) => tracing::info!(folder = name, left = c.left.len(), "the old copy of a folder isn't empty yet"),
        Err(e) => tracing::warn!(error = %e, folder = name, "the old copy of a folder stays"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folders {
        tmp: PathBuf,
        m: Move,
    }

    impl Folders {
        fn new(name: &str, to: Option<&Path>) -> Folders {
            let tmp = std::env::temp_dir().join(format!("ondura-moves-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&tmp);
            let (from, to) = (tmp.join("Dokumente"), to.map(|t| t.join(format!("ondura-moves-{}", std::process::id()))).unwrap_or_else(|| tmp.join("OnduraDrive")).join("Dokumente"));
            std::fs::create_dir_all(&from).unwrap();
            std::fs::create_dir_all(&to).unwrap();
            Folders { m: Move { id: name.into(), name: "Dokumente".into(), from, to, copy: false, online: Online::Read, back: false, left: None, late: false }, tmp }
        }

        fn write(folder: &Path, rel: &str, text: &str, date: i64) {
            let p = at(folder, rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, text).unwrap();
            cloud::set_date(&p, date).unwrap();
        }

        fn carry(&self, uploaded: &HashMap<String, Seen>) -> Carried {
            carry(&self.tmp.join("state"), &self.m, uploaded).unwrap()
        }

        /// Files below a folder: name, contents, date.
        fn list(folder: &Path) -> Vec<(String, String, i64)> {
            walk_local(folder, &mut Vec::new()).into_iter().filter(|(_, n)| !n.folder).map(|(p, n)| (p.clone(), std::fs::read_to_string(at(folder, &p)).unwrap(), n.mtime)).collect()
        }
    }

    impl Drop for Folders {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.tmp);
            let _ = std::fs::remove_dir_all(self.m.to.parent().unwrap());
        }
    }

    fn all(list: &[(&str, &str, i64)]) -> Vec<(String, String, i64)> {
        let mut out: Vec<_> = list.iter().map(|(a, b, c)| (a.to_string(), b.to_string(), *c)).collect();
        out.sort();
        out
    }

    fn move_with_files_in_the_way(f: &Folders) {
        for (rel, text, date) in [("a.txt", "a", 100), ("Tief/b.txt", "b", 200), ("Tief/nur hier/c.txt", "c", 300), ("gleich.txt", "gleich", 100), ("anders.txt", "von hier", 500), ("alt.txt", "neu", 600)] {
            Folders::write(&f.m.from, rel, text, date);
        }
        std::fs::create_dir_all(f.m.from.join("Leer/Leer")).unwrap();
        cloud::set_date(&f.m.from.join("Leer"), 50).unwrap();
        for (rel, text, date) in [("Tief/dort.txt", "dort", 10), ("gleich.txt", "gleich", 900), ("anders.txt", "von dort", 400), ("alt.txt", "hochgeladen", 20)] {
            Folders::write(&f.m.to, rel, text, date);
        }
        let uploaded = HashMap::from([("alt.txt".to_string(), Seen { id: 1, folder: false, size: 11, r: 0, l: 20, c: None })]);
        let done = f.carry(&uploaded);
        assert!(done.left.is_empty(), "{done:?}");
        let other = conflict_name("anders.txt", &computer_name());
        let want = all(&[("a.txt", "a", 100), ("Tief/b.txt", "b", 200), ("Tief/nur hier/c.txt", "c", 300), ("Tief/dort.txt", "dort", 10), ("gleich.txt", "gleich", 100), ("anders.txt", "von dort", 400), (&other, "von hier", 500), ("alt.txt", "neu", 600)]);
        assert_eq!(Folders::list(&f.m.to), want);
        assert_eq!(mtime(&std::fs::metadata(f.m.to.join("Leer")).unwrap()), 50);
        assert!(f.m.to.join("Leer/Leer").is_dir());
        assert_eq!(std::fs::read_dir(&f.m.from).unwrap().count(), 0, "nothing stays behind");
        // Once more changes nothing.
        assert_eq!(f.carry(&uploaded), Carried::default());
        assert_eq!(Folders::list(&f.m.to), want);
    }

    #[test]
    fn moves_without_writing_over_anything() {
        move_with_files_in_the_way(&Folders::new("near", None));
    }

    /// To another disk, which is copying, comparing and removing.
    #[cfg(target_os = "linux")]
    #[test]
    fn moves_to_another_disk() {
        use std::os::unix::fs::MetadataExt;
        let other = Path::new("/dev/shm");
        if other.metadata().map(|m| m.dev()).ok() == std::env::temp_dir().metadata().map(|m| m.dev()).ok() || !other.is_dir() {
            return;
        }
        let f = Folders::new("far", Some(other));
        assert_eq!(to_write(&f.m), Some(0));
        move_with_files_in_the_way(&f);
    }

    /// Out of a folder another cloud storage keeps: the originals stay, and
    /// what the user changes in the copy isn't undone by a second try.
    #[test]
    fn copies_what_belongs_to_another_cloud() {
        let mut f = Folders::new("copy", None);
        f.m.copy = true;
        for (rel, text, date) in [("a.txt", "a", 100), ("Tief/b.txt", "b", 200)] {
            Folders::write(&f.m.from, rel, text, date);
        }
        let before = Folders::list(&f.m.from);
        assert_eq!(f.carry(&HashMap::new()).files, 2);
        assert_eq!((Folders::list(&f.m.from), Folders::list(&f.m.to)), (before.clone(), before.clone()));
        Folders::write(&f.m.to, "a.txt", "weitergeschrieben", 700);
        std::fs::remove_file(f.m.to.join("Tief/b.txt")).unwrap();
        assert_eq!(f.carry(&HashMap::new()), Carried::default());
        assert_eq!(Folders::list(&f.m.to), all(&[("a.txt", "weitergeschrieben", 700)]));
        assert_eq!(Folders::list(&f.m.from), before);
    }

    /// Files that can't be read now come later, the others don't wait.
    #[test]
    fn what_is_in_use_comes_later() {
        let mut f = Folders::new("busy", None);
        for (rel, text) in [("a.txt", "a"), ("Tief/b.txt", "b"), ("Tief/c.txt", "c")] {
            Folders::write(&f.m.from, rel, text, 100);
        }
        Folders::write(&f.m.to, "Tief/c.txt", "anderes", 100);
        // No file is in use on purpose here: what an earlier try left behind.
        f.m.left = Some(BTreeSet::from(["Tief/b.txt".to_string()]));
        assert_eq!(f.carry(&HashMap::new()).files, 1);
        assert!(f.m.from.join("a.txt").exists() && !f.m.from.join("Tief/b.txt").exists());
        assert_eq!(std::fs::read_to_string(f.m.to.join("Tief/b.txt")).unwrap(), "b");
    }

    /// The copy of a folder that is synced where it is: uploaded files go,
    /// others come along, and nothing the user deleted comes back.
    #[test]
    fn an_old_copy_goes() {
        let f = Folders::new("old", None);
        let (root, real) = (f.m.to.clone(), f.m.from.clone());
        for (rel, text, date) in [("a.txt", "alter Stand", 10), ("Weg/geloescht.txt", "x", 10), ("neu.txt", "nie hochgeladen", 30), ("gleich.txt", "g", 40)] {
            Folders::write(&root, rel, text, date);
        }
        for (rel, text, date) in [("a.txt", "neuer Stand", 90), ("gleich.txt", "g", 40)] {
            Folders::write(&real, rel, text, date);
        }
        let state = f.tmp.join("state");
        let seen = |size, l| Seen { id: 1, folder: false, size, r: 0, l, c: None };
        let folder = Seen { id: 1, folder: true, size: 0, r: 0, l: 0, c: None };
        let mut old = HashMap::from([("Dokumente".to_string(), folder.clone()), ("Dokumente/a.txt".into(), seen(11, 10)), ("Dokumente/Weg".into(), folder), ("Dokumente/Weg/geloescht.txt".into(), seen(1, 10)), ("Bilder.txt".into(), seen(1, 1))]);
        set_aside(&state, &mut old, |p| p.starts_with("Dokumente"));
        assert_eq!(old.into_keys().collect::<Vec<_>>(), ["Bilder.txt"]);
        drop_copy(&state, "Dokumente", &root, &real);
        assert!(!root.exists());
        assert_eq!(Folders::list(&real), all(&[("a.txt", "neuer Stand", 90), ("neu.txt", "nie hochgeladen", 30), ("gleich.txt", "g", 40)]));
        assert!(!real.join("Weg").exists());
    }

    /// Programs that wrote down the old place: what they put there comes
    /// along, and from then on they are in the new one.
    #[test]
    fn the_old_place_becomes_a_link() {
        let f = Folders::new("place", None);
        let (dir, old, new) = (f.tmp.join("state"), f.m.from.clone(), f.m.to.clone());
        let place = |origin: &Origin| old_place(&dir, "place", "Dokumente", &old, &new, origin);
        let mut origin = Origin { path: old.to_string_lossy().into_owned(), root: String::new(), link: None };
        for (folder, rel, text, date) in [(&old, "Fotos/2.png", "zwei", 200), (&old, "a.txt", "später", 300), (&old, "desktop.ini", "[.ShellClassInfo]", 1), (&new, "Fotos/1.png", "eins", 100), (&new, "a.txt", "a", 100)] {
            Folders::write(folder, rel, text, date);
        }
        // Somebody's own link isn't in the way of the files, but stays.
        let own = f.tmp.join("anderswo");
        std::fs::create_dir_all(&own).unwrap();
        cloud::link(&old.join("Verweis"), &own).unwrap();
        assert_eq!(place(&origin), Ok(false));
        let files = all(&[("Fotos/1.png", "eins", 100), ("Fotos/2.png", "zwei", 200), ("a.txt", "a", 100), (&conflict_name("a.txt", &computer_name()), "später", 300)]);
        assert_eq!(Folders::list(&new), files);
        assert!(old.join("Verweis").is_dir() && leads_to(&old).is_none());
        cloud::unlink(&old.join("Verweis")).unwrap();
        assert!(own.is_dir());

        assert_eq!(place(&origin), Ok(true));
        assert!(same_place(&leads_to(&old).unwrap(), &new));
        assert_eq!(std::fs::read_dir(&f.tmp).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(".ondura-old")).count(), 0);
        std::fs::write(old.join("Fotos").join("3.png"), "drei").unwrap();
        assert_eq!(std::fs::read_to_string(new.join("Fotos/3.png")).unwrap(), "drei");
        std::fs::remove_file(new.join("Fotos/3.png")).unwrap();
        assert_eq!((place(&origin), Folders::list(&new)), (Ok(true), files.clone()));

        // The Ondura folder moves: only a link of ours follows.
        let next = f.tmp.join("Neu");
        std::fs::create_dir_all(&next).unwrap();
        assert_eq!(old_place(&dir, "place", "Dokumente", &old, &next, &origin), Ok(false));
        origin.link = Some(new.to_string_lossy().into_owned());
        assert_eq!(old_place(&dir, "place", "Dokumente", &old, &next, &origin), Ok(true));
        assert!(same_place(&leads_to(&old).unwrap(), &next));
        assert_eq!(Folders::list(&new), files, "what is behind the link stays");

        // Cut off after the folder was moved out of the way, with a file that
        // came at that moment.
        cloud::unlink(&old).unwrap();
        Folders::write(&f.tmp.join(".ondura-old-Dokumente"), "eben.txt", "eben", 400);
        assert_eq!(old_place(&dir, "place", "Dokumente", &old, &next, &origin), Ok(true));
        assert_eq!(Folders::list(&next), all(&[("eben.txt", "eben", 400)]));
        assert!(!f.tmp.join(".ondura-old-Dokumente").exists() && leads_to(&old).is_some());
        cloud::unlink(&old).unwrap();
    }

    /// There and back with the system's own idea of where Videos is. On
    /// Windows that is the real folder of the user: for build machines. In a
    /// process of its own.
    #[test]
    #[ignore]
    fn a_profile_folder_moves_and_comes_back() {
        let tmp = std::env::temp_dir().join(format!("ondura-moves-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let (dir, old) = (tmp.join("state"), tmp.join("Videos"));
        #[cfg(not(windows))]
        cloud::MOVES.store(true, Ordering::Relaxed);
        let before = cloud::known_folder("videos");
        for (rel, text, date) in [("a.txt", "a", 100_000), ("Urlaub/b.txt", "b", 200_000)] {
            Folders::write(&old, rel, text, date);
        }
        std::fs::create_dir_all(old.join("Leer")).unwrap();
        cloud::set_known_folder("videos", &old).unwrap();
        assert_eq!(cloud::known_folder("videos"), Some(old.clone()));
        // The recordings of games have a place of their own in it.
        let recordings = cloud::known_folder("captures");
        std::fs::create_dir_all(old.join("Aufnahmen")).unwrap();
        cloud::set_known_folder("captures", &old.join("Aufnahmen")).unwrap();

        let hub = Hub { store: Arc::new(Store::open_in_memory().unwrap()), dir: dir.clone(), status: Mutex::new(Status::default()), wake: Notify::new(), app: Mutex::new(None) };
        assert!(HUB.set(Arc::new(hub)).is_ok(), "runs in a process of its own");
        let mut c = Config { account: Some("niemand".into()), root: Some(tmp.join("OnduraDrive").to_string_lossy().into_owned()), desktop: false, documents: false, pictures: false, videos: true, ..Config::default() };
        c.names.insert("videos".into(), "Videos".into());
        save_config(&c).unwrap();
        assert!(waiting(&dir));
        // One that can't go on: the others don't wait for it.
        let music = cloud::known_folder("music");
        let mut stuck = Move { id: "music".into(), name: "Musik".into(), from: tmp.join("Musik"), to: tmp.join("Datei").join("Musik"), copy: false, online: Online::Read, back: false, left: None, late: false };
        std::fs::create_dir_all(&stuck.from).unwrap();
        std::fs::write(tmp.join("Datei"), "keine Mappe").unwrap();
        save(&dir, &stuck).unwrap();
        run(&dir).unwrap();
        assert_eq!((load(&dir, "music"), cloud::known_folder("music")), (Some(stuck.clone()), music.clone()));
        // Put elsewhere while one of its files was left: there it stays.
        let elsewhere = tmp.join("Woanders");
        std::fs::create_dir_all(&elsewhere).unwrap();
        cloud::set_known_folder("music", &elsewhere).unwrap();
        Folders::write(&stuck.from, "lied.txt", "la", 100_000);
        stuck.to = tmp.join("OnduraDrive").join("Musik");
        stuck.left = Some(BTreeSet::from(["lied.txt".to_string()]));
        save(&dir, &stuck).unwrap();
        run(&dir).unwrap();
        assert_eq!((load(&dir, "music"), cloud::known_folder("music")), (None, Some(elsewhere)));
        assert_eq!(Folders::list(&stuck.to), all(&[("lied.txt", "la", 100_000)]));
        if let Some(music) = music {
            cloud::set_known_folder("music", &music).unwrap();
        }
        let new = tmp.join("OnduraDrive").join("Videos");
        let files = all(&[("a.txt", "a", 100_000), ("Urlaub/b.txt", "b", 200_000)]);
        assert_eq!((cloud::known_folder("videos"), Folders::list(&new)), (Some(new.clone()), files.clone()));
        assert!(new.join("Leer").is_dir());
        assert!(!waiting(&dir) && load(&dir, "videos").is_none());
        assert_eq!(cloud::known_folder("captures"), Some(new.join("Aufnahmen")));
        // The old place leads to the new one.
        assert!(same_place(&leads_to(&old).unwrap(), &new));
        assert_eq!(config().origins["videos"].link, Some(new.to_string_lossy().into_owned()));
        assert_eq!(std::fs::read_to_string(old.join("Urlaub").join("b.txt")).unwrap(), "b");
        // As up to 1.1.111: no link, and files that came since.
        cloud::unlink(&old).unwrap();
        let mut c = config();
        c.origins.get_mut("videos").unwrap().link = None;
        save_config(&c).unwrap();
        Folders::write(&old, "Aufnahmen/c.txt", "c", 300_000);
        run(&dir).unwrap();
        let files = [files, all(&[("Aufnahmen/c.txt", "c", 300_000)])].concat();
        let sorted = |mut l: Vec<(String, String, i64)>| {
            l.sort();
            l
        };
        let files = sorted(files);
        assert_eq!(sorted(Folders::list(&new)), files);
        assert!(leads_to(&old).is_some());

        // Its backup ends: back, and everything stays in the Ondura folder.
        let mut c = config();
        assert_eq!(c.origins["videos"].path, old.to_string_lossy());
        stop(&dir, &mut c, "videos", "Videos").unwrap();
        c.videos = false;
        save_config(&c).unwrap();
        run(&dir).unwrap();
        assert!(leads_to(&old).is_none(), "a real folder again");
        assert_eq!((cloud::known_folder("videos"), cloud::known_folder("captures")), (Some(old.clone()), Some(old.join("Aufnahmen"))));
        assert_eq!((sorted(Folders::list(&old)), sorted(Folders::list(&new))), (files.clone(), files));

        if let Some(recordings) = recordings {
            cloud::set_known_folder("captures", &recordings).unwrap();
        }
        if let Some(before) = before {
            cloud::set_known_folder("videos", &before).unwrap();
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A file of that name that is only online with another cloud storage
    /// keeps its place, one of ours makes room.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn online_only_files_of_others_stay() {
        for (n, back) in [(1, true), (2, false)] {
            let mut f = Folders::new(&format!("online{n}"), None);
            f.m.back = back;
            f.m.copy = back;
            let key = format!("online{n}-{}", std::process::id());
            if let Err(e) = cloud::register(&f.m.to, &key, "Another cloud", Arc::new(|_, _| Err("nothing to fetch".into()))) {
                println!("no sync root here: {e}");
                return;
            }
            cloud::create_file(&f.m.to, "a.txt", 7, 1000, 1_700_000_000).unwrap();
            Folders::write(&f.m.from, "a.txt", "von hier", 100_000);
            assert_eq!(f.carry(&HashMap::new()).files, 1);
            let l = walk_local(&f.m.to, &mut Vec::new());
            let here = if back { conflict_name("a.txt", &computer_name()) } else { "a.txt".into() };
            assert_eq!((l.len(), l["a.txt"].cloud.dehydrated, l[&here].size), (if back { 2 } else { 1 }, back, 8), "{l:?}");
            cloud::unregister(&f.m.to, &key);
        }
    }

    #[test]
    fn a_stop_leaves_the_rest_for_later() {
        let f = Folders::new("json", None);
        let dir = f.tmp.join("state");
        save(&dir, &f.m).unwrap();
        assert_eq!(load(&dir, "json"), Some(f.m.clone()));
        end(&dir, "json");
        assert_eq!(load(&dir, "json"), None);
    }
}
