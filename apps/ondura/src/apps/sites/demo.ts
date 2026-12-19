// Demo data of Ondura Sites for the browser preview (no Ondura Server).

import type { LibraryView } from "./libraryView";
import { setOnduraMock } from "../../lib/ondura";
import type { DriveEntry, ListItem, Member, Page, SiteList, SiteEvent } from "./api";

const now = Math.floor(Date.now() / 1000);
const day = 86_400;
const members: Member[] = [
  { userId: 1, email: "niklas@mirranet.de", name: "Niklas Linz", role: "owner" },
  { userId: 2, email: "anna@mirranet.de", name: "Anna Becker", role: "editor" },
  { userId: 3, email: "max@mirranet.de", name: "Max Schmidt", role: "viewer" },
];
const tasks: SiteList = {
  id: 11,
  siteId: 1,
  name: "Aufgaben",
  items: 3,
  columns: [
    { id: "c1", name: "Status", kind: "choice", choices: ["Offen", "In Arbeit", "Erledigt"], required: true },
    { id: "c2", name: "Fällig", kind: "date", choices: [], required: false },
    { id: "c3", name: "Zuständig", kind: "person", choices: [], required: false },
    { id: "c4", name: "Wichtig", kind: "yesno", choices: [], required: false },
    { id: "c5", name: "Notizen", kind: "note", choices: [], required: false },
  ],
};
let nextId = 100;
const item = (title: string, values: Record<string, unknown>, ago: number): ListItem => ({ id: nextId++, title, values, created: now - ago, createdBy: "Niklas Linz", updated: now - ago, updatedBy: "Niklas Linz", comments: 0, files: 0 });
const items: ListItem[] = [
  item("Neuen Mailserver einrichten", { c1: "In Arbeit", c2: "2026-12-05", c3: "max@mirranet.de", c4: true }, 3 * day),
  item("Backups prüfen", { c1: "Offen", c2: "2026-12-10", c3: "anna@mirranet.de" }, day),
  item("Lizenzen verlängern", { c1: "Erledigt", c3: "niklas@mirranet.de" }, 9 * day),
];
const pages: Page[] = [
  {
    id: 21,
    siteId: 1,
    title: "Startseite",
    news: false,
    body: "",
    created: now - 30 * day,
    createdBy: "Niklas Linz",
    updated: now - 2 * day,
    updatedBy: "Anna Becker",
    layout: {
      sections: [
        {
          kind: "left",
          emphasis: false,
          columns: [
            [
              {
                kind: "text",
                title: "",
                text: "## Willkommen im Team MirraNET\n\nHier finden Sie **Dokumente**, Aufgaben und Termine des Teams.\n\n- Fragen zur IT: [IT-Kanal](https://mirranet.de)\n- Urlaub bitte im Kalender eintragen",
                list: 0,
                view: 0,
                drive: 0,
                folder: 0,
                limit: 0,
                links: [],
                people: [],
                notebook: 0,
                item: 0,
                height: 0,
              },
            ],
            [{ kind: "events", title: "Termine", text: "", list: 0, view: 0, drive: 0, folder: 0, limit: 3, links: [], people: [], notebook: 0, item: 0, height: 0 }],
          ],
        },
        {
          kind: "two",
          emphasis: true,
          columns: [
            [{ kind: "list", title: "Offene Aufgaben", text: "", list: 11, view: 0, drive: 0, folder: 0, limit: 5, links: [], people: [], notebook: 0, item: 0, height: 0 }],
            [{ kind: "people", title: "Team", text: "", list: 0, view: 0, drive: 0, folder: 0, limit: 6, links: [], people: [], notebook: 0, item: 0, height: 0 }],
          ],
        },
        { kind: "one", emphasis: false, columns: [[{ kind: "files", title: "Dokumente", text: "", list: 0, view: 0, drive: 31, folder: 0, limit: 5, links: [], people: [], notebook: 0, item: 0, height: 0 }]] },
      ],
    },
  },
  { id: 22, siteId: 1, title: "Neuer Mailserver ab Dezember", news: true, body: "Ab dem **1. Dezember** läuft die Post über den neuen Server. Bitte die App-Kennwörter neu anlegen.", created: now - 2 * day, createdBy: "Max Schmidt", updated: now - 2 * day, updatedBy: "Max Schmidt" },
  {
    id: 23,
    siteId: 1,
    title: "Richtlinien",
    news: false,
    body: "## Passwörter\n\nMindestens 14 Zeichen, mit Zwei-Faktor-Anmeldung.\n\n## Geräte\n\n1. Bildschirmsperre nach 5 Minuten\n2. Updates sofort installieren",
    created: now - 20 * day,
    createdBy: "Niklas Linz",
    updated: now - 10 * day,
    updatedBy: "Niklas Linz",
  },
];
const events: SiteEvent[] = [
  { id: 41, siteId: 1, title: "Teambesprechung", location: "Raum 2", notes: "", start: now + 2 * day, end: now + 2 * day + 3600, allDay: false },
  { id: 42, siteId: 1, title: "Wartungsfenster", location: "", notes: "Server-Updates", start: now + 6 * day, end: now + 6 * day + 7200, allDay: false },
];
const files: DriveEntry[] = [
  { id: 50, drive: 30, parent: null, kind: "doc", name: "Einkaufsliste", size: 0, doc: 61, updated: now - day },
  { id: 51, drive: 31, parent: null, kind: "folder", name: "Verträge", size: 0, updated: now - 5 * day },
  { id: 56, drive: 31, parent: null, kind: "folder", name: "Allgemein", size: 0, updated: now - 2 * day },
  { id: 57, drive: 31, parent: null, kind: "folder", name: "Vertrieb", size: 0, updated: now - day },
  { id: 58, drive: 31, parent: 57, kind: "file", name: "Messeplanung Februar.pptx", size: 2_480_000, contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", updated: now - 5400 },
  { id: 59, drive: 31, parent: 57, kind: "file", name: "Preisliste 2027.xlsx", size: 61_300, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", updated: now - 3 * day },
  { id: 60, drive: 31, parent: 57, kind: "file", name: "Angebot Contoso.docx", size: 38_900, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", updated: now - 7 * day },
  { id: 52, drive: 31, parent: null, kind: "doc", name: "Teamnotizen", size: 0, doc: 61, updated: now - day },
  { id: 53, drive: 31, parent: null, kind: "file", name: "Angebot Müller.docx", size: 48_200, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", updated: now - 3 * day },
  { id: 54, drive: 31, parent: null, kind: "file", name: "Budget 2027.xlsx", size: 22_100, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", updated: now - 7 * day },
  { id: 55, drive: 31, parent: 51, kind: "file", name: "Rahmenvertrag.pdf", size: 310_000, contentType: "application/pdf", updated: now - 40 * day },
];
let doc = "# Teamnotizen\n\n- [ ] Termine für Januar abstimmen\n- [x] Neue Laptops bestellt\n\nNächstes Treffen: **Donnerstag**.";
const json = (b: unknown) => (typeof b === "object" && b ? (b as Record<string, unknown>) : {});

let libraryViews: LibraryView[] = [{ id: 1, driveId: 31, name: "Freigegeben", shared: true, isDefault: false, ownerId: 1, spec: { sort: "modified", descending: true, filter: "2:Freigegeben", grid: false, columns: [2] } }];

/** The demo answers of Sites; Meet's demo uses them for a channel's Files tab. */
export function sitesDemo(method: string, path: string, query: string, body: unknown): unknown {
  {
    const q = new URLSearchParams(query);
    const b = json(body);
    if (path === "/sites")
      return {
        sites: [
          { id: 1, name: "Team MirraNET", description: "Dokumente, Aufgaben und Termine des Teams", role: "owner" },
          { id: 2, name: "Projekt Umzug", description: "Umzug ins neue Büro", role: "editor" },
        ],
      };
    if (path === "/site" && method === "GET")
      return {
        site: { id: +q.get("id")!, name: q.get("id") === "2" ? "Projekt Umzug" : "Team MirraNET", description: "Dokumente, Aufgaben und Termine des Teams", created: now - 60 * day },
        role: "owner",
        members,
        libraries: [{ id: 31, name: "Dokumente", role: "owner" }],
        lists: [{ ...tasks, items: items.length }],
        upcoming: events,
        pages: pages.map((p) => ({ id: p.id, title: p.title, news: p.news, excerpt: p.body.replace(/[#*]/g, "").slice(0, 160), updated: p.updated, updatedBy: p.updatedBy, created: p.created, createdBy: p.createdBy })),
      };
    if (path === "/site/templates") return { templates: [] };
    if (path === "/site/page" && method === "GET") return { page: pages.find((p) => p.id === +q.get("id")!), canEdit: true };
    if (path === "/site/page" && method === "POST") {
      const p = pages.find((x) => x.id === b.id);
      if (p) Object.assign(p, { title: b.title, body: b.body, news: b.news, layout: b.layout ?? p.layout, updated: now, updatedBy: "Niklas Linz" });
      else pages.push({ id: nextId, siteId: 1, title: String(b.title), body: String(b.body), news: !!b.news, created: now, createdBy: "Niklas Linz", updated: now, updatedBy: "Niklas Linz" });
      return { id: (b.id as number) ?? nextId++ };
    }
    if (path === "/site/list" && method === "GET") return { list: { ...tasks, items: items.length }, items, role: "owner", views: [], me: 1 };
    if (path === "/site/list/item" && method === "POST") {
      const it = items.find((x) => x.id === b.id);
      if (it) Object.assign(it, { title: b.title, values: b.values, updated: now });
      else items.push(item(String(b.title), b.values as Record<string, unknown>, 0));
      return { id: 1 };
    }
    if (path === "/site/list/item" && method === "GET")
      return { item: items.find((x) => x.id === +q.get("id")!), comments: [{ id: 1, authorId: 2, author: "Anna Becker", body: "Ich kümmere mich darum.", created: now - 3600 }], files: [], history: [{ by: "Niklas Linz", at: now - 3 * day, created: true, changes: [] }], me: 1, canModerate: true };
    if (path === "/site/list/item/delete") {
      items.splice(
        items.findIndex((x) => x.id === b.id),
        1,
      );
      return { ok: true };
    }
    if (path === "/site/events") return { events, canEdit: true };
    if (path === "/site/channels")
      return {
        channels: [
          { id: 901, name: "Allgemein", unread: 2, last: { author: "Anna Becker", body: "Die neue Vorlage liegt in den Dokumenten.", created: now - 1800, deleted: false } },
          { id: 902, name: "IT", unread: 0, last: null },
        ],
      };
    if (path === "/site/feed") return { path: "/mail/api/site/feed/demo.ics" };
    if (path === "/cloud/recent") return { items: files.filter((f) => f.kind !== "folder").map((f) => ({ ...f, driveId: f.drive, driveName: "Dokumente", driveKind: "library" })) };
    if (path === "/cloud/favorites" || path === "/cloud/shared-with-me") return { items: [] };
    if (path === "/cloud/drives")
      return {
        drives: [
          { id: 30, kind: "personal", name: "Meine Dateien", role: "owner" },
          { id: 31, kind: "library", name: "Dokumente", role: "owner" },
        ],
      };
    if (path === "/cloud/items")
      return {
        items: files.filter((f) => f.drive === +q.get("drive")! && (f.parent ?? 0) === +(q.get("parent") ?? 0)).map((f, i) => (i === 0 ? { ...f, fields: { "1": "Contoso", "2": "Freigegeben" }, label: { id: 1, name: "Vertraulich", color: "#c43e1c", description: "Nur intern", internalOnly: true, encrypt: false } } : f)),
        canManage: true,
        libraryOwner: true,
        requireApproval: false,
        columns: [
          { id: 1, name: "Kunde", kind: "text", choices: [] },
          { id: 2, name: "Status", kind: "choice", choices: ["Entwurf", "Freigegeben"] },
        ],
      };
    if (path === "/cloud/members")
      return {
        members: [
          { id: 1, email: "niklas@mirranet.de", name: "Niklas Linz", role: "owner" },
          { id: 2, email: "anna@mirranet.de", name: "Anna Becker", role: "editor" },
        ],
      };
    if (path === "/cloud/views") return { views: libraryViews, canShare: true };
    if (path === "/cloud/view") {
      const v = body as { id?: number; drive: number; name: string; shared: boolean; isDefault: boolean; spec: LibraryView["spec"] };
      const id = v.id ?? Math.max(0, ...libraryViews.map((x) => x.id)) + 1;
      if (v.isDefault) libraryViews.forEach((x) => (x.isDefault = false));
      libraryViews = [...libraryViews.filter((x) => x.id !== id), { id, driveId: v.drive, name: v.name, shared: v.shared, isDefault: v.isDefault, ownerId: 1, spec: v.spec }];
      return { id, views: libraryViews };
    }
    if (path === "/cloud/view/delete") {
      libraryViews = libraryViews.filter((x) => x.id !== (body as { id: number }).id);
      return { ok: true };
    }
    if (path === "/labels") return { labels: [{ id: 1, name: "Vertraulich", color: "#c43e1c", description: "Nur intern", internalOnly: true, encrypt: false }] };
    if (path === "/collab/doc/61") {
      if (method === "POST") doc = String(body);
      return method === "POST" ? 2 : { name: "Teamnotizen", revision: 1, content: doc, canWrite: true };
    }
    return { ok: true };
  }
}

export function installDemo() {
  setOnduraMock(sitesDemo);
}
