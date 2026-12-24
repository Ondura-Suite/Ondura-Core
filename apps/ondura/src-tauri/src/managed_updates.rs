//! Ondura on this computer managed by the organisation's Ondura server.
//!
//! An Ondura server's admin can ask clients to update to a version (see
//! `update::requested_by_server`), and the agent (`agent.rs`) keeps a line
//! to that server in the background and tells it about the hardware. Both
//! only where the person allowed it, asked once per server (dialog in
//! `src/shell/managedUpdates.tsx`), and until they take it back in the
//! account menu.
//!
//! The answer is kept in the settings (`updates.managed`: server → `allow`,
//! `deny`, or `removed` when an administrator ended the management) and sent
//! to the server with every request (`X-Ondura-Updates`), so the Admin Center
//! shows who allowed and who declined. The Microsoft Store package (`store`)
//! and installations that can't update themselves (`manual`) are never asked.
//!
//! Up to 1.1.108 the question was about updates only. Who said yes then is
//! neither asked again nor shown a notice: the agent starts by itself.

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agent_setup::{self, Change, Entry};
use crate::ondura_account::{self as account, OnduraAccount, Request};

type CmdResult<T> = Result<T, String>;

const KEY: &str = "updates.managed";
/// What the agent does for which server (`server → Device`).
const DEVICE_KEY: &str = "device.agent";
/// Looked after shortly after the start and then this often.
const LOOK_AT_START: Duration = Duration::from_secs(45);
const LOOK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Device {
    /// The computer's id on the server; empty: not enrolled.
    id: String,
    /// The account that enrolled it.
    account: String,
}

fn kept<T: serde::de::DeserializeOwned + Default>(key: &str) -> T {
    account::setting(key).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

fn choices() -> HashMap<String, String> {
    kept(KEY)
}

fn choose(server: &str, answer: &str) -> CmdResult<()> {
    let mut c = choices();
    c.insert(server.into(), answer.into());
    account::set_setting(KEY, &serde_json::to_string(&c).map_err(|e| e.to_string())?)
}

fn device(server: &str) -> Device {
    kept::<HashMap<String, Device>>(DEVICE_KEY).remove(server).unwrap_or_default()
}

fn set_device(server: &str, device: Device) -> CmdResult<()> {
    let mut all: HashMap<String, Device> = kept(DEVICE_KEY);
    all.insert(server.into(), device);
    account::set_setting(DEVICE_KEY, &serde_json::to_string(&all).map_err(|e| e.to_string())?)
}

/// What this client says to `server` (`X-Ondura-Updates`).
pub fn header_value(server: &str) -> &'static str {
    if crate::package::is_packaged() {
        return "store";
    }
    if !crate::update::self_updating() {
        return "manual";
    }
    match choices().get(server).map(String::as_str) {
        Some("allow") => "allow",
        Some("deny") => "deny",
        _ => "ask",
    }
}

/// An answer of `server` asked for an update to `version`.
pub fn server_asks(server: &str, version: &str) {
    if header_value(server) == "allow" {
        crate::update::requested_by_server(version);
    }
}

/// The servers of the signed-in Ondura accounts, each with its first account.
fn servers() -> Vec<OnduraAccount> {
    let mut out: Vec<OnduraAccount> = Vec::new();
    for a in account::accounts() {
        if !out.iter().any(|o| o.server == a.server) {
            out.push(a);
        }
    }
    out
}

async fn post(key: &str, what: &str, body: &Value) -> CmdResult<Value> {
    let (acc, password) = account::request(key)?;
    Request { account: &acc, password }.json("POST", &format!("/device/{what}"), "", Some(body)).await
}

/// Who asks to manage Ondura here. `None`: a server before this feature, or
/// it can't be reached.
struct Offer {
    organization: String,
    host: String,
    /// The server knows agents.
    agent: bool,
}

async fn offer(a: &OnduraAccount) -> Option<Offer> {
    let (acc, password) = account::request(&a.key).ok()?;
    let v = Request { account: &acc, password }.json("GET", "/client/updates", "", None).await.ok()?;
    let text = |k: &str| v[k].as_str().map(str::to_string).filter(|s| !s.trim().is_empty());
    let host = text("host").unwrap_or_else(|| host_of(&a.server));
    Some(Offer { organization: text("organization").unwrap_or_else(|| host.clone()), host, agent: v["agent"] == true })
}

fn host_of(server: &str) -> String {
    server.split("://").nth(1).unwrap_or(server).to_string()
}

/// A server the person has not answered yet.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub server: String,
    pub organization: String,
    pub host: String,
    /// The agent runs here once it is allowed.
    pub agent: bool,
}

/// The open questions: every server is asked about once.
#[tauri::command]
pub async fn managed_updates_pending() -> Vec<Question> {
    let mut out: Vec<Question> = Vec::new();
    if matches!(header_value(""), "store" | "manual") {
        return out;
    }
    let agent = agent_here().await;
    for a in servers() {
        if choices().contains_key(&a.server) {
            continue;
        }
        let Some(o) = offer(&a).await else { continue };
        out.push(Question { server: a.server, organization: o.organization, host: o.host, agent: agent && o.agent });
    }
    out
}

async fn agent_here() -> bool {
    tauri::async_runtime::spawn_blocking(agent_setup::available).await.unwrap_or(false)
}

/// The person's answer for `server`.
#[tauri::command]
pub fn managed_updates_answer(server: String, allow: bool) -> CmdResult<()> {
    choose(&server, if allow { "allow" } else { "deny" })?;
    tauri::async_runtime::spawn(look());
    Ok(())
}

/// A server for the dialog in the account menu.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Management {
    pub server: String,
    pub organization: String,
    pub host: String,
    pub allowed: bool,
    /// The agent can run here (else it is about updates only).
    pub agent: bool,
}

/// The servers that may manage Ondura here, or could.
#[tauri::command]
pub async fn managed_updates_overview() -> Vec<Management> {
    let mut out = Vec::new();
    if matches!(header_value(""), "store" | "manual") {
        return out;
    }
    let agent = agent_here().await;
    for a in servers() {
        let allowed = header_value(&a.server) == "allow";
        match offer(&a).await {
            Some(o) => out.push(Management { server: a.server, organization: o.organization, host: o.host, allowed, agent: agent && o.agent }),
            // Not reachable now: it can be taken back all the same.
            None if allowed => out.push(Management { organization: host_of(&a.server), host: host_of(&a.server), server: a.server, allowed, agent }),
            None => {}
        }
    }
    out
}

/// Keeps the agent in line with the answers, in the background.
pub fn start() {
    tauri::async_runtime::spawn(async {
        // Not in the middle of the start (sign-in, first sync).
        tokio::time::sleep(LOOK_AT_START).await;
        loop {
            look().await;
            tokio::time::sleep(LOOK_EVERY).await;
        }
    });
}

/// Brings the agent in line with the answers. Several apps of the suite run
/// at the same time; one of them does it.
async fn look() {
    let Some(dir) = crate::update::auto_dir() else { return };
    let Ok(lock) = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("agent.lock")) else { return };
    let mut tries = 0;
    while lock.try_lock().is_err() {
        tries += 1;
        if tries > 60 {
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    if !agent_here().await {
        return;
    }
    for a in servers() {
        if let Err(e) = look_at(&a).await {
            tracing::info!(server = %a.server, error = %e, "the agent is looked after later");
        }
    }
}

async fn hand_over(change: Change) -> CmdResult<()> {
    tauri::async_runtime::spawn_blocking(move || agent_setup::hand_over(&change)).await.map_err(|e| e.to_string())?
}

async fn look_at(a: &OnduraAccount) -> CmdResult<()> {
    let d = device(&a.server);
    if header_value(&a.server) != "allow" {
        if d.id.is_empty() {
            return Ok(());
        }
        hand_over(Change::Remove { id: d.id.clone() }).await?;
        // The server hears it as soon as it can be reached.
        post(&d.account, "withdraw", &json!({ "id": d.id })).await?;
        return set_device(&a.server, Device::default());
    }
    // Only the account that enrolled the computer is told about it.
    if !d.id.is_empty() && account::account(&d.account).is_ok() {
        let managed = post(&d.account, "check", &json!({ "id": d.id })).await?["managed"].as_bool();
        if managed == Some(false) {
            // Taken out by an administrator. Not enrolled again behind their
            // back; the person can switch it on again.
            let _ = hand_over(Change::Remove { id: d.id }).await;
            set_device(&a.server, Device::default())?;
            return choose(&a.server, "removed");
        }
        let running = tauri::async_runtime::spawn_blocking(agent_setup::running).await.unwrap_or(true);
        if running {
            return Ok(());
        }
        // Installed anew, without what the agent knew: enrolled again.
    }
    if !offer(a).await.is_some_and(|o| o.agent) {
        return Ok(());
    }
    let v = post(&a.key, "enroll", &json!({})).await?;
    let text = |k: &str| v[k].as_str().map(str::to_string).ok_or_else(|| "unexpected answer".to_string());
    let host = ondura_mail_core::net::host_of(&a.server).unwrap_or_default();
    let certs = kept::<Vec<String>>(crate::commands::TRUSTED_CERTS_KEY).into_iter().filter(|c| c.split_once('|').is_some_and(|(h, _)| h == host)).take(4).collect();
    let entry = Entry { server: a.server.clone(), id: text("id")?, secret: text("secret")?, certs };
    let id = entry.id.clone();
    if let Err(e) = hand_over(Change::Add { entry, replaces: d.id }).await {
        let _ = post(&a.key, "withdraw", &json!({ "id": id })).await;
        set_device(&a.server, Device::default())?;
        return Err(e);
    }
    tracing::info!(server = %a.server, "the agent keeps a line to the server");
    set_device(&a.server, Device { id, account: a.key.clone() })
}

/// Before an account is signed out here: what it enrolled ends. The answer
/// stays for the next sign-in.
pub fn signing_out(key: &str) {
    let Ok((acc, password)) = account::request(key) else { return };
    let d = device(&acc.server);
    if d.id.is_empty() || d.account != key {
        return;
    }
    let _ = set_device(&acc.server, Device::default());
    tauri::async_runtime::spawn(async move {
        let _ = hand_over(Change::Remove { id: d.id.clone() }).await;
        // (Should the server not hear it, the agent is gone all the same.)
        let _ = Request { account: &acc, password }.json("POST", "/device/withdraw", "", Some(&json!({ "id": d.id }))).await;
        // Another account may be signed in on the same server.
        look().await;
    });
}
