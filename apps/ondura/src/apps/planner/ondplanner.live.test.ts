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
  it("saves a plan as a template and creates plans from it", async () => {
    const ond = await import("./ondplanner");
    const [lib] = await ond.libraries("u-x");
    const ref = await ond.createPlanIn("u-x", lib.id, `Source ${Date.now()}`, null, null);
    const plan = await ond.loadPlan("u-x", ref.id);
    const bucket = plan.buckets[0] ?? (await ond.createBucket("u-x", plan.id, "To do"));
    await ond.createTask("u-x", plan.id, { id: "", title: "Kick-off", bucketId: bucket.id, progress: 0, priority: 5, assignees: [], labels: [], notes: "", checklist: [], created: "", order: "", start: "2026-12-01", due: "2026-12-03" });
    const name = `Template ${Date.now()}`;
    await ond.saveTemplate("u-x", ref.id, name);
    const t = (await ond.templates("u-x")).find((x) => x.name === name)!;
    expect(t.tasks).toBe(1);
    expect(t.hasDates).toBe(true);
    const copy = await ond.createPlanIn("u-x", lib.id, "From template", t.id, "2027-01-04");
    const loaded = await ond.loadPlan("u-x", copy.id);
    expect(loaded.tasks.map((x) => x.title)).toEqual(["Kick-off"]);
    expect(loaded.tasks[0].start).toBe("2027-01-04");
    await ond.deleteTemplate("u-x", t.id);
    expect((await ond.templates("u-x")).some((x) => x.id === t.id)).toBe(false);
  });
  it("creates plans from the built-in templates", async () => {
    const ond = await import("./ondplanner");
    const { builtinTemplates } = await import("./planTemplates");
    const [lib] = await ond.libraries("u-x");
    const t = builtinTemplates().find((x) => x.id === "event")!;
    const ref = await ond.createPlanIn("u-x", lib.id, "Sommerfest", t.spec, "2027-06-01");
    const plan = await ond.loadPlan("u-x", ref.id);
    expect(plan.buckets.length).toBe(3);
    expect(plan.tasks.length).toBe(8);
    const day = plan.tasks.find((x) => x.title === t.spec.buckets[2].cards[1].title)!;
    expect(day.due).toBe("2027-07-27");
    expect(day.dependsOn?.length).toBe(2);
  });
});
