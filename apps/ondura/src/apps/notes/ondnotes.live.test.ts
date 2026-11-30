// @vitest-environment happy-dom
// Against a running Ondura Server (ONDURA_SERVER_TEST=http://host:port:user:password):
// npx vitest run ondnotes.live. Skipped otherwise.
import { describe, expect, it, vi } from "vitest";

const spec = process.env.ONDURA_SERVER_TEST ?? "";
const server = spec.slice(0, spec.lastIndexOf(":", spec.lastIndexOf(":") - 1));
const user = spec.slice(server.length + 1, spec.lastIndexOf(":"));
const password = spec.slice(spec.lastIndexOf(":") + 1);
const auth = { Authorization: `Basic ${btoa(`${user}:${password}`)}`, "X-Ondura-Client": "test" };
const written: Record<number, string> = {};

/** Node's own HTTP (happy-dom's fetch applies the browser's CORS rules). */
async function http(method: string, url: string, body?: string): Promise<{ ok: boolean; json: () => Promise<any> }> {
  const { request } = await import("node:http");
  return new Promise((ok, fail) => {
    const req = request(url, { method, headers: { ...auth, "Content-Type": "application/json" } }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => ok({ ok: (res.statusCode ?? 500) < 400, json: async () => JSON.parse(data || "null") }));
    });
    req.on("error", fail);
    if (body) req.write(body);
    req.end();
  });
}

vi.mock("../../lib/ondura", () => ({
  onduraApi: async (_key: string, method: string, path: string, query: Record<string, string> | string = "", body?: unknown) => {
    const q = typeof query === "string" ? query : new URLSearchParams(query).toString();
    const r = await http(method, `${server}/api/v1${path}${q ? `?${q}` : ""}`, method === "GET" ? undefined : JSON.stringify(body ?? {}));
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error ?? "HTTP error");
    return j;
  },
  onduraBlob: async () => new Blob([]),
  onduraUpload: async () => ({ url: "/mail/api/image/x" }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, a: { id: number; content?: string }) => {
    if (cmd === "ondura_doc_set") return void (written[a.id] = a.content!);
    const r = await http("GET", `${server}/collab/api/docs/${a.id}`);
    return r.json();
  },
}));

describe.skipIf(!spec)("notebooks on an Ondura Server", () => {
  it("lists, creates, moves and reads pages", async () => {
    const ond = await import("./ondnotes");
    const book = await ond.createNotebook("u-x", `Notizen ${Date.now()}`);
    const sec = await ond.createSection("u-x", book.id, "Ideen");
    const page = await ond.createPage("u-x", sec.id, "Erste Idee");
    expect((await ond.pages("u-x", sec.id)).map((p) => p.title)).toEqual(["Erste Idee"]);
    const other = await ond.createSection("u-x", book.id, "Archiv");
    await ond.movePage("u-x", page.id, other.id);
    expect(await ond.pages("u-x", sec.id)).toEqual([]);
    expect((await ond.pages("u-x", other.id)).length).toBe(1);
    const books = await ond.notebooks("u-x");
    expect(books.find((b) => b.id === book.id)?.sections.map((s) => s.name)).toContain("Archiv");
    const c = await ond.pageContent("u-x", page.id);
    expect(c.title).toBe("Erste Idee");
    await ond.savePage("u-x", page.id, "Erste Idee", "Erste Idee", '<h1>Titel</h1><p data-tag="to-do">Machen</p>');
    expect(Object.values(written)[0]).toBe("# Titel\n\n- [ ] Machen\n");
    await ond.deletePage("u-x", page.id);
    expect(await ond.pages("u-x", other.id)).toEqual([]);
  });
  it("shares notebooks and keeps page templates", async () => {
    const ond = await import("./ondnotes");
    const book = await ond.createNotebook("u-x", `Vorlagen ${Date.now()}`);
    const access = await ond.notebookAccess("u-x", book.id);
    expect(access.canManage).toBe(true);
    expect(access.site).toBe(false);
    await expect(ond.shareNotebook("u-x", book.id, "nobody@nowhere.invalid", "viewer")).rejects.toThrow();
    const name = `Besprechung ${Date.now()}`;
    await ond.savePageTemplate("u-x", name, "## Teilnehmer\n\n## Beschlüsse\n", Number(book.id));
    const list = await ond.pageTemplates("u-x", book.id);
    const t = list.notebook.find((x) => x.name === name)!;
    expect(t.canDelete).toBe(true);
    const sec = await ond.createSection("u-x", book.id, "Protokolle");
    const page = await ond.createPageFrom("u-x", sec.id, t.name, t.body);
    expect(await ond.pageMarkdown("u-x", page.id)).toContain("## Beschlüsse");
    await ond.deletePageTemplate("u-x", t.id);
    expect((await ond.pageTemplates("u-x", book.id)).notebook.some((x) => x.id === t.id)).toBe(false);
  });
  it("keeps the account's own notes", async () => {
    const ond = await import("./ondnotes");
    const books = await ond.notebooks("u-x");
    const mine = books.find((b) => b.id === "n")!;
    expect(ond.isPersonal(mine.id)).toBe(true);
    await expect(ond.createSection("u-x", mine.id, "X")).rejects.toThrow();
    const sec = mine.sections[0];
    const before = (await ond.pages("u-x", sec.id)).length;
    const page = await ond.createPage("u-x", sec.id, "Liste");
    const listed = await ond.pages("u-x", sec.id);
    expect(listed.length).toBe(before + 1);
    expect(listed.find((p) => p.id === page.id)?.title).toBe("Liste");
    await ond.savePage("u-x", page.id, "Liste 2", "Liste", "<p>Milch</p>");
    const c = await ond.pageContent("u-x", page.id);
    expect(c.title).toBe("Liste 2");
    expect(c.blocks[0].html).toContain("Milch");
    expect(await ond.pageMarkdown("u-x", page.id)).toBe("Milch\n");
    // Into another notebook of one's own notes, then into a shared one.
    await ond.movePage("u-x", page.id, `nPrivat\u0001Ideen`);
    expect((await ond.notebooks("u-x")).some((b) => b.id === "nPrivat")).toBe(true);
    expect((await ond.pages("u-x", `nPrivat\u0001Ideen`)).map((p) => p.title)).toEqual(["Liste 2"]);
    const book = await ond.createNotebook("u-x", `Geteilt ${Date.now()}`);
    const shared = await ond.createSection("u-x", book.id, "Ideen");
    await ond.movePage("u-x", page.id, shared.id);
    expect(await ond.pages("u-x", `nPrivat\u0001Ideen`)).toEqual([]);
    expect((await ond.pages("u-x", shared.id)).map((p) => p.title)).toEqual(["Liste 2"]);
    // Sections renamed, notebooks deleted.
    const renamed = await ond.renameSection("u-x", shared.id, "Gedanken");
    expect((await ond.pages("u-x", renamed)).map((p) => p.title)).toEqual(["Liste 2"]);
    const priv = await ond.renameSection("u-x", `nPrivat\u0001Ideen`, "Später");
    expect(priv).toBe(`nPrivat\u0001Später`);
    const doc = await ond.createPage("u-x", mine.sections[0].id, "Teilen");
    expect(await ond.noteToDocument("u-x", doc.id)).toBeGreaterThan(0);
    expect((await ond.pages("u-x", mine.sections[0].id)).some((p) => p.id === doc.id)).toBe(false);
    await ond.deleteNotebook("u-x", book.id);
    expect((await ond.notebooks("u-x")).some((b) => b.id === book.id)).toBe(false);
  });
});
