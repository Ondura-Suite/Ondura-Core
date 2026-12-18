//! The look (light/dark and accent colour) shared by the apps of the suite.
//!
//! Each window keeps it in its local storage and, with an Ondura account,
//! takes it from the account (`src/shell/lookSync.ts`). On Windows and Linux
//! every app runs in its own process, and their windows don't see each
//! other's storage events: a change is handed to the other running apps
//! here, which pass it to their windows as the event `ondura-look`.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::instance;
use crate::windows;

#[derive(Debug, Clone, Serialize)]
struct Look {
    theme: String,
    accent: String,
}

/// Whether the values are ones the frontend knows (`system`/`light`/`dark`,
/// a short accent id).
fn valid(theme: &str, accent: &str) -> bool {
    matches!(theme, "system" | "light" | "dark") && !accent.is_empty() && accent.len() <= 16 && accent.chars().all(|c| c.is_ascii_lowercase())
}

/// A window chose or took over a look: tell this app's windows and the
/// other running apps.
#[tauri::command]
pub fn look_changed(app: AppHandle, theme: String, accent: String) {
    if !valid(&theme, &accent) {
        return;
    }
    let _ = app.emit("ondura-look", Look { theme: theme.clone(), accent: accent.clone() });
    if !windows::per_app() {
        return;
    }
    let own = windows::process_app();
    std::thread::spawn(move || {
        let message = instance::Message::Look { theme, accent };
        for (id, _) in windows::APPS {
            // An app that isn't running has no endpoint: the attempt fails at once.
            if *id != own {
                instance::send(id, &message);
            }
        }
    });
}

/// From another app: show its look in this app's windows.
pub fn received(app: &AppHandle, theme: String, accent: String) {
    if valid(&theme, &accent) {
        let _ = app.emit("ondura-look", Look { theme, accent });
    }
}

#[cfg(test)]
mod tests {
    use super::valid;

    #[test]
    fn only_known_values_pass() {
        assert!(valid("dark", "violet"));
        assert!(valid("system", "blue"));
        assert!(!valid("", "blue"));
        assert!(!valid("dark", ""));
        assert!(!valid("dark", "<script>"));
    }
}
