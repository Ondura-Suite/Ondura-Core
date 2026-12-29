import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Checkbox,
  Dropdown,
  Option,
  Field,
  Input,
  Spinner,
  Text,
  Textarea,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowSync20Regular,
  CalendarLtr16Regular,
  CalendarLtr20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Delete20Regular,
  Dismiss20Regular,
  Home20Regular,
  Star20Filled,
  Star20Regular,
  TaskListLtrRegular,
  ArrowRepeatAll16Regular,
  Alert16Regular,
  Add16Regular,
  Delete16Regular,
  WeatherSunny20Regular,
  WeatherSunny16Regular,
  Flag20Regular,
  Mail16Regular,
  Person16Regular,
} from "@fluentui/react-icons";
import { RecipientInput } from "../mail/RecipientInput";
import { requestOpenMessage } from "../../lib/bus";
import { displayName, formatAddress, parseAddresses } from "../../lib/format";
import type { MessageSummary } from "../../lib/types";
import { api, errorMessage } from "../../lib/api";
import { newTask, pim, type Collection, type Task, type TaskStep } from "../../lib/pim";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { AppRail } from "../../shell/AppRail";
import { useNotify } from "../../shell/notify";
import { splashDone } from "../../shell/splash";
import { AccountDialog } from "../mail/AccountDialog";
import { CollectionPane } from "../pim/CollectionPane";
import { usePimCollections, writable } from "../pim/usePim";
import { addDays, fromYmd, startOfDay, ymd } from "../calendar/dates";
import { tl, LOCALE } from "../../lib/i18n";
import { openContextMenu } from "../../shell/contextMenu";
import { TONES } from "../../shell/tones";

const ACCENT = TONES.tasks.base;

const useStyles = makeStyles({
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  body: { flex: 1, display: "flex", minHeight: 0 },
  panes: { flex: 1, display: "flex", minHeight: 0, minWidth: 0, padding: "8px", gap: "8px" },
  card: { backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow2, overflow: "hidden", display: "flex", flexDirection: "column" },
  main: { flex: 1, minWidth: 0 },
  head: { padding: "20px 24px 8px", display: "flex", alignItems: "center", gap: "8px" },
  title: { fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold, color: ACCENT, flex: 1 },
  add: {
    margin: "8px 24px",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "4px 8px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  list: { flex: 1, overflowY: "auto", padding: "0 24px 24px" },
  item: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minHeight: "52px",
    padding: "2px 8px 2px 4px",
    marginBottom: "2px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  itemSel: { backgroundColor: tokens.colorNeutralBackground1Selected },
  itemText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", padding: "6px 0" },
  done: { textDecoration: "line-through", color: tokens.colorNeutralForeground3 },
  meta: { display: "flex", gap: "10px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, alignItems: "center" },
  overdue: { color: tokens.colorPaletteRedForeground1 },
  sectionBtn: { margin: "12px 0 6px" },
  smart: { padding: "4px 4px 0" },
  smartItem: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    width: "100%",
    minHeight: "34px",
    padding: "0 10px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground1,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  // The pane behind the open list glides there (motion.ts).
  smartSel: { fontWeight: tokens.fontWeightSemibold, ":hover": { backgroundColor: "transparent" }, "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorNeutralBackground1Selected } },
  smartDrop: { backgroundColor: tokens.colorBrandBackground2, outline: `2px dashed ${tokens.colorBrandStroke1}`, outlineOffset: "-2px" },
  count: { marginLeft: "auto", color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  detail: { width: "340px", flexShrink: 0 },
  detailBody: { flex: 1, overflowY: "auto", padding: "16px", display: "flex", flexDirection: "column", gap: "12px" },
  detailFoot: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, padding: "8px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  quick: { display: "flex", gap: "6px", flexWrap: "wrap" },
  empty: { display: "flex", flexDirection: "column", alignItems: "center", gap: "8px", marginTop: "64px", color: tokens.colorNeutralForeground3 },
});

type Smart = "smart:myday" | "smart:important" | "smart:planned" | "smart:all" | "smart:flagged";
const SMART: { id: Smart; name: string; icon: React.JSX.Element }[] = [
  { id: "smart:myday", name: tl("Mein Tag"), icon: <WeatherSunny20Regular /> },
  { id: "smart:important", name: tl("Wichtig"), icon: <Star20Regular /> },
  { id: "smart:planned", name: tl("Geplant"), icon: <CalendarLtr20Regular /> },
  { id: "smart:all", name: tl("Alle"), icon: <Home20Regular /> },
  { id: "smart:flagged", name: tl("Gekennzeichnete E-Mails"), icon: <Flag20Regular /> },
];
const LIST_KEY = "ondura-tasks.list";
const MYDAY_KEY = "ondura-tasks.myDay";

/** Tasks picked for today; the list starts empty every day. */
function loadMyDay(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(MYDAY_KEY) ?? "null");
    return v && v.date === ymd(new Date()) ? v.ids : [];
  } catch {
    return [];
  }
}

function saveMyDay(ids: string[]) {
  try {
    localStorage.setItem(MYDAY_KEY, JSON.stringify({ date: ymd(new Date()), ids }));
  } catch {
    /* ignore */
  }
}

function dueLabel(due: string): { text: string; overdue: boolean } {
  const d = fromYmd(due);
  const today = startOfDay(new Date());
  const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  const text =
    diff === 0 ? tl("Heute") : diff === 1 ? tl("Morgen") : diff === -1 ? tl("Gestern") : d.toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  return { text: tl("Fällig: {0}", text), overdue: diff < 0 };
}

export function TasksApp() {
  const s = useStyles();
  const notify = useNotify();
  const { collections, accountName, reload, revision, bump, sync, syncing } = usePimCollections("tasks");
  const [listId, setListId] = useState<string>(() => {
    try {
      return localStorage.getItem(LIST_KEY) || "smart:all";
    } catch {
      return "smart:all";
    }
  });
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [query, setQuery] = useState("");
  const [accountDialog, setAccountDialog] = useState(false);
  const [myDay, setMyDay] = useState<string[]>(loadMyDay);
  const [flagged, setFlagged] = useState<MessageSummary[]>([]);
  const toggleMyDay = (t: Task) =>
    setMyDay((ids) => {
      const next = ids.includes(t.id) ? ids.filter((x) => x !== t.id) : [...ids, t.id];
      saveMyDay(next);
      return next;
    });
  const loadFlagged = useCallback(() => api.flagged().then(setFlagged, () => setFlagged([])), []);
  useEffect(() => {
    void loadFlagged();
  }, [loadFlagged, revision]);

  useEffect(() => {
    try {
      localStorage.setItem(LIST_KEY, listId);
    } catch {
      /* ignore */
    }
  }, [listId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setTasks(await pim.tasks(null));
    } catch (e) {
      notify(tl("Aufgaben konnten nicht geladen werden"), errorMessage(e), "error");
    } finally {
      setLoading(false);
      splashDone();
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  // Fall back to "Alle" when the selected list disappeared (account removed).
  useEffect(() => {
    if (!listId.startsWith("smart:") && collections.length && !collections.some((c) => c.id === listId)) setListId("smart:all");
  }, [collections, listId]);

  const lists = writable(collections);
  const currentList = collections.find((c) => c.id === listId);
  const smart = SMART.find((x) => x.id === listId);

  const inView = useCallback(
    (t: Task) => {
      if (query && !`${t.title}\n${t.notes}`.toLowerCase().includes(query.toLowerCase())) return false;
      if (listId === "smart:myday") return myDay.includes(t.id) || (!!t.due && t.due <= ymd(new Date()) && !t.completed);
      if (listId === "smart:flagged") return false;
      if (listId === "smart:important") return t.importance === "high";
      if (listId === "smart:planned") return !!t.due;
      if (listId === "smart:all") return true;
      return t.collectionId === listId;
    },
    [listId, query, myDay],
  );

  const visible = useMemo(() => {
    const v = tasks.filter(inView);
    const open = v
      .filter((t) => !t.completed)
      .sort((a, b) => {
        if (listId === "smart:planned") return (a.due ?? "").localeCompare(b.due ?? "");
        return Number(b.importance === "high") - Number(a.importance === "high") || b.created.localeCompare(a.created);
      });
    const done = v.filter((t) => t.completed).sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
    return { open, done };
  }, [tasks, inView, listId]);

  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of tasks) {
      if (t.completed) continue;
      m[t.collectionId] = (m[t.collectionId] ?? 0) + 1;
      if (t.importance === "high") m["smart:important"] = (m["smart:important"] ?? 0) + 1;
      if (myDay.includes(t.id) || (t.due && t.due <= ymd(new Date()))) m["smart:myday"] = (m["smart:myday"] ?? 0) + 1;
      if (t.due) m["smart:planned"] = (m["smart:planned"] ?? 0) + 1;
      m["smart:all"] = (m["smart:all"] ?? 0) + 1;
    }
    if (flagged.length) m["smart:flagged"] = flagged.length;
    return m;
  }, [tasks, myDay, flagged]);

  const selected = tasks.find((t) => t.id === selectedId) ?? null;

  /** Optimistic save; the list reloads from the store on success. */
  const save = async (task: Task) => {
    setTasks((ts) => ts.map((t) => (t.id === task.id ? task : t)));
    try {
      await pim.saveTask(task.collectionId, task);
      bump();
    } catch (e) {
      notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error");
      bump();
    }
  };

  const add = async () => {
    const title = newTitle.trim();
    if (!title) return;
    const target = currentList && !currentList.readOnly ? currentList : lists[0];
    if (!target) {
      notify(tl("Keine beschreibbare Aufgabenliste"), undefined, "warning");
      return;
    }
    const t = newTask(target.id, title);
    if (listId === "smart:important") t.importance = "high";
    if (listId === "smart:planned") t.due = ymd(new Date());
    if (listId === "smart:myday") t.due = ymd(new Date());
    setNewTitle("");
    try {
      await pim.saveTask(target.id, t);
      bump();
    } catch (e) {
      notify(tl("Aufgabe konnte nicht angelegt werden"), errorMessage(e), "error");
    }
  };

  const remove = async (t: Task) => {
    if (!(await api.confirm(tl("Aufgabe „{0}“ löschen?", t.title), tl("Aufgabe löschen")))) return;
    setSelectedId(null);
    try {
      await pim.deleteTask(t.id);
      bump();
    } catch (e) {
      notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const unflag = async (m: MessageSummary) => {
    setFlagged((l) => l.filter((x) => x.id !== m.id));
    await api.setFlagged(m.id, false).catch((e) => notify(tl("Kennzeichnung fehlgeschlagen"), errorMessage(e), "error"));
  };

  /** Turn a flagged message into a task of the default list. */
  const taskFromMail = async (m: MessageSummary) => {
    const target = lists.find((c) => c.isDefault) ?? lists[0];
    if (!target) return notify(tl("Keine beschreibbare Aufgabenliste"), undefined, "warning");
    const t = newTask(target.id, m.subject || tl("(Kein Betreff)"));
    t.notes = tl("E-Mail von {0} ({1}):", displayName(m.from), new Date(m.date).toLocaleString(LOCALE)) + "\n" + m.preview;
    t.due = ymd(new Date());
    try {
      await pim.saveTask(target.id, t);
      bump();
      notify(tl("Aufgabe angelegt"), t.title, "success");
    } catch (e) {
      notify(tl("Aufgabe konnte nicht angelegt werden"), errorMessage(e), "error");
    }
  };

  const toggle = (t: Task) => save({ ...t, completed: !t.completed, completedAt: t.completed ? null : new Date().toISOString() });
  const star = (t: Task) => save({ ...t, importance: t.importance === "high" ? "normal" : "high" });

  // Drag and drop: a task onto another list (moves it), onto "Wichtig" or
  // "Mein Tag".
  const dragged = useRef<Task | null>(null);
  const moveTo = async (t: Task, target: Collection) => {
    setSelectedId(null);
    try {
      // A new task in the target list, then the old one goes.
      await pim.saveTask(target.id, { ...t, id: "", remoteId: "", collectionId: target.id, accountId: target.accountId });
      await pim.deleteTask(t.id);
      notify(tl("Aufgabe verschoben"), target.name, "success");
    } catch (e) {
      notify(tl("Verschieben fehlgeschlagen"), errorMessage(e), "error");
    }
    bump();
  };
  const canDropTask = (c: Collection) => {
    const t = dragged.current;
    return !!t && c.kind === "tasks" && !c.readOnly && c.id !== t.collectionId && !collections.find((x) => x.id === t.collectionId)?.readOnly;
  };
  const dropOnSmart = (id: string) => {
    const t = dragged.current;
    dragged.current = null;
    if (!t) return;
    if (id === "smart:important" && t.importance !== "high") void star(t);
    if (id === "smart:myday" && !myDay.includes(t.id)) toggleMyDay(t);
    if (id === "smart:planned" && !t.due) void save({ ...t, due: ymd(new Date()) });
  };
  const [smartDrop, setSmartDrop] = useState<string | null>(null);

  const listName = (id: string) => collections.find((c) => c.id === id)?.name ?? "";

  const row = (t: Task) => {
    const due = t.due ? dueLabel(t.due) : null;
    return (
      <div key={t.id} data-row={t.id} className={mergeClasses(s.item, t.id === selectedId && s.itemSel)} onClick={() => setSelectedId(t.id)}
        draggable
        onDragStart={(e) => {
          dragged.current = t;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", t.title);
        }}
        onDragEnd={() => (dragged.current = null)}
        onContextMenu={(e) => {
          setSelectedId(t.id);
          openContextMenu(e, [
            { label: t.completed ? tl("Als nicht erledigt markieren") : tl("Als erledigt markieren"), onClick: () => void toggle(t) },
            { label: t.importance === "high" ? tl("Wichtig entfernen") : tl("Als wichtig markieren"), onClick: () => void star(t) },
            { label: myDay.includes(t.id) ? tl("Aus „Mein Tag“ entfernen") : tl("Zu „Mein Tag“ hinzufügen"), onClick: () => toggleMyDay(t) },
            "divider",
            { label: tl("Aufgabe löschen"), onClick: () => void remove(t) },
          ]);
        }}
      >
        <Checkbox shape="circular" checked={t.completed} onClick={(e) => e.stopPropagation()} onChange={() => toggle(t)} aria-label={tl("Erledigt")} />
        <div className={s.itemText}>
          <span className={t.completed ? s.done : undefined}>{t.title || tl("(Ohne Titel)")}</span>
          <span className={s.meta}>
            {(listId.startsWith("smart:") || !currentList) && <span>{listName(t.collectionId)}</span>}
            {due && !t.completed && (
              <span className={due.overdue ? s.overdue : undefined} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <CalendarLtr16Regular /> {due.text}
              </span>
            )}
            {!!t.steps?.length && (
              <span>
                {t.steps.filter((x) => x.done).length} {tl("von")} {t.steps.length}
              </span>
            )}
            {t.recurrence && <ArrowRepeatAll16Regular aria-label={tl("Wiederholt sich")} />}
            {t.reminder && !t.completed && <Alert16Regular aria-label={tl("Erinnerung")} />}
            {t.notes && <span>{tl("Notiz")}</span>}
            {myDay.includes(t.id) && listId !== "smart:myday" && <WeatherSunny16Regular aria-label={tl("Mein Tag")} />}
            {!!t.assignees?.length && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <Person16Regular /> {t.assignees.map((a) => a.name || a.email).join(", ")}
              </span>
            )}
          </span>
        </div>
        <Button
          appearance="subtle"
          icon={t.importance === "high" ? <Star20Filled color={ACCENT} /> : <Star20Regular />}
          aria-label={t.importance === "high" ? tl("Wichtig entfernen") : tl("Als wichtig markieren")}
          onClick={(e) => {
            e.stopPropagation();
            void star(t);
          }}
        />
      </div>
    );
  };

  return (
    <div className={s.root}>
      <SuiteHeader appName={tl("Ondura Mail")} searchPlaceholder={tl("Aufgaben suchen")} onSearch={setQuery} />
      <div className={s.body}>
        <AppRail current="tasks" />
        <div className={s.panes} data-part>
          <CollectionPane
            top={
              <div className={s.smart}>
                {SMART.map((x) => (
                  <button
                    key={x.id}
                    data-on={listId === x.id || undefined}
                    className={mergeClasses(s.smartItem, listId === x.id && s.smartSel, smartDrop === x.id && s.smartDrop)}
                    onClick={() => setListId(x.id)}
                    onDragOver={(e) => {
                      if (!dragged.current || !["smart:important", "smart:myday", "smart:planned"].includes(x.id)) return;
                      e.preventDefault();
                      if (smartDrop !== x.id) setSmartDrop(x.id);
                    }}
                    onDragLeave={() => setSmartDrop((d) => (d === x.id ? null : d))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setSmartDrop(null);
                      dropOnSmart(x.id);
                    }}
                  >
                    {x.icon}
                    {x.name}
                    {counts[x.id] ? <span className={s.count} data-pop={counts[x.id]}>{counts[x.id]}</span> : null}
                  </button>
                ))}
              </div>
            }
            collections={collections}
            accountName={accountName}
            mode="select"
            canDrop={canDropTask}
            onDrop={(c) => {
              const t = dragged.current;
              dragged.current = null;
              if (t) void moveTo(t, c);
            }}
            selectedId={listId}
            onSelect={setListId}
            counts={counts}
            newLabel={tl("Neue Liste")}
            onCreate={async (name) => {
              try {
                const c = await pim.createCollection("tasks", name, null);
                await reload();
                setListId(c.id);
              } catch (e) {
                notify(tl("Liste konnte nicht erstellt werden"), errorMessage(e), "error");
              }
            }}
            onDelete={async (c) => {
              if (!(await api.confirm(tl("Liste „{0}“ mit allen Aufgaben löschen?", c.name), tl("Liste löschen")))) return;
              await pim.deleteCollection(c.id).catch((e) => notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error"));
              setListId("smart:all");
              await reload();
            }}
            onAddAccount={() => setAccountDialog(true)}
          />

          <main className={mergeClasses(s.card, s.main)}>
            <div className={s.head}>
              <span className={s.title}>{smart?.name ?? currentList?.name ?? tl("Aufgaben")}</span>
              {loading && <Spinner size="extra-tiny" />}
              <Button appearance="subtle" icon={syncing ? <Spinner size="extra-tiny" /> : <ArrowSync20Regular />} disabled={syncing} onClick={sync} aria-label={tl("Synchronisieren")} title={tl("Synchronisieren")} />
            </div>
            {!(currentList?.readOnly) && listId !== "smart:flagged" && (
              <div className={s.add}>
                <Add20Regular color={ACCENT} />
                <Input
                  appearance="underline"
                  style={{ flex: 1 }}
                  value={newTitle}
                  placeholder={tl("Aufgabe hinzufügen")}
                  onChange={(_, d) => setNewTitle(d.value)}
                  onKeyDown={(e) => e.key === "Enter" && add()}
                />
                <Button appearance="subtle" disabled={!newTitle.trim()} onClick={add}>
                  {tl("Hinzufügen")}
                </Button>
              </div>
            )}
            <div className={s.list} data-list={query ? "search" : listId}>
              {listId === "smart:flagged" &&
                flagged
                  .filter((m) => !query || `${m.subject}\n${m.preview}`.toLowerCase().includes(query.toLowerCase()))
                  .map((m) => (
                    <div
                      key={m.id}
                      data-row={m.id}
                      className={s.item}
                      onClick={() => requestOpenMessage(m.id)}
                      onContextMenu={(e) =>
                        openContextMenu(e, [
                          { label: tl("In Ondura Mail öffnen"), onClick: () => requestOpenMessage(m.id) },
                          { label: tl("Als Aufgabe übernehmen"), onClick: () => void taskFromMail(m) },
                          { label: tl("Kennzeichnung entfernen"), onClick: () => void unflag(m) },
                        ])
                      }
                    >
                      <Checkbox shape="circular" checked={false} onClick={(e) => e.stopPropagation()} onChange={() => unflag(m)} aria-label={tl("Erledigt")} />
                      <div className={s.itemText}>
                        <span>{m.subject || tl("(Kein Betreff)")}</span>
                        <span className={s.meta}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            <Mail16Regular /> {displayName(m.from)}
                          </span>
                          <span>{new Date(m.date).toLocaleDateString(LOCALE)}</span>
                        </span>
                      </div>
                    </div>
                  ))}
              {listId === "smart:flagged" && flagged.length === 0 && (
                <div className={s.empty}>
                  <Flag20Regular style={{ fontSize: 48 }} />
                  <Text>{tl("Gekennzeichnete E-Mails erscheinen hier.")}</Text>
                </div>
              )}
              {visible.open.map(row)}
              {visible.open.length === 0 && visible.done.length === 0 && !loading && listId !== "smart:flagged" && (
                <div className={s.empty}>
                  <TaskListLtrRegular style={{ fontSize: 48 }} />
                  <Text>{query ? tl("Keine passenden Aufgaben.") : tl("Keine offenen Aufgaben – gut gemacht!")}</Text>
                </div>
              )}
              {visible.done.length > 0 && (
                <>
                  <Button appearance="subtle" size="small" data-row="/done" className={s.sectionBtn} icon={showDone ? <ChevronDown16Regular /> : <ChevronRight16Regular />} onClick={() => setShowDone(!showDone)}>
                    {tl("Erledigt (")}{visible.done.length})
                  </Button>
                  {showDone && visible.done.map(row)}
                </>
              )}
            </div>
          </main>

          {selected && (
            <aside className={mergeClasses(s.card, s.detail)} data-surface="side" data-frame={selected.id}>
            <TaskDetail
              key={selected.id}
              task={selected}
              listName={listName(selected.collectionId)}
              readOnly={!!collections.find((c) => c.id === selected.collectionId)?.readOnly}
              planner={!!collections.find((c) => c.id === selected.collectionId)?.remoteId.startsWith("planner:")}
              inMyDay={myDay.includes(selected.id)}
              onMyDay={() => toggleMyDay(selected)}
              onSave={save}
              onToggle={() => toggle(selected)}
              onStar={() => star(selected)}
              onDelete={() => remove(selected)}
              onClose={() => setSelectedId(null)}
            />
            </aside>
          )}
        </div>
      </div>
      <AccountDialog pim open={accountDialog} onClose={() => setAccountDialog(false)} onAdded={() => void reload()} />
    </div>
  );
}

function TaskDetail({
  task,
  listName,
  readOnly,
  planner,
  inMyDay,
  onMyDay,
  onSave,
  onToggle,
  onStar,
  onDelete,
  onClose,
}: {
  task: Task;
  listName: string;
  readOnly: boolean;
  planner: boolean;
  inMyDay: boolean;
  onMyDay: () => void;
  onSave: (t: Task) => void;
  onToggle: () => void;
  onStar: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const s = useStyles();
  const [title, setTitle] = useState(task.title);
  const [notes, setNotes] = useState(task.notes);
  const [assignees, setAssignees] = useState((task.assignees ?? []).map((a) => formatAddress(a)).join(", "));
  const commit = (patch: Partial<Task>) => onSave({ ...task, ...patch });
  const today = startOfDay(new Date());
  const nextMonday = addDays(today, ((8 - today.getDay()) % 7) || 7);

  return (
    <>
      <div className={s.detailBody}>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Checkbox shape="circular" checked={task.completed} onChange={onToggle} disabled={readOnly} />
          <Input
            appearance="underline"
            style={{ flex: 1, fontWeight: 600 }}
            value={title}
            disabled={readOnly}
            onChange={(_, d) => setTitle(d.value)}
            onBlur={() => title.trim() && title !== task.title && commit({ title: title.trim() })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <Button appearance="subtle" disabled={readOnly} icon={task.importance === "high" ? <Star20Filled color={ACCENT} /> : <Star20Regular />} onClick={onStar} aria-label={tl("Wichtig")} />
        </div>
        <Steps task={task} readOnly={readOnly} onChange={(steps) => commit({ steps })} />
        <Button appearance={inMyDay ? "primary" : "secondary"} icon={<WeatherSunny16Regular />} onClick={onMyDay} style={{ alignSelf: "flex-start" }}>
          {inMyDay ? tl("Aus „Mein Tag“ entfernen") : tl("Zu „Mein Tag“ hinzufügen")}
        </Button>
        {planner && (
          <Field label={tl("Zugewiesen an")}>
            <div onBlur={() => setTimeout(() => {
              const next = parseAddresses(assignees);
              const cur = task.assignees ?? [];
              if (next.map((a) => a.email.toLowerCase()).join() !== cur.map((a) => a.email.toLowerCase()).join()) commit({ assignees: next });
            }, 200)}>
              <RecipientInput appearance="outline" value={assignees} onChange={setAssignees} placeholder={tl("Personen zuweisen")} />
            </div>
          </Field>
        )}
        <Field label={tl("Fälligkeitsdatum")}>
          <Input type="date" value={task.due ?? ""} disabled={readOnly} onChange={(_, d) => commit({ due: d.value || null })} />
        </Field>
        {!readOnly && (
          <div className={s.quick}>
            <Button size="small" onClick={() => commit({ due: ymd(today) })}>
              {tl("Heute")}
            </Button>
            <Button size="small" onClick={() => commit({ due: ymd(addDays(today, 1)) })}>
              {tl("Morgen")}
            </Button>
            <Button size="small" onClick={() => commit({ due: ymd(nextMonday) })}>
              {tl("Nächste Woche")}
            </Button>
            {task.due && (
              <Button size="small" appearance="subtle" icon={<Dismiss20Regular />} onClick={() => commit({ due: null })}>
                {tl("Entfernen")}
              </Button>
            )}
          </div>
        )}
        <Field label={tl("Wiederholen")} hint={task.recurrence && !task.due ? tl("Braucht ein Fälligkeitsdatum") : undefined}>
          <Dropdown
            disabled={readOnly}
            value={REPEAT_LABEL[repeatKind(task)]}
            selectedOptions={[repeatKind(task)]}
            onOptionSelect={(_, d) => commit(repeatPatch(task, d.optionValue as RepeatKind))}
          >
            {(Object.keys(REPEAT_LABEL) as RepeatKind[]).map((k) => (
              <Option key={k} value={k}>
                {REPEAT_LABEL[k]}
              </Option>
            ))}
          </Dropdown>
        </Field>
        <Field label={tl("Erinnerung")}>
          <div style={{ display: "flex", gap: 6 }}>
            <Input
              type="datetime-local"
              style={{ flex: 1 }}
              disabled={readOnly}
              value={task.reminder ? toLocalInput(new Date(task.reminder)) : ""}
              onChange={(_, d) => commit({ reminder: d.value ? new Date(d.value).toISOString() : null })}
            />
            {!task.reminder && !readOnly && (
              <Button size="small" onClick={() => commit({ reminder: tomorrowAt9().toISOString() })}>
                {tl("Morgen 9:00")}
              </Button>
            )}
            {task.reminder && !readOnly && <Button size="small" appearance="subtle" icon={<Dismiss20Regular />} aria-label={tl("Erinnerung entfernen")} onClick={() => commit({ reminder: null })} />}
          </div>
        </Field>
        <Field label={tl("Notiz")}>
          <Textarea value={notes} disabled={readOnly} rows={8} resize="vertical" onChange={(_, d) => setNotes(d.value)} onBlur={() => notes !== task.notes && commit({ notes })} />
        </Field>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
          {tl("Liste:")} {listName}
        </Text>
      </div>
      <div className={s.detailFoot}>
        <Button appearance="subtle" icon={<Dismiss20Regular />} onClick={onClose} aria-label={tl("Schließen")} />
        <span>
          {task.completed && task.completedAt
            ? tl("Erledigt am {0}", new Date(task.completedAt).toLocaleDateString(LOCALE))
            : tl("Erstellt am {0}", new Date(task.created).toLocaleDateString(LOCALE))}
        </span>
        <Button appearance="subtle" disabled={readOnly} icon={<Delete20Regular />} onClick={onDelete} aria-label={tl("Löschen")} />
      </div>
    </>
  );
}

type RepeatKind = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly";
const REPEAT_LABEL: Record<RepeatKind, string> = {
  none: tl("Nie"),
  daily: tl("Täglich"),
  weekdays: tl("Werktags (Mo–Fr)"),
  weekly: tl("Wöchentlich"),
  monthly: tl("Monatlich"),
  yearly: tl("Jährlich"),
};

function repeatKind(t: Task): RepeatKind {
  const r = t.recurrence;
  if (!r) return "none";
  if (r.freq === "weekly" && r.byDay.length === 5 && !r.byDay.includes("SA") && !r.byDay.includes("SU")) return "weekdays";
  return r.freq;
}

function repeatPatch(t: Task, kind: RepeatKind): Partial<Task> {
  if (kind === "none") return { recurrence: null };
  const due = t.due ?? ymd(new Date());
  const base = { interval: 1, until: null, count: null };
  const recurrence =
    kind === "weekdays"
      ? { ...base, freq: "weekly" as const, byDay: ["MO", "TU", "WE", "TH", "FR"] }
      : kind === "weekly"
        ? { ...base, freq: "weekly" as const, byDay: [["SU", "MO", "TU", "WE", "TH", "FR", "SA"][fromYmd(due).getDay()]] }
        : { ...base, freq: kind, byDay: [] };
  return { recurrence, due };
}

function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function tomorrowAt9(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

/** Checklist of a task ("Schritte"). */
function Steps({ task, readOnly, onChange }: { task: Task; readOnly: boolean; onChange: (steps: TaskStep[]) => void }) {
  const [text, setText] = useState("");
  const steps = task.steps ?? [];
  const add = () => {
    const title = text.trim();
    if (!title) return;
    onChange([...steps, { title, done: false }]);
    setText("");
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }} data-list="steps">
      {steps.map((st, i) => (
        <div key={i} data-row={`${st.title}/${steps.slice(0, i).filter((x) => x.title === st.title).length}`} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Checkbox
            shape="circular"
            size="medium"
            checked={st.done}
            disabled={readOnly}
            onChange={() => onChange(steps.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))}
          />
          <span style={{ flex: 1, textDecoration: st.done ? "line-through" : undefined, color: st.done ? tokens.colorNeutralForeground3 : undefined }}>{st.title}</span>
          {!readOnly && <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Schritt löschen")} onClick={() => onChange(steps.filter((_, j) => j !== i))} />}
        </div>
      ))}
      {!readOnly && (
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Add16Regular color={ACCENT} style={{ margin: "0 8px" }} />
          <Input appearance="underline" size="small" style={{ flex: 1 }} placeholder={tl("Schritt hinzufügen")} value={text} onChange={(_, d) => setText(d.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        </div>
      )}
    </div>
  );
}
