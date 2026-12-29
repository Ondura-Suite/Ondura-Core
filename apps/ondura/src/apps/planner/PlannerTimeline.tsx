// Timeline of a plan: six weeks, one row per task grouped
// by bucket, bars from start to due date. Drag a bar to move it (the length
// stays), drag its ends to change start or due. Tasks with only a due date
// are diamonds; arrows show what a task waits for.

import { useMemo, useRef, useState } from "react";
import { Button, Text, makeStyles, tokens } from "@fluentui/react-components";
import { ChevronLeft20Regular, ChevronRight20Regular } from "@fluentui/react-icons";
import { LOCALE, tl } from "../../lib/i18n";
import { byOrder, type Plan, type Task } from "./model";

const DAY_W = 28;
const ROW_H = 30;
const LABEL_W = 220;
const DAYS = 42;

const useStyles = makeStyles({
  root: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: "8px" },
  nav: { display: "flex", alignItems: "center", gap: "8px" },
  scroll: { flex: 1, minHeight: 0, overflow: "auto", border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusMedium, background: tokens.colorNeutralBackground1 },
  muted: { color: tokens.colorNeutralForeground3 },
});

const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s: string, n: number) => {
  const d = parse(s);
  d.setDate(d.getDate() + n);
  return key(d);
};
const diff = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);

export function PlannerTimeline({ plan, tasks, onOpen, onChange }: { plan: Plan; tasks: Task[]; onOpen: (id: string) => void; onChange: (before: Task, after: Task) => void }) {
  const s = useStyles();
  const [offset, setOffset] = useState(0);
  const [drag, setDrag] = useState<{ id: string; mode: "move" | "start" | "end"; x0: number; days: number } | null>(null);
  const moved = useRef(false);
  // The window starts on the Monday of last week.
  const first = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 + offset * 7);
    return key(d);
  }, [offset]);
  const today = key(new Date());

  const rows = useMemo(() => {
    const out: ({ kind: "bucket"; name: string } | { kind: "task"; task: Task })[] = [];
    for (const b of [...plan.buckets].sort(byOrder)) {
      const list = tasks.filter((t) => t.bucketId === b.id).sort(byOrder);
      if (!list.length) continue;
      out.push({ kind: "bucket", name: b.name });
      for (const t of list) out.push({ kind: "task", task: t });
    }
    return out;
  }, [plan.buckets, tasks]);

  const pos = new Map<string, { row: number; x0: number; x1: number }>();
  rows.forEach((r, i) => {
    if (r.kind !== "task" || !r.task.due) return;
    const startDay = r.task.start ?? r.task.due;
    pos.set(r.task.id, { row: i, x0: diff(first, startDay) * DAY_W, x1: (diff(first, r.task.due) + 1) * DAY_W });
  });

  const shifted = (t: Task) => {
    if (!drag || drag.id !== t.id || !t.due) return t;
    const start = t.start ?? t.due;
    if (drag.mode === "move") return { ...t, start: t.start ? addDays(start, drag.days) : t.start, due: addDays(t.due, drag.days) };
    if (drag.mode === "start") {
      const ns = addDays(start, drag.days);
      return diff(ns, t.due) >= 0 ? { ...t, start: ns } : t;
    }
    const nd = addDays(t.due, drag.days);
    return diff(start, nd) >= 0 ? { ...t, due: nd } : t;
  };

  const days = Array.from({ length: DAYS }, (_, i) => addDays(first, i));
  const width = DAYS * DAY_W;
  const height = rows.length * ROW_H;
  const undated = tasks.filter((t) => !t.due).length;

  const begin = (e: React.PointerEvent, id: string, mode: "move" | "start" | "end") => {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    moved.current = false;
    setDrag({ id, mode, x0: e.clientX, days: 0 });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const days = Math.round((e.clientX - drag.x0) / DAY_W);
    if (days !== drag.days) {
      moved.current = true;
      setDrag({ ...drag, days });
    }
  };
  const end = () => {
    if (!drag) return;
    const t = tasks.find((x) => x.id === drag.id);
    if (t && drag.days !== 0) {
      const after = shifted(t);
      // A task with only a due date gets a start when its start is dragged.
      if (drag.mode === "start" && !t.start) after.start = addDays(t.due!, drag.days);
      onChange(t, after);
    }
    setDrag(null);
  };

  return (
    <div className={s.root} data-frame={`time|${offset}`} data-way="x">
      <div className={s.nav}>
        <Button appearance="subtle" icon={<ChevronLeft20Regular />} aria-label={tl("Früher")} onClick={() => setOffset((o) => o - 2)} />
        <Button appearance="subtle" icon={<ChevronRight20Regular />} aria-label={tl("Später")} onClick={() => setOffset((o) => o + 2)} />
        <Button size="small" onClick={() => setOffset(0)}>
          {tl("Heute")}
        </Button>
        <Text weight="semibold">
          {parse(first).toLocaleDateString(LOCALE, { day: "numeric", month: "short" })} – {parse(addDays(first, DAYS - 1)).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" })}
        </Text>
        {undated > 0 && (
          <Text size={200} className={s.muted}>
            {undated === 1 ? tl("1 Aufgabe ohne Datum") : tl("{0} Aufgaben ohne Datum", undated)}
          </Text>
        )}
      </div>
      <div className={s.scroll} onPointerMove={move} onPointerUp={end}>
        <div style={{ display: "flex", minWidth: LABEL_W + width }}>
          <div style={{ width: LABEL_W, flexShrink: 0, position: "sticky", left: 0, zIndex: 2, background: tokens.colorNeutralBackground1, borderRight: `1px solid ${tokens.colorNeutralStroke2}` }}>
            <div style={{ height: 40, borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }} />
            {rows.map((r, i) =>
              r.kind === "bucket" ? (
                <div key={`b${i}`} style={{ height: ROW_H, display: "flex", alignItems: "center", padding: "0 10px", fontWeight: 600, background: tokens.colorNeutralBackground3 }}>
                  {r.name}
                </div>
              ) : (
                <div
                  key={r.task.id}
                  style={{ height: ROW_H, display: "flex", alignItems: "center", padding: "0 10px 0 18px", cursor: "pointer", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", textDecoration: r.task.progress === 100 ? "line-through" : undefined }}
                  onClick={() => onOpen(r.task.id)}
                  title={r.task.title}
                >
                  {r.task.title}
                </div>
              ),
            )}
          </div>
          <div style={{ position: "relative", width, flexShrink: 0 }} data-part>
            <div style={{ display: "flex", height: 40, borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }}>
              {days.map((d) => {
                const date = parse(d);
                const weekend = date.getDay() === 0 || date.getDay() === 6;
                return (
                  <div key={d} style={{ width: DAY_W, flexShrink: 0, textAlign: "center", fontSize: 11, color: d === today ? tokens.colorBrandForeground1 : tokens.colorNeutralForeground3, background: weekend ? tokens.colorNeutralBackground2 : undefined, fontWeight: d === today ? 700 : 400 }}>
                    <div>{date.getDate() === 1 || d === first ? date.toLocaleDateString(LOCALE, { month: "short" }) : " "}</div>
                    <div>{date.getDate()}</div>
                  </div>
                );
              })}
            </div>
            <svg width={width} height={height} style={{ display: "block" }}>
              {days.map((d, i) => {
                const date = parse(d);
                return (date.getDay() === 0 || date.getDay() === 6) && <rect key={d} x={i * DAY_W} y={0} width={DAY_W} height={height} fill={tokens.colorNeutralBackground2} />;
              })}
              {rows.map((r, i) => r.kind === "bucket" && <rect key={`bg${i}`} x={0} y={i * ROW_H} width={width} height={ROW_H} fill={tokens.colorNeutralBackground3} />)}
              {diff(first, today) >= 0 && diff(first, today) < DAYS && <line x1={(diff(first, today) + 0.5) * DAY_W} x2={(diff(first, today) + 0.5) * DAY_W} y1={0} y2={height} stroke={tokens.colorBrandStroke1} strokeDasharray="3 3" />}
              {/* What a task waits for: an arrow from the end of the other task. */}
              {rows.map((r) => {
                if (r.kind !== "task") return null;
                const to = pos.get(r.task.id);
                if (!to) return null;
                return (r.task.dependsOn ?? []).map((id) => {
                  const from = pos.get(id);
                  if (!from) return null;
                  const x1 = from.x1;
                  const y1 = from.row * ROW_H + ROW_H / 2;
                  const x2 = to.x0;
                  const y2 = to.row * ROW_H + ROW_H / 2;
                  const mid = Math.max(x1 + 8, Math.min(x2 - 8, (x1 + x2) / 2));
                  const late = x2 < x1;
                  return <path key={`${id}>${r.task.id}`} d={`M ${x1} ${y1} H ${mid} V ${y2} H ${x2 - 2} m -5 -4 l 5 4 l -5 4`} fill="none" stroke={late ? tokens.colorPaletteRedBorder2 : tokens.colorNeutralStroke1} strokeWidth={1.5} />;
                });
              })}
              {rows.map((r, i) => {
                if (r.kind !== "task" || !r.task.due) return null;
                const t = shifted(r.task);
                const y = i * ROW_H + 6;
                const done = t.progress === 100;
                const color = done ? tokens.colorPaletteGreenBackground3 : t.due! < today ? tokens.colorPaletteRedBackground3 : tokens.colorBrandBackground;
                if (!t.start) {
                  const cx = (diff(first, t.due!) + 0.5) * DAY_W;
                  return (
                    <g key={t.id} style={{ cursor: "grab" }} onPointerDown={(e) => begin(e, t.id, "move")} onClick={() => !moved.current && onOpen(t.id)}>
                      <rect x={cx - 7} y={y + 2} width={14} height={14} transform={`rotate(45 ${cx} ${y + 9})`} fill={color} />
                    </g>
                  );
                }
                const x0 = diff(first, t.start) * DAY_W;
                const x1 = (diff(first, t.due!) + 1) * DAY_W;
                return (
                  <g key={t.id}>
                    <rect x={x0 + 2} y={y} width={Math.max(8, x1 - x0 - 4)} height={ROW_H - 12} rx={4} fill={color} style={{ cursor: "grab" }} onPointerDown={(e) => begin(e, t.id, "move")} onClick={() => !moved.current && onOpen(t.id)} />
                    <rect x={x0} y={y} width={6} height={ROW_H - 12} fill="transparent" style={{ cursor: "ew-resize" }} onPointerDown={(e) => begin(e, t.id, "start")} />
                    <rect x={x1 - 6} y={y} width={6} height={ROW_H - 12} fill="transparent" style={{ cursor: "ew-resize" }} onPointerDown={(e) => begin(e, t.id, "end")} />
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}
