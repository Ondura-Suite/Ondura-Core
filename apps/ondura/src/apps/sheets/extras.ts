// What Ondura keeps beside the cells (slicers, conversations, sheet views,
// check boxes, data queries) is JSON in a property of the workbook. Whoever
// made the file wrote it, so nothing is taken over as it is: every value is
// checked, and an entry that doesn't fit is left out. One value of the wrong
// kind would otherwise empty the window as soon as it is drawn.

import { MAX_COLS, MAX_ROWS, parseRange, type Anchor, type CommentThread, type DataQuery, type FilterColumn, type QueryStep, type Rect, type SheetObject, type SheetView } from "./model";

/** The document property as it is written. */
export interface Extras {
  v: 1;
  sheets: { slicers?: (NonNullable<SheetObject["slicer"]> & { anchor: Anchor })[]; threads?: CommentThread[]; views?: SheetView[]; checkboxes?: string[] }[];
  queries?: DataQuery[];
}

/** The same for one sheet, checked. */
export interface SheetExtras {
  slicers: { slicer: NonNullable<SheetObject["slicer"]>; anchor: Anchor }[];
  threads: CommentThread[];
  views: SheetView[];
  checkboxes: Rect[];
}

// The most a sheet takes over of each.
const SLICERS = 200;
const VIEWS = 500;
const THREADS = 20_000;
const BOXES = 20_000;
const QUERIES = 500;
const STEPS = 500;
/** Longest name and longest text; a cell holds 32,767 characters as well. */
const NAME = 1_000;
const TEXT = 32_767;

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const list = (v: unknown, most = Infinity): unknown[] => (Array.isArray(v) ? v.slice(0, most) : []);
const text = (v: unknown, most = NAME) => (typeof v === "string" ? v.slice(0, most) : undefined);
const texts = (v: unknown) => list(v).filter((x): x is string => typeof x === "string");
const within = (v: unknown, lo: number, hi: number) => (typeof v === "number" && v >= lo && v <= hi ? v : undefined);
const whole = (v: unknown, lo: number, hi: number) => (Number.isInteger(v) ? within(v, lo, hi) : undefined);
const index = (v: unknown, count: number) => whole(v, 0, count - 1);
const indexes = (v: unknown, count: number) => list(v).filter((x): x is number => index(x, count) !== undefined);
/** Every entry that could be read. */
const each = <T>(v: unknown, most: number, read: (o: Obj) => T | null): T[] =>
  list(v, most).flatMap((x) => {
    const o = obj(x);
    const t = o && read(o);
    return t ? [t] : [];
  });

function anchor(v: unknown): Anchor | null {
  const a = obj(v);
  const col = index(a?.col, MAX_COLS);
  const row = index(a?.row, MAX_ROWS);
  if (!a || col === undefined || row === undefined) return null;
  return { col, row, dx: within(a.dx, -10_000, 10_000) ?? 0, dy: within(a.dy, -10_000, 10_000) ?? 0, w: within(a.w, 20, 10_000) ?? 180, h: within(a.h, 20, 10_000) ?? 220 };
}

function range(v: unknown): Rect | null {
  const o = obj(v);
  const [r1, c1, r2, c2] = [index(o?.r1, MAX_ROWS), index(o?.c1, MAX_COLS), index(o?.r2, MAX_ROWS), index(o?.c2, MAX_COLS)];
  return r1 === undefined || c1 === undefined || r2 === undefined || c2 === undefined || r1 > r2 || c1 > c2 ? null : { r1, c1, r2, c2 };
}

const filterColumns = (v: unknown): FilterColumn[] =>
  each(v, MAX_COLS, (o) => {
    const col = index(o.col, MAX_COLS);
    return col === undefined ? null : { col, values: texts(o.values) };
  });

function step(o: Obj): QueryStep | null {
  const column = text(o.column) ?? "";
  switch (o.op) {
    case "header":
    case "dedupe":
      return { op: o.op };
    case "keep":
      return { op: "keep", columns: texts(o.columns) };
    case "filter": {
      const test = (["eq", "ne", "contains", "gt", "lt", "notEmpty"] as const).find((x) => x === o.test);
      return test ? { op: "filter", column, test, value: text(o.value, TEXT) ?? "" } : null;
    }
    case "type": {
      const to = (["number", "text", "date"] as const).find((x) => x === o.to);
      return to ? { op: "type", column, to } : null;
    }
    case "sort":
      return { op: "sort", column, desc: o.desc === true };
    case "rename":
      return { op: "rename", column, to: text(o.to) ?? "" };
    case "top":
      return { op: "top", count: whole(o.count, 0, MAX_ROWS) ?? 100 };
  }
  return null;
}

function query(o: Obj): DataQuery | null {
  const name = text(o.name);
  const kind = ["csv", "json", "web", "workbook"].find((x) => x === o.kind);
  const source = text(o.source, TEXT);
  if (!name || !kind || !source) return null;
  const t = obj(o.target);
  const [r, c, rows, cols] = [index(t?.r, MAX_ROWS), index(t?.c, MAX_COLS), index(t?.rows, MAX_ROWS + 1), index(t?.cols, MAX_COLS + 1)];
  const sheet = text(t?.sheet);
  return {
    name,
    kind,
    source,
    option: text(o.option),
    steps: each(o.steps, STEPS, step),
    target: sheet && r !== undefined && c !== undefined ? { sheet, r, c, rows: rows ?? 0, cols: cols ?? 0 } : undefined,
    refreshed: text(o.refreshed),
  };
}

/** Entries of which each name comes once. */
function named<T>(entries: T[], name: (t: T) => string): T[] {
  const seen = new Set<string>();
  return entries.filter((t) => !seen.has(name(t)) && seen.add(name(t)));
}

export function readExtras(json: string | null | undefined): { sheet: (si: number) => SheetExtras; queries: DataQuery[] } {
  let x: Obj | null = null;
  try {
    x = obj(JSON.parse(json || "null"));
  } catch {
    // Not written by Ondura.
  }
  if (x?.v !== 1) x = null;
  const sheets = list(x?.sheets);
  return {
    queries: named(each(x?.queries, QUERIES, query), (q) => q.name),
    sheet: (si) => {
      const s = obj(sheets[si]);
      return {
        slicers: each(s?.slicers, SLICERS, (o) => {
          const [table, column, at] = [text(o.table), text(o.column), anchor(o.anchor)];
          if (table === undefined || !column || !at) return null;
          return { anchor: at, slicer: { table, column, caption: text(o.caption), timeline: o.timeline === true || undefined, columns: whole(o.columns, 1, 50) } };
        }),
        threads: named(
          each(s?.threads, THREADS, (o) => {
            const [id, r, c] = [text(o.id), index(o.r, MAX_ROWS), index(o.c, MAX_COLS)];
            const comments = each(o.comments, THREADS, (n) => ({ author: text(n.author) ?? "", date: text(n.date) ?? "", text: text(n.text, TEXT) ?? "" }));
            return !id || r === undefined || c === undefined || !comments.length ? null : { id, r, c, resolved: o.resolved === true || undefined, comments };
          }),
          (t) => t.id,
        ),
        views: named(
          each(s?.views, VIEWS, (o) => {
            const name = text(o.name);
            if (!name) return null;
            const af = obj(o.autoFilter);
            const at = range(af?.range);
            return {
              name,
              hiddenRows: indexes(o.hiddenRows, MAX_ROWS),
              hiddenCols: indexes(o.hiddenCols, MAX_COLS),
              autoFilter: at ? { range: at, columns: filterColumns(af?.columns) } : undefined,
              tableFilters: each(o.tableFilters, 1_000, (f) => ({ table: text(f.table) ?? "", columns: filterColumns(f.columns) })),
            };
          }),
          (v) => v.name,
        ),
        checkboxes: texts(list(s?.checkboxes, BOXES)).flatMap((b) => range(parseRange(b)) ?? []),
      };
    },
  };
}
