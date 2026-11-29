// Against a running Ondura Server (ONDURA_SERVER_TEST=http://host:port:user:password):
// npx vitest run sites.live. Skipped otherwise.
import { describe, expect, it, vi } from "vitest";

const spec = process.env.ONDURA_SERVER_TEST;
vi.mock("../../lib/ondura", () => ({
  onduraApi: async (_key: string, method: string, path: string, query: Record<string, string | number | undefined> | string = "", body?: unknown) => {
    const [rest, password] = [spec!.slice(0, spec!.lastIndexOf(":")), spec!.slice(spec!.lastIndexOf(":") + 1)];
    const server = rest.slice(0, rest.lastIndexOf(":"));
    const user = rest.slice(rest.lastIndexOf(":") + 1);
    const q =
      typeof query === "string"
        ? query
        : new URLSearchParams(
            Object.entries(query)
              .filter(([, v]) => v !== undefined)
              .map(([k, v]) => [k, String(v)]),
          ).toString();
    const { request } = await import("node:http");
    const url = new URL(`${server}/api/v1${path}${q ? `?${q}` : ""}`);
    const data = method === "GET" ? undefined : JSON.stringify(body ?? {});
    const text = await new Promise<{ status: number; body: string }>((ok, fail) => {
      const r = request(url, { method, headers: { Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`, "X-Ondura-Client": "test", "Content-Type": "application/json" } }, (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => ok({ status: res.statusCode ?? 0, body: b }));
      });
      r.on("error", fail);
      if (data) r.write(data);
      r.end();
    });
    const j = JSON.parse(text.body);
    if (text.status >= 400) throw new Error(j.error ?? text.status);
    return j;
  },
  onduraBlob: async () => new Blob(),
  onduraUpload: async () => ({}),
}));

describe.skipIf(!spec)("sites on an Ondura Server", () => {
  it("creates a site with pages, a list with items and a document", async () => {
    const { sitesApi, applyView } = await import("./api");
    const api = sitesApi("u-x");
    const id = await api.fromTemplate("team", `Site ${Date.now()}`, "Test", "de");
    let site = await api.site(id);
    expect(site.role).toBe("owner");
    expect(site.libraries.length).toBeGreaterThan(0);
    expect(site.pages.length).toBeGreaterThan(0);
    const page = await api.page(site.pages[0].id);
    expect(page.canEdit).toBe(true);
    // A page with sections and web parts.
    const pid = await api.savePage({
      site: id,
      title: "Übersicht",
      body: "",
      news: false,
      layout: {
        sections: [
          {
            kind: "two",
            emphasis: false,
            columns: [
              [{ kind: "text", title: "", text: "## Hallo", list: 0, view: 0, drive: 0, folder: 0, limit: 0, links: [], people: [], notebook: 0, item: 0, height: 0 }],
              [{ kind: "files", title: "", text: "", list: 0, view: 0, drive: site.libraries[0].id, folder: 0, limit: 5, links: [], people: [], notebook: 0, item: 0, height: 0 }],
            ],
          },
        ],
      },
    });
    expect((await api.page(pid)).page.layout?.sections[0].columns[1][0].drive).toBe(site.libraries[0].id);
    // A list with columns and items.
    const l = await api.saveList({
      site: id,
      name: "Aufgaben 2",
      columns: [
        { id: "c1", name: "Status", kind: "choice", choices: ["Offen", "Erledigt"], required: true },
        { id: "c2", name: "Fällig", kind: "date", choices: [], required: false },
      ],
    });
    await api.saveItem({ list: l.id, title: "B", values: { c1: "Offen", c2: "2026-12-24" } });
    await api.saveItem({ list: l.id, title: "A", values: { c1: "Erledigt" } });
    await expect(api.saveItem({ list: l.id, title: "C", values: {} })).rejects.toThrow();
    const r = await api.list(l.id);
    expect(r.items.length).toBe(2);
    const view = { sort: "title", descending: false, q: "", filter: "c1:Offen", columns: [], group: "" };
    expect(applyView(r.items, r.list.columns, view).map((x) => x.title)).toEqual(["B"]);
    const v = await api.saveView({ list: l.id, name: "Offen", shared: true, isDefault: true, spec: view });
    expect(v.views[0].isDefault).toBe(true);
    const it = r.items.find((x) => x.title === "B")!;
    expect((await api.comment(it.id, "Erledige ich")).length).toBe(1);
    expect((await api.item(it.id)).history.length).toBeGreaterThan(0);
    // A collaborative document in the first library.
    const doc = await api.createDoc(site.libraries[0].id, null, "Notizen");
    expect((await api.items(site.libraries[0].id, null)).some((e) => e.kind === "doc" && e.id === doc.id)).toBe(true);
    // An event, a member.
    const start = Math.floor(Date.now() / 1000) + 86_400;
    await api.saveEvent(id, { id: 0, title: "Treffen", location: "", notes: "", start, end: start + 3600, allDay: false });
    expect((await api.events(id, start - 10, start + 86_400)).events.map((e) => e.title)).toContain("Treffen");
    const members = await api.setMember(id, "anna@example.com", "viewer");
    expect(members.some((m) => m.email === "anna@example.com")).toBe(true);
    site = await api.site(id);
    expect(site.lists.some((x) => x.id === l.id)).toBe(true);
    await api.deleteSite(id);
    expect((await api.sites()).some((x) => x.id === id)).toBe(false);
  });
});
