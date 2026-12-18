// The look (light/dark and accent colour) follows the Ondura account.
//
// The server keeps it per account (`theme`, `accent` in the settings, `""`
// = the organization's default, which `look` names), the same one the web
// app shows. While an account is signed in, the windows ask for it when
// they come to the front and every minute while they have the focus, and
// send a change made here with `POST /settings`. A change that could not
// be sent yet (offline) stays marked and is sent before the server's is
// taken over again.
//
// Every app runs in its own process (not on macOS), and their windows don't
// see each other's storage events: a change is handed to the other apps
// through the Rust side (`look_changed`), which tells their windows
// (`ondura-look`).
//
// Migration: the first time this computer meets an account whose look was
// never chosen, the look picked here so far goes to the account instead of
// being replaced by the defaults.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../lib/api";
import { primaryOndura, onduraApi } from "../lib/ondura";
import { ACCENTS, hasOwnLook, type ThemeChoice } from "./theme";

export interface Look {
  choice: ThemeChoice;
  accent: string;
}

/** A change made here that the server doesn't have yet. */
const PENDING_KEY = "ondura.look.pending";
/** The account (key) whose look this computer has taken over. */
const SYNCED_KEY = "ondura.look.account";

const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const set = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
};

const validChoice = (v: unknown): ThemeChoice | null => (v === "light" || v === "dark" || v === "system" ? v : null);
const validAccent = (v: unknown): string | null => (typeof v === "string" && ACCENTS.some((a) => a.id === v) ? v : null);

/** The server's answer as a look here: `""` stands for the organization's default. */
export function lookFromServer(r: { theme?: string; accent?: string; look?: { theme?: string; accent?: string } }): Look {
  return {
    choice: validChoice(r.theme) ?? validChoice(r.look?.theme) ?? "system",
    accent: validAccent(r.accent) ?? validAccent(r.look?.accent) ?? "blue",
  };
}

/** Tells the windows of the other apps (and this app's) about a new look. */
export function announceLook(l: Look) {
  if (isTauri) invoke("look_changed", { theme: l.choice, accent: l.accent }).catch(() => {});
}

/** Follows changes announced by another app's window. */
export function onLookAnnounced(apply: (l: Look) => void): () => void {
  if (!isTauri) return () => {};
  const off = listen<{ theme: string; accent: string }>("ondura-look", (e) => {
    const choice = validChoice(e.payload.theme);
    const accent = validAccent(e.payload.accent);
    if (choice && accent) apply({ choice, accent });
  });
  return () => void off.then((f) => f());
}

/** Sends a look chosen here to the account. */
export async function pushLook(l: Look): Promise<void> {
  if (!isTauri) return;
  set(PENDING_KEY, "1");
  const account = await primaryOndura();
  if (!account) {
    set(PENDING_KEY, null);
    return;
  }
  try {
    await onduraApi(account.key, "POST", "/settings", "", { theme: l.choice, accent: l.accent });
    set(PENDING_KEY, null);
    set(SYNCED_KEY, account.key);
  } catch {
    /* offline: sent with the next sync */
  }
}

let busy = false;
let last = 0;

/**
 * Takes over the account's look (`apply` is called only when it differs
 * from `current`). Quiet when no Ondura account is signed in.
 */
export async function pullLook(current: () => Look, apply: (l: Look) => void, force = false): Promise<void> {
  if (!isTauri || busy || (!force && Date.now() - last < 10_000)) return;
  busy = true;
  last = Date.now();
  try {
    const account = await primaryOndura();
    if (!account) return;
    if (get(PENDING_KEY)) return void (await pushLook(current()));
    let r: { theme?: string; accent?: string; look?: { theme?: string; accent?: string } };
    try {
      r = await onduraApi(account.key, "GET", "/look");
    } catch {
      // Servers before /look: the settings carry the same.
      try {
        r = await onduraApi(account.key, "GET", "/settings");
      } catch {
        return;
      }
    }
    if (get(SYNCED_KEY) !== account.key) {
      set(SYNCED_KEY, account.key);
      if (!r.theme && !r.accent && hasOwnLook()) return void (await pushLook(current()));
    }
    const next = lookFromServer(r);
    const now = current();
    if (next.choice !== now.choice || next.accent !== now.accent) {
      apply(next);
      announceLook(next);
    }
  } finally {
    busy = false;
  }
}
