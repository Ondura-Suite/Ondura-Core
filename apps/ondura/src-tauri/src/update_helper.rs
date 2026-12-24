//! Privileged side of the updater: installs a downloaded update without an
//! installer window or password prompt.
//!
//! * Windows: `ondura.exe --update-service` runs as the "Ondura Update"
//!   service (LocalSystem, demand start). The NSIS installer registers it
//!   and allows every user to start it. Ondura starts it with the path of
//!   the downloaded installer; the service reads the file, checks its
//!   minisign signature against the key compiled into Ondura, copies it to
//!   a folder in the program folder and runs it silently (`/S /UPDATE`).
//! * Linux (.deb/.rpm): Ondura writes a request into
//!   `/var/lib/ondura/updates` (world-writable, sticky). The systemd path
//!   unit `ondura-update.path` starts `ondura-update.service`, which runs
//!   `ondura --apply-update` as root: it verifies the package the same
//!   way, checks that it is newer than the installed version and installs
//!   it with dpkg or rpm. The result is written to `status.json`.
//!
//! The helpers also write down which servers the Ondura agent keeps a line to
//! and switch it on and off (`agent_setup.rs`).
//!
//! Only packages signed with the Ondura update key are ever installed, under
//! the name they were signed with and only if they are newer than what is
//! installed. So the helpers can't be used to run other code with elevated
//! rights, nor to go back to a release with a hole that is closed by now.

use std::path::Path;

use crate::update::{CURRENT, PUBKEY, newer, verify};
#[cfg(windows)]
use crate::update::plain_version;

/// The largest update file that is loaded and that the helpers read.
pub(crate) const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;

/// Read a downloaded file and its `.sig` and check the signature.
fn verified(path: &Path) -> Result<Vec<u8>, String> {
    let key = PUBKEY.ok_or("built without update key")?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("bad file name")?;
    let data = read_file(path, MAX_PACKAGE)?;
    let sig = String::from_utf8(read_file(&path.with_file_name(format!("{name}.sig")), 64 * 1024)?).map_err(|_| "the signature file is not text".to_string())?;
    verify(key, name, &data, &sig)?;
    Ok(data)
}

/// The contents of a regular file of at most `max` bytes. The helpers run
/// with more rights than whoever names the file, so it is opened once and
/// looked at through that handle (nothing can be put in its place in
/// between), a FIFO or device doesn't hold the helper up, and the answer
/// doesn't tell what there is in folders the person can't see.
fn read_file(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let unreadable = || "the update file can't be read".to_string();
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    // Should the name lead to a named pipe after all, whoever listens there
    // learns who is asking and can't act in the machine's name.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const SECURITY_IDENTIFICATION: u32 = 0x0001_0000;
        options.security_qos_flags(SECURITY_IDENTIFICATION);
    }
    let file = options.open(path).map_err(|_| unreadable())?;
    let meta = file.metadata().map_err(|_| unreadable())?;
    if !meta.is_file() || meta.len() > max {
        return Err(unreadable());
    }
    let mut data = Vec::new();
    file.take(max + 1).read_to_end(&mut data).map_err(|_| unreadable())?;
    if data.len() as u64 > max {
        return Err(unreadable());
    }
    Ok(data)
}

/// One line for the log: what a request says may hold line breaks and other
/// control characters, and must not write lines of its own.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn log_line(text: &str) -> String {
    text.chars().map(|c| if c.is_control() { ' ' } else { c }).take(500).collect()
}

/// Whether a Windows path names something on a local drive: `C:\…`, also
/// written `\\?\C:\…`. A network path (`\\server\share`, `\\?\UNC\…`)
/// or a device path is not. The update service runs as the machine: sent to
/// a network path it would sign in there with the machine's account, which
/// whoever runs that server can use against this computer.
#[cfg_attr(not(windows), allow(dead_code))]
fn on_local_drive(path: &str) -> bool {
    let p = path.strip_prefix(r"\\?\").unwrap_or(path);
    let b = p.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

/// Whether a link's target stays on this computer: a relative target, a
/// local drive or a local volume. `\RPC Control` and other places of the
/// object manager, from where a link can lead anywhere, do not.
#[cfg_attr(not(windows), allow(dead_code))]
fn link_stays_local(target: &str) -> bool {
    // An absolute target in the kernel's spelling: a drive or a volume.
    if let Some(t) = target.strip_prefix(r"\??\").or_else(|| target.strip_prefix(r"\\?\")) {
        return t.starts_with("Volume{") || on_local_drive(t);
    }
    let t = target;
    if t.starts_with('\\') || t.starts_with('/') {
        return false;
    }
    // `C:…` must be a full local path; anything else is relative.
    t.as_bytes().get(1) != Some(&b':') || on_local_drive(t)
}

/// Checks that the way to `path` doesn't leave this computer: a local
/// drive, and no link on the way that leads elsewhere. Each folder is looked
/// at only after the ones above it were found fine, so nothing outside is
/// touched while checking.
#[cfg(windows)]
fn stays_local(path: &Path) -> Result<(), String> {
    if !on_local_drive(&path.to_string_lossy()) {
        return Err("the installer is not on a local drive".into());
    }
    let mut steps: Vec<&Path> = path.ancestors().collect();
    steps.reverse();
    for step in steps {
        // What can't be looked at is left to the read that follows.
        let Ok(meta) = std::fs::symlink_metadata(step) else { continue };
        if !meta.file_type().is_symlink() {
            continue;
        }
        let local = std::fs::read_link(step).is_ok_and(|t| link_stays_local(&t.to_string_lossy()));
        if !local {
            return Err("the way to the installer leads off this computer".into());
        }
    }
    Ok(())
}

fn random_suffix() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let t = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{:x}{:x}", t, std::process::id())
}

/// Version in a release file name (`Ondura_1.2.3_x64_SilentInstall.exe`,
/// `ondura_1.2.3_amd64.deb`).
pub(crate) fn version_in_name(name: &str) -> Option<String> {
    name.split(['_', '-']).find(|p| p.split('.').count() == 3 && p.split('.').all(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))).map(String::from)
}

/// A change of what the Ondura agent does (`agent_setup.rs`).
#[cfg(any(windows, target_os = "linux"))]
fn apply_agent(change: &str) -> Result<(), String> {
    crate::agent_setup::apply(serde_json::from_str(change).map_err(|_| "invalid request".to_string())?)
}

// --------------------------------------------------------------- Windows --

#[cfg(windows)]
pub const SERVICE: &str = "OnduraUpdate";

/// The service's log: `update.log` beside the program. Only administrators
/// write to that folder. (It was `%ProgramData%\Ondura` before, where every
/// user may add things: a folder put there first could send what the service
/// writes, as the system, to any file.)
#[cfg(windows)]
fn log(line: &str) {
    use std::io::Write;
    let Some(dir) = std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf)) else { return };
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("update.log")) {
        let _ = writeln!(f, "{} {}", chrono::Utc::now().to_rfc3339(), log_line(line));
    }
}

/// Ask the update service to install `path`; waits until it accepted it.
#[cfg(windows)]
pub fn start_service(path: &Path) -> Result<(), String> {
    call_service(&[path.as_os_str()])
}

/// Starts the update service with `args` (the installer's path, or `agent`
/// and a change for `agent_setup::apply`); waits until it is done.
#[cfg(windows)]
pub fn call_service(args: &[&std::ffi::OsStr]) -> Result<(), String> {
    use std::time::Duration;
    use windows_service::service::{ServiceAccess, ServiceExitCode, ServiceState};
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT).map_err(|e| e.to_string())?;
    let service = manager.open_service(SERVICE, ServiceAccess::START | ServiceAccess::QUERY_STATUS).map_err(|e| e.to_string())?;
    // Busy with another request for a moment.
    const ALREADY_RUNNING: i32 = 1056;
    let mut tries = 0;
    while let Err(e) = service.start(args) {
        tries += 1;
        if tries > 40 || !matches!(&e, windows_service::Error::Winapi(e) if e.raw_os_error() == Some(ALREADY_RUNNING)) {
            return Err(e.to_string());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    for _ in 0..240 {
        std::thread::sleep(Duration::from_millis(250));
        let status = service.query_status().map_err(|e| e.to_string())?;
        if status.current_state == ServiceState::Stopped {
            return match status.exit_code {
                ServiceExitCode::Win32(0) => Ok(()),
                _ => Err(ondura_i18n::tr!("Der Update-Dienst hat das Update abgelehnt (Details in update.log im Programmordner von Ondura).").into()),
            };
        }
    }
    Err(ondura_i18n::tr!("Der Update-Dienst antwortet nicht.").into())
}

#[cfg(windows)]
windows_service::define_windows_service!(ffi_service_main, service_main);

/// Entry point of `ondura.exe --update-service`.
#[cfg(windows)]
pub fn run_service() {
    if let Err(e) = windows_service::service_dispatcher::start(SERVICE, ffi_service_main) {
        log(&format!("service dispatcher: {e}"));
    }
}

#[cfg(windows)]
fn service_main(args: Vec<std::ffi::OsString>) {
    use std::time::Duration;
    use windows_service::service::{ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType};
    use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
    let Ok(handle) = service_control_handler::register(SERVICE, |c| match c {
        ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
        _ => ServiceControlHandlerResult::NotImplemented,
    }) else {
        return;
    };
    let status = |state, code| ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: ServiceControlAccept::empty(),
        exit_code: code,
        checkpoint: 0,
        wait_hint: Duration::from_secs(30),
        process_id: None,
    };
    let _ = handle.set_service_status(status(ServiceState::Running, ServiceExitCode::Win32(0)));
    // The first argument is the service name.
    let result = match (args.get(1), args.get(2)) {
        (Some(what), Some(change)) if what == "agent" => apply_agent(&change.to_string_lossy()),
        (Some(path), _) => apply_windows(Path::new(path)),
        _ => Err("no installer given".into()),
    };
    let code = match result {
        Ok(()) => ServiceExitCode::Win32(0),
        Err(e) => {
            log(&format!("rejected: {e}"));
            ServiceExitCode::ServiceSpecific(1)
        }
    };
    let _ = handle.set_service_status(status(ServiceState::Stopped, code));
}

#[cfg(windows)]
fn apply_windows(path: &Path) -> Result<(), String> {
    use std::io::Write;
    use std::os::windows::process::CommandExt;
    // Any user may start the service with any text as the path.
    stays_local(path)?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("bad file name")?;
    let lower = name.to_ascii_lowercase();
    if !lower.ends_with("_silentinstall.exe") && !lower.ends_with("-setup.exe") {
        return Err(format!("not an Ondura installer: {name}"));
    }
    let version = version_in_name(name).ok_or("no version in file name")?;
    if !newer(&version, CURRENT) {
        return Err(format!("{version} is not newer than {CURRENT}"));
    }
    let data = verified(path)?;
    // A folder only administrators write to: the system's temp folder takes
    // files from every user, and a DLL put beside the installer, or a plug-in
    // swapped while it unpacks, would run as the system.
    let (dir, target) = staging()?;
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| e.to_string())?;
    f.write_all(&data).map_err(|e| e.to_string())?;
    drop(f);
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    std::process::Command::new(&target)
        .args(["/S", "/UPDATE"])
        .env("TEMP", &dir)
        .env("TMP", &dir)
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
        .spawn()
        .map_err(|e| format!("start installer: {e}"))?;
    log(&format!("installing {version} from {}", path.display()));
    Ok(())
}

/// A new folder in the program folder that one installer starts from and
/// unpacks its parts in, and the installer's path there. Those of earlier
/// updates go, except of one whose installer is still running (its file
/// can't be deleted then).
#[cfg(windows)]
fn staging() -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let base = exe.parent().ok_or("no program folder")?.join("update");
    let installer = |dir: &Path| dir.join(format!("{}.exe", dir.file_name().and_then(|n| n.to_str()).unwrap_or_default()));
    for old in std::fs::read_dir(&base).into_iter().flatten().flatten() {
        let old = old.path();
        let exe = installer(&old);
        if !exe.exists() || std::fs::remove_file(&exe).is_ok() {
            let _ = std::fs::remove_dir_all(&old);
        }
    }
    let dir = base.join(format!("ondura-update-{}", random_suffix()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = installer(&dir);
    Ok((dir, target))
}

/// Waits until the new version is in place and the installer has ended (named
/// `Ondura_<v>_x64_SilentInstall`, before 0.1.2 `…-setup`), then starts
/// Ondura. The program, the version and the arguments are variables of the
/// environment: in the text of the script a quote in a folder's name would
/// end the string (PowerShell takes typographic ones for that, too).
#[cfg(any(windows, test))]
const RELAUNCH_SCRIPT: &str = "$p = $env:ONDURA_PROGRAM; $v = $env:ONDURA_VERSION; $a = @($env:ONDURA_ARGUMENTS -split ' ' | Where-Object { $_ }); \
    Start-Sleep -Seconds 3; \
    for ($i = 0; $i -lt 600; $i++) { \
    try { \
    $ok = (Get-Item -LiteralPath $p).VersionInfo.ProductVersion -like \"$v*\"; \
    $busy = Get-Process -Name 'ondura-update-*','Ondura_*-setup','Ondura_*_SilentInstall' -ErrorAction SilentlyContinue; \
    if ($ok -and -not $busy) { \
    if ($a.Count) { Start-Process -FilePath $p -ArgumentList $a } else { Start-Process -FilePath $p }; \
    exit } \
    } catch {}; \
    Start-Sleep -Seconds 1 }";

/// Start Ondura again once the installer has put `version` in place: a
/// hidden PowerShell waits for the new file version and for the installer
/// to finish.
#[cfg(windows)]
pub fn relaunch_when_installed(exe: &Path, version: &str) -> Result<(), String> {
    relaunch_when_installed_with(exe, version, &[])
}

/// Like `relaunch_when_installed`, with arguments for the new process.
#[cfg(windows)]
pub fn relaunch_when_installed_with(exe: &Path, version: &str, args: &[&str]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let version = plain_version(version).ok_or("not a version")?;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", RELAUNCH_SCRIPT])
        .env("ONDURA_PROGRAM", exe)
        .env("ONDURA_VERSION", version)
        .env("ONDURA_ARGUMENTS", args.join(" "))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Neustart nach dem Update: {e}"))
}

// ----------------------------------------------------------------- Linux --

#[cfg(target_os = "linux")]
const REQUEST_DIR: &str = "/var/lib/ondura/updates";
#[cfg(target_os = "linux")]
const STAGING_DIR: &str = "/var/lib/ondura/staging";

#[cfg(target_os = "linux")]
#[derive(serde::Serialize, serde::Deserialize)]
struct Status {
    version: String,
    ok: bool,
    message: String,
}

/// The root helper is installed and its path unit is active.
#[cfg(target_os = "linux")]
pub fn linux_helper_available() -> bool {
    Path::new(REQUEST_DIR).is_dir() && std::process::Command::new("systemctl").args(["is-active", "--quiet", "ondura-update.path"]).status().is_ok_and(|s| s.success())
}

#[cfg(target_os = "linux")]
pub fn request_linux_update(package: &Path) -> std::io::Result<()> {
    request_linux(&serde_json::json!({ "package": package })).map(|_| ())
}

/// Leaves a request for the root helper; its file, which the helper deletes
/// when it takes it.
#[cfg(target_os = "linux")]
pub fn request_linux(request: &serde_json::Value) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let dir = Path::new(REQUEST_DIR);
    let id = random_suffix();
    let tmp = dir.join(format!(".tmp-{id}"));
    // For the helper's eyes only: the agent's secret is in there.
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
    file.write_all(request.to_string().as_bytes())?;
    drop(file);
    // The rename makes the request visible to the path unit in one step.
    let path = dir.join(format!("request-{id}"));
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Wait until the helper reports the result for `version`.
#[cfg(target_os = "linux")]
pub async fn wait_linux_update(version: &str) -> Result<(), String> {
    let status_path = Path::new(REQUEST_DIR).join("status.json");
    let before = std::fs::metadata(&status_path).and_then(|m| m.modified()).ok();
    for _ in 0..600 {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        let Ok(meta) = std::fs::metadata(&status_path) else { continue };
        if before.is_some() && meta.modified().ok() == before {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&status_path) else { continue };
        let Ok(status) = serde_json::from_str::<Status>(&text) else { continue };
        if status.version != version && status.ok {
            continue;
        }
        return if status.ok { Ok(()) } else { Err(ondura_i18n::tr!("Das Update wurde nicht installiert: {0}", status.message)) };
    }
    Err(ondura_i18n::tr!("Das Update dauert ungewöhnlich lange. Bitte starten Sie Ondura später neu."))
}

/// Entry point of `ondura --apply-update` (root, from ondura-update.service).
#[cfg(target_os = "linux")]
pub fn apply_linux_requests() -> i32 {
    let Ok(entries) = std::fs::read_dir(REQUEST_DIR) else { return 1 };
    let mut code = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with("request-") {
            continue;
        }
        let path = entry.path();
        let text = read_regular(&path).unwrap_or_default();
        // Whatever it is, it goes: a folder left here (anyone can make one)
        // would start this helper again and again until systemd gives up on
        // it, and nobody on the computer would get updates any more.
        if std::fs::remove_file(&path).is_err() {
            let _ = std::fs::remove_dir_all(&path);
        }
        let request = serde_json::from_str::<serde_json::Value>(&text).unwrap_or_default();
        if !request["agent"].is_null() {
            // Whoever asked looks whether the agent runs; `status.json` is
            // for updates.
            if let Err(e) = apply_agent(&request["agent"].to_string()) {
                code = 1;
                eprintln!("ondura agent: {}", log_line(&e));
            }
            continue;
        }
        let package = request["package"].as_str().map(String::from);
        let result = match package {
            Some(p) => apply_linux(Path::new(&p)),
            None => Err((String::new(), "invalid request".into())),
        };
        let status = match result {
            Ok(version) => Status { version, ok: true, message: "installed".into() },
            Err((version, message)) => {
                code = 1;
                eprintln!("ondura update rejected: {}", log_line(&message));
                Status { version, ok: false, message }
            }
        };
        write_status(&status);
    }
    code
}

/// Reads a small regular file without following symlinks or blocking on
/// FIFOs (the request folder is writable by every user).
#[cfg(target_os = "linux")]
fn read_regular(path: &Path) -> Option<String> {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let file = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    file.take(64 * 1024).read_to_string(&mut text).ok()?;
    Some(text)
}

/// Writes status.json atomically. The temporary file lives in the root-only
/// staging folder so no user can plant a symlink in its place.
#[cfg(target_os = "linux")]
fn write_status(status: &Status) {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(STAGING_DIR);
    let tmp = Path::new(STAGING_DIR).join(format!("status-{}.json", random_suffix()));
    let Ok(mut f) = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o644).open(&tmp) else { return };
    if f.write_all(serde_json::to_string(status).unwrap_or_default().as_bytes()).is_ok() {
        drop(f);
        let target = Path::new(REQUEST_DIR).join("status.json");
        if std::fs::rename(&tmp, &target).is_ok() {
            return;
        }
        // A folder of that name in the way (anyone can make one) goes.
        let _ = std::fs::remove_dir_all(&target);
        if std::fs::rename(&tmp, &target).is_ok() {
            return;
        }
    }
    let _ = std::fs::remove_file(&tmp);
}

#[cfg(target_os = "linux")]
fn apply_linux(package: &Path) -> Result<String, (String, String)> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let name = package.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
    let guess = version_in_name(&name).unwrap_or_default();
    let fail = |m: String| (guess.clone(), m);
    let ext = if name.ends_with(".deb") {
        "deb"
    } else if name.ends_with(".rpm") {
        "rpm"
    } else {
        return Err(fail(format!("not an Ondura package: {name}")));
    };
    let data = verified(package).map_err(&fail)?;
    let _ = std::fs::DirBuilder::new().recursive(true).mode(0o700).create(STAGING_DIR);
    let staged = Path::new(STAGING_DIR).join(format!("ondura-{}.{ext}", random_suffix()));
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&staged).map_err(|e| fail(e.to_string()))?;
    f.write_all(&data).map_err(|e| fail(e.to_string()))?;
    drop(f);
    let result = (|| {
        // The version from the (signed) package itself, not the file name.
        let query = if ext == "deb" {
            std::process::Command::new("dpkg-deb").args(["-f"]).arg(&staged).arg("Version").output()
        } else {
            std::process::Command::new("rpm").args(["-qp", "--qf", "%{VERSION}"]).arg(&staged).output()
        };
        let version = query.ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).filter(|v| !v.is_empty()).ok_or_else(|| fail("cannot read package version".into()))?;
        if !newer(&version, CURRENT) {
            return Err((version.clone(), ondura_i18n::tr!("{0} ist nicht neuer als {1}", version, CURRENT)));
        }
        let status = if ext == "deb" {
            std::process::Command::new("dpkg").env("DEBIAN_FRONTEND", "noninteractive").arg("-i").arg(&staged).status()
        } else {
            std::process::Command::new("rpm").args(["-U", "--replacepkgs"]).arg(&staged).status()
        };
        match status {
            Ok(s) if s.success() => Ok(version),
            Ok(s) => Err((version, format!("Paketinstallation fehlgeschlagen ({s})"))),
            Err(e) => Err((version, e.to_string())),
        }
    })();
    let _ = std::fs::remove_file(&staged);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The program's folder is a name someone chose: it is never part of the
    /// script's text.
    #[test]
    fn the_restart_script_holds_no_values() {
        for v in ["PROGRAM", "VERSION", "ARGUMENTS"] {
            assert_eq!(RELAUNCH_SCRIPT.matches(&format!("$env:ONDURA_{v}")).count(), 1, "{v}");
        }
        assert!(!RELAUNCH_SCRIPT.contains("Invoke-") && !RELAUNCH_SCRIPT.contains("iex"));
    }

    #[test]
    fn versions_from_release_names() {
        assert_eq!(version_in_name("Ondura_0.3.1_x64-setup.exe").as_deref(), Some("0.3.1"));
        assert_eq!(version_in_name("Ondura_0.3.1_x64_SilentInstall.exe").as_deref(), Some("0.3.1"));
        assert_eq!(version_in_name("ondura_1.10.0_amd64.deb").as_deref(), Some("1.10.0"));
        assert_eq!(version_in_name("ondura-0.2.0-1.x86_64.rpm").as_deref(), Some("0.2.0"));
        assert_eq!(version_in_name("setup.exe"), None);
    }

    #[test]
    fn the_update_service_reads_local_drives_only() {
        for local in [r"C:\Users\anna\AppData\Local\Temp\ondura-update\Ondura_1.2.3_x64_SilentInstall.exe", r"d:\x\y.exe", r"\\?\C:\Users\anna\y.exe", "C:/Users/anna/y.exe"] {
            assert!(on_local_drive(local), "{local}");
        }
        for remote in [
            r"\\collector.example\share\Ondura_9.9.9_x64_SilentInstall.exe",
            r"\\?\UNC\collector.example\share\y.exe",
            r"\\.\pipe\x",
            r"\\?\GLOBALROOT\Device\Mup\collector.example\share\y.exe",
            "//collector.example/share/y.exe",
            r"\Device\Mup\collector.example\y.exe",
            "y.exe",
            r"C:y.exe",
            "",
        ] {
            assert!(!on_local_drive(remote), "{remote}");
        }
    }

    #[test]
    fn links_on_the_way_must_stay_on_the_computer() {
        for local in [r"\??\D:\Users", r"D:\Users\anna", r"\??\Volume{b75e2c83-0000-0000-0000-602200000000}\", r"..\other", "folder"] {
            assert!(link_stays_local(local), "{local}");
        }
        for away in [r"\RPC Control", r"\??\UNC\collector.example\share", r"\\collector.example\share", r"\Device\Mup\collector.example\share", r"\??\GLOBALROOT\Device\Mup\x", r"C:relative"] {
            assert!(!link_stays_local(away), "{away}");
        }
    }

    #[test]
    fn a_request_writes_one_line_into_the_log() {
        assert_eq!(log_line("not an Ondura installer: x\r\n2026-01-01 installing 9.9.9\u{0}\t."), "not an Ondura installer: x  2026-01-01 installing 9.9.9  .");
        assert_eq!(log_line(&"a".repeat(2000)).len(), 500);
    }

    #[test]
    fn only_plain_files_of_a_sane_size_are_read() {
        let dir = std::env::temp_dir().join(format!("ondura-helper-test-{}", random_suffix()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.deb");
        std::fs::write(&file, b"12345").unwrap();
        assert_eq!(read_file(&file, 5).unwrap(), b"12345");
        // Too large, a folder, nothing there: the same answer, which names no path.
        let too_large = read_file(&file, 4).unwrap_err();
        assert_eq!(read_file(&dir, 100).unwrap_err(), too_large);
        assert_eq!(read_file(&dir.join("missing"), 100).unwrap_err(), too_large);
        assert!(!too_large.contains("ondura-helper-test"));
        #[cfg(unix)]
        {
            // A FIFO nobody writes to doesn't hold the helper up.
            let fifo = dir.join("fifo");
            let made = std::process::Command::new("mkfifo").arg(&fifo).status().is_ok_and(|s| s.success());
            if made && cfg!(target_os = "linux") {
                assert!(read_file(&fifo, 100).is_err());
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
