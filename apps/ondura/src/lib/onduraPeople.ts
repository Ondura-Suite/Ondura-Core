// The people of an Ondura Server (its directory: every enabled account,
// with title and department), for suggestions while typing a name.
import { onduraApi } from "./ondura";

export interface OnduraPerson {
  id: number;
  name: string;
  email: string;
  kind: string;
  title?: string;
  department?: string;
  office?: string;
}

const cache = new Map<string, { at: number; people: Promise<OnduraPerson[]> }>();

/** The directory of the server of `key` (kept for five minutes). */
export function onduraDirectory(key: string): Promise<OnduraPerson[]> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 300_000) return hit.people;
  const people = onduraApi<OnduraPerson[]>(key, "GET", "/directory").catch(() => {
    cache.delete(key);
    return [];
  });
  cache.set(key, { at: Date.now(), people });
  return people;
}

/** How well a person matches what was typed: name or address starting with
 * it first, then a word of the name, then anywhere (`null`: no match). */
export function matchRank(p: { name: string; email: string }, query: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const n = (p.name || "").toLowerCase();
  const e = (p.email || "").toLowerCase();
  if (n.startsWith(q) || e.startsWith(q)) return 0;
  if (n.split(/\s+/).some((w) => w.startsWith(q))) return 1;
  return n.includes(q) || e.includes(q) ? 2 : null;
}

/** People (not rooms or shared mailboxes) of the server matching `query`. */
export async function suggestOnduraPeople(key: string, query: string, limit = 8) {
  const people = (await onduraDirectory(key)).filter((p) => p.kind === "user");
  return people
    .map((p) => [matchRank(p, query), p] as const)
    .filter((x): x is readonly [number, OnduraPerson] => x[0] !== null)
    .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
    .slice(0, limit)
    .map(([, p]) => ({ name: p.name || p.email, email: p.email, detail: [p.title, p.department].filter(Boolean).join(" · ") || undefined }));
}

/** The addresses in a field like "Anna <anna@x.de>, max@x.de". */
export function addressesIn(text: string): string[] {
  const words = text.toLowerCase().split(/[\s<>,;"']+/);
  return [...new Set(words.filter((w) => /^[^@]+@./.test(w)))];
}
