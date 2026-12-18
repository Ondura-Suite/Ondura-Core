// Demo archive for the browser preview (`npm run dev`), standing in for the
// Ondura Server.

import { setOnduraMock } from "../../lib/ondura";
import type { Doc, Label } from "./api";

const now = Math.floor(Date.now() / 1000);
let nextLabel = 100;

const label = (id: number, kind: Label["kind"], name: string, extra: Partial<Label> = {}): Label => ({ id, ownerId: 1, kind, name, color: "", match: "", algorithm: "auto", insensitive: true, inbox: false, docs: 0, ...extra });
const labels: Label[] = [
  label(1, "tag", "Posteingang", { color: "#4a62d2", algorithm: "none", inbox: true }),
  label(2, "correspondent", "Stadtwerke Musterstadt"),
  label(3, "correspondent", "Finanzamt Musterstadt", { algorithm: "any", match: "finanzamt" }),
  label(4, "correspondent", "Krankenkasse Gesund"),
  label(10, "type", "Rechnung", { match: "rechnung rechnungsnummer invoice" }),
  label(11, "type", "Bescheid", { match: "bescheid rechtsbehelfsbelehrung" }),
  label(12, "type", "Vertrag", { match: "vertrag vertragsnummer" }),
  label(20, "tag", "Steuer", { color: "#d64545", match: "steuer finanzamt" }),
  label(21, "tag", "Energie", { color: "#d4a017", match: "strom gas" }),
  label(22, "tag", "Gesundheit", { color: "#c2417e" }),
  label(23, "tag", "Wichtig", { color: "#e07a1f" }),
];

const doc = (id: number, title: string, created: string, correspondent: number, type: number, tags: number[], extra: Partial<Doc> = {}): Doc => ({
  id, ownerId: 1, title, fileName: `${title}.pdf`, contentType: "application/pdf", size: 84_000 + id * 977, created, added: now - id * 86400, modified: now - id * 86400, addedBy: 1,
  correspondent, type, tags, asn: 0, note: "", state: "ready", auto: "", source: "upload", deleted: 0, role: "owner", preview: false, ...extra,
});
const docs: Doc[] = [
  doc(1, "Stromrechnung Dezember", "2026-12-04", 2, 10, [1, 21], { auto: { correspondent: 2, type: 10, tags: [21], how: { correspondent: "learned", type: "learned", tag21: "hint" }, score: { correspondent: 96, type: 91, tag21: 100 } } }),
  doc(2, "Einkommensteuerbescheid 2025", "2026-11-18", 3, 11, [1, 20], { auto: { correspondent: 3, type: 11, tags: [20], how: { correspondent: "rule", type: "hint", tag20: "hint" }, score: {} } }),
  doc(3, "Beitragsbescheid 2027", "2026-11-02", 4, 11, [22]),
  doc(4, "Stromrechnung November", "2026-11-03", 2, 10, [21], { asn: 12 }),
  doc(5, "Mietvertrag Wohnung", "2021-06-01", 0, 12, [23], { asn: 3, note: "Original im Ordner Haus" }),
  doc(6, "Stromrechnung Oktober", "2026-10-04", 2, 10, [21], { asn: 11 }),
  doc(7, "Scan_0001", "2026-10-04", 2, 10, [1, 21], { dupOf: 6 }),
];
const content = (d: Doc) => `${d.title}\n\nMusterstadt, ${d.created}\n\nSehr geehrte Damen und Herren,\nanbei erhalten Sie die Unterlagen.`;

const json = (b: unknown) => (b ?? {}) as Record<string, unknown>;
const counted = () => labels.map((l) => ({ ...l, docs: docs.filter((d) => !d.deleted && (d.correspondent === l.id || d.type === l.id || d.tags.includes(l.id))).length }));

export function installArchiveDemo() {
  setOnduraMock((method, path, query, body) => {
    const b = json(body);
    const q = new URLSearchParams(query);
    if (path === "/dms/archives")
      return { archives: [{ ownerId: 1, ownerName: "Niklas Linz", ownerEmail: "niklas@mirranet.de", role: "owner", docs: docs.filter((d) => !d.deleted).length, inbox: docs.filter((d) => !d.deleted && d.tags.includes(1)).length, dups: docs.filter((d) => !d.deleted && d.dupOf).length }], sharedDocs: 0, ocr: true, preview: true };
    if (path === "/dms/docs") {
      let list = docs.filter((d) => (q.get("trash") ? d.deleted : !d.deleted));
      if (q.get("inbox")) list = list.filter((d) => d.tags.includes(1));
      if (q.get("dups")) list = list.filter((d) => d.dupOf);
      const word = (q.get("q") || "").toLowerCase();
      if (word) list = list.filter((d) => d.title.toLowerCase().includes(word));
      for (const k of ["correspondent", "type"] as const) if (q.get(k)) list = list.filter((d) => d[k] === Number(q.get(k)));
      for (const t of (q.get("tags") || "").split(",").filter(Boolean)) list = list.filter((d) => d.tags.includes(Number(t)));
      return { docs: list, total: list.length };
    }
    if (path === "/dms/doc" && method === "GET") {
      const d = docs.find((x) => x.id === Number(q.get("id")))!;
      return { ...d, content: content(d), inArchive: true, canShare: true, ownerName: "Niklas Linz", addedByName: "Niklas Linz" };
    }
    if (path === "/dms/doc" && method === "POST") {
      const d = docs.find((x) => x.id === b.id)!;
      for (const k of ["title", "created", "note", "asn", "correspondent", "type", "tags"] as const) if (b[k] !== undefined) Object.assign(d, { [k]: b[k] });
      return d;
    }
    if (path === "/dms/doc/delete") return Object.assign(docs.find((x) => x.id === b.id)!, { deleted: now }), {};
    if (path === "/dms/doc/restore") return Object.assign(docs.find((x) => x.id === b.id)!, { deleted: 0 }), {};
    if (path === "/dms/bulk") {
      for (const d of docs.filter((x) => (b.ids as number[]).includes(x.id))) {
        if (b.delete) d.deleted = now;
        if (b.restore) d.deleted = 0;
        if (b.done) d.tags = d.tags.filter((t) => t !== 1);
        if (b.inbox && !d.tags.includes(1)) d.tags = [1, ...d.tags];
        if (typeof b.correspondent === "number") d.correspondent = b.correspondent;
        if (typeof b.type === "number") d.type = b.type;
        if (typeof b.created === "string") d.created = b.created;
        for (const t of (b.addTags as number[] | undefined) ?? []) if (!d.tags.includes(t)) d.tags.push(t);
        d.tags = d.tags.filter((t) => !((b.removeTags as number[] | undefined) ?? []).includes(t));
      }
      return { changed: (b.ids as number[]).length };
    }
    if (path === "/dms/duplicates/delete") {
      const dups = docs.filter((d) => !d.deleted && d.dupOf);
      for (const d of dups) d.deleted = now;
      return { removed: dups.length };
    }
    if (path === "/dms/labels") return { labels: counted(), role: "owner" };
    if (path === "/dms/label") {
      const existing = labels.find((l) => l.id === b.id);
      const l = existing ?? label(nextLabel++, b.kind as Label["kind"], "");
      Object.assign(l, { name: b.name, color: b.color ?? "", match: b.match ?? "", algorithm: b.algorithm ?? "auto", insensitive: b.insensitive ?? true, inbox: !!b.inbox });
      if (!existing) labels.push(l);
      return { label: l };
    }
    if (path === "/dms/label/delete") return labels.splice(labels.findIndex((l) => l.id === b.id), 1), {};
    if (path === "/dms/defaults") return { added: 0, labels: counted() };
    if (path === "/dms/shares" || path === "/dms/share" || path === "/dms/share/delete") return { shares: [{ userId: 2, email: "anna@mirranet.de", name: "Anna Becker", role: "viewer" }] };
    if (path === "/dms/learning" || path === "/dms/learn")
      return { active: true, docs: 5, minDocs: 3, hits: 7, misses: 1, pending: 0, ocr: true, trained: now - 600, correspondent: { labels: 3, accuracy: 100, checked: 5 }, type: { labels: 3, accuracy: 80, checked: 5 }, tags: { labels: 4, accuracy: 90, checked: 20 } };
    if (path === "/dms/next-asn") return { asn: 13 };
    if (path === "/dms/doc/reassign") return docs.find((x) => x.id === b.id);
    if (path === "/dms/upload") return doc(docs.length + 1, String(q.get("name") || "Dokument"), "", 0, 0, [1]);
    throw new Error("demo");
  });
}
