// The sites of the Ondura Server: pages and news, lists,
// document libraries, a calendar and members. Everything goes through the
// server's API (`/sites`, `/site/…`, `/cloud/…`), see `docs/sites.md` of the
// server.

import type { LibraryView, ViewSpec as LibraryViewSpec } from "./libraryView";
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../lib/api";
import { onduraApi, onduraBlob, onduraUpload } from "../../lib/ondura";

export type Role = "owner" | "editor" | "viewer";
export const canWrite = (r: Role | string) => r === "owner" || r === "editor";

export interface SiteSummary {
  id: number;
  name: string;
  description: string;
  role: Role;
}

export interface Member {
  userId: number;
  email: string;
  name: string;
  role: Role;
}

export interface Library {
  id: number;
  name: string;
  role: Role;
}

export type ColumnKind = "text" | "note" | "number" | "date" | "choice" | "person" | "yesno";

export interface ListColumn {
  id: string;
  name: string;
  kind: ColumnKind;
  choices: string[];
  required: boolean;
  section?: string;
  help?: string;
  default?: unknown;
  /** `<column id>:<value>`: shown only when that column has the value. */
  showIf?: string;
}

export interface SiteList {
  id: number;
  siteId: number;
  name: string;
  columns: ListColumn[];
  items: number;
}

export interface PageSummary {
  id: number;
  title: string;
  news: boolean;
  excerpt: string;
  updated: number;
  updatedBy: string;
  created: number;
  createdBy: string;
}

export interface SiteEvent {
  id: number;
  siteId?: number;
  title: string;
  location: string;
  notes: string;
  start: number;
  end: number;
  allDay: boolean;
  createdBy?: string;
  recurrence?: unknown;
  seriesStart?: number;
  seriesEnd?: number;
  occurrenceStart?: number;
  exceptions?: unknown[];
  attendees?: { email: string; name?: string; status?: string }[];
}

export interface SiteDetails {
  site: { id: number; name: string; description: string; created: number };
  role: Role;
  members: Member[];
  libraries: Library[];
  lists: SiteList[];
  upcoming: SiteEvent[];
  pages: PageSummary[];
}

/** A site kept as a template (its libraries, lists, notebooks and pages). */
export interface SavedSiteTemplate {
  id: number;
  name: string;
  description: string;
  createdByName: string;
  created: number;
  /** Libraries, lists, notebooks, pages. */
  counts: [number, number, number, number];
  canDelete: boolean;
}

/** A conversation of the site (a chat of kind `channel`). */
export interface SiteChannel {
  id: number;
  name: string;
  unread: number;
  last: { author: string; body: string; created: number; deleted: boolean } | null;
}

export interface PageLink {
  title: string;
  url: string;
}

export interface WebPart {
  kind: "text" | "list" | "news" | "events" | "files" | "gallery" | "links" | "people" | "notebook" | "document" | string;
  title: string;
  text: string;
  list: number;
  view: number;
  drive: number;
  folder: number;
  limit: number;
  links: PageLink[];
  people: string[];
  notebook: number;
  item: number;
  height: number;
}

export interface PageSection {
  kind: "one" | "two" | "three" | "left" | "right";
  emphasis: boolean;
  columns: WebPart[][];
}

export interface Page {
  id: number;
  siteId: number;
  title: string;
  news: boolean;
  body: string;
  created: number;
  createdBy: string;
  updated: number;
  updatedBy: string;
  layout?: { sections: PageSection[] } | null;
}

export interface ListItem {
  id: number;
  title: string;
  values: Record<string, unknown>;
  created: number;
  createdBy: string;
  updated: number;
  updatedBy: string;
  comments: number;
  files: number;
}

export interface ViewSpec {
  sort: string;
  descending: boolean;
  q: string;
  filter: string;
  columns: string[];
  group: string;
}

export interface ListViewDef {
  id: number;
  listId: number;
  ownerId: number;
  name: string;
  shared: boolean;
  isDefault: boolean;
  spec: ViewSpec;
}

export interface ItemFile {
  id: number;
  itemId: number;
  name: string;
  contentType: string;
  size: number;
  created: number;
  createdBy: string;
}

export interface ItemComment {
  id: number;
  authorId: number;
  author: string;
  body: string;
  created: number;
}

export interface ItemHistory {
  by: string;
  at: number;
  created: boolean;
  changes: { field: string; from?: unknown; to?: unknown }[];
}

export interface DriveEntry {
  id: number;
  drive: number;
  parent: number | null;
  kind: "folder" | "file" | "doc";
  name: string;
  size: number;
  contentType?: string;
  doc?: number;
  updated: number;
  /** Checked out: only this person can change the file until it is checked in. */
  checkedOut?: { id: number; name: string; email: string; since: number; mine: boolean };
  favorite?: boolean;
  /** In a library that requires approval: the state of the file. */
  approval?: { status: "pending" | "approved" | "rejected" | string; note: string; by: number; at: number; mine: boolean };
  /** A folder with its own permissions. */
  restricted?: boolean;
  /** Values of the library's metadata columns, by column id. */
  fields?: Record<string, string>;
  /** Sensitivity label of the file or folder. */
  label?: FileLabel;
}

/** A metadata column of a document library. */
export interface LibraryColumn {
  id: number;
  name: string;
  kind: "text" | "number" | "date" | "choice" | "yesno";
  choices: string[];
}

/** A sensitivity label of the Ondura Server (set up in the Admin Center). */
export interface FileLabel {
  id: number;
  name: string;
  color: string;
  description: string;
  internalOnly: boolean;
  encrypt: boolean;
}

/** Who may open a folder with its own permissions. */
export interface FolderPermissions {
  restricted: boolean;
  inheritsFrom: { id: number; name: string } | null;
  canManage: boolean;
  entries: { id: number; email: string; name: string; role: Role }[];
}

/** A comment thread or reply on a shared document (anchor in UTF-16 offsets). */
export interface DocComment {
  id: number;
  parent_id: number | null;
  user_id: number;
  author: string;
  email: string;
  start: number;
  end: number;
  quote: string;
  body: string;
  created: number;
  resolved: boolean;
}

export interface DocRevision {
  rev: number;
  email: string;
  name: string;
  ts: number;
  added: number;
  removed: number;
}

export interface CollabDoc {
  name: string;
  revision: number;
  content: string;
  canWrite: boolean;
}

export const emptyPart = (kind: WebPart["kind"]): WebPart => ({ kind, title: "", text: "", list: 0, view: 0, drive: 0, folder: 0, limit: 0, links: [], people: [], notebook: 0, item: 0, height: 0 });

export function sitesApi(key: string) {
  const get = <T>(path: string, query: Record<string, string | number | undefined> = {}) => onduraApi<T>(key, "GET", path, query);
  const post = <T>(path: string, body: unknown) => onduraApi<T>(key, "POST", path, "", body);
  // The server's document API (`/collab/api`): comments and history.
  const collab = <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => (isTauri ? invoke<T>("ondura_collab", { key, method, path, body: body ?? null }) : onduraApi<T>(key, method, `/collab${path}`, "", body));
  return {
    key,
    sites: () => get<{ sites: SiteSummary[] }>("/sites").then((r) => r.sites),
    site: (id: number) => get<SiteDetails>("/site", { id }),
    saveSite: (site: { id?: number; name: string; description: string }) => post<{ id: number }>("/site", site).then((r) => r.id),
    fromTemplate: (template: string, name: string, description: string, lang: string) => post<{ id: number }>("/site/from-template", { template, name, description, lang }).then((r) => r.id),
    deleteSite: (id: number) => post("/site/delete", { id }),
    siteTemplates: () => get<{ templates?: SavedSiteTemplate[] }>("/site/templates").then((r) => r?.templates ?? []),
    saveSiteTemplate: (site: number, name: string, description: string, notebookPages: boolean) => post<{ id: number }>("/site/save-template", { site, name, description, notebookPages }),
    deleteSiteTemplate: (id: number) => post("/site/template/delete", { id }),
    setMember: (site: number, email: string, role: Role) => post<{ members: Member[] }>("/site/member", { site, email, role }).then((r) => r.members),
    removeMember: (site: number, user: number) => post<{ members: Member[] }>("/site/member/delete", { site, user }).then((r) => r.members),
    addLibrary: (site: number, name: string) => post<{ drive: number }>("/site/library", { site, name }).then((r) => r.drive),
    removeLibrary: (site: number, drive: number) => post("/site/library/remove", { site, drive }),

    page: (id: number) => get<{ page: Page; canEdit: boolean }>("/site/page", { id }),
    savePage: (p: { site: number; id?: number; title: string; body: string; news: boolean; layout?: Page["layout"] }) => post<{ id: number }>("/site/page", p).then((r) => r.id),
    deletePage: (id: number) => post("/site/page/delete", { id }),

    list: (id: number) => get<{ list: SiteList; items: ListItem[]; role: Role; views: ListViewDef[]; me: number }>("/site/list", { id }),
    saveList: (l: { site: number; id?: number; name: string; columns: ListColumn[] }) => post<{ id: number; list: SiteList }>("/site/list", l),
    deleteList: (id: number) => post("/site/list/delete", { id }),
    saveItem: (it: { list: number; id?: number; title: string; values: Record<string, unknown> }) => post<{ id: number }>("/site/list/item", it).then((r) => r.id),
    deleteItem: (id: number) => post("/site/list/item/delete", { id }),
    item: (id: number) => get<{ item: ListItem; comments: ItemComment[]; files: ItemFile[]; history: ItemHistory[]; me: number; canModerate: boolean }>("/site/list/item", { id }),
    comment: (item: number, body: string) => post<{ comments: ItemComment[] }>("/site/list/item/comment", { item, body }).then((r) => r.comments),
    deleteComment: (id: number) => post<{ comments: ItemComment[] }>("/site/list/item/comment/delete", { id }).then((r) => r.comments),
    attach: (item: number, file: File) => onduraUpload<{ files: ItemFile[] }>(key, "/site/list/file", { item: String(item), name: file.name }, file).then((r) => r.files),
    deleteFile: (id: number) => post<{ files: ItemFile[] }>("/site/list/file/delete", { id }).then((r) => r.files),
    fileBlob: (f: ItemFile) => onduraBlob(key, `/site/list/file/${f.id}`, f.contentType),
    saveView: (v: { list: number; id?: number; name: string; shared: boolean; isDefault: boolean; spec: ViewSpec }) => post<{ id: number; views: ListViewDef[] }>("/site/list/view", v),
    deleteView: (id: number) => post<{ views: ListViewDef[] }>("/site/list/view/delete", { id }).then((r) => r.views),

    channels: (site: number) => get<{ channels: SiteChannel[] }>("/site/channels", { site }).then((r) => r.channels),
    createChannel: (site: number, name: string) => post<{ id: number }>("/site/channel", { site, name }).then((r) => r.id),
    deleteChannel: (chat: number) => post("/site/channel/delete", { chat }),
    /** The caller's subscription link (server path) to the site calendar. */
    feed: (site: number, renew = false) => post<{ path: string }>("/site/feed", { site, renew }).then((r) => r.path),
    events: (site: number, from: number, to: number) => get<{ events: SiteEvent[]; canEdit: boolean }>("/site/events", { site, from, to }),
    event: (id: number) => get<{ event: SiteEvent; canEdit: boolean }>("/site/event", { id }).then((r) => r.event),
    saveEvent: (site: number, e: SiteEvent) => post<{ id: number }>("/site/event", { site, ...e }).then((r) => r.id),
    deleteEvent: (id: number) => post("/site/event/delete", { id }),
    /** One occurrence of a series: changed, or left out (`delete`). */
    saveOccurrence: (id: number, occurrence: number, change: { title?: string; location?: string; notes?: string; start?: number; end?: number; delete?: boolean }) => post("/site/event/occurrence", { id, occurrence, ...change }),

    items: (drive: number, parent: number | null) => get<{ items: DriveEntry[] }>("/cloud/items", { drive, parent: parent ?? undefined }).then((r) => r.items),
    /** A folder of a library with what the caller may do there. */
    listing: (drive: number, parent: number | null) => get<{ items: DriveEntry[]; canManage: boolean; libraryOwner: boolean; requireApproval: boolean; columns?: LibraryColumn[] }>("/cloud/items", { drive, parent: parent ?? undefined }),
    addColumn: (drive: number, name: string, kind: LibraryColumn["kind"], choices: string[]) => post<{ id: number }>("/cloud/column", { drive, name, kind, choices }),
    deleteColumn: (drive: number, id: number) => post("/cloud/column/delete", { drive, id }),
    /** An empty value clears the field. */
    setField: (item: number, column: number, value: string) => post("/cloud/field", { item, column, value }),
    libraryViews: (drive: number) => get<{ views: LibraryView[]; canShare: boolean }>("/cloud/views", { drive }),
    saveLibraryView: (v: { id?: number; drive: number; name: string; shared: boolean; isDefault: boolean; spec: LibraryViewSpec }) => post<{ id: number; views: LibraryView[] }>("/cloud/view", v),
    deleteLibraryView: (id: number) => post("/cloud/view/delete", { id }),
    librarySettings: (drive: number, requireApproval: boolean) => post("/cloud/library/settings", { drive, require_approval: requireApproval }),
    labels: () => get<{ labels: FileLabel[] }>("/labels").then((r) => r.labels),
    /** `null` takes the label off. */
    setLabel: (item: number, label: number | null) => post("/cloud/label", { item, label }),
    checkOut: (item: number) => post("/cloud/checkout", { item }),
    checkIn: (item: number) => post("/cloud/checkin", { item }),
    setFavorite: (item: number, on: boolean) => post("/cloud/favorite", { item, on }),
    review: (item: number, approve: boolean, note: string) => post("/cloud/review", { item, approve, note }),
    permissions: (item: number) => get<FolderPermissions>("/cloud/permissions", { item }),
    setRestricted: (item: number, restricted: boolean) => post("/cloud/permissions/restrict", { item, restricted }),
    setPermission: (item: number, email: string, role: Role) => post("/cloud/permissions/set", { item, email, role }),
    removePermission: (item: number, user: number) => post("/cloud/permissions/remove", { item, user }),
    createFolder: (drive: number, parent: number | null, name: string) => post<{ id: number }>("/cloud/folder", { drive, parent, name, existing: true }).then((r) => r.id),
    createDoc: (drive: number, parent: number | null, name: string) => post<{ id: number; doc: number }>("/cloud/doc", { drive, parent, name }),
    upload: (drive: number, parent: number | null, file: File) => onduraUpload<{ id: number }>(key, "/cloud/upload", { drive: String(drive), ...(parent ? { parent: String(parent) } : {}), name: file.name }, file),
    deleteEntry: (item: number) => post("/cloud/delete", { item }),
    rename: (item: number, name: string) => post("/cloud/rename", { item, name, taken: "number" }),
    trash: (drive: number) => get<{ items: DriveEntry[]; binDays: number }>("/cloud/trash", { drive }),
    restore: (item: number) => post("/cloud/trash/restore", { item }),
    purge: (item: number) => post("/cloud/trash/delete", { item }),
    emptyTrash: (drive: number) => post("/cloud/trash/empty", { drive }),
    versions: (item: number) => get<{ versions: { id: number; size: number; created: number; by: string }[] }>("/cloud/versions", { item }).then((r) => r.versions),
    restoreVersion: (item: number, version: number) => post("/cloud/version/restore", { item, version }),
    links: (item: number) => get<{ links: { token: string; canWrite: boolean; created: number; expires: number | null; hasPassword: boolean }[] }>("/cloud/links", { item }).then((r) => r.links),
    createLink: (item: number, write: boolean, expiresDays: number, password: string) => post<{ token: string }>("/cloud/link", { item, write, expires_days: expiresDays, password: password || null }).then((r) => r.token),
    revokeLink: (token: string) => post("/cloud/link/revoke", { token }),
    /** Changes a link: what it allows and its expiry (from now); a password `""` removes it, `undefined` keeps it. */
    updateLink: (token: string, write: boolean, expiresDays: number, password?: string) => post("/cloud/link/update", { token, write, expires_days: expiresDays, password }),
    blob: (e: DriveEntry) => onduraBlob(key, `/cloud/download/${e.id}`, e.contentType ?? ""),

    doc: (id: number): Promise<CollabDoc> => (isTauri ? invoke<CollabDoc>("ondura_doc_get", { key, id }) : onduraApi<CollabDoc>(key, "GET", `/collab/doc/${id}`)),
    comments: (id: number) => collab<{ comments: DocComment[] }>("GET", `/docs/${id}/comments`).then((r) => r.comments),
    addComment: (id: number, c: { start: number; end: number; body: string; parent?: number | null }) => collab<{ id: number; noAccess: string[] }>("POST", `/docs/${id}/comments`, c),
    resolveComment: (id: number, cid: number, resolved: boolean) => collab("POST", `/docs/${id}/comments/${cid}/resolve`, { resolved }),
    deleteDocComment: (id: number, cid: number) => collab("DELETE", `/docs/${id}/comments/${cid}`),
    history: (id: number) => collab<{ history: DocRevision[] }>("GET", `/docs/${id}/history`).then((r) => r.history),
    contentAt: (id: number, rev: number) => collab<{ content: string }>("GET", `/docs/${id}/at/${rev}`).then((r) => r.content),
    /** Saves the document as `format` (docx, md, html, txt) at `target`. */
    exportDoc: (id: number, format: string, target: string) => invoke("ondura_collab_export", { key, id, format, target }),
    setDoc: (id: number, content: string): Promise<number> => (isTauri ? invoke<number>("ondura_doc_set", { key, id, content }) : onduraApi<number>(key, "POST", `/collab/doc/${id}`, "", content)),
  };
}

export type SitesApi = ReturnType<typeof sitesApi>;

/** Path of a library file for the office apps (see src-tauri/src/cloud.rs). */
export function cloudPath(key: string, e: DriveEntry): string {
  const enc = (s: string) => s.replace(/%/g, "%25").replace(/\//g, "%2F");
  return `onedrive://${enc(key)}/${enc(String(e.drive))}/${enc(`${e.id}@${e.parent ?? ""}`)}/${enc(e.name)}`;
}

/** The office app for a file name, if Ondura opens it. */
export function officeAppFor(name: string): "text" | "sheets" | "slides" | "pdf" | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["docx", "odt"].includes(ext)) return "text";
  if (["xlsx", "xlsm", "ods"].includes(ext)) return "sheets";
  if (["pptx", "odp"].includes(ext)) return "slides";
  if (ext === "pdf") return "pdf";
  return null;
}

/** The value of a column as text (for filters, sorting and conditions). */
export function valueText(c: ListColumn | undefined, v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return String(v);
  if (typeof v === "string") return v;
  if (c?.kind === "yesno") return String(v === true);
  return String(v);
}

/** Whether a field is shown in the item form for these values (`showIf`). */
export function fieldShown(cols: ListColumn[], c: ListColumn, values: Record<string, unknown>): boolean {
  const i = c.showIf?.indexOf(":") ?? -1;
  if (!c.showIf || i < 0) return true;
  const col = c.showIf.slice(0, i);
  const other = cols.find((o) => o.id === col);
  return !other || valueText(other, values[col]) === c.showIf.slice(i + 1);
}

/** Items of a list as a view shows them: searched, filtered, sorted. */
export function applyView(items: ListItem[], cols: ListColumn[], spec: ViewSpec | null): ListItem[] {
  if (!spec) return items;
  let out = items;
  const words = spec.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) out = out.filter((it) => words.every((w) => [it.title, ...cols.map((c) => valueText(c, it.values[c.id]))].some((t) => t.toLowerCase().includes(w))));
  const f = spec.filter.indexOf(":");
  if (spec.filter && f > 0) {
    const col = cols.find((c) => c.id === spec.filter.slice(0, f));
    const want = spec.filter.slice(f + 1);
    if (col) out = out.filter((it) => valueText(col, it.values[col.id]) === want);
  }
  if (spec.sort) {
    const col = cols.find((c) => c.id === spec.sort);
    const key = (it: ListItem): string | number => (spec.sort === "title" ? it.title.toLowerCase() : spec.sort === "updated" ? it.updated : col?.kind === "number" ? Number(it.values[col.id] ?? -Infinity) : valueText(col, it.values[spec.sort]).toLowerCase());
    out = [...out].sort((a, b) => {
      const x = key(a);
      const y = key(b);
      const r = x < y ? -1 : x > y ? 1 : 0;
      return spec.descending ? -r : r;
    });
  }
  return out;
}

/** A new column id, unique in the list. */
export function newColumnId(cols: ListColumn[]): string {
  let n = cols.length + 1;
  while (cols.some((c) => c.id === `c${n}`)) n++;
  return `c${n}`;
}
