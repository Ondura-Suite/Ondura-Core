//! Notices of Ondura Meet in the corner of the screen, in the same style as
//! the window of a call coming in (call_popup.rs) instead of the system's
//! notifications: a new message (picture, name, text, "Reply" right there)
//! and a meeting that started ("Join", "Message"). Each is a small window
//! of its own, stacked above the call window in the bottom right corner;
//! they don't take the keyboard until one clicks "Reply".
//!
//! The page (src/apps/meet/NoticeWindow.tsx) closes a notice by itself
//! after a few seconds unless the pointer is on it or one is replying.

use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, WebviewUrl, WebviewWindowBuilder};

use crate::call_popup::Ring;
use crate::ondura_account::{self, Request};

/// Width of a notice in logical pixels.
const WIDTH: f64 = 380.0;
/// At most this many notices at once; the oldest goes.
const MOST: usize = 4;
/// Space between the windows and to the edge of the screen (logical).
const GAP: f64 = 10.0;
const MARGIN: f64 = 16.0;

/// What a notice shows.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Notice {
    pub id: u64,
    /// `message` or `meeting`.
    pub kind: String,
    /// The conversation (for "Reply", "Message" and a click).
    pub chat: i64,
    /// The call of a meeting (0 for a message).
    pub call: i64,
    /// Who wrote or started the meeting.
    pub name: String,
    pub email: String,
    /// The conversation's or meeting's name (empty for two people).
    pub title: String,
    pub text: String,
    /// The meeting room's token, for joining a meeting.
    pub room: String,
    pub video: bool,
}

/// The notices shown, oldest first, with their height (logical).
static SHOWN: Mutex<Vec<(Notice, f64)>> = Mutex::new(Vec::new());
static NEXT: AtomicU64 = AtomicU64::new(1);
/// The conversation to open, for the Meet window to take.
static OPEN_CHAT: Mutex<Option<i64>> = Mutex::new(None);

fn shown() -> std::sync::MutexGuard<'static, Vec<(Notice, f64)>> {
    SHOWN.lock().unwrap_or_else(|e| e.into_inner())
}

fn label(id: u64) -> String {
    format!("meet-note-{id}")
}

fn height_of(kind: &str) -> f64 {
    if kind == "meeting" { 236.0 } else { 146.0 }
}

impl Notice {
    /// A new message in a conversation.
    pub fn message(chat: i64, name: &str, email: &str, title: &str, text: &str) -> Self {
        Notice { id: 0, kind: "message".into(), chat, call: 0, name: name.into(), email: email.into(), title: title.into(), text: text.into(), room: String::new(), video: false }
    }

    /// From a `started` signal of `/call/wait` (a meeting or a call in a
    /// channel or large group that rings nobody).
    pub fn started(s: &serde_json::Value) -> Self {
        let d = &s["data"];
        Notice {
            id: 0,
            kind: "meeting".into(),
            chat: d["chatId"].as_i64().unwrap_or_else(|| s["chat"].as_i64().unwrap_or(0)),
            call: s["call"].as_i64().unwrap_or(0),
            name: s["name"].as_str().unwrap_or("").into(),
            email: s["email"].as_str().unwrap_or("").into(),
            title: d["title"].as_str().unwrap_or("").into(),
            text: String::new(),
            room: d["room"].as_str().unwrap_or("").into(),
            video: d["video"] == true,
        }
    }
}

/// Shows a notice in the corner of the screen.
pub fn show(app: &AppHandle, mut notice: Notice) -> tauri::Result<()> {
    notice.id = NEXT.fetch_add(1, Ordering::SeqCst);
    let height = height_of(&notice.kind);
    // The same meeting twice: the newer one stays.
    let old: Vec<u64> = {
        let list = shown();
        let mut old: Vec<u64> = list.iter().filter(|(n, _)| notice.kind == "meeting" && n.kind == "meeting" && n.call == notice.call).map(|(n, _)| n.id).collect();
        let keep = MOST - 1;
        let rest = list.len() - old.len();
        if rest > keep {
            let oldest: Vec<u64> = list.iter().filter(|(n, _)| !old.contains(&n.id)).take(rest - keep).map(|(n, _)| n.id).collect();
            old.extend(oldest);
        }
        old
    };
    for id in old {
        remove(app, id, false);
    }
    let script = format!("window.__ONDURA_APP__ = \"meet-note\"; window.__ONDURA_NOTICE__ = {};", serde_json::to_string(&notice).unwrap_or_else(|_| "null".into()));
    let window = WebviewWindowBuilder::new(app, label(notice.id), WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(ondura_i18n::translate("Ondura Meet"))
        .inner_size(WIDTH, height)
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
        .disable_drag_drop_handler()
        .build()?;
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/apps/meet.png")) {
        let _ = window.set_icon(icon);
    }
    shown().push((notice, height));
    layout(app);
    window.show()?;
    let _ = window.set_always_on_top(true);
    Ok(())
}

/// Closes a notice; `relayout`: the others move down.
fn remove(app: &AppHandle, id: u64, relayout: bool) {
    shown().retain(|(n, _)| n.id != id);
    if let Some(w) = app.get_webview_window(&label(id)) {
        let _ = w.destroy();
    }
    if relayout {
        layout(app);
    }
}

/// Closes the notices of a meeting that ended.
pub fn meeting_ended(app: &AppHandle, call: i64) {
    let ids: Vec<u64> = shown().iter().filter(|(n, _)| n.kind == "meeting" && n.call == call).map(|(n, _)| n.id).collect();
    for id in ids {
        remove(app, id, true);
    }
}

/// Puts the call window and the notices in the bottom right corner of the
/// main screen, above the taskbar: the call at the bottom, the newest
/// notice above it, older ones higher up.
pub fn layout(app: &AppHandle) {
    let Some(m) = app.primary_monitor().ok().flatten() else { return };
    let scale = m.scale_factor();
    let area = m.work_area();
    let right = area.position.x as f64 + area.size.width as f64 - MARGIN * scale;
    let mut bottom = area.position.y as f64 + area.size.height as f64 - MARGIN * scale;
    let mut place = |w: &tauri::WebviewWindow, h: f64| {
        let width = w.outer_size().map(|s| s.width as f64).unwrap_or(WIDTH * scale);
        let y = bottom - h * scale;
        let _ = w.set_position(Position::Physical(PhysicalPosition::new((right - width) as i32, y as i32)));
        bottom = y - GAP * scale;
    };
    if let Some(w) = app.get_webview_window(crate::call_popup::LABEL) {
        let h = w.outer_size().map(|s| s.height as f64 / scale).unwrap_or(128.0);
        place(&w, h);
    }
    let list = shown().clone();
    for (n, h) in list.iter().rev() {
        if let Some(w) = app.get_webview_window(&label(n.id)) {
            place(&w, *h);
        }
    }
}

fn notice(id: u64) -> Option<Notice> {
    shown().iter().find(|(n, _)| n.id == id).map(|(n, _)| n.clone())
}

// Async, like every command here that opens, closes or moves windows: a
// synchronous command runs on the main thread, and on Windows a window
// created or destroyed from there deadlocks WebView2 and freezes all of
// Ondura (see commands::open_app).

/// Closes a notice (its X, or its time is up).
#[tauri::command]
pub async fn meet_note_close(app: AppHandle, id: u64) {
    remove(&app, id, true);
}

/// The notice got taller or smaller (the reply box); `focus`: it takes the
/// keyboard for typing.
#[tauri::command]
pub async fn meet_note_height(app: AppHandle, id: u64, height: f64, focus: bool) {
    {
        let mut list = shown();
        let Some(entry) = list.iter_mut().find(|(n, _)| n.id == id) else { return };
        entry.1 = height;
    }
    if let Some(w) = app.get_webview_window(&label(id)) {
        let _ = w.set_size(LogicalSize::new(WIDTH, height));
        if focus {
            let _ = w.set_focus();
        }
    }
    layout(&app);
}

/// Opens the notice's conversation in Ondura Meet.
#[tauri::command]
pub async fn meet_note_open(app: AppHandle, id: u64) -> Result<(), String> {
    let Some(n) = notice(id) else { return Ok(()) };
    remove(&app, id, true);
    open_chat(&app, n.chat)
}

/// Ondura Meet opens (or comes to the front) with conversation `chat`.
pub fn open_chat(app: &AppHandle, chat: i64) -> Result<(), String> {
    *OPEN_CHAT.lock().unwrap_or_else(|e| e.into_inner()) = Some(chat);
    match app.get_webview_window("meet") {
        Some(w) => {
            crate::windows::bring_to_front(&w);
            let _ = app.emit_to("meet", "meet-open-chat", ());
        }
        None => crate::windows::open_app_window(app, "meet").map_err(|e| e.to_string())?,
    }
    Ok(())
}

/// The conversation to open, for the Meet window (once).
#[tauri::command]
pub fn meet_take_chat() -> Option<i64> {
    OPEN_CHAT.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// "Reply" from the notice: the message goes to the conversation.
#[tauri::command]
pub async fn meet_note_reply(app: AppHandle, id: u64, text: String) -> Result<(), String> {
    let Some(n) = notice(id) else { return Ok(()) };
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(());
    }
    let acc = crate::meet_bg::primary().ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto ist nicht mehr angemeldet."))?;
    let (a, pw) = ondura_account::request(&acc.key)?;
    Request { account: &a, password: pw }.json("POST", "/chat/message", "", Some(&json!({ "chat": n.chat, "body": text }))).await?;
    remove(&app, id, true);
    Ok(())
}

/// "Join" a meeting that started: Ondura Meet opens and goes in.
#[tauri::command]
pub async fn meet_note_join(app: AppHandle, id: u64) -> Result<(), String> {
    let Some(n) = notice(id) else { return Ok(()) };
    remove(&app, id, true);
    let ring = Ring { call: n.call, chat: n.chat, name: n.name, email: n.email, video: n.video, group: n.title, room: n.room };
    crate::call_popup::hand_to_meet(&app, ring, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_from_started_signal() {
        let s = json!({ "kind": "started", "call": 9, "chat": -3, "from": 2, "name": "Anna Berg", "email": "anna@example.com", "data": { "title": "Planung", "room": "abc", "chatId": 12, "video": true } });
        let n = Notice::started(&s);
        assert_eq!((n.kind.as_str(), n.call, n.chat, n.title.as_str(), n.room.as_str(), n.video), ("meeting", 9, 12, "Planung", "abc", true));
        // A channel: the call's own conversation.
        let c = Notice::started(&json!({ "kind": "started", "call": 4, "chat": 7, "data": { "title": "Team" } }));
        assert_eq!((c.chat, c.room.as_str()), (7, ""));
    }
}
