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
import { Button, Link, Menu, MenuDivider, MenuItemCheckbox, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, PopoverTrigger, PresenceBadge, Text, Tooltip, makeStyles, tokens, type PresenceBadgeStatus } from "@fluentui/react-components";
import { Call20Regular, Chat20Regular, Mail20Regular, Video20Regular } from "@fluentui/react-icons";
import { onduraDirectory, type OnduraPerson } from "../../lib/onduraPeople";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../lib/api";
import { tl, tlc } from "../../lib/i18n";
import type { MeetApi } from "./api";
import { PersonAvatar } from "../mail/personPhoto";

export type Presence = "online" | "busy" | "away" | "offline";
export type Choice = "auto" | "busy" | "away" | "offline";

export interface Me {
  status: Presence | "";
  choice: Choice;
  /** What busy means (`call`, `meeting`), from newer servers. */
  detail?: string;
}

/** The badge Fluent draws for a status. */
export function badgeOf(status: string | undefined): PresenceBadgeStatus | undefined {
  switch (status) {
    case "online":
      return "available";
    case "busy":
      return "busy";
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
    case "away":
      return tlc("presence", "Abwesend");
    case "offline":
      return tlc("presence", "Offline");
    default:
      return "";
  }
}

/** Avatar `badge` prop for someone's status (none while unknown). */
export function presenceBadge(status: string | undefined) {
  const b = badgeOf(status);
  return b ? { status: b, outOfOffice: false } : undefined;
}

const POLL = 30_000;

/** The status of `ids` (and one's own), kept up to date. */
export function usePresence(api: MeetApi, ids: number[]) {
  const [people, setPeople] = useState<Record<string, Presence>>({});
  const [details, setDetails] = useState<Record<string, string>>({});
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
    async (status: Choice) => {
      const r: Me = isTauri ? await invoke<Me>("meet_set_presence", { status }) : (await api.setPresence(status)).me;
      setMe(r);
    },
    [api],
  );
  return { people, details, me, supported, choose, watch };
}

/** What the hover card and the profile need from the Meet window. */
export interface PersonCardHost {
  accountKey: string;
  myEmail: string;
  people: Record<string, Presence>;
  details: Record<string, string>;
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

/** One's own status with a menu to choose another (and, on the desktop,
 * whether Meet keeps running in the background). */
export function PresencePicker({ me, onChoose, report, account }: { me: Me | null; onChoose: (c: Choice) => Promise<void>; report: (e: unknown) => void; account?: { email: string; name: string } }) {
  const [background, setBackground] = useState<boolean | null>(null);
  useEffect(() => {
    if (isTauri) void invoke<boolean>("meet_background").then(setBackground, () => setBackground(null));
  }, []);
  const choice = me?.choice ?? "auto";
  const checked = { status: [choice], ...(background !== null ? { options: background ? ["background"] : [] } : {}) };
  const items: [Choice, Presence, string][] = [
    ["auto", "online", tlc("presence", "Verfügbar")],
    ["busy", "busy", tlc("presence", "Beschäftigt")],
    ["away", "away", tlc("presence", "Abwesend")],
    ["offline", "offline", tlc("presence", "Als offline anzeigen")],
  ];
  return (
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
        <Tooltip content={`${tl("Ihr Status")}: ${presenceLabel(me?.status || undefined, me?.detail)}`} relationship="label">
          {account ? (
            <Button appearance="transparent" style={{ minWidth: 0, padding: 4, borderRadius: "50%" }} aria-label={tl("Ihr Status")}>
              <PersonAvatar email={account.email} name={account.name || account.email} size={32} badge={{ status: badgeOf(me?.status || undefined) ?? "unknown" }} />
            </Button>
          ) : (
            <Button appearance="subtle" icon={<PresenceBadge size="small" status={badgeOf(me?.status || undefined) ?? "unknown"} />} />
          )}
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <Text size={200} weight="semibold" style={{ display: "block", padding: "6px 10px 2px" }}>
            {tl("Ihr Status")}
          </Text>
          {items.map(([value, status, label]) => (
            <MenuItemRadio key={value} name="status" value={value} icon={<PresenceBadge size="small" status={badgeOf(status)!} />}>
              {label}
            </MenuItemRadio>
          ))}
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
  );
}
