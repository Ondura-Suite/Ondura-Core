// "Dateien vergleichen": word-level differences between two PDFs, with the
// position of every changed word, plus pages whose graphics changed while
// their text stayed the same.

import { hunks, myers } from "./diff";
import { openDocument, type PDFDocumentProxy } from "./pdfjs";
import { groupLines, pageRuns } from "./textModel";

export interface Word {
  text: string;
  page: number;
  /** Box in PDF points, origin top left. */
  x: number;
  top: number;
  width: number;
  height: number;
}

export interface Change {
  kind: "insert" | "delete" | "replace" | "graphic";
  oldText: string;
  newText: string;
  oldWords: Word[];
  newWords: Word[];
  /** Page (1-based) in the old / new document where the change is. */
  oldPage: number;
  newPage: number;
}

export interface Comparison {
  changes: Change[];
  oldPages: number;
  newPages: number;
  oldWords: number;
  newWords: number;
}

/** Words with boxes, in reading order. */
export async function documentWords(doc: PDFDocumentProxy, onProgress?: (page: number) => void): Promise<Word[]> {
  const out: Word[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    onProgress?.(p);
    const page = await doc.getPage(p);
    const { runs, height } = await pageRuns(page);
    for (const line of groupLines(runs, height)) {
      for (const r of line.runs) {
        const chars = r.text.length || 1;
        const re = /\S+/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(r.text))) {
          const x = r.x + (r.width * m.index) / chars;
          const w = (r.width * m[0].length) / chars;
          out.push({ text: m[0], page: p, x, top: height - r.y - r.size * 0.85, width: w, height: r.size * 1.1 });
        }
      }
    }
  }
  return out;
}

const norm = (w: Word) => w.text.normalize("NFC").replace(/[­​]/g, "");

/** The words of one side in larger pieces (for coarse comparison), each with one box around it. */
function pieces(words: Word[], together: (first: Word, w: Word) => boolean): Word[] {
  const groups: Word[][] = [];
  for (const w of words) {
    const last = groups[groups.length - 1];
    if (last && last[0].page === w.page && together(last[0], w)) last.push(w);
    else groups.push([w]);
  }
  return groups.map((g) => {
    let [x, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const w of g) {
      x = Math.min(x, w.x);
      top = Math.min(top, w.top);
      right = Math.max(right, w.x + w.width);
      bottom = Math.max(bottom, w.top + w.height);
    }
    return { text: g.map((w) => w.text).join(" "), page: g[0].page, x, top, width: right - x, height: bottom - top };
  });
}
const sameLine = (first: Word, w: Word) => Math.abs(first.top - w.top) < w.height * 0.5;

export function diffWords(a: Word[], b: Word[]): Change[] {
  // `x` and `y` are what is compared: words, or larger pieces of the text.
  const change = (x: Word[], y: Word[], deleted: number[], inserted: number[]): Change => {
    const del = deleted.map((i) => x[i]);
    const ins = inserted.map((i) => y[i]);
    return {
      kind: del.length && ins.length ? "replace" : del.length ? "delete" : "insert",
      oldText: del.map((w) => w.text).join(" "),
      newText: ins.map((w) => w.text).join(" "),
      oldWords: del,
      newWords: ins,
      // For changes on one side only: about where it is in the other one.
      oldPage: del[0]?.page ?? pageAt(x, inserted[0] / y.length),
      newPage: ins[0]?.page ?? pageAt(y, deleted[0] / x.length),
    };
  };
  const compare = (x: Word[], y: Word[]) => {
    const ops = myers(x.map(norm), y.map(norm));
    return ops && hunks(ops).map((h) => change(x, y, h.deleted, h.inserted));
  };
  // Too different for the single words in reasonable time: whole lines, and
  // when these have hardly anything in common either, page against page.
  const found = compare(a, b) ?? compare(pieces(a, sameLine), pieces(b, sameLine));
  if (found) return found;
  const [pa, pb] = [a, b].map((words) => pieces(words, () => true));
  const only = (list: Word[], i: number) => (i < list.length ? [i] : []);
  return Array.from({ length: Math.max(pa.length, pb.length) }, (_, i) => change(pa, pb, only(pa, i), only(pb, i)));
}

/** The page `part` (0 to 1) of the way through the words. */
const pageAt = (words: Word[], part: number) => words[Math.min(words.length - 1, Math.round(part * words.length))]?.page ?? 1;

/** Bounding box (top-left origin, points) of pixels that differ between two renderings, or null. */
export async function graphicChange(oldDoc: PDFDocumentProxy, newDoc: PDFDocumentProxy, page: number): Promise<{ x: number; top: number; width: number; height: number } | null> {
  let scale = 0.5;
  const render = async (doc: PDFDocumentProxy) => {
    const pg = await doc.getPage(page);
    const vp = pg.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    await pg.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
    return { data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
  };
  // Very large pages in less detail.
  for (const doc of [oldDoc, newDoc]) {
    const { width, height } = (await doc.getPage(page)).getViewport({ scale: 1 });
    scale = Math.min(scale, 4000 / Math.max(width, height));
  }
  const [p, q] = await Promise.all([render(oldDoc), render(newDoc)]);
  if (p.w !== q.w || p.h !== q.h) return { x: 0, top: 0, width: p.w / scale, height: p.h / scale };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      const i = (y * p.w + x) * 4;
      const d = Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]);
      if (d > 90) {
        count++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  // A handful of anti-aliasing pixels is no change.
  if (count < 25) return null;
  return { x: minX / scale, top: minY / scale, width: (maxX - minX + 1) / scale, height: (maxY - minY + 1) / scale };
}

/** Compares two PDF files. */
export async function comparePdfs(oldBytes: Uint8Array, newBytes: Uint8Array, onProgress?: (text: string) => void): Promise<{ result: Comparison; oldDoc: PDFDocumentProxy; newDoc: PDFDocumentProxy }> {
  const [oldDoc, newDoc] = await Promise.all([openDocument(oldBytes), openDocument(newBytes)]);
  const a = await documentWords(oldDoc, (p) => onProgress?.(`${p}/${oldDoc.numPages}`));
  const b = await documentWords(newDoc, (p) => onProgress?.(`${p}/${newDoc.numPages}`));
  const changes = diffWords(a, b);
  // Graphics: pages present in both whose text did not change.
  const changedPages = new Set(changes.flatMap((c) => [...c.oldWords, ...c.newWords].map((w) => w.page)));
  const pages = Math.min(oldDoc.numPages, newDoc.numPages, 200);
  for (let p = 1; p <= pages; p++) {
    if (changedPages.has(p)) continue;
    const box = await graphicChange(oldDoc, newDoc, p).catch(() => null);
    if (box) {
      const w: Word = { text: "", page: p, ...box };
      changes.push({ kind: "graphic", oldText: "", newText: "", oldWords: [w], newWords: [{ ...w }], oldPage: p, newPage: p });
    }
  }
  changes.sort((x, y) => x.newPage - y.newPage || (x.newWords[0]?.top ?? 0) - (y.newWords[0]?.top ?? 0));
  return { result: { changes, oldPages: oldDoc.numPages, newPages: newDoc.numPages, oldWords: a.length, newWords: b.length }, oldDoc, newDoc };
}
