// Plans of the Ondura Server (boards of its libraries, the web app's
// "Plans"), with the same functions as msplanner.ts. A card keeps its
// checklist and notes itself; positions are indexes in a bucket, so the
// order strings of this model are the position padded to six digits.

import { onduraApi } from "../../lib/ondura";
import type { TemplateSpec } from "./planTemplates";
import { orderBetween, type Bucket, type ChecklistItem, type Plan, type Priority, type Progress, type Task } from "./model";

interface Card {
  id: number;
  planId: number;
  bucketId: number;
  title: string;
  notes: string;
  assignees: number[];
  labels: number[];
  checklist: { text: string; done: boolean }[];
  /** 0 urgent, 1 important, 2 medium, 3 low. */
  priority: number;
  progress: number;
  start: number | null;
  due: number | null;
  pos: number;
  created: number;
  completedAt: number | null;
  dependsOn: number[];
}

interface Member {
  id: number;
  name: string;
  email: string;
}

export interface PlanRef {
  id: string;
  name: string;
  /** The library (drive) of the plan. */
  groupId?: string;
}

export interface Person {
  id: string;
  name: string;
  mail?: string;
}

const PRIORITY_IN: Priority[] = [1, 3, 5, 9];
const priorityOut = (p: Priority) => PRIORITY_IN.indexOf(p);
const progressIn = (n: number): Progress => (n >= 100 ? 100 : n > 0 ? 50 : 0);
const order = (pos: number) => String(pos).padStart(6, "0");
/** The web app shows six labels; this model names them `category1` … */
const labelId = (n: number) => `category${n + 1}`;
const labelIndex = (id: string) => Number(id.replace("category", "")) - 1;

/** Unix time ↔ the local day (noon, so every time zone keeps the day). */
const dayOf = (unix: number | null) => {
  if (!unix) return null;
  const d = new Date(unix * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const unixOf = (day: string | null | undefined) => {
  if (!day) return null;
  const [y, m, d] = day.split("-").map(Number);
  return Math.floor(new Date(y, m - 1, d, 12).getTime() / 1000);
};
const iso = (unix: number | null) => (unix ? new Date(unix * 1000).toISOString() : null);

/** Cards and the people of the plans loaded, for positions and names. */
const cards = new Map<string, Card>();
const people = new Map<string, Person>();

function taskFrom(c: Card): Task {
  cards.set(String(c.id), c);
  const checklist: ChecklistItem[] = c.checklist.map((s, i) => ({ id: `s${i}`, title: s.text, done: s.done, order: order(i) }));
  return {
    id: String(c.id),
    title: c.title,
    bucketId: String(c.bucketId),
    progress: progressIn(c.progress),
    priority: PRIORITY_IN[c.priority] ?? 5,
    start: dayOf(c.start),
    due: dayOf(c.due),
    assignees: c.assignees.map(String),
    labels: c.labels.map(labelId),
    notes: c.notes,
    checklist,
    detailsLoaded: true,
    checklistCount: checklist.length,
    checklistDone: checklist.filter((x) => x.done).length,
    created: iso(c.created) ?? new Date().toISOString(),
    completed: iso(c.completedAt),
    order: order(c.pos),
    dependsOn: (c.dependsOn ?? []).map(String),
  };
}

function cardFrom(planId: string, t: Task, base?: Card): Card {
  return {
    ...(base ?? { id: 0, pos: 0, created: 0, completedAt: null, dependsOn: [] }),
    planId: Number(planId),
    bucketId: Number(t.bucketId),
    title: t.title,
    notes: t.notes,
    assignees: t.assignees.map(Number).filter((n) => n > 0),
    labels: t.labels.map(labelIndex).filter((n) => n >= 0 && n < 6),
    checklist: t.checklist.map((c) => ({ text: c.title, done: c.done })),
    priority: priorityOut(t.priority),
    progress: t.progress,
    start: unixOf(t.start),
    due: unixOf(t.due),
    dependsOn: (t.dependsOn ?? base?.dependsOn.map(String) ?? []).map(Number).filter((n) => n > 0),
  } as Card;
}

export async function plans(account: string): Promise<PlanRef[]> {
  const r = await onduraApi<{ plans: { id: number; name: string; driveId: number }[] }>(account, "GET", "/plans");
  return r.plans.map((p) => ({ id: String(p.id), name: p.name, groupId: String(p.driveId) }));
}

export async function loadPlan(account: string, id: string): Promise<Plan> {
  const r = await onduraApi<{ plan: { id: number; name: string; labels: string[]; created: number; driveId: number }; buckets: { id: number; name: string; pos: number }[]; cards: Card[]; members: Member[] }>(account, "GET", "/plan", { id });
  for (const m of r.members) people.set(String(m.id), { id: String(m.id), name: m.name || m.email, mail: m.email });
  const labels: Record<string, string> = {};
  r.plan.labels.forEach((n, i) => n && (labels[labelId(i)] = n));
  return { id: String(r.plan.id), name: r.plan.name, buckets: r.buckets.map((b) => ({ id: String(b.id), name: b.name, order: order(b.pos) })), tasks: r.cards.map(taskFrom), labels, members: r.members.map((m) => String(m.id)), created: iso(r.plan.created) ?? "", groupId: String(r.plan.driveId) };
}

/** Cards carry their details already. */
export async function loadDetails(_account: string, task: Task): Promise<Task> {
  return task;
}

async function save(account: string, planId: string, t: Task, base?: Card): Promise<Card> {
  const r = await onduraApi<{ card: Card }>(account, "POST", "/plan/card", {}, { card: cardFrom(planId, t, base) });
  return r.card;
}

export async function updateTask(account: string, before: Task, after: Task): Promise<Task> {
  const base = cards.get(after.id);
  if (!base) throw new Error("unknown task");
  let card = await save(account, String(base.planId), after, base);
  // Moved: the index among the cards of the target bucket.
  if (after.bucketId !== before.bucketId || after.order !== before.order) {
    const others = [...cards.values()].filter((c) => c.planId === base.planId && String(c.bucketId) === after.bucketId && c.id !== base.id).sort((a, b) => a.pos - b.pos);
    const index = others.filter((c) => order(c.pos) < after.order).length;
    await onduraApi(account, "POST", "/plan/card/move", {}, { id: base.id, bucket: Number(after.bucketId), index });
    // Positions of the whole bucket changed: renumber what is known.
    others.splice(index, 0, card);
    others.forEach((c, i) => cards.set(String(c.id), { ...c, pos: i, bucketId: Number(after.bucketId) }));
    card = cards.get(String(card.id))!;
  }
  return taskFrom(card);
}

export async function createTask(account: string, planId: string, t: Task): Promise<Task> {
  return taskFrom(await save(account, planId, t));
}

export async function deleteTask(account: string, t: Task): Promise<void> {
  await onduraApi(account, "POST", "/plan/card/delete", {}, { id: Number(t.id) });
  cards.delete(t.id);
}

export async function createBucket(account: string, planId: string, name: string): Promise<Bucket> {
  const r = await onduraApi<{ id: number }>(account, "POST", "/plan/bucket", {}, { plan: Number(planId), name });
  return { id: String(r.id), name, order: orderBetween("999990", undefined) };
}

export async function renameBucket(account: string, b: Bucket, name: string): Promise<Bucket> {
  const plan = [...cards.values()].find((c) => String(c.bucketId) === b.id)?.planId;
  await onduraApi(account, "POST", "/plan/bucket", {}, { plan: plan ?? currentPlan, id: Number(b.id), name });
  return { ...b, name };
}

/** Moves a bucket to `index` among the plan's buckets (between `prev` and `next`). */
export async function moveBucket(account: string, b: Bucket, prev: Bucket | undefined, next: Bucket | undefined, index: number): Promise<Bucket> {
  await onduraApi(account, "POST", "/plan/bucket/move", {}, { id: Number(b.id), index });
  return { ...b, order: orderBetween(prev?.order, next?.order) };
}

export async function deleteBucket(account: string, b: Bucket): Promise<void> {
  await onduraApi(account, "POST", "/plan/bucket/delete", {}, { id: Number(b.id) });
}

export async function setLabels(account: string, plan: Plan, labels: Record<string, string>): Promise<string | undefined> {
  const list = Array.from({ length: 6 }, (_, i) => labels[labelId(i)] ?? "");
  await onduraApi(account, "POST", "/plan/update", {}, { id: Number(plan.id), labels: list });
  return undefined;
}

export async function renamePlan(account: string, id: string, name: string): Promise<void> {
  await onduraApi(account, "POST", "/plan/update", {}, { id: Number(id), name });
}

/** Deletes a plan with its tasks (the owners of its library). */
export async function deletePlan(account: string, id: string): Promise<void> {
  await onduraApi(account, "POST", "/plan/delete", {}, { id: Number(id) });
}

/** A new plan in a library (`groupId`, or the first library). */
export async function createPlan(account: string, groupId: string, name: string): Promise<PlanRef> {
  let drive = Number(groupId);
  if (!drive) {
    const d = await onduraApi<{ drives: { id: number; kind: string }[] }>(account, "GET", "/cloud/drives");
    drive = d.drives.find((x) => x.kind === "library")?.id ?? 0;
    if (!drive) throw new Error("no library");
  }
  const r = await onduraApi<{ id: number }>(account, "POST", "/plan", {}, { drive, name, bucket: "" });
  return { id: String(r.id), name, groupId: String(drive) };
}

/** Libraries of the account a plan can be created in. */
export async function libraries(account: string): Promise<{ id: number; name: string }[]> {
  const d = await onduraApi<{ drives: { id: number; kind: string; name: string; role: string }[] }>(account, "GET", "/cloud/drives");
  return d.drives.filter((x) => x.kind === "library" && x.role !== "viewer").map((x) => ({ id: x.id, name: x.name }));
}

/** A saved plan template (a plan's buckets and tasks, kept in a library). */
export interface PlanTemplate {
  id: number;
  name: string;
  library: string;
  canDelete: boolean;
  hasDates: boolean;
  buckets: number;
  tasks: number;
}

export async function templates(account: string): Promise<PlanTemplate[]> {
  return (await onduraApi<{ templates: PlanTemplate[] }>(account, "GET", "/plan/templates")).templates;
}

/** A new plan in a library, empty, from a saved template or from a built-in one whose dates count from `start` (yyyy-mm-dd). */
export async function createPlanIn(account: string, drive: number, name: string, template: number | TemplateSpec | null, start: string | null): Promise<PlanRef> {
  const body: Record<string, unknown> = { drive, name, bucket: "" };
  if (typeof template === "number") body.template = template;
  else if (template) body.spec = template;
  if (template && start) body.start = Math.floor(new Date(`${start}T00:00`).getTime() / 1000);
  const r = await onduraApi<{ id: number }>(account, "POST", "/plan", {}, body);
  return { id: String(r.id), name, groupId: String(drive) };
}

export async function saveTemplate(account: string, plan: string, name: string): Promise<void> {
  await onduraApi(account, "POST", "/plan/template", {}, { plan: Number(plan), name });
}

export async function deleteTemplate(account: string, id: number): Promise<void> {
  await onduraApi(account, "POST", "/plan/template/delete", {}, { id });
}

/** Names of the plan's people (members of its library). */
export async function resolvePeople(_account: string, _ids: string[]): Promise<Map<string, Person>> {
  return people;
}

/** Assignees must be members of the library. */
export async function searchPeople(_account: string, q: string): Promise<Person[]> {
  const t = q.trim().toLowerCase();
  return [...people.values()].filter((p) => p.name.toLowerCase().includes(t) || (p.mail ?? "").toLowerCase().includes(t)).slice(0, 10);
}

const myself = new Map<string, Person>();
export async function me(account: string): Promise<Person> {
  const known = myself.get(account);
  if (known) return known;
  const r = await onduraApi<{ id: number; name: string; email: string }>(account, "GET", "/me");
  const p = { id: String(r.id), name: r.name || r.email, mail: r.email };
  myself.set(account, p);
  people.set(p.id, p);
  return p;
}

/** The plan being worked on (for renaming an empty bucket). */
let currentPlan = 0;
export function setCurrentPlan(id: string) {
  currentPlan = Number(id);
}

/** Order between two others (the position is set when the card moves). */
export const hintBetween = (prev?: string, next?: string) => orderBetween(prev, next);

export interface CardComment {
  id: number;
  userId: number;
  author: string;
  body: string;
  created: number;
}

export interface CardAttachment {
  id: number;
  itemId: number | null;
  kind: "file" | "doc" | "link";
  name: string;
  url: string;
  size: number;
  docId: number | null;
}

/** Comments and attachments of a card. */
export async function cardDetail(account: string, taskId: string): Promise<{ comments: CardComment[]; attachments: CardAttachment[] }> {
  return onduraApi(account, "GET", "/plan/card/detail", { id: taskId });
}

export async function addComment(account: string, taskId: string, body: string): Promise<void> {
  await onduraApi(account, "POST", "/plan/card/comment", {}, { id: Number(taskId), body });
}

export async function deleteComment(account: string, id: number): Promise<void> {
  await onduraApi(account, "POST", "/plan/card/comment/delete", {}, { id });
}

export async function attachLink(account: string, taskId: string, url: string, name: string): Promise<void> {
  await onduraApi(account, "POST", "/plan/card/attach", {}, { id: Number(taskId), url, name });
}

export async function detach(account: string, id: number): Promise<void> {
  await onduraApi(account, "POST", "/plan/card/attach/delete", {}, { id });
}
