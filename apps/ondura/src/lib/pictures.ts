// Pictures of people, accounts and sender domains. The engine keeps them on
// the computer: what it has is shown at once, then the server is asked
// whether that is still right. Initials are for people without a picture,
// not for the moment until one is there.

import { useEffect, useReducer } from "react";

/** The engine's answer. */
export interface Picture {
  /** `data:` URL; `null`: has none, or nothing is known. */
  src: string | null;
  /** The server said so lately; else it is worth asking again. */
  fresh: boolean;
}

/** Asks the engine; `kept`: only for what this computer has. */
export type Ask = (kept: boolean) => Promise<Picture>;

interface Entry {
  /** `undefined` until the computer has been asked. */
  src: string | null | undefined;
  /** No need to ask before (ms). */
  until: number;
  busy: boolean;
  tries: number;
  ask: Ask;
  timer?: ReturnType<typeof setTimeout>;
  watchers: Set<() => void>;
}

/** Like the engine: that long an answer counts. */
const FRESH = 30 * 60_000;
const RETRY = 10_000;
const RETRY_MAX = 10 * 60_000;

const entries = new Map<string, Entry>();

function show(e: Entry, src: string | null) {
  if (e.src === src) return;
  e.src = src;
  for (const w of e.watchers) w();
}

async function look(key: string, e: Entry) {
  if (e.busy || Date.now() < e.until) return;
  e.busy = true;
  clearTimeout(e.timer);
  // Dropped meanwhile (`forgetPictures`): the answer is about the past.
  const current = () => entries.get(key) === e;
  try {
    if (e.src === undefined) {
      const kept = await e.ask(true).catch(() => null);
      if (!current()) return;
      show(e, kept?.src ?? null);
    }
    const now = await e.ask(false).catch(() => null);
    if (!current()) return;
    if (now && (now.fresh || now.src)) show(e, now.src);
    if (now?.fresh) {
      e.tries = 0;
      e.until = Date.now() + FRESH;
    } else {
      // The server could not be asked (offline, accounts not ready yet).
      const wait = Math.min(RETRY * 2 ** e.tries++, RETRY_MAX);
      e.until = Date.now() + wait;
      e.timer = setTimeout(() => e.watchers.size && void look(key, e), wait + 50);
    }
  } finally {
    e.busy = false;
  }
}

function entry(key: string, ask: Ask): Entry {
  let e = entries.get(key);
  if (!e) {
    e = { src: undefined, until: 0, busy: false, tries: 0, ask, watchers: new Set() };
    entries.set(key, e);
  }
  return e;
}

const redrawAll = new Set<() => void>();

/** Asks again for the keys `which` names (a picture was changed here), or for
 *  everything (accounts were added or removed). */
export function forgetPictures(which: (key: string) => boolean = () => true) {
  for (const [k, e] of [...entries]) {
    if (!which(k)) continue;
    clearTimeout(e.timer);
    entries.delete(k);
  }
  for (const r of [...redrawAll]) r();
}

/** The picture for `key` (`null` key: nobody); `undefined` for the moment
 *  until the computer has said whether it has one. */
export function usePicture(key: string | null, ask: Ask): string | null | undefined {
  const [version, redraw] = useReducer((v: number) => v + 1, 0);
  useEffect(() => {
    redrawAll.add(redraw);
    return () => void redrawAll.delete(redraw);
  }, []);
  // `ask` belongs to the key; a new function for the same key changes nothing.
  const e = key === null ? null : entry(key, ask);
  useEffect(() => {
    if (key === null || !e) return;
    e.watchers.add(redraw);
    void look(key, e);
    return () => void e.watchers.delete(redraw);
  }, [key, e, version]);
  return e ? e.src : null;
}
