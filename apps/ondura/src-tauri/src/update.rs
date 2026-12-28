//! Updates from the GitHub releases of Ondura-Suite/Ondura-Core.
//!
//! The newest release is looked up through the GitHub API. Every release
//! asset comes with a minisign signature (`<asset>.sig`, made by
//! `tauri signer sign` in CI); the public key is compiled in from
//! `ONDURA_UPDATE_PUBKEY`. A download is only installed when its signature
//! verifies, so a tampered file is never run.
//!
//! Updates are downloaded in the background and installed by Ondura itself,
//! without an installer window or password prompt ("Neu starten"):
//! * Windows: the "Ondura Update" service (installed with Ondura, runs as
//!   LocalSystem, may be started by every user) checks the signature again
//!   and runs the NSIS installer silently (`/S /UPDATE`); see
//!   `update_helper.rs`. Ondura starts again once the new version is in
//!   place. Without the service (older installs) the installer runs
//!   silently after a UAC prompt.
//! * Linux .deb/.rpm: a request file in `/var/lib/ondura/updates` starts the
//!   systemd unit `ondura-update.service` (root) through
//!   `ondura-update.path`; it verifies and installs the package. Without the
//!   unit, `pkexec dpkg -i` / `pkexec rpm -U` is used.
//! * Linux AppImage: the file replaces the running AppImage.
//! * macOS: `Ondura.app.tar.gz` replaces the installed bundle (an admin
//!   password is asked for only if its folder isn't writable).

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::update_helper::{MAX_PACKAGE, version_in_name};

const REPO: &str = "Ondura-Suite/Ondura-Core";
pub(crate) const CURRENT: &str = env!("CARGO_PKG_VERSION");
pub(crate) const PUBKEY: Option<&str> = option_env!("ONDURA_UPDATE_PUBKEY");

type CmdResult<T> = Result<T, String>;

/// A newer release than the running version.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current: String,
    pub notes: String,
    pub published: String,
    /// Release page (for reading the notes or a manual download).
    pub page: String,
    pub asset: Option<Asset>,
    /// Why this installation cannot update itself (manual download instead).
    pub manual_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    pub sig_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    WindowsNsis,
    MacApp,
    AppImage,
    Deb,
    Rpm,
    Unknown,
}

fn install_kind() -> Kind {
    if cfg!(windows) {
        return Kind::WindowsNsis;
    }
    if cfg!(target_os = "macos") {
        return if mac_bundle().is_some() { Kind::MacApp } else { Kind::Unknown };
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return Kind::AppImage;
    }
    if Path::new("/var/lib/dpkg/info/ondura.list").exists() {
        return Kind::Deb;
    }
    if std::process::Command::new("rpm").args(["-q", "ondura"]).output().is_ok_and(|o| o.status.success()) {
        return Kind::Rpm;
    }
    Kind::Unknown
}

/// `1.2.10` → [1, 2, 10]; pre-release suffixes are ignored.
pub(crate) fn parse_version(v: &str) -> Vec<u64> {
    v.trim().trim_start_matches('v').split(['-', '+']).next().unwrap_or("").split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

/// A version the way releases of Ondura are called (`1.2.3`, also `v1.2.3`),
/// without the `v`. It comes from GitHub, from an Ondura server or from
/// another app; nothing else is taken for one.
pub(crate) fn plain_version(v: &str) -> Option<&str> {
    let v = v.trim();
    let v = v.strip_prefix('v').unwrap_or(v);
    let numbers = v.split('.').filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())).count();
    (v.len() <= 20 && numbers == 3 && v.split('.').count() == 3).then_some(v)
}

pub(crate) fn newer(candidate: &str, current: &str) -> bool {
    let (a, b) = (parse_version(candidate), parse_version(current));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}

pub(crate) fn client(timeout: Option<Duration>) -> reqwest::Client {
    let mut tls = (*ondura_mail_core::net::tls_client_config()).clone();
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let mut b = reqwest::Client::builder().tls_backend_preconfigured(tls).redirect(ondura_mail_core::net::redirects()).user_agent(concat!("Ondura/", env!("CARGO_PKG_VERSION"))).connect_timeout(Duration::from_secs(20));
    if let Some(t) = timeout {
        b = b.timeout(t);
    }
    b.build().expect("reqwest client")
}

/// The text of an answer from a server nobody has vouched for; `None` when
/// it is longer than `max` bytes.
pub(crate) async fn read_text(resp: reqwest::Response, max: usize) -> Result<Option<String>, String> {
    let bytes = ondura_mail_core::net::read_up_to(resp, max).await.map_err(|e| e.to_string())?;
    Ok(bytes.map(|b| String::from_utf8_lossy(&b).into_owned()))
}

#[derive(serde::Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(serde::Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    assets: Vec<GhAsset>,
}

/// The file of a release for this kind of installation. Its name has to say
/// the release's version (see `verify`): an older file put into a newer
/// release is not offered.
fn pick_asset<'a>(kind: Kind, version: &str, assets: &'a [GhAsset]) -> Option<&'a GhAsset> {
    let ends = |a: &&GhAsset, suffix: &str| a.name.to_ascii_lowercase().ends_with(suffix) && version_in_name(&a.name).as_deref() == Some(version);
    match kind {
        // The NSIS installer of the app, not the "Ondura Setup" wrapper.
        Kind::WindowsNsis => assets.iter().find(|a| ends(a, "_silentinstall.exe")).or_else(|| assets.iter().find(|a| ends(a, "-setup.exe"))),
        Kind::MacApp => assets.iter().find(|a| ends(a, ".app.tar.gz")),
        Kind::AppImage => assets.iter().find(|a| ends(a, ".appimage")),
        Kind::Deb => assets.iter().find(|a| ends(a, ".deb")),
        Kind::Rpm => assets.iter().find(|a| ends(a, ".rpm")),
        Kind::Unknown => None,
    }
}

/// Updates come from the Microsoft Store (MSIX package), not from Ondura.
#[tauri::command]
pub fn update_via_store() -> bool {
    crate::package::is_packaged()
}

/// Newest release, if it is newer than this version.
#[tauri::command]
pub async fn update_check() -> CmdResult<Option<UpdateInfo>> {
    // The Microsoft Store installs updates of the MSIX package.
    if crate::package::is_packaged() {
        return Ok(None);
    }
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let resp = client(Some(Duration::from_secs(30))).get(&url).header("Accept", "application/vnd.github+json").send().await.map_err(|e| ondura_i18n::tr!("Die Update-Prüfung ist fehlgeschlagen: {0}", e))?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None); // no release yet
    }
    if !resp.status().is_success() {
        return Err(ondura_i18n::tr!("Die Update-Prüfung ist fehlgeschlagen (HTTP {0}).", resp.status().as_u16()));
    }
    let rel: GhRelease = resp.json().await.map_err(|e| ondura_i18n::tr!("Unerwartete Antwort von GitHub: {0}", e))?;
    if rel.draft || rel.prerelease || !newer(&rel.tag_name, CURRENT) {
        return Ok(None);
    }
    Ok(info_from(rel))
}

/// What a release offers this installation (`None`: its tag is no version).
fn info_from(rel: GhRelease) -> Option<UpdateInfo> {
    let version = plain_version(&rel.tag_name)?.to_string();
    let kind = install_kind();
    let asset = pick_asset(kind, &version, &rel.assets);
    let sig = asset.and_then(|a| rel.assets.iter().find(|s| s.name == format!("{}.sig", a.name)));
    let manual_reason = if PUBKEY.is_none() {
        Some(ondura_i18n::tr!("Diese Version wurde ohne Update-Schlüssel gebaut.").to_string())
    } else if kind == Kind::Unknown {
        Some(ondura_i18n::tr!("Die Installationsart wurde nicht erkannt.").to_string())
    } else if asset.is_none() {
        Some(ondura_i18n::tr!("Für dieses System gibt es in der Version keine Installationsdatei.").to_string())
    } else if sig.is_none() {
        Some(ondura_i18n::tr!("Die Installationsdatei ist nicht signiert.").to_string())
    } else {
        None
    };
    Some(UpdateInfo {
        version,
        current: CURRENT.to_string(),
        notes: rel.body.unwrap_or_default(),
        published: rel.published_at.unwrap_or_default(),
        page: rel.html_url,
        asset: match (asset, sig) {
            (Some(a), Some(s)) if manual_reason.is_none() => Some(Asset { name: a.name.clone(), url: a.browser_download_url.clone(), size: a.size, sig_url: s.browser_download_url.clone() }),
            _ => None,
        },
        manual_reason,
    })
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    downloaded: u64,
    total: u64,
}

/// Where a download waits for its installation: a folder nobody else can
/// write to, or the file could be swapped after its signature was checked.
/// On Linux it is in the data folder: `/tmp` is shared there, and the update
/// helper has a `/tmp` of its own (PrivateTmp) in which it wouldn't find a
/// package left in ours.
fn download_dir() -> PathBuf {
    #[cfg(target_os = "linux")]
    if let Some(dir) = auto_dir() {
        return dir.join("download");
    }
    crate::private::temp_dir().join("ondura-update")
}

/// Verifies a minisign signature (both values base64-encoded as written by
/// `tauri signer`) of the release file `name`.
///
/// The signature also covers the name the file had when it was signed
/// (`file:…` in its trusted comment), and that name carries the version. An
/// older release keeps its valid signature forever: under the name of a
/// newer one it would bring back what has been fixed since.
pub(crate) fn verify(pubkey_b64: &str, name: &str, data: &[u8], sig_b64: &str) -> Result<(), String> {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let pk_text = String::from_utf8(b64.decode(pubkey_b64.trim()).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let sig_text = String::from_utf8(b64.decode(sig_b64.trim()).map_err(|_| ondura_i18n::tr!("Ungültige Signatur").to_string())?).map_err(|e| e.to_string())?;
    let pk = minisign_verify::PublicKey::decode(&pk_text).map_err(|e| ondura_i18n::tr!("Ungültiger Update-Schlüssel: {0}", e))?;
    let sig = minisign_verify::Signature::decode(&sig_text).map_err(|e| ondura_i18n::tr!("Ungültige Signatur: {0}", e))?;
    let invalid = || ondura_i18n::tr!("Die Signatur des Updates ist ungültig – die Datei wurde nicht installiert.").to_string();
    pk.verify(data, &sig, false).map_err(|_| invalid())?;
    if sig.trusted_comment().split('\t').find_map(|f| f.strip_prefix("file:")) != Some(name) {
        return Err(invalid());
    }
    Ok(())
}

/// Downloads and verifies the update; returns the path of the file.
/// Progress is reported as `update-progress` events.
#[tauri::command]
pub async fn update_download(app: AppHandle, asset: Asset) -> CmdResult<String> {
    let path = download_to(&download_dir(), asset, |downloaded, total| {
        let _ = app.emit("update-progress", Progress { downloaded, total });
    })
    .await?;
    Ok(path.display().to_string())
}

/// Downloads and verifies the installation file of the release `version`
/// into `dir`, for the agent (`agent.rs`).
#[cfg(any(windows, target_os = "linux"))]
pub(crate) async fn fetch(version: &str, dir: &Path) -> CmdResult<PathBuf> {
    let info = release(version).await?;
    let asset = info.asset.ok_or_else(|| info.manual_reason.unwrap_or_else(|| "no installation file".into()))?;
    download_to(dir, asset, |_, _| {}).await
}

async fn download_to(dir: &Path, asset: Asset, progress: impl Fn(u64, u64)) -> CmdResult<PathBuf> {
    // Only files from this repository's releases.
    let prefix = format!("https://github.com/{REPO}/releases/download/");
    if !asset.url.starts_with(&prefix) || !asset.sig_url.starts_with(&prefix) || asset.name.contains(['/', '\\']) {
        return Err(ondura_i18n::tr!("Ungültige Update-Adresse."));
    }
    if !version_in_name(&asset.name).is_some_and(|v| newer(&v, CURRENT)) {
        return Err(ondura_i18n::tr!("Diese Version ist bereits installiert."));
    }
    // Several windows may ask at once; download only once.
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let path = dir.join(&asset.name);
    let sig_path = dir.join(format!("{}.sig", asset.name));
    if let (Ok(data), Ok(sig), Some(key)) = (tokio::fs::read(&path).await, tokio::fs::read_to_string(&sig_path).await, PUBKEY)
        && verify(key, &asset.name, &data, &sig).is_ok()
    {
        progress(data.len() as u64, data.len() as u64);
        return Ok(path);
    }
    let http = client(None);
    let sig = http.get(&asset.sig_url).send().await.and_then(|r| r.error_for_status()).map_err(|e| ondura_i18n::tr!("Die Signatur konnte nicht geladen werden: {0}", e))?.text().await.map_err(|e| e.to_string())?;
    let mut resp = http.get(&asset.url).send().await.and_then(|r| r.error_for_status()).map_err(|e| ondura_i18n::tr!("Der Download ist fehlgeschlagen: {0}", e))?;
    let total = resp.content_length().unwrap_or(asset.size).min(MAX_PACKAGE);
    let mut data = Vec::with_capacity(total as usize);
    let mut last = 0u64;
    while let Some(chunk) = resp.chunk().await.map_err(|e| ondura_i18n::tr!("Der Download wurde unterbrochen: {0}", e))? {
        if (data.len() + chunk.len()) as u64 > MAX_PACKAGE {
            return Err(ondura_i18n::tr!("Ungültige Update-Datei."));
        }
        data.extend_from_slice(&chunk);
        let done = data.len() as u64;
        if done - last >= 256 * 1024 || done == total {
            last = done;
            progress(done, total);
        }
    }
    verify(PUBKEY.ok_or_else(|| ondura_i18n::tr!("Diese Version wurde ohne Update-Schlüssel gebaut."))?, &asset.name, &data, &sig)?;
    tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
    // Packages of earlier versions go: nothing else clears this folder.
    if let Ok(mut old) = tokio::fs::read_dir(dir).await {
        while let Ok(Some(entry)) = old.next_entry().await {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
    tokio::fs::write(&path, &data).await.map_err(|e| ondura_i18n::tr!("Das Update konnte nicht gespeichert werden: {0}", e))?;
    // The privileged helper checks the signature again.
    tokio::fs::write(&sig_path, &sig).await.map_err(|e| ondura_i18n::tr!("Das Update konnte nicht gespeichert werden: {0}", e))?;
    Ok(path)
}

/// A verified update waiting to be installed when Ondura is quit or its last
/// window is closed (Windows: silently via the update service).
static PENDING: std::sync::Mutex<Option<(PathBuf, String)>> = std::sync::Mutex::new(None);

fn valid_download(path: &Path, version: &str) -> CmdResult<()> {
    // Only files written by update_download, and only as the version their
    // (signed) name says.
    let named = path.file_name().and_then(|n| n.to_str()).and_then(version_in_name);
    if path.parent() != Some(download_dir().as_path()) || !path.exists() || named.as_deref() != Some(version) {
        return Err(ondura_i18n::tr!("Ungültige Update-Datei."));
    }
    if !newer(version, CURRENT) {
        return Err(ondura_i18n::tr!("Diese Version ist bereits installiert."));
    }
    Ok(())
}

/// Marks a downloaded update for automatic installation. Returns whether
/// this platform installs it by itself (Windows); elsewhere the user
/// restarts from the update dialog.
#[tauri::command]
pub fn update_schedule(path: String, version: String) -> CmdResult<bool> {
    let path = PathBuf::from(path);
    valid_download(&path, &version)?;
    if install_kind() != Kind::WindowsNsis {
        return Ok(false);
    }
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some((path, version));
    Ok(true)
}

/// Installs a scheduled update now, without asking: on quit (`relaunch`
/// false) or when the last window was closed while Ondura keeps running in
/// the tray (`relaunch` true: it comes back in the tray, without a window).
pub fn install_pending(app: &AppHandle, relaunch: bool) -> bool {
    if crate::package::is_packaged() {
        return false;
    }
    if PENDING.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
        return false;
    }
    // Another app of the suite is still open (maybe with unsaved work): the
    // last one to close installs the update.
    let others = crate::windows::others_running();
    if !others.is_empty() {
        tracing::info!(?others, "automatic update waits for the other apps");
        return false;
    }
    let Some((path, version)) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take() else { return false };
    if valid_download(&path, &version).is_err() {
        return false;
    }
    #[cfg(windows)]
    {
        // Without the service a UAC prompt would appear out of nowhere;
        // then the update waits for the dialog instead.
        if let Err(e) = crate::update_helper::start_service(&path) {
            tracing::warn!(error = %e, "automatic update: service unavailable");
            return false;
        }
        // On quit the app is already ending; from the tray it ends here and
        // comes back once the new version is in place.
        if relaunch {
            if let Ok(exe) = std::env::current_exe() {
                let _ = crate::update_helper::relaunch_when_installed_with(&exe, &version, &["--tray"]);
            }
            crate::request_quit(app);
        }
        true
    }
    #[cfg(not(windows))]
    {
        let _ = (app, relaunch);
        false
    }
}

/// Installs a downloaded (and verified) update and restarts Ondura.
/// `version` is the version being installed (to know when it is in place).
#[tauri::command]
pub async fn update_install(app: AppHandle, path: String, version: String) -> CmdResult<()> {
    let path = PathBuf::from(path);
    valid_download(&path, &version)?;
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
    let _ = app.emit("update-installing", ());
    match install_kind() {
        Kind::WindowsNsis => install_windows(&app, &path, &version).await,
        Kind::MacApp => install_macos(&app, &path).await,
        Kind::AppImage => install_appimage(&app, &path),
        Kind::Deb | Kind::Rpm => install_linux_package(&app, &path, &version).await,
        Kind::Unknown => Err(ondura_i18n::tr!("Die Installationsart wurde nicht erkannt.")),
    }
}

#[cfg(windows)]
async fn install_windows(app: &AppHandle, path: &Path, version: &str) -> CmdResult<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let target = path.to_path_buf();
    let started = tauri::async_runtime::spawn_blocking(move || crate::update_helper::start_service(&target)).await.map_err(|e| e.to_string())?;
    match started {
        Ok(()) => {}
        // No service (installed before it existed, or removed): run the
        // installer silently after one UAC prompt.
        Err(e) => {
            tracing::warn!(error = %e, "update service unavailable, falling back to UAC");
            run_elevated(path, "/S /UPDATE")?;
        }
    }
    crate::update_helper::relaunch_when_installed(&exe, version)?;
    // The installer replaces the files: the other apps of the suite quit
    // too and come back with the new version, like this one.
    restart_others(Some(version));
    crate::request_quit(app);
    Ok(())
}

#[cfg(windows)]
fn run_elevated(path: &Path, params: &str) -> CmdResult<()> {
    use windows_sys::Win32::Foundation::{ERROR_CANCELLED, GetLastError};
    use windows_sys::Win32::UI::Shell::{SHELLEXECUTEINFOW, ShellExecuteExW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file, params) = (wide("runas"), wide(&path.display().to_string()), wide(params));
    // SAFETY: plain data struct; the buffers outlive the call.
    let ok = unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = params.as_ptr();
        info.nShow = SW_HIDE;
        ShellExecuteExW(&mut info) != 0
    };
    if !ok {
        // SAFETY: reads the thread's last error.
        let cancelled = unsafe { GetLastError() } == ERROR_CANCELLED;
        return Err(if cancelled { ondura_i18n::tr!("Die Installation wurde abgebrochen (keine Administratorrechte erteilt).").into() } else { std::io::Error::last_os_error().to_string() });
    }
    Ok(())
}

#[cfg(not(windows))]
async fn install_windows(_: &AppHandle, _: &Path, _: &str) -> CmdResult<()> {
    Err(ondura_i18n::tr!("Nur unter Windows verfügbar."))
}

/// The new version is in place (Linux): this app and the other open apps
/// of the suite start again.
fn relaunch(app: &AppHandle, _exe: &Path) {
    restart_others(None);
    relaunch_later(&[]);
    crate::request_quit(app);
}

/// Asks the other running apps of the suite to restart for an update.
fn restart_others(version: Option<&str>) {
    for other in crate::windows::others_running() {
        let sent = crate::instance::send(other, &crate::instance::Message::Restart { version: version.map(String::from) });
        tracing::info!(app = other, sent, "restart for update");
    }
}

/// Another app installs an update: quit and come back with the new version.
/// Ondura Mail without an open window comes back in the tray, Ondura Meet
/// and Ondura Drive in the background.
pub fn restart_for_update(app: &AppHandle, version: Option<&str>) {
    let hidden = !app.webview_windows().values().any(|w| w.is_visible().unwrap_or(false));
    let args: &[&str] = match crate::windows::process_app() {
        _ if !hidden => &[],
        _ if crate::windows::syncs() => &["--tray"],
        "meet" | "drive" => &["--background"],
        _ => &[],
    };
    match version {
        #[cfg(windows)]
        Some(v) => {
            if let Ok(exe) = std::env::current_exe() {
                let _ = crate::update_helper::relaunch_when_installed_with(&exe, v, args);
            }
        }
        _ => relaunch_later(args),
    }
    crate::request_quit(app);
}

/// Starts this app again shortly after this process has ended (a start
/// before would only hand over to the ending instance).
fn relaunch_later(args: &[&str]) {
    let cmd = crate::windows::app_command(crate::windows::process_app());
    let program = cmd.get_program().to_os_string();
    let mut all: Vec<std::ffi::OsString> = cmd.get_args().map(|a| a.to_os_string()).collect();
    all.extend(args.iter().map(std::ffi::OsString::from));
    #[cfg(unix)]
    let started = std::process::Command::new("/bin/sh").arg("-c").arg("sleep 2; exec \"$0\" \"$@\"").arg(program).args(all).spawn();
    #[cfg(not(unix))]
    let started = std::process::Command::new(program).args(all).spawn();
    if let Err(e) = started {
        tracing::warn!(error = %e, "could not restart");
    }
}

fn install_appimage(app: &AppHandle, path: &Path) -> CmdResult<()> {
    let target = replace_appimage(path)?;
    relaunch(app, &target);
    Ok(())
}

/// Puts the downloaded AppImage in place of the running one.
fn replace_appimage(path: &Path) -> CmdResult<PathBuf> {
    let target = PathBuf::from(std::env::var_os("APPIMAGE").ok_or_else(|| ondura_i18n::tr!("Kein AppImage"))?);
    let tmp = target.with_extension("ondura-update");
    std::fs::copy(path, &tmp).map_err(|e| ondura_i18n::tr!("Das AppImage kann nicht ersetzt werden (Schreibrechte?): {0}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

/// The running `Ondura.app` bundle (…/Ondura.app/Contents/MacOS/ondura).
fn mac_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let bundle = exe.parent()?.parent()?.parent()?;
    (bundle.extension()? == "app").then(|| bundle.to_path_buf())
}

/// macOS: unpack `Ondura.app.tar.gz` next to the installed bundle and swap
/// the bundles; if the folder isn't writable (e.g. /Applications for a
/// standard user), macOS asks for an administrator password once.
async fn install_macos(app: &AppHandle, path: &Path) -> CmdResult<()> {
    let bundle = mac_bundle().ok_or_else(|| ondura_i18n::tr!("Die Installationsart wurde nicht erkannt."))?;
    let staging = crate::private::temp_dir().join(format!("ondura-update-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let unpacked = std::process::Command::new("/usr/bin/tar").arg("-xzf").arg(path).arg("-C").arg(&staging).status().map_err(|e| e.to_string())?;
    let new_app = std::fs::read_dir(&staging)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .find(|p| p.extension().is_some_and(|x| x == "app"));
    let Some(new_app) = new_app.filter(|_| unpacked.success()) else {
        return Err(ondura_i18n::tr!("Ungültige Update-Datei."));
    };
    let q = |p: &Path| format!("'{}'", p.display().to_string().replace('\'', "'\\''"));
    let old = bundle.with_extension("app.old");
    // ditto keeps permissions, symlinks and signatures; the old bundle is
    // removed only after the new one is in place.
    let script = format!(
        "rm -rf {old} && /usr/bin/ditto {new} {tmp} && mv {bundle} {old} && mv {tmp} {bundle} && rm -rf {old}",
        old = q(&old),
        new = q(&new_app),
        tmp = q(&bundle.with_extension("app.new")),
        bundle = q(&bundle),
    );
    let writable = bundle.parent().and_then(|d| tempfile_in(d).ok()).is_some();
    let status = if writable {
        std::process::Command::new("/bin/sh").arg("-c").arg(&script).status()
    } else {
        let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
        std::process::Command::new("/usr/bin/osascript").arg("-e").arg(format!("do shell script \"{escaped}\" with administrator privileges")).status()
    }
    .map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&staging);
    if !status.success() {
        return Err(if writable { ondura_i18n::tr!("Die Installation ist fehlgeschlagen ({0}).", "ditto") } else { ondura_i18n::tr!("Die Installation wurde abgebrochen (keine Berechtigung erteilt).") });
    }
    // Start the new bundle once this process has quit.
    let _ = std::process::Command::new("/bin/sh").arg("-c").arg(format!("sleep 1; /usr/bin/open {}", q(&bundle))).spawn();
    crate::request_quit(app);
    Ok(())
}

/// Checks whether a folder is writable by creating (and removing) a file.
fn tempfile_in(dir: &Path) -> std::io::Result<()> {
    let probe = dir.join(format!(".ondura-write-test-{}", std::process::id()));
    std::fs::write(&probe, b"")?;
    std::fs::remove_file(probe)
}

/// .deb/.rpm: hand the package to the root helper, or ask with pkexec.
async fn install_linux_package(app: &AppHandle, path: &Path, version: &str) -> CmdResult<()> {
    #[cfg(target_os = "linux")]
    if crate::update_helper::linux_helper_available() {
        crate::update_helper::request_linux_update(path).map_err(|e| ondura_i18n::tr!("Das Update konnte nicht übergeben werden: {0}", e))?;
        crate::update_helper::wait_linux_update(version).await?;
        relaunch(app, Path::new("/usr/bin/ondura"));
        return Ok(());
    }
    let (tool, args): (&str, &[&str]) = if install_kind() == Kind::Deb { ("dpkg", &["-i"]) } else { ("rpm", &["-U", "--replacepkgs"]) };
    let status = std::process::Command::new("pkexec")
        .arg(tool)
        .args(args)
        .arg(path)
        .status()
        .map_err(|e| ondura_i18n::tr!("pkexec ist nicht verfügbar ({0}). Bitte installieren Sie {1} manuell.", e, path.display()))?;
    let _ = version;
    match status.code() {
        Some(0) => {
            relaunch(app, Path::new("/usr/bin/ondura"));
            Ok(())
        }
        Some(126) => Err(ondura_i18n::tr!("Die Installation wurde abgebrochen (keine Berechtigung erteilt).")),
        _ => Err(ondura_i18n::tr!("Die Installation ist fehlgeschlagen ({0}).", tool)),
    }
}

// ------------------------------------------------------ automatic updates --
//
// Every app process runs this loop, one of them at a time (a lock file):
// shortly after the start, and every few hours after, it looks for a new
// release, downloads and verifies it and installs it without asking. The
// running apps of the suite quit and come back with the new version, the
// way they were (window, tray or background). It waits while an app is in
// a call or has unsaved work. Not for the Microsoft Store package (the
// Store updates it) and only where no password or UAC prompt is needed.

/// Look again after this long (at a start: after `CHECK_AT_START`).
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_AT_START: Duration = Duration::from_secs(60 * 60);

/// Reasons this process must not be restarted now (`window:reason`).
static BUSY: std::sync::Mutex<std::collections::BTreeSet<String>> = std::sync::Mutex::new(std::collections::BTreeSet::new());

fn busy() -> std::sync::MutexGuard<'static, std::collections::BTreeSet<String>> {
    BUSY.lock().unwrap_or_else(|e| e.into_inner())
}

/// A window is in a call or has unsaved changes (`busy`), or not any more.
#[tauri::command]
pub fn update_busy(window: tauri::Window, reason: String, busy: bool) {
    let key = format!("{}:{reason}", window.label());
    if busy {
        self::busy().insert(key);
    } else {
        self::busy().remove(&key);
    }
}

/// A window is gone: whatever it held back is over.
pub fn window_gone(label: &str) {
    let prefix = format!("{label}:");
    busy().retain(|k| !k.starts_with(&prefix));
}

/// This process may be restarted for an update now.
pub fn idle() -> bool {
    busy().is_empty()
}

/// Every running app of the suite may be restarted now.
fn suite_idle() -> bool {
    idle() && crate::windows::others_running().iter().all(|app| crate::instance::idle(app))
}

/// Last look at the releases, shared by the apps.
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Seen {
    /// Unix seconds.
    checked: u64,
    version: Option<String>,
    asset: Option<Asset>,
}

pub(crate) fn auto_dir() -> Option<PathBuf> {
    let dir = directories::ProjectDirs::from("de", "MirraNET", "Ondura")?.data_dir().join("update");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Whether this installation can install an update without any prompt.
fn installs_silently(kind: Kind) -> bool {
    match kind {
        // Checked when it is started; without it there would be a UAC prompt.
        Kind::WindowsNsis => true,
        #[cfg(target_os = "linux")]
        Kind::Deb | Kind::Rpm => crate::update_helper::linux_helper_available(),
        Kind::AppImage => std::env::var_os("APPIMAGE").map(PathBuf::from).and_then(|p| p.parent().map(Path::to_path_buf)).is_some_and(|d| tempfile_in(&d).is_ok()),
        Kind::MacApp => mac_bundle().and_then(|b| b.parent().map(Path::to_path_buf)).is_some_and(|d| tempfile_in(&d).is_ok()),
        _ => false,
    }
}

/// Starts the automatic updates of this process.
pub fn start_auto(app: &AppHandle) {
    let _ = APP.set(app.clone());
    if crate::package::is_packaged() || PUBKEY.is_none() {
        return;
    }
    let kind = install_kind();
    if !installs_silently(kind) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Not in the middle of the start (sign-in, first sync).
        tokio::time::sleep(Duration::from_secs(30)).await;
        let mut gap = CHECK_AT_START;
        loop {
            let waiting = auto_round(&app, kind, gap).await;
            gap = CHECK_EVERY;
            // An update waits for a call or unsaved work: look again soon.
            tokio::time::sleep(if waiting { Duration::from_secs(5 * 60) } else { Duration::from_secs(30 * 60) }).await;
        }
    });
}

/// One look; true if an update is there but has to wait.
async fn auto_round(app: &AppHandle, kind: Kind, gap: Duration) -> bool {
    let Some(dir) = auto_dir() else { return false };
    // One app at a time; the others skip this round.
    let Ok(lock) = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("auto.lock")) else { return false };
    if lock.try_lock().is_err() {
        return false;
    }
    let seen_path = dir.join("seen.json");
    let mut seen: Seen = std::fs::read(&seen_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    if now_secs().saturating_sub(seen.checked) >= gap.as_secs() {
        match update_check().await {
            Ok(info) => {
                let info = info.filter(|i| i.asset.is_some());
                seen = Seen { checked: now_secs(), version: info.as_ref().map(|i| i.version.clone()), asset: info.and_then(|i| i.asset) };
                if let Ok(json) = serde_json::to_vec(&seen) {
                    let _ = std::fs::write(&seen_path, json);
                }
            }
            Err(e) => tracing::info!(error = %e, "automatic update check failed"),
        }
    }
    let (Some(version), Some(asset)) = (seen.version.clone(), seen.asset.clone()) else { return false };
    if !newer(&version, CURRENT) {
        return false;
    }
    let path = match update_download(app.clone(), asset).await {
        Ok(p) => PathBuf::from(p),
        Err(e) => {
            tracing::warn!(error = %e, "automatic update download failed");
            return false;
        }
    };
    if !suite_idle() {
        tracing::info!(version, "automatic update waits for a call or unsaved work");
        return true;
    }
    tracing::info!(version, "installing update automatically");
    if let Err(e) = install_auto(app, kind, &path, &version).await {
        tracing::warn!(error = %e, "automatic update failed");
    }
    drop(lock);
    false
}

// ------------------------------------------------------------ updates asked for by an Ondura server
//
// Where the person allowed it (asked once, see `managed_updates.rs`), the
// organisation's Ondura server can ask for an update to a version: its
// answers carry `X-Ondura-Update: <version>`. The release still comes from
// GitHub and is checked like any other; only a newer version than the
// running one is installed, and like an automatic update it waits for calls
// and unsaved work.

static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
/// The version being fetched for a server's request (one at a time).
static ASKED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// This installation updates itself without any prompt (not the Store package).
pub fn self_updating() -> bool {
    static S: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *S.get_or_init(|| !crate::package::is_packaged() && PUBKEY.is_some() && installs_silently(install_kind()))
}

/// A release by its version (tag `v1.2.3` or `1.2.3`).
async fn release(version: &str) -> CmdResult<UpdateInfo> {
    for tag in [format!("v{version}"), version.to_string()] {
        let url = format!("https://api.github.com/repos/{REPO}/releases/tags/{tag}");
        let resp = client(Some(Duration::from_secs(30))).get(&url).header("Accept", "application/vnd.github+json").send().await.map_err(|e| e.to_string())?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            continue;
        }
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let rel: GhRelease = resp.json().await.map_err(|e| e.to_string())?;
        if rel.draft || rel.prerelease {
            break;
        }
        if let Some(info) = info_from(rel) {
            return Ok(info);
        }
    }
    Err(format!("no release {version}"))
}

/// An Ondura server whose organisation may manage the updates asked for `version`.
pub fn requested_by_server(version: &str) {
    let Some(version) = plain_version(version).map(str::to_string) else { return };
    if !self_updating() || !newer(&version, CURRENT) {
        return;
    }
    let Some(app) = APP.get().cloned() else { return };
    {
        let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
        if asked.as_deref() == Some(version.as_str()) {
            return;
        }
        *asked = Some(version.clone());
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = install_requested(&app, &version).await {
            tracing::warn!(version, error = %e, "update asked for by the server failed");
            // A later answer of the server may ask again.
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        }
        ASKED.lock().unwrap_or_else(|e| e.into_inner()).take();
    });
}

async fn install_requested(app: &AppHandle, version: &str) -> CmdResult<()> {
    let info = release(version).await?;
    let asset = info.asset.ok_or_else(|| info.manual_reason.unwrap_or_else(|| "no installation file".into()))?;
    let dir = auto_dir().ok_or("no data folder")?;
    let path = PathBuf::from(update_download(app.clone(), asset).await?);
    loop {
        // One app at a time, as with the automatic updates.
        let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("auto.lock")).map_err(|e| e.to_string())?;
        if lock.try_lock().is_ok() && suite_idle() {
            tracing::info!(version, "installing the update the server asked for");
            install_auto(app, install_kind(), &path, version).await?;
            drop(lock);
            return Ok(());
        }
        drop(lock);
        tracing::info!(version, "update asked for by the server waits for a call or unsaved work");
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

/// Installs without a prompt; this app and the others of the suite quit
/// and come back the way they were.
async fn install_auto(app: &AppHandle, kind: Kind, path: &Path, version: &str) -> CmdResult<()> {
    valid_download(path, version)?;
    // Not a second time on the way out.
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take();
    match kind {
        #[cfg(windows)]
        Kind::WindowsNsis => {
            let target = path.to_path_buf();
            tauri::async_runtime::spawn_blocking(move || crate::update_helper::start_service(&target)).await.map_err(|e| e.to_string())??;
            restart_others(Some(version));
            restart_for_update(app, Some(version));
        }
        #[cfg(target_os = "linux")]
        Kind::Deb | Kind::Rpm => {
            crate::update_helper::request_linux_update(path).map_err(|e| e.to_string())?;
            crate::update_helper::wait_linux_update(version).await?;
            restart_others(None);
            restart_for_update(app, None);
        }
        Kind::AppImage => {
            replace_appimage(path)?;
            restart_others(None);
            restart_for_update(app, None);
        }
        Kind::MacApp => {
            let _ = version;
            install_macos(app, path).await?
        }
        _ => return Err("not supported".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(newer("v0.2.0", "0.1.9"));
        assert!(newer("1.0.10", "1.0.9"));
        assert!(!newer("v0.1.0", "0.1.0"));
        assert!(!newer("0.1.0-beta", "0.1.0"));
    }

    #[test]
    fn only_plain_versions() {
        assert_eq!(plain_version("v1.1.107"), Some("1.1.107"));
        assert_eq!(plain_version(" 1.10.0\n"), Some("1.10.0"));
        for odd in ["", "v", "1.2", "1.2.3.4", "1..3", "1.2.3-beta", "99.0.0'", "99.0.0\u{2019};x", "../../x", "1.2.3/../..", "vv1.2.3", "100000000.100000000.100000000"] {
            assert_eq!(plain_version(odd), None, "{odd}");
        }
    }

    #[test]
    fn an_older_file_in_a_newer_release_is_not_offered() {
        let asset = |name: &str| GhAsset { name: name.into(), browser_download_url: String::new(), size: 1 };
        let release = ["Ondura-1.1.106-1.x86_64.rpm", "Ondura-1.1.106-1.x86_64.rpm.sig", "Ondura_1.1.106_amd64.AppImage", "Ondura_1.1.106_amd64.AppImage.sig", "Ondura_1.1.106_amd64.deb", "Ondura_1.1.106_amd64.deb.sig", "Ondura_1.1.106_universal.app.tar.gz", "Ondura_1.1.106_universal.app.tar.gz.sig", "Ondura_1.1.106_x64_Setup.exe", "Ondura_1.1.106_x64_SilentInstall.exe", "Ondura_1.1.106_x64_SilentInstall.exe.sig"].map(asset);
        for (kind, name) in [(Kind::WindowsNsis, "Ondura_1.1.106_x64_SilentInstall.exe"), (Kind::MacApp, "Ondura_1.1.106_universal.app.tar.gz"), (Kind::AppImage, "Ondura_1.1.106_amd64.AppImage"), (Kind::Deb, "Ondura_1.1.106_amd64.deb"), (Kind::Rpm, "Ondura-1.1.106-1.x86_64.rpm")] {
            assert_eq!(pick_asset(kind, "1.1.106", &release).map(|a| a.name.as_str()), Some(name));
            assert!(pick_asset(kind, "1.1.107", &release).is_none(), "{name}");
        }
    }

    /// Key pair made with `tauri signer generate` only for this test.
    const TEST_PUBKEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEY5OTA4MUNBNjFGNjZBNjUKUldSbGF2Wmh5b0dRK1JvakhSRWFWZ2NKM0wwMUNsM2NNc1FMTmc2NDdYdFF5WUZ3ckYyTG5YZEwK";
    const TEST_SIG: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSbGF2Wmh5b0dRK2RiMnZ1bXJ4TFZkSFVoSStaZWVyVDcxcis5clhtRVhULzNjUzM5ZUNxQzNQeXEzajQyaENvcFdtdjlUSFBTSGVFVWJKcFZtMmQ1VXBDSUpZeDJETXdVPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk0OTkzOTQzCWZpbGU6cGF5bG9hZC5iaW4KVStFNDJSamdQcUIveEtHVjFKZENCRUhmQlN0TW9jZzVmU3d2OXFRUjUwcXVRdkNYZFhwL3R3Q1ZvbnkyK2RLOTg3bnByVXpLcFRKNVN1WVMzYUZQRHc9PQo=";

    #[test]
    fn signatures() {
        let data = b"Nexora update test payload\n";
        assert!(verify(TEST_PUBKEY, "payload.bin", data, TEST_SIG).is_ok());
        assert!(verify(TEST_PUBKEY, "payload.bin", b"tampered", TEST_SIG).is_err());
        // Signed, but as another file: an old release under a newer name.
        for name in ["Ondura_99.0.0_x64_SilentInstall.exe", "payload.bin.exe", "PAYLOAD.BIN", ""] {
            assert!(verify(TEST_PUBKEY, name, data, TEST_SIG).is_err(), "{name}");
        }
    }
}

/// The installer's command that ends the helper for previews and waits for
/// the apps (ONDURA_RELEASE in windows/installer-hooks.nsh), on a real Windows.
#[cfg(all(test, windows))]
mod release_files {
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    /// Stands in for a program of Ondura.
    #[test]
    #[ignore]
    fn stands_in() {
        std::thread::sleep(Duration::from_secs(100));
    }

    fn start(dir: &Path, program: &str, argument: &str) -> Child {
        let exe = dir.join(program);
        std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
        // The program's tests need its manifest beside them (build.yml).
        let _ = std::fs::copy(std::env::current_exe().unwrap().with_extension("exe.manifest"), dir.join(format!("{program}.manifest")));
        Command::new(exe).args(["--ignored", "--exact", "update::release_files::stands_in", "--", argument]).stdout(Stdio::null()).spawn().unwrap()
    }

    fn release(dir: &Path, wait: &str) -> Duration {
        let hooks = include_str!("../windows/installer-hooks.nsh");
        let command = hooks.lines().find_map(|l| l.strip_prefix("!define ONDURA_RELEASE `")).unwrap().trim_end().strip_suffix('`').unwrap().replace("$$", "$");
        let since = Instant::now();
        let done = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &command]).env("ONDURA_FOLDER", dir).env("ONDURA_WAIT", wait).status().unwrap();
        assert!(done.success());
        since.elapsed()
    }

    #[test]
    #[ignore]
    fn the_helper_ends_and_apps_get_time() {
        let base = std::env::temp_dir().join(format!("ondura-release-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        // The temp folder may be written in its short form (`RUNNER~1`).
        let base = std::fs::canonicalize(&base).unwrap();
        let base = Path::new(base.to_str().unwrap().trim_start_matches(r"\\?\")).to_path_buf();
        let (here, elsewhere) = (base.join("Ondura"), base.join("Other"));
        std::fs::create_dir_all(&here).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        let mut helper = start(&here, "ondura-drive.exe", "--thumbnails");
        let mut app = start(&here, "ondura-text.exe", "--thumbnails");
        let mut other = start(&elsewhere, "ondura-drive.exe", "--thumbnails");
        std::thread::sleep(Duration::from_secs(2));
        for child in [&mut helper, &mut app, &mut other] {
            assert!(child.try_wait().unwrap().is_none(), "it runs");
        }

        release(&here, "0");
        assert!(helper.try_wait().unwrap().is_some(), "the helper is gone");
        std::fs::remove_file(here.join("ondura-drive.exe")).unwrap();
        assert!(app.try_wait().unwrap().is_none(), "apps are left alone");
        assert!(other.try_wait().unwrap().is_none(), "another folder is none of its business");

        // The app takes a while to quit.
        let quits = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(6));
            app.kill().unwrap();
            app.wait().unwrap();
        });
        let took = release(&here, "1");
        assert!(took > Duration::from_secs(4) && took < Duration::from_secs(25), "{took:?}");
        quits.join().unwrap();
        other.kill().unwrap();
        other.wait().unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }
}
