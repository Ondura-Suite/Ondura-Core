// @-mentions in comments of files on the Ondura Server: after a save, every
// comment that names `@address` and wasn't announced yet goes to the
// server, which tells the people named who can open the file (a notice and,
// with a mailbox, an e-mail with a link), as its web app's editors do.

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./api";
import { CLOUD_SCHEME, isCloudPath, isOnduraPath } from "./cloud";
import { onduraApi } from "./ondura";

const SENT_KEY = "ondura.mentions.sent";
const MENTION = /(?:^|\s)@[^\s@]+@[^\s@]+\.[^\s@]+/;

/** The Ondura account and server item of a file: opened from the server, or synced by Ondura Drive. */
export async function onduraItemOf(path: string): Promise<{ key: string; item: number } | null> {
  if (!isTauri || !path) return null;
  if (isOnduraPath(path)) {
    const [key, , item] = path.slice(CLOUD_SCHEME.length).split("/").map(decodeURIComponent);
    const n = Number(item?.split("@")[0]);
    return Number.isFinite(n) ? { key, item: n } : null;
  }
  if (isCloudPath(path) || !(await invoke<boolean>("drive_is_synced", { path }).catch(() => false))) return null;
  return invoke<{ key: string; item: number }>("drive_item_of", { path }).catch(() => null);
}

/** The texts of the comments (and their replies) anywhere in a document. */
export function commentTexts(doc: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, inComments: boolean) => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, inComments));
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (inComments && k === "text" && typeof x === "string") out.push(x);
      else walk(x, inComments || k === "comments" || k === "threads" || k === "replies");
    }
  };
  walk(doc, false);
  return out;
}

const sent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

/** Announces new mentions of a saved document; the addresses named that can't open the file. */
export async function announceMentions(path: string, doc: unknown): Promise<string[]> {
  const texts = commentTexts(doc).filter((t) => MENTION.test(t));
  if (!texts.length) return [];
  const where = await onduraItemOf(path);
  if (!where) return [];
  const done = sent();
  const missing: string[] = [];
  for (const text of texts) {
    const id = `${where.key}:${where.item}:${text}`;
    if (done.includes(id)) continue;
    const r = await onduraApi<{ missing?: string[] }>(where.key, "POST", "/cloud/office/mention", {}, { item: where.item, text }).catch(() => null);
    if (!r) continue;
    done.push(id);
    missing.push(...(r.missing ?? []));
  }
  try {
    localStorage.setItem(SENT_KEY, JSON.stringify(done.slice(-500)));
  } catch {
    /* ignore */
  }
  return [...new Set(missing)];
}
