// The document archive on the Ondura Server (`/api/v1/dms/…`, see
// Ondura-Server `crates/server/src/webmail/dms_api.rs`). The web app's
// Archive uses the same endpoints, so both show the same archive.

import { onduraApi, onduraBlob, onduraDownloadTo, onduraUpload } from "../../lib/ondura";
import { LANG } from "../../lib/i18n";

export type Kind = "correspondent" | "type" | "tag";
export type Algorithm = "auto" | "any" | "all" | "literal" | "regex" | "fuzzy" | "none";
export type Role = "owner" | "editor" | "viewer";

export interface Label {
  id: number;
  ownerId: number;
  kind: Kind;
  name: string;
  color: string;
  match: string;
  algorithm: Algorithm;
  insensitive: boolean;
  inbox: boolean;
  docs: number;
}

export interface Auto {
  correspondent?: number;
  type?: number;
  tags?: number[];
  how?: Record<string, "rule" | "learned" | "hint">;
  score?: Record<string, number>;
}

export interface Doc {
  id: number;
  ownerId: number;
  title: string;
  fileName: string;
  contentType: string;
  size: number;
  /** YYYY-MM-DD or "" */
  created: string;
  added: number;
  modified: number;
  addedBy: number;
  correspondent: number;
  type: number;
  tags: number[];
  asn: number;
  note: string;
  state: "new" | "ocr" | "ready";
  auto: Auto | "";
  source: "upload" | "files" | "mail" | string;
  deleted: number;
  /** The same file is in the archive already, as this older document: this one is a duplicate. */
  dupOf?: number;
  role: Role;
  preview: boolean;
  // Only from `doc`:
  content?: string;
  names?: { correspondent: { id: number; name: string } | null; type: { id: number; name: string } | null; tags: { id: number; name: string; color: string }[] };
  ownerName?: string;
  addedByName?: string;
  inArchive?: boolean;
  canShare?: boolean;
}

export interface Archive {
  ownerId: number;
  ownerName: string;
  ownerEmail: string;
  role: Role;
  docs: number;
  inbox: number;
  /** Duplicates in the archive. */
  dups?: number;
}

export interface Share {
  userId: number;
  email: string;
  name: string;
  role: "viewer" | "editor";
}

export interface Group {
  labels: number;
  accuracy: number | null;
  checked: number;
}

export interface Learning {
  active: boolean;
  docs: number;
  minDocs: number;
  hits: number;
  misses: number;
  pending: number;
  ocr: boolean;
  trained: number;
  vocabulary?: number;
  correspondent: Group | null;
  type: Group | null;
  tags: Group | null;
}

export interface Query {
  archive: number;
  q?: string;
  correspondent?: number;
  type?: number;
  tags?: number[];
  inbox?: boolean;
  trash?: boolean;
  /** Only duplicates. */
  dups?: boolean;
  sort?: "created" | "added" | "title" | "asn" | "correspondent";
  asc?: boolean;
  offset?: number;
  limit?: number;
}

export interface DocChange {
  id: number;
  title?: string;
  created?: string;
  correspondent?: number;
  type?: number;
  tags?: number[];
  asn?: number;
  note?: string;
}

export interface LabelChange {
  archive: number;
  id?: number;
  kind: Kind;
  name: string;
  color?: string;
  match?: string;
  algorithm?: Algorithm;
  insensitive?: boolean;
  inbox?: boolean;
}

/** One change for many documents. */
export interface Bulk {
  ids: number[];
  done?: boolean;
  /** Back into the inbox. */
  inbox?: boolean;
  reassign?: boolean;
  delete?: boolean;
  restore?: boolean;
  purge?: boolean;
  addTags?: number[];
  removeTags?: number[];
  correspondent?: number;
  type?: number;
  /** YYYY-MM-DD, or "" to clear. */
  created?: string;
}

export function archiveApi(key: string) {
  const get = <T,>(path: string, query: Record<string, string | number | undefined> = {}) => onduraApi<T>(key, "GET", path, query);
  const post = <T,>(path: string, body: unknown) => onduraApi<T>(key, "POST", path, "", body);
  return {
    archives: () => get<{ archives: Archive[]; sharedDocs: number; ocr: boolean; preview: boolean }>("/dms/archives"),
    docs: (q: Query) =>
      get<{ docs: Doc[]; total: number }>("/dms/docs", {
        archive: q.archive,
        q: q.q || undefined,
        correspondent: q.correspondent,
        type: q.type,
        tags: q.tags?.length ? q.tags.join(",") : undefined,
        inbox: q.inbox ? 1 : undefined,
        trash: q.trash ? 1 : undefined,
        dups: q.dups ? 1 : undefined,
        sort: q.sort,
        asc: q.asc ? 1 : undefined,
        offset: q.offset,
        limit: q.limit,
      }),
    sharedDocs: () => get<{ docs: Doc[]; total: number }>("/dms/docs", { shared: 1 }),
    doc: (id: number) => get<Doc>("/dms/doc", { id }),
    save: (c: DocChange) => post<Doc>("/dms/doc", c),
    remove: (id: number) => post("/dms/doc/delete", { id }),
    restore: (id: number) => post("/dms/doc/restore", { id }),
    purge: (id: number) => post("/dms/doc/purge", { id }),
    emptyTrash: (archive: number) => post("/dms/trash/empty", { archive }),
    reassign: (id: number) => post<Doc>("/dms/doc/reassign", { id }),
    bulk: (b: Bulk) => post<{ changed: number }>("/dms/bulk", b),
    /** Duplicates to the bin; the oldest copy of each file stays. */
    deleteDuplicates: (archive: number) => post<{ removed: number }>("/dms/duplicates/delete", { archive }),
    /** The archive's labels; one's own archive gets its starter set the first time. */
    labels: (archive: number) => get<{ labels: Label[]; role: Role }>("/dms/labels", { archive, lang: LANG }),
    saveLabel: (l: LabelChange) => post<{ label: Label }>("/dms/label", l),
    removeLabel: (id: number) => post("/dms/label/delete", { id }),
    defaults: (archive: number) => post<{ added: number; labels: Label[] }>("/dms/defaults", { archive, lang: LANG }),
    shares: (doc: number) => get<{ shares: Share[] }>("/dms/shares", { doc: doc || undefined }),
    share: (doc: number, email: string, role: "viewer" | "editor") => post<{ shares: Share[] }>("/dms/share", { doc, email, role }),
    unshare: (doc: number, user: number, archive = 0) => post<{ shares: Share[] }>("/dms/share/delete", { doc, user, archive }),
    learning: (archive: number) => get<Learning>("/dms/learning", { archive }),
    learn: (archive: number) => post<Learning>("/dms/learn", { archive }),
    nextAsn: (archive: number) => get<{ asn: number }>("/dms/next-asn", { archive }),
    upload: (archive: number, file: File) => onduraUpload<Doc>(key, "/dms/upload", { archive: String(archive), lang: LANG, name: file.name }, file),
    fileBlob: (id: number) => onduraBlob(key, `/dms/file/${id}`),
    fileTo: (id: number, target: string) => onduraDownloadTo(key, `/dms/file/${id}`, target, "download=1"),
  };
}

export type ArchiveApi = ReturnType<typeof archiveApi>;
