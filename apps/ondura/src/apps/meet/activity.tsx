// Meet → Activity and Meet → Calls, like Teams: the feed of mentions,
// replies, reactions and missed calls, and calls by name, speed dial and
// the call history (the server's `/activity`, `/call/history` and
// `/call/speeddial`).

import { useCallback, useEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { Button, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Text, ToggleButton, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  Alert48Regular,
  Open16Regular,
  Send20Regular,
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
import { chatMsgText } from "./chatfmt";
import type { ActivityItem, CallEntry, MeetApi, SpeedDial } from "./api";
import { table } from "../../lib/table";
import { askUser } from "../../shell/confirm";
import { PANE } from "../../shell/theme";

const useStyles = makeStyles({
  pane: { ...PANE, flex: 1, minWidth: 0, overflow: "auto", padding: "18px 24px", boxSizing: "border-box" },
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
export const MEET_ACTIVITY: Record<string, ComponentType<{ className?: string }>> = table({
  chat_mention: Mention16Regular,
  chat_reply: ArrowReply16Regular,
  chat_reaction: Emoji16Regular,
  call_missed: CallMissed16Regular,
  chat_request: PersonAdd16Regular,
});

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

const useActStyles = makeStyles({
  wrap: { ...PANE, flex: 1, minWidth: 0, display: "flex" },
  list: { width: "380px", flexShrink: 0, display: "flex", flexDirection: "column", borderRight: `1px solid ${tokens.colorNeutralStroke2}`, minHeight: 0, "@media (max-width: 860px)": { width: "100%", borderRight: "none" } },
  listHead: { display: "flex", alignItems: "center", gap: "4px", padding: "14px 12px 6px 18px" },
  listTitle: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, flex: 1 },
  chips: { display: "flex", gap: "6px", flexWrap: "wrap", padding: "4px 18px 10px" },
  scroll: { flex: 1, overflow: "auto", padding: "0 8px 12px" },
  group: { fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, padding: "12px 10px 4px" },
  row: {
    position: "relative",
    display: "flex",
    gap: "12px",
    alignItems: "flex-start",
    padding: "10px 10px 10px 14px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    outline: "none",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":focus-visible": { boxShadow: `inset 0 0 0 2px ${tokens.colorStrokeFocus2}` },
    "& .more": { opacity: 0 },
    ":hover .more": { opacity: 1 },
  },
  // The pane behind the chosen notice glides there (shell/motion.ts).
  sel: { ":hover": { backgroundColor: "transparent" }, "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorNeutralBackground1Selected } },
  unreadBar: { position: "absolute", left: "3px", top: "12px", bottom: "12px", width: "3px", borderRadius: "2px", backgroundColor: tokens.colorBrandBackground },
  av: { position: "relative", flexShrink: 0 },
  badge: {
    position: "absolute",
    right: "-4px",
    bottom: "-4px",
    width: "18px",
    height: "18px",
    borderRadius: "50%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#fff",
    border: `2px solid ${tokens.colorNeutralBackground1}`,
    fontSize: "11px",
    "& svg": { width: "11px", height: "11px" },
  },
  b_chat_mention: { backgroundColor: tokens.colorBrandBackground },
  b_chat_reply: { backgroundColor: tokens.colorPaletteBlueBorderActive },
  b_chat_reaction: { backgroundColor: tokens.colorPaletteMarigoldBorderActive },
  b_call_missed: { backgroundColor: tokens.colorPaletteRedBackground3 },
  b_chat_request: { backgroundColor: tokens.colorPaletteGreenBackground3 },
  text: { flex: 1, minWidth: 0 },
  line1: { display: "flex", alignItems: "baseline", gap: "8px", fontSize: tokens.fontSizeBase300 },
  what: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  bold: { fontWeight: tokens.fontWeightBold },
  when: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, flexShrink: 0 },
  where: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: "1px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  preview: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, marginTop: "3px", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", wordBreak: "break-word" },
  empty: { padding: "40px 20px", color: tokens.colorNeutralForeground3, textAlign: "center" },
  detail: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground2, "@media (max-width: 860px)": { display: "none" } },
  detailHead: { display: "flex", alignItems: "center", gap: "10px", padding: "12px 18px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  detailTitle: { flex: 1, minWidth: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  convo: { flex: 1, overflow: "auto", padding: "16px 24px", display: "flex", flexDirection: "column", gap: "10px" },
  msg: { display: "flex", gap: "10px", alignItems: "flex-start", maxWidth: "720px" },
  mine: { alignSelf: "flex-end", flexDirection: "row-reverse" },
  bubble: { backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge, padding: "8px 12px", fontSize: tokens.fontSizeBase300, whiteSpace: "pre-wrap", wordBreak: "break-word", boxShadow: tokens.shadow2 },
  bubbleMine: { backgroundColor: tokens.colorBrandBackground2 },
  hit: { boxShadow: `0 0 0 2px ${tokens.colorBrandStroke1}` },
  msgHead: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginBottom: "2px", "& b": { color: tokens.colorNeutralForeground1, marginRight: "6px" } },
  reacts: { fontSize: tokens.fontSizeBase200, marginTop: "4px" },
  reply: { display: "flex", gap: "8px", padding: "10px 18px 14px", backgroundColor: tokens.colorNeutralBackground1, borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  replyBox: { flex: 1, minWidth: 0, border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: tokens.borderRadiusMedium, padding: "7px 10px", fontFamily: "inherit", fontSize: tokens.fontSizeBase300, resize: "none", backgroundColor: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, outline: "none", ":focus": { borderBottomColor: tokens.colorBrandStroke1 } },
  center: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "10px", padding: "24px", textAlign: "center", color: tokens.colorNeutralForeground3 },
  callName: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1 },
  callBtns: { display: "flex", gap: "8px", marginTop: "8px", flexWrap: "wrap", justifyContent: "center" },
  bigIcon: { fontSize: "48px", color: tokens.colorNeutralForeground4 },
});

/** The words of a notice for the list: who, then what. */
function activityLine(a: ActivityItem) {
  const tpl: Record<string, string> = table({
    chat_mention: tl("{0} hat Sie erwähnt"),
    chat_reply: tl("{0} hat geantwortet"),
    chat_reaction: tl("{0} hat auf Ihre Nachricht reagiert"),
    call_missed: tl("Verpasster Anruf von {0}"),
    chat_request: tl("{0} möchte mit Ihnen chatten"),
  });
  return tpl[a.kind] ?? "{0}";
}

const msgOf = (link: string) => Number((/[?&]msg=(\d+)/.exec(link) ?? [])[1] ?? 0);
const dayKey = (ts: number) => {
  const d = new Date(ts * 1000);
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const days = Math.floor((t0.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  return days <= 0 ? tl("Heute") : days === 1 ? tl("Gestern") : days < 7 ? tl("Diese Woche") : tl("Älter");
};

export function MeetActivity({ api, feed, me, onOpenChat, onCallBack, onVideoBack, onSettings, report }: { api: MeetApi; feed: ReturnType<typeof useMeetActivity>; me: number; onOpenChat: (chat: number, msg?: number) => void; onCallBack: (chat: number) => void; onVideoBack?: (chat: number) => void; onSettings?: () => void; report: (e: unknown) => void }) {
  const s = useActStyles();
  const [filter, setFilter] = useState<ActFilter>("all");
  const [selId, setSelId] = useState(0);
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
  const sel = shown.find((a) => a.id === selId) ?? null;
  const read = async (a: ActivityItem) => {
    if (!a.read) await api.activityRead(a.id).catch(report);
    void load();
  };
  const pick = (a: ActivityItem) => {
    setSelId(a.id);
    if (!a.read) void read(a);
  };
  // Like Teams: the newest notice is shown when the page opens.
  useEffect(() => {
    if (!selId && shown.length) pick(shown[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown.length, selId]);
  const open = (a: ActivityItem) => {
    const chat = chatOf(a.link);
    if (chat) onOpenChat(chat, msgOf(a.link) || undefined);
  };
  const readAll = async () => {
    for (const a of (items ?? []).filter((x) => !x.read)) await api.activityRead(a.id).catch(report);
    void load();
  };
  const move = (e: KeyboardEvent, a: ActivityItem) => {
    const i = shown.indexOf(a);
    const next = e.key === "ArrowDown" ? shown[i + 1] : e.key === "ArrowUp" ? shown[i - 1] : null;
    if (e.key === "Enter") open(a);
    if (!next) return;
    e.preventDefault();
    pick(next);
    (document.querySelector(`[data-act="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  let lastGroup = "";
  return (
    <div className={s.wrap}>
      <section className={s.list} aria-label={tl("Aktivität")}>
        <div className={s.listHead}>
          <span className={s.listTitle}>{tl("Aktivität")}</span>
          <Tooltip content={tl("Alle als gelesen markieren")} relationship="label">
            <Button appearance="subtle" icon={<CheckmarkCircle20Regular />} disabled={!feed.unread} onClick={() => void readAll()} />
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
            <ToggleButton key={k} size="small" shape="circular" appearance={filter === k ? "primary" : "outline"} checked={filter === k} onClick={() => (setFilter(k), setSelId(0))}>
              {l}
            </ToggleButton>
          ))}
        </div>
        <div className={s.scroll} role="list" data-list="activity" data-mark="::after">
          {items === null ? (
            <Spinner size="small" />
          ) : shown.length === 0 ? (
            <div className={s.empty}>{filter === "unread" ? tl("Sie sind auf dem neuesten Stand.") : tl("Nichts Neues. Erwähnungen, Antworten, Reaktionen und verpasste Anrufe erscheinen hier.")}</div>
          ) : (
            shown.map((a) => {
              const Icon = MEET_ACTIVITY[a.kind];
              const g = dayKey(a.created);
              const head = g !== lastGroup ? <div className={s.group}>{g}</div> : null;
              lastGroup = g;
              const parts = activityLine(a).split(/(\{0\})/);
              const where = a.kind === "call_missed" ? "" : a.subject || (a.kind === "chat_request" ? "" : tl("Chat"));
              return (
                <div key={a.id} data-row={a.id}>
                  {head}
                  <div
                    data-on={sel?.id === a.id || undefined}
                    data-act={a.id}
                    role="listitem"
                    tabIndex={0}
                    className={mergeClasses(s.row, sel?.id === a.id && s.sel)}
                    onClick={() => pick(a)}
                    onDoubleClick={() => open(a)}
                    onKeyDown={(e) => move(e, a)}
                  >
                    {!a.read && <span className={s.unreadBar} aria-label={tl("Ungelesen")} />}
                    <span className={s.av}>
                      <PersonAvatar email={a.actorEmail || undefined} name={a.actor} size={36} />
                      <span className={mergeClasses(s.badge, (s as Record<string, string>)["b_" + a.kind])}>
                        <Icon />
                      </span>
                    </span>
                    <div className={s.text}>
                      <div className={s.line1}>
                        <span className={mergeClasses(s.what, !a.read && s.bold)}>{parts.map((x, i) => (x === "{0}" ? <b key={i}>{a.actor}</b> : x))}</span>
                        <Tooltip content={whenLong(a.created)} relationship="label">
                          <span className={s.when}>{whenShort(a.created)}</span>
                        </Tooltip>
                      </div>
                      {where && <div className={s.where}>{where}</div>}
                      {a.detail && <div className={s.preview}>{a.detail}</div>}
                    </div>
                    <span onClick={(e) => e.stopPropagation()}>
                      <Menu>
                        <MenuTrigger disableButtonEnhancement>
                          <Tooltip content={tl("Weitere Optionen")} relationship="label">
                            <Button className="more" size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} />
                          </Tooltip>
                        </MenuTrigger>
                        <MenuPopover>
                          <MenuList>
                            <MenuItem icon={<Chat20Regular />} onClick={() => open(a)}>
                              {tl("Zum Chat wechseln")}
                            </MenuItem>
                            {!a.read && (
                              <MenuItem icon={<CheckmarkCircle20Regular />} onClick={() => void read(a)}>
                                {tl("Als gelesen markieren")}
                              </MenuItem>
                            )}
                            {a.kind === "call_missed" && chatOf(a.link) > 0 && (
                              <MenuItem icon={<Call20Regular />} onClick={() => onCallBack(chatOf(a.link))}>
                                {tl("Zurückrufen")}
                              </MenuItem>
                            )}
                          </MenuList>
                        </MenuPopover>
                      </Menu>
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
      <section className={s.detail} data-frame={sel?.id ?? "none"} aria-label={tl("Vorschau")}>
        {sel ? <ActivityDetail key={sel.id} a={sel} api={api} me={me} onOpen={() => open(sel)} onCallBack={onCallBack} onVideoBack={onVideoBack} report={report} /> : (
          <div className={s.center}>
            <Alert48Regular className={s.bigIcon} />
            <span>{tl("Wählen Sie links eine Aktivität aus, um sie hier zu sehen.")}</span>
          </div>
        )}
      </section>
    </div>
  );
}

/** The right side of the activity page: the conversation around the
 *  message, or the person who called. */
function ActivityDetail({ a, api, me, onOpen, onCallBack, onVideoBack, report }: { a: ActivityItem; api: MeetApi; me: number; onOpen: () => void; onCallBack: (chat: number) => void; onVideoBack?: (chat: number) => void; report: (e: unknown) => void }) {
  const s = useActStyles();
  const chatId = chatOf(a.link);
  const [data, setData] = useState<Awaited<ReturnType<MeetApi["chat"]>> | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const hitRef = useRef<HTMLDivElement | null>(null);
  const isCall = a.kind === "call_missed";
  useEffect(() => {
    if (!chatId || isCall) return;
    let gone = false;
    api.chat(chatId).then((r) => !gone && setData(r), () => !gone && setData(null));
    return () => {
      gone = true;
    };
  }, [api, chatId, isCall]);
  useEffect(() => {
    hitRef.current?.scrollIntoView({ block: "center" });
  }, [data]);
  if (isCall || !chatId) {
    return (
      <div className={s.center}>
        <PersonAvatar email={a.actorEmail || undefined} name={a.actor} size={96} />
        <span className={s.callName}>{a.actor}</span>
        <span>{isCall ? tl("Verpasster Anruf") : tl("Möchte mit Ihnen chatten")} · {whenLong(a.created)}</span>
        <div className={s.callBtns}>
          {isCall && chatId > 0 && (
            <>
              <Button appearance="primary" icon={<Call20Regular />} onClick={() => onCallBack(chatId)}>
                {tl("Zurückrufen")}
              </Button>
              {onVideoBack && (
                <Button icon={<Video20Regular />} onClick={() => onVideoBack(chatId)}>
                  {tl("Videoanruf")}
                </Button>
              )}
            </>
          )}
          <Button icon={<Chat20Regular />} onClick={onOpen}>
            {tl("Chat")}
          </Button>
        </div>
      </div>
    );
  }
  const target = msgOf(a.link);
  const msgs = (data?.messages ?? []).filter((m) => !m.deleted);
  // The message the notice is about (old notices carry none: the
  // newest message of the person), with a few around it.
  let at = msgs.findIndex((m) => m.id === target);
  if (at < 0) for (let i = msgs.length - 1; i >= 0 && at < 0; i--) if (msgs[i].author === a.actor) at = i;
  if (at < 0) at = msgs.length - 1;
  const around = msgs.slice(Math.max(0, at - 4), at + 3);
  const hitId = msgs[at]?.id ?? 0;
  const other = data?.chat.kind === "direct" ? data.members.find((m) => m.userId !== me) : undefined;
  const title = data?.chat.name || other?.name || a.subject || a.actor;
  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const replyTo = a.kind === "chat_reaction" ? undefined : hitId || undefined;
      await api.send(chatId, body, replyTo);
      setText("");
      setData(await api.chat(chatId));
    } catch (e) {
      report(e);
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      <div className={s.detailHead}>
        {other ? <PersonAvatar email={other.email} name={other.name} size={28} /> : <Chat20Regular />}
        <span className={s.detailTitle}>{title}</span>
        <Button appearance="subtle" icon={<Open16Regular />} onClick={onOpen}>
          {tl("Zum Chat wechseln")}
        </Button>
      </div>
      <div className={s.convo} data-frame={data ? a.id : ""}>
        {data === null ? (
          <Spinner size="small" />
        ) : (
          around.map((m) => {
            const mine = m.userId === me;
            const hit = m.id === hitId;
            const reacts = (m.reactions ?? []).map((r) => `${r.emoji} ${r.users?.length ?? ""}`.trim()).join("  ");
            return (
              <div key={m.id} ref={hit ? hitRef : undefined} className={mergeClasses(s.msg, mine && s.mine)}>
                {!mine && <PersonAvatar email={data.members.find((x) => x.userId === m.userId)?.email} name={m.author} size={28} />}
                <div>
                  <div className={s.msgHead} style={mine ? { textAlign: "right" } : undefined}>
                    {!mine && <b>{m.author}</b>}
                    {whenShort(m.created)}
                  </div>
                  <div className={mergeClasses(s.bubble, mine && s.bubbleMine, hit && s.hit)}>
                    {m.file && !m.body ? `📎 ${m.file.name}` : chatMsgText(m)}
                    {reacts && <div className={s.reacts}>{reacts}</div>}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
      {!data?.external && (
        <div className={s.reply}>
          <textarea
            className={s.replyBox}
            rows={1}
            value={text}
            placeholder={tl("Antworten")}
            aria-label={tl("Antworten")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <Tooltip content={tl("Senden")} relationship="label">
            <Button appearance="transparent" icon={<Send20Regular />} disabled={!text.trim() || sending} onClick={() => void send()} />
          </Tooltip>
        </div>
      )}
    </>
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
              <div data-surface="bar" style={{ display: "flex", gap: 6, marginBottom: 8 }}>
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
              <div className={s.tiles} data-list="dial" data-moves="grid">
                {speed.map((p) => (
                  <div key={p.email} data-row={p.email} className={s.tile}>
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
        <div className={s.card} data-list="calls">
          <div className={s.cardHead}>
            <h3>{tl("Verlauf")}</h3>
            <Tooltip content={tl("Anrufverlauf löschen")} relationship="label">
              <Button
                appearance="subtle"
                icon={<Delete20Regular />}
                disabled={!calls?.length}
                onClick={async () => {
                  if (!(await askUser(tl("Alle Anrufe aus Ihrem Verlauf entfernen? Die anderen behalten ihren."), tl("Entfernen")))) return;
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
                <div key={c.id} data-row={c.id} className={s.callRow}>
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
