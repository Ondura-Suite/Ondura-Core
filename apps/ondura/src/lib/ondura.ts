// The Ondura account: sign-in to an Ondura Server, the suite's primary
// account (see src-tauri/src/ondura_account.rs). Everything the server's
// web app offers is reached through `onduraApi` (the server's `/api/v1`).
// Ondura works without it; Microsoft accounts can be signed in besides.

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./api";
import { tl } from "./i18n";
import type { Account } from "./types";

export interface OnduraAccount {
  key: string;
  /** `https://host[:port]` */
  server: string;
  email: string;
  name: string;
  userId: number;
  mail: boolean;
  cloud: boolean;
  collab: boolean;
}

/** Browser preview: a demo account, signed in for the session. */
const DEMO: OnduraAccount = { key: "u-demo", server: "https://mail.mirranet.de", email: "niklas@mirranet.de", name: "Niklas Linz", userId: 1, mail: true, cloud: true, collab: true };
const DEMO_KEY = "ondura.demo.account";
const demoSignedIn = () => {
  try {
    return sessionStorage.getItem(DEMO_KEY) !== "0";
  } catch {
    return true;
  }
};

/** Tell every window that the Ondura account changed. */
export function onduraChanged() {
  try {
    localStorage.setItem("ondura.accounts.changed", String(Date.now()));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event("ondura-accounts-changed"));
}

export async function onduraAccounts(): Promise<OnduraAccount[]> {
  if (!isTauri) return demoSignedIn() ? [DEMO] : [];
  return invoke<OnduraAccount[]>("ondura_accounts").catch(() => []);
}

/**
 * The sign-in of an Ondura Server mailbox in Ondura Mail (its own or a
 * shared one): the address it signs in with and the server. Such a mailbox
 * uses the sign-in of the suite's Ondura account of that address.
 */
export function onduraMailbox(account: Account): { email: string; server: string } | null {
  const k = account.kind;
  if (k.type !== "ews" || k.product !== "ondura-server") return null;
  try {
    return { email: k.username || account.email, server: new URL(k.url).origin };
  } catch {
    return null;
  }
}

/** The signed-in Ondura account an Ondura Server mailbox belongs to, if there is one. */
export async function onduraOfMailbox(account: Account): Promise<OnduraAccount | null> {
  const m = onduraMailbox(account);
  if (!m) return null;
  return (await onduraAccounts()).find((o) => o.email.toLowerCase() === m.email.toLowerCase() && o.server === m.server) ?? null;
}

/** The primary Ondura account, if one is signed in. */
export async function primaryOndura(): Promise<OnduraAccount | null> {
  return (await onduraAccounts())[0] ?? null;
}

/** Signs in; `server` may be empty (looked for next to the address's domain). */
export async function onduraSignIn(server: string, email: string, password: string): Promise<OnduraAccount> {
  if (!isTauri) {
    if (!password) throw new Error(tl("Die Anmeldung beim Ondura Server ist fehlgeschlagen. Bitte das Passwort prüfen."));
    sessionStorage.setItem(DEMO_KEY, "1");
    onduraChanged();
    return DEMO;
  }
  const a = await invoke<OnduraAccount>("ondura_sign_in", { server, email, password });
  onduraChanged();
  return a;
}

/** Signs in through the browser (single sign-on, two-step sign-in); resolves when the person has allowed it. */
export async function onduraSignInBrowser(server: string, email: string): Promise<OnduraAccount> {
  if (!isTauri) return onduraSignIn(server, email, "browser");
  const a = await invoke<OnduraAccount>("ondura_sign_in_browser", { server, email });
  onduraChanged();
  return a;
}

export async function onduraSignOut(key: string): Promise<void> {
  if (!isTauri) sessionStorage.setItem(DEMO_KEY, "0");
  else await invoke("ondura_sign_out", { key });
  onduraChanged();
}

type Mock = (method: string, path: string, query: string, body: unknown) => unknown;
let mock: Mock | null = null;
/** The browser preview answers API calls with demo data (see apps/meet/demo.ts). */
export function setOnduraMock(m: Mock) {
  mock = m;
}

/** A JSON call of the server's API, e.g. `onduraApi(key, "GET", "/chats")`. */
export async function onduraApi<T = unknown>(key: string, method: string, path: string, query: Record<string, string | number | undefined> | string = "", body?: unknown): Promise<T> {
  const q =
    typeof query === "string"
      ? query
      : new URLSearchParams(
          Object.entries(query)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, String(v)]),
        ).toString();
  if (!isTauri) {
    if (!mock) throw new Error(tl("Diese Funktion bietet der Ondura Server nicht an."));
    return mock(method, path, q, body) as T;
  }
  return invoke<T>("ondura_api", { key, method, path, query: q || null, body: body ?? null });
}

/** A binary download as Blob (pictures, files of chat messages, avatars). */
export async function onduraBlob(key: string, path: string, type = ""): Promise<Blob> {
  if (!isTauri) throw new Error("demo");
  const data = await invoke<ArrayBuffer>("ondura_download", { key, path, query: null });
  return new Blob([data], type ? { type } : undefined);
}

/** Saves a download at `target` (a path the user picked). */
export async function onduraDownloadTo(key: string, path: string, target: string, query?: string): Promise<void> {
  await invoke("ondura_download_to", { key, path, target, query: query ?? null });
}

/** A binary upload (the file is the body); the server's JSON answer. */
export async function onduraUpload<T = unknown>(key: string, path: string, query: Record<string, string>, file: Blob, contentType?: string): Promise<T> {
  if (!isTauri) {
    if (!mock) throw new Error("demo");
    return mock("POST", path, new URLSearchParams(query).toString(), file) as T;
  }
  const data = new Uint8Array(await file.arrayBuffer());
  return invoke<T>("ondura_upload", data, {
    headers: { "x-ondura-key": encodeURIComponent(key), "x-ondura-path": encodeURIComponent(path), "x-ondura-query": encodeURIComponent(new URLSearchParams(query).toString()), "x-ondura-type": encodeURIComponent(contentType || file.type || "application/octet-stream") },
  });
}

/** Blob URLs of pictures from the server, cached for the session. */
const blobUrls = new Map<string, Promise<string | null>>();
export function onduraImageUrl(key: string, path: string): Promise<string | null> {
  const id = `${key}|${path}`;
  if (!blobUrls.has(id))
    blobUrls.set(
      id,
      onduraBlob(key, path).then(
        (b) => (b.size ? URL.createObjectURL(b) : null),
        () => null,
      ),
    );
  return blobUrls.get(id)!;
}

/** Key in the local storage that hands a meeting link to Ondura Meet. */
export const JOIN_MEETING_KEY = "ondura.meet.join";

/** A link to an Ondura Meet meeting in a text (event description, location). */
export function meetingLink(text: string | null | undefined): string | null {
  for (const word of (text ?? "").split(/\s+/)) {
    const at = word.search(/https?:\/\//);
    const link = at < 0 ? null : /^https?:\/\/\S+?\/meet\/join\/[A-Za-z0-9_-]+/.exec(word.slice(at));
    if (link) return link[0];
  }
  return null;
}

/** Joins an Ondura Meet meeting in the Ondura Meet app. */
export async function joinInMeet(link: string) {
  try {
    localStorage.setItem(JOIN_MEETING_KEY, JSON.stringify({ link, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
  const { api } = await import("./api");
  await api.openApp("meet");
}

/** Hands a site to the Sites app (a team's site from Meet): { site, at }. */
export const OPEN_SITE_KEY = "ondura.sites.site.open";

/** Hands a conversation (a site channel) to the Ondura Meet app. */
export const OPEN_CHAT_KEY = "ondura.meet.chat.open";

/** Opens a conversation of the account in the Ondura Meet app. */
export async function openChatInMeet(chat: number) {
  try {
    localStorage.setItem(OPEN_CHAT_KEY, JSON.stringify({ chat, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
  const { api } = await import("./api");
  await api.openApp("meet");
}

/** The Ondura account of a mail account on an Ondura Server, if signed in. */
export async function onduraFor(email: string | undefined): Promise<OnduraAccount | null> {
  if (!email) return null;
  return (await onduraAccounts()).find((a) => a.email.toLowerCase() === email.toLowerCase()) ?? null;
}
