// Meet's call sounds, our own (made by scripts/meet-sounds.py): "ring" for a
// call coming in, "ringback" while one's own call rings at the other side
// (both in a loop); "join" on entering a meeting or a running call, "joined"
// and "left" when others come and go in a meeting or group call, "hangup"
// when a call ends (once).
// When the Meet window is closed, the background process rings instead
// (src-tauri/src/meet_bg.rs, same files).
import ringUrl from "./sounds/ring.wav";
import ringbackUrl from "./sounds/ringback.wav";
import joinUrl from "./sounds/join.wav";
import joinedUrl from "./sounds/joined.wav";
import leftUrl from "./sounds/left.wav";
import hangupUrl from "./sounds/hangup.wav";
import { devices } from "./devices";

const URLS = { ring: ringUrl, ringback: ringbackUrl, join: joinUrl, joined: joinedUrl, left: leftUrl, hangup: hangupUrl };

/** Plays a call sound on the chosen speaker, in a loop until stopped unless `once`. */
export function callSound(name: keyof typeof URLS, volume: number, once = false): () => void {
  try {
    const a = new Audio(URLS[name]);
    a.loop = !once;
    a.volume = volume;
    const speaker = devices().speaker;
    const sink = (a as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
    const ready = speaker && sink ? sink.call(a, speaker).catch(() => {}) : Promise.resolve();
    let on = true;
    void ready.then(() => {
      if (on) a.play().catch(() => {});
    });
    return () => {
      on = false;
      a.pause();
      a.removeAttribute("src");
      a.load();
    };
  } catch {
    return () => {};
  }
}
