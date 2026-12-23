// Which sources data queries may load from without asking. A workbook names
// the sources of its queries itself, so whoever made it chose them: an
// address that learns who opened the file and when, or a file on a computer
// of theirs, where Windows signs in with the user's name. A source is known
// once the user entered, picked or allowed it on this computer.

import type { DataQuery } from "./model";

const KEY = "ondura-sheets.querySources";
/** The latest ones are kept. */
const MOST = 500;

type Source = Pick<DataQuery, "kind" | "source">;

const entry = (q: Source) => `${q.kind === "web" ? "web" : "file"}|${q.source}`;

function known(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export const knownSource = (q: Source): boolean => known().includes(entry(q));

export function allowSources(list: Source[]) {
  const added = list.filter((q) => q.source).map(entry);
  const kept = known().filter((x) => !added.includes(x));
  try {
    localStorage.setItem(KEY, JSON.stringify([...kept, ...new Set(added)].slice(-MOST)));
  } catch {
    // Full or switched off: the next time asks again.
  }
}
