// Presence in Ondura Meet: whether people are available, busy, away or
// offline (the server's `/presence`). The Meet process reports one's own
// presence in the background (src-tauri/src/meet_bg.rs) and the window
// asks for the people it shows every 30 seconds; one's own status is
// chosen here or in the tray.
//
// Like Teams, busy says why when the server knows it ("Im Anruf", "In
// einer Besprechung", the latter also for a busy appointment in the
// calendar), and resting the pointer on a person's picture shows a card
// with that status and quick actions (PersonHover).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, Link, Menu, MenuItem, Option, Textarea, mergeClasses, MenuDivider, MenuItemCheckbox, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, PopoverTrigger, PresenceBadge, Text, Tooltip, makeStyles, tokens, type PresenceBadgeStatus } from "@fluentui/react-components";
import { ArrowReset20Regular, CalendarCancel16Regular, Call20Regular, Chat20Regular, Clock20Regular, Comment16Regular, CommentNote20Regular, Delete20Regular, Mail20Regular, Video20Regular } from "@fluentui/react-icons";
import { onduraDirectory, type OnduraPerson } from "../../lib/onduraPeople";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../lib/api";
import { LOCALE, tl, tlc } from "../../lib/i18n";
import type { MeetApi } from "./api";
import { PersonAvatar } from "../mail/personPhoto";

export type Presence = "online" | "busy" | "dnd" | "brb" | "away" | "offline";
export type Choice = "auto" | "busy" | "dnd" | "brb" | "away" | "offline";

/** A status message ("Statusmeldung"), like Teams. */
export interface StatusNote {
  text: string;
  /** Unix seconds when it is cleared (0 = never). */
  until: number;
  /** Shown to people who write to one. */
  show: boolean;
}

export interface Me {
  status: Presence | "";
  choice: Choice;
  /** What busy means (`call`, `meeting`), from newer servers. */
  detail?: string;
  /** When the chosen status ends (Unix seconds, 0 = never). */
  until?: number;
  note?: StatusNote | null;
  /** One's own out-of-office text while it is on. */
  oof?: string | null;
}

/** The badge Fluent draws for a status. */
export function badgeOf(status: string | undefined): PresenceBadgeStatus | undefined {
  switch (status) {
    case "online":
      return "available";
    case "busy":
      return "busy";
    case "dnd":
      return "do-not-disturb";
    case "brb":
    case "away":
      return "away";
    case "offline":
      return "offline";
    default:
      return undefined;
  }
}

export function presenceLabel(status: string | undefined, detail?: string): string {
  if (status && detail === "call") return tlc("presence", "Im Anruf");
  if (status && detail === "meeting") return tlc("presence", "In einer Besprechung");
  switch (status) {
    case "online":
      return tlc("presence", "Verfügbar");
    case "busy":
      return tlc("presence", "Beschäftigt");
    case "dnd":
      return tlc("presence", "Nicht stören");
    case "brb":
      return tlc("presence", "Bin gleich zurück");
    case "away":
      return tlc("presence", "Abwesend");
    case "offline":
      return tlc("presence", "Offline");
    default:
      return "";
  }
}

/** Avatar `badge` prop for someone's status (none while unknown). */
export function presenceBadge(status: string | undefined, oof?: boolean) {
  const b = badgeOf(status);
  return b ? { status: b, outOfOffice: !!oof } : undefined;
}

const POLL = 30_000;

/** The status of `ids` (and one's own), kept up to date. */
export function usePresence(api: MeetApi, ids: number[]) {
  const [people, setPeople] = useState<Record<string, Presence>>({});
  const [details, setDetails] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, StatusNote>>({});
  const [oof, setOof] = useState<Record<string, string>>({});
  const [me, setMe] = useState<Me | null>(null);
  const [supported, setSupported] = useState(true);
  // People shown outside the chats (profile, hover card), kept asked about.
  const [extra, setExtra] = useState<number[]>([]);
  const key = useMemo(() => [...new Set([...ids, ...extra])].filter((i) => i > 0).sort((a, b) => a - b).join(","), [ids, extra]);
  const watch = useCallback((id: number) => {
    if (id > 0) setExtra((x) => (x.includes(id) ? x : [id, ...x].slice(0, 50)));
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api.presence(key ? key.split(",").map(Number) : []);
      setPeople(r.people ?? {});
      setDetails(r.details ?? {});
      setNotes(r.notes ?? {});
      setOof(r.oof ?? {});
      setMe(r.me);
      setSupported(true);
    } catch {
      // An older server without presence shows no dots.
      setSupported(false);
    }
  }, [api, key]);

  useEffect(() => {
    if (!supported) return;
    void load();
    const t = setInterval(() => void load(), POLL);
    return () => clearInterval(t);
  }, [load, supported]);

  // The background process reports a new own status (tray, idle, a call).
  useEffect(() => {
    if (!isTauri) return;
    const off = listen<Me>("meet-presence", (e) => {
      setMe(e.payload);
      void load();
    });
    return () => void off.then((f) => f());
  }, [load]);

  const choose = useCallback(
    async (status: Choice, until = 0) => {
      const r: Me = isTauri ? await invoke<Me>("meet_set_presence", { status, until }) : (await api.setPresence({ status, until })).me;
      setMe(r);
    },
    [api],
  );
  const setNote = useCallback(
    async (note: StatusNote) => {
      const r: Me = isTauri ? await invoke<Me>("meet_set_presence", { note }) : (await api.setPresence({ note })).me;
      setMe(r);
    },
    [api],
  );
  return { people, details, notes, oof, me, supported, choose, setNote, watch };
}

/** What the hover card and the profile need from the Meet window. */
export interface PersonCardHost {
  accountKey: string;
  myEmail: string;
  people: Record<string, Presence>;
  details: Record<string, string>;
  /** Status messages and out-of-office notes by person id. */
  notes: Record<string, StatusNote>;
  oof: Record<string, string>;
  me: Me | null;
  /** Keep asking for this person's status. */
  watch: (id: number) => void;
  onChat: (email: string) => void;
  onCall: (email: string, video: boolean) => void;
  onProfile: (email: string) => void;
}

export const PersonCardContext = createContext<PersonCardHost | null>(null);

/** Someone's status and its words (one's own from `me`). */
export function usePersonPresence(id: number | undefined, email?: string): { status?: Presence; label: string } {
  const host = useContext(PersonCardContext);
  const self = !!host && !!email && email.toLowerCase() === host.myEmail.toLowerCase();
  useEffect(() => {
    if (host && id && !self) host.watch(id);
  }, [host, id, self]);
  if (!host) return { label: "" };
  const status = self ? host.me?.status || undefined : id ? host.people[id] : undefined;
  const detail = self ? host.me?.detail : id ? host.details[id] : undefined;
  return { status, label: presenceLabel(status, detail) };
}

const useCardStyles = makeStyles({
  surface: { width: "320px", padding: "14px 16px 10px", boxSizing: "border-box" },
  head: { display: "flex", gap: "12px", alignItems: "center" },
  name: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  line: { display: "flex", alignItems: "center", gap: "6px", fontSize: tokens.fontSizeBase200 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  acts: { display: "flex", gap: "2px", margin: "10px 0 4px -6px" },
  foot: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: "8px", fontSize: tokens.fontSizeBase200 },
});

/** Status dot and words in one line (nothing while unknown). */
export function PresenceLine({ id, email, className }: { id?: number; email?: string; className?: string }) {
  const s = useCardStyles();
  const { status, label } = usePersonPresence(id, email);
  const b = badgeOf(status);
  if (!b) return null;
  return (
    <span className={className ?? s.line}>
      <PresenceBadge size="small" status={b} />
      <span>{label}</span>
    </span>
  );
}

function PersonCard({ email, name, host, close }: { email: string; name?: string; host: PersonCardHost; close: () => void }) {
  const s = useCardStyles();
  const [p, setP] = useState<OnduraPerson | null>(null);
  useEffect(() => {
    let live = true;
    void onduraDirectory(host.accountKey).then((d) => live && setP(d.find((x) => x.email.toLowerCase() === email.toLowerCase()) ?? null));
    return () => void (live = false);
  }, [host.accountKey, email]);
  const self = email.toLowerCase() === host.myEmail.toLowerCase();
  const { status } = usePersonPresence(p?.id, email);
  const go = (fn: () => void) => () => (close(), fn());
  const act = (label: string, icon: React.ReactElement, fn: () => void) => (
    <Tooltip content={label} relationship="label">
      <Button appearance="subtle" icon={icon} onClick={go(fn)} />
    </Tooltip>
  );
  const mail = () => {
    const url = `mailto:${email}`;
    void import("../../lib/api").then(({ api }) => api.openExternal(url)).catch(() => window.open(url));
  };
  const sub = p ? [p.title, p.department].filter(Boolean).join(" · ") : "";
  return (
    <>
      <div className={s.head}>
        <PersonAvatar email={email} name={p?.name || name || email} size={56} badge={presenceBadge(status)} />
        <div style={{ minWidth: 0 }}>
          <div className={s.name}>{p?.name || name || email}</div>
          {p && <PresenceLine id={p.id} email={email} />}
          {sub && <div className={s.muted}>{sub}</div>}
          <div className={s.muted}>{email}</div>
        </div>
      </div>
      <PersonNotes id={p?.id} self={self} />
      <div className={s.acts}>
        {!self && p && act(tl("Chat"), <Chat20Regular />, () => host.onChat(email))}
        {!self && p && act(tl("Videoanruf"), <Video20Regular />, () => host.onCall(email, true))}
        {!self && p && act(tl("Anruf"), <Call20Regular />, () => host.onCall(email, false))}
        {act(tl("E-Mail senden"), <Mail20Regular />, mail)}
      </div>
      {p && (
        <div className={s.foot}>
          <Link onClick={go(() => host.onProfile(email))}>{tl("Profil anzeigen")}</Link>
        </div>
      )}
    </>
  );
}

/** Someone's status message and out-of-office note (hover card, profile). */
export function PersonNotes({ id, self }: { id?: number; self?: boolean }) {
  const host = useContext(PersonCardContext);
  const s = useNoteStyles();
  if (!host) return null;
  const note = self ? host.me?.note : id ? host.notes[id] : undefined;
  const oof = self ? host.me?.oof : id ? host.oof[id] : undefined;
  if (!note?.text && !oof) return null;
  return (
    <div className={s.notes}>
      {oof && (
        <div className={mergeClasses(s.note, s.oof)}>
          <CalendarCancel16Regular />
          <span>
            <b>{tlc("presence", "Außer Haus")}</b>
            {oof.trim() ? `: ${oof.trim()}` : ""}
          </span>
        </div>
      )}
      {note?.text && (
        <div className={s.note}>
          <Comment16Regular />
          <span>{note.text}</span>
        </div>
      )}
    </div>
  );
}

const useNoteStyles = makeStyles({
  notes: { display: "flex", flexDirection: "column", gap: "4px", margin: "10px 0 0" },
  note: { display: "flex", gap: "6px", alignItems: "flex-start", fontSize: tokens.fontSizeBase200, padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3, whiteSpace: "pre-wrap", wordBreak: "break-word", "& svg": { flexShrink: 0, marginTop: "1px", color: tokens.colorBrandForeground1 } },
  oof: { backgroundColor: tokens.colorPaletteMarigoldBackground1, "& svg": { color: tokens.colorPaletteMarigoldForeground2 } },
  banner: { display: "flex", gap: "8px", alignItems: "center", margin: "0 24px 6px", padding: "6px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3, fontSize: tokens.fontSizeBase300, "& svg": { flexShrink: 0, color: tokens.colorBrandForeground1 } },
});

/** In a chat with someone: their status message (when they show it to
 * people who write to them) or their out-of-office note, above the box. */
export function ChatStatusNote({ id, name }: { id?: number; name: string }) {
  const host = useContext(PersonCardContext);
  const s = useNoteStyles();
  if (!host || !id) return null;
  const oof = host.oof[id];
  const note = host.notes[id];
  if (oof)
    return (
      <div className={mergeClasses(s.banner, s.oof)} data-surface="bar">
        <CalendarCancel16Regular />
        <span>
          <b>{name}</b> {tlc("presence", "ist außer Haus")}
          {oof.trim() ? `: ${oof.trim()}` : ""}
        </span>
      </div>
    );
  if (!note?.show || !note.text) return null;
  return (
    <div className={s.banner} data-surface="bar">
      <Comment16Regular />
      <span>
        <b>{name}:</b> {note.text}
      </span>
    </div>
  );
}

/** A person's picture or name that shows their card (status, what they are
 * doing, quick actions) when the pointer rests on it, like Teams. */
export function PersonHover({ email, name, children }: { email?: string; name?: string; children: React.ReactElement }) {
  const host = useContext(PersonCardContext);
  const s = useCardStyles();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!host || !email) return children;
  const later = (v: boolean, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(v), ms);
  };
  const stay = () => clearTimeout(timer.current);
  return (
    <Popover open={open} onOpenChange={(_, d) => (clearTimeout(timer.current), setOpen(d.open))} positioning="below-start" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <span style={{ display: "inline-flex", flexShrink: 0 }} onMouseEnter={() => later(true, 600)} onMouseLeave={() => later(false, 300)} onPointerDown={() => (clearTimeout(timer.current), setOpen(false))}>
          {children}
        </span>
      </PopoverTrigger>
      <PopoverSurface style={{ padding: 0 }} onMouseEnter={stay} onMouseLeave={() => later(false, 300)}>
        <div className={s.surface}>{open && <PersonCard email={email} name={name} host={host} close={() => setOpen(false)} />}</div>
      </PopoverSurface>
    </Popover>
  );
}

/** "Reset status after" / "Clear status message after": a preset or a day and time. */
const DURATIONS: [string, () => string][] = [
  ["1800", () => tlc("presence", "30 Minuten")],
  ["3600", () => tlc("presence", "1 Stunde")],
  ["7200", () => tlc("presence", "2 Stunden")],
  ["today", () => tlc("presence", "Heute")],
  ["week", () => tlc("presence", "Diese Woche")],
  ["custom", () => tlc("presence", "Benutzerdefiniert")],
];
const NOTE_DURATIONS: [string, () => string][] = [
  ["0", () => tlc("presence", "Nie")],
  ["3600", () => tlc("presence", "1 Stunde")],
  ["14400", () => tlc("presence", "4 Stunden")],
  ["today", () => tlc("presence", "Heute")],
  ["week", () => tlc("presence", "Diese Woche")],
  ["custom", () => tlc("presence", "Benutzerdefiniert")],
];
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Unix seconds for a choice (0 = no end, -1 = invalid). */
export function untilOf(v: string, day: string, time: string): number {
  const now = new Date();
  if (/^\d+$/.test(v)) return v === "0" ? 0 : Math.floor(Date.now() / 1000) + Number(v);
  if (v === "today") return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59).getTime() / 1000);
  if (v === "week") {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (6 - ((now.getDay() + 6) % 7)), 23, 59, 59);
    return Math.floor(end.getTime() / 1000);
  }
  if (v === "custom") {
    const x = new Date(`${day}T${time || "17:00"}`);
    return isNaN(x.getTime()) ? -1 : Math.floor(x.getTime() / 1000);
  }
  return 0;
}
export const whenText = (ts: number) => {
  const d = new Date(ts * 1000);
  return d.toLocaleString(LOCALE, d.toDateString() === new Date().toDateString() ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

function WhenPicker({ label, options, value, onChange, day, time, setDay, setTime, keep }: { label: string; options: [string, () => string][]; value: string; onChange: (v: string) => void; day: string; time: string; setDay: (v: string) => void; setTime: (v: string) => void; keep?: number }) {
  const names = Object.fromEntries(options.map(([v, l]) => [v, l()]));
  if (keep) names.keep = whenText(keep);
  return (
    <>
      <Field label={label}>
        <Dropdown value={names[value] ?? ""} selectedOptions={[value]} onOptionSelect={(_, d) => onChange(d.optionValue ?? "0")}>
          {keep ? <Option value="keep">{names.keep}</Option> : null}
          {options.map(([v]) => (
            <Option key={v} value={v}>
              {names[v]}
            </Option>
          ))}
        </Dropdown>
      </Field>
      {value === "custom" && (
        <div style={{ display: "flex", gap: 8 }}>
          <Input type="date" value={day} min={isoDay(new Date())} onChange={(_, d) => setDay(d.value)} style={{ flex: 1 }} />
          <Input type="time" value={time} onChange={(_, d) => setTime(d.value)} style={{ width: 130 }} />
        </div>
      )}
    </>
  );
}

const STATUS_CHOICES: [Choice, Presence, () => string][] = [
  ["busy", "busy", () => tlc("presence", "Beschäftigt")],
  ["dnd", "dnd", () => tlc("presence", "Nicht stören")],
  ["brb", "brb", () => tlc("presence", "Bin gleich zurück")],
  ["away", "away", () => tlc("presence", "Als abwesend anzeigen")],
  ["offline", "offline", () => tlc("presence", "Als offline anzeigen")],
];

/** "Dauer": a status that resets itself after a while, like Teams. */
export function StatusDurationDialog({ me, onClose, onSave }: { me: Me | null; onClose: () => void; onSave: (c: Choice, until: number) => Promise<void> }) {
  const [status, setStatus] = useState<Choice>(me?.choice && me.choice !== "auto" ? me.choice : "busy");
  const [when, setWhen] = useState("3600");
  const [day, setDay] = useState(() => isoDay(new Date()));
  const [time, setTime] = useState("17:00");
  const [err, setErr] = useState("");
  const names = Object.fromEntries(STATUS_CHOICES.map(([c, , l]) => [c, l()]));
  const save = async () => {
    const until = untilOf(when, day, time);
    if (until < 0 || (until > 0 && until <= Date.now() / 1000 + 30)) return setErr(tlc("presence", "Wählen Sie einen Zeitpunkt in der Zukunft."));
    await onSave(status, until);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{tlc("presence", "Dauer")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field label={tlc("presence", "Status")}>
              <Dropdown value={names[status]} selectedOptions={[status]} onOptionSelect={(_, d) => setStatus((d.optionValue as Choice) ?? "busy")}>
                {STATUS_CHOICES.map(([c, p, l]) => (
                  <Option key={c} value={c} text={l()}>
                    <PresenceBadge size="small" status={badgeOf(p)!} style={{ marginRight: 8 }} />
                    {l()}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <WhenPicker label={tlc("presence", "Status zurücksetzen nach")} options={DURATIONS} value={when} onChange={(v) => (setWhen(v), setErr(""))} day={day} time={time} setDay={setDay} setTime={setTime} />
            {err && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" onClick={() => void save()}>
              {tl("Fertig")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** "Statusmeldung festlegen": a message others see on one's card and,
 * if wanted, when they write to one. */
export function StatusNoteDialog({ me, onClose, onSave }: { me: Me | null; onClose: () => void; onSave: (n: StatusNote) => Promise<void> }) {
  const cur = me?.note ?? null;
  const [text, setText] = useState(cur?.text ?? "");
  const [show, setShow] = useState(!!cur?.show);
  const [when, setWhen] = useState(cur?.until ? "keep" : "0");
  const [day, setDay] = useState(() => isoDay(new Date()));
  const [time, setTime] = useState("17:00");
  const [err, setErr] = useState("");
  const save = async () => {
    const until = when === "keep" ? (cur?.until ?? 0) : untilOf(when, day, time);
    if (until < 0 || (until > 0 && until <= Date.now() / 1000 + 30)) return setErr(tlc("presence", "Wählen Sie einen Zeitpunkt in der Zukunft."));
    await onSave({ text: text.trim(), until, show });
    onClose();
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <DialogBody>
          <DialogTitle>{tlc("presence", "Statusmeldung festlegen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field hint={`${text.length}/280`}>
              <Textarea value={text} maxLength={280} rows={3} resize="vertical" placeholder={tlc("presence", "Statusmeldung eingeben")} onChange={(_, d) => setText(d.value)} autoFocus />
            </Field>
            <Checkbox checked={show} onChange={(_, d) => setShow(!!d.checked)} label={tlc("presence", "Anzeigen, wenn mir jemand schreibt")} />
            <WhenPicker label={tlc("presence", "Statusmeldung löschen nach")} options={NOTE_DURATIONS} value={when} onChange={(v) => (setWhen(v), setErr(""))} day={day} time={time} setDay={setDay} setTime={setTime} keep={cur?.until || undefined} />
            {err && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
          </DialogContent>
          <DialogActions>
            {cur?.text && (
              <Button style={{ marginRight: "auto" }} icon={<Delete20Regular />} onClick={() => void onSave({ text: "", until: 0, show: false }).then(onClose)}>
                {tlc("presence", "Statusmeldung löschen")}
              </Button>
            )}
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" onClick={() => void save()}>
              {tl("Fertig")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** One's own status with a menu to choose another, how long it lasts and a
 * status message (and, on the desktop, whether Meet keeps running in the
 * background), like Teams. */
export function PresencePicker({ me, onChoose, onNote, report, account }: { me: Me | null; onChoose: (c: Choice, until?: number) => Promise<void>; onNote: (n: StatusNote) => Promise<void>; report: (e: unknown) => void; account?: { email: string; name: string } }) {
  const [background, setBackground] = useState<boolean | null>(null);
  const [dialog, setDialog] = useState<"duration" | "note" | null>(null);
  useEffect(() => {
    if (isTauri) void invoke<boolean>("meet_background").then(setBackground, () => setBackground(null));
  }, []);
  const choice = me?.choice ?? "auto";
  const checked = { status: [choice], ...(background !== null ? { options: background ? ["background"] : [] } : {}) };
  const items: [Choice, Presence, string][] = [["auto", "online", tlc("presence", "Verfügbar")], ...STATUS_CHOICES.map(([c, p, l]) => [c, p, l()] as [Choice, Presence, string])];
  const status = presenceLabel(me?.status || undefined, me?.detail);
  const tip = [`${tl("Ihr Status")}: ${status}`, me?.until ? tlc("presence", "bis {0}", whenText(me.until)) : "", me?.note?.text ?? ""].filter(Boolean).join(" · ");
  return (
    <>
      <Menu
        checkedValues={checked}
        onCheckedValueChange={(_, d) => {
          if (d.name === "status" && d.checkedItems[0]) void onChoose(d.checkedItems[0] as Choice).catch(report);
          if (d.name === "options") {
            const on = d.checkedItems.includes("background");
            void invoke<boolean>("meet_set_background", { on }).then(setBackground, report);
          }
        }}
      >
        <MenuTrigger disableButtonEnhancement>
          <Tooltip content={tip} relationship="label">
            {account ? (
              <Button appearance="transparent" style={{ minWidth: 0, padding: 4, borderRadius: "50%" }} aria-label={tl("Ihr Status")}>
                <PersonAvatar email={account.email} name={account.name || account.email} size={32} badge={{ status: badgeOf(me?.status || undefined) ?? "unknown", outOfOffice: !!me?.oof }} />
              </Button>
            ) : (
              <Button appearance="subtle" icon={<PresenceBadge size="small" status={badgeOf(me?.status || undefined) ?? "unknown"} />} />
            )}
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {account && (
              <div style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 10px 6px", maxWidth: 280 }}>
                <PersonAvatar email={account.email} name={account.name || account.email} size={40} badge={{ status: badgeOf(me?.status || undefined) ?? "unknown", outOfOffice: !!me?.oof }} />
                <div style={{ minWidth: 0 }}>
                  <Text weight="semibold" block truncate wrap={false}>
                    {account.name || account.email}
                  </Text>
                  <Text size={200} block>
                    {status}
                    {me?.until ? ` · ${tlc("presence", "bis {0}", whenText(me.until))}` : ""}
                  </Text>
                </div>
              </div>
            )}
            {me?.note?.text && <Text size={200} style={{ display: "block", padding: "0 10px 6px", maxWidth: 260, whiteSpace: "pre-wrap", color: tokens.colorNeutralForeground3 }}>{me.note.text}</Text>}
            <MenuDivider />
            {items.map(([value, st, label]) => (
              <MenuItemRadio key={value} name="status" value={value} icon={<PresenceBadge size="small" status={badgeOf(st)!} />}>
                {label}
              </MenuItemRadio>
            ))}
            <MenuDivider />
            <MenuItem icon={<Clock20Regular />} onClick={() => setDialog("duration")}>
              {tlc("presence", "Dauer")}
            </MenuItem>
            {choice !== "auto" && (
              <MenuItem icon={<ArrowReset20Regular />} onClick={() => void onChoose("auto").catch(report)}>
                {tlc("presence", "Status zurücksetzen")}
              </MenuItem>
            )}
            <MenuDivider />
            <MenuItem icon={<CommentNote20Regular />} onClick={() => setDialog("note")}>
              {me?.note?.text ? tlc("presence", "Statusmeldung bearbeiten") : tlc("presence", "Statusmeldung festlegen")}
            </MenuItem>
            {me?.note?.text && (
              <MenuItem icon={<Delete20Regular />} onClick={() => void onNote({ text: "", until: 0, show: false }).catch(report)}>
                {tlc("presence", "Statusmeldung löschen")}
              </MenuItem>
            )}
            {background !== null && (
              <>
                <MenuDivider />
                <MenuItemCheckbox name="options" value="background">
                  <Tooltip content={tl("Ondura Meet läuft im Hintergrund weiter, wenn das Fenster geschlossen ist.")} relationship="description">
                    <span>{tl("Im Hintergrund ausführen")}</span>
                  </Tooltip>
                </MenuItemCheckbox>
              </>
            )}
          </MenuList>
        </MenuPopover>
      </Menu>
      {dialog === "duration" && <StatusDurationDialog me={me} onClose={() => setDialog(null)} onSave={(c, until) => onChoose(c, until).catch(report)} />}
      {dialog === "note" && <StatusNoteDialog me={me} onClose={() => setDialog(null)} onSave={(n) => onNote(n).catch(report)} />}
    </>
  );
}
