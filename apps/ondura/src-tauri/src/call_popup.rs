//! The window of a call coming in: a small window in the bottom right
//! corner of the screen, above all others, with the caller's picture and
//! buttons to answer or decline (like Teams). Ondura Meet opens it from the
//! background (meet_bg.rs) whenever its own window isn't in front; the Meet
//! window shows the call itself only while it is.
//!
//! "Answer" opens the Meet window, which takes the call from here
//! (`meet_take_answer`, event `meet-answer`) and joins it. "Decline" is
//! sent to the server from here. The window closes when the call stops
//! ringing (answered on another device, declined, ended) or after 45 s.

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tracing::warn;

use crate::ondura_account::{self, Request};

pub const LABEL: &str = "meet-ring";
/// Size of the window in logical pixels.
const SIZE: (f64, f64) = (320.0, 272.0);
/// Rings stop by themselves after this long, like on the server.
const LONGEST: Duration = Duration::from_secs(45);

/// A call ringing, as the window shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Ring {
    pub call: i64,
    pub chat: i64,
    pub name: String,
    /// The caller's address, for the picture (empty: initials).
    pub email: String,
    pub video: bool,
    /// The conversation's name for a group call (empty for two people),
    /// or the meeting's for someone added to a meeting.
    #[serde(default)]
    pub group: String,
    /// The meeting room's token when rung into a meeting ("Add people").
    #[serde(default)]
    pub room: String,
}

/// The call shown in the window.
static SHOWN: Mutex<Option<Ring>> = Mutex::new(None);
/// The call to answer, for the Meet window to take.
static ANSWER: Mutex<Option<(Ring, bool)>> = Mutex::new(None);

impl Ring {
    /// From a `ring` signal of `/call/wait`.
    pub fn from_signal(s: &Value) -> Self {
        let name = s["name"].as_str().or(s["data"]["name"].as_str()).unwrap_or("").to_string();
        Ring {
            call: s["call"].as_i64().unwrap_or(0),
            chat: s["chat"].as_i64().unwrap_or(0),
            name,
            email: s["email"].as_str().unwrap_or("").to_string(),
            video: s["data"]["video"] == true,
            group: s["data"]["title"].as_str().unwrap_or("").to_string(),
            room: s["data"]["room"].as_str().unwrap_or("").to_string(),
        }
    }
}

/// Shows the window for `ring` (a window for another call is replaced).
pub fn show(app: &AppHandle, ring: Ring) -> tauri::Result<()> {
    *SHOWN.lock().unwrap_or_else(|e| e.into_inner()) = Some(ring.clone());
    if let Some(old) = app.get_webview_window(LABEL) {
        let _ = old.destroy();
    }
    let script = format!("window.__ONDURA_APP__ = \"meet-ring\"; window.__ONDURA_RING__ = {};", serde_json::to_string(&ring).unwrap_or_else(|_| "null".into()));
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(ondura_i18n::tr!("Eingehender Anruf"))
        .inner_size(SIZE.0, SIZE.1)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        // It must not take the keyboard from what one is typing in.
        .focused(false)
        .visible(false)
        .disable_drag_drop_handler();
    let window = builder.build()?;
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/apps/meet.png")) {
        let _ = window.set_icon(icon);
    }
    // Bottom right corner of the main screen, notices above it.
    crate::meet_notice::layout(app);
    window.show()?;
    let _ = window.set_always_on_top(true);
    // Gone by itself once the call can't ring any more.
    let (h, call) = (app.clone(), ring.call);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LONGEST).await;
        hide(&h, call);
    });
    Ok(())
}

/// Closes the window if it shows `call`.
pub fn hide(app: &AppHandle, call: i64) {
    // The lock is let go before the window goes: destroying waits for the
    // main thread, which must never wait for this lock in turn.
    let mine = {
        let mut shown = SHOWN.lock().unwrap_or_else(|e| e.into_inner());
        let mine = shown.as_ref().is_some_and(|r| r.call == call);
        if mine {
            *shown = None;
        }
        mine
    };
    if mine {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.destroy();
        }
        crate::meet_notice::layout(app);
    }
}

fn shown_call(call: i64) -> Option<Ring> {
    SHOWN.lock().unwrap_or_else(|e| e.into_inner()).clone().filter(|r| r.call == call)
}

/// "Answer" (with video or without): the Meet window opens and joins the call.
// Async: it destroys this window and may open the Meet window (see
// meet_notice.rs).
#[tauri::command]
pub async fn meet_ring_answer(app: AppHandle, call: i64, video: bool) -> Result<(), String> {
    // Gone already (stopped ringing meanwhile): nothing to answer.
    let Some(ring) = shown_call(call) else { return Ok(()) };
    crate::call_sound::stop(call);
    hide(&app, call);
    hand_to_meet(&app, ring, video)
}

/// The Meet window opens (or comes to the front) and joins `ring`'s call
/// (a meeting through its room), with video or without.
pub fn hand_to_meet(app: &AppHandle, ring: Ring, video: bool) -> Result<(), String> {
    *ANSWER.lock().unwrap_or_else(|e| e.into_inner()) = Some((ring, video));
    match app.get_webview_window("meet") {
        Some(w) => {
            crate::windows::bring_to_front(&w);
            let _ = app.emit_to("meet", "meet-answer", ());
        }
        None => crate::windows::open_app_window(app, "meet").map_err(|e| e.to_string())?,
    }
    Ok(())
}

/// "Decline": tells the server; the caller sees it.
#[tauri::command]
pub async fn meet_ring_decline(app: AppHandle, call: i64) -> Result<(), String> {
    crate::call_sound::stop(call);
    hide(&app, call);
    let acc = crate::meet_bg::primary().ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto ist nicht mehr angemeldet."))?;
    let (a, pw) = ondura_account::request(&acc.key)?;
    Request { account: &a, password: pw }.json("POST", "/call/decline", "", Some(&json!({ "call": call }))).await.map(|_| ())
}

/// Closes the window without declining (the call goes on ringing elsewhere).
#[tauri::command]
pub async fn meet_ring_dismiss(app: AppHandle, call: i64) {
    crate::call_sound::stop(call);
    hide(&app, call);
}

/// The call answered in the window, for the Meet window (once).
#[tauri::command]
pub fn meet_take_answer() -> Option<Value> {
    let (ring, video) = ANSWER.lock().unwrap_or_else(|e| e.into_inner()).take()?;
    let room = (!ring.room.is_empty()).then_some(&ring.room);
    let title = (!ring.group.is_empty()).then_some(&ring.group);
    Some(json!({ "call": ring.call, "chat": ring.chat, "name": ring.name, "video": video, "room": room, "title": title }))
}

/// The caller's address and the group's name from the conversation list,
/// for servers that don't send the address with the ring.
pub async fn complete(req: &Request<'_>, ring: &mut Ring, from: i64) {
    let Ok(Ok(list)) = tokio::time::timeout(Duration::from_secs(3), req.json("GET", "/chats", "", None)).await else {
        warn!("Meet: no conversation list for the ringing call");
        return;
    };
    let Some(chat) = list["chats"].as_array().into_iter().flatten().find(|c| c["id"].as_i64() == Some(ring.chat)) else { return };
    if chat["kind"] == "group" && ring.group.is_empty() {
        ring.group = chat["name"].as_str().unwrap_or("").to_string();
    }
    if ring.email.is_empty()
        && let Some(m) = chat["members"].as_array().into_iter().flatten().find(|m| m["userId"].as_i64() == Some(from))
    {
        ring.email = m["email"].as_str().unwrap_or("").to_string();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_from_signal() {
        let s = json!({ "kind": "ring", "call": 5, "chat": 7, "from": 2, "name": "Anna Berg", "email": "anna@example.com", "data": { "video": true } });
        let r = Ring::from_signal(&s);
        assert_eq!((r.call, r.chat, r.name.as_str(), r.email.as_str(), r.video), (5, 7, "Anna Berg", "anna@example.com", true));
        let old = json!({ "kind": "ring", "call": 5, "chat": 7, "data": { "name": "Anna" } });
        let r = Ring::from_signal(&old);
        assert_eq!((r.name.as_str(), r.email.as_str(), r.video), ("Anna", "", false));
    }
}
