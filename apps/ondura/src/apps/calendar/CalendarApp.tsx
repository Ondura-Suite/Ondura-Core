import type React from "react";
import { RoomRequestsButton } from "./RoomRequests";
import { BookingsButton } from "./Bookings";
import { useCallback, useEffect, useMemo, useState } from "react";
import { onNewEventRequest, type EventRequest } from "../../lib/bus";
import { Button, Spinner, Tab, TabList, Text, Toolbar, ToolbarDivider, makeStyles, tokens } from "@fluentui/react-components";
import {
  ArrowSync20Regular,
  CalendarAdd20Regular,
  CalendarToday20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  CalendarPerson20Regular,
  Settings20Regular,
} from "@fluentui/react-icons";
import { MenuItem } from "@fluentui/react-components";
import type { Account } from "../../lib/types";
import {
  CalendarOptionsDialog,
  HOLIDAY_COLOR,
  HOLIDAYS_ID,
  OpenSharedCalendarDialog,
  ProposeTimeDialog,
  ShareCalendarDialog,
  onduraSharing,
  WeatherBadge,
  exportCalendar,
  holidayCollection,
  holidayEvents,
  loadCalendarOptions,
  useForecast,
} from "./CalendarExtras";
import { errorMessage, api } from "../../lib/api";
import { COLLECTION_COLORS, pim, type CalEvent, type EditScope, type EventInput, type EventResponse } from "../../lib/pim";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { AppRail } from "../../shell/AppRail";
import { useNotify } from "../../shell/notify";
import { splashDone } from "../../shell/splash";
import { AccountDialog } from "../mail/AccountDialog";
import { CollectionPane } from "../pim/CollectionPane";
import { usePimCollections, writable } from "../pim/usePim";
import { useModuleActive } from "../../suite";
import { MiniMonth } from "./MiniMonth";
import { TimeGrid } from "./TimeGrid";
import { MonthGrid } from "./MonthGrid";
import { EventDetails } from "./EventDetails";
import { EventEditor, type EditorTarget } from "./EventEditor";
import { addDays, addMonths, fmtEventTime, fmtMonth, fromYmd, localRange, startOfDay, startOfWeek, ymd } from "./dates";
import { tl, LOCALE } from "../../lib/i18n";
import { openContextMenu } from "../../shell/contextMenu";
import { onduraFor } from "../../lib/ondura";
import { SubscribeDialog, isSubscription, useSubscriptions } from "./subscriptions";

const useStyles = makeStyles({
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  body: { flex: 1, display: "flex", minHeight: 0 },
  panes: { flex: 1, display: "flex", minHeight: 0, minWidth: 0, padding: "8px", gap: "8px" },
  main: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusLarge,
    boxShadow: tokens.shadow2,
    overflow: "hidden",
  },
  toolbar: { display: "flex", alignItems: "center", gap: "4px", padding: "6px 8px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  range: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, marginLeft: "8px", whiteSpace: "nowrap" },
  spacer: { flex: 1 },
  newBtn: { margin: "8px 8px 4px" },
  results: { flex: 1, overflowY: "auto", padding: "8px 16px" },
  result: {
    display: "flex",
    gap: "12px",
    padding: "10px 8px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  bar: { width: "4px", borderRadius: "2px", flexShrink: 0 },
});

type View = "day" | "workweek" | "week" | "month";
const VIEW_KEY = "ondura-calendar.view";

function loadView(): View {
  try {
    return (localStorage.getItem(VIEW_KEY) as View) || "week";
  } catch {
    return "week";
  }
}

export function CalendarApp() {
  const s = useStyles();
  const notify = useNotify();
  const active = useModuleActive("calendar");
  const { collections, setCollections, accountName, reload, revision, bump, sync, syncing } = usePimCollections("calendar");
  const [view, setView] = useState<View>(loadView);
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [details, setDetails] = useState<{ event: CalEvent; el: HTMLElement } | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CalEvent[] | null>(null);
  const [accountDialog, setAccountDialog] = useState(false);
  const [options, setOptions] = useState(loadCalendarOptions);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [shareFor, setShareFor] = useState<import("../../lib/pim").Collection | null>(null);
  const [openShared, setOpenShared] = useState(false);
  const [proposeFor, setProposeFor] = useState<CalEvent | null>(null);
  const [mailAccounts, setMailAccounts] = useState<Account[]>([]);
  // Mail accounts of the suite's Ondura accounts: their calendar is shared on the server.
  const [onduraKeys, setOnduraKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void Promise.all(mailAccounts.map(async (a) => [a.id, (await onduraFor(a.email).catch(() => null))?.key] as const)).then(
      (l) => live && setOnduraKeys(Object.fromEntries(l.filter((x): x is readonly [string, string] => !!x[1]))),
    );
    return () => {
      live = false;
    };
  }, [mailAccounts]);
  const [sharedIds, setSharedIds] = useState<Set<string>>(new Set());
  const forecast = useForecast(options.weather);

  useEffect(() => {
    api.listAccounts().then(setMailAccounts, () => {});
  }, []);
  useEffect(() => {
    Promise.all(collections.map(async (c) => [c.id, await pim.isSharedCalendar(c.id).catch(() => false)] as const)).then((l) =>
      setSharedIds(new Set(l.filter(([, v]) => v).map(([k]) => k))),
    );
  }, [collections]);

  const { from, to, days } = useMemo(() => {
    if (view === "month") {
      const first = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
      return { from: first, to: addDays(first, 42), days: [] as Date[] };
    }
    const start = view === "day" ? anchor : startOfWeek(anchor);
    const n = view === "day" ? 1 : view === "workweek" ? 5 : 7;
    const list = Array.from({ length: n }, (_, i) => addDays(start, i));
    return { from: start, to: addDays(start, n), days: list };
  }, [view, anchor]);

  const subs = useSubscriptions(onduraKeys, from, to, revision);
  const [subscribeFor, setSubscribeFor] = useState<string | null>(null);
  const paneCollections = useMemo(() => [...collections, ...subs.collections], [collections, subs.collections]);
  const colors = useMemo(() => new Map([...paneCollections.map((c) => [c.id, c.color ?? COLLECTION_COLORS[0]] as const), [HOLIDAYS_ID, HOLIDAY_COLOR] as const]), [paneCollections]);
  const shownEvents = useMemo(() => [...events, ...subs.events, ...holidayEvents(options, from, to)], [events, subs.events, options, from, to]);
  const allCollections = useMemo(() => (options.holidays ? [...paneCollections, holidayCollection(options)] : paneCollections), [paneCollections, options]);
  const colorOf = useCallback((e: CalEvent) => colors.get(e.collectionId) ?? COLLECTION_COLORS[0], [colors]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setEvents(await pim.events(from, to));
    } catch (e) {
      notify(tl("Termine konnten nicht geladen werden"), errorMessage(e), "error");
    } finally {
      setLoading(false);
      splashDone();
    }
  }, [from, to, notify]);

  useEffect(() => {
    void load();
  }, [load, revision, collections]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* ignore */
    }
  }, [view]);

  // Search across all calendars (debounced).
  useEffect(() => {
    if (!query.trim()) {
      setResults(null);
      return;
    }
    const t = setTimeout(() => {
      pim.searchEvents(query.trim()).then(setResults, (e) => notify(tl("Suche fehlgeschlagen"), errorMessage(e), "error"));
    }, 250);
    return () => clearTimeout(t);
  }, [query, notify, revision]);

  // Keyboard: t = today, arrows = navigate, n = new.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!active || editor || el.closest("input, textarea, [contenteditable], [role=dialog]")) return;
      if (e.key === "t") setAnchor(startOfDay(new Date()));
      else if (e.key === "ArrowLeft" && e.altKey) step(-1);
      else if (e.key === "ArrowRight" && e.altKey) step(1);
      else if (e.key === "n") newEvent();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const step = (dir: number) => {
    if (view === "month") setAnchor(addMonths(anchor, dir));
    else setAnchor(addDays(anchor, dir * (view === "day" ? 1 : 7)));
  };

  const calendars = writable(collections);

  const newEvent = (start?: Date, allDay = false) => {
    if (!calendars.length) {
      notify(tl("Kein beschreibbarer Kalender"), tl("Legen Sie zuerst einen Kalender an."), "warning");
      return;
    }
    const base = start ?? (() => {
      const d = new Date();
      d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
      return sameDayOr(anchor, d);
    })();
    setEditor({ mode: "new", start: base, allDay });
  };

  // A message dragged onto the calendar in the app bar: a new appointment
  // with its subject, text and people (once the calendars are loaded).
  const [eventRequest, setEventRequest] = useState<EventRequest | null>(null);
  useEffect(() => onNewEventRequest(setEventRequest), []);
  useEffect(() => {
    if (!eventRequest || !calendars.length) return;
    const start = new Date();
    start.setMinutes(start.getMinutes() < 30 ? 30 : 60, 0, 0);
    setEditor({ mode: "new", start, title: eventRequest.title, body: eventRequest.body, attendees: eventRequest.attendees.join(", ") });
    setEventRequest(null);
  }, [eventRequest, calendars.length]);

  const canEdit = (e: CalEvent) => e.collectionId !== HOLIDAYS_ID && !isSubscription(e.collectionId) && !collections.find((c) => c.id === e.collectionId)?.readOnly;

  /** Drag & drop: new times for an event (recurring: only this occurrence). */
  const reschedule = async (e: CalEvent, start: string, end: string) => {
    const input: EventInput = {
      title: e.title,
      location: e.location,
      body: null,
      start,
      end,
      allDay: e.allDay,
      recurrence: e.isRecurring ? null : e.recurrence,
      rrule: e.isRecurring ? null : e.rrule,
      reminderMinutes: e.reminderMinutes,
      showAs: e.showAs,
      attendees: e.attendees.map((a) => a.address),
      categories: e.categories ?? [],
    };
    // Show the new position at once; the store catches up after the sync.
    setEvents((list) => list.map((x) => (x.id === e.id ? { ...x, start, end } : x)));
    try {
      await pim.updateEvent(e.id, input, e.isRecurring ? "occurrence" : "series");
      bump();
    } catch (err) {
      notify(tl("Termin konnte nicht verschoben werden"), errorMessage(err), "error");
      bump();
    }
  };

  const shiftDays = (e: CalEvent, days: number) => {
    if (e.allDay) {
      const s0 = `${ymd(addDays(fromYmd(e.start), days))}T00:00:00Z`;
      const e0 = `${ymd(addDays(fromYmd(e.end), days))}T00:00:00Z`;
      return reschedule(e, s0, e0);
    }
    const { start, end } = localRange(e);
    return reschedule(e, addDays(start, days).toISOString(), addDays(end, days).toISOString());
  };

  const respond = async (e: CalEvent, response: EventResponse) => {
    setDetails(null);
    try {
      await pim.respondEvent(e.id, response);
      notify(response === "accept" ? tl("Zugesagt") : response === "decline" ? tl("Abgesagt") : tl("Mit Vorbehalt zugesagt"), e.title, "success");
      bump();
    } catch (err) {
      notify(tl("Antwort konnte nicht gesendet werden"), errorMessage(err), "error");
    }
  };

  const remove = async (e: CalEvent, scope: EditScope) => {
    setDetails(null);
    const what = e.isRecurring && scope === "series" ? tl("die gesamte Serie „{0}“", e.title) : `„${e.title || tl("(Ohne Titel)")}“`;
    if (!(await api.confirm(tl("Möchten Sie {0} wirklich löschen?", what), tl("Termin löschen")))) return;
    try {
      await pim.deleteEvent(e.id, scope);
      bump();
    } catch (err) {
      notify(tl("Löschen fehlgeschlagen"), errorMessage(err), "error");
    }
  };

  const rangeLabel = (() => {
    if (view === "month") return fmtMonth(anchor);
    if (view === "day") return anchor.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    const last = days[days.length - 1];
    const sameMonth = days[0].getMonth() === last.getMonth();
    return new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: sameMonth ? "long" : "short", year: "numeric" }).formatRange(days[0], last);
  })();

  const openEvent = (e: CalEvent, el: HTMLElement) => setDetails({ event: e, el });
  const eventMenu = (e: CalEvent, ev: React.MouseEvent) => {
    const el = ev.currentTarget as HTMLElement;
    const editable = canEdit(e);
    openContextMenu(ev, [
      { label: tl("Öffnen"), onClick: () => openEvent(e, el) },
      { label: tl("Bearbeiten"), disabled: !editable, onClick: () => setEditor({ mode: "edit", event: e, scope: e.isRecurring ? "series" : "occurrence" }) },
      "divider",
      { label: tl("Löschen"), disabled: !editable, onClick: () => void remove(e, e.isRecurring ? "series" : "occurrence") },
    ]);
  };

  return (
    <div className={s.root}>
      <SuiteHeader appName={tl("Ondura Mail")} searchPlaceholder={tl("Termine suchen")} onSearch={setQuery} />
      <div className={s.body}>
        <AppRail current="calendar" />
        <div className={s.panes} data-part>
          <CollectionPane
            top={
              <>
                <Button appearance="primary" icon={<CalendarAdd20Regular />} className={s.newBtn} onClick={() => newEvent()}>
                  {tl("Neuer Termin")}
                </Button>
                <MiniMonth
                  selected={anchor}
                  rangeStart={from}
                  rangeEnd={to}
                  onSelect={(d) => {
                    setAnchor(d);
                    setQuery("");
                  }}
                />
              </>
            }
            collections={paneCollections}
            accountName={accountName}
            mode="visibility"
            newLabel={tl("Neuer Kalender")}
            onToggle={async (c, visible) => {
              if (isSubscription(c.id)) return subs.toggle(c.id, visible);
              setCollections((cs) => cs.map((x) => (x.id === c.id ? { ...x, visible } : x)));
              await pim.setVisible(c.id, visible).catch((e) => notify(tl("Fehler"), errorMessage(e), "error"));
              bump();
            }}
            onColor={async (c, color) => {
              if (isSubscription(c.id)) return subs.setColor(c.id, color);
              setCollections((cs) => cs.map((x) => (x.id === c.id ? { ...x, color } : x)));
              await pim.setColor(c.id, color).catch((e) => notify(tl("Fehler"), errorMessage(e), "error"));
            }}
            onCreate={async (name, color) => {
              try {
                await pim.createCollection("calendar", name, color);
                await reload();
              } catch (e) {
                notify(tl("Kalender konnte nicht erstellt werden"), errorMessage(e), "error");
              }
            }}
            onDelete={async (c) => {
              if (!(await api.confirm(tl("Kalender „{0}“ mit allen Terminen löschen?", c.name), tl("Kalender löschen")))) return;
              try {
                await pim.deleteCollection(c.id);
                await reload();
              } catch (e) {
                notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error");
              }
            }}
            onAddAccount={() => setAccountDialog(true)}
            extraItems={(c) => (
              <>
                {((mailAccounts.find((a) => a.id === c.accountId)?.kind.type === "graph" && !sharedIds.has(c.id)) || (onduraKeys[c.accountId] && c.isDefault)) && (
                  <MenuItem onClick={() => setShareFor(c)}>{tl("Freigeben…")}</MenuItem>
                )}
                {onduraKeys[c.accountId] && c.isDefault && <MenuItem onClick={() => setSubscribeFor(onduraKeys[c.accountId])}>{tl("Kalender abonnieren…")}</MenuItem>}
                {isSubscription(c.id) && subs.errors[c.id] && <MenuItem disabled>{tl("Nicht abrufbar: {0}", subs.errors[c.id])}</MenuItem>}
                {isSubscription(c.id) && (
                  <MenuItem
                    onClick={async () => {
                      if (!(await api.confirm(tl("Das Abonnement „{0}“ beenden?", c.name), tl("Abonnement beenden")))) return;
                      await subs.unsubscribe(c.id).catch((e) => notify(tl("Fehler"), errorMessage(e), "error"));
                    }}
                  >
                    {tl("Abonnement beenden")}
                  </MenuItem>
                )}
                <MenuItem
                  disabled={isSubscription(c.id)}
                  onClick={() =>
                    exportCalendar(c).then(
                      (p) => p && notify(tl("Kalender exportiert"), p, "success"),
                      (e) => notify(tl("Export fehlgeschlagen"), errorMessage(e), "error"),
                    )
                  }
                >
                  {tl("Als iCalendar-Datei exportieren…")}
                </MenuItem>
                {sharedIds.has(c.id) && (
                  <MenuItem
                    onClick={() =>
                      pim.closeSharedCalendar(c.id).then(
                        () => reload(),
                        (e) => notify(tl("Fehler"), errorMessage(e), "error"),
                      )
                    }
                  >
                    {tl("Kalender schließen")}
                  </MenuItem>
                )}
              </>
            )}
          />
          <main className={s.main}>
            <Toolbar className={s.toolbar} size="small">
              <Button appearance="subtle" icon={<CalendarToday20Regular />} onClick={() => setAnchor(startOfDay(new Date()))}>
                {tl("Heute")}
              </Button>
              <Button appearance="subtle" icon={<ChevronLeft20Regular />} onClick={() => step(-1)} aria-label={tl("Zurück")} />
              <Button appearance="subtle" icon={<ChevronRight20Regular />} onClick={() => step(1)} aria-label={tl("Weiter")} />
              <span className={s.range}>{results ? tl("Suchergebnisse für „{0}“", query) : rangeLabel}</span>
              {loading && <Spinner size="extra-tiny" style={{ marginLeft: 8 }} />}
              <span className={s.spacer} />
              <TabList size="small" selectedValue={view} onTabSelect={(_, d) => (setView(d.value as View), setQuery(""))}>
                <Tab value="day">{tl("Tag")}</Tab>
                <Tab value="workweek">{tl("Arbeitswoche")}</Tab>
                <Tab value="week">{tl("Woche")}</Tab>
                <Tab value="month">{tl("Monat")}</Tab>
              </TabList>
              <ToolbarDivider />
              <RoomRequestsButton accounts={mailAccounts} />
              <BookingsButton />
              <Button appearance="subtle" icon={<CalendarPerson20Regular />} onClick={() => setOpenShared(true)} title={tl("Kalender einer anderen Person öffnen")} aria-label={tl("Kalender einer anderen Person öffnen")} />
              <Button appearance="subtle" icon={<Settings20Regular />} onClick={() => setOptionsOpen(true)} title={tl("Kalenderoptionen")} aria-label={tl("Kalenderoptionen")} />
              <Button appearance="subtle" icon={syncing ? <Spinner size="extra-tiny" /> : <ArrowSync20Regular />} onClick={sync} disabled={syncing} aria-label={tl("Synchronisieren")} title={tl("Synchronisieren")} />
            </Toolbar>
            <div style={{ display: "contents" }} data-frame={results ? "search" : `${view}|${from.getTime()}`} data-way="x">
              {results ? (
                <div className={s.results} data-list="results">
                  {results.length === 0 && <Text>{tl("Keine Termine gefunden.")}</Text>}
                  {results
                    .slice()
                    .sort((a, b) => b.start.localeCompare(a.start))
                    .map((e) => (
                      <div
                        key={e.id}
                        data-row={e.id}
                        className={s.result}
                        onClick={(ev) => {
                          const target = ev.currentTarget;
                          setAnchor(startOfDay(localRange(e).start));
                          openEvent(e, target);
                        }}
                      >
                        <span className={s.bar} style={{ background: colorOf(e) }} />
                        <span>
                          <Text weight="semibold">{e.title || tl("(Ohne Titel)")}</Text>
                          <br />
                          <Text size={200}>
                            {fmtEventTime(e)}
                            {e.location ? ` · ${e.location}` : ""}
                          </Text>
                        </span>
                      </div>
                    ))}
                </div>
              ) : view === "month" ? (
                <MonthGrid
                  month={anchor}
                  events={shownEvents}
                  dayExtra={(d) => <WeatherBadge forecast={forecast} day={d} />}
                  colorOf={colorOf}
                  onDay={(d) => (setAnchor(d), setView("day"))}
                  onNew={(d) => newEvent(d, true)}
                  onEvent={openEvent}
                  onEventMenu={eventMenu}
                  canEdit={canEdit}
                  onMoveDays={shiftDays}
                />
              ) : (
                <TimeGrid
                  days={days}
                  events={shownEvents}
                  dayExtra={(d) => <WeatherBadge forecast={forecast} day={d} />}
                  secondZone={options.secondZone || null}
                  colorOf={colorOf}
                  onSlot={(d) => newEvent(d)}
                  onEvent={openEvent}
                  onEventMenu={eventMenu}
                  onDay={(d) => (setAnchor(d), setView("day"))}
                  canEdit={canEdit}
                  onChange={(e, start, end) => reschedule(e, start.toISOString(), end.toISOString())}
                />
              )}
            </div>
          </main>
        </div>
      </div>

      <EventDetails
        event={details?.event ?? null}
        anchor={details?.el ?? null}
        calendar={allCollections.find((c) => c.id === details?.event.collectionId)}
        onClose={() => setDetails(null)}
        onEdit={(e, scope) => {
          setDetails(null);
          setEditor({ mode: "edit", event: e, scope });
        }}
        onDelete={remove}
        onRespond={respond}
        onPropose={(e) => (setDetails(null), setProposeFor(e))}
      />
      <CalendarOptionsDialog open={optionsOpen} value={options} onClose={(o) => (o && setOptions(o), setOptionsOpen(false))} />
      <SubscribeDialog open={!!subscribeFor} onSubscribe={(url, name) => subs.subscribe(subscribeFor!, url, name)} onClose={() => setSubscribeFor(null)} />
      <ShareCalendarDialog calendar={shareFor} sharing={shareFor && onduraKeys[shareFor.accountId] ? onduraSharing(onduraKeys[shareFor.accountId]) : null} onClose={() => setShareFor(null)} />
      <OpenSharedCalendarDialog
        open={openShared}
        accounts={mailAccounts}
        onClose={() => setOpenShared(false)}
        onOpened={(c) => (notify(tl("Kalender geöffnet"), c.name, "success"), void reload())}
      />
      <ProposeTimeDialog event={proposeFor} onClose={() => setProposeFor(null)} onDone={() => (notify(tl("Vorschlag gesendet"), proposeFor?.title, "success"), bump())} />
      <EventEditor target={editor} calendars={calendars} onClose={() => setEditor(null)} onSaved={bump} onNotify={notify} />
      <AccountDialog pim open={accountDialog} onClose={() => setAccountDialog(false)} onAdded={() => void reload()} />
    </div>
  );
}

/** `time` on the day of `day` (used for "Neuer Termin" while browsing other weeks). */
function sameDayOr(day: Date, time: Date): Date {
  const d = new Date(day);
  d.setHours(time.getHours(), time.getMinutes(), 0, 0);
  return d;
}
