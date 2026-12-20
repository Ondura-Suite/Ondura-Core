//! Updates managed by the organisation's Ondura server.
//!
//! An Ondura server's admin can ask clients to update to a version (see
//! `update::requested_by_server`). A client only follows when the person
//! allowed it, asked once per server after the update that brought this in
//! (dialog in `src/shell/managedUpdates.tsx`). The answer is kept in the
//! settings (`updates.managed`: server → `allow` / `deny`) and sent to the
//! server with every request (`X-Ondura-Updates`), so the Admin Center shows
//! who allowed and who declined. The Microsoft Store package (`store`) and
//! installations that can't update themselves (`manual`) are never asked.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

type CmdResult<T> = Result<T, String>;

const KEY: &str = "updates.managed";

fn choices() -> HashMap<String, String> {
    crate::ondura_account::setting(KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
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

/// A server whose question is still open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub server: String,
    pub organization: String,
    pub host: String,
}

/// The servers of the signed-in Ondura accounts that haven't been answered
/// yet (servers before this feature don't ask).
#[tauri::command]
pub async fn managed_updates_pending() -> Vec<Question> {
    let mut out: Vec<Question> = Vec::new();
    for a in crate::ondura_account::accounts() {
        if out.iter().any(|q| q.server == a.server) || header_value(&a.server) != "ask" {
            continue;
        }
        let Ok((acc, password)) = crate::ondura_account::request(&a.key) else { continue };
        let Ok(v) = (crate::ondura_account::Request { account: &acc, password }).json("GET", "/client/updates", "", None).await else { continue };
        let text = |k: &str| v[k].as_str().map(str::to_string).filter(|s| !s.trim().is_empty());
        if let Some(host) = text("host").or_else(|| Some(acc.server.split("://").nth(1).unwrap_or(&acc.server).to_string())) {
            out.push(Question { server: acc.server.clone(), organization: text("organization").unwrap_or_else(|| host.clone()), host });
        }
    }
    out
}

/// The person's answer for `server`.
#[tauri::command]
pub fn managed_updates_answer(server: String, allow: bool) -> CmdResult<()> {
    let mut c = choices();
    c.insert(server, if allow { "allow" } else { "deny" }.into());
    crate::ondura_account::set_setting(KEY, &serde_json::to_string(&c).map_err(|e| e.to_string())?)
}

/// The answers so far, for the settings (`server → allow/deny`).
#[tauri::command]
pub fn managed_updates_choices() -> Value {
    serde_json::to_value(choices()).unwrap_or_default()
}
