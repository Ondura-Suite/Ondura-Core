// Saved views of a library (Ondura Server `/cloud/views`): sorting, a filter
// on one column and the columns shown. Views are personal; the library's
// owners can show one to everyone and make one the default.

import type { DriveEntry, LibraryColumn } from "./api";

export interface ViewSpec {
  /** `name`, `modified`, `size` or `c<column id>`; empty: by name. */
  sort: string;
  descending: boolean;
  /** `<column id>:<value>`, or empty for everything. */
  filter: string;
  /** Tiles instead of a list (the web app's; this app shows a list). */
  grid: boolean;
  /** Column ids shown; empty shows all. */
  columns: number[];
}

export interface LibraryView {
  id: number;
  driveId: number;
  name: string;
  shared: boolean;
  isDefault: boolean;
  ownerId: number;
  spec: ViewSpec;
}

export const BLANK_VIEW: ViewSpec = { sort: "", descending: false, filter: "", grid: false, columns: [] };

export const sameSpec = (a: ViewSpec, b: ViewSpec) => a.sort === b.sort && a.descending === b.descending && a.filter === b.filter && a.columns.join() === b.columns.join();

/** The column and value a filter keeps, `null` without one. */
export function filterOf(spec: ViewSpec): { column: number; value: string } | null {
  const i = spec.filter.indexOf(":");
  if (i < 1) return null;
  const column = Number(spec.filter.slice(0, i));
  return isNaN(column) ? null : { column, value: spec.filter.slice(i + 1) };
}

/** The columns of the list in this view. */
export function shownColumns(columns: LibraryColumn[], spec: ViewSpec): LibraryColumn[] {
  return spec.columns.length ? columns.filter((c) => spec.columns.includes(c.id)) : columns;
}

/** The items of a folder as the view shows them: filtered, then sorted (folders first). */
export function applyView(items: DriveEntry[], columns: LibraryColumn[], spec: ViewSpec): DriveEntry[] {
  const f = filterOf(spec);
  const kept = f ? items.filter((e) => e.kind === "folder" || (e.fields?.[String(f.column)] ?? "") === f.value) : items;
  const col = spec.sort.startsWith("c") ? columns.find((c) => `c${c.id}` === spec.sort) : undefined;
  const key = (e: DriveEntry): string | number => {
    if (spec.sort === "modified") return e.updated ?? 0;
    if (spec.sort === "size") return e.kind === "file" ? e.size : -1;
    if (col) {
      const v = e.fields?.[String(col.id)] ?? "";
      return col.kind === "number" ? (v === "" ? -Infinity : Number(v)) : v.toLowerCase();
    }
    return e.name.toLowerCase();
  };
  const dir = spec.descending ? -1 : 1;
  return [...kept].sort((a, b) => {
    if ((a.kind === "folder") !== (b.kind === "folder")) return a.kind === "folder" ? -1 : 1;
    const ka = key(a);
    const kb = key(b);
    const c = typeof ka === "number" && typeof kb === "number" ? ka - kb : String(ka).localeCompare(String(kb));
    return c * dir || a.name.localeCompare(b.name);
  });
}

/** Clicking a column heading: sorts by it, a second click the other way round. */
export function sortBy(spec: ViewSpec, sort: string): ViewSpec {
  const current = spec.sort || "name";
  return { ...spec, sort, descending: current === sort ? !spec.descending : false };
}

/** The values to filter a column by: its choices, or the values the items have. */
export function filterValues(column: LibraryColumn, items: DriveEntry[]): string[] {
  if (column.kind === "choice" && column.choices.length) return column.choices;
  if (column.kind === "yesno") return ["1", "0"];
  return [...new Set(items.map((e) => e.fields?.[String(column.id)] ?? "").filter(Boolean))].sort((a, b) => a.localeCompare(b)).slice(0, 30);
}
