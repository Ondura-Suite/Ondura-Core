//! Windows of the suite apps, and which process shows them.
//!
//! Each app runs in its own process (Windows, Linux): Ondura Mail, Text,
//! Sheets, … are separate programs (`ondura-mail.exe`, `ondura-text.exe`, …
//! on Windows, `ondura-mail`, … links to `ondura` on Linux) that work
//! together as a suite: opening another app hands the request to its process
//! (see instance.rs) or starts it. `ondura --app mail` still works and is
//! passed on to the right program. On macOS the suite stays one process
//! (`suite`) with one window per app.
//!
//! Calendar, contacts and tasks are modules of the Ondura Mail window (like in
//! Outlook): `--app calendar` opens Ondura Mail and switches it to the calendar.

use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::instance;

/// (id, window title) of every app in the suite. Keep in sync with
/// `src/suite.tsx` and the installer shortcuts.
pub const APPS: &[(&str, &str)] = &[
    ("home", "Ondura"),
    ("mail", "Ondura Mail"),
    ("text", "Ondura Text"),
    ("sheets", "Ondura Tabellen"),
    ("slides", "Ondura Präsentation"),
    ("pdf", "Ondura PDF"),
    ("notes", "Ondura Notizen"),
    ("planner", "Ondura Planer"),
    ("diagram", "Ondura Diagramme"),
    ("forms", "Ondura Formulare"),
    ("meet", "Ondura Meet"),
    ("drive", "Ondura Drive"),
    ("sites", "Ondura Sites"),
    ("archive", "Ondura Archiv"),
];

/// Whether an app is installed. The Windows installer writes
/// `components.ini` next to the binary (`mail=0|1`, `office=0|1`,
/// `server=0|1`); the
/// smaller Store packages write `apps=<ids>` (Ondura Mail, Ondura PDF: one
/// app; Ondura Office: `home` and the office apps).
/// Without that file (Linux packages, development) every app is installed.
pub fn installed(app_id: &str) -> bool {
    let app_id = if MAIL_MODULES.contains(&app_id) { "mail" } else { app_id };
    components().contains(&app_id)
}

/// Installed apps, the start page (`home`) first unless a standalone
/// package leaves it out.
fn components() -> &'static [&'static str] {
    static COMPONENTS: OnceLock<Vec<&'static str>> = OnceLock::new();
    COMPONENTS.get_or_init(|| {
        let ini = std::env::current_exe().ok().and_then(|exe| std::fs::read_to_string(exe.with_file_name("components.ini")).ok());
        parse_components(ini.as_deref().unwrap_or(""))
    })
}

/// Installed apps from components.ini.
pub fn parse_components(text: &str) -> Vec<&'static str> {
    let mut mail = true;
    let mut office = true;
    // Meet, Drive, Sites, Archive and Forms; before 1.1.105 always installed.
    let mut server = true;
    let mut only: Option<Vec<&'static str>> = None;
    for line in text.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        let on = v.trim() != "0";
        match k.trim().to_ascii_lowercase().as_str() {
            "mail" => mail = on,
            "office" => office = on,
            "server" => server = on,
            "apps" => {
                let ids: Vec<&'static str> = v.split(',').filter_map(|a| APPS.iter().map(|(id, _)| *id).find(|id| id.eq_ignore_ascii_case(a.trim()))).collect();
                // The start page only together with apps (Ondura Office), first.
                if ids.iter().any(|id| *id != "home") {
                    let home = ids.contains(&"home");
                    only = Some(home.then_some("home").into_iter().chain(ids.into_iter().filter(|id| *id != "home")).collect());
                }
            }
            _ => {}
        }
    }
    if let Some(ids) = only {
        return ids;
    }
    // A broken file must not leave the user without any app.
    if !mail && !office && !server {
        (mail, office, server) = (true, true, true);
    }
    APPS.iter()
        .map(|(id, _)| *id)
        .filter(|id| match *id {
            "home" => true,
            "meet" | "drive" | "sites" | "archive" | "forms" => server,
            "mail" => mail,
            _ => office,
        })
        .collect()
}

/// Ids of the installed apps (for the start page).
pub fn installed_apps() -> Vec<&'static str> {
    components().to_vec()
}

/// App that opens when an app that isn't installed is asked for: the start
/// page, or the app of a standalone package.
pub fn start_app() -> &'static str {
    components().first().copied().unwrap_or("home")
}

/// Whether every app runs in its own process (not on macOS, where Ondura
/// is one application bundle).
pub const fn per_app() -> bool {
    !cfg!(target_os = "macos")
}

static PROCESS_APP: OnceLock<&'static str> = OnceLock::new();

/// App of this process (`suite` on macOS: all of them).
pub fn process_app() -> &'static str {
    PROCESS_APP.get().copied().unwrap_or("suite")
}

pub fn set_process_app(app: &'static str) {
    let _ = PROCESS_APP.set(app);
}

/// Process (app id) that shows the windows of `app_id`.
pub fn owner_of(app_id: &str) -> &'static str {
    if !per_app() {
        return "suite";
    }
    if MAIL_MODULES.contains(&app_id) || app_id == "message" {
        return "mail";
    }
    APPS.iter().map(|(id, _)| *id).find(|id| *id == app_id).unwrap_or("home")
}

/// Whether the windows of `app_id` belong to this process.
pub fn is_own(app_id: &str) -> bool {
    owner_of(app_id) == process_app()
}

/// Whether this process syncs mail and calendars, shows the tray icon and
/// the notifications: Ondura Mail (or the whole suite on macOS).
pub fn syncs() -> bool {
    matches!(process_app(), "mail" | "suite")
}

/// Program name of an app: `ondura-text` for Text, `ondura` for the start
/// page.
pub fn program_name(app_id: &str) -> String {
    if app_id == "home" { "ondura".into() } else { format!("ondura-{app_id}") }
}

/// App of the program this process was started as (`ondura-text` → `text`,
/// `ondura` → `home`), `None` for unknown names. On Linux the programs are
/// links to one binary, so the name comes from the command line.
pub fn exe_app() -> Option<&'static str> {
    #[cfg(windows)]
    let name = std::env::current_exe().ok()?.file_stem()?.to_string_lossy().to_ascii_lowercase();
    #[cfg(not(windows))]
    let name = std::path::Path::new(&std::env::args_os().next()?).file_name()?.to_string_lossy().to_string();
    app_of_program(&name)
}

/// What a command line asks for, with the program name (its first entry)
/// deciding the app when nothing else does.
pub fn resolve_launch(args: &[String]) -> Launch {
    let mut launch = launch_from_args(args);
    if !launch.explicit
        && let Some(app) = args.first().and_then(|a| app_of_program(&program_stem(a)))
    {
        launch.app = app.to_string();
    }
    launch
}

/// `C:\…\ONDURA-MAIL.exe` or `/usr/bin/ondura-mail` → `ondura-mail`.
fn program_stem(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_ascii_lowercase();
    name.strip_suffix(".exe").map(str::to_string).unwrap_or(name)
}

fn app_of_program(name: &str) -> Option<&'static str> {
    if name == "ondura" {
        return Some("home");
    }
    let id = name.strip_prefix("ondura-")?;
    APPS.iter().map(|(id, _)| *id).find(|a| *a == id)
}

/// The program of an app next to this one, if installed that way.
fn app_program(app_id: &str) -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let name = program_name(app_id);
    #[cfg(windows)]
    let path = exe.with_file_name(format!("{name}.exe"));
    // Linux: the links sit next to the binary (`/usr/bin`); the binary
    // itself is resolved by current_exe, so look where we were started too.
    #[cfg(not(windows))]
    let path = {
        let started = std::env::args_os().next().map(std::path::PathBuf::from);
        let dir = started.as_deref().and_then(|p| p.parent()).filter(|d| !d.as_os_str().is_empty()).and_then(|d| std::path::absolute(d).ok());
        let in_dir = dir.map(|d| d.join(&name)).filter(|p| p.exists());
        in_dir.unwrap_or_else(|| exe.with_file_name(&name))
    };
    path.exists().then_some(path)
}

/// Command that starts `app_id` as its own process: its program, or the
/// AppImage (a new mount; the current one ends with this process), or this
/// binary with `--app`.
pub fn app_command(app_id: &str) -> std::process::Command {
    let owner = if per_app() { owner_of(app_id) } else { app_id };
    if let Some(appimage) = std::env::var_os("APPIMAGE") {
        let mut cmd = std::process::Command::new(appimage);
        cmd.args(["--app", app_id]);
        return cmd;
    }
    if let Some(program) = app_program(owner) {
        let mut cmd = std::process::Command::new(program);
        if owner != app_id {
            cmd.args(["--app", app_id]);
        }
        return cmd;
    }
    let mut cmd = std::process::Command::new(std::env::current_exe().unwrap_or_else(|_| "ondura".into()));
    cmd.args(["--app", app_id]);
    cmd
}

/// Opens `app_id` in its own process: hands `extra` arguments (a file,
/// `--new`, `--mailto …`) to the running instance or starts the program.
pub fn open_elsewhere(app_id: &str, extra: &[String]) -> tauri::Result<()> {
    let owner = owner_of(app_id);
    let mut args = vec!["ondura".to_string(), "--app".into(), app_id.to_string()];
    args.extend(extra.iter().cloned());
    if instance::send(owner, &instance::Message::Open { args }) {
        return Ok(());
    }
    let mut cmd = app_command(app_id);
    cmd.args(extra);
    cmd.spawn()?;
    Ok(())
}

/// A launch through the program of a different app (a file association of
/// `ondura`, an old shortcut with `--app`): passed on to the right program
/// if it is installed or running. `false`: this process shows it itself.
pub fn hand_over(owner: &str, args: &[String]) -> bool {
    if instance::send(owner, &instance::Message::Open { args: args.to_vec() }) {
        return true;
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return false;
    }
    let Some(program) = app_program(owner) else { return false };
    std::process::Command::new(program).args(args.iter().skip(1)).spawn().is_ok()
}

/// Ids of the other apps of the suite that are running right now.
pub fn others_running() -> Vec<&'static str> {
    if !per_app() {
        return Vec::new();
    }
    let own = process_app();
    APPS.iter().map(|(id, _)| *id).filter(|id| *id != own && instance::running(id)).collect()
}

/// Extract the app id from command line arguments (`--app mail` or `--app=mail`).
pub fn app_from_args<S: AsRef<str>>(args: &[S]) -> String {
    let mut it = args.iter().map(AsRef::as_ref);
    while let Some(a) = it.next() {
        if a == "--app" {
            if let Some(v) = it.next() {
                return v.to_string();
            }
        } else if let Some(v) = a.strip_prefix("--app=") {
            return v.to_string();
        }
    }
    "home".into()
}

/// App for an office document, by file extension.
pub fn app_for_file(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "docx" | "odt" => Some("text"),
        "xlsx" | "xlsm" | "ods" => Some("sheets"),
        "pptx" | "odp" => Some("slides"),
        "pdf" => Some("pdf"),
        "drawio" => Some("diagram"),
        "ondform" => Some("forms"),
        _ => None,
    }
}

/// What a launch (command line or second instance) asks for.
#[derive(Debug, PartialEq)]
pub struct Launch {
    pub app: String,
    pub file: Option<String>,
    /// `mailto:` link (Ondura Mail as default email app): a new message.
    pub mailto: Option<String>,
    /// `--new`: a new, empty document window of an office app.
    pub new_doc: bool,
    /// The command line names an app, a document or a link (otherwise the
    /// program decides: `ondura-text` opens Text).
    pub explicit: bool,
}

/// Options followed by a value of their own. Nothing that follows them is a
/// document to open: `--share` names a file of the drive to share, and the
/// names of libraries are chosen by other people.
const WITH_VALUE: &[&str] = &["--app", "--share", "--share-dialog", "--online", "--versions", "--add-shortcut", "--sync-library", "--drive", "--account", "--name"];

/// The arguments that are neither an option nor the value of one.
fn free_args<S: AsRef<str>>(args: &[S]) -> Vec<&str> {
    let mut free = Vec::new();
    let mut it = args.iter().skip(1).map(AsRef::as_ref);
    while let Some(a) = it.next() {
        if WITH_VALUE.contains(&a) {
            it.next();
        } else if !a.starts_with("--") {
            free.push(a);
        }
    }
    free
}

/// `--app <id>` and/or a document path (file associations pass the path).
pub fn launch_from_args<S: AsRef<str>>(args: &[S]) -> Launch {
    let free = free_args(args);
    // Registered as `--mailto "%1"`; a bare `mailto:` argument works too.
    // (`get`: a path may have an umlaut across that position.)
    let mailto = free.iter().find(|a| a.len() > 7 && a.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("mailto:"))).map(|a| a.to_string());
    if mailto.is_some() {
        return Launch { app: "mail".into(), file: None, mailto, new_doc: false, explicit: true };
    }
    let new_doc = args.iter().any(|a| a.as_ref() == "--new");
    let file = free.iter().find(|a| app_for_file(a).is_some()).map(|a| a.to_string());
    match file {
        Some(f) => Launch { app: app_for_file(&f).unwrap_or("home").to_string(), file: Some(f), mailto: None, new_doc: false, explicit: true },
        None => {
            let explicit = args.iter().any(|a| a.as_ref() == "--app" || a.as_ref().starts_with("--app="));
            Launch { app: app_from_args(args), file: None, mailto: None, new_doc, explicit }
        }
    }
}

pub fn open_launch(app: &AppHandle, launch: &Launch) -> tauri::Result<()> {
    if let Some(link) = &launch.mailto {
        return open_mailto(app, link);
    }
    match &launch.file {
        Some(f) => open_document_window(app, &launch.app, Some(f)),
        None if launch.new_doc => open_document_window(app, &launch.app, None),
        None => open_app_window(app, &launch.app),
    }
}

/// A new message from a `mailto:` link in the Ondura Mail window: handed to
/// the open window as an event, or to a new one at start-up.
fn open_mailto(app: &AppHandle, link: &str) -> tauri::Result<()> {
    if !is_own("mail") {
        return open_elsewhere("mail", &["--mailto".into(), link.into()]);
    }
    if app.get_webview_window("mail").is_some() {
        let _ = app.emit_to("mail", "mail-module", "mail");
        let _ = app.emit_to("mail", "mailto", link);
        return open_app_window(app, "mail");
    }
    let extra = format!("window.__ONDURA_MAILTO__ = {};", serde_json::to_string(link).unwrap());
    open_app_window_with(app, "mail", &extra)
}

/// Office apps open one window per document. The first window
/// of an app uses the app id as label, further ones `<app>-<n>`.
pub fn open_document_window(app: &AppHandle, app_id: &str, file: Option<&str>) -> tauri::Result<()> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(2);
    let Some((id, title)) = APPS.iter().find(|(id, _)| *id == app_id && installed(id)) else {
        // Not part of this installation (standalone Ondura PDF asked for
        // Text): the document goes to the program Windows has for it.
        if let Some(f) = file {
            use tauri_plugin_opener::OpenerExt;
            if app.opener().open_path(f, None::<&str>).is_ok() {
                return Ok(());
            }
        }
        return open_app_window(app, start_app());
    };
    if !is_own(id) {
        let extra = match file {
            Some(f) => vec![f.to_string()],
            None => vec!["--new".to_string()],
        };
        return open_elsewhere(id, &extra);
    }
    let label = if app.get_webview_window(id).is_none() { id.to_string() } else { format!("{id}-{}", NEXT.fetch_add(1, Ordering::Relaxed)) };
    let mut script = format!("window.__ONDURA_APP__ = {};", serde_json::to_string(id).unwrap());
    if let Some(f) = file {
        script.push_str(&format!("window.__ONDURA_FILE__ = {};", serde_json::to_string(f).unwrap()));
    }
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(ondura_i18n::translate(title))
        ;
    let window = chrome(sized(app, window, (1440.0, 900.0), (760.0, 520.0))).center().build()?;
    watch_dropped_files(&window);
    watch_zoom(&window);
    set_app_identity(&window, id, title);
    Ok(())
}

/// A mail message in its own window (double-click in the list), like in
/// Outlook. Several can be open at once; they belong to Ondura Mail in the
/// taskbar.
/// A Meet conversation in a window of its own (Teams: "Pop out chat").
/// One window per conversation: opening it again brings it to the front.
pub fn open_meet_chat_window(app: &AppHandle, chat_id: i64, title: &str) -> tauri::Result<()> {
    let label = format!("meet-chat-{chat_id}");
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    let script = format!("window.__ONDURA_APP__ = \"meet-chat\"; window.__ONDURA_MODULE__ = \"{chat_id}\";");
    let title = if title.trim().is_empty() { ondura_i18n::translate("Ondura Meet") } else { title.to_string() };
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(title)
        ;
    let window = chrome(sized(app, window, (560.0, 720.0), (380.0, 420.0))).center().build()?;
    watch_dropped_files(&window);
    watch_zoom(&window);
    set_app_identity(&window, "meet", "Ondura Meet");
    Ok(())
}

pub fn open_message_window(app: &AppHandle, message_id: &str, title: &str) -> tauri::Result<()> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(1);
    let label = format!("message-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let script = format!(
        "window.__ONDURA_APP__ = \"message\"; window.__ONDURA_MODULE__ = {};",
        serde_json::to_string(message_id).unwrap()
    );
    let title = if title.trim().is_empty() { ondura_i18n::translate("Ondura Mail") } else { title.to_string() };
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(title)
        ;
    let window = chrome(sized(app, window, (1040.0, 820.0), (640.0, 480.0))).center().build()?;
    watch_dropped_files(&window);
    watch_zoom(&window);
    set_app_identity(&window, "mail", "Ondura Mail");
    Ok(())
}

/// Puts a window in front of all others and gives it the focus. Windows
/// lets a window that was opened or activated in the background only flash
/// in the taskbar; staying on top for a moment brings it forward anyway.
pub fn bring_to_front(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    let _ = window.set_always_on_top(false);
}

/// Modules shown inside the Ondura Mail window.
pub const MAIL_MODULES: &[&str] = &["calendar", "contacts", "tasks"];

pub fn open_app_window(app: &AppHandle, app_id: &str) -> tauri::Result<()> {
    open_app_window_with(app, app_id, "")
}

fn open_app_window_with(app: &AppHandle, app_id: &str, extra_script: &str) -> tauri::Result<()> {
    if app_id == "drive" && cfg!(windows) && is_own("drive") && installed("drive") {
        return open_drive_panel(app, None);
    }
    let module = MAIL_MODULES.iter().find(|m| **m == app_id).copied();
    let app_id = if module.is_some() { "mail" } else { app_id };
    let Some((id, title)) = APPS.iter().find(|(id, _)| *id == app_id && installed(id)) else {
        let start = start_app();
        return if start == app_id { Ok(()) } else { open_app_window(app, start) };
    };
    if !is_own(id) {
        // Calendar etc.: the module, not just Ondura Mail.
        return open_elsewhere(module.unwrap_or(id), &[]);
    }
    if let Some(window) = app.get_webview_window(id) {
        if let Some(module) = module {
            let _ = app.emit_to(*id, "mail-module", module);
        }
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus();
    }
    let mut script = format!("window.__ONDURA_APP__ = {};", serde_json::to_string(id).unwrap());
    if let Some(module) = module {
        script.push_str(&format!("window.__ONDURA_MODULE__ = {};", serde_json::to_string(module).unwrap()));
    }
    script.push_str(extra_script);
    let (width, height) = match *id {
        "home" => (1100.0, 720.0),
        "drive" => (560.0, 720.0),
        _ => (1440.0, 900.0),
    };
    let window = WebviewWindowBuilder::new(app, *id, WebviewUrl::App("index.html".into()))
        // The frontend routes on this value (see `useRoute` in main.tsx).
        .initialization_script(script)
        .title(ondura_i18n::translate(title))
        ;
    let window = chrome(sized(app, window, (width, height), if *id == "drive" { (420.0, 520.0) } else { (900.0, 560.0) })).center().build()?;
    watch_dropped_files(&window);
    watch_zoom(&window);
    if *id == "meet" {
        allow_calls(&window);
    }
    set_app_identity(&window, id, title);
    Ok(())
}

/// The version history of a file in the Ondura folder (Explorer context
/// menu): a small window of Ondura Drive.
pub fn open_drive_versions(app: &AppHandle, path: &str) -> tauri::Result<()> {
    open_drive_tool(app, "versions", path, &ondura_i18n::tr!("Versionsverlauf"))
}

/// "Share" of a file in the Ondura folder (Explorer context menu): links
/// with view or edit rights, expiry and password.
pub fn open_drive_share(app: &AppHandle, path: &str) -> tauri::Result<()> {
    open_drive_tool(app, "share", path, &ondura_i18n::tr!("Freigeben"))
}

/// The recycle bin of the drive (panel menu).
pub fn open_drive_trash(app: &AppHandle, account: &str) -> tauri::Result<()> {
    open_drive_tool(app, "trash", account, &ondura_i18n::tr!("Papierkorb"))
}

/// The settings of Ondura Drive, in a window of their own (the panel closes as soon as it loses the focus).
pub fn open_drive_settings(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("drive-settings") {
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus();
    }
    open_drive_tool(app, "settings", "", &ondura_i18n::tr!("Ondura Drive – Einstellungen"))
}

fn open_drive_tool(app: &AppHandle, kind: &str, path: &str, title: &str) -> tauri::Result<()> {
    let label = format!("drive-{kind}");
    if let Some(old) = app.get_webview_window(&label) {
        let _ = old.destroy();
    }
    let script = format!("window.__ONDURA_APP__ = \"drive\"; window.__ONDURA_DRIVE_TOOL__ = {{ kind: {}, path: {} }};", serde_json::to_string(kind).unwrap_or_default(), serde_json::to_string(path).unwrap_or_default());
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .initialization_script(script)
        .title(title);
    let size = match kind {
        "share" => (660.0, 620.0),
        "trash" => (760.0, 580.0),
        "settings" => (860.0, 640.0),
        _ => (520.0, 560.0),
    };
    let window = chrome(sized(app, window, size, (400.0, 360.0))).center().build()?;
    watch_zoom(&window);
    set_app_identity(&window, "drive", "Ondura Drive");
    window.set_focus()
}

/// Ondura Drive on Windows: a panel above the tray icon (no taskbar button, closes when something else is clicked). `near`: the
/// tray icon; otherwise the corner of the screen above the clock.
pub fn open_drive_panel(app: &AppHandle, near: Option<tauri::Rect>) -> tauri::Result<()> {
    use tauri::{PhysicalPosition, Position};
    let (w, h) = (380.0_f64, 600.0_f64);
    // A click on the tray icon while the panel is open closes it: the press
    // already hid it (a click outside), so the release must not open it again.
    #[cfg(windows)]
    if near.as_ref().is_some_and(panel::just_hidden) {
        return Ok(());
    }
    let window = match app.get_webview_window("drive") {
        Some(win) => win,
        None => {
            let script = format!("window.__ONDURA_APP__ = \"drive\"; window.__ONDURA_PANEL__ = {};", cfg!(windows));
            let win = chrome(WebviewWindowBuilder::new(app, "drive", WebviewUrl::App("index.html".into())))
                .initialization_script(script)
                .title(ondura_i18n::translate("Ondura Drive"))
                .inner_size(w, h)
                .resizable(false)
                .skip_taskbar(cfg!(windows))
                .always_on_top(cfg!(windows))
                .visible(false)
                .build()?;
            watch_zoom(&win);
            set_app_identity(&win, "drive", "Ondura Drive");
            #[cfg(windows)]
            panel::watch(win.clone());
            win
        }
    };
    let monitor = near
        .as_ref()
        .and_then(|r| {
            let p = r.position.to_physical::<f64>(1.0);
            app.monitor_from_point(p.x, p.y).ok().flatten()
        })
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let scale = m.scale_factor();
        let area = m.work_area();
        let (pw, ph) = (w * scale, h * scale);
        let (ax, ay, aw, ah) = (area.position.x as f64, area.position.y as f64, area.size.width as f64, area.size.height as f64);
        let margin = 12.0 * scale;
        let (x, y) = match &near {
            Some(r) => {
                let p = r.position.to_physical::<f64>(1.0);
                let sz = r.size.to_physical::<f64>(1.0);
                let x = (p.x + sz.width / 2.0 - pw / 2.0).clamp(ax + margin, ax + aw - pw - margin);
                // Taskbar at the bottom (usual) or at the top.
                let y = if p.y > ay + ah / 2.0 { ay + ah - ph - margin } else { ay + margin };
                (x, y)
            }
            None => (ax + aw - pw - margin, ay + ah - ph - margin),
        };
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(x as i32, y as i32)));
    }
    #[cfg(windows)]
    panel::shown();
    window.show()?;
    window.unminimize()?;
    window.set_focus()
}

/// Closing the Drive panel on Windows. Focus events alone were not enough:
/// the panel often never became the foreground window (a click on the
/// desktop or the taskbar then sent no blur and it stayed open), and right
/// after the first show the new WebView2 and the taskbar took the focus once.
/// A thread watches instead while the panel is visible: a mouse press outside
/// it, or another program in the foreground after the panel had it, hides it.
#[cfg(windows)]
mod panel {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId};

    /// Right after showing, losing the foreground is the shell, not the user.
    const GRACE: Duration = Duration::from_millis(700);
    /// A tray click this soon after the panel was hidden by a press on the
    /// tray icon itself closes it.
    const TOGGLE: Duration = Duration::from_millis(600);

    struct State {
        shown: Option<Instant>,
        /// Counts the shows, so the watcher notices a show it slept through.
        generation: u64,
        /// When and where (cursor, physical pixels) a press outside hid the panel.
        hidden: Option<(Instant, POINT)>,
    }
    static STATE: Mutex<State> = Mutex::new(State { shown: None, generation: 0, hidden: None });

    pub fn shown() {
        if let Ok(mut s) = STATE.lock() {
            s.shown = Some(Instant::now());
            s.generation += 1;
            s.hidden = None;
        }
    }

    /// The panel was hidden just now by the press of this very click on the
    /// tray icon (`icon`): the release must not open it again. Only that one
    /// release is held back (the mark is used up), and a press anywhere else
    /// does not count, so the next click on the icon opens the panel even
    /// while it is still fading out.
    pub fn just_hidden(icon: &tauri::Rect) -> bool {
        let Some((at, p)) = STATE.lock().ok().and_then(|mut s| s.hidden.take()) else { return false };
        let pos = icon.position.to_physical::<f64>(1.0);
        let size = icon.size.to_physical::<f64>(1.0);
        let (x, y) = (f64::from(p.x), f64::from(p.y));
        at.elapsed() < TOGGLE && x >= pos.x - 2.0 && y >= pos.y - 2.0 && x <= pos.x + size.width + 2.0 && y <= pos.y + size.height + 2.0
    }

    fn hide(win: &tauri::WebviewWindow, press: Option<POINT>) {
        let _ = win.hide();
        if let Ok(mut s) = STATE.lock() {
            s.shown = None;
            s.hidden = press.map(|p| (Instant::now(), p));
        }
    }

    fn foreground_is_ours() -> bool {
        let mut pid = 0u32;
        // SAFETY: plain Win32 calls; a null window gives pid 0.
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
        pid == std::process::id()
    }

    /// A mouse button went down since the last look (bit 0) or is held (bit 15).
    fn pressed() -> bool {
        // SAFETY: GetAsyncKeyState only reads the key state.
        [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON].iter().any(|&k| unsafe { GetAsyncKeyState(k as i32) } as u16 & 0x8001 != 0)
    }

    /// The cursor when it is outside the panel.
    fn cursor_outside(win: &tauri::WebviewWindow) -> Option<POINT> {
        let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else { return None };
        let mut p = POINT { x: 0, y: 0 };
        // SAFETY: writes the cursor position into p.
        if unsafe { GetCursorPos(&mut p) } == 0 {
            return None;
        }
        let inside = p.x >= pos.x && p.y >= pos.y && p.x < pos.x + size.width as i32 && p.y < pos.y + size.height as i32;
        (!inside).then_some(p)
    }

    pub fn watch(win: tauri::WebviewWindow) {
        std::thread::spawn(move || {
            let mut had_focus = false;
            let mut seen = 0u64;
            loop {
                let (shown, generation) = STATE.lock().map(|s| (s.shown, s.generation)).unwrap_or((None, 0));
                let Some(shown) = shown else {
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                };
                std::thread::sleep(Duration::from_millis(30));
                match win.is_visible() {
                    Err(_) => break, // the window is gone
                    Ok(false) if shown.elapsed() > GRACE => {
                        // Hidden some other way.
                        if let Ok(mut s) = STATE.lock() {
                            s.shown = None;
                        }
                        continue;
                    }
                    Ok(false) => continue,
                    Ok(true) => {}
                }
                if seen != generation {
                    // Shown just now: forget presses from before (the tray click).
                    seen = generation;
                    had_focus = false;
                    let _ = pressed();
                    continue;
                }
                let ours = foreground_is_ours();
                if let Some(p) = pressed().then(|| cursor_outside(&win)).flatten() {
                    hide(&win, Some(p));
                } else if ours {
                    had_focus = true;
                } else if shown.elapsed() < GRACE {
                    let _ = win.set_focus();
                } else if had_focus {
                    hide(&win, None);
                }
            }
        });
    }
}

/// Window size (logical pixels) that fits the screen the pointer is on. A
/// window larger than the work area (a laptop with 150 % scaling has about
/// 1280 × 690) would reach under the taskbar, out of sight: the caret goes
/// out of view while typing and the status bar is hidden. Such windows open
/// maximized.
fn sized<'a>(app: &AppHandle, builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, (width, height): (f64, f64), (min_w, min_h): (f64, f64)) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let monitor = app.cursor_position().ok().and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten()).or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return builder.inner_size(width, height).min_inner_size(min_w, min_h) };
    let scale = m.scale_factor().max(0.1);
    let area = m.work_area().size;
    let (aw, ah) = (f64::from(area.width) / scale, f64::from(area.height) / scale);
    let (w, h, maximize) = fit((width, height), (aw, ah));
    builder.inner_size(w, h).min_inner_size(min_w.min(aw), min_h.min(ah)).maximized(maximize)
}

/// `(width, height, maximize)` for a window of `want` on a work area of `area`.
fn fit(want: (f64, f64), area: (f64, f64)) -> (f64, f64, bool) {
    if want.0 <= area.0 * 0.95 && want.1 <= area.1 * 0.95 {
        return (want.0, want.1, false);
    }
    (want.0.min(area.0 * 0.92), want.1.min(area.1 * 0.92), true)
}

/// Ondura Meet uses the camera and microphone (WebRTC). WebView2 asks the
/// user itself; WebKitGTK has both turned off and denies by default, so on
/// Linux they are turned on and the page's requests are allowed (the
/// system still shows that the camera is in use).
fn allow_calls(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        let _ = window.with_webview(|pw| {
            use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
            let wv = pw.inner();
            if let Some(settings) = WebViewExt::settings(&wv) {
                settings.set_enable_media_stream(true);
                settings.set_enable_webrtc(true);
            }
            wv.connect_permission_request(|_, req| {
                use gtk::glib::prelude::Cast;
                if req.clone().downcast::<webkit2gtk::UserMediaPermissionRequest>().is_ok() {
                    req.allow();
                    return true;
                }
                false
            });
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Window frame: the frontend draws its own title bar
/// (src/shell/SuiteHeader.tsx). On macOS the system's traffic lights stay,
/// drawn over that title bar.
fn chrome<'a>(builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // The apps use HTML drag and drop (mail onto folders, cards, slides,
    // files into the window); Tauri's own handler would swallow it on
    // Windows.
    let builder = builder.disable_drag_drop_handler();
    // A page never opens a window itself. A link that asks for one (in a
    // message, on systems with WebKit) goes to the browser.
    let builder = builder.on_new_window(|url, _| {
        // Windows of the app itself are opened by commands only.
        if crate::commands::opens_outside(url.as_str()) && !crate::stays_in_app(&url) {
            let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
        }
        tauri::webview::NewWindowResponse::Deny
    });
    // Windows: WebView2 hands Ctrl + mouse wheel to the page only while its
    // own zoom is switched on. The page stops that zoom and zooms the
    // document of the editor instead (src/shell/wheelZoom.ts); what gets
    // through anyway is turned back in `watch_zoom`.
    #[cfg(windows)]
    let builder = builder.zoom_hotkeys_enabled(true);
    #[cfg(target_os = "macos")]
    return builder.decorations(true).title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
    #[cfg(not(target_os = "macos"))]
    builder.decorations(false).shadow(true)
}

/// Windows webview setup: touchpad gestures (below) and the paths of files
/// dropped from the file manager. The web page
/// only gets their content; it hands the `File` objects to the host with
/// `chrome.webview.postMessageWithAdditionalObjects({ ondura: "drop", id }, files)`
/// and gets the paths back as event `ondura-dropped-paths` (see
/// src/shell/fileDrop.tsx). Linux and macOS give the page `file://` URIs.
#[cfg(windows)]
fn watch_dropped_files(window: &tauri::WebviewWindow) {
    let handle = window.app_handle().clone();
    let label = window.label().to_string();
    let result = window.with_webview(move |pw| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2Settings6, ICoreWebView2WebMessageReceivedEventArgs2};
        use webview2_com::{WebMessageReceivedEventHandler, take_pwstr};
        use windows::core::{Interface, PWSTR};
        // SAFETY: COM calls on the webview's own thread, where with_webview
        // runs and the handler is called.
        unsafe {
            let Ok(core) = pw.controller().CoreWebView2() else { return };
            // Touchpad gestures: a two-finger swipe would go back in the
            // history. A pinch arrives in the page as Ctrl + wheel, which the
            // apps handle themselves (src/shell/wheelZoom.ts).
            if let Ok(settings) = core.Settings() {
                if let Ok(s) = settings.cast::<ICoreWebView2Settings6>() {
                    let _ = s.SetIsSwipeNavigationEnabled(false);
                }
            }
            let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                // Tauri's own messages are strings; ours is a JSON object.
                let mut json = PWSTR::null();
                args.WebMessageAsJson(&mut json)?;
                let Ok(msg) = serde_json::from_str::<serde_json::Value>(&take_pwstr(json)) else { return Ok(()) };
                if msg["ondura"] != "drop" {
                    return Ok(());
                }
                let mut paths = Vec::new();
                if let Ok(objects) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().and_then(|a| a.AdditionalObjects()) {
                    let mut count = 0u32;
                    objects.Count(&mut count)?;
                    for i in 0..count {
                        if let Ok(file) = objects.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) {
                            let mut path = PWSTR::null();
                            if file.Path(&mut path).is_ok() {
                                paths.push(take_pwstr(path));
                            }
                        }
                    }
                }
                let _ = handle.emit_to(label.as_str(), "ondura-dropped-paths", serde_json::json!({ "id": msg["id"], "paths": paths }));
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(e) = core.add_WebMessageReceived(&handler, &mut token) {
                tracing::warn!(error = %e, "dropped files: no message handler");
            }
        }
    });
    if let Err(e) = result {
        tracing::warn!(error = %e, "dropped files: no webview");
    }
}

#[cfg(not(windows))]
fn watch_dropped_files(_window: &tauri::WebviewWindow) {}

/// Windows: the webview's own zoom (switched on in `chrome`, see there)
/// never zooms the window. Ctrl + plus, minus and 0 stay with the page (Text
/// uses them for sub- and superscript), and a Ctrl + wheel zoom the page did
/// not stop is turned back and sent to the page as event `ondura-zoom` with
/// its factor; the editor zooms its document by it.
#[cfg(windows)]
fn watch_zoom(window: &tauri::WebviewWindow) {
    let handle = window.app_handle().clone();
    let label = window.label().to_string();
    let result = window.with_webview(move |pw| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2AcceleratorKeyPressedEventArgs2, COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        };
        use webview2_com::{AcceleratorKeyPressedEventHandler, ZoomFactorChangedEventHandler};
        use windows::core::Interface;
        // Virtual keys of the browser's zoom shortcuts: 0, numpad 0, plus,
        // minus (main keyboard and numpad).
        const ZOOM_KEYS: [u32; 6] = [0x30, 0x60, 0xBB, 0xBD, 0x6B, 0x6D];
        let controller = pw.controller();
        // SAFETY: COM calls on the webview's own thread, where with_webview
        // runs and the handlers are called.
        unsafe {
            let keys = AcceleratorKeyPressedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                let mut key = 0u32;
                args.VirtualKey(&mut key)?;
                if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && ZOOM_KEYS.contains(&key) {
                    if let Ok(args) = args.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>() {
                        args.SetIsBrowserAcceleratorKeyEnabled(false)?;
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(e) = controller.add_AcceleratorKeyPressed(&keys, &mut token) {
                tracing::warn!(error = %e, "zoom: no key handler");
            }
            let zoom = ZoomFactorChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(controller) = sender else { return Ok(()) };
                let mut factor = 1.0f64;
                controller.ZoomFactor(&mut factor)?;
                if (factor - 1.0).abs() < 1e-3 {
                    return Ok(());
                }
                controller.SetZoomFactor(1.0)?;
                let _ = handle.emit_to(label.as_str(), "ondura-zoom", factor);
                Ok(())
            }));
            let mut token = 0i64;
            if let Err(e) = controller.add_ZoomFactorChanged(&zoom, &mut token) {
                tracing::warn!(error = %e, "zoom: no zoom handler");
            }
        }
    });
    if let Err(e) = result {
        tracing::warn!(error = %e, "zoom: no webview");
    }
}

#[cfg(not(windows))]
fn watch_zoom(_window: &tauri::WebviewWindow) {}

/// Opens files (dropped onto a window) each in its app; returns the names
/// of those no app opens.
pub fn open_files(app: &AppHandle, paths: &[String]) -> Vec<String> {
    let mut unknown = Vec::new();
    for path in paths {
        match app_for_file(path) {
            Some(id) => {
                if let Err(e) = open_document_window(app, id, Some(path)) {
                    tracing::warn!(error = %e, path, "could not open dropped file");
                }
            }
            None => unknown.push(std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone())),
        }
    }
    unknown
}

/// AppUserModelID of an app: Windows groups taskbar buttons by it (and by
/// the shortcuts, which carry the same id, windows/installer-hooks.nsh; in
/// the MSIX package, by the app's Start entry).
#[cfg(windows)]
pub fn app_user_model_id(app_id: &str) -> String {
    // Packaged: the id of the app's Start entry (windows of the calendar,
    // contacts, … belong to Ondura Mail's).
    if let Some(id) = crate::package::aumid(owner_of(app_id)) {
        return id;
    }
    if app_id == "home" { "de.mirranet.ondura".into() } else { format!("de.mirranet.ondura.{app_id}") }
}

/// Window icon of the app (the process icon is that of its program; on
/// macOS and in development all apps share one).
fn app_icon(app_id: &str) -> Option<tauri::image::Image<'static>> {
    let bytes: &[u8] = match app_id {
        "mail" => include_bytes!("../icons/apps/mail.png"),
        "text" => include_bytes!("../icons/apps/text.png"),
        "sheets" => include_bytes!("../icons/apps/sheets.png"),
        "slides" => include_bytes!("../icons/apps/slides.png"),
        "pdf" => include_bytes!("../icons/apps/pdf.png"),
        "notes" => include_bytes!("../icons/apps/notes.png"),
        "planner" => include_bytes!("../icons/apps/planner.png"),
        "diagram" => include_bytes!("../icons/apps/diagram.png"),
        "forms" => include_bytes!("../icons/apps/forms.png"),
        "meet" => include_bytes!("../icons/apps/meet.png"),
        "drive" => include_bytes!("../icons/apps/drive.png"),
        "sites" => include_bytes!("../icons/apps/sites.png"),
        "archive" => include_bytes!("../icons/apps/archive.png"),
        _ => return None,
    };
    tauri::image::Image::from_bytes(bytes).ok()
}

fn set_app_identity(window: &tauri::WebviewWindow, app_id: &str, title: &str) {
    if let Some(icon) = app_icon(app_id) {
        let _ = window.set_icon(icon);
    }
    #[cfg(windows)]
    set_taskbar_identity(window, app_id, title);
    #[cfg(not(windows))]
    let _ = title;
}

/// Sets the AppUserModelID and what "pin to taskbar" starts for a window.
#[cfg(windows)]
fn set_taskbar_identity(window: &tauri::WebviewWindow, app_id: &str, title: &str) {
    use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchCommand, PKEY_AppUserModel_RelaunchDisplayNameResource, PKEY_AppUserModel_RelaunchIconResource};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
    let Ok(hwnd) = window.hwnd() else { return };
    let Ok(exe) = std::env::current_exe() else { return };
    let icon = exe.parent().map(|d| d.join("icons").join(format!("{app_id}.ico")));
    // Pinned buttons start the app's own program.
    let program = app_program(app_id).unwrap_or_else(|| exe.clone());
    // SAFETY: plain COM calls on a window handle that belongs to us.
    unsafe {
        let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(hwnd) else { return };
        let set = |key, value: &str| {
            let _ = store.SetValue(&key, &PROPVARIANT::from(value));
        };
        // Packaged apps are pinned through their Start entry instead.
        if app_id != "home" && !crate::package::is_packaged() {
            set(PKEY_AppUserModel_RelaunchCommand, &format!("\"{}\" --app {app_id}", program.display()));
            set(PKEY_AppUserModel_RelaunchDisplayNameResource, &ondura_i18n::translate(title));
            if let Some(icon) = icon.filter(|p| p.exists()) {
                set(PKEY_AppUserModel_RelaunchIconResource, &format!("{},0", icon.display()));
            }
        }
        set(PKEY_AppUserModel_ID, &app_user_model_id(app_id));
        let _ = store.Commit();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_fit_the_screen() {
        // 1920 × 1080 at 100 %: fits.
        assert_eq!(super::fit((1440.0, 900.0), (1920.0, 1040.0)), (1440.0, 900.0, false));
        // The same laptop at 150 %: maximized, and smaller when restored.
        let (w, h, max) = super::fit((1440.0, 900.0), (1280.0, 693.0));
        assert!(max && w < 1280.0 && h < 693.0);
    }

    use super::app_from_args;

    #[test]
    fn parses_installer_components() {
        use super::parse_components;
        let all: Vec<_> = super::APPS.iter().map(|(id, _)| *id).collect();
        assert_eq!(parse_components("[Apps]\r\nmail=1\r\noffice=0\r\n"), vec!["home", "mail", "forms", "meet", "drive", "sites", "archive"]);
        assert_eq!(parse_components("[Apps]\nmail=1\noffice=0\nserver=0\n"), vec!["home", "mail"]);
        assert_eq!(parse_components("[Apps]\nmail=0\noffice=1\nserver=0\n"), vec!["home", "text", "sheets", "slides", "pdf", "notes", "planner", "diagram"]);
        assert_eq!(parse_components("[Apps]\nmail=0\noffice=0\nserver=1\n"), vec!["home", "forms", "meet", "drive", "sites", "archive"]);
        assert_eq!(parse_components("mail=0\noffice=0\nserver=0"), all);
        assert_eq!(parse_components("[Apps]\nmail=0\noffice=1\n"), all.iter().copied().filter(|id| *id != "mail").collect::<Vec<_>>());
        assert_eq!(parse_components(""), all);
        // Standalone Store packages.
        assert_eq!(parse_components("[Apps]\napps=pdf\n"), vec!["pdf"]);
        assert_eq!(parse_components("[Apps]\napps=Mail\n"), vec!["mail"]);
        assert_eq!(parse_components("[Apps]\napps=home,nonsense\n"), all);
        // Ondura Office: the start page and the office apps.
        assert_eq!(parse_components("[Apps]\napps=text,sheets,home,pdf\n"), vec!["home", "text", "sheets", "pdf"]);
    }

    #[test]
    fn program_name_decides_without_arguments() {
        use super::resolve_launch;
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(resolve_launch(&v(&["./ondura-text"])).app, "text");
        assert_eq!(resolve_launch(&v(&[r"C:\Program Files\Ondura\ONDURA-MAIL.exe"])).app, "mail");
        assert_eq!(resolve_launch(&v(&["ondura-text", "--app", "sheets"])).app, "sheets");
        assert_eq!(resolve_launch(&v(&["ondura-text", "/x/a.pdf"])).app, "pdf");
        assert_eq!(resolve_launch(&v(&["ondura"])).app, "home");
    }

    #[test]
    fn programs_and_owners() {
        use super::{app_of_program, owner_of, program_name};
        assert_eq!(app_of_program("ondura"), Some("home"));
        assert_eq!(app_of_program("ondura-text"), Some("text"));
        assert_eq!(app_of_program("ondura-calendar"), None);
        assert_eq!(app_of_program("ondura-update-1"), None);
        assert_eq!(program_name("home"), "ondura");
        assert_eq!(program_name("sheets"), "ondura-sheets");
        if super::per_app() {
            assert_eq!(owner_of("calendar"), "mail");
            assert_eq!(owner_of("message"), "mail");
            assert_eq!(owner_of("text"), "text");
            assert_eq!(owner_of("nonsense"), "home");
        }
    }

    #[test]
    fn parses_app_argument() {
        assert_eq!(app_from_args(&["ondura", "--app", "mail"]), "mail");
        assert_eq!(app_from_args(&["ondura", "--app=calendar"]), "calendar");
        assert_eq!(app_from_args(&["ondura"]), "home");
    }

    #[test]
    fn document_arguments_pick_the_app() {
        use super::{Launch, launch_from_args};
        assert_eq!(launch_from_args(&["ondura", r"C:\Docs\Brief.DOCX"]), Launch { app: "text".into(), file: Some(r"C:\Docs\Brief.DOCX".into()), mailto: None, new_doc: false, explicit: true });
        assert_eq!(launch_from_args(&["ondura", "/home/n/zahlen.xlsx"]).app, "sheets");
        assert_eq!(launch_from_args(&["ondura", "/home/n/brief.odt"]).app, "text");
        assert_eq!(launch_from_args(&["ondura", "/home/n/zahlen.ods"]).app, "sheets");
        assert_eq!(launch_from_args(&["ondura", "/home/n/vortrag.odp"]).app, "slides");
        assert_eq!(launch_from_args(&["ondura", r"C:\Scans\Vertrag.PDF"]).app, "pdf");
        assert_eq!(launch_from_args(&["ondura", "/home/a/Netz.drawio"]).app, "diagram");
        assert_eq!(launch_from_args(&["ondura", "Umfrage.ondform"]).app, "forms");
        assert_eq!(launch_from_args(&["ondura", "--app", "mail"]), Launch { app: "mail".into(), file: None, mailto: None, new_doc: false, explicit: true });
        assert!(!launch_from_args(&["ondura-text"]).explicit);
        assert!(launch_from_args(&["ondura-text", "--app", "text", "--new"]).new_doc);
        let l = launch_from_args(&["ondura", "--mailto", "MAILTO:a@x.de?subject=Hi"]);
        assert_eq!((l.app.as_str(), l.mailto.as_deref()), ("mail", Some("MAILTO:a@x.de?subject=Hi")));
        // What belongs to an option isn't a document: a file of the drive to
        // share, and names other people chose.
        for name in [r"C:\Users\n\Ondura\Brief.docx", r"\\server\x\Budget.xlsx", "mailto:a@x.de?subject=Hi", "--new"] {
            for args in [vec!["ondura-drive", "--app", "drive", "--share", name], vec!["ondura", "--app", "drive", "--sync-library", "7", "--account", "n@x.de", "--name", name], vec!["ondura", "--app", "drive", "--versions", name]] {
                let l = launch_from_args(&args);
                assert_eq!((l.app.as_str(), l.file, l.mailto), ("drive", None, None), "{args:?}");
            }
            let joined = format!("--name={name}");
            let l = launch_from_args(&["ondura", "--app", "drive", "--add-shortcut", "7", &joined]);
            assert_eq!((l.app.as_str(), l.file, l.mailto, l.new_doc), ("drive", None, None, false));
        }
        // An umlaut where "mailto:" would end.
        assert_eq!(launch_from_args(&["ondura", r"D:\abcÄnderung.docx"]).file.as_deref(), Some(r"D:\abcÄnderung.docx"));
        assert_eq!(launch_from_args(&["ondura", "/home/übung.pdf"]).app, "pdf");
    }
}
