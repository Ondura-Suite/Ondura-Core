//! How Ondura Drive is built into the system.
//!
//! Windows: the Ondura folder is a cloud sync root (Cloud Files API). It has
//! its own entry in the navigation pane of the Explorer, files show their
//! state (cloud only, on this device, always on this device, syncing), and
//! files are only downloaded when they are opened ("Files On-Demand").
//! "Always keep on this device" and "Free up space" of the Explorer set the
//! pin state; the sync passes download or drop the content. Desktop,
//! Documents and Pictures are moved into the Ondura folder (known folder
//! redirection). Files in the Ondura folder
//! get "Copy Ondura link" and "View online" in their context menu.
//!
//! The Ondura folder shows the Ondura Drive icon (Windows: desktop.ini;
//! Linux: GVfs metadata and a .directory file for Dolphin).
//!
//! Linux: the Ondura folder is a bookmark in the sidebar of the file
//! managers (GTK bookmarks); everything is downloaded.

#![allow(dead_code)]

use std::path::Path;

/// What the system knows of a local file of the Ondura folder.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LocalState {
    /// A placeholder of the sync root (Windows).
    pub placeholder: bool,
    /// Its content is not on this device ("cloud only").
    pub dehydrated: bool,
    /// "Always keep on this device".
    pub pinned: bool,
    /// "Free up space".
    pub unpinned: bool,
}

fn time_of(mtime: i64) -> std::time::SystemTime {
    std::time::UNIX_EPOCH + std::time::Duration::from_secs(mtime.max(0) as u64)
}

/// A file whose content is needed while it is only in the drive.
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Wanted {
    /// The item in the drive.
    pub id: i64,
    pub path: std::path::PathBuf,
    pub size: u64,
}

/// Downloads it, handing its bytes to the sink piece by piece (set by
/// drive_sync).
pub type Fetcher = dyn Fn(&Wanted, &mut dyn FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> + Send + Sync;

#[cfg(windows)]
pub use imp::*;

#[cfg(not(windows))]
pub use other::*;

#[cfg(not(windows))]
mod other {
    use super::*;

    pub fn supported() -> bool {
        false
    }
    pub fn metered() -> bool {
        false
    }
    pub fn state(_meta: &std::fs::Metadata) -> LocalState {
        LocalState::default()
    }
    pub fn register(_root: &Path, _key: &str, _display: &str, _fetch: std::sync::Arc<Fetcher>) -> Result<(), String> {
        Ok(())
    }
    pub fn unregister(_root: &Path, _key: &str) {}
    pub fn create_file(_dir: &Path, _name: &str, _id: i64, _size: u64, _mtime: i64) -> Result<(), String> {
        Err("unsupported".into())
    }
    pub fn create_folder(_dir: &Path, _name: &str, _id: i64, _mtime: i64) -> Result<(), String> {
        Err("unsupported".into())
    }
    /// Files that begin with a dot are hidden already.
    pub fn hide(_path: &Path) {}
    pub fn disconnect(_root: &Path) {}
    pub fn connected(_root: &Path) -> bool {
        true
    }
    /// Gives a file or folder another date.
    pub fn set_date(path: &Path, mtime: i64) -> Result<(), String> {
        std::fs::File::open(path).and_then(|f| f.set_modified(time_of(mtime))).map_err(|e| e.to_string())
    }
    pub fn mark_in_sync(_path: &Path, _id: i64) -> Result<(), String> {
        Ok(())
    }
    pub fn settle(_path: &Path, _file: Option<(u64, i64)>) -> Result<bool, String> {
        Ok(false)
    }
    pub fn item_of(_path: &Path) -> Option<(i64, bool)> {
        None
    }
    pub fn leave_out(_path: &Path) -> Result<(), String> {
        Ok(())
    }
    pub fn replace_content(_path: &Path, _id: i64, _size: u64, _mtime: i64, _unchanged: impl FnOnce(&Path) -> bool) -> Result<bool, String> {
        Err("unsupported".into())
    }
    pub fn hydrate(_path: &Path) -> Result<(), String> {
        Ok(())
    }
    pub fn dehydrate(_path: &Path) -> Result<(), String> {
        Ok(())
    }
    /// The tests' profile folders, and a folder of another cloud storage.
    #[cfg(test)]
    pub static FOLDERS: std::sync::Mutex<std::collections::BTreeMap<String, std::path::PathBuf>> = std::sync::Mutex::new(std::collections::BTreeMap::new());
    #[cfg(test)]
    pub static FOREIGN: std::sync::Mutex<Option<std::path::PathBuf>> = std::sync::Mutex::new(None);

    #[cfg(test)]
    pub static MOVES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    /// Only Windows lets a program say where Documents, Pictures … are.
    pub fn folders_move() -> bool {
        #[cfg(test)]
        return MOVES.load(std::sync::atomic::Ordering::Relaxed);
        #[cfg(not(test))]
        false
    }
    pub fn known_folder(id: &str) -> Option<std::path::PathBuf> {
        #[cfg(test)]
        return FOLDERS.lock().unwrap().get(id).cloned();
        #[cfg(not(test))]
        {
            let _ = id;
            None
        }
    }
    pub fn default_folder(_id: &str) -> Option<std::path::PathBuf> {
        None
    }
    pub fn set_known_folder(id: &str, path: &Path) -> Result<(), String> {
        #[cfg(test)]
        if path.is_dir() {
            FOLDERS.lock().unwrap().insert(id.into(), path.into());
        } else {
            return Err("no folder there".into());
        }
        let _ = (id, path);
        Ok(())
    }
    pub fn of_another_cloud(path: &Path) -> bool {
        #[cfg(test)]
        return FOREIGN.lock().unwrap().as_ref().is_some_and(|f| path.starts_with(f));
        #[cfg(not(test))]
        {
            let _ = path;
            false
        }
    }
    pub fn copy_look(_from: &Path, _to: &Path) {}
    pub fn show_as(_folder: &Path, _kind: &str) -> Result<bool, String> {
        Ok(false)
    }

    /// A link to the folder `to`.
    pub fn link(at: &Path, to: &Path) -> std::io::Result<()> {
        std::os::unix::fs::symlink(to, at)
    }
    /// Takes a link away, not what is behind it.
    pub fn unlink(at: &Path) -> std::io::Result<()> {
        std::fs::remove_file(at)
    }
    pub fn is_system_link(_path: &Path) -> bool {
        false
    }

    /// Renames a file or folder, never over something.
    pub fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
        if std::fs::symlink_metadata(to).is_ok() {
            return Err(std::io::ErrorKind::AlreadyExists.into());
        }
        std::fs::rename(from, to)
    }

    pub fn free_space(path: &Path) -> Option<u64> {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        // SAFETY: a path that ends with a zero, and room for the answer.
        let s = unsafe {
            let mut s: libc::statvfs = std::mem::zeroed();
            (libc::statvfs(path.as_ptr(), &mut s) == 0).then_some(s)?
        };
        #[allow(clippy::unnecessary_cast)]
        Some(s.f_bavail as u64 * s.f_frsize as u64)
    }

    /// The Ondura folder in the sidebar of the file managers (GTK
    /// bookmarks: Nautilus, Nemo, Thunar, Caja, file dialogs).
    pub fn sidebar(root: &Path, on: bool) {
        #[cfg(target_os = "linux")]
        {
            let Some(base) = directories::BaseDirs::new() else { return };
            let file = base.config_dir().join("gtk-3.0").join("bookmarks");
            let Ok(uri) = url::Url::from_directory_path(root) else { return };
            let entry = format!("{} Ondura", uri.as_str().trim_end_matches('/'));
            let old = std::fs::read_to_string(&file).unwrap_or_default();
            let mut lines: Vec<&str> = old.lines().filter(|l| !l.ends_with(" Ondura") || !l.starts_with("file://")).collect();
            if on {
                lines.push(&entry);
            }
            let text = lines.join("\n") + "\n";
            if text != old {
                if let Some(dir) = file.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(&file, text);
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = (root, on);
    }
    /// The Ondura Drive icon on the Ondura folder: GVfs metadata (GNOME
    /// Files, Nemo, Caja) and a `.directory` file (KDE's Dolphin).
    pub fn folder_icon(root: &Path, on: bool) {
        #[cfg(target_os = "linux")]
        {
            use std::process::{Command, Stdio};
            const NAME: &str = "ondura-drive";
            const PNG: &str = "/usr/share/icons/hicolor/256x256/apps/ondura-drive.png";
            let gio = |args: &[&std::ffi::OsStr]| {
                let _ = Command::new("gio").args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
            };
            let dir = root.as_os_str();
            if on {
                gio(&["set".as_ref(), dir, "metadata::custom-icon-name".as_ref(), NAME.as_ref()]);
                if Path::new(PNG).exists() {
                    gio(&["set".as_ref(), dir, "metadata::custom-icon".as_ref(), format!("file://{PNG}").as_ref()]);
                }
            } else {
                for key in ["metadata::custom-icon-name", "metadata::custom-icon"] {
                    gio(&["set".as_ref(), "-t".as_ref(), "unset".as_ref(), dir, key.as_ref()]);
                }
            }
            // Dolphin: only a .directory file of our own is written or taken
            // away (one of the user's keeps their view settings).
            let file = root.join(".directory");
            let ours = format!("[Desktop Entry]\nIcon={NAME}\n");
            match std::fs::read_to_string(&file) {
                Ok(old) if old == ours => {
                    if !on {
                        let _ = std::fs::remove_file(&file);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && on => {
                    let _ = std::fs::write(&file, ours);
                }
                _ => {}
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = (root, on);
    }
    /// "Share", "Copy Ondura link", "View online" and "Version history" for
    /// files: scripts of GNOME Files (Nautilus) and a service menu of KDE's
    /// Dolphin. They act on files in the Ondura folder only.
    pub fn context_menu(_roots: &[&Path], on: bool) {
        #[cfg(target_os = "linux")]
        {
            use std::os::unix::fs::PermissionsExt;
            let Some(base) = directories::BaseDirs::new() else { return };
            let exe = std::env::current_exe().unwrap_or_default();
            let exe = exe.to_string_lossy().replace('"', "");
            let verbs = [
                (ondura_i18n::tr!("Freigeben"), "--share-dialog"),
                (ondura_i18n::tr!("Ondura-Link kopieren"), "--share"),
                (ondura_i18n::tr!("Im Browser anzeigen"), "--online"),
                (ondura_i18n::tr!("Versionsverlauf"), "--versions"),
            ];
            // Nautilus: one script per command (menu "Scripts").
            let scripts = base.data_dir().join("nautilus").join("scripts");
            if let Ok(entries) = std::fs::read_dir(&scripts) {
                for e in entries.flatten() {
                    if e.file_name().to_string_lossy().starts_with("Ondura – ") {
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
            if on && scripts.parent().is_some_and(|p| p.exists()) {
                let _ = std::fs::create_dir_all(&scripts);
                for (label, arg) in &verbs {
                    let file = scripts.join(format!("Ondura – {label}"));
                    let body = format!("#!/bin/sh\nexec \"{exe}\" --app drive {arg} \"$1\"\n");
                    if std::fs::write(&file, body).is_ok() {
                        let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755));
                    }
                }
            }
            // Dolphin: a service menu.
            let menus = base.data_dir().join("kio").join("servicemenus");
            let file = menus.join("ondura-drive.desktop");
            if on {
                let mut text = String::from("[Desktop Entry]\nType=Service\nMimeType=all/allfiles;inode/directory;\nX-KDE-Submenu=Ondura\nActions=");
                text.push_str(&(0..verbs.len()).map(|i| format!("ondura{i}")).collect::<Vec<_>>().join(";"));
                text.push('\n');
                for (i, (label, arg)) in verbs.iter().enumerate() {
                    text.push_str(&format!("\n[Desktop Action ondura{i}]\nName={label}\nIcon=ondura-drive\nExec=\"{exe}\" --app drive {arg} %f\n"));
                }
                if std::fs::create_dir_all(&menus).is_ok() && std::fs::write(&file, text).is_ok() {
                    let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755));
                }
            } else {
                let _ = std::fs::remove_file(&file);
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = on;
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::MetadataExt;
    use std::sync::{Arc, Mutex, OnceLock};

    use windows::Win32::Foundation::{ERROR_NOT_A_CLOUD_FILE, HANDLE, NTSTATUS};
    use windows::Win32::Storage::CloudFilters::*;
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, WRITE_DAC, FILE_ATTRIBUTE_READONLY, FILE_FLAGS_AND_ATTRIBUTES, FILE_WRITE_ATTRIBUTES, GetDiskFreeSpaceExW, MOVE_FILE_FLAGS, MoveFileExW, SetFileAttributesW};
    use windows::core::{HSTRING, PCWSTR};

    const FILE_ATTRIBUTE_PINNED: u32 = 0x0008_0000;
    const FILE_ATTRIBUTE_UNPINNED: u32 = 0x0010_0000;
    const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
    const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
    const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    const STATUS_SUCCESS: NTSTATUS = NTSTATUS(0);
    const STATUS_UNSUCCESSFUL: NTSTATUS = NTSTATUS(0xC000_0001_u32 as i32);
    /// Data is handed to Windows in pieces of this size (a multiple of 4 KiB).
    const CHUNK: usize = 1 << 20;

    struct Connection {
        key: CF_CONNECTION_KEY,
        root: std::path::PathBuf,
    }

    /// One per sync root: the Ondura folder and each synced site library.
    static CONNECTIONS: Mutex<Vec<Connection>> = Mutex::new(Vec::new());
    static FETCH: OnceLock<Mutex<Option<Arc<Fetcher>>>> = OnceLock::new();

    fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn err(e: windows::core::Error) -> String {
        e.message().to_string()
    }

    pub fn supported() -> bool {
        windows::Storage::Provider::StorageProviderSyncRootManager::IsSupported().unwrap_or(false)
    }

    /// The internet connection costs per use (a phone hotspot, a mobile
    /// plan): OneDrive pauses there.
    pub fn metered() -> bool {
        use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
        let Ok(profile) = NetworkInformation::GetInternetConnectionProfile() else { return false };
        let Ok(cost) = profile.GetConnectionCost() else { return false };
        let kind = cost.NetworkCostType().unwrap_or(NetworkCostType::Unknown);
        kind == NetworkCostType::Fixed || kind == NetworkCostType::Variable || cost.Roaming().unwrap_or(false) || cost.OverDataLimit().unwrap_or(false)
    }

    pub fn state(meta: &std::fs::Metadata) -> LocalState {
        let a = meta.file_attributes();
        LocalState {
            placeholder: a & FILE_ATTRIBUTE_REPARSE_POINT != 0 || a & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN) != 0,
            dehydrated: a & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_OFFLINE) != 0,
            pinned: a & FILE_ATTRIBUTE_PINNED != 0,
            unpinned: a & FILE_ATTRIBUTE_UNPINNED != 0,
        }
    }

    /// The program of Ondura Drive, or this one where it has none of its own.
    fn program() -> std::path::PathBuf {
        let exe = std::env::current_exe().unwrap_or_default();
        Some(exe.with_file_name("ondura-drive.exe")).filter(|p| p.exists()).unwrap_or(exe)
    }

    pub fn sync_root_id(key: &str) -> String {
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".into());
        let clean = |s: &str| s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect::<String>();
        format!("Ondura!{}!{}", clean(&user), clean(key))
    }

    /// Registers a folder (the Ondura folder, a synced site library) as a
    /// sync root (navigation pane entry, state icons) and connects to it for
    /// downloads on demand. `key` makes the root's id unique. The folder has
    /// to be there: made here it would hide that it was missing.
    pub fn register(root: &Path, key: &str, display: &str, fetch: Arc<Fetcher>) -> Result<(), String> {
        use windows::Storage::Provider::*;
        *FETCH.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(fetch);
        let id = HSTRING::from(sync_root_id(key));
        // Registering again updates the entry (name, icon, version).
        {
            let folder = windows::Storage::StorageFolder::GetFolderFromPathAsync(&HSTRING::from(root.as_os_str())).map_err(err)?.join().map_err(err)?;
            let info = StorageProviderSyncRootInfo::new().map_err(err)?;
            info.SetId(&id).map_err(err)?;
            info.SetPath(&folder).map_err(err)?;
            info.SetDisplayNameResource(&HSTRING::from(display)).map_err(err)?;
            info.SetIconResource(&HSTRING::from(format!("{},0", program().display()))).map_err(err)?;
            info.SetHydrationPolicy(StorageProviderHydrationPolicy::Full).map_err(err)?;
            info.SetHydrationPolicyModifier(StorageProviderHydrationPolicyModifier::AutoDehydrationAllowed).map_err(err)?;
            info.SetPopulationPolicy(StorageProviderPopulationPolicy::AlwaysFull).map_err(err)?;
            // Not DirectoryLastWriteTime: every file that comes or goes would
            // mark its folder as changed, for good. The Explorer shows a
            // folder by what is in it anyway.
            info.SetInSyncPolicy(StorageProviderInSyncPolicy::FileLastWriteTime).map_err(err)?;
            info.SetHardlinkPolicy(StorageProviderHardlinkPolicy::None).map_err(err)?;
            info.SetShowSiblingsAsGroup(false).map_err(err)?;
            info.SetVersion(&HSTRING::from(env!("CARGO_PKG_VERSION"))).map_err(err)?;
            info.SetAllowPinning(true).map_err(err)?;
            StorageProviderSyncRootManager::Register(&info).map_err(err)?;
        }
        // (A program from the Store has a registry of its own.)
        if !crate::package::is_packaged() {
            let command = format!("\"{}\" {}", program().display(), crate::drive_thumbs::ARGUMENT);
            if let Err(e) = offer_previews(&sync_root_id(key), &command) {
                tracing::warn!(error = %e, "no previews of online-only files");
            }
        }
        connect(root)
    }

    fn connect(root: &Path) -> Result<(), String> {
        let mut conns = CONNECTIONS.lock().unwrap();
        if conns.iter().any(|c| c.root == root) {
            return Ok(());
        }
        let callbacks = [
            CF_CALLBACK_REGISTRATION { Type: CF_CALLBACK_TYPE_FETCH_DATA, Callback: Some(on_fetch_data) },
            CF_CALLBACK_REGISTRATION { Type: CF_CALLBACK_TYPE_CANCEL_FETCH_DATA, Callback: Some(on_cancel) },
            CF_CALLBACK_REGISTRATION { Type: CF_CALLBACK_TYPE_NONE, Callback: None },
        ];
        let path = wide(root.as_os_str());
        let key = unsafe { CfConnectSyncRoot(PCWSTR(path.as_ptr()), callbacks.as_ptr(), None, CF_CONNECT_FLAG_REQUIRE_FULL_FILE_PATH | CF_CONNECT_FLAG_BLOCK_SELF_IMPLICIT_HYDRATION) }.map_err(err)?;
        conns.push(Connection { key, root: root.to_path_buf() });
        Ok(())
    }

    pub fn connected(root: &Path) -> bool {
        CONNECTIONS.lock().unwrap().iter().any(|c| c.root == root)
    }

    /// Ends the connection to a sync root, for one that was made again: the
    /// connection belongs to the folder that is gone.
    pub fn disconnect(root: &Path) {
        let mut conns = CONNECTIONS.lock().unwrap();
        if let Some(i) = conns.iter().position(|c| c.root == root) {
            let c = conns.remove(i);
            unsafe {
                let _ = CfDisconnectSyncRoot(c.key);
            }
        }
    }

    pub fn unregister(root: &Path, key: &str) {
        disconnect(root);
        // Files that are only in the cloud can't stay behind as empty
        // placeholders: they are dropped (they are in the drive).
        drop_cloud_only(root);
        let _ = windows::Storage::Provider::StorageProviderSyncRootManager::Unregister(&HSTRING::from(sync_root_id(key)));
    }

    fn drop_cloud_only(dir: &Path) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
            if meta.is_dir() {
                drop_cloud_only(&e.path());
            } else if state(&meta).dehydrated {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    /// Windows asks for the content of a file that is only in the cloud.
    unsafe extern "system" fn on_fetch_data(info: *const CF_CALLBACK_INFO, _params: *const CF_CALLBACK_PARAMETERS) {
        let info = unsafe { &*info };
        let (conn, transfer, request) = (info.ConnectionKey, info.TransferKey, info.RequestKey);
        let id = if info.FileIdentityLength as usize >= 8 && !info.FileIdentity.is_null() {
            let bytes = unsafe { std::slice::from_raw_parts(info.FileIdentity as *const u8, 8) };
            i64::from_le_bytes(bytes.try_into().unwrap_or([0; 8]))
        } else {
            0
        };
        let size = info.FileSize;
        // `D:` and `\OnduraDrive\Plan.docx`.
        let text = |s: PCWSTR| if s.is_null() { Default::default() } else { std::ffi::OsString::from_wide(unsafe { s.as_wide() }) };
        let mut path = text(info.VolumeDosName);
        path.push(text(info.NormalizedPath));
        let wanted = Wanted { id, path: path.into(), size: size.max(0) as u64 };
        let fetch = FETCH.get().and_then(|f| f.lock().unwrap().clone());
        // The download happens on its own thread; Windows waits for the data.
        std::thread::spawn(move || {
            // Windows takes the data in pieces of whole 4 KiB pages (only
            // the last piece may be shorter): collected up to CHUNK, sent on.
            let total = size.max(0) as usize;
            let mut buf: Vec<u8> = Vec::with_capacity(CHUNK);
            let mut offset = 0usize;
            let send = |buf: &mut Vec<u8>, offset: &mut usize, last: bool| -> Result<(), String> {
                let take = if last { buf.len() } else { buf.len() / CHUNK * CHUNK };
                let take = take.min(total.saturating_sub(*offset));
                if take > 0 {
                    transfer_data(conn, transfer, request, *offset as i64, Ok(&buf[..take])).map_err(|e| e.to_string())?;
                    *offset += take;
                    buf.drain(..take);
                }
                Ok(())
            };
            let fetched = match fetch {
                Some(f) if id > 0 => {
                    let mut came = 0usize;
                    let mut sink = |chunk: &[u8]| -> Result<(), String> {
                        came += chunk.len();
                        // Changed in the drive since: an error is better
                        // than a file cut to its old size.
                        if came > total {
                            return Err("larger than when it was listed".into());
                        }
                        buf.extend_from_slice(chunk);
                        if buf.len() >= CHUNK { send(&mut buf, &mut offset, false) } else { Ok(()) }
                    };
                    f(&wanted, &mut sink).and_then(|()| if came == total { Ok(()) } else { Err("smaller than when it was listed".into()) })
                }
                _ => Err("no provider".into()),
            };
            let result = fetched.and_then(|()| send(&mut buf, &mut offset, true));
            match result {
                Ok(()) if offset == 0 && total == 0 => {
                    let _ = transfer_data(conn, transfer, request, 0, Ok(&[]));
                }
                Ok(()) => {}
                Err(e) => {
                    tracing::warn!(error = %e, id, "download on demand failed");
                    if let Err(e) = transfer_data(conn, transfer, request, offset as i64, Err(total.saturating_sub(offset))) {
                        tracing::warn!(error = %e, id, "Windows was not told");
                    }
                }
            }
        });
    }

    unsafe extern "system" fn on_cancel(_info: *const CF_CALLBACK_INFO, _params: *const CF_CALLBACK_PARAMETERS) {}

    /// Hands `data` over, or says how many bytes from `offset` on can't be
    /// had. For less than the program waits for, it would go on waiting.
    fn transfer_data(conn: CF_CONNECTION_KEY, transfer: i64, request: i64, offset: i64, data: Result<&[u8], usize>) -> windows::core::Result<()> {
        let (status, buffer, length) = match data {
            Ok(data) => (STATUS_SUCCESS, data.as_ptr(), data.len()),
            Err(missing) => (STATUS_UNSUCCESSFUL, std::ptr::null(), missing),
        };
        let op = CF_OPERATION_INFO {
            StructSize: std::mem::size_of::<CF_OPERATION_INFO>() as u32,
            Type: CF_OPERATION_TYPE_TRANSFER_DATA,
            ConnectionKey: conn,
            TransferKey: transfer,
            CorrelationVector: std::ptr::null(),
            SyncStatus: std::ptr::null(),
            RequestKey: request,
        };
        let mut params = CF_OPERATION_PARAMETERS {
            ParamSize: (std::mem::offset_of!(CF_OPERATION_PARAMETERS, Anonymous) + std::mem::size_of::<CF_OPERATION_PARAMETERS_0_0>()) as u32,
            Anonymous: CF_OPERATION_PARAMETERS_0 {
                TransferData: CF_OPERATION_PARAMETERS_0_0 { Flags: CF_OPERATION_TRANSFER_DATA_FLAG_NONE, CompletionStatus: status, Buffer: buffer as *const _, Offset: offset, Length: length as i64 },
            },
        };
        unsafe { CfExecute(&op, &mut params) }
    }

    /// Unix seconds → FILETIME (100 ns since 1601).
    fn filetime(t: i64) -> i64 {
        (t + 11_644_473_600) * 10_000_000
    }

    fn metadata(size: u64, mtime: i64, folder: bool) -> CF_FS_METADATA {
        let t = filetime(mtime.max(0));
        CF_FS_METADATA {
            BasicInfo: FILE_BASIC_INFO { CreationTime: t, LastAccessTime: t, LastWriteTime: t, ChangeTime: t, FileAttributes: if folder { FILE_ATTRIBUTE_DIRECTORY.0 } else { FILE_ATTRIBUTE_NORMAL.0 } },
            FileSize: if folder { 0 } else { size as i64 },
        }
    }

    fn create(dir: &Path, name: &str, id: i64, meta: CF_FS_METADATA, flags: CF_PLACEHOLDER_CREATE_FLAGS) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let identity = id.to_le_bytes();
        let wname = wide(std::ffi::OsStr::new(name));
        let mut info = [CF_PLACEHOLDER_CREATE_INFO {
            RelativeFileName: PCWSTR(wname.as_ptr()),
            FsMetadata: meta,
            FileIdentity: identity.as_ptr() as *const _,
            FileIdentityLength: identity.len() as u32,
            Flags: flags,
            Result: windows::core::HRESULT(0),
            CreateUsn: 0,
        }];
        let base = wide(dir.as_os_str());
        unsafe { CfCreatePlaceholders(PCWSTR(base.as_ptr()), &mut info, CF_CREATE_FLAG_NONE, None) }.map_err(err)?;
        info[0].Result.ok().map_err(err)
    }

    /// A file of the drive as a placeholder: listed, but only downloaded
    /// when it is opened.
    pub fn create_file(dir: &Path, name: &str, id: i64, size: u64, mtime: i64) -> Result<(), String> {
        create(dir, name, id, metadata(size, mtime, false), CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC)
    }

    pub fn create_folder(dir: &Path, name: &str, id: i64, mtime: i64) -> Result<(), String> {
        create(dir, name, id, metadata(0, mtime, true), CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC | CF_PLACEHOLDER_CREATE_FLAG_DISABLE_ON_DEMAND_POPULATION)
    }

    enum Handle {
        /// Makes way for other programs.
        Oplock(HANDLE),
        /// A read-only file.
        Plain(std::fs::File),
    }
    impl Handle {
        fn win(&self) -> HANDLE {
            use std::os::windows::io::AsRawHandle;
            match self {
                Handle::Oplock(h) => unsafe { CfGetWin32HandleFromProtectedHandle(*h) },
                Handle::Plain(f) => HANDLE(f.as_raw_handle()),
            }
        }
    }
    impl Drop for Handle {
        fn drop(&mut self) {
            if let Handle::Oplock(h) = self {
                unsafe { CfCloseHandle(*h) };
            }
        }
    }

    fn open(path: &Path, flags: CF_OPEN_FILE_FLAGS) -> Result<Handle, String> {
        use std::os::windows::fs::OpenOptionsExt;
        // Nobody may open a read-only file for writing, us included. The right
        // to change its permissions is enough for Windows here, and the file
        // stays read-only.
        if flags.contains(CF_OPEN_FILE_FLAG_WRITE_ACCESS) && std::fs::symlink_metadata(path).is_ok_and(|m| !m.is_dir() && m.permissions().readonly()) {
            let share = if flags.contains(CF_OPEN_FILE_FLAG_EXCLUSIVE) { 0 } else { (FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).0 };
            let f = std::fs::OpenOptions::new().access_mode((FILE_READ_DATA | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES | WRITE_DAC).0).share_mode(share).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0).open(path);
            return f.map(Handle::Plain).map_err(|e| e.to_string());
        }
        let p = wide(path.as_os_str());
        let h = unsafe { CfOpenFileWithOplock(PCWSTR(p.as_ptr()), flags) }.map_err(err)?;
        Ok(Handle::Oplock(h))
    }

    /// After an upload (or for a file that was there before the Ondura folder
    /// became a sync root): the file is the drive item `id`, in sync.
    pub fn mark_in_sync(path: &Path, id: i64) -> Result<(), String> {
        let meta = std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        let h = open(path, CF_OPEN_FILE_FLAG_WRITE_ACCESS)?;
        let win = h.win();
        let identity = id.to_le_bytes();
        if state(&meta).placeholder {
            unsafe { CfUpdatePlaceholder(win, None, Some(identity.as_ptr() as *const _), identity.len() as u32, None, CF_UPDATE_FLAG_MARK_IN_SYNC, None, None) }.map_err(err)
        } else {
            unsafe { CfConvertToPlaceholder(win, Some(identity.as_ptr() as *const _), identity.len() as u32, CF_CONVERT_FLAG_MARK_IN_SYNC, None, None) }.map_err(err)
        }
    }

    /// Gives a file or folder another date. A placeholder keeps its content
    /// where it is and stays in sync.
    pub fn set_date(path: &Path, mtime: i64) -> Result<(), String> {
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        let placeholder = state(&std::fs::symlink_metadata(path).map_err(|e| e.to_string())?).placeholder;
        // Only the attributes: that neither downloads the content nor needs
        // the right to change it. The flag is what opens a folder.
        let f = std::fs::OpenOptions::new().access_mode((FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES).0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0).open(path).map_err(|e| e.to_string())?;
        f.set_modified(time_of(mtime)).map_err(|e| e.to_string())?;
        // Windows takes the new date for a change of the user.
        if placeholder && let Err(e) = unsafe { CfSetInSyncState(HANDLE(f.as_raw_handle()), CF_IN_SYNC_STATE_IN_SYNC, CF_SET_IN_SYNC_FLAG_NONE, None) } {
            tracing::debug!(error = %e, path = %path.display(), "could not mark as in sync");
        }
        Ok(())
    }

    /// A handle for the attributes only: that neither downloads the content
    /// nor gets in the way of other programs.
    pub(super) fn attributes_of(path: &Path) -> Result<std::fs::File, String> {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().access_mode((FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES).0).custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0).open(path).map_err(|e| e.to_string())
    }

    /// Pin state and whether it is in sync; `None` for what isn't a
    /// placeholder.
    pub(super) fn placeholder(f: &std::fs::File) -> Result<Option<(CF_PIN_STATE, bool)>, String> {
        use std::os::windows::io::AsRawHandle;
        // Room for our identity (8 bytes), aligned for the numbers in it.
        let mut info = [0u64; 32];
        match unsafe { CfGetPlaceholderInfo(HANDLE(f.as_raw_handle()), CF_PLACEHOLDER_INFO_BASIC, info.as_mut_ptr() as *mut _, std::mem::size_of_val(&info) as u32, None) } {
            Ok(()) => {
                // SAFETY: filled by the call, large enough and aligned.
                let info = unsafe { &*(info.as_ptr() as *const CF_PLACEHOLDER_BASIC_INFO) };
                Ok(Some((info.PinState, info.InSyncState == CF_IN_SYNC_STATE_IN_SYNC)))
            }
            Err(e) if e.code() == ERROR_NOT_A_CLOUD_FILE.to_hresult() => Ok(None),
            Err(e) => Err(err(e)),
        }
    }

    /// The item in the drive a file belongs to, and whether it is as it is
    /// there; `None` for what the sync doesn't know (yet).
    pub fn item_of(path: &Path) -> Option<(i64, bool)> {
        use std::os::windows::io::AsRawHandle;
        let f = attributes_of(path).ok()?;
        let mut info = [0u64; 32];
        unsafe { CfGetPlaceholderInfo(HANDLE(f.as_raw_handle()), CF_PLACEHOLDER_INFO_BASIC, info.as_mut_ptr() as *mut _, std::mem::size_of_val(&info) as u32, None) }.ok()?;
        // SAFETY: filled by the call, large enough and aligned; the identity
        // is within it, as long as it says.
        let (id, info) = unsafe {
            let info = &*(info.as_ptr() as *const CF_PLACEHOLDER_BASIC_INFO);
            if info.FileIdentityLength != 8 {
                return None;
            }
            (std::ptr::read_unaligned(info.FileIdentity.as_ptr() as *const [u8; 8]), info)
        };
        Some((i64::from_le_bytes(id), info.InSyncState == CF_IN_SYNC_STATE_IN_SYNC)).filter(|(id, _)| *id > 0)
    }

    /// The Explorer asks our own class for previews in this sync root (see
    /// drive_thumbs.rs). `command`: what starts it.
    pub fn offer_previews(root_id: &str, command: &str) -> Result<(), String> {
        use windows_sys::Win32::System::Registry::*;
        let class = format!("{{{:?}}}", crate::drive_thumbs::CLASS);
        let set = |hive, key: &str, make: bool, name: &str, value: &str| {
            let (key, name, value) = (wide(key.as_ref()), wide(name.as_ref()), wide(value.as_ref()));
            let mut opened: HKEY = std::ptr::null_mut();
            // SAFETY: all texts end with a zero, the key is closed again.
            let failed = unsafe {
                let mut failed = if make {
                    RegCreateKeyExW(hive, key.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, std::ptr::null(), &mut opened, std::ptr::null_mut())
                } else {
                    RegOpenKeyExW(hive, key.as_ptr(), 0, KEY_SET_VALUE, &mut opened)
                };
                if failed == 0 {
                    failed = RegSetValueExW(opened, name.as_ptr(), 0, REG_SZ, value.as_ptr() as *const u8, (value.len() * 2) as u32);
                    RegCloseKey(opened);
                }
                failed
            };
            if failed == 0 { Ok(()) } else { Err(std::io::Error::from_raw_os_error(failed as i32).to_string()) }
        };
        let own = format!(r"Software\Classes\CLSID\{class}");
        set(HKEY_CURRENT_USER, &own, true, "", "Ondura Drive")?;
        set(HKEY_CURRENT_USER, &format!(r"{own}\LocalServer32"), true, "", command)?;
        // The key was made by registering the root.
        set(HKEY_LOCAL_MACHINE, &format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager\{root_id}"), false, "ThumbnailProvider", &class)
    }

    /// Marks what a pass found to be the same on both sides as in sync,
    /// unless it is: the Explorer shows the arrows of a transfer on it
    /// otherwise, and on every folder above. `file`: size and date the pass
    /// saw. Returns whether something had to be done.
    pub fn settle(path: &Path, file: Option<(u64, i64)>) -> Result<bool, String> {
        use std::os::windows::io::AsRawHandle;
        let f = attributes_of(path)?;
        if !matches!(placeholder(&f)?, Some((_, false))) {
            return Ok(false);
        }
        let set = |state| unsafe { CfSetInSyncState(HANDLE(f.as_raw_handle()), state, CF_SET_IN_SYNC_FLAG_NONE, None) }.map_err(err);
        set(CF_IN_SYNC_STATE_IN_SYNC)?;
        // Windows may drop the content of a file that is in sync: not when
        // it was changed this moment.
        let same = |m: std::fs::Metadata| file.is_none_or(|(size, date)| m.len() == size && m.modified().is_ok_and(|t| t.duration_since(std::time::UNIX_EPOCH).is_ok_and(|t| t.as_secs() as i64 == date)));
        if !f.metadata().is_ok_and(same) {
            set(CF_IN_SYNC_STATE_NOT_IN_SYNC)?;
            return Ok(false);
        }
        Ok(true)
    }

    /// Tells the Explorer that a file is never synced. It would show it, and
    /// every folder above, as waiting for its turn.
    pub fn leave_out(path: &Path) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        let f = attributes_of(path)?;
        unsafe { CfSetPinState(HANDLE(f.as_raw_handle()), CF_PIN_STATE_EXCLUDED, CF_SET_PIN_FLAG_NONE, None) }.map_err(err)
    }

    /// Keeps a file out of sight in the Explorer.
    pub fn hide(path: &Path) {
        let p = wide(path.as_os_str());
        if let Err(e) = unsafe { SetFileAttributesW(PCWSTR(p.as_ptr()), FILE_ATTRIBUTE_HIDDEN) } {
            tracing::debug!(error = %e, path = %path.display(), "could not hide a file");
        }
    }

    /// The file changed in the drive: the local content is dropped and the
    /// placeholder takes the new size and date (downloaded again when opened,
    /// or right away when it is to be kept on this device). `unchanged` is
    /// asked once nobody else can write to it: `false`, and nothing done, for
    /// a file somebody just saved.
    pub fn replace_content(path: &Path, id: i64, size: u64, mtime: i64, unchanged: impl FnOnce(&Path) -> bool) -> Result<bool, String> {
        let h = open(path, CF_OPEN_FILE_FLAG_WRITE_ACCESS | CF_OPEN_FILE_FLAG_EXCLUSIVE)?;
        if !unchanged(path) {
            return Ok(false);
        }
        let win = h.win();
        let meta = metadata(size, mtime, false);
        let identity = id.to_le_bytes();
        let all = [CF_FILE_RANGE { StartingOffset: 0, Length: -1 }];
        unsafe { CfUpdatePlaceholder(win, Some(&meta as *const CF_FS_METADATA), Some(identity.as_ptr() as *const _), identity.len() as u32, Some(&all), CF_UPDATE_FLAG_MARK_IN_SYNC | CF_UPDATE_FLAG_DEHYDRATE, None, None) }.map_err(err)?;
        Ok(true)
    }

    /// "Always keep on this device": download now.
    pub fn hydrate(path: &Path) -> Result<(), String> {
        let h = open(path, CF_OPEN_FILE_FLAG_NONE)?;
        let win = h.win();
        unsafe { CfHydratePlaceholder(win, 0, -1, CF_HYDRATE_FLAG_NONE, None) }.map_err(err)
    }

    /// "Free up space": drop the content, keep the file listed.
    pub fn dehydrate(path: &Path) -> Result<(), String> {
        let h = open(path, CF_OPEN_FILE_FLAG_WRITE_ACCESS | CF_OPEN_FILE_FLAG_EXCLUSIVE)?;
        let win = h.win();
        unsafe { CfDehydratePlaceholder(win, 0, -1, CF_DEHYDRATE_FLAG_NONE, None) }.map_err(err)
    }

    // ---------------------------------------------------- known folders --

    fn folder_id(id: &str) -> Option<windows::core::GUID> {
        use windows::Win32::UI::Shell::*;
        Some(match id {
            "desktop" => FOLDERID_Desktop,
            "documents" => FOLDERID_Documents,
            "pictures" => FOLDERID_Pictures,
            "music" => FOLDERID_Music,
            "videos" => FOLDERID_Videos,
            "downloads" => FOLDERID_Downloads,
            // Inside of those, but with a place of their own in Windows.
            "screenshots" => FOLDERID_Screenshots,
            "camera-roll" => FOLDERID_CameraRoll,
            "saved-pictures" => FOLDERID_SavedPictures,
            "photo-albums" => FOLDERID_PhotoAlbums,
            "playlists" => FOLDERID_Playlists,
            "captures" => FOLDERID_AppCaptures,
            "recorded-calls" => FOLDERID_RecordedCalls,
            _ => return None,
        })
    }

    /// Whether this program can say where Windows has Documents, Pictures …
    /// (what the Store package writes stays in the package).
    pub fn folders_move() -> bool {
        !crate::package::is_packaged()
    }

    pub fn known_folder(id: &str) -> Option<std::path::PathBuf> {
        folder_path(id, windows::Win32::UI::Shell::KF_FLAG_DONT_VERIFY)
    }

    /// Where Windows has the folder unless somebody moves it.
    pub fn default_folder(id: &str) -> Option<std::path::PathBuf> {
        use windows::Win32::UI::Shell::*;
        folder_path(id, KF_FLAG_DEFAULT_PATH | KF_FLAG_DONT_VERIFY)
    }

    fn folder_path(id: &str, flags: windows::Win32::UI::Shell::KNOWN_FOLDER_FLAG) -> Option<std::path::PathBuf> {
        use windows::Win32::UI::Shell::*;
        let guid = folder_id(id)?;
        unsafe {
            let p = SHGetKnownFolderPath(&guid, flags, None).ok()?;
            let path = p.to_string().ok();
            windows::Win32::System::Com::CoTaskMemFree(Some(p.0 as *const _));
            path.map(std::path::PathBuf::from)
        }
    }

    /// Tells Windows, and with it all programs, where one of these folders is.
    pub fn set_known_folder(id: &str, path: &Path) -> Result<(), String> {
        use windows::Win32::UI::Shell::*;
        let guid = folder_id(id).ok_or("unknown folder")?;
        let t = wide(path.as_os_str());
        unsafe { SHSetKnownFolderPath(&guid, 0, None, PCWSTR(t.as_ptr())) }.map_err(err)?;
        notify_shell();
        Ok(())
    }

    /// Whether another program (a cloud storage used before) keeps this
    /// folder in sync.
    pub fn of_another_cloud(path: &Path) -> bool {
        let named = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"].iter().filter_map(std::env::var_os).any(|dir| !dir.is_empty() && path.starts_with(&dir));
        let (p, mut info, mut len) = (wide(path.as_os_str()), CF_SYNC_ROOT_BASIC_INFO::default(), 0);
        named || unsafe { CfGetSyncRootInfoByPath(PCWSTR(p.as_ptr()), CF_SYNC_ROOT_INFO_BASIC, &mut info as *mut _ as *mut _, std::mem::size_of::<CF_SYNC_ROOT_BASIC_INFO>() as u32, Some(&mut len)) }.is_ok()
    }

    /// The name and icon Windows shows for a folder (its desktop.ini).
    pub fn copy_look(from: &Path, to: &Path) {
        let (old, new) = (from.join("desktop.ini"), to.join("desktop.ini"));
        if new.exists() || std::fs::copy(&old, &new).is_err() {
            return;
        }
        // Read only for folders with the read-only mark, which means nothing
        // else for a folder.
        let Ok(meta) = std::fs::symlink_metadata(to) else { return };
        let p = wide(to.as_os_str());
        let _ = unsafe { SetFileAttributesW(PCWSTR(p.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(meta.file_attributes() & 0x37 | FILE_ATTRIBUTE_READONLY.0)) };
    }

    /// Has the Explorer show a folder as one of `kind` ("Pictures": large
    /// previews), as "Optimize this folder for" in its properties does.
    /// Windows remembers what it took a folder for when it was first opened,
    /// so desktop.ini doesn't change it any more. Whoever chose something
    /// there keeps it, and so does whoever picks another view in the folder
    /// later. Returns whether it was set.
    pub fn show_as(folder: &Path, kind: &str) -> Result<bool, String> {
        use windows::Win32::System::Com::StructuredStorage::IPropertyBag;
        use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize};
        use windows::Win32::System::Variant::VARIANT;
        use windows::Win32::UI::Shell::{SHGVSPB_PERFOLDER, SHGVSPB_PERUSER, SHGetViewStatePropertyBag, SHParseDisplayName};
        let name = windows::core::w!("FolderType");
        let set = || unsafe {
            let mut id = std::ptr::null_mut();
            SHParseDisplayName(&HSTRING::from(folder.as_os_str()), None, &mut id, 0, None)?;
            let bag: windows::core::Result<IPropertyBag> = SHGetViewStatePropertyBag(Some(id), windows::core::w!("Shell"), (SHGVSPB_PERUSER | SHGVSPB_PERFOLDER) as u32);
            CoTaskMemFree(Some(id as *const _));
            let bag = bag?;
            let mut chosen = VARIANT::default();
            if bag.Read(name, &mut chosen, None).is_ok() && !chosen.to_string().is_empty() {
                return Ok(false);
            }
            bag.Write(name, &VARIANT::from(kind)).map(|()| true)
        };
        // SAFETY: what is made in between is gone before COM is.
        unsafe {
            let started = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
            let done = set();
            if started {
                CoUninitialize();
            }
            done.map_err(err)
        }
    }

    /// A link to the folder `to` (a junction, which needs no special rights
    /// and which every program follows). Not to the network: Windows has no
    /// such links.
    pub fn link(at: &Path, to: &Path) -> std::io::Result<()> {
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::io::AsRawHandle;
        use std::path::{Component, Prefix};
        let local = matches!(to.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))) && to.is_absolute();
        if !local || !to.is_dir() {
            return Err(std::io::ErrorKind::Unsupported.into());
        }
        let shown: Vec<u16> = to.as_os_str().encode_wide().collect();
        let target: Vec<u16> = r"\??\".encode_utf16().chain(shown.iter().copied()).collect();
        // REPARSE_DATA_BUFFER for a mount point: where the two names are in
        // what follows, in bytes, each with a zero at its end.
        let (a, b) = (target.len() as u16 * 2, shown.len() as u16 * 2);
        let mut data: Vec<u16> = vec![0, a, a + 2, b];
        data.extend(target.into_iter().chain([0]).chain(shown).chain([0]));
        let mut buffer: Vec<u8> = IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes().to_vec();
        buffer.extend((data.len() as u16 * 2).to_le_bytes());
        buffer.extend([0, 0]);
        buffer.extend(data.iter().flat_map(|c| c.to_le_bytes()));
        std::fs::create_dir(at)?;
        let set = || {
            let f = std::fs::OpenOptions::new().write(true).custom_flags((FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).0).open(at)?;
            let mut n = 0;
            // SAFETY: an open handle, and a buffer of the length given.
            let ok = unsafe { windows_sys::Win32::System::IO::DeviceIoControl(f.as_raw_handle(), windows_sys::Win32::System::Ioctl::FSCTL_SET_REPARSE_POINT, buffer.as_ptr() as *const _, buffer.len() as u32, std::ptr::null_mut(), 0, &mut n, std::ptr::null_mut()) };
            if ok == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
        };
        set().inspect_err(|_| {
            // Empty: just made.
            let _ = std::fs::remove_dir(at);
        })
    }

    /// Takes a link away, not what is behind it.
    pub fn unlink(at: &Path) -> std::io::Result<()> {
        if !std::fs::symlink_metadata(at)?.file_type().is_symlink() {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        std::fs::remove_dir(at)
    }

    /// The hidden "My Music", "My Pictures" and "My Videos" Windows has in
    /// Documents for programs from before 2006.
    pub fn is_system_link(path: &Path) -> bool {
        let hidden = std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink() && m.file_attributes() & FILE_ATTRIBUTE_HIDDEN.0 != 0);
        hidden && std::fs::read_link(path).is_ok_and(|to| ["music", "pictures", "videos"].iter().filter_map(|id| default_folder(id)).any(|p| p.as_os_str().eq_ignore_ascii_case(to.as_os_str())))
    }

    /// Renames a file or folder, never over something.
    pub fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
        // Long paths only in this spelling.
        let long = |p: &Path| {
            let p = p.to_string_lossy();
            if p.len() > 240 && !p.starts_with(r"\\") { wide(std::ffi::OsStr::new(&format!(r"\\?\{p}"))) } else { wide(std::ffi::OsStr::new(&*p)) }
        };
        let (a, b) = (long(from), long(to));
        unsafe { MoveFileExW(PCWSTR(a.as_ptr()), PCWSTR(b.as_ptr()), MOVE_FILE_FLAGS(0)) }.map_err(|_| std::io::Error::last_os_error())
    }

    pub fn free_space(path: &Path) -> Option<u64> {
        let (p, mut free) = (wide(path.as_os_str()), 0u64);
        unsafe { GetDiskFreeSpaceExW(PCWSTR(p.as_ptr()), Some(&mut free), None, None) }.ok()?;
        Some(free)
    }

    fn notify_shell() {
        use windows::Win32::UI::Shell::*;
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    }

    // ------------------------------------------------------ context menu --

    /// "Copy Ondura link" and "View online" for files and folders in the
    /// Ondura folder (Explorer context menu; on Windows 11 under "Show more
    /// options").
    pub fn context_menu(roots: &[&Path], on: bool) {
        let program = program();
        let applies = roots.iter().map(|root| format!("System.ItemPathDisplay:~<\"{}\\\"", root.display())).collect::<Vec<_>>().join(" OR ");
        let verbs = [
            ("OnduraShareDialog", ondura_i18n::tr!("Freigeben"), "--share-dialog", false),
            ("OnduraShare", ondura_i18n::tr!("Ondura-Link kopieren"), "--share", false),
            ("OnduraOnline", ondura_i18n::tr!("Im Browser anzeigen"), "--online", false),
            ("OnduraVersions", ondura_i18n::tr!("Versionsverlauf"), "--versions", true),
        ];
        for class in ["*", "Directory"] {
            for (verb, label, arg, files_only) in &verbs {
                let on = on && !(*files_only && class == "Directory");
                let key = format!(r"HKCU\Software\Classes\{class}\shell\{verb}");
                if on {
                    let reg = |args: &[&str]| {
                        let _ = hidden("reg").args(args).output();
                    };
                    reg(&["add", &key, "/ve", "/t", "REG_SZ", "/d", label, "/f"]);
                    reg(&["add", &key, "/v", "Icon", "/t", "REG_SZ", "/d", &format!("{},0", program.display()), "/f"]);
                    reg(&["add", &key, "/v", "AppliesTo", "/t", "REG_SZ", "/d", &applies, "/f"]);
                    reg(&["add", &format!(r"{key}\command"), "/ve", "/t", "REG_SZ", "/d", &format!("\"{}\" --app drive {arg} \"%1\"", program.display()), "/f"]);
                } else {
                    let _ = hidden("reg").args(["delete", &key, "/f"]).output();
                }
            }
        }
    }

    pub fn sidebar(_root: &Path, _on: bool) {}

    /// The Ondura Drive icon on the Ondura folder, like OneDrive's: a
    /// desktop.ini written by the shell (which also marks the folder so the
    /// Explorer reads it). Written at every start, so it follows the program
    /// when an update moves it.
    pub fn folder_icon(root: &Path, on: bool) {
        use windows::Win32::UI::Shell::*;
        if on {
            let Ok(exe) = std::env::current_exe() else { return };
            let icon_exe = Some(exe.with_file_name("ondura-drive.exe")).filter(|p| p.exists()).unwrap_or(exe);
            let mut icon = wide(icon_exe.as_os_str());
            let mut s = SHFOLDERCUSTOMSETTINGS {
                dwSize: std::mem::size_of::<SHFOLDERCUSTOMSETTINGS>() as u32,
                dwMask: FCSM_ICONFILE,
                pszIconFile: windows::core::PWSTR(icon.as_mut_ptr()),
                cchIconFile: 0,
                iIconIndex: 0,
                ..Default::default()
            };
            let path = wide(root.as_os_str());
            if let Err(e) = unsafe { SHGetSetFolderCustomSettings(&mut s, PCWSTR(path.as_ptr()), FCS_FORCEWRITE) } {
                tracing::warn!(error = %e, "could not set the icon of the Ondura folder");
            }
        } else {
            // Only our own desktop.ini goes (it may be UTF-16).
            let file = root.join("desktop.ini");
            let Ok(bytes) = std::fs::read(&file) else { return };
            let text = match bytes.strip_prefix(&[0xFF, 0xFE]) {
                Some(rest) => String::from_utf16_lossy(&rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
                None => String::from_utf8_lossy(&bytes).into_owned(),
            };
            if text.to_lowercase().lines().any(|l| l.trim_start().starts_with("iconresource=") && l.contains("ondura")) {
                if let Ok(meta) = std::fs::metadata(&file) {
                    let mut perm = meta.permissions();
                    #[allow(clippy::permissions_set_readonly_false)]
                    perm.set_readonly(false);
                    let _ = std::fs::set_permissions(&file, perm);
                }
                let _ = std::fs::remove_file(&file);
                let path = wide(root.as_os_str());
                unsafe { SHChangeNotify(SHCNE_UPDATEDIR, SHCNF_PATHW, Some(path.as_ptr() as *const _), None) };
            }
        }
    }

    /// A console program started without a console window.
    pub fn hidden(program: &str) -> std::process::Command {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new(program);
        c.creation_flags(0x0800_0000);
        c
    }
}

/// A sync root of its own, on a computer nobody works at.
#[cfg(all(test, windows))]
mod explorer {
    use super::*;
    use windows::Win32::Storage::CloudFilters::{CF_IN_SYNC_STATE_NOT_IN_SYNC, CF_SET_IN_SYNC_FLAG_NONE, CfSetInSyncState};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, PSGetPropertyKeyFromName, SHGetPropertyStoreFromParsingName};
    use windows::core::PCWSTR;

    /// What the Explorer would show, as far as its properties say.
    fn shown(path: &Path) -> String {
        use std::os::windows::ffi::OsStrExt;
        let p: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let store: windows::core::Result<IPropertyStore> = unsafe { SHGetPropertyStoreFromParsingName(PCWSTR(p.as_ptr()), None, Default::default()) };
        let Ok(store) = store else { return "?".into() };
        ["System.StorageProviderState", "System.FilePlaceholderStatus", "System.StorageProviderUIStatus", "System.FileOfflineAvailabilityStatus"]
            .map(|name| {
                let n: Vec<u16> = name.encode_utf16().chain([0]).collect();
                let mut key = Default::default();
                let value = unsafe { PSGetPropertyKeyFromName(PCWSTR(n.as_ptr()), &mut key).and_then(|()| store.GetValue(&key)) };
                format!("{}={}", &name[7..], value.map(|v| v.to_string()).unwrap_or_else(|e| e.message()))
            })
            .join(" ")
    }

    /// The one who downloads gets to know which file it is, and Windows its
    /// content.
    #[test]
    #[ignore]
    fn files_are_downloaded_when_needed() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let root = std::env::temp_dir().join(format!("ondura-fetch-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let key = format!("fetch-{}", std::process::id());
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let list = asked.clone();
        let fetch = move |w: &Wanted, sink: &mut dyn FnMut(&[u8]) -> Result<(), String>| {
            list.lock().unwrap().push((w.id, w.path.clone(), w.size));
            match w.id {
                2 => (0..10).try_for_each(|_| sink(&[7; 1000])),
                3 => Err("away".into()),
                _ => sink(&vec![7; 1 << 20]).and_then(|()| Err("cut off".into())),
            }
        };
        if let Err(e) = register(&root, &key, "Ondura test", std::sync::Arc::new(fetch)) {
            println!("no sync root here: {e}");
            return;
        }
        create_folder(&root, "Bilder", 1, 1_700_000_000).unwrap();
        create_file(&root.join("Bilder"), "Überall.jpg", 2, 10_000, 1_700_000_000).unwrap();
        let file = root.join("Bilder").join("Überall.jpg");
        let online = |p: &Path| state(&std::fs::symlink_metadata(p).unwrap()).dehydrated;
        assert!(online(&file));
        hydrate(&file).unwrap();
        assert!(!online(&file));
        assert_eq!(std::fs::read(&file).unwrap(), vec![7; 10_000]);
        println!("asked for {:?}, root {}", asked.lock().unwrap(), root.display());
        let (id, path, size) = asked.lock().unwrap()[0].clone();
        assert_eq!((id, size), (2, 10_000));
        assert_eq!(path.canonicalize().unwrap(), file.canonicalize().unwrap());
        // One that can't be downloaded, from its beginning and after the
        // first piece: the program is told, instead of waiting for a minute.
        for (id, size) in [(3, 10_000), (4, 3 << 20)] {
            let name = format!("Fehlt {id}.jpg");
            create_file(&root.join("Bilder"), &name, id, size, 1_700_000_000).unwrap();
            let from = std::time::Instant::now();
            let read = std::fs::read(root.join("Bilder").join(&name));
            println!("{name}: {} after {:?}", read.as_ref().map_or_else(|e| e.to_string(), |d| format!("{} bytes", d.len())), from.elapsed());
            assert!(read.is_err() && from.elapsed().as_secs() < 20);
        }
        // Replaced by what is new in the drive, but not while somebody saves.
        assert_eq!(replace_content(&file, 2, 10_000, 1_700_000_100, |_| false), Ok(false));
        assert!(!online(&file));
        assert_eq!(replace_content(&file, 2, 10_000, 1_700_000_100, |f| std::fs::symlink_metadata(f).is_ok_and(|m| m.len() == 10_000)), Ok(true));
        assert!(online(&file));
        unregister(&root, &key);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// How the Explorer opens a folder: view mode (1 icons, 4 details) and
    /// size of the icons. `way`: the address it is opened with, its path if
    /// empty. `choose`: the view somebody picks in it then.
    fn opened(folder: &Path, way: &str, choose: &str) -> String {
        let script = r#"$s = New-Object -ComObject Shell.Application
            $s.Open($(if ($env:WAY) { $env:WAY } else { $env:FOLDER }))
            foreach ($i in 1..80) {
                Start-Sleep -Milliseconds 250
                $w = @($s.Windows() | Where-Object { $_.LocationURL -and ([uri]$_.LocationURL).LocalPath -eq $env:FOLDER })[0]
                if ($w) { break }
            }
            if (-not $w) { 'no window, but ' + (@($s.Windows() | ForEach-Object { $_.LocationURL + ' ' + $_.LocationName }) -join ', '); exit }
            Start-Sleep -Milliseconds 1500
            "$($w.Document.CurrentViewMode) $($w.Document.IconSize)"
            if ($env:CHOOSE) { $w.Document.CurrentViewMode = [int]$env:CHOOSE; Start-Sleep -Milliseconds 500 }
            $w.Quit()
            Start-Sleep -Milliseconds 800"#;
        // A window that doesn't answer must not hold up everything.
        let mut asked = std::process::Command::new("powershell").args(["-NoProfile", "-Command", script]).env("FOLDER", folder).env("WAY", way).env("CHOOSE", choose).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let from = std::time::Instant::now();
        while asked.try_wait().unwrap().is_none() && from.elapsed().as_secs() < 90 {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = asked.kill();
        let view = String::from_utf8_lossy(&asked.wait_with_output().unwrap().stdout).trim().to_string();
        println!("{} {way}: {view} ({} s)", folder.display(), from.elapsed().as_secs());
        view
    }

    /// (Windows Server opens every folder with details.)
    #[test]
    #[ignore]
    fn pictures_are_shown_large() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let temp = std::env::temp_dir().canonicalize().unwrap();
        let temp = Path::new(temp.to_str().unwrap().trim_start_matches(r"\\?\")).to_path_buf();
        let root = temp.join(format!("ondura-views-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let key = format!("views-{}", std::process::id());
        if let Err(e) = register(&root, &key, "Ondura test", std::sync::Arc::new(|_, _| Err("nothing to fetch".into()))) {
            println!("no sync root here: {e}");
            return;
        }
        // Folders in it, no pictures: nothing tells Windows what it is for.
        let (used, new) = (root.join("Bilder"), root.join("Neu"));
        for folder in [&used, &new] {
            create_folder(&root, folder.file_name().unwrap().to_str().unwrap(), 1, 1_700_000_000).unwrap();
            create_folder(folder, "Fotos", 1, 1_700_000_000).unwrap();
            (0..5).for_each(|i| create_file(&folder.join("Fotos"), &format!("{i}.jpg"), 2, 1000, 1_700_000_000).unwrap());
        }
        // From the navigation pane.
        let pane = std::process::Command::new("reg").args(["query", &format!(r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager\{}", sync_root_id(&key)), "/v", "NamespaceCLSID"]).output().unwrap();
        let pane = String::from_utf8_lossy(&pane.stdout).split_whitespace().last().unwrap().to_string();
        let pane = format!(r"shell:::{pane}\Bilder");
        // Opened with details before, like on computers that have it already.
        let mut views = vec![opened(&used, "", ""), opened(&used, &pane, "")];
        let before = known_folder("pictures").unwrap();
        set_known_folder("pictures", &used).unwrap();
        println!("known to Windows now");
        opened(&used, "shell:My Pictures", "");
        let set = [&used, &new].map(|f| (show_as(f, "Pictures"), show_as(f, "Pictures")));
        println!("set: {set:?}");
        views.extend([opened(&used, &pane, ""), opened(&used, "shell:My Pictures", ""), opened(&used, "", "4"), opened(&new, "", ""), opened(&new.join("Fotos"), "", "")]);
        let again = show_as(&used, "Pictures");
        views.push(opened(&used, "", ""));
        set_known_folder("pictures", &before).unwrap();
        unregister(&root, &key);
        let _ = std::fs::remove_dir_all(&root);
        assert_eq!(set, [(Ok(true), Ok(false)), (Ok(true), Ok(false))]);
        assert_eq!(again, Ok(false));
        assert_eq!(views, ["4 16", "4 16", "1 96", "1 96", "1 96", "1 96", "1 96", "4 16"], "the last one is what somebody chose");
    }

    #[test]
    #[ignore]
    fn folders_are_shown_as_synced() {
        let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let root = std::env::temp_dir().join(format!("ondura-explorer-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        println!("supported: {}", supported());
        let key = format!("test-{}", std::process::id());
        if let Err(e) = register(&root, &key, "Ondura test", std::sync::Arc::new(|_, _| Err("nothing to fetch".into()))) {
            println!("no sync root here: {e}");
            return;
        }
        create_folder(&root, "Bilder", 1, 1_700_000_000).unwrap();
        let folder = root.join("Bilder");
        create_file(&folder, "online.jpg", 2, 1000, 1_700_000_000).unwrap();
        let marked = |p: &Path| placeholder(&attributes_of(p).unwrap()).unwrap();
        println!("new: {:?} {}", marked(&folder), shown(&folder));
        assert!(marked(&folder).unwrap().1);

        // Something comes into the folder.
        let file = folder.join("neu.txt");
        std::fs::write(&file, "neu").unwrap();
        println!("with a new file: {:?} {}", marked(&folder), shown(&folder));
        assert_eq!(marked(&file), None);
        assert!(marked(&folder).unwrap().1, "a new file changes the folder, but it is as synced as before");
        mark_in_sync(&file, 3).unwrap();
        println!("uploaded: {:?} {}", marked(&folder), shown(&folder));
        assert!(marked(&file).unwrap().1);

        // Lost its mark, like all folders up to 1.1.111.
        {
            use std::os::windows::io::AsRawHandle;
            let f = attributes_of(&folder).unwrap();
            unsafe { CfSetInSyncState(windows::Win32::Foundation::HANDLE(f.as_raw_handle()), CF_IN_SYNC_STATE_NOT_IN_SYNC, CF_SET_IN_SYNC_FLAG_NONE, None) }.unwrap();
        }
        println!("without its mark: {:?} {}", marked(&folder), shown(&folder));
        assert_eq!((settle(&folder, None), settle(&folder, None)), (Ok(true), Ok(false)));
        assert!(marked(&folder).unwrap().1);

        // A file that is changed is still to be uploaded.
        std::fs::write(&file, "geändert").unwrap();
        assert!(!marked(&file).unwrap().1);
        assert_eq!(settle(&file, Some((3, 1))), Ok(false));
        assert!(!marked(&file).unwrap().1);
        println!("changed file: {:?} {}", marked(&folder), shown(&folder));
        mark_in_sync(&file, 3).unwrap();

        // A read-only file is marked like any other, stays read-only, and can
        // take a new version and give up its content.
        let fixed = folder.join("Notizbuch.url");
        let read_only = |p: &Path| std::fs::symlink_metadata(p).unwrap().permissions().readonly();
        std::fs::write(&fixed, "[InternetShortcut]").unwrap();
        let mut perm = std::fs::metadata(&fixed).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(&fixed, perm).unwrap();
        mark_in_sync(&fixed, 4).unwrap();
        println!("read-only: {:?} {}", marked(&fixed), shown(&fixed));
        assert!(marked(&fixed).unwrap().1 && read_only(&fixed));
        assert_eq!(std::fs::read_to_string(&fixed).unwrap(), "[InternetShortcut]");
        mark_in_sync(&fixed, 4).unwrap();
        dehydrate(&fixed).unwrap();
        assert!(state(&std::fs::symlink_metadata(&fixed).unwrap()).dehydrated && read_only(&fixed));
        assert_eq!(replace_content(&fixed, 4, 20, 1_700_000_000, |_| true), Ok(true));
        println!("read-only, new version: {:?} {}", marked(&fixed), shown(&fixed));
        assert!(marked(&fixed).unwrap().1);
        assert_eq!(std::fs::symlink_metadata(&fixed).unwrap().len(), 20);

        // What is never synced.
        let own = folder.join("desktop.ini");
        std::fs::write(&own, "[.ShellClassInfo]").unwrap();
        println!("with a desktop.ini: {:?} {} / {}", marked(&own), shown(&own), shown(&folder));
        leave_out(&own).unwrap();
        println!("left out: {:?} {} / {}", marked(&own), shown(&own), shown(&folder));
        assert_eq!(std::fs::read_to_string(&own).unwrap(), "[.ShellClassInfo]");

        unregister(&root, &key);
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    #[test]
    fn file_manager_menus() {
        let home = std::env::temp_dir().join(format!("ondura-menu-{}", std::process::id()));
        // SAFETY: the test sets the variable before anything reads it.
        unsafe { std::env::set_var("XDG_DATA_HOME", &home) };
        std::fs::create_dir_all(home.join("nautilus")).unwrap();
        super::context_menu(&[], true);
        let scripts: Vec<String> = std::fs::read_dir(home.join("nautilus/scripts")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(scripts.len(), 4);
        let menu = std::fs::read_to_string(home.join("kio/servicemenus/ondura-drive.desktop")).unwrap();
        assert!(menu.contains("--share-dialog %f") && menu.contains("Actions=ondura0;ondura1;ondura2;ondura3"));
        super::context_menu(&[], false);
        assert_eq!(std::fs::read_dir(home.join("nautilus/scripts")).unwrap().count(), 0);
        assert!(!home.join("kio/servicemenus/ondura-drive.desktop").exists());
        let _ = std::fs::remove_dir_all(&home);
    }
}
