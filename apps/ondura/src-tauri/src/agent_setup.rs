//! Which servers the Ondura agent (`agent.rs`) keeps a line to, and how an
//! app changes that.
//!
//! The list with the secrets lies where only the system and the agent read
//! it. An app can't write there: it hands the change to the update helper
//! (`update_helper.rs`), as it does with a downloaded update. The helper
//! writes the list and switches the agent on, or off when nothing is left.
//!
//! Every user of the computer can add a server of theirs (they could look at
//! the same hardware themselves, and only signed updates of Ondura are ever
//! installed) and take back what they added: a change names the entry by its
//! id, which only the one who enrolled the computer knows.

use serde::{Deserialize, Serialize};

/// The Windows service (`ondura-agent.service` on Linux).
#[cfg(windows)]
pub const SERVICE: &str = "OnduraAgent";
#[cfg(target_os = "linux")]
const UNIT: &str = "ondura-agent.service";
#[cfg(target_os = "linux")]
const DIR: &str = "/var/lib/ondura/agent";

/// Most enrolled servers of one computer (accounts of all its users).
const MAX_ENTRIES: usize = 16;
/// The largest list that is read.
#[cfg_attr(target_os = "macos", allow(dead_code))]
const MAX_FILE: u64 = 64 << 10;

/// A server that manages this computer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// `https://mail.example.com`
    pub server: String,
    pub id: String,
    pub secret: String,
    /// Certificates the person trusts for this server
    /// (`ondura_mail_core::net::trust_key`).
    #[serde(default)]
    pub certs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "do")]
pub enum Change {
    Add {
        entry: Entry,
        /// The id this computer had there before.
        #[serde(default)]
        replaces: String,
    },
    Remove { id: String },
}

fn is_hex(s: &str) -> bool {
    (16..=128).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Entry {
    /// Whether this can stand in the list. It comes from a program of any
    /// user of the computer.
    fn sound(&self) -> bool {
        let host = ondura_mail_core::net::host_of(&self.server);
        self.server.len() <= 300
            && crate::ondura_server::sign_in_origin(&self.server).as_deref() == Some(self.server.as_str())
            && is_hex(&self.id)
            && is_hex(&self.secret)
            && self.certs.len() <= 4
            // Trust for this server only.
            && self.certs.iter().all(|c| c.len() <= 400 && c.split_once('|').is_some_and(|(h, fp)| Some(h) == host.as_deref() && fp.bytes().all(|b| b.is_ascii_hexdigit() || b == b':')))
    }
}

/// The list after `change`.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn changed(mut list: Vec<Entry>, change: Change) -> Result<Vec<Entry>, String> {
    match change {
        Change::Add { entry, replaces } => {
            if !entry.sound() {
                return Err("not a server to be managed by".into());
            }
            list.retain(|e| e.id != entry.id && e.id != replaces);
            if list.len() >= MAX_ENTRIES {
                return Err("too many servers manage this computer".into());
            }
            list.push(entry);
        }
        Change::Remove { id } => list.retain(|e| e.id != id),
    }
    Ok(list)
}

#[cfg(windows)]
fn dir() -> Option<std::path::PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.join("agent"))
}

#[cfg(target_os = "linux")]
fn dir() -> Option<std::path::PathBuf> {
    Some(DIR.into())
}

/// The enrolled servers, for the agent and the helper.
#[cfg(any(windows, target_os = "linux"))]
pub fn entries() -> Vec<Entry> {
    read().unwrap_or_else(|e| {
        tracing::warn!(error = %e, "the list of servers can't be read");
        Vec::new()
    })
}

#[cfg(any(windows, target_os = "linux"))]
fn read() -> Result<Vec<Entry>, String> {
    use std::io::Read;
    let path = dir().ok_or("no program folder")?.join("agent.json");
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut text = String::new();
    file.take(MAX_FILE).read_to_string(&mut text).map_err(|e| e.to_string())?;
    let list: Vec<Entry> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(list.into_iter().filter(Entry::sound).collect())
}

/// Helper side: carries out a change (as the system).
#[cfg(any(windows, target_os = "linux"))]
pub fn apply(change: Change) -> Result<(), String> {
    use std::io::Write;
    let dir = dir().ok_or("no program folder")?;
    // Made and closed to others by the installation.
    if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return Err("the agent is not installed".into());
    }
    // A broken list is started anew: the apps enroll again.
    let before = read().unwrap_or_default();
    let list = changed(before.clone(), change)?;
    if list == before && !list.is_empty() {
        return Ok(());
    }
    let path = dir.join("agent.json");
    if list.is_empty() {
        switch(false)?;
        return match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    let new = dir.join("agent.json.new");
    let _ = std::fs::remove_file(&new);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&new).map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(&list).map_err(|e| e.to_string())?).and_then(|()| file.sync_all()).map_err(|e| e.to_string())?;
    drop(file);
    std::fs::rename(&new, &path).map_err(|e| e.to_string())?;
    switch(true)
}

/// Starts the agent (anew: it reads the list when it starts) now and with
/// the computer, or switches it off.
#[cfg(target_os = "linux")]
fn switch(on: bool) -> Result<(), String> {
    let systemctl = |args: &[&str]| std::process::Command::new("systemctl").args(args).status().map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err(format!("systemctl {}: {s}", args[0])) });
    if on {
        systemctl(&["enable", "--quiet", UNIT])?;
        systemctl(&["restart", "--no-block", UNIT])
    } else {
        systemctl(&["disable", "--quiet", "--now", "--no-block", UNIT])
    }
}

#[cfg(windows)]
fn switch(on: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::time::Duration;
    use windows_service::service::{ServiceAccess, ServiceState};
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // From the system's folder, wherever this runs.
    let sc = std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("no SystemRoot")?).join(r"System32\sc.exe");
    let start = if on { "delayed-auto" } else { "demand" };
    let set = std::process::Command::new(sc).args(["config", SERVICE, "start=", start]).creation_flags(CREATE_NO_WINDOW).status().map_err(|e| e.to_string())?;
    if !set.success() {
        return Err(format!("sc config: {set}"));
    }
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT).map_err(|e| e.to_string())?;
    let service = manager.open_service(SERVICE, ServiceAccess::START | ServiceAccess::STOP | ServiceAccess::QUERY_STATUS).map_err(|e| e.to_string())?;
    let _ = service.stop();
    for _ in 0..60 {
        if service.query_status().map_err(|e| e.to_string())?.current_state == ServiceState::Stopped {
            return if on { service.start::<&str>(&[]).map_err(|e| e.to_string()) } else { Ok(()) };
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err("the agent doesn't stop".into())
}

/// Hands a change to the helper and waits until it is carried out.
#[cfg(windows)]
pub fn hand_over(change: &Change) -> Result<(), String> {
    let change = serde_json::to_string(change).map_err(|e| e.to_string())?;
    crate::update_helper::call_service(&["agent".as_ref(), change.as_ref()])
}

#[cfg(target_os = "linux")]
pub fn hand_over(change: &Change) -> Result<(), String> {
    let request = crate::update_helper::request_linux(&serde_json::json!({ "agent": change })).map_err(|e| e.to_string())?;
    // It is gone as soon as the helper took it (an update being installed
    // comes first).
    for _ in 0..240 {
        std::thread::sleep(std::time::Duration::from_millis(250));
        if !request.exists() {
            return Ok(());
        }
    }
    let _ = std::fs::remove_file(request);
    Err("the update helper doesn't answer".into())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn hand_over(_: &Change) -> Result<(), String> {
    Err("no agent here".into())
}

/// Whether this installation comes with the agent: Windows (in Program
/// Files) and the Linux packages; not the Microsoft Store package, an
/// AppImage or macOS.
pub fn available() -> bool {
    #[cfg(windows)]
    {
        !crate::package::is_packaged() && status().is_some()
    }
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("APPIMAGE").is_none() && std::path::Path::new("/usr/lib/systemd/system").join(UNIT).exists() && crate::update_helper::linux_helper_available()
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

/// Whether the agent is running, or will without anybody's doing.
pub fn running() -> bool {
    #[cfg(windows)]
    {
        use windows_service::service::{ServiceStartType, ServiceState};
        // SAFETY: takes nothing.
        let up = std::time::Duration::from_millis(unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount64() });
        status().is_some_and(|(state, start)| on(state != ServiceState::Stopped, start == ServiceStartType::AutoStart, up))
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("systemctl").args(["is-enabled", "--quiet", UNIT]).status().is_ok_and(|s| s.success())
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        false
    }
}

/// Windows starts the agent a few minutes after the computer
/// (`delayed-auto`, see [`switch`]). An app that is open before that must not
/// take it for one that was installed anew.
#[cfg(any(windows, test))]
fn on(running: bool, with_windows: bool, up: std::time::Duration) -> bool {
    running || (with_windows && up < std::time::Duration::from_secs(15 * 60))
}

#[cfg(windows)]
fn status() -> Option<(windows_service::service::ServiceState, windows_service::service::ServiceStartType)> {
    use windows_service::service::ServiceAccess;
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT).ok()?;
    let service = manager.open_service(SERVICE, ServiceAccess::QUERY_STATUS | ServiceAccess::QUERY_CONFIG).ok()?;
    Some((service.query_status().ok()?.current_state, service.query_config().ok()?.start_type))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str) -> Entry {
        Entry { server: "https://mail.example.com".into(), id: id.repeat(16), secret: "ab".repeat(32), certs: vec![format!("mail.example.com|{}", ["AB"; 32].join(":"))] }
    }

    #[test]
    fn a_list_changes_by_id() {
        let add = |list, id: &str, replaces: &str| changed(list, Change::Add { entry: entry(id), replaces: replaces.repeat(16) }).unwrap();
        let list = add(add(Vec::new(), "a", ""), "b", "");
        assert_eq!(list.len(), 2);
        // Enrolled again.
        let list = add(list, "c", "a");
        assert_eq!(list.iter().map(|e| &e.id[..1]).collect::<Vec<_>>(), ["b", "c"]);
        // Nobody takes out what they don't know.
        let list = changed(list, Change::Remove { id: String::new() }).unwrap();
        assert_eq!(list.len(), 2);
        let list = changed(list, Change::Remove { id: "b".repeat(16) }).unwrap();
        assert_eq!(list.len(), 1);
        let full = (0..MAX_ENTRIES).map(|n| entry(&format!("{n:x}"))).collect();
        assert!(changed(full, Change::Add { entry: entry("ab"), replaces: String::new() }).is_err());
    }

    #[test]
    fn it_may_start_after_the_apps() {
        let minutes = |n: u64| std::time::Duration::from_secs(n * 60);
        assert!(on(true, true, minutes(1)) && on(true, false, minutes(600)));
        assert!(on(false, true, minutes(1)));
        // Installed anew: it isn't to start by itself yet.
        assert!(!on(false, false, minutes(1)));
        // It should have been running for long.
        assert!(!on(false, true, minutes(60)));
    }

    #[test]
    fn only_sound_entries_get_in() {
        let base = entry("a");
        assert!(base.sound());
        assert!(Entry { server: "http://192.168.1.5:8080".into(), certs: Vec::new(), ..base.clone() }.sound());
        for bad in [
            Entry { server: "http://mail.example.com".into(), certs: Vec::new(), ..base.clone() },
            Entry { server: "https://mail.example.com/x".into(), ..base.clone() },
            Entry { server: "file:///etc/shadow".into(), certs: Vec::new(), ..base.clone() },
            Entry { id: "a\r\nX: y".into(), ..base.clone() },
            Entry { secret: String::new(), ..base.clone() },
            // Trust for somebody else's server.
            Entry { certs: vec!["github.com|AB:CD".into()], ..base.clone() },
            Entry { certs: vec!["mail.example.com".into()], ..base.clone() },
        ] {
            assert!(!bad.sound(), "{bad:?}");
            assert!(changed(Vec::new(), Change::Add { entry: bad, replaces: String::new() }).is_err());
        }
    }

    #[test]
    fn a_change_travels_as_text() {
        for c in [Change::Add { entry: entry("a"), replaces: String::new() }, Change::Remove { id: "x".into() }] {
            assert_eq!(serde_json::from_str::<Change>(&serde_json::to_string(&c).unwrap()).unwrap(), c);
        }
    }
}
