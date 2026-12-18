//! The ring tone of Meet while no Meet window is open (the window plays it
//! itself otherwise, see src/apps/meet/sounds.ts). Same sound file as the
//! window, made by scripts/meet-sounds.py. Played in a loop with what the
//! system brings, so no audio library is needed: PlaySound on Windows,
//! `afplay` on macOS, `paplay` / `pw-play` / `aplay` on Linux.

use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

const RING: &[u8] = include_bytes!("../../src/apps/meet/sounds/ring.wav");
/// Rings stop by themselves after this long, like on the server.
const LONGEST: Duration = Duration::from_secs(45);

/// The call ringing now and the switch that stops it.
static CURRENT: Mutex<Option<(i64, Arc<AtomicBool>)>> = Mutex::new(None);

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
    let Some(file) = sound_file(app) else { return };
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

/// The ring tone as a file for the players, in the app's cache folder.
#[cfg(not(windows))]
fn sound_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_cache_dir().ok()?;
    let path = dir.join("meet-ring.wav");
    if std::fs::read(&path).ok().as_deref() != Some(RING) {
        std::fs::create_dir_all(&dir).ok()?;
        std::fs::write(&path, RING).ok()?;
    }
    Some(path)
}
