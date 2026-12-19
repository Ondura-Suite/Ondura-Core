//! The ring tone of Meet while no Meet window is open (the window plays it
//! itself otherwise, see src/apps/meet/sounds.ts), and the short sound of a
//! new message (always from here, see meet_bg.rs). Same sound files as the
//! window, made by scripts/meet-sounds.py. Played with what the system
//! brings, so no audio library is needed: PlaySound on Windows, `afplay` on
//! macOS, `paplay` / `pw-play` / `aplay` on Linux.

use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

const RING: &[u8] = include_bytes!("../../src/apps/meet/sounds/ring.wav");
const MESSAGE: &[u8] = include_bytes!("../../src/apps/meet/sounds/message.wav");
/// Several messages close together sound once.
const MESSAGE_GAP: Duration = Duration::from_millis(1500);
/// Rings stop by themselves after this long, like on the server.
const LONGEST: Duration = Duration::from_secs(45);

/// The call ringing now and the switch that stops it.
static CURRENT: Mutex<Option<(i64, Arc<AtomicBool>)>> = Mutex::new(None);
/// When the message sound was played last.
static LAST_MESSAGE: Mutex<Option<Instant>> = Mutex::new(None);

/// Plays the message sound once, unless a call rings right now (the ring
/// says enough, and on Windows it would cut the ring off) or the sound was
/// played a moment ago.
pub fn message(app: &AppHandle) {
    if CURRENT.lock().unwrap().is_some() {
        return;
    }
    {
        let mut last = LAST_MESSAGE.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < MESSAGE_GAP) {
            return;
        }
        *last = Some(Instant::now());
    }
    let app = app.clone();
    std::thread::spawn(move || play_once(&app, MESSAGE, "meet-message.wav"));
}

/// Starts ringing for `call` until [`stop`] is called for it, a Meet window
/// opens (it rings then itself) or 45 seconds have passed.
pub fn ring(app: &AppHandle, call: i64) {
    let off = Arc::new(AtomicBool::new(false));
    if let Some((_, old)) = CURRENT.lock().unwrap().replace((call, off.clone())) {
        old.store(true, Ordering::SeqCst);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let started = Instant::now();
        let done = || off.load(Ordering::SeqCst) || started.elapsed() > LONGEST || app.get_webview_window("meet").is_some();
        play_until(&app, &done);
        let mut cur = CURRENT.lock().unwrap();
        if cur.as_ref().is_some_and(|(_, o)| Arc::ptr_eq(o, &off)) {
            *cur = None;
        }
    });
}

/// Stops the ringing for `call` (answered elsewhere, declined, ended).
pub fn stop(call: i64) {
    if let Some((c, off)) = CURRENT.lock().unwrap().as_ref()
        && *c == call
    {
        off.store(true, Ordering::SeqCst);
    }
}

#[cfg(windows)]
fn play_until(_app: &AppHandle, done: &dyn Fn() -> bool) {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT};
    // SAFETY: the sound lives for the whole program (include_bytes!); with
    // SND_MEMORY the first argument points to a whole WAV file in memory.
    unsafe { PlaySoundW(RING.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_LOOP | SND_NODEFAULT) };
    while !done() {
        std::thread::sleep(Duration::from_millis(200));
    }
    // SAFETY: a null sound stops what PlaySound is playing.
    unsafe { PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0) };
}

#[cfg(not(windows))]
fn play_until(app: &AppHandle, done: &dyn Fn() -> bool) {
    use std::process::{Command, Stdio};
    let Some(file) = sound_file(app, RING, "meet-ring.wav") else { return };
    let players: &[&str] = if cfg!(target_os = "macos") { &["afplay"] } else { &["paplay", "pw-play", "aplay"] };
    let mut player = 0;
    while !done() && player < players.len() {
        let Ok(mut child) = Command::new(players[player]).arg(&file).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
            // Not installed: the next one.
            player += 1;
            continue;
        };
        let begun = Instant::now();
        loop {
            if done() {
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    // A player that fails at once can't play here: the next one.
                    if !status.success() && begun.elapsed() < Duration::from_millis(500) {
                        player += 1;
                    }
                    break;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => return,
            }
        }
    }
}

#[cfg(windows)]
fn play_once(_app: &AppHandle, sound: &'static [u8], _name: &str) {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    // SAFETY: the sound lives for the whole program (include_bytes!).
    unsafe { PlaySoundW(sound.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
}

#[cfg(not(windows))]
fn play_once(app: &AppHandle, sound: &[u8], name: &str) {
    use std::process::{Command, Stdio};
    let Some(file) = sound_file(app, sound, name) else { return };
    let players: &[&str] = if cfg!(target_os = "macos") { &["afplay"] } else { &["paplay", "pw-play", "aplay"] };
    for p in players {
        // The first player that is installed and plays it.
        if Command::new(p).arg(&file).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) {
            return;
        }
    }
}

/// A sound as a file for the players, in the app's cache folder.
#[cfg(not(windows))]
fn sound_file(app: &AppHandle, sound: &[u8], name: &str) -> Option<std::path::PathBuf> {
    let dir = app.path().app_cache_dir().ok()?;
    let path = dir.join(name);
    if std::fs::read(&path).ok().as_deref() != Some(sound) {
        std::fs::create_dir_all(&dir).ok()?;
        std::fs::write(&path, sound).ok()?;
    }
    Some(path)
}
