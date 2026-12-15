//! Desktop notifications that open what they announce when clicked: a new
//! mail opens in its own window, several new mails open Ondura Mail, a
//! reminder opens the calendar or the tasks.
//!
//! Windows shows the toast itself (WinRT) to receive the click; other
//! systems use the notification plugin (a click focuses the app there).

use tauri::AppHandle;

/// What a click on the notification opens.
// Only Windows reports the click to the app.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone)]
pub enum Target {
    Message { id: String, title: String },
    App(&'static str),
    /// A document in its office app (`path`: a file or a cloud path).
    Document { app: &'static str, path: String },
}

#[cfg_attr(not(windows), allow(dead_code))]
fn open(app: &AppHandle, target: &Target) {
    use tauri::Manager;
    let before: Vec<String> = app.webview_windows().into_keys().collect();
    let r = match target {
        Target::Message { id, title } => crate::windows::open_message_window(app, id, title),
        Target::App(id) => crate::windows::open_app_window(app, id),
        Target::Document { app: id, path } => crate::windows::open_document_window(app, id, Some(path)),
    };
    if let Err(e) = r {
        tracing::warn!(error = %e, "could not open the target of a notification");
        return;
    }
    // The window that shows it: a new one, else the app's own. Opened from
    // a click on the notification it has to come to the front, not open
    // behind the window that had the focus.
    let windows = app.webview_windows();
    let shown = windows
        .iter()
        .find(|(label, _)| !before.contains(label))
        .map(|(_, w)| w.clone())
        .or_else(|| {
            let id = match target {
                Target::Message { .. } => "mail",
                Target::App(id) if crate::windows::MAIL_MODULES.contains(id) => "mail",
                Target::App(id) => id,
                Target::Document { app: id, .. } => id,
            };
            windows.get(id).cloned()
        });
    if let Some(w) = shown {
        crate::windows::bring_to_front(&w);
    }
}

#[cfg(windows)]
pub fn show(app: &AppHandle, title: &str, body: &str, target: Target) {
    use tauri_winrt_notification::Toast;
    let id = sender_id(&target);
    let handle = app.clone();
    let result = Toast::new(&id)
        .title(title)
        .text1(body)
        .on_activated(move |_| {
            // Windows calls this on a COM thread; windows are created on the main thread.
            let h = handle.clone();
            let t = target.clone();
            let _ = handle.run_on_main_thread(move || open(&h, &t));
            Ok(())
        })
        .show();
    if let Err(e) = result {
        tracing::warn!(error = %e, "toast notification failed");
    }
}

/// App a notification comes from: Windows shows that app's name and icon
/// on the toast (a new mail is from Ondura Mail, a sync notice from Ondura
/// Drive), not the process that happens to show it.
#[cfg_attr(not(windows), allow(dead_code))]
fn sender_app(target: &Target) -> &'static str {
    match target {
        Target::Message { .. } => "mail",
        Target::App(id) | Target::Document { app: id, .. } => crate::windows::owner_of(id),
    }
}

/// AppUserModelID the toast is sent as. Installed with the setup program:
/// the id of the app's shortcut (`windows::app_user_model_id`, set on the
/// Start menu entries by the installer), which gives the toast its name and
/// icon. From the Microsoft Store: the app's Start entry, else this
/// process's one (a packaged process may only use ids of its package).
#[cfg(windows)]
fn sender_id(target: &Target) -> String {
    let app = sender_app(target);
    if crate::package::is_packaged() {
        return crate::package::aumid(app)
            .or_else(|| crate::package::aumid(crate::windows::process_app()))
            .unwrap_or_else(|| crate::windows::app_user_model_id(app));
    }
    crate::windows::app_user_model_id(app)
}

#[cfg(not(windows))]
pub fn show(app: &AppHandle, title: &str, body: &str, _target: Target) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}
