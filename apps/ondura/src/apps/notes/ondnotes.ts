// Shared notebooks of the Ondura Server, with the functions of onenote.ts
// that Ondura Notizen uses. A notebook's sections are the section names of
// its pages; each page is a collaborative Markdown document (markdown.ts
// converts it for the editor), written back as a whole and merged on the
// server with what others edit at the same time.
//
// Ids: a section is `<notebook>\u0001<name>`, a page `<notebook>:<page>:<doc>`.
//
// The account's own notes (the server's Notes folder, which the web app and
// Outlook show too) appear as notebooks of their own: one per notebook name
// the notes are filed under (`n<name>`), pages `n:<note id>`. Their text is
// Markdown in the note itself, without comments or history.

import { invoke } from "@tauri-apps/api/core";
import { onduraApi, onduraBlob, onduraUpload } from "../../lib/ondura";
import { drawingPng, isDrawing, parseDrawing, type Drawing } from "./drawing";
import { tl } from "../../lib/i18n";
import { htmlToMarkdown, markdownToHtml } from "./markdown";
import type { OneNotebook, OnePageInfo, OneSection, PageContent } from "./onenote";

interface Page {
  id: number;
  notebookId: number;
  section: string;
  title: string;
  docId: number;
  created: number;
  updated: number;
}

const SEP = "\u0001";
const iso = (unix: number) => new Date(unix * 1000).toISOString();
const sectionId = (nb: number | string, name: string) => `${nb}${SEP}${name}`;
const splitSection = (id: string) => {
  const i = id.indexOf(SEP);
  return { notebook: Number(id.slice(0, i)), name: id.slice(i + 1) };
};
const pageKey = (p: Page) => `${p.notebookId}:${p.id}:${p.docId}`;
const splitPage = (id: string) => {
  const [notebook, page, doc] = id.split(":").map(Number);
  return { notebook, page, doc };
};
/** Pages without a section show under this name. */
const NO_SECTION = "";

const pagesOf = new Map<number, Page[]>();
/** Sections made here that have no page yet. */
const newSections = new Map<number, string[]>();

async function loadNotebook(account: string, id: number): Promise<Page[]> {
  const r = await onduraApi<{ pages: Page[] }>(account, "GET", "/notebook", { id });
  pagesOf.set(id, r.pages);
  return r.pages;
}

function sectionsOf(id: number, pages: Page[]): OneSection[] {
  const names = [...new Set([...pages.map((p) => p.section), ...(newSections.get(id) ?? [])])];
  if (!names.length) names.push(NO_SECTION);
  return names.map((n) => ({ id: sectionId(id, n), name: n || "—" }));
}

// ------------------------------------------------------ the account's notes

/** A note of the account as the server lists it. */
interface Note {
  id: number;
  subject: string;
  body: string;
  notebook: string;
  section: string;
  pinned: boolean;
  date: number;
  /** The whole note, sent back with changes so nothing else is lost. */
  note: Record<string, unknown>;
}

/** Notebook ids of the account's notes start with this; ids of shared notebooks are numbers. */
const NOTES = "n";
export const isPersonal = (id: string) => id.startsWith(NOTES);
const notesOf = new Map<string, Note[]>();
/** Sections made in a notes notebook that have no note yet. */
const newNoteSections = new Map<string, string[]>();
const noteKey = (n: Note) => `${NOTES}:${n.id}`;
const noteId = (id: string) => Number(id.slice(NOTES.length + 1));
const splitNoteSection = (id: string) => {
  const i = id.indexOf(SEP);
  return { notebook: id.slice(NOTES.length, i), name: id.slice(i + 1) };
};

async function loadNotes(account: string): Promise<Note[]> {
  const r = await onduraApi<{ notes: Note[] }>(account, "GET", "/notes");
  notesOf.set(account, r.notes);
  return r.notes;
}

function noteOf(account: string, id: string): Note | undefined {
  return notesOf.get(account)?.find((n) => n.id === noteId(id));
}

/** Notebooks of the account's notes: one per name they are filed under (none: "Notizen"). */
function noteNotebooks(notes: Note[]): OneNotebook[] {
  const names = [...new Set(["", ...notes.map((n) => n.notebook)])].sort((a, b) => (!a ? -1 : !b ? 1 : a.localeCompare(b)));
  return names.map((name) => {
    const id = NOTES + name;
    const sections = [...new Set([...notes.filter((n) => n.notebook === name).map((n) => n.section), ...(newNoteSections.get(id) ?? [])])];
    if (!sections.length) sections.push(NO_SECTION);
    return { id, name: name ? `${name} (${tl("Meine Notizen")})` : tl("Meine Notizen"), sections: sections.map((s) => ({ id: `${id}${SEP}${s}`, name: s || "—" })) };
  });
}

async function saveNote(account: string, id: number | undefined, note: Record<string, unknown>): Promise<number> {
  const r = await onduraApi<{ id: number }>(account, "POST", "/note", {}, { id, note });
  await loadNotes(account);
  return r.id;
}

const noteInfo = (n: Note, i = 0): OnePageInfo => ({ id: noteKey(n), title: n.subject, created: iso(n.date), modified: iso(n.date), level: 0, order: i });

// ------------------------------------------------------------- notebooks

export async function notebooks(account: string): Promise<OneNotebook[]> {
  const [r, notes] = await Promise.all([
    onduraApi<{ notebooks: { id: number; name: string; siteName?: string }[] }>(account, "GET", "/notebooks"),
    loadNotes(account).catch(() => null),
  ]);
  const shared = await Promise.all(
    r.notebooks.map(async (n) => {
      const pages = await loadNotebook(account, n.id).catch(() => [] as Page[]);
      return { id: String(n.id), name: n.siteName ? `${n.name} (${n.siteName})` : n.name, sections: sectionsOf(n.id, pages) };
    }),
  );
  return [...(notes ? noteNotebooks(notes) : []), ...shared];
}

export async function pages(account: string, section: string): Promise<OnePageInfo[]> {
  if (isPersonal(section)) {
    const { notebook, name } = splitNoteSection(section);
    const notes = await loadNotes(account);
    // Pinned first, then the newest.
    return notes
      .filter((n) => n.notebook === notebook && n.section === name)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.date - a.date)
      .map(noteInfo);
  }
  const { notebook, name } = splitSection(section);
  const all = await loadNotebook(account, notebook);
  return all.filter((p) => p.section === name).map((p, i) => ({ id: pageKey(p), title: p.title, created: iso(p.created), modified: iso(p.updated), level: 0, order: i }));
}

export async function createNotebook(account: string, name: string): Promise<OneNotebook> {
  const r = await onduraApi<{ id: number }>(account, "POST", "/notebook", {}, { name });
  pagesOf.set(r.id, []);
  return { id: String(r.id), name, sections: [] };
}

/** A section exists through its pages: it is kept here until the first one. */
export async function createSection(_account: string, notebookId: string, name: string): Promise<OneSection> {
  if (isPersonal(notebookId)) {
    // The server keeps sections only for notes filed in a notebook.
    if (notebookId === NOTES) throw new Error(tl("Abschnitte gibt es nur in Notizbüchern."));
    newNoteSections.set(notebookId, [...(newNoteSections.get(notebookId) ?? []), name]);
    return { id: `${notebookId}${SEP}${name}`, name };
  }
  const id = Number(notebookId);
  newSections.set(id, [...(newSections.get(id) ?? []), name]);
  return { id: sectionId(id, name), name };
}

/** Renames a section (all its pages or notes); the section's new id. */
export async function renameSection(account: string, section: string, to: string): Promise<string> {
  if (isPersonal(section)) {
    const { notebook, name } = splitNoteSection(section);
    if (!notebook) throw new Error(tl("Abschnitte gibt es nur in Notizbüchern."));
    const id = NOTES + notebook;
    for (const n of (await loadNotes(account)).filter((x) => x.notebook === notebook && x.section === name)) {
      await onduraApi(account, "POST", "/note", {}, { id: n.id, note: { ...n.note, section: to } });
    }
    newNoteSections.set(id, (newNoteSections.get(id) ?? []).map((x) => (x === name ? to : x)));
    await loadNotes(account);
    return `${id}${SEP}${to}`;
  }
  const { notebook, name } = splitSection(section);
  if (pagesOf.get(notebook)?.some((p) => p.section === name)) await onduraApi(account, "POST", "/notebook/section", {}, { notebook, from: name, to });
  newSections.set(notebook, (newSections.get(notebook) ?? []).map((x) => (x === name ? to : x)));
  await loadNotebook(account, notebook);
  return sectionId(notebook, to);
}

/** Turns one of the account's notes into a shared document in its files (the note goes); the document's id. */
export async function noteToDocument(account: string, id: string): Promise<number> {
  const r = await onduraApi<{ doc: number }>(account, "POST", "/note/to-document", {}, { id: noteId(id) });
  await loadNotes(account);
  return r.doc;
}

/** Deletes a shared notebook with its pages (its owners; site notebooks: the site's owners). */
export async function deleteNotebook(account: string, id: string): Promise<void> {
  await onduraApi(account, "POST", "/notebook/delete", {}, { id: Number(id) });
  pagesOf.delete(Number(id));
}

export async function createPage(account: string, section: string, title: string): Promise<OnePageInfo> {
  if (isPersonal(section)) return createNote(account, section, title, "");
  const { notebook, name } = splitSection(section);
  const r = await onduraApi<{ page: Page }>(account, "POST", "/notebook/page", {}, { notebook, title, section: name, body: "" });
  return { id: pageKey(r.page), title, created: iso(r.page.created), modified: iso(r.page.updated), level: 0, order: 0 };
}

async function createNote(account: string, section: string, title: string, body: string): Promise<OnePageInfo> {
  const { notebook, name } = splitNoteSection(section);
  const id = await saveNote(account, undefined, { subject: title, body, notebook, section: name, categories: [] });
  const n = notesOf.get(account)?.find((x) => x.id === id);
  return n ? noteInfo(n) : { id: `${NOTES}:${id}`, title, created: new Date().toISOString(), modified: new Date().toISOString(), level: 0, order: 0 };
}

export async function deletePage(account: string, id: string): Promise<void> {
  if (isPersonal(id)) {
    await onduraApi(account, "POST", "/note/delete", {}, { id: noteId(id) });
    return;
  }
  await onduraApi(account, "POST", "/notebook/page/delete", {}, { id: splitPage(id).page });
}

export async function movePage(account: string, id: string, section: string): Promise<void> {
  if (isPersonal(id)) {
    const n = noteOf(account, id);
    if (!n) throw new Error(tl("Die Notiz gibt es nicht mehr."));
    if (isPersonal(section)) {
      const to = splitNoteSection(section);
      await saveNote(account, n.id, { ...n.note, notebook: to.notebook, section: to.name });
    } else {
      // Into a shared notebook: the note becomes a page there.
      const to = splitSection(section);
      await onduraApi(account, "POST", "/note/to-notebook", {}, { id: n.id, notebook: to.notebook, section: to.name });
      await loadNotebook(account, to.notebook);
    }
    return;
  }
  if (isPersonal(section)) throw new Error(tl("Seiten eines geteilten Notizbuchs bleiben in geteilten Notizbüchern."));
  const p = splitPage(id);
  const to = splitSection(section);
  await onduraApi(account, "POST", "/notebook/page", {}, { notebook: p.notebook, id: p.page, section: to.name, moveTo: to.notebook !== p.notebook ? to.notebook : undefined });
}

export async function pageContent(account: string, id: string): Promise<PageContent> {
  if (isPersonal(id)) {
    const n = noteOf(account, id) ?? (await loadNotes(account), noteOf(account, id));
    if (!n) throw new Error(tl("Die Notiz gibt es nicht mehr."));
    return { title: n.subject, created: iso(n.date), blocks: [{ id: "", html: markdownToHtml(n.body) }] };
  }
  const p = splitPage(id);
  const doc = await invoke<{ name: string; content: string; canWrite: boolean }>("ondura_doc_get", { key: account, id: p.doc });
  const page = pagesOf.get(p.notebook)?.find((x) => x.id === p.page);
  return { title: page?.title ?? doc.name, created: page ? iso(page.created) : "", blocks: [{ id: "", html: markdownToHtml(doc.content) }] };
}

/** Pictures of the server shown through blob URLs; `data-src` keeps where they come from. Drawings (a PNG with its strokes) become drawing areas again. */
export async function inlineImages(account: string, html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  await Promise.all(
    Array.from(doc.querySelectorAll("img")).map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      const m = /^\/mail\/api\/image\/([A-Za-z0-9_-]+)/.exec(src);
      if (!m) return;
      try {
        const blob = await onduraBlob(account, `/image/${m[1]}`);
        const ink = blob.type === "image/png" || !blob.type ? pngText(new Uint8Array(await blob.arrayBuffer()), INK_KEY) : null;
        const drawing = ink ? fromServerInk(ink, src) : null;
        const block = img.parentElement?.tagName === "P" && img.parentElement.childNodes.length === 1 ? img.parentElement : null;
        if (drawing && block) {
          const div = doc.createElement("div");
          div.setAttribute("data-ink", JSON.stringify(drawing));
          block.replaceWith(div);
          return;
        }
        img.setAttribute("src", URL.createObjectURL(blob));
        img.setAttribute("data-src", src);
      } catch {
        /* stays a broken picture */
      }
    }),
  );
  return doc.body.innerHTML;
}

// Drawings are stored as pictures that carry their strokes (a PNG tEXt
// chunk, as the server's web app writes them), so either side can change
// them again. The web app draws on a 1000 × 560 canvas; its highlighter
// strokes are four times as wide as their stored width.
const INK_KEY = "ondura-ink";
const WEB_W = 1000;
const WEB_H = 560;

interface WebStroke {
  c: string;
  w: number;
  m?: boolean;
  p: number[];
}

/** A drawing of the server's format, as a drawing area. */
export function fromServerInk(text: string, src: string): Drawing | null {
  try {
    const strokes = (JSON.parse(text) as { strokes?: WebStroke[] }).strokes;
    if (!Array.isArray(strokes) || !strokes.length) return null;
    const s = strokes.filter((x) => x && Array.isArray(x.p) && typeof x.c === "string").map((x) => ({ c: x.c, w: x.m ? (Number(x.w) || 3) * 4 : Number(x.w) || 3, hl: !!x.m, p: x.p.map(Number) }));
    let bottom = 0;
    for (const x of s) for (let i = 1; i < x.p.length; i += 2) bottom = Math.max(bottom, x.p[i] + x.w);
    return { w: WEB_W, h: Math.min(WEB_H, Math.ceil(bottom + 24)), s, src };
  } catch {
    return null;
  }
}

/** The strokes of a drawing in the server's format (scaled into its canvas). */
export function toServerInk(d: Drawing): string {
  let bottom = 1;
  for (const x of d.s) for (let i = 1; i < x.p.length; i += 2) bottom = Math.max(bottom, x.p[i] + x.w);
  const k = Math.min(WEB_W / d.w, WEB_H / bottom);
  const r = (v: number) => Math.round(v * k);
  return JSON.stringify({ v: 1, strokes: d.s.map((x) => ({ c: x.c, w: Math.max(1, Math.round((x.hl ? x.w / 4 : x.w) * k)), ...(x.hl ? { m: true } : {}), p: x.p.map(r) })) });
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG with a tEXt chunk added before its end (Latin-1 text). */
export function pngWithText(png: Uint8Array, key: string, text: string): Uint8Array {
  const data = new Uint8Array([...new TextEncoder().encode(key), 0, ...Array.from(text, (ch) => ch.charCodeAt(0) & 0xff)]);
  const chunk = new Uint8Array(12 + data.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, data.length);
  chunk.set(new TextEncoder().encode("tEXt"), 4);
  chunk.set(data, 8);
  dv.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  // Before IEND (the last 12 bytes).
  const end = png.length - 12;
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, end));
  out.set(chunk, end);
  out.set(png.subarray(end), end + chunk.length);
  return out;
}

/** The text of a PNG's tEXt chunk with this key. */
export function pngText(png: Uint8Array, key: string): string | null {
  if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) return null;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let p = 8; p + 8 <= png.length; ) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8));
    if (type === "tEXt" && p + 8 + len <= png.length) {
      const d = png.subarray(p + 8, p + 8 + len);
      const z = d.indexOf(0);
      if (z > 0 && String.fromCharCode(...d.subarray(0, z)) === key) return Array.from(d.subarray(z + 1), (x) => String.fromCharCode(x)).join("");
    }
    if (type === "IEND") break;
    p += 12 + len;
  }
  return null;
}

export async function attachment(): Promise<Uint8Array> {
  throw new Error("no attachments");
}

/** Pictures pasted into the page and drawings go to the server first. */
async function uploadPictures(account: string, html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const upload = async (blob: Blob) => (await onduraUpload<{ url: string }>(account, "/image", {}, blob)).url;
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = img.getAttribute("src") ?? "";
    if (img.getAttribute("data-src") || !/^(data:|blob:)/.test(src)) continue;
    const url = await upload(await (await fetch(src)).blob());
    img.setAttribute("data-src", url);
  }
  for (const el of Array.from(doc.body.children)) {
    if (!isDrawing(el.outerHTML)) continue;
    const d = parseDrawing(el.getAttribute("data-ink"));
    if (!d.s.length) {
      el.remove();
      continue;
    }
    // Unchanged drawings keep their picture; changed ones are a new one.
    let url = d.src;
    if (!url) {
      const { png } = await drawingPng(d);
      url = await upload(new Blob([pngWithText(png, INK_KEY, toServerInk(d)) as BlobPart], { type: "image/png" }));
    }
    const p = doc.createElement("p");
    const img = doc.createElement("img");
    img.setAttribute("src", url);
    img.setAttribute("alt", "");
    p.appendChild(img);
    el.replaceWith(p);
  }
  return doc.body.innerHTML;
}

/** Writes the page: its title and its text as Markdown. */
export async function savePage(account: string, id: string, title: string, titleBefore: string, html: string): Promise<void> {
  if (isPersonal(id)) {
    const n = noteOf(account, id);
    if (!n) throw new Error(tl("Die Notiz gibt es nicht mehr."));
    const body = htmlToMarkdown(await uploadPictures(account, html));
    await saveNote(account, n.id, { ...n.note, subject: title, body });
    return;
  }
  const p = splitPage(id);
  if (title !== titleBefore) await onduraApi(account, "POST", "/notebook/page", {}, { notebook: p.notebook, id: p.page, title });
  const md = htmlToMarkdown(await uploadPictures(account, html));
  await invoke("ondura_doc_set", { key: account, id: p.doc, content: md });
  const page = pagesOf.get(p.notebook)?.find((x) => x.id === p.page);
  if (page) page.title = title;
}

// ------------------------------------------------- sharing and templates

export interface NotebookMember {
  userId: number;
  email: string;
  name: string;
  role: "editor" | "viewer" | string;
}

/** Who a notebook is shared with and what the caller may do (site notebooks: their site decides). */
export async function notebookAccess(account: string, notebook: string): Promise<{ role: string; members: NotebookMember[]; me: number; site: boolean; canManage: boolean; ownerName: string }> {
  const r = await onduraApi<{ role: string; members: NotebookMember[]; me: number; notebook: { siteId: number; canManage: boolean; ownerName: string } }>(account, "GET", "/notebook", { id: notebook });
  return { role: r.role, members: r.members, me: r.me, site: r.notebook.siteId > 0, canManage: r.notebook.canManage, ownerName: r.notebook.ownerName };
}

export async function shareNotebook(account: string, notebook: string, email: string, role: "editor" | "viewer"): Promise<NotebookMember[]> {
  return (await onduraApi<{ members: NotebookMember[] }>(account, "POST", "/notebook/member", {}, { notebook: Number(notebook), email, role })).members;
}

export async function unshareNotebook(account: string, notebook: string, user: number): Promise<NotebookMember[]> {
  return (await onduraApi<{ members: NotebookMember[] }>(account, "POST", "/notebook/member/delete", {}, { notebook: Number(notebook), user })).members;
}

export interface PageTemplate {
  id: number;
  name: string;
  body: string;
  notebookId: number;
  canDelete?: boolean;
}

/** The caller's own page templates and those of the notebook. */
export async function pageTemplates(account: string, notebook: string): Promise<{ mine: PageTemplate[]; notebook: PageTemplate[]; canAddToNotebook: boolean }> {
  return onduraApi(account, "GET", "/page-templates", { notebook });
}

/** Saves a page (its Markdown) as a template: the caller's own (`notebook` 0) or the notebook's. */
export async function savePageTemplate(account: string, name: string, body: string, notebook: number): Promise<void> {
  await onduraApi(account, "POST", "/page-template", {}, { name, body, notebook });
}

export async function deletePageTemplate(account: string, id: number): Promise<void> {
  await onduraApi(account, "POST", "/page-template/delete", {}, { id });
}

/** The stored text (Markdown) of a page. */
export async function pageMarkdown(account: string, id: string): Promise<string> {
  if (isPersonal(id)) return noteOf(account, id)?.body ?? "";
  const doc = await invoke<{ content: string }>("ondura_doc_get", { key: account, id: splitPage(id).doc });
  return doc.content;
}

/** A new page that starts with the text of a template. */
export async function createPageFrom(account: string, section: string, title: string, body: string): Promise<OnePageInfo> {
  if (isPersonal(section)) return createNote(account, section, title, body);
  const { notebook, name } = splitSection(section);
  const r = await onduraApi<{ page: Page }>(account, "POST", "/notebook/page", {}, { notebook, title, section: name, body });
  pagesOf.get(notebook)?.push(r.page);
  return { id: pageKey(r.page), title, created: iso(r.page.created), modified: iso(r.page.updated), level: 0, order: 0 };
}
