//! The bar at the top of the screen while one shares one's screen in a
//! call (like Teams): "You are presenting", the time, the microphone,
//! "Stop presenting" and a button back to the call. It is a small window
//! above all others that can be dragged elsewhere and is left out of the
//! screen picture itself where the system allows it.
//!
//! The Meet window shows, updates and closes it (`meet_share_bar`); its
//! buttons go back to the Meet window as event `meet-share-action`.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Position, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "meet-share";
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Size of the window in logical pixels.
const SIZE: (f64, f64) = (460.0, 52.0);

/// What the bar shows.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Share {
    pub title: String,
    pub mic: bool,
    /// When sharing started (ms since 1970), for the time shown.
    pub since: f64,
}

/// Shows or updates the bar (`share`), or closes it (`None`).
///
/// Async: a synchronous command runs on the main thread, and a window
/// created there deadlocks WebView2 on Windows; all of Ondura froze and the
/// Meet window could no longer be moved while sharing. `BUSY` keeps two
/// calls in a row (sharing starts, the microphone changes) from building
/// the window twice.
#[tauri::command]
pub async fn meet_share_bar(app: AppHandle, share: Option<Share>) -> Result<(), String> {
    let _busy = BUSY.lock().await;
    let Some(share) = share else {
        if let Some(w) = app.get_webview_window(LABEL) {
            let _ = w.destroy();
        }
        return Ok(());
    };
    if app.get_webview_window(LABEL).is_some() {
        return app.emit_to(LABEL, "meet-share-state", &share).map_err(|e| e.to_string());
    }
    let script = format!("window.__ONDURA_APP__ = \"meet-share\"; window.__ONDURA_SHARE__ = {};", serde_json::to_string(&share).unwrap_or_else(|_| "null".into()));
    let window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title("Ondura Meet")
        .inner_size(SIZE.0, SIZE.1)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        // Not part of the shared picture (Windows 10 2004+, macOS).
        .content_protected(true)
        .focused(false)
        .visible(false)
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| e.to_string())?;
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/apps/meet.png")) {
        let _ = window.set_icon(icon);
    }
    // Top centre of the screen the Meet window is on.
    let monitor = app.get_webview_window("meet").and_then(|m| m.current_monitor().ok().flatten()).or_else(|| window.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let area = m.work_area();
        let pw = SIZE.0 * scale;
        let x = area.position.x as f64 + (area.size.width as f64 - pw) / 2.0;
        let y = area.position.y as f64 + 8.0 * scale;
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(x as i32, y as i32)));
    }
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_always_on_top(true);
    Ok(())
}

/// A button of the bar: `stop`, `mic`, `show` (back to the call) or `leave`.
#[tauri::command]
pub async fn meet_share_action(app: AppHandle, action: String) -> Result<(), String> {
    if action == "show"
        && let Some(w) = app.get_webview_window("meet")
    {
        crate::windows::bring_to_front(&w);
    }
    app.emit_to("meet", "meet-share-action", action).map_err(|e| e.to_string())
}
