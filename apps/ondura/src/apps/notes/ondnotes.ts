// Shared notebooks of the Ondura Server, with the functions of onenote.ts
// that Ondura Notizen uses. A notebook's sections are the section names of
// its pages; each page is a collaborative Markdown document (markdown.ts
// converts it for the editor), written back as a whole and merged on the
// server with what others edit at the same time.
//
// Ids: a section is `<notebook>\u0001<name>`, a page `<notebook>:<page>:<doc>`.

import { invoke } from "@tauri-apps/api/core";
import { onduraApi, onduraBlob, onduraUpload } from "../../lib/ondura";
import { drawingPng, isDrawing, parseDrawing } from "./drawing";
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

export async function notebooks(account: string): Promise<OneNotebook[]> {
  const r = await onduraApi<{ notebooks: { id: number; name: string; siteName?: string }[] }>(account, "GET", "/notebooks");
  return Promise.all(
    r.notebooks.map(async (n) => {
      const pages = await loadNotebook(account, n.id).catch(() => [] as Page[]);
      return { id: String(n.id), name: n.siteName ? `${n.name} (${n.siteName})` : n.name, sections: sectionsOf(n.id, pages) };
    }),
  );
}

export async function pages(account: string, section: string): Promise<OnePageInfo[]> {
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
  const id = Number(notebookId);
  newSections.set(id, [...(newSections.get(id) ?? []), name]);
  return { id: sectionId(id, name), name };
}

export async function createPage(account: string, section: string, title: string): Promise<OnePageInfo> {
  const { notebook, name } = splitSection(section);
  const r = await onduraApi<{ page: Page }>(account, "POST", "/notebook/page", {}, { notebook, title, section: name, body: "" });
  return { id: pageKey(r.page), title, created: iso(r.page.created), modified: iso(r.page.updated), level: 0, order: 0 };
}

export async function deletePage(account: string, id: string): Promise<void> {
  await onduraApi(account, "POST", "/notebook/page/delete", {}, { id: splitPage(id).page });
}

export async function movePage(account: string, id: string, section: string): Promise<void> {
  const p = splitPage(id);
  const to = splitSection(section);
  await onduraApi(account, "POST", "/notebook/page", {}, { notebook: p.notebook, id: p.page, section: to.name, moveTo: to.notebook !== p.notebook ? to.notebook : undefined });
}

export async function pageContent(account: string, id: string): Promise<PageContent> {
  const p = splitPage(id);
  const doc = await invoke<{ name: string; content: string; canWrite: boolean }>("ondura_doc_get", { key: account, id: p.doc });
  const page = pagesOf.get(p.notebook)?.find((x) => x.id === p.page);
  return { title: page?.title ?? doc.name, created: page ? iso(page.created) : "", blocks: [{ id: "", html: markdownToHtml(doc.content) }] };
}

/** Pictures of the server shown through blob URLs; `data-src` keeps where they come from. */
export async function inlineImages(account: string, html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  await Promise.all(
    Array.from(doc.querySelectorAll("img")).map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      const m = /^\/mail\/api\/image\/([A-Za-z0-9_-]+)/.exec(src);
      if (!m) return;
      try {
        img.setAttribute("src", URL.createObjectURL(await onduraBlob(account, `/image/${m[1]}`)));
        img.setAttribute("data-src", src);
      } catch {
        /* stays a broken picture */
      }
    }),
  );
  return doc.body.innerHTML;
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
    const { png } = await drawingPng(d);
    const url = await upload(new Blob([png as BlobPart], { type: "image/png" }));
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
  const doc = await invoke<{ content: string }>("ondura_doc_get", { key: account, id: splitPage(id).doc });
  return doc.content;
}

/** A new page that starts with the text of a template. */
export async function createPageFrom(account: string, section: string, title: string, body: string): Promise<OnePageInfo> {
  const { notebook, name } = splitSection(section);
  const r = await onduraApi<{ page: Page }>(account, "POST", "/notebook/page", {}, { notebook, title, section: name, body });
  pagesOf.get(notebook)?.push(r.page);
  return { id: pageKey(r.page), title, created: iso(r.page.created), modified: iso(r.page.updated), level: 0, order: 0 };
}
