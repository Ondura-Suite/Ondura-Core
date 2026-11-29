// Against a running Ondura Server (ONDURA_SERVER_TEST=http://host:port:user:password):
// npx vitest run ondplanner.live. Skipped otherwise.
import { describe, expect, it, vi } from "vitest";

const spec = process.env.ONDURA_SERVER_TEST;
vi.mock("../../lib/ondura", () => ({
  onduraApi: async (_key: string, method: string, path: string, query: Record<string, string> | string = "", body?: unknown) => {
    const [rest, password] = [spec!.slice(0, spec!.lastIndexOf(":")), spec!.slice(spec!.lastIndexOf(":") + 1)];
    const server = rest.slice(0, rest.lastIndexOf(":"));
    const user = rest.slice(rest.lastIndexOf(":") + 1);
    const q = typeof query === "string" ? query : new URLSearchParams(query).toString();
    const r = await fetch(`${server}/api/v1${path}${q ? `?${q}` : ""}`, { method, headers: { Authorization: `Basic ${btoa(`${user}:${password}`)}`, "X-Ondura-Client": "test", "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? r.status);
    return j;
  },
}));

describe.skipIf(!spec)("plans on an Ondura Server", () => {
  it("creates, changes and moves cards", async () => {
    const ond = await import("./ondplanner");
    const ref = await ond.createPlan("u-x", "", `Plan ${Date.now()}`);
    let plan = await ond.loadPlan("u-x", ref.id);
    const bucket = plan.buckets[0] ?? (await ond.createBucket("u-x", plan.id, "To do"));
    const other = await ond.createBucket("u-x", plan.id, "Done");
    plan = await ond.loadPlan("u-x", ref.id);
    const base = { title: "Write report", bucketId: bucket.id, progress: 0 as const, priority: 1 as const, assignees: [], labels: ["category2"], notes: "n", checklist: [{ id: "a", title: "step", done: false }], created: "", order: "" };
    const a = await ond.createTask("u-x", plan.id, { ...base, id: "", due: "2026-12-24" });
    expect(a.due).toBe("2026-12-24");
    expect(a.priority).toBe(1);
    expect(a.labels).toEqual(["category2"]);
    const b = await ond.updateTask("u-x", a, { ...a, progress: 100, checklist: [{ ...a.checklist[0], done: true }], bucketId: other.id, order: "5" });
    expect(b.progress).toBe(100);
    plan = await ond.loadPlan("u-x", ref.id);
    const t = plan.tasks.find((x) => x.id === a.id)!;
    expect(t.bucketId).toBe(other.id);
    expect(t.checklist[0].done).toBe(true);
    await ond.setLabels("u-x", plan, { category2: "Wichtig" });
    expect((await ond.loadPlan("u-x", ref.id)).labels.category2).toBe("Wichtig");
    await ond.deleteTask("u-x", t);
    expect((await ond.loadPlan("u-x", ref.id)).tasks.length).toBe(0);
  });
});
