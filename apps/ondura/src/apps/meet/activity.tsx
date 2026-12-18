// Meet → Activity and Meet → Calls, like Teams: the feed of mentions,
// replies, reactions and missed calls, and calls by name, speed dial and
// the call history (the server's `/activity`, `/call/history` and
// `/call/speeddial`).

import { useCallback, useEffect, useState, type ComponentType } from "react";
import { Button, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Text, ToggleButton, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  ArrowDownLeft16Regular,
  ArrowReply16Regular,
  ArrowUpRight16Regular,
  Call16Regular,
  Call20Regular,
  CallMissed16Regular,
  Chat20Regular,
  CheckmarkCircle20Regular,
  Delete20Regular,
  Emoji16Regular,
  MoreHorizontal20Regular,
  Person20Regular,
  PersonAdd16Regular,
  PersonAdd20Regular,
  Settings20Regular,
  Star20Regular,
  StarOff20Regular,
  Video16Regular,
  Video20Regular,
  Dismiss16Regular,
  Mention16Regular,
} from "@fluentui/react-icons";
import { LOCALE, tl } from "../../lib/i18n";
import { suggestOnduraPeople } from "../../lib/onduraPeople";
import { RecipientInput } from "../mail/RecipientInput";
import { PersonAvatar } from "../mail/personPhoto";
import { PersonHover, presenceBadge } from "./presence";
import type { ActivityItem, CallEntry, MeetApi, SpeedDial } from "./api";

const useStyles = makeStyles({
  pane: { flex: 1, minWidth: 0, overflow: "auto", padding: "18px 24px", boxSizing: "border-box" },
  head: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" },
  title: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, flex: 1 },
  chips: { display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" },
  row: {
    display: "flex",
    gap: "12px",
    alignItems: "flex-start",
    padding: "10px 12px",
    borderRadius: tokens.borderRadiusLarge,
    cursor: "pointer",
    maxWidth: "780px",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    "& .more": { opacity: 0 },
    ":hover .more": { opacity: 1 },
  },
  unread: { backgroundColor: tokens.colorBrandBackground2, "& b": { fontWeight: tokens.fontWeightBold } },
  rowText: { flex: 1, minWidth: 0 },
  rowHead: { display: "flex", alignItems: "center", gap: "6px", fontSize: tokens.fontSizeBase300, "& svg": { flexShrink: 0, color: tokens.colorBrandForeground1 } },
  missed: { "& svg": { color: tokens.colorPaletteRedForeground1 } },
  detail: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: "2px", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" },
  when: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, flexShrink: 0 },
  empty: { padding: "40px 0", color: tokens.colorNeutralForeground3, textAlign: "center", maxWidth: "780px" },
  grid: { display: "grid", gridTemplateColumns: "minmax(0, 340px) minmax(0, 1fr)", gap: "24px", alignItems: "start", "@media (max-width: 860px)": { gridTemplateColumns: "1fr" } },
  card: { border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusXLarge, padding: "12px", backgroundColor: tokens.colorNeutralBackground1, marginBottom: "14px" },
  cardHead: { display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px", "& h3": { margin: 0, flex: 1, fontSize: tokens.fontSizeBase300 } },
  tiles: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: "8px" },
  tile: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "6px",
    padding: "12px 8px 6px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    fontSize: tokens.fontSizeBase200,
    "& .rm": { position: "absolute", top: "2px", right: "2px", opacity: 0 },
    ":hover .rm": { opacity: 1 },
  },
  tileName: { maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  callRow: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  callName: { fontSize: tokens.fontSizeBase300, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  callMissed: { color: tokens.colorPaletteRedForeground1, fontWeight: tokens.fontWeightSemibold },
  callSub: { display: "flex", alignItems: "center", gap: "4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
});

/** The Meet notices of the activity feed and their icons. */
export const MEET_ACTIVITY: Record<string, ComponentType<{ className?: string }>> = {
  chat_mention: Mention16Regular,
  chat_reply: ArrowReply16Regular,
  chat_reaction: Emoji16Regular,
  call_missed: CallMissed16Regular,
  chat_request: PersonAdd16Regular,
};

/** The words of a notice, with the person in bold. */
function activityText(a: ActivityItem) {
  const tpl: Record<string, string> = {
    chat_mention: tl("{0} hat Sie im Chat „{1}“ erwähnt"),
    chat_reply: tl("{0} hat im Chat „{1}“ geantwortet"),
    chat_reaction: tl("{0} hat auf Ihre Nachricht in „{1}“ reagiert"),
    call_missed: tl("Verpasster Anruf von {0}"),
    chat_request: tl("{0} aus einer anderen Organisation möchte mit Ihnen chatten"),
  };
  const parts = (tpl[a.kind] ?? "{0}").split(/(\{0\}|\{1\})/);
  return parts.map((x, i) => (x === "{0}" ? <b key={i}>{a.actor}</b> : x === "{1}" ? a.subject : x));
}

const chatOf = (link: string) => Number((/\/meet\/(\d+)/.exec(link) ?? [])[1] ?? 0);
const whenShort = (ts: number) => {
  const d = new Date(ts * 1000);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit" });
};
const whenLong = (ts: number) => new Date(ts * 1000).toLocaleString(LOCALE, { dateStyle: "full", timeStyle: "short" });

/** Unread Meet notices, for the rail's badge (asked every minute). */
export function useMeetActivity(api: MeetApi, live: boolean) {
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await api.activity();
      setItems((r.items ?? []).filter((a) => a.kind in MEET_ACTIVITY));
    } catch {
      setItems((x) => x ?? []);
    }
  }, [api]);
  useEffect(() => {
    if (!live) return;
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load, live]);
  return { items, unread: (items ?? []).filter((a) => !a.read).length, load };
}

type ActFilter = "all" | "unread" | "chat_mention" | "chat_reply" | "chat_reaction" | "call_missed";

export function MeetActivity({ api, feed, onOpenChat, onCallBack, onSettings, report }: { api: MeetApi; feed: ReturnType<typeof useMeetActivity>; onOpenChat: (chat: number) => void; onCallBack: (chat: number) => void; onSettings?: () => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [filter, setFilter] = useState<ActFilter>("all");
  const { items, load } = feed;
  useEffect(() => void load(), [load]);
  const names: [ActFilter, string][] = [
    ["all", tl("Alle")],
    ["unread", tl("Ungelesen")],
    ["chat_mention", tl("@Erwähnungen")],
    ["chat_reply", tl("Antworten")],
    ["chat_reaction", tl("Reaktionen")],
    ["call_missed", tl("Verpasste Anrufe")],
  ];
  const shown = (items ?? []).filter((a) => filter === "all" || (filter === "unread" ? !a.read : a.kind === filter));
  const read = async (a: ActivityItem) => {
    if (!a.read) await api.activityRead(a.id).catch(report);
    void load();
  };
  const open = async (a: ActivityItem) => {
    await read(a);
    const chat = chatOf(a.link);
    if (chat) onOpenChat(chat);
  };
  const readAll = async () => {
    for (const a of (items ?? []).filter((x) => !x.read)) await api.activityRead(a.id).catch(report);
    void load();
  };
  return (
    <section className={s.pane} aria-label={tl("Aktivität")}>
      <div className={s.head}>
        <span className={s.title}>{tl("Aktivität")}</span>
        <Tooltip content={tl("Alle als gelesen markieren")} relationship="label">
          <Button appearance="subtle" icon={<CheckmarkCircle20Regular />} disabled={!feed.unread} onClick={() => void readAll()}>
            {tl("Alle als gelesen markieren")}
          </Button>
        </Tooltip>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content={tl("Weitere Optionen")} relationship="label">
              <Button appearance="subtle" icon={<MoreHorizontal20Regular />} />
            </Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<CheckmarkCircle20Regular />} disabled={!feed.unread} onClick={() => void readAll()}>
                {tl("Alle als gelesen markieren")}
              </MenuItem>
              {onSettings && (
                <MenuItem icon={<Settings20Regular />} onClick={onSettings}>
                  {tl("Benachrichtigungseinstellungen")}
                </MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      <div className={s.chips} role="toolbar" aria-label={tl("Filter")}>
        {names.map(([k, l]) => (
          <ToggleButton key={k} size="small" shape="circular" appearance={filter === k ? "primary" : "outline"} checked={filter === k} onClick={() => setFilter(k)}>
            {l}
          </ToggleButton>
        ))}
      </div>
      {items === null ? (
        <Spinner size="small" />
      ) : shown.length === 0 ? (
        <div className={s.empty}>{filter === "unread" ? tl("Sie sind auf dem neuesten Stand.") : tl("Nichts Neues. Erwähnungen, Antworten, Reaktionen und verpasste Anrufe erscheinen hier.")}</div>
      ) : (
        shown.map((a) => {
          const Icon = MEET_ACTIVITY[a.kind];
          return (
            <div key={a.id} className={mergeClasses(s.row, !a.read && s.unread)} role="button" tabIndex={0} onClick={() => void open(a)} onKeyDown={(e) => e.key === "Enter" && void open(a)}>
              <PersonHover email={a.actorEmail || undefined} name={a.actor}>
                <PersonAvatar email={a.actorEmail || undefined} name={a.actor} size={36} />
              </PersonHover>
              <div className={s.rowText}>
                <div className={mergeClasses(s.rowHead, a.kind === "call_missed" && s.missed)}>
                  <Icon />
                  <span>{activityText(a)}</span>
                </div>
                {a.detail && <div className={s.detail}>{a.detail}</div>}
              </div>
              <Tooltip content={whenLong(a.created)} relationship="label">
                <span className={s.when}>{whenShort(a.created)}</span>
              </Tooltip>
              <span onClick={(e) => e.stopPropagation()}>
                <Menu>
                  <MenuTrigger disableButtonEnhancement>
                    <Tooltip content={tl("Weitere Optionen")} relationship="label">
                      <Button className="more" size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} />
                    </Tooltip>
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      <MenuItem icon={<Chat20Regular />} onClick={() => void open(a)}>
                        {tl("Öffnen")}
                      </MenuItem>
                      {!a.read && (
                        <MenuItem icon={<CheckmarkCircle20Regular />} onClick={() => void read(a)}>
                          {tl("Als gelesen markieren")}
                        </MenuItem>
                      )}
                      {a.kind === "call_missed" && chatOf(a.link) > 0 && (
                        <MenuItem icon={<Call20Regular />} onClick={() => (void read(a), onCallBack(chatOf(a.link)))}>
                          {tl("Zurückrufen")}
                        </MenuItem>
                      )}
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </span>
            </div>
          );
        })
      )}
    </section>
  );
}

type CallFilter = "all" | "missed" | "in" | "out";

const duration = (c: CallEntry) => {
  if (!c.answered || !c.ended || c.ended <= c.answered) return "";
  const x = c.ended - c.answered;
  const h = Math.floor(x / 3600);
  const m = Math.floor(x / 60) % 60;
  const sec = String(x % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

export function MeetCalls({
  api,
  people,
  oof,
  onCallChat,
  onCallPerson,
  onChatPerson,
  onOpenChat,
  onProfile,
  watch,
  busy,
  report,
}: {
  api: MeetApi;
  /** Status of people by id. */
  people: Record<string, string>;
  oof: Record<string, string>;
  onCallChat: (chat: number, video: boolean) => void;
  onCallPerson: (email: string, video: boolean) => void;
  onChatPerson: (email: string) => void;
  onOpenChat: (chat: number) => void;
  onProfile: (email: string) => void;
  /** Keep asking for these people's status. */
  watch: (id: number) => void;
  busy: boolean;
  report: (e: unknown) => void;
}) {
  const s = useStyles();
  const [dial, setDial] = useState("");
  const [add, setAdd] = useState<string | null>(null);
  const [filter, setFilter] = useState<CallFilter>("all");
  const [calls, setCalls] = useState<CallEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [speed, setSpeed] = useState<SpeedDial[]>([]);
  const load = useCallback(async () => {
    const [h, d] = await Promise.all([api.callHistory().catch((e) => (report(e), { calls: [], more: false })), api.speedDial().catch(() => ({ people: [] }))]);
    setCalls(h.calls ?? []);
    setMore(!!h.more);
    setSpeed(d.people ?? []);
  }, [api, report]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    for (const id of new Set([...speed.map((p) => p.userId), ...(calls ?? []).flatMap((c) => c.chat.people.map((p) => p.userId))])) if (id > 0) watch(id);
  }, [speed, calls, watch]);
  const addr = (v: string) => v.replace(/^.*<([^>]+)>.*$/, "$1").replace(/[,;\s]+$/, "").trim();
  const dialNow = (video: boolean) => {
    const e = addr(dial);
    if (e) onCallPerson(e, video);
  };
  const onDial = new Set(speed.map((p) => p.email.toLowerCase()));
  const setDialed = async (email: string, on: boolean) => {
    try {
      setSpeed((await api.setSpeedDial(email, on)).people ?? []);
    } catch (e) {
      report(e);
    }
  };
  const older = async () => {
    const last = calls?.[calls.length - 1];
    if (!last) return;
    try {
      const r = await api.callHistory(last.id);
      setCalls([...(calls ?? []), ...(r.calls ?? [])]);
      setMore(!!r.more);
    } catch (e) {
      report(e);
    }
  };
  const shown = (calls ?? []).filter((c) => filter === "all" || (filter === "missed" ? c.missed : filter === "in" ? !c.outgoing : c.outgoing));
  const nameOf = (c: CallEntry) => (c.chat.kind !== "direct" && c.chat.name ? c.chat.name : c.chat.people.map((p) => p.name || p.email).join(", ") || tl("Unterhaltung"));
  const filters: [CallFilter, string][] = [
    ["all", tl("Alle")],
    ["missed", tl("Verpasst")],
    ["in", tl("Eingehend")],
    ["out", tl("Ausgehend")],
  ];
  return (
    <section className={s.pane} aria-label={tl("Anrufe")}>
      <div className={s.head}>
        <span className={s.title}>{tl("Anrufe")}</span>
      </div>
      <div className={s.grid}>
        <div>
          <div className={s.card}>
            <div className={s.cardHead}>
              <h3>{tl("Anruf tätigen")}</h3>
            </div>
            <RecipientInput value={dial} onChange={setDial} single suggest={(q) => suggestOnduraPeople(api.key, q)} minChars={1} appearance="outline" placeholder={tl("Namen eingeben")} onEnter={() => dialNow(false)} />
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <Button appearance="primary" icon={<Call20Regular />} disabled={busy || !addr(dial)} onClick={() => dialNow(false)}>
                {tl("Anrufen")}
              </Button>
              <Button icon={<Video20Regular />} disabled={busy || !addr(dial)} onClick={() => dialNow(true)}>
                {tl("Videoanruf")}
              </Button>
            </div>
          </div>
          <div className={s.card}>
            <div className={s.cardHead}>
              <h3>{tl("Kurzwahl")}</h3>
              <Tooltip content={tl("Zur Kurzwahl hinzufügen")} relationship="label">
                <Button appearance="subtle" icon={<PersonAdd20Regular />} onClick={() => setAdd(add === null ? "" : null)} />
              </Tooltip>
            </div>
            {add !== null && (
              <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                <RecipientInput value={add} onChange={setAdd} single autoFocus suggest={(q) => suggestOnduraPeople(api.key, q)} minChars={1} appearance="outline" placeholder={tl("Namen eingeben")} style={{ flex: 1 }} onEnter={() => addr(add) && void setDialed(addr(add), true).then(() => setAdd(null))} />
                <Button disabled={!addr(add)} onClick={() => void setDialed(addr(add), true).then(() => setAdd(null))}>
                  {tl("Hinzufügen")}
                </Button>
              </div>
            )}
            {speed.length === 0 ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {tl("Noch niemand in der Kurzwahl.")}
              </Text>
            ) : (
              <div className={s.tiles}>
                {speed.map((p) => (
                  <div key={p.email} className={s.tile}>
                    <PersonHover email={p.email} name={p.name}>
                      <PersonAvatar email={p.email} name={p.name || p.email} size={40} badge={presenceBadge(people[p.userId], !!oof[p.userId])} />
                    </PersonHover>
                    <Tooltip content={p.email} relationship="description">
                      <span className={s.tileName}>{p.name || p.email}</span>
                    </Tooltip>
                    <div>
                      <Tooltip content={tl("Anrufen")} relationship="label">
                        <Button size="small" appearance="subtle" icon={<Call20Regular />} disabled={busy} onClick={() => onCallPerson(p.email, false)} />
                      </Tooltip>
                      <Tooltip content={tl("Videoanruf")} relationship="label">
                        <Button size="small" appearance="subtle" icon={<Video20Regular />} disabled={busy} onClick={() => onCallPerson(p.email, true)} />
                      </Tooltip>
                      <Tooltip content={tl("Chat")} relationship="label">
                        <Button size="small" appearance="subtle" icon={<Chat20Regular />} onClick={() => onChatPerson(p.email)} />
                      </Tooltip>
                    </div>
                    <Tooltip content={tl("Aus Kurzwahl entfernen")} relationship="label">
                      <Button className="rm" size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => void setDialed(p.email, false)} />
                    </Tooltip>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className={s.card}>
          <div className={s.cardHead}>
            <h3>{tl("Verlauf")}</h3>
            <Tooltip content={tl("Anrufverlauf löschen")} relationship="label">
              <Button
                appearance="subtle"
                icon={<Delete20Regular />}
                disabled={!calls?.length}
                onClick={() => {
                  if (!window.confirm(tl("Alle Anrufe aus Ihrem Verlauf entfernen? Die anderen behalten ihren."))) return;
                  void api.forgetCalls().then(load, report);
                }}
              />
            </Tooltip>
          </div>
          <div className={s.chips}>
            {filters.map(([k, l]) => (
              <ToggleButton key={k} size="small" shape="circular" appearance={filter === k ? "primary" : "outline"} checked={filter === k} onClick={() => setFilter(k)}>
                {l}
              </ToggleButton>
            ))}
          </div>
          {calls === null ? (
            <Spinner size="small" />
          ) : shown.length === 0 ? (
            <div className={s.empty}>{filter === "missed" ? tl("Keine verpassten Anrufe.") : tl("Noch keine Anrufe.")}</div>
          ) : (
            shown.map((c) => {
              const p = c.chat.people[0];
              const direct = c.chat.kind === "direct" && !!p;
              const kind = c.missed ? tl("Verpasster Anruf") : c.declined ? tl("Abgelehnt") : c.outgoing ? tl("Ausgehender Anruf") : tl("Eingehender Anruf");
              const d = duration(c);
              const KindIcon = c.video ? Video16Regular : c.missed ? Call16Regular : c.outgoing ? ArrowUpRight16Regular : ArrowDownLeft16Regular;
              return (
                <div key={c.id} className={s.callRow}>
                  {c.chat.people.length === 1 ? (
                    <PersonHover email={p.email} name={p.name}>
                      <PersonAvatar email={p.email} name={p.name || p.email} size={36} badge={presenceBadge(people[p.userId], !!oof[p.userId])} />
                    </PersonHover>
                  ) : (
                    <PersonAvatar email={null} name={nameOf(c)} size={36} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Tooltip content={nameOf(c)} relationship="description">
                      <div className={mergeClasses(s.callName, c.missed && s.callMissed)}>{nameOf(c)}</div>
                    </Tooltip>
                    <div className={s.callSub}>
                      <KindIcon />
                      <span>
                        {kind}
                        {c.video ? ` · ${tl("Videoanruf")}` : ""}
                        {d ? ` · ${d}` : ""}
                      </span>
                    </div>
                  </div>
                  <Tooltip content={whenLong(c.started)} relationship="label">
                    <span className={s.when}>{whenShort(c.started)}</span>
                  </Tooltip>
                  <Tooltip content={c.missed ? tl("Zurückrufen") : tl("Anrufen")} relationship="label">
                    <Button appearance="subtle" icon={<Call20Regular />} disabled={busy} onClick={() => onCallChat(c.chatId, false)} />
                  </Tooltip>
                  <Tooltip content={tl("Videoanruf")} relationship="label">
                    <Button appearance="subtle" icon={<Video20Regular />} disabled={busy} onClick={() => onCallChat(c.chatId, true)} />
                  </Tooltip>
                  <Tooltip content={tl("Zum Chat")} relationship="label">
                    <Button appearance="subtle" icon={<Chat20Regular />} onClick={() => onOpenChat(c.chatId)} />
                  </Tooltip>
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Tooltip content={tl("Weitere Optionen")} relationship="label">
                        <Button appearance="subtle" icon={<MoreHorizontal20Regular />} />
                      </Tooltip>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<Call20Regular />} disabled={busy} onClick={() => onCallChat(c.chatId, false)}>
                          {c.missed ? tl("Zurückrufen") : tl("Anrufen")}
                        </MenuItem>
                        <MenuItem icon={<Video20Regular />} disabled={busy} onClick={() => onCallChat(c.chatId, true)}>
                          {tl("Videoanruf")}
                        </MenuItem>
                        <MenuItem icon={<Chat20Regular />} onClick={() => onOpenChat(c.chatId)}>
                          {tl("Zum Chat")}
                        </MenuItem>
                        {direct && !onDial.has(p.email.toLowerCase()) && (
                          <MenuItem icon={<Star20Regular />} onClick={() => void setDialed(p.email, true)}>
                            {tl("Zur Kurzwahl hinzufügen")}
                          </MenuItem>
                        )}
                        {direct && onDial.has(p.email.toLowerCase()) && (
                          <MenuItem icon={<StarOff20Regular />} onClick={() => void setDialed(p.email, false)}>
                            {tl("Aus Kurzwahl entfernen")}
                          </MenuItem>
                        )}
                        {direct && (
                          <MenuItem icon={<Person20Regular />} onClick={() => onProfile(p.email)}>
                            {tl("Profil anzeigen")}
                          </MenuItem>
                        )}
                        <MenuDivider />
                        <MenuItem icon={<Delete20Regular />} onClick={() => void api.forgetCalls(c.id).then(() => setCalls((l) => (l ?? []).filter((x) => x.id !== c.id)), report)}>
                          {tl("Aus Verlauf entfernen")}
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              );
            })
          )}
          {more && filter === "all" && (
            <Button appearance="subtle" style={{ margin: "8px auto 0", display: "block" }} onClick={() => void older()}>
              {tl("Mehr laden")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
