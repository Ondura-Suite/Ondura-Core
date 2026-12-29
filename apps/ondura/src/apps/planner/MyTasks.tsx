// "My tasks" across every plan: tasks assigned to
// the user in the plans on this computer, on the Ondura Server and in
// Microsoft Planner, grouped by due date. A click opens the task in its plan.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { storeRead, storeWrite, type CloudAccountInfo, type StoredDoc } from "../../lib/graphApps";
import { backend } from "./backend";
import { today, type Plan, type Task } from "./model";

export interface MyTaskRef {
  source: string;
  id: string;
  name: string;
  groupId?: string;
}

interface Item {
  task: Task;
  plan: MyTaskRef;
}

const useStyles = makeStyles({
  root: { flex: 1, overflowY: "auto", padding: "8px 24px 24px" },
  group: { marginTop: "18px" },
  groupHead: { fontWeight: tokens.fontWeightSemibold, marginBottom: "6px", display: "flex", gap: "8px", alignItems: "baseline" },
  list: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke2}`, overflow: "hidden" },
  row: {
    display: "grid",
    gridTemplateColumns: "32px minmax(0, 1fr) minmax(0, 0.6fr) 110px",
    alignItems: "center",
    gap: "8px",
    padding: "4px 12px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    cursor: "pointer",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
    ":last-child": { borderBottom: "none" },
  },
  done: { textDecoration: "line-through", color: tokens.colorNeutralForeground3 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  late: { color: tokens.colorPaletteRedForeground1, fontSize: tokens.fontSizeBase200 },
  bar: { display: "flex", alignItems: "center", gap: "8px" },
});

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`);
  x.setDate(x.getDate() + n);
  return x.toISOString().slice(0, 10);
};

/** Loads the tasks assigned to the user in every plan. */
async function load(local: StoredDoc[], accounts: CloudAccountInfo[], onError: (m: string) => void): Promise<Item[]> {
  const out: Item[] = [];
  const me = tl("Ich");
  await Promise.all(
    local.map(async (d) => {
      const p = await storeRead<Plan>("planner", d.id).catch(() => null);
      for (const t of p?.tasks ?? []) if (t.assignees.includes(me)) out.push({ task: t, plan: { source: "local", id: d.id, name: d.name } });
    }),
  );
  await Promise.all(
    accounts.map(async (a) => {
      try {
        const b = backend(a.key);
        const [self, plans] = await Promise.all([b.me(a.key), b.plans(a.key)]);
        await Promise.all(
          plans.map(async (r) => {
            const p = await b.loadPlan(a.key, r.id);
            for (const t of p.tasks) if (t.assignees.includes(self.id)) out.push({ task: t, plan: { source: a.key, id: r.id, name: r.name, groupId: r.groupId } });
          }),
        );
      } catch (e) {
        // Personal Microsoft accounts have no Planner; others report.
        if (!/MSA accounts/i.test(errorMessage(e))) onError(`${a.email}: ${errorMessage(e)}`);
      }
    }),
  );
  return out;
}

export function MyTasks({ local, accounts, onOpen }: { local: StoredDoc[]; accounts: CloudAccountInfo[]; onOpen: (plan: MyTaskRef, task: string) => void }) {
  const s = useStyles();
  const [items, setItems] = useState<Item[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [showDone, setShowDone] = useState(false);
  // Reloaded when the plans or accounts change, not on every render.
  const sources = useRef({ local, accounts });
  sources.current = { local, accounts };
  const key = [...local.map((d) => d.id), ...accounts.map((a) => a.key)].join("|");
  const refresh = useCallback(() => {
    setItems(null);
    setErrors([]);
    void load(sources.current.local, sources.current.accounts, (m) => setErrors((l) => [...l, m])).then(setItems);
  }, []);
  useEffect(refresh, [refresh, key]);

  const complete = async (it: Item, done: boolean) => {
    const after: Task = { ...it.task, progress: done ? 100 : 0, completed: done ? new Date().toISOString() : null };
    setItems((l) => l?.map((x) => (x === it ? { ...x, task: after } : x)) ?? null);
    try {
      if (it.plan.source === "local") {
        const p = await storeRead<Plan>("planner", it.plan.id);
        const next: Plan = { ...p, tasks: p.tasks.map((t) => (t.id === after.id ? after : t)) };
        await storeWrite("planner", p.id, next);
      } else {
        const saved = await backend(it.plan.source).updateTask(it.plan.source, it.task, after);
        setItems((l) => l?.map((x) => (x.task.id === after.id && x.plan === it.plan ? { ...x, task: saved } : x)) ?? null);
      }
    } catch (e) {
      setErrors((l) => [...l, errorMessage(e)]);
      setItems((l) => l?.map((x) => (x.task.id === after.id && x.plan === it.plan ? it : x)) ?? null);
    }
  };

  const groups = useMemo(() => {
    if (!items) return [];
    const t0 = today();
    const week = addDays(t0, 7);
    const open = items.filter((i) => i.task.progress !== 100).sort((a, b) => (a.task.due ?? "9999").localeCompare(b.task.due ?? "9999") || a.task.title.localeCompare(b.task.title, LOCALE));
    const g: [string, Item[]][] = [
      [tl("Verspätet"), open.filter((i) => i.task.due && i.task.due < t0)],
      [tl("Heute"), open.filter((i) => i.task.due === t0)],
      [tl("Nächste 7 Tage"), open.filter((i) => i.task.due && i.task.due > t0 && i.task.due <= week)],
      [tl("Später"), open.filter((i) => i.task.due && i.task.due > week)],
      [tl("Kein Datum"), open.filter((i) => !i.task.due)],
    ];
    if (showDone) g.push([tl("Erledigt"), items.filter((i) => i.task.progress === 100)]);
    return g.filter(([, l]) => l.length);
  }, [items, showDone]);

  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(LOCALE, { weekday: "short", day: "2-digit", month: "2-digit" });
  return (
    <div className={s.root} data-list="mine">
      <div className={s.bar}>
        <Text className={s.muted} style={{ flex: 1 }}>
          {items ? tl("{0} offene Aufgaben in allen Plänen", items.filter((i) => i.task.progress !== 100).length) : ""}
        </Text>
        <Checkbox label={tl("Erledigte anzeigen")} checked={showDone} onChange={(_, d) => setShowDone(!!d.checked)} />
        <Button size="small" appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={refresh} aria-label={tl("Neu laden")} />
      </div>
      {errors.map((e) => (
        <Text key={e} block className={s.late}>
          {e}
        </Text>
      ))}
      {!items && <Spinner style={{ marginTop: 32 }} label={tl("Pläne werden durchsucht …")} />}
      {items && groups.length === 0 && (
        <Text block className={s.muted} style={{ marginTop: 24 }}>
          {tl("Ihnen sind keine offenen Aufgaben zugewiesen.")}
        </Text>
      )}
      {groups.map(([name, list]) => (
        <section key={name} className={s.group}>
          <div className={s.groupHead} data-row={`/${name}`}>
            <span>{name}</span>
            <span className={s.muted}>{list.length}</span>
          </div>
          <div className={s.list}>
            {list.map((it) => (
              <div key={`${it.plan.source}:${it.plan.id}:${it.task.id}`} data-row={`${it.plan.source}:${it.plan.id}:${it.task.id}`} className={s.row} onClick={() => onOpen(it.plan, it.task.id)}>
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox checked={it.task.progress === 100} onChange={(_, d) => void complete(it, !!d.checked)} aria-label={tl("Als erledigt markieren")} />
                </span>
                <span className={mergeClasses(s.ellipsis, it.task.progress === 100 && s.done)}>{it.task.title}</span>
                <span className={mergeClasses(s.ellipsis, s.muted)}>{it.plan.name}</span>
                <span className={it.task.due && it.task.due < today() && it.task.progress !== 100 ? s.late : s.muted}>{it.task.due ? day(it.task.due) : ""}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
