// Page layout: paper sizes, margin presets, header/footer codes and the
// page plan used when printing a sheet.

import { DEFAULT_PAGE, type PageSetup, type Rect, type SheetState, parseRange, unkey, usedRange } from "./model";
import { cssText } from "../../lib/css";
import { tl, LOCALE } from "../../lib/i18n";
import { NO_BROWSER_HEADER } from "../../lib/print";

export const PAPERS: { id: string; label: string; w: number; h: number }[] = [
  { id: "A4", label: tl("A4 (21 × 29,7 cm)"), w: 210, h: 297 },
  { id: "A3", label: tl("A3 (29,7 × 42 cm)"), w: 297, h: 420 },
  { id: "A5", label: tl("A5 (14,8 × 21 cm)"), w: 148, h: 210 },
  { id: "Letter", label: tl("Letter (21,59 × 27,94 cm)"), w: 215.9, h: 279.4 },
  { id: "Legal", label: tl("Legal (21,59 × 35,56 cm)"), w: 215.9, h: 355.6 },
];

export const MARGIN_PRESETS: { id: string; label: string; m: Pick<PageSetup, "marginTop" | "marginBottom" | "marginLeft" | "marginRight" | "marginHeader" | "marginFooter"> }[] = [
  { id: "normal", label: tl("Normal"), m: { marginTop: 1.91, marginBottom: 1.91, marginLeft: 1.78, marginRight: 1.78, marginHeader: 0.76, marginFooter: 0.76 } },
  { id: "wide", label: tl("Breit"), m: { marginTop: 2.54, marginBottom: 2.54, marginLeft: 2.54, marginRight: 2.54, marginHeader: 1.27, marginFooter: 1.27 } },
  { id: "narrow", label: tl("Schmal"), m: { marginTop: 1.91, marginBottom: 1.91, marginLeft: 0.64, marginRight: 0.64, marginHeader: 0.76, marginFooter: 0.76 } },
];

export const pageOf = (s: SheetState): PageSetup => s.page ?? DEFAULT_PAGE;

/** Paper size in mm, oriented. */
export function paperMm(p: PageSetup): [number, number] {
  const paper = PAPERS.find((x) => x.id === p.paper) ?? PAPERS[0];
  return p.landscape ? [paper.h, paper.w] : [paper.w, paper.h];
}

// --------------------------------------------------------- header/footer --

/** Splits `&L…&C…&R…` into left, center, right (text without a section is centred). */
export function splitSections(code: string | undefined): [string, string, string] {
  const out: [string, string, string] = ["", "", ""];
  let cur = 1;
  const s = code ?? "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1]?.toUpperCase();
    if (ch === "&" && (next === "L" || next === "C" || next === "R")) {
      cur = next === "L" ? 0 : next === "C" ? 1 : 2;
      i++;
      continue;
    }
    out[cur] += ch;
  }
  return out;
}

export function joinSections([l, c, r]: [string, string, string]): string | undefined {
  const code = (l ? `&L${l}` : "") + (c ? `&C${c}` : "") + (r ? `&R${r}` : "");
  return code || undefined;
}

/** Codes with their meaning, for the insert buttons of the dialog. */
export const HF_FIELDS: { code: string; label: string }[] = [
  { code: "&P", label: tl("Seitenzahl") },
  { code: "&N", label: tl("Anzahl Seiten") },
  { code: "&D", label: tl("Datum") },
  { code: "&T", label: tl("Uhrzeit") },
  { code: "&F", label: tl("Dateiname") },
  { code: "&A", label: tl("Blattname") },
];

/** Ready-made headers/footers. */
export const HF_PRESETS: { label: string; code: string }[] = [
  { label: tl("(keine)"), code: "" },
  { label: tl("Seite 1"), code: "&CSeite &P" },
  { label: tl("Seite 1 von ?"), code: tl("&CSeite &P von &N") },
  { label: tl("Blattname"), code: "&C&A" },
  { label: tl("Dateiname"), code: "&C&F" },
  { label: tl("Blattname, Seite 1"), code: "&L&A&RSeite &P" },
  { label: tl("Dateiname, Datum, Seite 1"), code: "&L&F&C&D&RSeite &P" },
];

export interface HfContext {
  sheet: string;
  file: string;
  now: Date;
}

/** One section as text with page fields resolved by a callback. */
function expand(text: string, ctx: HfContext, field: (code: "P" | "N") => string, literal: (s: string) => string): string {
  let out = "";
  let plain = "";
  const flush = () => {
    if (plain) out += literal(plain);
    plain = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "&") {
      plain += ch;
      continue;
    }
    const n = text[i + 1];
    i++;
    switch (n?.toUpperCase()) {
      case "P":
      case "N":
        flush();
        out += field(n.toUpperCase() as "P" | "N");
        break;
      case "D":
        plain += ctx.now.toLocaleDateString(LOCALE);
        break;
      case "T":
        plain += ctx.now.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
        break;
      case "F":
      case "Z":
        plain += ctx.file;
        break;
      case "A":
        plain += ctx.sheet;
        break;
      case "&":
        plain += "&";
        break;
      case '"': {
        // Font name: skip up to the closing quote.
        const end = text.indexOf('"', i + 1);
        i = end < 0 ? text.length : end;
        break;
      }
      default:
        // Font size (&12) and style codes (&B, &I, &U …) are not printed.
        while (/\d/.test(text[i + 1] ?? "")) i++;
    }
  }
  flush();
  return out;
}

/** CSS `content` value for an @page margin box. */
export function cssContent(text: string, ctx: HfContext): string {
  const css = expand(
    text,
    ctx,
    (c) => ` counter(${c === "P" ? "page" : "pages"}) `,
    (s) => ` ${cssText(s)} `,
  ).trim();
  return css || '""';
}

/** Text of a header/footer section on page `page` of `pages`. */
export function pageText(text: string, ctx: HfContext, page: number, pages: number): string {
  return expand(text, ctx, (c) => String(c === "P" ? page : pages), (s) => s);
}

/** Preview text (page 1 of 1). */
export function previewText(text: string, ctx: HfContext): string {
  return expand(text, ctx, (c) => (c === "P" ? "1" : "1"), (s) => s);
}

/** The @page rule of a page setup: paper, margins and header/footer boxes. */
export function pageCss(p: PageSetup, ctx: HfContext): string {
  const [w, h] = paperMm(p);
  const boxes: string[] = [];
  const pos = ["left", "center", "right"];
  splitSections(p.header).forEach((t, i) => t && boxes.push(`@top-${pos[i]} { content: ${cssContent(t, ctx)}; font: 10pt Calibri, Carlito, sans-serif; white-space: pre; vertical-align: top; padding-top: ${p.marginHeader}cm; }`));
  splitSections(p.footer).forEach((t, i) => t && boxes.push(`@bottom-${pos[i]} { content: ${cssContent(t, ctx)}; font: 10pt Calibri, Carlito, sans-serif; white-space: pre; vertical-align: bottom; padding-bottom: ${p.marginFooter}cm; }`));
  return `@page { size: ${w}mm ${h}mm; margin: ${p.marginTop}cm ${p.marginRight}cm ${p.marginBottom}cm ${p.marginLeft}cm; ${NO_BROWSER_HEADER} ${boxes.join(" ")} }`;
}

// ------------------------------------------------------------ page plan --

/** `1:2` → rows 0..1; `A:B` → columns 0..1. */
export function parseSpan(s: string | undefined, axis: "row" | "col"): [number, number] | null {
  if (!s) return null;
  const m = s.replace(/\$/g, "").trim().match(axis === "row" ? /^(\d+)(?::(\d+))?$/ : /^([A-Za-z]+)(?::([A-Za-z]+))?$/);
  if (!m) return null;
  const idx = (t: string) => (axis === "row" ? Number(t) - 1 : t.toUpperCase().split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1);
  const a = idx(m[1]);
  const b = idx(m[2] ?? m[1]);
  return a < 0 || b < 0 ? null : [Math.min(a, b), Math.max(a, b)];
}

export interface PrintPage {
  rows: number[];
  cols: number[];
}

/** The used range grown by the cells charts, pictures and shapes cover
 *  (they are printed too). */
function withObjects(s: SheetState, used: Rect | null, colWidth: (c: number) => number, rowHeight: (r: number) => number): Rect | null {
  let out = used;
  for (const o of s.objects) {
    if (o.type === "slicer") continue;
    const a = o.anchor;
    let c = a.col;
    for (let x = a.dx + a.w - colWidth(c); x > 0 && c < a.col + 500; x -= colWidth(c)) c++;
    let r = a.row;
    for (let y = a.dy + a.h - rowHeight(r); y > 0 && r < a.row + 5000; y -= rowHeight(r)) r++;
    out = out ? { r1: Math.min(out.r1, a.row), c1: Math.min(out.c1, a.col), r2: Math.max(out.r2, r), c2: Math.max(out.c2, c) } : { r1: a.row, c1: a.col, r2: r, c2: c };
  }
  return out;
}

/** Rows and columns that fit on one page at most. */
const PAGE_ROWS = 1000;
const PAGE_COLS = 250;
/** In a longer print the blank pages are left out. */
const MANY_PAGES = 500;
/** What the window can lay out: cells, and a page counts as some as well. */
const MAX_CELLS = 1_000_000;
const PAGE_COST = 50;

/**
 * Pages of a sheet: the print area (or used range) split at manual breaks
 * and, automatically, where the printable width/height is full. Pages run
 * down first, then across (Excel's default order).
 *
 * One cell far down or far to the right would mean millions of blank pages:
 * those are left out, and `cut` says that even so not everything fits.
 */
export function printPages(s: SheetState, colWidth: (c: number) => number, rowHeight: (r: number) => number): { pages: PrintPage[]; scale: number; titleRows: number[]; titleCols: number[]; cut: boolean } {
  const p = pageOf(s);
  const used = withObjects(s, usedRange(s), colWidth, rowHeight);
  let area = (p.printArea && parseRange(p.printArea)) || used;
  if (!area) return { pages: [], scale: 1, titleRows: [], titleCols: [], cut: false };
  // A print area may reach far beyond the last cell.
  area = {
    ...area,
    r2: Math.min(area.r2, Math.max(area.r1, used?.r2 ?? 0) + PAGE_ROWS),
    c2: Math.min(area.c2, Math.max(area.c1, used?.c2 ?? 0) + PAGE_COLS),
  };
  const span = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const titles = (t: [number, number] | null, most: number, hidden: Set<number>) => (t && t[1] - t[0] < most ? span(t[0], t[1]).filter((i) => !hidden.has(i)) : []);
  const titleRows = titles(parseSpan(p.titleRows, "row"), PAGE_ROWS, s.hiddenRows);
  const titleCols = titles(parseSpan(p.titleCols, "col"), PAGE_COLS, s.hiddenCols);
  const rows = span(area.r1, area.r2).filter((r) => !s.hiddenRows.has(r));
  const cols = span(area.c1, area.c2).filter((c) => !s.hiddenCols.has(c));
  // Printable size in CSS px (96 dpi).
  const [w, h] = paperMm(p);
  const px = (cm: number) => (cm * 96) / 2.54;
  const availW = px(w / 10 - p.marginLeft - p.marginRight) - (p.headings ? 40 : 0);
  const availH = px(h / 10 - p.marginTop - p.marginBottom) - (p.headings ? 20 : 0);
  const widthOf = (cs: number[]) => cs.reduce((n, c) => n + colWidth(c), 0);
  const heightOf = (rs: number[]) => rs.reduce((n, r) => n + rowHeight(r), 0);
  let scale = Math.min(4, Math.max(0.1, p.scale / 100));
  if (p.fitWidth !== undefined || p.fitHeight !== undefined) {
    const fw = p.fitWidth ? (p.fitWidth * availW) / (widthOf(cols) + widthOf(titleCols) * p.fitWidth) : Infinity;
    const fh = p.fitHeight ? (p.fitHeight * availH) / (heightOf(rows) + heightOf(titleRows) * p.fitHeight) : Infinity;
    scale = Math.max(0.1, Math.min(1, fw, fh));
  }
  const split = (items: number[], size: (i: number) => number, avail: number, breaks: number[], most: number) => {
    const manual = new Set(breaks);
    const chunks: number[][] = [];
    let cur: number[] = [];
    let used = 0;
    for (const i of items) {
      const sz = size(i) * scale;
      if (cur.length && (manual.has(i) || used + sz > avail || cur.length === most)) {
        chunks.push(cur);
        cur = [];
        used = 0;
      }
      cur.push(i);
      used += sz;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  };
  const rowChunks = split(rows, rowHeight, availH - heightOf(titleRows) * scale, p.rowBreaks ?? [], PAGE_ROWS);
  const colChunks = split(cols, colWidth, availW - widthOf(titleCols) * scale, p.colBreaks ?? [], PAGE_COLS);
  const down = rowChunks.length;
  const order = down * colChunks.length > MANY_PAGES ? filledPages(s, rowChunks, colChunks) : span(0, down * colChunks.length - 1);
  const pages: PrintPage[] = [];
  let room = MAX_CELLS;
  for (const n of order) {
    const page = { rows: rowChunks[n % down], cols: colChunks[Math.floor(n / down)] };
    room -= (page.rows.length + titleRows.length) * (page.cols.length + titleCols.length) + PAGE_COST;
    if (room < 0 && pages.length) break;
    pages.push(page);
  }
  return { pages, scale, titleRows, titleCols, cut: pages.length < order.length };
}

/** Numbers of the pages that have something on them, in printing order. */
function filledPages(s: SheetState, rowChunks: number[][], colChunks: number[][]): number[] {
  const place = (chunks: number[][]) => new Map(chunks.flatMap((chunk, n) => chunk.map((i) => [i, n] as const)));
  const [rowPage, colPage] = [place(rowChunks), place(colChunks)];
  const filled = new Set<number>();
  const note = (r: number, c: number) => {
    const [down, across] = [rowPage.get(r), colPage.get(c)];
    if (down !== undefined && across !== undefined) filled.add(across * rowChunks.length + down);
  };
  for (const [k, cell] of s.cells) {
    if (cell.v === undefined && !cell.f) continue;
    const { r, c } = unkey(k);
    note(r, c);
  }
  for (const o of s.objects) note(o.anchor.row, o.anchor.col);
  return [...filled].sort((a, b) => a - b);
}
