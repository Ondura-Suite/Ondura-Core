//! Ondura Meet in the background: while an Ondura account is signed in,
//! the Meet process keeps running without a window (like Ondura Mail in the
//! tray), so new messages arrive as system notifications, calls in a
//! window of their own in the corner of the screen (call_popup.rs, ringing
//! with the ring tone, see call_sound.rs) and the
//! others see one's presence (available, busy, away, offline).
//!
//! The process watches the primary Ondura account's server with the same
//! long polls as the Meet window (`/chat/wait`, `/call/wait?watch=1`, the
//! latter without counting as being in a call) and reports presence every
//! minute (`POST /presence`, idle after five minutes without input on the
//! computer). Its tray icon shows one's status and picks another.
//!
//! It starts at sign-in to the computer (`--background`, a login item like
//! Ondura Drive's) and from the other apps when an Ondura account is signed
//! in. The setting `meet.background` ("false") turns it off; the tray's
//! "Quit" ends it until the next start.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;
use tracing::{info, warn};

use crate::ondura_account::{self, OnduraAccount, Request};

type CmdResult<T> = Result<T, String>;

const SETTING: &str = "meet.background";
const TRAY_ID: &str = "ondura-meet";
/// Idle this long (no keyboard or mouse input): away.
const IDLE_AFTER: Duration = Duration::from_secs(5 * 60);
/// How often presence is reported (the server counts 150 s without a report as offline).
const BEAT: Duration = Duration::from_secs(60);
/// The statuses one can choose (`auto` follows the activity).
pub const CHOICES: [&str; 6] = ["auto", "busy", "dnd", "brb", "away", "offline"];

#[derive(Default)]
struct Shown {
    /// Shown status: online, busy, away, offline; empty when unknown.
    status: String,
    /// Chosen status: auto, busy, away, offline.
    choice: String,
    /// Unread messages in all conversations.
    unread: i64,
    /// The server answers `/presence`.
    presence: bool,
}

/// The account's personal Meet settings (Meet > Settings > Notifications),
/// read from the server now and then.
#[derive(Clone, Copy)]
struct Prefs {
    messages: bool,
    previews: bool,
    mentions: bool,
    meeting_started: bool,
    sound: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { messages: true, previews: true, mentions: true, meeting_started: true, sound: true }
    }
}

static PREFS: std::sync::Mutex<(Option<std::time::Instant>, Prefs)> = std::sync::Mutex::new((None, Prefs { messages: true, previews: true, mentions: true, meeting_started: true, sound: true }));

fn prefs() -> Prefs {
    PREFS.lock().map(|p| p.1).unwrap_or_default()
}

/// Reads the settings again when they are older than two minutes.
async fn refresh_prefs(req: &Request<'_>) {
    let stale = PREFS.lock().map(|p| p.0.is_none_or(|t| t.elapsed() > Duration::from_secs(120))).unwrap_or(true);
    if !stale {
        return;
    }
    if let Ok(v) = req.json("GET", "/settings", "", None).await {
        let m = &v["meet"];
        let on = |k: &str| m[k].as_bool().unwrap_or(true);
        let p = Prefs { messages: on("messages"), previews: on("previews"), mentions: on("mentions"), meeting_started: on("meetingStarted"), sound: on("sound") };
        if let Ok(mut g) = PREFS.lock() {
            *g = (Some(std::time::Instant::now()), p);
        }
    }
}

fn shown() -> std::sync::MutexGuard<'static, Shown> {
    static S: Mutex<Shown> = Mutex::new(Shown { status: String::new(), choice: String::new(), unread: 0, presence: false });
    S.lock().unwrap_or_else(|e| e.into_inner())
}

fn wake() -> &'static Notify {
    static W: std::sync::OnceLock<Notify> = std::sync::OnceLock::new();
    W.get_or_init(Notify::new)
}

static STARTED: AtomicBool = AtomicBool::new(false);

/// The account Meet uses: the primary Ondura account.
pub(crate) fn primary() -> Option<OnduraAccount> {
    ondura_account::accounts().into_iter().next()
}

static STORE: std::sync::OnceLock<std::sync::Arc<ondura_mail_core::Store>> = std::sync::OnceLock::new();

/// Called once at startup with the shared settings store.
pub fn init(store: std::sync::Arc<ondura_mail_core::Store>) {
    let _ = STORE.set(store);
}

/// Whether the setting allows running in the background (default: yes).
pub fn enabled() -> bool {
    STORE.get().is_none_or(|s| s.setting(SETTING).ok().flatten().as_deref() != Some("false"))
}

/// Whether Ondura Meet should run in the background: installed, an Ondura
/// account signed in, not turned off.
pub fn should_run() -> bool {
    crate::windows::installed("meet") && primary().is_some() && enabled()
}

/// Whether this process is the one that runs Meet (`suite` on macOS).
pub fn is_meet_process() -> bool {
    matches!(crate::windows::process_app(), "meet" | "suite")
}

/// Whether this process stays alive without windows for Meet.
pub fn keeps_running() -> bool {
    is_meet_process() && should_run()
}

/// Starts the watchers and the tray icon (once, in the Meet process).
pub fn start(app: &AppHandle) {
    if !is_meet_process() || !crate::windows::installed("meet") || STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if crate::windows::process_app() == "meet"
        && let Err(e) = build_tray(app)
    {
        warn!(error = %e, "Meet tray icon unavailable");
    }
    sync_login_item();
    tauri::async_runtime::spawn(watch_chats(app.clone()));
    tauri::async_runtime::spawn(watch_calls(app.clone()));
    tauri::async_runtime::spawn(report_presence(app.clone()));
}

/// The accounts changed (sign-in, sign-out), told by another app: look again.
pub fn accounts_changed(app: &AppHandle) {
    if is_meet_process() {
        sync_login_item();
        wake().notify_waiters();
        refresh_tray(app);
    }
}

/// The list of Ondura accounts was saved (in any app): Ondura Meet looks
/// again, or is started in the background.
#[cfg_attr(test, allow(dead_code))]
pub fn accounts_saved() {
    if is_meet_process() {
        sync_login_item();
        wake().notify_waiters();
        return;
    }
    if !crate::windows::per_app() {
        return;
    }
    std::thread::spawn(|| {
        if !crate::instance::send("meet", &crate::instance::Message::AccountsChanged) {
            start_meet();
        }
    });
}

/// From another app: starts Ondura Meet in the background if it should run
/// and doesn't yet.
pub fn ensure_running() {
    if !crate::windows::per_app() || is_meet_process() || !should_run() {
        return;
    }
    std::thread::spawn(|| {
        if !crate::instance::running("meet") {
            start_meet();
        }
    });
}

fn start_meet() {
    if !should_run() {
        return;
    }
    let mut cmd = crate::windows::app_command("meet");
    cmd.arg("--background");
    match cmd.spawn() {
        Ok(_) => info!("started Ondura Meet in the background"),
        Err(e) => warn!(error = %e, "could not start Ondura Meet in the background"),
    }
}

/// The login item follows whether Meet should run.
fn sync_login_item() {
    // The Store package can't register itself to start at sign-in.
    #[cfg(windows)]
    if crate::package::is_packaged() {
        return;
    }
    if let Err(e) = crate::drive_sync::set_login_item("meet", "Ondura Meet", should_run()) {
        warn!(error = %e, "could not change Ondura Meet's start at sign-in");
    }
}

/// Without an account (or turned off) and without windows, the Meet
/// process ends.
fn end_if_unwanted(app: &AppHandle) {
    if crate::windows::process_app() == "meet" && !should_run() && app.webview_windows().is_empty() {
        info!("Ondura Meet: nothing to do in the background, quitting");
        crate::request_quit(app);
    }
}

/// The request for the primary account, if it can be made.
fn request_for(acc: &OnduraAccount) -> Option<(OnduraAccount, String)> {
    ondura_account::request(&acc.key).ok()
}

/// Waits for `d` or until the accounts change.
async fn pause(d: Duration) {
    let _ = tokio::time::timeout(d, wake().notified()).await;
}

/// Whether the Meet window is in front (then it shows what arrives itself).
/// The conversation open in the Meet window (0: none), told by the window.
static VIEWING: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// The Meet window says which conversation it shows (no sound for its
/// messages while the window is in front).
#[tauri::command]
pub fn meet_viewing(chat: Option<i64>) {
    VIEWING.store(chat.unwrap_or(0), Ordering::SeqCst);
}

fn meet_in_front(app: &AppHandle) -> bool {
    app.get_webview_window("meet").and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

fn notifications_on(app: &AppHandle) -> bool {
    app.try_state::<crate::state::AppState>().is_none_or(|s| s.settings().notifications)
}

// -------------------------------------------------------------- chats --

/// What the conversation list says about one conversation.
#[derive(Debug, Clone, PartialEq)]
struct ChatState {
    unread: i64,
    title: String,
    kind: String,
    last_author: String,
    last_user: i64,
    /// The address of whoever wrote the newest message (for the picture).
    last_email: String,
    last_text: String,
    /// Muted by the account: no notifications.
    muted: bool,
    /// Notifications only when the account is @mentioned (Teams: "Only @mentions").
    mentions_only: bool,
    /// The newest message as sent (formatted text keeps its mentions).
    last_raw: String,
    /// The newest message is urgent (it gets through "Do not disturb").
    urgent: bool,
}

fn chat_states(v: &Value) -> HashMap<i64, ChatState> {
    let me = v["me"].as_i64().unwrap_or(0);
    let mut out = HashMap::new();
    for c in v["chats"].as_array().into_iter().flatten() {
        let Some(id) = c["id"].as_i64() else { continue };
        let kind = c["kind"].as_str().unwrap_or("direct").to_string();
        let last = &c["last"];
        let text = match last["body"].as_str().unwrap_or("") {
            "" => last["file"]["name"].as_str().unwrap_or("").to_string(),
            b if last["fmt"].as_bool().unwrap_or(false) => md_plain(b),
            b => b.to_string(),
        };
        // Mentions are looked for in the formatted text (`@[Name](address)`).
        let raw = last["body"].as_str().unwrap_or("").to_string();
        out.insert(
            id,
            ChatState {
                unread: c["unread"].as_i64().unwrap_or(0),
                title: chat_title(c, me, &kind),
                kind,
                urgent: last["importance"].as_i64() == Some(2),
                last_author: last["author"].as_str().unwrap_or("").to_string(),
                last_user: last["userId"].as_i64().unwrap_or(0),
                last_email: c["members"].as_array().into_iter().flatten().find(|m| m["userId"].as_i64().is_some_and(|u| u != 0 && Some(u) == last["userId"].as_i64())).and_then(|m| m["email"].as_str()).unwrap_or("").to_string(),
                last_text: text,
                muted: c["muted"].as_bool().unwrap_or(false),
                mentions_only: c["notify"].as_i64() == Some(1),
                last_raw: raw,
            },
        );
    }
    out
}

/// Title of a conversation as the signed-in person sees it (like the Meet window).
fn chat_title(c: &Value, me: i64, kind: &str) -> String {
    let name = c["name"].as_str().unwrap_or("");
    if kind != "direct" && !name.is_empty() {
        return name.to_string();
    }
    let others: Vec<&Value> = c["members"].as_array().map(|m| m.iter().filter(|x| x["userId"].as_i64() != Some(me)).collect()).unwrap_or_default();
    let label = |m: &Value| m["name"].as_str().filter(|n| !n.is_empty()).or(m["email"].as_str()).unwrap_or("").to_string();
    if kind == "direct" {
        return others.first().map(|m| label(m)).unwrap_or_default();
    }
    others.iter().map(|m| label(m).split(' ').next().unwrap_or("").to_string()).collect::<Vec<_>>().join(", ")
}

/// Formatted message text (Meet's small Markdown) as plain text for a notice,
/// which shows only its beginning.
fn md_plain(md: &str) -> String {
    let start: String = md.chars().take(2000).collect();
    let mut out = String::with_capacity(start.len());
    let mut rest = start.as_str();
    // `[text](target)` and `@[Name](address)` keep their text.
    while let Some(i) = rest.find('[') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        match after.find("](").and_then(|j| after[j + 2..].find(')').map(|k| (j, j + 2 + k))) {
            Some((j, end)) if !after[..j].contains('\n') => {
                out.push_str(&after[..j]);
                rest = &after[end + 1..];
            }
            _ => {
                out.push('[');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    let mut t = out.replace("**", "").replace("__", "").replace("~~", "").replace('`', "");
    t = t.lines().map(|l| l.trim_start_matches(['#', '>']).trim_start()).collect::<Vec<_>>().join("\n");
    t.replace("\\", "")
}

/// Whether a message mentions the account (`@first name`, `@local part`,
/// `@address`, or in formatted text `@[Name](address)` and `@[…](everyone)`).
fn mentions(text: &str, acc: &OnduraAccount) -> bool {
    let t = text.to_lowercase();
    if t.contains("](everyone)") || (!acc.email.is_empty() && t.contains(&format!("]({})", acc.email.to_lowercase()))) {
        return true;
    }
    let first = acc.name.split_whitespace().next().unwrap_or("").to_lowercase();
    let email = acc.email.to_lowercase();
    let local = email.split('@').next().unwrap_or("").to_string();
    [first, local, email].iter().filter(|w| !w.is_empty()).any(|w| t.contains(&format!("@{w}")))
}

/// Notices for what is new between two lists: a conversation with more
/// unread messages whose newest is from someone else (channels only when
/// it mentions the account).
fn news(before: &HashMap<i64, ChatState>, after: &HashMap<i64, ChatState>, me: i64, acc: &OnduraAccount, dnd: bool) -> Vec<crate::meet_notice::Notice> {
    let mut out = Vec::new();
    let mut ids: Vec<&i64> = after.keys().collect();
    ids.sort();
    for id in ids {
        let c = &after[id];
        let old = before.get(id).map(|o| o.unread).unwrap_or(0);
        if c.unread <= old || c.last_user == me || c.last_user == 0 || c.muted {
            continue;
        }
        // "Do not disturb": only urgent messages come through, like Teams.
        if dnd && !c.urgent {
            continue;
        }
        let p = prefs();
        let mentioned = p.mentions && (mentions(&c.last_raw, acc) || mentions(&c.last_text, acc));
        // Channels, "only @mentions" chats and message notices turned off
        // (Meet > Settings): only mentions and urgent messages.
        if (c.kind == "channel" || c.mentions_only || !p.messages) && !mentioned && !c.urgent {
            continue;
        }
        let title = if c.kind == "direct" { "" } else { c.title.as_str() };
        let text: String = if p.previews { c.last_text.chars().take(300).collect() } else { "…".into() };
        out.push(crate::meet_notice::Notice::message(*id, &c.last_author, &c.last_email, title, &text));
    }
    out
}

async fn watch_chats(app: AppHandle) {
    let mut known: Option<(String, HashMap<i64, ChatState>)> = None;
    let mut seq: i64 = -1;
    loop {
        let Some(acc) = primary() else {
            known = None;
            set_unread(&app, 0);
            pause(Duration::from_secs(60)).await;
            continue;
        };
        let Some((a, pw)) = request_for(&acc) else {
            pause(Duration::from_secs(60)).await;
            continue;
        };
        let req = Request { account: &a, password: pw };
        if known.as_ref().is_none_or(|(k, _)| *k != a.key) {
            match req.json("GET", "/chats", "", None).await {
                Ok(v) => {
                    seq = v["seq"].as_i64().unwrap_or(-1);
                    set_unread(&app, v["unread"].as_i64().unwrap_or(0));
                    known = Some((a.key.clone(), chat_states(&v)));
                }
                Err(e) => {
                    warn!(error = %e, "Meet: conversations unavailable");
                    pause(Duration::from_secs(30)).await;
                }
            }
            continue;
        }
        match req.json("GET", "/chat/wait", &format!("seq={seq}"), None).await {
            Ok(v) => {
                let new_seq = v["seq"].as_i64().unwrap_or(seq);
                if new_seq == seq {
                    continue;
                }
                seq = new_seq;
                let Ok(list) = req.json("GET", "/chats", "", None).await else { continue };
                refresh_prefs(&req).await;
                let after = chat_states(&list);
                let me = list["me"].as_i64().unwrap_or(a.user_id);
                set_unread(&app, list["unread"].as_i64().unwrap_or(0));
                if let Some((_, before)) = &known
                    && notifications_on(&app)
                {
                    let dnd = shown().choice == "dnd";
                    let front = meet_in_front(&app);
                    let viewing = VIEWING.load(Ordering::SeqCst);
                    let mut sound = false;
                    for n in news(before, &after, me, &a, dnd) {
                        // The Meet window in front shows the message itself: no
                        // notice, and no sound for the conversation open there.
                        if front {
                            sound |= n.chat != viewing;
                            continue;
                        }
                        sound = true;
                        // In the corner of the screen; the system's notification if that fails.
                        let (title, body) = (if n.title.is_empty() { n.name.clone() } else { format!("{} · {}", n.name, n.title) }, n.text.clone());
                        if let Err(e) = crate::meet_notice::show(&app, n) {
                            warn!(error = %e, "Meet: notice window unavailable");
                            crate::notify::show(&app, &title, &body, crate::notify::Target::App("meet"));
                        }
                    }
                    // A short sound with it (Meet > Settings > Notifications > Sound).
                    if sound && prefs().sound {
                        crate::call_sound::message(&app);
                    }
                }
                known = Some((a.key.clone(), after));
            }
            Err(_) => {
                // The server is away or the account changed: start over.
                known = None;
                pause(Duration::from_secs(20)).await;
            }
        }
    }
}

// -------------------------------------------------------------- calls --

async fn watch_calls(app: AppHandle) {
    let mut key = String::new();
    let mut seq: i64 = -1;
    loop {
        let Some((a, pw)) = primary().and_then(|acc| request_for(&acc)) else {
            key.clear();
            pause(Duration::from_secs(60)).await;
            continue;
        };
        let req = Request { account: &a, password: pw };
        // First the counter (calls ringing already are left to the window).
        if key != a.key {
            match req.json("GET", "/call/wait", "after=-1&watch=1", None).await {
                Ok(v) => {
                    seq = v["seq"].as_i64().unwrap_or(0);
                    key = a.key.clone();
                }
                Err(_) => pause(Duration::from_secs(30)).await,
            }
            continue;
        }
        match req.json("GET", "/call/wait", &format!("after={seq}&watch=1"), None).await {
            Ok(v) => {
                seq = v["seq"].as_i64().unwrap_or(seq);
                for s in v["signals"].as_array().into_iter().flatten() {
                    let call = s["call"].as_i64().unwrap_or(0);
                    if s["kind"] == "ring-end" || s["kind"] == "ended" {
                        crate::call_sound::stop(call);
                        crate::call_popup::hide(&app, call);
                    }
                    if s["kind"] == "ended" {
                        crate::meet_notice::meeting_ended(&app, call);
                    }
                    // A meeting started (or a call in a channel or large group):
                    // a notice with "Join", unless the Meet window is in front.
                    if s["kind"] == "started" {
                        refresh_prefs(&req).await;
                        if notifications_on(&app) && prefs().meeting_started && !meet_in_front(&app) {
                            let n = crate::meet_notice::Notice::started(s);
                            if let Err(e) = crate::meet_notice::show(&app, n) {
                                warn!(error = %e, "Meet: notice window unavailable");
                            }
                        }
                        continue;
                    }
                    if s["kind"] != "ring" {
                        continue;
                    }
                    // Without a Meet window it rings here (a window rings itself).
                    // "Do not disturb": the call shows, but nothing rings.
                    refresh_prefs(&req).await;
                    if app.get_webview_window("meet").is_none() && shown().choice != "dnd" && prefs().sound {
                        crate::call_sound::ring(&app, call);
                    }
                    // The Meet window in front shows the call itself.
                    if meet_in_front(&app) {
                        continue;
                    }
                    // Otherwise the call window in the corner of the screen.
                    let mut ring = crate::call_popup::Ring::from_signal(s);
                    crate::call_popup::complete(&req, &mut ring, s["from"].as_i64().unwrap_or(0)).await;
                    if let Err(e) = crate::call_popup::show(&app, ring.clone()) {
                        warn!(error = %e, "Meet: call window unavailable");
                        if notifications_on(&app) {
                            let what = if ring.video { ondura_i18n::tr!("Videoanruf") } else { ondura_i18n::tr!("Anruf") };
                            crate::notify::show(&app, if ring.name.is_empty() { &what } else { &ring.name }, &what, crate::notify::Target::App("meet"));
                        }
                    }
                }
            }
            Err(_) => {
                key.clear();
                pause(Duration::from_secs(20)).await;
            }
        }
    }
}

// ----------------------------------------------------------- presence --

/// Seconds since the last keyboard or mouse input on the computer, if the
/// system tells.
fn idle_time() -> Option<Duration> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::GetTickCount;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // SAFETY: `info` is a valid LASTINPUTINFO with its size set.
        if unsafe { GetLastInputInfo(&mut info) } == 0 {
            return None;
        }
        // SAFETY: no arguments.
        let now = unsafe { GetTickCount() };
        return Some(Duration::from_millis(now.wrapping_sub(info.dwTime) as u64));
    }
    #[cfg(target_os = "macos")]
    {
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
        }
        // kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType
        // SAFETY: plain values, no pointers.
        let s = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
        return (s.is_finite() && s >= 0.0).then(|| Duration::from_secs_f64(s));
    }
    #[cfg(target_os = "linux")]
    {
        return linux_idle();
    }
    #[allow(unreachable_code)]
    None
}

/// GNOME (Mutter's idle monitor), else a locked screen (the freedesktop
/// screen saver) counts as idle.
#[cfg(target_os = "linux")]
fn linux_idle() -> Option<Duration> {
    let run = |args: &[&str]| -> Option<String> {
        let out = std::process::Command::new("gdbus").args(args).stderr(std::process::Stdio::null()).output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    };
    if let Some(s) = run(&["call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path", "/org/gnome/Mutter/IdleMonitor/Core", "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"]) {
        // "(uint64 12345,)"
        let ms: u64 = s.chars().filter(char::is_ascii_digit).collect::<String>().trim_start_matches("64").parse().ok()?;
        return Some(Duration::from_millis(ms));
    }
    let locked = run(&["call", "--session", "--dest", "org.freedesktop.ScreenSaver", "--object-path", "/org/freedesktop/ScreenSaver", "--method", "org.freedesktop.ScreenSaver.GetActive"])?;
    Some(if locked.contains("true") { IDLE_AFTER } else { Duration::ZERO })
}

/// Reports presence and updates the tray; returns the answer.
async fn beat(app: &AppHandle, body: Value) -> CmdResult<Value> {
    let acc = primary().ok_or_else(|| ondura_i18n::tr!("Das Ondura-Konto ist nicht mehr angemeldet."))?;
    let (a, pw) = ondura_account::request(&acc.key)?;
    let r = Request { account: &a, password: pw }.json("POST", "/presence", "", Some(&body)).await;
    match &r {
        Ok(v) => {
            {
                let mut s = shown();
                s.status = v["me"]["status"].as_str().unwrap_or("").to_string();
                s.choice = v["me"]["choice"].as_str().unwrap_or("auto").to_string();
                s.presence = true;
            }
            let _ = app.emit("meet-presence", &v["me"]);
        }
        Err(_) => {
            let mut s = shown();
            s.status.clear();
        }
    }
    refresh_tray(app);
    r
}

fn idle_now() -> bool {
    idle_time().is_some_and(|d| d >= IDLE_AFTER)
}

async fn report_presence(app: AppHandle) {
    // The first window of a normal start comes after this task begins.
    tokio::time::sleep(Duration::from_secs(10)).await;
    loop {
        end_if_unwanted(&app);
        if primary().is_none() {
            {
                let mut s = shown();
                s.status.clear();
                s.presence = false;
            }
            refresh_tray(&app);
            pause(Duration::from_secs(60)).await;
            continue;
        }
        let answer = beat(&app, json!({ "idle": idle_now() })).await;
        // An older server without presence: ask again now and then.
        let next = if answer.is_err() && !shown().presence { Duration::from_secs(600) } else { BEAT };
        pause(next).await;
    }
}

/// The own status (`{ status, choice }`) as last reported, for the window.
#[tauri::command]
pub fn meet_presence() -> Value {
    let s = shown();
    json!({ "status": s.status, "choice": s.choice, "supported": s.presence })
}

/// Chooses the own status (`auto`, `busy`, `dnd`, `brb`, `away`,
/// `offline`), optionally until a time (`until`, Unix seconds, 0 = no end),
/// and/or sets the status message (`note` = `{ text, until, show }`).
#[tauri::command]
pub async fn meet_set_presence(app: AppHandle, status: Option<String>, until: Option<i64>, note: Option<Value>) -> CmdResult<Value> {
    let mut body = json!({ "idle": idle_now() });
    if let Some(status) = status.filter(|s| !s.is_empty()) {
        if !CHOICES.contains(&status.as_str()) {
            return Err(format!("unknown status {status}"));
        }
        body["status"] = json!(status);
        body["until"] = json!(until.unwrap_or(0));
    }
    if let Some(note) = note {
        body["note"] = note;
    }
    let r = beat(&app, body).await?;
    Ok(r["me"].clone())
}

/// Runs Meet in the background or not (the setting); returns the new value.
#[tauri::command]
pub fn meet_set_background(app: AppHandle, on: bool) -> CmdResult<bool> {
    let store = STORE.get().ok_or("not ready")?;
    store.set_setting(SETTING, if on { "true" } else { "false" }).map_err(|e| e.to_string())?;
    sync_login_item();
    refresh_tray(&app);
    Ok(on)
}

/// Whether Meet runs in the background (the setting).
#[tauri::command]
pub fn meet_background() -> bool {
    enabled()
}

// --------------------------------------------------------------- tray --

fn set_unread(app: &AppHandle, n: i64) {
    let changed = {
        let mut s = shown();
        let c = s.unread != n;
        s.unread = n;
        c
    };
    if changed {
        refresh_tray(app);
    }
}

fn status_label(status: &str) -> String {
    use ondura_i18n::tr;
    match status {
        "online" => tr!("Verfügbar"),
        "busy" => tr!("Beschäftigt"),
        "dnd" => tr!("Nicht stören"),
        "brb" => tr!("Bin gleich zurück"),
        "away" => tr!("Abwesend"),
        "offline" => tr!("Offline"),
        _ => String::new(),
    }
}

/// The tray menu in the current language, with the chosen status ticked.
pub fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use ondura_i18n::tr;
    let (choice, presence) = {
        let s = shown();
        (s.choice.clone(), s.presence)
    };
    let open = MenuItem::with_id(app, "meet", tr!("Ondura Meet öffnen"), true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let item = |id: &str, label: String| CheckMenuItem::with_id(app, format!("presence:{id}"), label, presence, presence && (choice == id || (id == "auto" && choice.is_empty())), None::<&str>);
    let auto = item("auto", tr!("Verfügbar"))?;
    let busy = item("busy", tr!("Beschäftigt"))?;
    let dnd = item("dnd", tr!("Nicht stören"))?;
    let brb = item("brb", tr!("Bin gleich zurück"))?;
    let away = item("away", tr!("Als abwesend anzeigen"))?;
    let offline = item("offline", tr!("Als offline anzeigen"))?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let background = CheckMenuItem::with_id(app, "background", tr!("Im Hintergrund ausführen"), true, enabled(), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", tr!("Ondura Meet beenden"), true, None::<&str>)?;
    Menu::with_items(app, &[&open, &sep1, &auto, &busy, &dnd, &brb, &away, &offline, &sep2, &background, &quit])
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app)?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(ondura_i18n::translate("Ondura Meet"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => crate::request_quit(app),
            "background" => {
                let on = !enabled();
                let _ = meet_set_background(app.clone(), on);
            }
            id if id.starts_with("presence:") => {
                let status = id.trim_start_matches("presence:").to_string();
                let h = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = meet_set_presence(h.clone(), Some(status), None, None).await {
                        warn!(error = %e, "could not change the presence");
                        refresh_tray(&h);
                    }
                });
            }
            _ => {
                let _ = crate::windows::open_app_window(app, "meet");
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let _ = crate::windows::open_app_window(tray.app_handle(), "meet");
            }
        });
    if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/tray/meet.png")) {
        tray = tray.icon(icon);
    }
    tray.build(app)?;
    Ok(())
}

/// Icon, tooltip and menu of the tray show the status and unread messages.
pub fn refresh_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    let (status, unread) = {
        let s = shown();
        (s.status.clone(), s.unread)
    };
    let bytes: &[u8] = match status.as_str() {
        "online" => include_bytes!("../icons/tray/meet-online.png"),
        "busy" => include_bytes!("../icons/tray/meet-busy.png"),
        "dnd" => include_bytes!("../icons/tray/meet-dnd.png"),
        "brb" => include_bytes!("../icons/tray/meet-brb.png"),
        "away" => include_bytes!("../icons/tray/meet-away.png"),
        "offline" => include_bytes!("../icons/tray/meet-offline.png"),
        _ => include_bytes!("../icons/tray/meet.png"),
    };
    if let Ok(icon) = tauri::image::Image::from_bytes(bytes) {
        let _ = tray.set_icon(Some(icon));
    }
    let mut tip = ondura_i18n::translate("Ondura Meet").to_string();
    let label = status_label(&status);
    if !label.is_empty() {
        tip = format!("{tip} – {label}");
    }
    if unread > 0 {
        tip = format!("{tip} · {}", ondura_i18n::tr!("{0} ungelesen", unread));
    }
    let _ = tray.set_tooltip(Some(tip));
    if let Ok(menu) = tray_menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acc() -> OnduraAccount {
        OnduraAccount { key: "u-1".into(), server: "https://x".into(), email: "niklas@example.com".into(), name: "Niklas Linz".into(), user_id: 1, mail: true, cloud: true, collab: true }
    }

    fn list(unread: i64, from: i64, kind: &str, body: &str) -> Value {
        json!({ "me": 1, "chats": [{ "id": 7, "kind": kind, "name": if kind == "direct" { "" } else { "Team" }, "unread": unread,
            "members": [{ "userId": 1, "name": "Niklas Linz", "email": "niklas@example.com" }, { "userId": 2, "name": "Anna Berg", "email": "anna@example.com" }],
            "last": { "userId": from, "author": "Anna Berg", "body": body } }] })
    }

    #[test]
    fn new_messages_become_notices() {
        let a = acc();
        let before = chat_states(&list(0, 2, "direct", "Hallo"));
        let after = chat_states(&list(1, 2, "direct", "Hallo"));
        let n = news(&before, &after, 1, &a, false);
        assert_eq!((n.len(), n[0].chat, n[0].name.as_str(), n[0].email.as_str(), n[0].title.as_str(), n[0].text.as_str()), (1, 7, "Anna Berg", "anna@example.com", "", "Hallo"));
        // Nothing new, or my own message.
        assert!(news(&after, &after, 1, &a, false).is_empty());
        assert!(news(&before, &chat_states(&list(1, 1, "direct", "x")), 1, &a, false).is_empty());
        // Groups name the conversation.
        let g = news(&chat_states(&list(0, 2, "group", "")), &chat_states(&list(2, 2, "group", "Wer kommt?")), 1, &a, false);
        assert_eq!((g[0].name.as_str(), g[0].title.as_str()), ("Anna Berg", "Team"));
        // Channels only when mentioned.
        assert!(news(&HashMap::new(), &chat_states(&list(1, 2, "channel", "Neuigkeiten")), 1, &a, false).is_empty());
        assert_eq!(news(&HashMap::new(), &chat_states(&list(1, 2, "channel", "@niklas schau mal")), 1, &a, false).len(), 1);
        // Muted conversations stay quiet.
        let mut muted = list(1, 2, "direct", "Hallo");
        muted["chats"][0]["muted"] = json!(true);
        assert!(news(&before, &chat_states(&muted), 1, &a, false).is_empty());
        // "Only @mentions": quiet unless the account is mentioned.
        let mut only = list(1, 2, "group", "Wer kommt?");
        only["chats"][0]["notify"] = json!(1);
        assert!(news(&HashMap::new(), &chat_states(&only), 1, &a, false).is_empty());
        // "Do not disturb" lets only urgent messages through.
        let quiet = chat_states(&list(1, 2, "direct", "Hallo"));
        assert!(news(&HashMap::new(), &quiet, 1, &a, true).is_empty());
        let mut urgent = list(1, 2, "direct", "Server ist down");
        urgent["chats"][0]["last"]["importance"] = json!(2);
        assert_eq!(news(&HashMap::new(), &chat_states(&urgent), 1, &a, true).len(), 1);
        only["chats"][0]["last"]["body"] = json!("@[Niklas Linz](niklas@example.com) kommst du?");
        only["chats"][0]["last"]["fmt"] = json!(true);
        let n = news(&HashMap::new(), &chat_states(&only), 1, &a, false);
        assert_eq!(n.len(), 1);
    }

    #[test]
    fn titles_and_mentions() {
        let v = list(0, 2, "direct", "");
        assert_eq!(chat_title(&v["chats"][0], 1, "direct"), "Anna Berg");
        let mut g = list(0, 2, "group", "");
        g["chats"][0]["name"] = json!("");
        assert_eq!(chat_title(&g["chats"][0], 1, "group"), "Anna");
        assert!(mentions("Hi @Niklas!", &acc()));
        assert!(mentions("cc @niklas@example.com", &acc()));
        assert!(!mentions("Niklas", &acc()));
        assert!(mentions("Hallo @[Niklas Linz](niklas@example.com)", &acc()));
        assert!(mentions("@[Alle](everyone) bitte lesen", &acc()));
        assert_eq!(md_plain("**Hallo** @[Niklas](n@x.de), siehe [hier](https://x.de)"), "Hallo @Niklas, siehe hier");
    }
}
