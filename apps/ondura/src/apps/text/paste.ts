// What the editor takes over from pasted HTML. This program puts the page
// setup of a section and the settings of a form field on the clipboard as
// JSON; the clipboard may just as well come from any web page, so they only
// count when they really are such a setup.

import type { ControlAttrs, ControlKind } from "./controls";
import { A4, HF_KEYS, type Block, type PageSetup, type SectionStart } from "./model";

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

function parsed(json: string | null): Fields | null {
  try {
    const v: unknown = JSON.parse(json ?? "null");
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Blocks as a header has them: paragraphs, and tables of them. */
function isBlocks(v: unknown, depth = 0): v is Block[] {
  if (!Array.isArray(v) || depth > 5) return false;
  return v.every((b) => {
    if (!isObject(b)) return false;
    if (b.type === "paragraph") return Array.isArray(b.content) && b.content.every((i) => isObject(i) && typeof i.type === "string" && (i.type !== "text" || typeof i.text === "string"));
    if (b.type !== "table" || !Array.isArray(b.columnsMm) || !b.columnsMm.every(isNumber) || !Array.isArray(b.rows)) return false;
    return b.rows.every((r) => isObject(r) && Array.isArray(r.cells) && r.cells.every((c) => isObject(c) && isBlocks(c.blocks, depth + 1)));
  });
}

const STARTS: SectionStart[] = ["continuous", "evenPage", "oddPage", "nextColumn"];

export const pastedStart = (v: string | null): SectionStart | null => STARTS.find((s) => s === v) ?? null;

/** A page setup that can be laid out (the limits of the file readers). */
export function pastedPage(json: string | null): PageSetup | null {
  const v = parsed(json);
  if (!v || !isNumber(v.widthMm) || !isNumber(v.heightMm)) return null;
  const mm = (k: keyof PageSetup) => (isNumber(v[k]) ? (v[k] as number) : ((A4[k] as number | undefined) ?? 0));
  const p: PageSetup = { ...A4, widthMm: clamp(v.widthMm, 20, 3000), heightMm: clamp(v.heightMm, 20, 3000) };
  // The margins leave a centimetre for the text.
  let room = p.widthMm - 10;
  const taken = (k: keyof PageSetup) => {
    const m = clamp(mm(k), 0, room);
    room -= m;
    return m;
  };
  p.marginLeftMm = taken("marginLeftMm");
  p.marginRightMm = taken("marginRightMm");
  p.gutterMm = taken("gutterMm");
  room = p.heightMm - 10;
  p.marginTopMm = taken("marginTopMm");
  p.marginBottomMm = taken("marginBottomMm");
  p.headerMm = clamp(mm("headerMm"), 0, p.heightMm);
  p.footerMm = clamp(mm("footerMm"), 0, p.heightMm);
  p.vAlign = (["center", "both", "bottom"] as const).find((a) => a === v.vAlign) ?? null;
  p.start = pastedStart(typeof v.start === "string" ? v.start : null);
  if (typeof v.titlePage === "boolean") p.titlePage = v.titlePage;
  const n = v.lineNumbers;
  if (isObject(n) && isNumber(n.countBy) && isNumber(n.start)) {
    p.lineNumbers = {
      countBy: clamp(Math.round(n.countBy), 1, 100),
      start: clamp(Math.round(n.start), 0, 32767),
      distanceMm: isNumber(n.distanceMm) ? clamp(n.distanceMm, 0, 558) : null,
      restart: (["newPage", "newSection", "continuous"] as const).find((r) => r === n.restart) ?? "newPage",
    };
  }
  for (const k of HF_KEYS) p[k] = isBlocks(v[k]) ? v[k] : null;
  return p;
}

const KINDS: ControlKind[] = ["text", "checkbox", "dropdown", "date"];

/** A form field; a kind this program doesn't know becomes plain text. */
export function pastedControl(json: string | null): ControlAttrs | null {
  const v = parsed(json);
  if (!v) return null;
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  return {
    kind: KINDS.find((k) => k === v.kind) ?? "text",
    title: text(v.title),
    value: text(v.value),
    checked: v.checked === true,
    items: Array.isArray(v.items) ? v.items.filter((i): i is string => typeof i === "string") : [],
    format: text(v.format),
    placeholder: v.placeholder === true,
  };
}
