// Meet's call sounds, our own (made by scripts/meet-sounds.py): "ring" for a
// call coming in, "ringback" while one's own call rings at the other side.
// When the Meet window is closed, the background process rings instead
// (src-tauri/src/meet_bg.rs, same files).
import ringUrl from "./sounds/ring.wav";
import ringbackUrl from "./sounds/ringback.wav";
import { devices } from "./devices";

const URLS = { ring: ringUrl, ringback: ringbackUrl };

/** Plays a call sound in a loop, on the chosen speaker, until stopped. */
export function callSound(name: keyof typeof URLS, volume: number): () => void {
  try {
    const a = new Audio(URLS[name]);
    a.loop = true;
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
