// Ondura Meet laid out like a team chat app: the bar on the left (Chat,
// Calendar, one's own status), the calendar with Join on meetings, the
// Files and Photos tabs of a conversation, and the emoji and GIF pickers of
// the message box.

import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Button,
  CounterBadge,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Select,
  Spinner,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Alert24Filled,
  Alert24Regular,
  Call24Filled,
  Call24Regular,
  ArrowDownload16Regular,
  ArrowUpload16Regular,
  Calendar24Filled,
  PeopleTeam24Filled,
  PeopleTeam24Regular,
  Calendar24Regular,
  CalendarAdd20Regular,
  Chat24Filled,
  Chat24Regular,
  Chat20Regular,
  Checkmark20Filled,
  Checkmark20Regular,
  ChevronLeft20Regular,
  Dismiss20Regular,
  Key20Regular,
  Link20Regular,
  Open20Regular,
  QuestionCircle20Regular,
  Settings24Filled,
  Settings24Regular,
  Video20Regular,
  ChevronRight20Regular,
  Emoji20Regular,
  Gif20Regular,
  Search16Regular,
  VideoAdd20Regular,
} from "@fluentui/react-icons";
import { LOCALE, tl } from "../../lib/i18n";
import { isTauri } from "../../lib/api";
import { formatSize } from "../../lib/cloud";
import { FileIcon } from "../../shell/fileIcon";
import { PANE } from "../../shell/theme";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";
import { meetingToken, type CalEvent, type ChatFile, type EventDetail, type Gif, type MeetApi, type Message } from "./api";
import { table } from "../../lib/table";

const useStyles = makeStyles({
  rail: { width: "68px", flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: "2px", padding: "8px 0 10px" },
  railBtn: {
    position: "relative",
    width: "60px",
    border: "none",
    background: "transparent",
    color: tokens.colorNeutralForeground3,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase100,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "2px",
    padding: "8px 0 6px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ":hover": { color: tokens.colorNeutralForeground1, backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  railOn: {
    color: tokens.colorBrandForeground1,
    fontWeight: tokens.fontWeightSemibold,
    "::before": { content: '""', position: "absolute", left: "-4px", top: "12px", bottom: "12px", width: "3px", borderRadius: "2px", backgroundColor: tokens.colorBrandBackground },
  },
  railBadge: { position: "absolute", top: "2px", right: "10px" },
  cal: { ...PANE, flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  calBar: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 18px 6px" },
  calNav: { display: "flex", alignItems: "center", gap: "4px", padding: "2px 18px 8px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  calHead: { display: "grid", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  dayHead: { padding: "6px 0", textAlign: "center", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, cursor: "pointer" },
  dayNum: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1, marginLeft: "4px" },
  today: { color: tokens.colorBrandForeground1 },
  calBody: { flex: 1, overflowY: "auto", position: "relative" },
  calCols: { display: "grid", position: "relative" },
  hour: { height: "48px", boxSizing: "border-box", fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3, textAlign: "right", paddingRight: "6px", transform: "translateY(-7px)" },
  day: { position: "relative", borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, backgroundImage: `repeating-linear-gradient(to bottom, ${tokens.colorNeutralStroke2} 0, ${tokens.colorNeutralStroke2} 1px, transparent 1px, transparent 48px)` },
  ev: {
    position: "absolute",
    left: "3px",
    right: "3px",
    borderRadius: "4px",
    padding: "3px 6px",
    boxSizing: "border-box",
    overflow: "hidden",
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorBrandBackground2,
    borderLeft: `3px solid ${tokens.colorBrandStroke1}`,
    color: tokens.colorNeutralForeground1,
  },
  evJoin: { position: "absolute", top: "3px", right: "4px", minWidth: 0, height: "24px", padding: "0 10px" },
  now: { position: "absolute", left: 0, right: 0, height: "2px", backgroundColor: tokens.colorPaletteRedBackground3, zIndex: 2 },
  evTent: { backgroundImage: `repeating-linear-gradient(135deg, transparent 0 6px, ${tokens.colorNeutralStroke2} 6px 9px)` },
  evOpen: { backgroundColor: tokens.colorNeutralBackground1, border: `1px dashed ${tokens.colorBrandStroke1}`, borderLeftWidth: "3px", borderLeftStyle: "solid" },
  evDeclined: { opacity: 0.55, textDecoration: "line-through" },
  month: { flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gridTemplateRows: "auto repeat(6, minmax(0, 1fr))", position: "relative", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  monthDow: { padding: "6px 8px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, textAlign: "center", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  monthCell: { borderRight: `1px solid ${tokens.colorNeutralStroke2}`, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, padding: "4px", display: "flex", flexDirection: "column", gap: "2px", minHeight: 0, overflow: "hidden" },
  monthOther: { backgroundColor: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground3 },
  monthNum: { alignSelf: "flex-end", border: "none", background: "transparent", color: "inherit", fontFamily: "inherit", fontSize: tokens.fontSizeBase200, cursor: "pointer", borderRadius: "12px", minWidth: "24px", height: "24px", padding: "0 6px", ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  monthToday: { backgroundColor: tokens.colorBrandBackground, color: tokens.colorNeutralForegroundOnBrand, ":hover": { backgroundColor: tokens.colorBrandBackgroundHover } },
  monthEv: { fontSize: tokens.fontSizeBase200, padding: "1px 6px", borderRadius: "3px", backgroundColor: tokens.colorBrandBackground2, borderLeft: `3px solid ${tokens.colorBrandStroke1}`, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", cursor: "pointer" },
  monthMore: { border: "none", background: "transparent", color: tokens.colorBrandForeground1, fontFamily: "inherit", fontSize: tokens.fontSizeBase200, textAlign: "left", cursor: "pointer", padding: "0 6px" },
  files: { flex: 1, overflowY: "auto", padding: "12px 18px" },
  fileRow: { display: "grid", gridTemplateColumns: "28px minmax(0, 1fr) minmax(90px, 220px) 120px 80px 32px", alignItems: "center", gap: "12px", padding: "7px 8px", borderRadius: tokens.borderRadiusMedium, ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  fileHead: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, ":hover": { backgroundColor: "transparent" } },
  photos: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "8px" },
  photo: { aspectRatio: "1", borderRadius: tokens.borderRadiusLarge, overflow: "hidden", backgroundColor: tokens.colorNeutralBackground3, display: "flex", alignItems: "center", justifyContent: "center", cursor: "zoom-in", border: "none", padding: 0 },
  photoImg: { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  emojiCats: { display: "flex", gap: "2px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, paddingBottom: "6px", marginBottom: "6px" },
  emojiGrid: { display: "grid", gridTemplateColumns: "repeat(8, 1fr)", maxHeight: "220px", overflowY: "auto", width: "300px" },
  emoji: { border: "none", background: "transparent", fontSize: "20px", lineHeight: 1, padding: "5px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  emojiOn: { backgroundColor: tokens.colorBrandBackground2 },
  gifs: { width: "340px", display: "flex", flexDirection: "column", gap: "8px" },
  gifGrid: { columnCount: 2, columnGap: "6px", height: "300px", overflowY: "auto" },
  gifCell: { display: "block", width: "100%", border: "none", padding: 0, margin: "0 0 6px", borderRadius: tokens.borderRadiusMedium, overflow: "hidden", cursor: "pointer", backgroundColor: tokens.colorNeutralBackground3, breakInside: "avoid" },
  gifSec: { columnSpan: "all", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, padding: "2px 2px 6px" },
  gifNote: { columnSpan: "all", padding: "14px 6px", textAlign: "center", color: tokens.colorNeutralForeground3 },
});

// ------------------------------------------------------------------ rail --

export type MeetSection = "activity" | "chat" | "teams" | "calendar" | "calls" | "settings";

export function MeetRail({ section, unread, teams, activity, onSection, me }: { section: MeetSection; unread: number; teams: number; activity: number; onSection: (s: MeetSection) => void; me: ReactNode }) {
  const s = useStyles();
  const item = (id: MeetSection, label: string, key: string, on: ReactNode, off: ReactNode, badge?: number) => (
    <Tooltip content={`${label} (${tl("Strg")}+${key})`} relationship="description" positioning="after">
      <button className={mergeClasses("nx-press", s.railBtn, section === id && s.railOn)} data-on={section === id || undefined} onClick={() => onSection(id)} aria-pressed={section === id}>
        {section === id ? on : off}
        <span>{label}</span>
        {!!badge && <CounterBadge className={s.railBadge} count={badge} data-pop={badge} size="small" color="danger" overflowCount={99} />}
      </button>
    </Tooltip>
  );
  // Ctrl+1 activity, Ctrl+2 chat, Ctrl+3 teams, Ctrl+4 calendar, Ctrl+5 calls, as in Teams.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const to = ({ "1": "activity", "2": "chat", "3": "teams", "4": "calendar", "5": "calls" } as Record<string, MeetSection>)[e.key];
      if (!to) return;
      e.preventDefault();
      onSection(to);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onSection]);
  return (
    <nav className={s.rail} data-mark="::before" aria-label={tl("Meet")}>
      {item("activity", tl("Aktivität"), "1", <Alert24Filled />, <Alert24Regular />, activity)}
      {item("chat", tl("Chat"), "2", <Chat24Filled />, <Chat24Regular />, unread)}
      {item("teams", tl("Teams"), "3", <PeopleTeam24Filled />, <PeopleTeam24Regular />, teams)}
      {item("calendar", tl("Kalender"), "4", <Calendar24Filled />, <Calendar24Regular />)}
      {item("calls", tl("Anrufe"), "5", <Call24Filled />, <Call24Regular />)}
      <span style={{ flex: 1 }} />
      <Tooltip content={`${tl("Einstellungen")} (${tl("Strg")}+,)`} relationship="description" positioning="after">
        <button className={mergeClasses("nx-press", s.railBtn, section === "settings" && s.railOn)} data-on={section === "settings" || undefined} onClick={() => onSection("settings")} aria-pressed={section === "settings"}>
          {section === "settings" ? <Settings24Filled /> : <Settings24Regular />}
          <span>{tl("Einstell.")}</span>
        </button>
      </Tooltip>
      {me}
    </nav>
  );
}

// -------------------------------------------------------------- calendar --

const HOUR = 48;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

type CalMode = "day" | "workweek" | "week" | "month";
const CAL_MODE_KEY = "ondura.meet.calMode";
const fmtTime = (t: number) => new Date(t * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
/** An invitation one can answer (not one's own meeting, not a cancelled one). */
const isInvite = (e: CalEvent) => !e.blocksOnly && !!e.organizer && !!e.response && e.response !== "organizer" && !e.cancelled;

/** Meet → Calendar, like Teams: day, work week, week or month; meetings with
 * an Ondura Meet link have Join; a right-click or a click offers open,
 * join, copy link, chat with the participants and the RSVP answers. */
export function MeetCalendar({ api, onJoin, onJoinId, onMeetNow, onChatWith, busy, report }: { api: MeetApi; onJoin: (url: string) => void; onJoinId: () => void; onMeetNow: () => void; onChatWith: (emails: string[], name: string) => void; busy: boolean; report: (e: unknown) => void }) {
  const s = useStyles();
  const [ref, setRef] = useState(() => new Date());
  const [mode, setModeState] = useState<CalMode>(() => {
    const m = localStorage.getItem(CAL_MODE_KEY);
    return m === "day" || m === "week" || m === "month" || m === "workweek" ? m : "workweek";
  });
  const setMode = (m: CalMode) => (localStorage.setItem(CAL_MODE_KEY, m), setModeState(m));
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [create, setCreate] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const [ctx, setCtx] = useState<{ e: CalEvent; x: number; y: number } | null>(null);
  const [open, setOpen] = useState<CalEvent | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const first = useMemo(() => {
    const d = dayStart(ref);
    if (mode === "month") {
      const m1 = new Date(d.getFullYear(), d.getMonth(), 1);
      m1.setDate(1 - ((m1.getDay() + 6) % 7));
      return m1;
    }
    if (mode !== "day") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
  }, [ref, mode]);
  const days = mode === "month" ? 42 : mode === "week" ? 7 : mode === "workweek" ? 5 : 1;
  const from = Math.floor(first.getTime() / 1000);
  const to = Math.floor(new Date(first.getFullYear(), first.getMonth(), first.getDate() + days).getTime() / 1000);
  useEffect(() => {
    let live = true;
    setEvents(null);
    api.events(from, to).then((l) => live && setEvents(l.filter((e) => !e.cancelled)), (e) => (live && setEvents([]), report(e)));
    return () => {
      live = false;
    };
  }, [api, from, to, tick, report]);
  useEffect(() => {
    if (body.current && mode !== "month") body.current.scrollTop = 7.5 * HOUR;
  }, [mode]);
  const now = Date.now() / 1000;
  const dayList = Array.from({ length: days }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
  const last = dayList[dayList.length - 1];
  const title =
    mode === "month"
      ? new Date(ref.getFullYear(), ref.getMonth(), 1).toLocaleDateString(LOCALE, { month: "long", year: "numeric" })
      : mode === "day"
        ? first.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
        : `${first.toLocaleDateString(LOCALE, { day: "numeric", month: "short" })} – ${last.toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" })}`;
  const cols = `56px repeat(${days}, minmax(0, 1fr))`;
  const step = (n: number) => setRef(mode === "month" ? new Date(ref.getFullYear(), ref.getMonth() + n, 1) : new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + n * (mode === "day" ? 1 : 7)));
  const todayKey = new Date().toDateString();
  const respond = async (e: CalEvent, r: "accepted" | "tentative" | "declined") => {
    try {
      await api.respond(e.id, r, e.isRecurring ? e.occurrenceStart : undefined);
      setTick((t) => t + 1);
    } catch (x) {
      report(x);
    }
  };
  const chatWith = async (e: CalEvent) => {
    try {
      const d = await api.event(e.id);
      const emails = [...new Set([d.event.organizer?.email ?? "", ...(d.event.attendees ?? []).filter((a) => a.kind !== "resource").map((a) => a.email)].map((x) => x.toLowerCase()).filter(Boolean))];
      onChatWith(emails, e.subject || "");
    } catch (x) {
      report(x);
    }
  };
  const look = (e: CalEvent) => mergeClasses(e.response === "tentative" && s.evTent, (e.response === "notresponded" || e.response === "none") && isInvite(e) && s.evOpen, e.response === "declined" && s.evDeclined);
  const evProps = (e: CalEvent) => ({
    onClick: (ev: React.MouseEvent) => (ev.stopPropagation(), !e.blocksOnly && setOpen(e)),
    onContextMenu: (ev: React.MouseEvent) => (ev.preventDefault(), ev.stopPropagation(), !e.blocksOnly && setCtx({ e, x: ev.clientX, y: ev.clientY })),
  });
  const modes: [CalMode, string, string][] = [
    ["day", tl("Tag"), tl("Einen Tag anzeigen")],
    ["workweek", tl("Arbeitswoche"), tl("Montag bis Freitag anzeigen")],
    ["week", tl("Woche"), tl("Die ganze Woche anzeigen")],
    ["month", tl("Monat"), tl("Den Monat anzeigen")],
  ];
  const prevTip = mode === "month" ? tl("Vorheriger Monat") : mode === "day" ? tl("Vorheriger Tag") : tl("Vorherige Woche");
  const nextTip = mode === "month" ? tl("Nächster Monat") : mode === "day" ? tl("Nächster Tag") : tl("Nächste Woche");
  return (
    <section className={s.cal} aria-label={tl("Kalender")}>
      <div className={s.calBar}>
        <Text size={500} weight="semibold" style={{ flex: 1 }}>
          {tl("Kalender")}
        </Text>
        <Tooltip content={tl("Einer Besprechung über ihren Link oder ihre Besprechungs-ID beitreten")} relationship="description">
          <Button icon={<Key20Regular />} disabled={busy} onClick={onJoinId}>
            {tl("Mit ID beitreten")}
          </Button>
        </Tooltip>
        <Tooltip content={tl("Jetzt eine Besprechung starten und den Link kopieren")} relationship="description">
          <Button icon={<VideoAdd20Regular />} disabled={busy} onClick={onMeetNow}>
            {tl("Jetzt besprechen")}
          </Button>
        </Tooltip>
        <Tooltip content={tl("Eine Besprechung planen (Strg+Alt+M)")} relationship="description">
          <Button appearance="primary" icon={<CalendarAdd20Regular />} onClick={() => setCreate(0)}>
            {tl("Neue Besprechung")}
          </Button>
        </Tooltip>
      </div>
      <div className={s.calNav}>
        <Tooltip content={tl("Zu heute wechseln")} relationship="description">
          <Button onClick={() => setRef(new Date())}>{tl("Heute")}</Button>
        </Tooltip>
        <Tooltip content={prevTip} relationship="label">
          <Button appearance="subtle" icon={<ChevronLeft20Regular />} onClick={() => step(-1)} />
        </Tooltip>
        <Tooltip content={nextTip} relationship="label">
          <Button appearance="subtle" icon={<ChevronRight20Regular />} onClick={() => step(1)} />
        </Tooltip>
        <Text weight="semibold" style={{ flex: 1, marginLeft: 6 }}>
          {title}
        </Text>
        {modes.map(([k, label, tip]) => (
          <Tooltip key={k} content={tip} relationship="description">
            <Button appearance={mode === k ? "primary" : "subtle"} size="small" onClick={() => setMode(k)}>
              {label}
            </Button>
          </Tooltip>
        ))}
      </div>
      <div style={{ display: "contents" }} data-frame={`${mode}|${from}`} data-way="x">
        {mode === "month" ? (
          <div className={s.month} data-list={from} data-moves="grid quiet">
            {dayList.slice(0, 7).map((d) => (
              <span key={`h${d.getDay()}`} className={s.monthDow}>
                {d.toLocaleDateString(LOCALE, { weekday: "short" })}
              </span>
            ))}
            {dayList.map((d) => {
              const ds = Math.floor(d.getTime() / 1000);
              const evs = (events ?? []).filter((e) => e.start < ds + 86_400 && e.end > ds).sort((a, b) => a.start - b.start);
              const other = d.getMonth() !== ref.getMonth();
              return (
                <div key={ds} className={mergeClasses(s.monthCell, other && s.monthOther)} onDoubleClick={() => setCreate(ds + 9 * 3600)}>
                  <button className={mergeClasses(s.monthNum, d.toDateString() === todayKey && s.monthToday)} onClick={() => (setRef(d), setMode("day"))}>
                    {d.getDate()}
                  </button>
                  {evs.slice(0, 4).map((e) => (
                    <div key={`${e.id}-${e.start}`} data-row={`${e.id}-${e.start}-${ds}`} className={mergeClasses(s.monthEv, look(e))} title={e.subject} {...evProps(e)}>
                      {e.allDay ? "" : `${fmtTime(e.start)} `}
                      {e.subject || tl("Besprechung")}
                    </div>
                  ))}
                  {evs.length > 4 && (
                    <button className={s.monthMore} onClick={() => (setRef(d), setMode("day"))}>
                      {tl("{0} weitere", evs.length - 4)}
                    </button>
                  )}
                </div>
              );
            })}
            {events === null && <Spinner size="small" style={{ position: "absolute", top: 12, left: "50%" }} />}
          </div>
        ) : (
          <>
            <div className={s.calHead} style={{ gridTemplateColumns: cols }}>
              <span />
              {dayList.map((d) => (
                <span key={d.toDateString()} className={mergeClasses(s.dayHead, d.toDateString() === todayKey && s.today)} onClick={() => (setRef(d), setMode("day"))}>
                  {d.toLocaleDateString(LOCALE, { weekday: "short" })}
                  <span className={mergeClasses(s.dayNum, d.toDateString() === todayKey && s.today)}>{d.getDate()}</span>
                </span>
              ))}
            </div>
            <div className={s.calBody} ref={body}>
              {events === null && <Spinner size="small" style={{ position: "absolute", top: 12, left: "50%" }} />}
              <div className={s.calCols} data-list={from} data-moves="grid quiet" style={{ gridTemplateColumns: cols }}>
                <div>
                  {Array.from({ length: 24 }, (_, h) => (
                    <div key={h} className={s.hour}>
                      {h ? `${String(h).padStart(2, "0")}:00` : ""}
                    </div>
                  ))}
                </div>
                {dayList.map((d) => {
                  const ds = Math.floor(d.getTime() / 1000);
                  const de = ds + 86_400;
                  const evs = (events ?? []).filter((e) => !e.allDay && e.start < de && e.end > ds).sort((a, b) => a.start - b.start);
                  // Overlapping events side by side.
                  const lanes: number[] = [];
                  const placed = evs.map((e) => {
                    let lane = lanes.findIndex((end) => end <= e.start);
                    if (lane < 0) lane = lanes.push(e.end) - 1;
                    else lanes[lane] = e.end;
                    return { e, lane };
                  });
                  const n = Math.max(1, lanes.length);
                  return (
                    <div
                      key={ds}
                      className={s.day}
                      style={{ height: 24 * HOUR }}
                      onDoubleClick={(ev) => {
                        const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top;
                        setCreate(ds + Math.floor(y / (HOUR / 2)) * 1800);
                      }}
                    >
                      {placed.map(({ e, lane }) => {
                        const st = Math.max(e.start, ds);
                        const en = Math.min(Math.max(e.end, e.start + 900), de);
                        const join = e.meetUrl && e.end > now && e.response !== "declined";
                        return (
                          <div
                            key={`${e.id}-${e.start}`}
                            data-row={`${e.id}-${e.start}-${ds}`}
                            className={mergeClasses(s.ev, look(e))}
                            title={e.subject}
                            {...evProps(e)}
                            style={{ top: ((st - ds) / 3600) * HOUR, height: Math.max(((en - st) / 3600) * HOUR - 2, 20), left: `calc(${(lane * 100) / n}% + 3px)`, width: `calc(${100 / n}% - 6px)`, right: "auto", paddingRight: join ? 92 : 6, cursor: "pointer" }}
                          >
                            <Text block weight="semibold" size={200} truncate wrap={false}>
                              {e.subject || tl("Besprechung")}
                            </Text>
                            <Text block size={100} truncate wrap={false}>
                              {fmtTime(e.start)} – {fmtTime(e.end)}
                              {e.location && !e.meetUrl ? ` · ${e.location}` : ""}
                              {e.organizer?.name && e.response !== "organizer" ? ` · ${e.organizer.name}` : ""}
                            </Text>
                            {join && (
                              <Tooltip content={tl("An dieser Besprechung teilnehmen")} relationship="description">
                                <Button className={s.evJoin} size="small" appearance="primary" disabled={busy} onClick={(ev) => (ev.stopPropagation(), onJoin(e.meetUrl!))}>
                                  {tl("Teilnehmen")}
                                </Button>
                              </Tooltip>
                            )}
                          </div>
                        );
                      })}
                      {now >= ds && now < de && <div className={s.now} style={{ top: ((now - ds) / 3600) * HOUR }} />}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
      {ctx && (
        <Menu open onOpenChange={(_, d) => !d.open && setCtx(null)} positioning={{ target: { getBoundingClientRect: () => ({ x: ctx.x, y: ctx.y, left: ctx.x, top: ctx.y, right: ctx.x, bottom: ctx.y, width: 0, height: 0 }) as DOMRect } }}>
          <MenuPopover>
            <MenuList>
              {ctx.e.meetUrl && ctx.e.end > now && (
                <MenuItem icon={<Video20Regular />} disabled={busy} onClick={() => onJoin(ctx.e.meetUrl!)}>
                  {tl("Teilnehmen")}
                </MenuItem>
              )}
              <MenuItem icon={<Open20Regular />} onClick={() => setOpen(ctx.e)}>
                {tl("Öffnen")}
              </MenuItem>
              {ctx.e.meetUrl && (
                <MenuItem icon={<Link20Regular />} onClick={() => void navigator.clipboard.writeText(ctx.e.meetUrl!).catch(report)}>
                  {tl("Link kopieren")}
                </MenuItem>
              )}
              {ctx.e.hasAttendees && (
                <MenuItem icon={<Chat20Regular />} onClick={() => void chatWith(ctx.e)}>
                  {tl("Chat mit Teilnehmern")}
                </MenuItem>
              )}
              {isInvite(ctx.e) && (
                <>
                  <MenuDivider />
                  <MenuItem icon={ctx.e.response === "accepted" ? <Checkmark20Filled /> : <Checkmark20Regular />} onClick={() => void respond(ctx.e, "accepted")}>
                    {tl("Zusagen")}
                  </MenuItem>
                  <MenuItem icon={ctx.e.response === "tentative" ? <Checkmark20Filled /> : <QuestionCircle20Regular />} onClick={() => void respond(ctx.e, "tentative")}>
                    {tl("Mit Vorbehalt")}
                  </MenuItem>
                  <MenuItem icon={ctx.e.response === "declined" ? <Checkmark20Filled /> : <Dismiss20Regular />} onClick={() => void respond(ctx.e, "declined")}>
                    {tl("Absagen")}
                  </MenuItem>
                </>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      {open && <EventDialog api={api} ev={open} busy={busy} onClose={() => setOpen(null)} onJoin={onJoin} onChat={() => void chatWith(open)} onRespond={(r) => void respond(open, r).then(() => setOpen(null))} report={report} />}
      {create !== null && (
        <NewMeetingDialog
          api={api}
          at={create || undefined}
          onClose={() => setCreate(null)}
          onCreated={() => (setCreate(null), setTick((t) => t + 1))}
          report={report}
        />
      )}
    </section>
  );
}

const RESPONSE_LABEL: Record<string, () => string> = table({
  accepted: () => tl("Zugesagt"),
  tentative: () => tl("Mit Vorbehalt"),
  declined: () => tl("Abgesagt"),
  organizer: () => tl("Organisator"),
});

/** A meeting opened from the Meet calendar: when, who (with their answers), Join and RSVP. */
function EventDialog({ api, ev, busy, onClose, onJoin, onChat, onRespond, report }: { api: MeetApi; ev: CalEvent; busy: boolean; onClose: () => void; onJoin: (url: string) => void; onChat: () => void; onRespond: (r: "accepted" | "tentative" | "declined") => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [d, setD] = useState<EventDetail | null>(null);
  useEffect(() => {
    api.event(ev.id).then(setD, report);
  }, [api, ev.id, report]);
  const start = new Date(ev.start * 1000);
  const when = ev.allDay ? start.toLocaleDateString(LOCALE, { dateStyle: "full" }) : `${start.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" })}, ${fmtTime(ev.start)} – ${fmtTime(ev.end)}`;
  const people = d ? [...(d.event.organizer?.email ? [{ name: d.event.organizer.name, email: d.event.organizer.email, status: "organizer" }] : []), ...(d.event.attendees ?? []).filter((a) => a.kind !== "resource")] : [];
  return (
    <Dialog open onOpenChange={(_, x) => !x.open && onClose()}>
      <DialogSurface style={{ maxWidth: 680 }}>
        <DialogBody>
          <DialogTitle>{ev.subject || tl("Besprechung")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text>{when}</Text>
            {ev.location && !ev.meetUrl && <Text className={s.muted}>{ev.location}</Text>}
            {isInvite(ev) && (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <Text size={200} className={s.muted} style={{ marginRight: 4 }}>
                  {ev.response && RESPONSE_LABEL[ev.response] ? RESPONSE_LABEL[ev.response]() : tl("Noch nicht beantwortet")}
                </Text>
                <Button size="small" icon={<Checkmark20Regular />} appearance={ev.response === "accepted" ? "primary" : "secondary"} onClick={() => onRespond("accepted")}>
                  {tl("Zusagen")}
                </Button>
                <Button size="small" icon={<QuestionCircle20Regular />} appearance={ev.response === "tentative" ? "primary" : "secondary"} onClick={() => onRespond("tentative")}>
                  {tl("Mit Vorbehalt")}
                </Button>
                <Button size="small" icon={<Dismiss20Regular />} appearance={ev.response === "declined" ? "primary" : "secondary"} onClick={() => onRespond("declined")}>
                  {tl("Absagen")}
                </Button>
              </div>
            )}
            <div style={{ display: "contents" }} data-frame={d ? ev.id : ""}>
              {d === null ? (
                <Spinner size="tiny" />
              ) : (
                <>
                  {!!people.length && (
                    <div>
                      <Text weight="semibold" size={200}>
                        {tl("Teilnehmer ({0})", people.length)}
                      </Text>
                      {people.map((p) => (
                        <div key={p.email} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "3px 0" }}>
                          <Text truncate wrap={false}>{p.name || p.email}</Text>
                          <Text size={200} className={s.muted}>
                            {p.status && RESPONSE_LABEL[p.status] ? RESPONSE_LABEL[p.status]() : tl("Keine Antwort")}
                          </Text>
                        </div>
                      ))}
                    </div>
                  )}
                  {d.event.body && (
                    <Text size={200} style={{ whiteSpace: "pre-wrap" }}>
                      {d.event.body}
                    </Text>
                  )}
                </>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            {ev.hasAttendees && (
              <Button icon={<Chat20Regular />} onClick={() => (onClose(), onChat())}>
                {tl("Chat mit Teilnehmern")}
              </Button>
            )}
            {ev.meetUrl && (
              <Button icon={<Link20Regular />} onClick={() => void navigator.clipboard.writeText(ev.meetUrl!).catch(report)}>
                {tl("Link kopieren")}
              </Button>
            )}
            {ev.meetUrl && ev.end > Date.now() / 1000 && (
              <Button appearance="primary" disabled={busy} onClick={() => (onClose(), onJoin(ev.meetUrl!))}>
                {tl("Teilnehmen")}
              </Button>
            )}
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Teams' "Join with an ID": a meeting link or the ID from it. */
export function JoinIdDialog({ onJoin, onClose }: { onJoin: (token: string) => void; onClose: () => void }) {
  const [v, setV] = useState("");
  const token = meetingToken(v);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <form onSubmit={(e) => (e.preventDefault(), token && onJoin(token))}>
          <DialogBody>
            <DialogTitle>{tl("Mit ID beitreten")}</DialogTitle>
            <DialogContent>
              <Field label={tl("Fügen Sie den Besprechungslink ein oder geben Sie die Besprechungs-ID daraus ein.")} validationMessage={v.trim() && !token ? tl("Das ist kein Besprechungslink und keine ID.") : undefined}>
                <Input autoFocus value={v} placeholder={tl("Besprechungslink oder ID")} onChange={(_, d) => setV(d.value)} />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose}>{tl("Abbrechen")}</Button>
              <Button appearance="primary" type="submit" disabled={!token}>
                {tl("Besprechung beitreten")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** A calendar meeting with an Ondura Meet link: invitations go to the people added. */
export function NewMeetingDialog({ api, at, onClose, onCreated, report }: { api: MeetApi; at?: number; onClose: () => void; onCreated: () => void; report: (e: unknown) => void }) {
  const start0 = useMemo(() => {
    if (at) return new Date(at * 1000);
    const d = new Date();
    d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
    return d;
  }, [at]);
  const [title, setTitle] = useState("");
  const [day, setDay] = useState(localDay(start0));
  const [time, setTime] = useState(localTime(start0));
  const [minutes, setMinutes] = useState("30");
  const [people, setPeople] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const start = Math.floor(new Date(`${day}T${time}`).getTime() / 1000);
      if (!Number.isFinite(start)) throw new Error(tl("Bitte geben Sie Datum und Uhrzeit an."));
      const subject = title.trim() || tl("Besprechung");
      const link = await api.newMeeting(subject);
      await api.saveEvent({
        subject,
        location: "Ondura Meet",
        body: `${tl("An der Ondura Meet-Besprechung teilnehmen:")}\n${link.url}`,
        start,
        end: start + Number(minutes) * 60,
        all_day: false,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        busy: "busy",
        reminder: 15,
        attendees: addressesIn(people).map((email) => ({ email, kind: "required", status: "none" })),
      });
      onCreated();
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Neue Besprechung")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field label={tl("Titel")}>
              <Input value={title} onChange={(_, d) => setTitle(d.value)} autoFocus placeholder={tl("Besprechung")} />
            </Field>
            <div style={{ display: "flex", gap: 8 }}>
              <Field label={tl("Datum")} style={{ flex: 1 }}>
                <Input type="date" value={day} onChange={(_, d) => setDay(d.value)} />
              </Field>
              <Field label={tl("Beginn")} style={{ width: 120 }}>
                <Input type="time" value={time} onChange={(_, d) => setTime(d.value)} />
              </Field>
              <Field label={tl("Dauer")} style={{ width: 120 }}>
                <Select value={minutes} onChange={(_, d) => setMinutes(d.value)}>
                  {[15, 30, 45, 60, 90, 120].map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? tl("{0} Min.", m) : tl("{0} Std.", (m / 60).toLocaleString(LOCALE))}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label={tl("Teilnehmer")} hint={tl("Sie bekommen eine Einladung mit dem Meet-Link.")}>
              <RecipientInput value={people} onChange={setPeople} suggest={(q) => suggestOnduraPeople(api.key, q)} minChars={1} appearance="outline" placeholder={tl("Name oder Adresse")} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={saving} onClick={() => void save()}>
              {saving ? <Spinner size="extra-tiny" /> : tl("Senden")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// ------------------------------------------------------- files / photos --

/** A picture of the server (chat file or GIF preview) as a blob URL. */
export function useBlobUrl(load: () => Promise<Blob>, key: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let u: string | null = null;
    let live = true;
    loadRef.current().then(
      (b) => {
        if (!live) return;
        u = URL.createObjectURL(b);
        setUrl(u);
      },
      () => {},
    );
    return () => {
      live = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [key]);
  return url;
}

function Thumb({ api, file, onOpen }: { api: MeetApi; file: ChatFile; onOpen: (file: ChatFile) => void }) {
  const s = useStyles();
  const url = useBlobUrl(() => api.thumb(file), `t${file.id}`);
  return (
    <button className={mergeClasses("nx-lift", s.photo)} data-row={file.id} onClick={() => onOpen(file)} title={file.name}>
      {url ? <img src={url} alt={file.name} className={s.photoImg} loading="lazy" /> : <Spinner size="tiny" />}
    </button>
  );
}

/** The Files or Photos tab: everything ever sent in the conversation. */
export function ChatFilesTab({ api, chat, pictures, onPicture, onSave, report }: { api: MeetApi; chat: number; pictures: boolean; onPicture: (file: ChatFile) => void; onSave: (f: ChatFile) => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [list, setList] = useState<Message[] | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    setList(null);
    api.files(chat, pictures).then(
      (r) => live && (setList(r.files), setMore(r.more)),
      (e) => (live && setList([]), report(e)),
    );
    return () => {
      live = false;
    };
  }, [api, chat, pictures, report]);
  const loadMore = () => {
    const last = list?.[list.length - 1];
    if (last) void api.files(chat, pictures, last.id).then((r) => (setList((l) => [...(l ?? []), ...r.files]), setMore(r.more)), report);
  };
  if (list === null) return <Spinner size="small" style={{ margin: 24 }} />;
  if (!list.length)
    return (
      <div className={s.files}>
        <Text className={s.muted}>{pictures ? tl("In diesem Chat wurden noch keine Fotos oder GIFs geteilt.") : tl("In diesem Chat wurden noch keine Dateien geteilt.")}</Text>
      </div>
    );
  const when = (t: number) => new Date(t * 1000).toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric" });
  return (
    <div className={s.files} data-list={chat} data-moves={pictures ? "grid" : undefined}>
      {pictures ? (
        <div className={s.photos}>
          {list.map((m) => m.file && <Thumb key={m.id} api={api} file={m.file} onOpen={onPicture} />)}
        </div>
      ) : (
        <>
          <div className={mergeClasses(s.fileRow, s.fileHead)}>
            <span />
            <span>{tl("Name")}</span>
            <span>{tl("Geteilt von")}</span>
            <span>{tl("Datum")}</span>
            <span>{tl("Größe")}</span>
            <span />
          </div>
          {list.map(
            (m) =>
              m.file && (
                <div key={m.id} data-row={m.id} className={s.fileRow}>
                  <FileIcon name={m.file.name} />
                  <Text truncate wrap={false} className={s.ellipsis}>
                    {m.file.name}
                  </Text>
                  <Text truncate wrap={false} className={mergeClasses(s.muted, s.ellipsis)}>
                    {m.author}
                  </Text>
                  <span className={s.muted}>{when(m.created)}</span>
                  <span className={s.muted}>{formatSize(m.file.size)}</span>
                  {isTauri ? (
                    <Tooltip content={tl("Speichern unter …")} relationship="label">
                      <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} onClick={() => onSave(m.file!)} />
                    </Tooltip>
                  ) : (
                    <span />
                  )}
                </div>
              ),
          )}
        </>
      )}
      {more && (
        <Button appearance="subtle" style={{ display: "block", margin: "10px auto" }} onClick={loadMore}>
          {tl("Mehr laden")}
        </Button>
      )}
    </div>
  );
}

// ------------------------------------------------------------- emoji ----

const EMOJIS: Record<string, string> = {
  "😀": "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 🤗 🤭 🤫 🤔 🤐 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🥵 🥶 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬",
  "👍": "👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤝 🙏 👏 🙌 👐 🤲 💪 ✍️ 👀 🧠 🫶",
  "❤️": "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 ⭐ 🌟 ✨ ⚡ 🔥 💯 ✅ ❌ ❓ ❗ 💤 💬",
  "🎉": "🎉 🎊 🎈 🎁 🏆 🥇 🎂 🍰 ☕ 🍵 🍺 🍻 🥂 🍷 🍕 🍔 🍟 🌭 🥨 🍎 🍌 🍓 🍪 🍫 🍿",
  "🚀": "🚀 ✈️ 🚗 🚲 🏠 🏢 💻 🖥️ 📱 ⌚ 📷 📞 📅 📌 📎 ✏️ 📝 📁 📊 📈 💡 🔒 🔑 🧰 ⏰ ☀️ 🌧️ ❄️ 🌈 🌍",
};

export function EmojiButton({ onPick, disabled, label, icon, small }: { onPick: (e: string) => void; disabled?: boolean; label?: string; icon?: ReactElement; small?: boolean }) {
  const s = useStyles();
  const cats = Object.keys(EMOJIS);
  const [cat, setCat] = useState(0);
  return (
    <Popover positioning="above-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={label ?? tl("Emoji")} relationship="label">
          <Button appearance="subtle" size={small ? "small" : undefined} icon={icon ?? <Emoji20Regular />} disabled={disabled} />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface style={{ padding: 8 }}>
        <div className={s.emojiCats}>
          {cats.map((c, i) => (
            <button key={c} className={mergeClasses(s.emoji, i === cat && s.emojiOn)} onClick={() => setCat(i)}>
              {c}
            </button>
          ))}
        </div>
        <div data-frame={`|${cat}`} data-way="x">
          <div className={s.emojiGrid}>
            {EMOJIS[cats[cat]].split(" ").map((e) => (
              <button key={e} className={mergeClasses("nx-press", s.emoji)} onClick={() => onPick(e)}>
                {e}
              </button>
            ))}
          </div>
        </div>
      </PopoverSurface>
    </Popover>
  );
}

// --------------------------------------------------------------- GIFs ----

function GifCell({ api, gif, onPick }: { api: MeetApi; gif: Gif; onPick: () => void }) {
  const s = useStyles();
  const url = useBlobUrl(() => api.gifPreview(gif.id), gif.id);
  return (
    <button className={s.gifCell} data-row={gif.id} style={{ aspectRatio: `${gif.width}/${gif.height}` }} title={gif.title} onClick={onPick}>
      {url && <img src={url} alt={gif.title} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
    </button>
  );
}

function RecentGif({ api, file, onPick }: { api: MeetApi; file: ChatFile; onPick: () => void }) {
  const s = useStyles();
  const url = useBlobUrl(() => api.file(file), `f${file.id}`);
  return (
    <button className={s.gifCell} title={file.name} onClick={onPick}>
      {url ? <img src={url} alt={file.name} style={{ width: "100%", display: "block" }} /> : <Spinner size="tiny" />}
    </button>
  );
}

/**
 * GIFs: searched at GIPHY through the server (when the server has a key),
 * the ones already sent here again, or a GIF file of one's own.
 */
export function GifButton({ api, chat, disabled, takeText, sendFile, onSent, report }: { api: MeetApi; chat: number; disabled?: boolean; takeText: () => string; sendFile: (f: File) => void; onSent: () => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [gifs, setGifs] = useState<Gif[] | null>(null);
  const [state, setState] = useState<{ enabled: boolean; search: boolean } | null>(null);
  const [next, setNext] = useState(0);
  const [recent, setRecent] = useState<ChatFile[]>([]);
  const own = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    void api.files(chat, true).then((r) => {
      const seen = new Set<string>();
      setRecent(
        r.files
          .map((m) => m.file!)
          .filter((f) => f && f.contentType === "image/gif" && !seen.has(f.name + f.size) && seen.add(f.name + f.size))
          .slice(0, 12),
      );
    }, () => setRecent([]));
  }, [open, api, chat]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => {
      setGifs(null);
      api.gifSearch(q.trim(), 0, LOCALE.slice(0, 2)).then(
        (r) => {
          if (!live) return;
          setState({ enabled: r.enabled, search: r.search });
          setGifs(r.gifs);
          setNext(r.next ?? 0);
        },
        () => live && (setState({ enabled: true, search: false }), setGifs([])),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, q, api]);
  const more = (el: HTMLDivElement) => {
    if (!state?.search || !gifs || el.scrollTop + el.clientHeight < el.scrollHeight - 80 || next <= 0) return;
    const from = next;
    setNext(0);
    void api.gifSearch(q.trim(), from, LOCALE.slice(0, 2)).then((r) => (setGifs((g) => [...(g ?? []), ...r.gifs]), setNext(r.next ?? 0)), () => {});
  };
  const pick = (g: Gif) => {
    setOpen(false);
    void api.sendGif(chat, g.id, g.title, takeText()).then(onSent, report);
  };
  const again = async (f: ChatFile) => {
    setOpen(false);
    try {
      const b = await api.file(f);
      sendFile(new File([b], f.name, { type: "image/gif" }));
    } catch (e) {
      report(e);
    }
  };
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="above-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={tl("GIF")} relationship="label">
          <Button appearance="subtle" icon={<Gif20Regular />} disabled={disabled} />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface style={{ padding: 8 }}>
        <div className={s.gifs}>
          {state?.enabled === false ? (
            <Text className={s.muted}>{tl("GIFs sind auf diesem Server ausgeschaltet.")}</Text>
          ) : (
            <>
              {state?.search !== false && <Input value={q} onChange={(_, d) => setQ(d.value)} contentBefore={<Search16Regular />} placeholder={tl("GIFs suchen")} autoFocus />}
              <div className={s.gifGrid} data-list={gifs ? q.trim() : "/"} data-moves="grid" style={state?.search === false ? { height: "auto", maxHeight: 300 } : undefined} onScroll={(e) => more(e.currentTarget)}>
                {!q.trim() && recent.length > 0 && (
                  <>
                    <div className={s.gifSec}>{tl("In diesem Chat gesendet")}</div>
                    {recent.map((f) => (
                      <RecentGif key={f.id} api={api} file={f} onPick={() => void again(f)} />
                    ))}
                    {state?.search && <div className={s.gifSec}>GIPHY</div>}
                  </>
                )}
                {gifs === null && <Spinner size="small" style={{ columnSpan: "all", margin: 16 }} />}
                {state?.search === false && <div className={s.gifNote}>{tl("Die GIF-Suche ist auf diesem Server nicht eingerichtet; eigene GIF-Dateien können Sie senden.")}</div>}
                {state?.search && gifs?.length === 0 && <div className={s.gifNote}>{tl("Keine GIFs gefunden.")}</div>}
                {gifs?.map((g) => <GifCell key={g.id} api={api} gif={g} onPick={() => pick(g)} />)}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Button size="small" icon={<ArrowUpload16Regular />} onClick={() => own.current?.click()}>
                  {tl("GIF-Datei")}
                </Button>
                <span style={{ flex: 1 }} />
                {state?.search && <span className={s.muted}>Powered by GIPHY</span>}
              </div>
              <input
                ref={own}
                type="file"
                accept="image/gif"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) (setOpen(false), sendFile(f));
                }}
              />
            </>
          )}
        </div>
      </PopoverSurface>
    </Popover>
  );
}
