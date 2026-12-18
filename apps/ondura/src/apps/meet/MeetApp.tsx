// Ondura Meet: chat, calls and meetings with the people of the Ondura
// Server, for the signed-in Ondura account. Conversations update right
// away (long polls of the server), calls ring in every open Ondura Meet
// window and on the person's other devices.

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Avatar,
  Badge,
  Button,
  Checkbox,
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
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Spinner,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
  Tab,
  TabList,
} from "@fluentui/react-components";
import {
  ArrowDownload16Regular,
  ArrowReply16Regular,
  Attach20Regular,
  Poll20Regular,
  Presenter20Regular,
  Call20Regular,
  ChatMultiple24Regular,
  Delete16Regular,
  Dismiss16Regular,
  DoorArrowLeft16Regular,
  Edit16Regular,
  Emoji16Regular,
  Copy16Regular,
  Link16Regular,
  Open16Regular,
  Pin16Regular,
  PinOff16Regular,
  Alert16Regular,
  AlertOff16Regular,
  MailUnread16Regular,
  MailRead16Regular,
  EyeOff16Regular,
  Person16Regular,
  MoreHorizontal20Regular,
  PersonAdd20Regular,
  Rename16Regular,
  Send20Filled,
  Video20Filled,
  Video20Regular,
  VideoAdd20Regular,
  VideoPerson24Regular,
  Calendar20Regular,
  Checkmark16Regular,
  ChevronDown12Regular,
  ChevronDown16Regular,
  ChevronRight12Regular,
  Compose20Regular,
  Dismiss12Regular,
  Filter16Regular,
  Image20Regular,
  Add20Regular,
  Search16Regular,
  Info16Regular,
  Search20Regular,
} from "@fluentui/react-icons";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { MeetSearch, ProfileDialog } from "./people";
import { PersonCardContext, PersonHover, PresencePicker, presenceBadge, presenceLabel, usePresence, type PersonCardHost, type Presence } from "./presence";
import { PersonAvatar } from "../mail/personPhoto";
import { splashDone } from "../../shell/splash";
import { useNotify } from "../../shell/notify";
import { CloudSignInDialog } from "../../shell/cloud";
import { setWindowTitle } from "../../lib/office";
import { errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl, tlc } from "../../lib/i18n";
import { openContextMenu, writeClipboardText, type MenuEntry } from "../../shell/contextMenu";
import { JOIN_MEETING_KEY, OPEN_CHAT_KEY, onduraAccounts, onduraDownloadTo, type OnduraAccount } from "../../lib/ondura";
import { formatSize } from "../../lib/cloud";
import { chatTitle, mayChange, meetApi, meetingToken, REACTIONS, type MeetRules, type Call, type Chat, type ChatFile, type MeetApi, type Message, type Signal } from "./api";
import { PollCard, PollDialog } from "./polls";
import { askConfirm, ConfirmHost } from "./confirm";
import { WebinarsDialog } from "./webinar";
import { CallSession } from "./call";
import { callSound } from "./sounds";
import { CallView } from "./CallView";
import { installDemo } from "./demo";
import { ChatFilesTab, EmojiButton, GifButton, MeetCalendar, MeetRail, type MeetSection } from "./layout";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";
import { FileIcon } from "../../shell/fileIcon";

/** One colour for all four borders (Griffel takes no borderColor shorthand). */
const bc = (c: string) => ({ borderTopColor: c, borderRightColor: c, borderBottomColor: c, borderLeftColor: c });

const useStyles = makeStyles({
  // A name or picture that opens the person's profile.
  personBtn: { background: "none", border: "none", padding: 0, margin: 0, font: "inherit", color: "inherit", cursor: "pointer", textAlign: "left", flexShrink: 0, borderRadius: "50%" },
  personName: { borderRadius: 0, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1, ":hover": { textDecorationLine: "underline", color: tokens.colorBrandForeground1 } },
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground2 },
  main: { flex: 1, display: "flex", minHeight: 0 },
  list: { width: "320px", flexShrink: 0, display: "flex", flexDirection: "column", borderRight: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  listHead: { display: "flex", alignItems: "center", gap: "4px", padding: "14px 12px 8px 16px" },
  listTitle: { flex: 1, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold },
  search: { margin: "0 12px 8px" },
  scroll: { flex: 1, overflowY: "auto" },
  section: { padding: "10px 16px 4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightSemibold },
  sectionHead: { display: "flex", alignItems: "center", gap: "6px", width: "100%", border: "none", background: "transparent", color: tokens.colorNeutralForeground2, fontFamily: "inherit", fontSize: tokens.fontSizeBase300, padding: "8px 12px 4px", cursor: "pointer", textAlign: "left" },
  chips: { display: "flex", alignItems: "center", gap: "6px", padding: "0 8px 6px 14px", flexWrap: "wrap" },
  chip: { display: "inline-flex", alignItems: "center", gap: "4px", border: `1px solid ${tokens.colorNeutralStroke1}`, background: "transparent", color: tokens.colorNeutralForeground1, borderRadius: "999px", padding: "2px 10px", fontFamily: "inherit", fontSize: tokens.fontSizeBase200, cursor: "pointer", ":hover": bc(tokens.colorBrandStroke1) },
  chipOn: { backgroundColor: tokens.colorBrandBackground, ...bc(tokens.colorBrandBackground), color: tokens.colorNeutralForegroundOnBrand, ":hover": bc(tokens.colorBrandBackground) },
  meeting: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px 6px 16px" },
  item: {
    display: "flex",
    gap: "10px",
    alignItems: "center",
    width: "calc(100% - 12px)",
    margin: "1px 6px",
    borderRadius: tokens.borderRadiusMedium,
    padding: "8px 10px",
    border: "none",
    background: "transparent",
    textAlign: "left",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  active: { backgroundColor: tokens.colorSubtleBackgroundSelected, ":hover": { backgroundColor: tokens.colorSubtleBackgroundSelected } },
  itemText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  itemTop: { display: "flex", gap: "6px", alignItems: "baseline" },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  unread: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1 },
  pane: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0, position: "relative" },
  threadButton: { marginTop: "4px", border: "none", background: "none", color: tokens.colorBrandForeground1, fontSize: tokens.fontSizeBase200, cursor: "pointer", padding: "2px 4px", borderRadius: "6px", fontFamily: "inherit", ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  thread: { position: "absolute", top: 0, right: 0, bottom: 0, width: "380px", maxWidth: "100%", display: "flex", flexDirection: "column", borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1, backdropFilter: "blur(30px) saturate(1.2)", boxShadow: tokens.shadow16, zIndex: 10 },
  threadHead: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  paneHead: { display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  paneTitle: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  messages: { flex: 1, overflowY: "auto", padding: "12px 24px", display: "flex", flexDirection: "column", gap: "2px" },
  day: { alignSelf: "center", margin: "12px 0 6px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  row: { display: "flex", gap: "10px", alignItems: "flex-start", maxWidth: "760px", position: "relative", ":hover > .meet-actions": { opacity: 1 } },
  mine: { alignSelf: "flex-end", flexDirection: "row-reverse" },
  bubble: { padding: "8px 12px", borderRadius: "10px", backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow2, minWidth: 0, maxWidth: "100%", wordBreak: "break-word" },
  bubbleMine: { backgroundColor: tokens.colorBrandBackground2 },
  meta: { display: "flex", gap: "8px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginBottom: "2px" },
  text: { whiteSpace: "pre-wrap", lineHeight: "1.45" },
  mention: { backgroundColor: tokens.colorPaletteYellowBackground2, borderRadius: "3px", padding: "0 2px" },
  deleted: { fontStyle: "italic", color: tokens.colorNeutralForeground3 },
  quote: { borderLeft: `3px solid ${tokens.colorBrandStroke1}`, padding: "2px 8px", marginBottom: "4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, cursor: "pointer", backgroundColor: tokens.colorNeutralBackground3, borderRadius: "4px" },
  picture: { display: "block", maxWidth: "320px", maxHeight: "240px", borderRadius: "6px", marginTop: "4px", cursor: "zoom-in" },
  fileCard: { display: "flex", alignItems: "center", gap: "8px", marginTop: "4px", padding: "6px 8px", borderRadius: "6px", border: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  reactions: { display: "flex", gap: "4px", marginTop: "4px", flexWrap: "wrap" },
  reaction: { border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: "10px", padding: "0 6px", backgroundColor: tokens.colorNeutralBackground1, cursor: "pointer", fontSize: tokens.fontSizeBase200, fontFamily: "inherit" },
  reactionMine: { border: `1px solid ${tokens.colorBrandStroke1}`, backgroundColor: tokens.colorBrandBackground2 },
  actions: { opacity: 0, transition: "opacity 0.1s", display: "flex", alignSelf: "center", gap: "2px", ":focus-within": { opacity: 1 } },
  seen: { alignSelf: "flex-end", fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3, marginTop: "2px" },
  typing: { padding: "0 24px 4px", height: "18px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  composer: { padding: "8px 16px 14px", backgroundColor: tokens.colorNeutralBackground2 },
  composeBox: { display: "flex", alignItems: "flex-end", gap: "2px", padding: "4px 6px", borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke1}`, backgroundColor: tokens.colorNeutralBackground1 },
  replyBar: { display: "flex", alignItems: "center", gap: "8px", padding: "4px 8px", marginBottom: "6px", borderLeft: `3px solid ${tokens.colorBrandStroke1}`, fontSize: tokens.fontSizeBase200 },
  empty: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", padding: "24px", textAlign: "center", color: tokens.colorNeutralForeground2 },
  ring: { position: "fixed", top: "56px", right: "20px", zIndex: 1100, width: "340px", display: "flex", alignItems: "center", gap: "12px", padding: "14px", borderRadius: "12px", backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow28 },
  ringBtn: { minWidth: "40px", height: "40px", borderRadius: "20px" },
  ok: { backgroundColor: "#13a10e", color: "#fff", ":hover": { backgroundColor: "#0e8a0b", color: "#fff" } },
  no: { backgroundColor: "#c4314b", color: "#fff", ":hover": { backgroundColor: "#a5283f", color: "#fff" } },
  extBar: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 16px", backgroundColor: tokens.colorNeutralBackground3, fontSize: tokens.fontSizeBase200, borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  headTabs: { flexShrink: 0, marginLeft: "8px" },
  headName: { flex: "0 1 auto", maxWidth: "40%" },
  headSep: { width: "1px", height: "20px", margin: "0 2px", backgroundColor: tokens.colorNeutralStroke2, alignSelf: "center", flexShrink: 0 },
  findBar: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  composeText: {
    flex: 1,
    alignSelf: "center",
    resize: "none",
    border: "none",
    outline: "none",
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    lineHeight: "20px",
    padding: "6px 8px",
    maxHeight: "150px",
    "::placeholder": { color: tokens.colorNeutralForeground4 },
  },
  callBanner: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 16px", backgroundColor: tokens.colorBrandBackground2, fontSize: tokens.fontSizeBase200 },
});

/** The quick filters of the chat list. */
type ChatFilter = "unread" | "meeting" | "direct" | "group" | "channel" | "muted";
/** A call ringing here; `room`/`title` when rung into a meeting or a call outside one's conversations. */
type Ringing = { call: number; chat: number; name: string; video: boolean; room?: string; title?: string; email?: string };
const CHAT_FILTERS: Record<ChatFilter, () => string> = {
  unread: () => tl("Ungelesen"),
  meeting: () => tl("Besprechungschats"),
  direct: () => tl("Einzelchats"),
  group: () => tl("Gruppenchats"),
  channel: () => tl("Kanäle"),
  muted: () => tl("Stummgeschaltet"),
};

const time = (unix: number) => new Date(unix * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
const dayOf = (unix: number) => new Date(unix * 1000).toDateString();
function dayLabel(unix: number) {
  const d = new Date(unix * 1000);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return tl("Heute");
  if (d.toDateString() === yesterday.toDateString()) return tl("Gestern");
  return d.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" });
}
function shortWhen(unix: number) {
  const d = new Date(unix * 1000);
  return d.toDateString() === new Date().toDateString() ? time(unix) : d.toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit" });
}

/** Text with links and @mentions marked. */
function RichText({ text, mentionOf }: { text: string; mentionOf: (word: string) => boolean }) {
  const s = useStyles();
  const parts: ReactNode[] = [];
  const re = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]|@[\p{L}\p{N}._%+-]+(?:@[\p{L}\p{N}.-]+\.[\p{L}]{2,})?)/gu;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) parts.push(text.slice(last, m.index));
    const w = m[0];
    if (w.startsWith("@"))
      parts.push(
        <span key={m.index} className={mentionOf(w.slice(1)) ? s.mention : undefined}>
          {w}
        </span>,
      );
    else
      parts.push(
        <a key={m.index} href={w} target="_blank" rel="noreferrer" onClick={(e) => (e.preventDefault(), void openExternal(w))}>
          {w}
        </a>,
      );
    last = m.index! + w.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <span className={s.text}>{parts}</span>;
}

async function openExternal(url: string) {
  if (!isTauri) {
    window.open(url, "_blank");
    return;
  }
  const { api } = await import("../../lib/api");
  await api.openExternal(url);
}

/** A picture sent in a conversation, loaded from the server. */
function Picture({ api, file, onOpen }: { api: MeetApi; file: ChatFile; onOpen: (url: string) => void }) {
  const s = useStyles();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    let live = true;
    api.file(file).then(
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
  }, [api, file]);
  return url ? <img src={url} alt={file.name} className={s.picture} onClick={() => onOpen(url)} /> : <Spinner size="tiny" />;
}

export function MeetApp() {
  const s = useStyles();
  const notify = useNotify();
  const [account, setAccount] = useState<OnduraAccount | null | undefined>(undefined);
  const [signIn, setSignIn] = useState(false);
  useEffect(() => {
    if (!isTauri) installDemo();
    const load = () => void onduraAccounts().then((l) => setAccount(l[0] ?? null));
    load();
    window.addEventListener("ondura-accounts-changed", load);
    window.addEventListener("storage", (e) => e.key === "ondura.accounts.changed" && load());
    return () => window.removeEventListener("ondura-accounts-changed", load);
  }, []);
  useEffect(() => {
    if (account !== undefined) setTimeout(splashDone, 50);
  }, [account]);

  if (account === undefined) return <div className={s.root} />;
  if (!account)
    return (
      <div className={s.root}>
        <SuiteHeader appName={tl("Meet")} logo="/meet.svg" />
        <div className={s.empty}>
          <img src="/meet.svg" alt="" width={72} height={72} />
          <Text size={500} weight="semibold">
            {tl("Ondura Meet")}
          </Text>
          <Text style={{ maxWidth: 460 }}>{tl("Chats, Anrufe und Besprechungen mit den Personen Ihres Ondura Servers. Melden Sie sich dazu mit Ihrem Ondura-Konto an.")}</Text>
          <Button appearance="primary" onClick={() => setSignIn(true)}>
            {tl("Mit Ondura-Konto anmelden")}
          </Button>
        </div>
        <CloudSignInDialog open={signIn} onClose={() => setSignIn(false)} onSignedIn={() => window.dispatchEvent(new Event("ondura-accounts-changed"))} />
      </div>
    );
  return <Meet key={account.key} account={account} notify={notify} />;
}

function Meet({ account, notify }: { account: OnduraAccount; notify: ReturnType<typeof useNotify> }) {
  const s = useStyles();
  const api = useMemo(() => meetApi(account.key), [account.key]);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [me, setMe] = useState(account.userId);
  const [rules, setRules] = useState<Partial<MeetRules>>({});
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<number | null>(() => {
    const v = Number(sessionStorage.getItem("ondura.meet.chat"));
    return Number.isFinite(v) && v > 0 ? v : null;
  });
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState("");
  // The chat list's quick filter (Unread, Meeting chats; more behind the arrow).
  const [chip, setChip] = useState<ChatFilter | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [section, setSection] = useState<MeetSection>(() => (sessionStorage.getItem("ondura.meet.section") === "calendar" ? "calendar" : "chat"));
  useEffect(() => sessionStorage.setItem("ondura.meet.section", section), [section]);
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("ondura.meet.folded") ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const fold = (k: string) => setFolded((f) => {
    const n = { ...f, [k]: !f[k] };
    localStorage.setItem("ondura.meet.folded", JSON.stringify(n));
    return n;
  });
  const [typing, setTyping] = useState<Record<number, Record<number, { name: string; at: number }>>>({});
  const [ringing, setRinging] = useState<Ringing | null>(null);
  const [call, setCall] = useState<CallSession | null>(null);
  const [, redraw] = useState(0);
  const [activeCall, setActiveCall] = useState<Call | null>(null);
  const [newChat, setNewChat] = useState(false);
  const [joinMeeting, setJoinMeeting] = useState(false);
  const [webinars, setWebinars] = useState(false);
  const [viewer, setViewer] = useState<string | null>(null);
  // The person whose profile is open.
  const [profile, setProfile] = useState<string | null>(null);
  const callRef = useRef<CallSession | null>(null);
  callRef.current = call;
  const currentRef = useRef(current);
  currentRef.current = current;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const report = useCallback((e: unknown) => notify(tl("Ondura Meet"), errorMessage(e), "error"), [notify]);

  // ------------------------------------------------------ conversations --
  const loadChats = useCallback(async () => {
    const r = await api.chats();
    setChats(r.chats);
    setMe(r.me);
    setRules(r.rules ?? {});
    setError(null);
    // Notifications of new messages come from the Meet process itself
    // (meet_bg.rs), also while no window is open.
    return r.seq;
  }, [api]);

  const loadCurrent = useCallback(
    async (id: number) => {
      const r = await api.chat(id);
      if (currentRef.current !== id) return;
      setMessages(r.messages);
      setMore(r.more);
      setChats((list) => list?.map((c) => (c.id === id ? { ...c, members: r.members, external: r.external ?? c.external, unread: 0, markedUnread: false } : c)) ?? list);
      if (document.hasFocus()) void api.read(id).catch(() => {});
    },
    [api],
  );

  // The change counter: wait for news, then load what changed.
  useEffect(() => {
    let live = true;
    void (async () => {
      let seq = -1;
      try {
        seq = await loadChats();
      } catch (e) {
        setError(errorMessage(e));
        setChats([]);
      }
      while (live) {
        try {
          const r = await api.waitChats(seq);
          if (!live) return;
          if (r.seq !== seq) {
            seq = r.seq;
            await loadChats();
            if (currentRef.current) await loadCurrent(currentRef.current);
          }
        } catch (e) {
          if (!live) return;
          setError(errorMessage(e));
          await new Promise((ok) => setTimeout(ok, 5000));
          try {
            seq = await loadChats();
          } catch {
            /* still offline */
          }
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [api, loadChats, loadCurrent]);

  useEffect(() => {
    if (!current) return;
    sessionStorage.setItem("ondura.meet.chat", String(current));
    setMessages([]);
    void loadCurrent(current).catch(report);
    void api
      .activeCall(current)
      .then((r) => setActiveCall(r.call))
      .catch(() => setActiveCall(null));
  }, [current, api, loadCurrent, report]);

  // Reading when the window comes to the front.
  useEffect(() => {
    const onFocus = () => currentRef.current && void api.read(currentRef.current).catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [api]);

  const unread = chats?.reduce((n, c) => n + (c.unread || (c.markedUnread ? 1 : 0)), 0) ?? 0;
  useEffect(() => {
    void setWindowTitle(unread ? `(${unread}) ${tl("Ondura Meet")}` : tl("Ondura Meet"));
  }, [unread]);

  // ---------------------------------------------- calls, typing, reading --
  const stopRing = useRef<(() => void) | null>(null);
  // Calls answered in the call window in the corner of the screen
  // (call_popup.rs): they don't ring here any more.
  const answering = useRef(new Set<number>());
  const showRing = useCallback((r: Ringing) => {
    if (answering.current.has(r.call)) return;
    stopRing.current?.();
    stopRing.current = callSound("ring", 0.8);
    setRinging(r);
    setTimeout(() => setRinging((x) => (x?.call === r.call ? (stopRing.current?.(), null) : x)), 45_000);
  }, []);
  const hideRing = useCallback(() => {
    stopRing.current?.();
    stopRing.current = null;
    setRinging(null);
  }, []);

  const onSignal = useCallback(
    async (sig: Signal) => {
      const cur = callRef.current;
      if (sig.kind === "typing") {
        setTyping((t) => ({ ...t, [sig.chat]: { ...(t[sig.chat] ?? {}), [sig.from]: { name: String(sig.data.name ?? ""), at: Date.now() } } }));
        return;
      }
      if (sig.kind === "read") {
        if (currentRef.current === sig.chat) void loadCurrent(sig.chat).catch(() => {});
        return;
      }
      if (sig.kind === "lobby" && cur?.room) {
        cur.lobby[sig.from] = String(sig.data.name ?? "");
        notify(tl("Wartebereich"), tl("{0} möchte teilnehmen.", String(sig.data.name ?? "")));
        redraw((n) => n + 1);
        return;
      }
      if (sig.kind === "lobby-done" && cur?.room) {
        delete cur.lobby[sig.from];
        redraw((n) => n + 1);
        return;
      }
      if (sig.kind === "ring") {
        if (!cur) showRing({ call: sig.call, chat: sig.chat, name: sig.name ?? String(sig.data.name ?? ""), video: !!sig.data.video, room: sig.data.room, title: sig.data.title, email: sig.email });
        return;
      }
      if (sig.kind === "ring-end" || sig.kind === "ended") {
        setRinging((r) => (r?.call === sig.call ? (stopRing.current?.(), null) : r));
        if (currentRef.current === sig.chat) setActiveCall(null);
        return;
      }
      // Breakout rooms: moved into a room or back (the signal names the new call).
      if (sig.kind === "moved" && cur) {
        const d = sig.data as { members?: { id: number; name: string }[]; name?: string; main?: number; until?: number };
        notify(d.name ? tl("Sie sind jetzt in „{0}“.", d.name) : tl("Zurück im Hauptanruf."));
        await cur.moved(sig.call, d.members ?? [], d.name ?? "", Number(d.main) || sig.call, Number(d.until) || 0);
        return;
      }
      if (!cur || cur.id !== sig.call) return;
      if (sig.kind === "announce") {
        notify(`📢 ${String(sig.data.text ?? "")}`);
        cur.announce(sig.from, String(sig.data.text ?? ""), tl("Moderation"));
      } else if (sig.kind === "rooms-open") cur.setRoomsLive(true);
      else if (sig.kind === "rooms-closed") cur.setRoomsLive(false);
      else if (sig.kind === "joined") {
        const chat = chatsRef.current?.find((c) => c.id === cur.chat);
        if (chat?.kind !== "direct" && !sig.data.attendee) callSound("joined", 0.8, true);
        cur.joined(sig.from, sig.name ?? "", !!sig.data.attendee, sig.email);
      } else if (sig.kind === "left") {
        const chat = chatsRef.current?.find((c) => c.id === cur.chat);
        if (chat?.kind !== "direct" && !cur.attendees.has(sig.from)) callSound("left", 0.8, true);
        cur.drop(sig.from);
        if (chat?.kind === "direct") void leaveCall(tl("Anruf beendet"));
      } else if (sig.kind === "declined") {
        notify(tl("Anruf abgelehnt"), cur.names[sig.from] ?? "");
        const chat = chatsRef.current?.find((c) => c.id === cur.chat);
        if (chat?.kind === "direct" && cur.peerCount === 0) void leaveCall();
      } else if (sig.kind === "signal") await cur.onMessage(sig.from, sig.data as never, (name) => notify(tl("Hand gehoben"), name));
    },
    [loadCurrent, notify, showRing],
  );

  useEffect(() => {
    let live = true;
    void (async () => {
      let seq: number;
      try {
        const r = await api.waitCalls(-1);
        seq = r.seq;
        for (const c of r.ringing) {
          const by = c.members.find((m) => m.id === c.startedBy);
          showRing({ call: c.id, chat: c.chat, name: by?.name ?? "", video: c.video, room: c.room?.token, title: c.room?.title });
        }
      } catch {
        return;
      }
      while (live) {
        try {
          const r = await api.waitCalls(seq);
          if (!live) return;
          seq = r.seq;
          for (const sig of r.signals)
            try {
              await onSignal(sig);
            } catch (e) {
              console.warn(e);
            }
        } catch {
          if (!live) return;
          await new Promise((ok) => setTimeout(ok, 5000));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [api, onSignal, showRing]);

  // Typing notes fade after a few seconds.
  useEffect(() => {
    const t = setInterval(() => {
      const now = Date.now();
      setTyping((all) => {
        let changed = false;
        const next: typeof all = {};
        for (const [chat, people] of Object.entries(all)) {
          const keep = Object.fromEntries(Object.entries(people).filter(([, p]) => now - p.at < 4000));
          if (Object.keys(keep).length !== Object.keys(people).length) changed = true;
          if (Object.keys(keep).length) next[+chat] = keep;
        }
        return changed ? next : all;
      });
    }, 1000);
    return () => clearInterval(t);
  }, []);

  const enter = useCallback(
    async (c: Call, video: boolean, title: string, room: string | null, webinar?: { qa: boolean; presenter: boolean; attendee: boolean }) => {
      try {
        const session = await CallSession.enter(api, c, me, video, title, room, () => redraw((n) => n + 1), true, !!webinar?.attendee);
        if (webinar) session.webinar = { qa: webinar.qa, presenter: webinar.presenter };
        setCall(session);
        // Entering a meeting or a call already running (one's own new call rings instead).
        if (room || session.answered) callSound("join", 0.8, true);
      } catch (e) {
        const m = (e as Error).message;
        report(m === "nomic" ? tl("Ohne Mikrofon kann Ondura nicht telefonieren. Bitte den Zugriff auf das Mikrofon erlauben.") : m === "unsupported" ? tl("Anrufe werden hier nicht unterstützt.") : e);
      }
    },
    [api, me, report],
  );
  const leaveCall = useCallback(
    async (message?: string) => {
      const cur = callRef.current;
      if (!cur) return;
      callSound("hangup", 0.8, true);
      setCall(null);
      await cur.leave();
      if (message) notify(message);
    },
    [notify],
  );

  const startCall = async (chat: Chat, video: boolean) => {
    if (call) return;
    try {
      const r = await api.startCall(chat.id, video);
      await enter(r.call, video, chatTitle(chat, me, tl("Unterhaltung")), null);
    } catch (e) {
      report(e);
    }
  };
  // From a profile: the direct conversation with a person, or a call to them.
  const chatWith = async (email: string) => {
    try {
      const r = await api.open([email], "");
      await loadChats();
      setCurrent(r.id);
      return r.id;
    } catch (e) {
      report(e);
      return null;
    }
  };
  const callPerson = async (email: string, video: boolean) => {
    const id = await chatWith(email);
    if (!id) return;
    try {
      const r = await api.chat(id);
      await startCall(r.chat, video);
    } catch (e) {
      report(e);
    }
  };
  const answerCall = async (r: Ringing, video: boolean) => {
    try {
      // Rung into a meeting: in through its room, like with its link.
      if (r.room) return await joinToken(r.room, video);
      const j = await api.joinCall(r.call);
      const chat = chatsRef.current?.find((c) => c.id === r.chat);
      await enter(j.call, video, chat ? chatTitle(chat, me, tl("Unterhaltung")) : r.title || r.name, null);
    } catch (e) {
      report(e);
    }
  };
  const answer = async (video: boolean) => {
    const r = ringing;
    hideRing();
    if (r) await answerCall(r, video);
  };
  // Answered in the call window in the corner of the screen: this window
  // was opened or brought to the front for it and joins the call (a call
  // running here ends first).
  const answerRef = useRef(answerCall);
  answerRef.current = answerCall;
  useEffect(() => {
    if (!isTauri) return;
    const take = () =>
      void invoke<(Ringing & { video: boolean }) | null>("meet_take_answer")
        .then(async (r) => {
          if (!r) return;
          answering.current.add(r.call);
          setRinging((x) => (x?.call === r.call ? (stopRing.current?.(), null) : x));
          if (callRef.current) await leaveCall();
          await answerRef.current(r, r.video);
        })
        .catch(report);
    take();
    const off = listen("meet-answer", take);
    return () => void off.then((f) => f());
  }, [leaveCall, report]);
  // A notice in the corner of the screen was clicked: its conversation.
  useEffect(() => {
    if (!isTauri) return;
    const take = () =>
      void invoke<number | null>("meet_take_chat")
        .then((id) => {
          if (!id) return;
          setCurrent(id);
          void loadChats().catch(() => {});
        })
        .catch(() => {});
    take();
    const off = listen("meet-open-chat", take);
    return () => void off.then((f) => f());
  }, [loadChats]);
  const decline = async () => {
    const r = ringing;
    hideRing();
    if (r) await api.declineCall(r.call).catch(report);
  };
  const joinRoom = async (link: string, video: boolean) => {
    const token = meetingToken(link);
    if (!token) throw new Error(tl("Das ist kein Link zu einer Ondura-Besprechung."));
    await joinToken(token, video);
  };
  const joinToken = async (token: string, video: boolean) => {
    const info = await api.meeting(token);
    const r = await api.joinMeeting(token, video);
    if (!r.call) {
      if (r.webinar) {
        const start = info.webinar ? new Date(info.webinar.start * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" }) : "";
        throw new Error(start ? tl("Das Webinar hat noch nicht begonnen (Beginn: {0}). Versuchen Sie es gleich noch einmal.", start) : tl("Das Webinar hat noch nicht begonnen. Versuchen Sie es gleich noch einmal."));
      }
      throw new Error(tl("Sie warten darauf, eingelassen zu werden. Versuchen Sie es gleich noch einmal."));
    }
    const webinar = info.webinar ? { qa: info.webinar.qa, presenter: !!r.presenter, attendee: !!r.attendee } : undefined;
    await enter(r.call, video && !r.attendee, info.title || tl("Besprechung"), token, webinar);
  };
  // A meeting link handed over by another app (calendar "Join").
  const joinRef = useRef(joinRoom);
  joinRef.current = joinRoom;
  useEffect(() => {
    const take = () => {
      try {
        const chat = localStorage.getItem(OPEN_CHAT_KEY);
        if (chat) {
          localStorage.removeItem(OPEN_CHAT_KEY);
          const d = JSON.parse(chat) as { chat: number; at: number };
          if (Date.now() - d.at < 60_000) setCurrent(d.chat);
        }
      } catch {
        /* storage unavailable */
      }
      try {
        const raw = localStorage.getItem(JOIN_MEETING_KEY);
        if (!raw) return;
        localStorage.removeItem(JOIN_MEETING_KEY);
        const d = JSON.parse(raw) as { link: string; at: number };
        if (Date.now() - d.at < 60_000) void joinRef.current(d.link, true).catch(report);
      } catch {
        /* storage unavailable */
      }
    };
    take();
    const onStorage = (e: StorageEvent) => (e.key === JOIN_MEETING_KEY || e.key === OPEN_CHAT_KEY) && take();
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", take);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", take);
    };
  }, [report]);
  const newMeeting = async () => {
    try {
      const r = await api.newMeeting(tl("Besprechung"));
      await navigator.clipboard.writeText(r.url).catch(() => {});
      notify(tl("Besprechung gestartet"), tl("Der Link ist in der Zwischenablage."));
      await joinRoom(r.url, true);
    } catch (e) {
      report(e);
    }
  };

  // Leaving the window ends the call.
  useEffect(() => {
    const bye = () => void callRef.current?.leave();
    window.addEventListener("beforeunload", bye);
    return () => window.removeEventListener("beforeunload", bye);
  }, []);

  // ------------------------------------------------------------- view --
  const chat = chats?.find((c) => c.id === current) ?? null;
  const q = filter.trim().toLowerCase();
  const matching = (chats ?? []).filter(
    (c) =>
      (!q || chatTitle(c, me, "").toLowerCase().includes(q) || (c.site?.name ?? "").toLowerCase().includes(q) || c.members.some((m) => m.email.toLowerCase().includes(q))) &&
      (!chip || (chip === "unread" ? c.unread > 0 || !!c.markedUnread : chip === "muted" ? !!c.muted : c.kind === chip)),
  );
  // Favorites (pinned) and Chats, each under a heading that folds (like Teams).
  const sections: { key: string; head: string; list: Chat[] }[] = [
    { key: "fav", head: tl("Favoriten"), list: matching.filter((c) => c.pinned) },
    { key: "chats", head: tl("Chats"), list: matching.filter((c) => !c.pinned) },
  ].filter((x) => x.list.length > 0);

  // What a right-click on a conversation in the list offers (like Teams).
  const chatMenu = (c: Chat): MenuEntry[] => {
    const set = (x: Parameters<typeof api.settings>[1], leave = false) => () =>
      void api
        .settings(c.id, x)
        .then(() => {
          if (leave && currentRef.current === c.id) setCurrent(null);
          return loadChats();
        })
        .catch(report);
    const other = c.kind === "direct" ? c.members.find((m) => m.userId !== me) : undefined;
    const unreadNow = c.unread > 0 || !!c.markedUnread;
    return [
      { label: tl("Öffnen"), icon: <Open16Regular />, onClick: () => setCurrent(c.id) },
      "divider",
      unreadNow ? { label: tl("Als gelesen markieren"), icon: <MailRead16Regular />, onClick: set({ unread: false }) } : { label: tl("Als ungelesen markieren"), icon: <MailUnread16Regular />, onClick: set({ unread: true }, true) },
      c.pinned ? { label: tlc("pin", "Lösen"), icon: <PinOff16Regular />, onClick: set({ pinned: false }) } : { label: tl("Anheften"), icon: <Pin16Regular />, onClick: set({ pinned: true }) },
      c.muted ? { label: tl("Stummschaltung aufheben"), icon: <Alert16Regular />, onClick: set({ muted: false }) } : { label: tl("Stummschalten"), icon: <AlertOff16Regular />, onClick: set({ muted: true }) },
      c.kind !== "channel" && { label: tl("Ausblenden"), icon: <EyeOff16Regular />, onClick: set({ hidden: true }, true) },
      other && !c.external && { label: tl("Profil anzeigen"), icon: <Person16Regular />, onClick: () => setProfile(other.email) },
      other && { label: tl("E-Mail-Adresse kopieren"), icon: <Copy16Regular />, onClick: () => void writeClipboardText(other.email).then(() => notify(tl("Kopiert")), report) },
      c.kind !== "channel" && "divider",
      c.kind === "group" && {
        label: tl("Unterhaltung verlassen"),
        icon: <DoorArrowLeft16Regular />,
        onClick: () => {
          void askConfirm(tl("Unterhaltung verlassen"), tl("Diese Unterhaltung verlassen? Sie sehen ihre Nachrichten dann nicht mehr."), tl("Verlassen"))
            .then((yes) => (yes ? api.leave(c.id).then(() => true) : false))
            .then(() => (currentRef.current === c.id && setCurrent(null), loadChats()))
            .catch(report);
        },
      },
      c.kind !== "channel" && {
        label: tl("Chat löschen"),
        icon: <Delete16Regular />,
        onClick: () => {
          void askConfirm(tl("Chat löschen"), tl("Diesen Chat löschen? Die bisherigen Nachrichten verschwinden für Sie; die anderen behalten sie."), tl("Löschen"))
            .then((yes) => (yes ? api.clearChat(c.id).then(() => true) : false))
            .then(() => (currentRef.current === c.id && setCurrent(null), loadChats()))
            .catch(report);
        },
      },
    ];
  };
  // Teams: the channels grouped by their site.
  const myName = account.name;
  // Presence of the people in one-to-one conversations and the open one.
  const presenceIds = useMemo(
    () => [...(chats ?? []).filter((c) => c.kind === "direct" || c.id === current).flatMap((c) => c.members.map((m) => m.userId))].filter((id) => id !== me),
    [chats, current, me],
  );
  const presence = usePresence(api, presenceIds);
  const typingNames = current ? Object.values(typing[current] ?? {}).map((p) => p.name) : [];
  const chips: ChatFilter[] = ["unread", "meeting", ...(chip && chip !== "unread" && chip !== "meeting" ? [chip] : [])];

  const row = (c: Chat) => {
    const title = chatTitle(c, me, tl("Unterhaltung"));
    const preview = c.last ? `${c.last.userId === me ? tl("Sie: ") : c.kind !== "direct" ? `${c.last.author.split(" ")[0]}: ` : ""}${c.last.deleted ? tl("Nachricht gelöscht") : c.last.body || c.last.file?.name || ""}` : "";
    const other = c.kind === "direct" ? c.members.find((m) => m.userId !== me) : undefined;
    return (
      <button key={c.id} className={mergeClasses(s.item, c.id === current && s.active)} onClick={() => setCurrent(c.id)} onContextMenu={(e) => openContextMenu(e, chatMenu(c))}>
        {c.kind === "direct" ? (
          <PersonHover email={other?.email} name={title}>
            <PersonAvatar email={other?.email} name={title} size={36} badge={presenceBadge(presence.people[other?.userId ?? 0])} />
          </PersonHover>
        ) : c.kind === "meeting" ? (
          <Avatar icon={<Calendar20Regular />} size={36} color="brand" shape="square" aria-label={title} />
        ) : (
          <Avatar name={c.kind === "channel" ? `# ${title}` : title} size={36} color="colorful" shape="square" />
        )}
        <span className={s.itemText}>
          <span className={s.itemTop}>
            <Text className={mergeClasses(s.ellipsis, (c.unread > 0 || c.markedUnread) && s.unread)} style={{ flex: 1 }}>
              {c.kind === "channel" ? `# ${title}` : title}
            </Text>
            {c.muted && (
              <Tooltip content={tl("Stummgeschaltet")} relationship="label">
                <AlertOff16Regular className={s.muted} style={{ fontSize: 12, flexShrink: 0 }} />
              </Tooltip>
            )}
            {c.external && (
              <Badge appearance="tint" color={c.external.state === "pending_in" ? "warning" : "informative"} size="small">
                {c.external.state === "pending_in" ? tl("Anfrage") : tl("Extern")}
              </Badge>
            )}
            {c.last && <span className={s.muted}>{shortWhen(c.last.created)}</span>}
          </span>
          <span className={s.itemTop}>
            <span className={mergeClasses(s.muted, s.ellipsis, (c.unread > 0 || c.markedUnread) && s.unread)} style={{ flex: 1 }}>
              {c.kind === "channel" && c.site ? `${c.site.name} · ${preview}` : preview}
            </span>
            {c.unread > 0 ? <CounterBadge count={c.unread} size="small" /> : c.markedUnread && <CounterBadge dot size="small" />}
          </span>
        </span>
      </button>
    );
  };

  const cardHost: PersonCardHost = {
    accountKey: account.key,
    myEmail: account.email,
    people: presence.people,
    details: presence.details,
    me: presence.me,
    watch: presence.watch,
    onChat: (e) => void chatWith(e),
    onCall: (e, video) => void callPerson(e, video),
    onProfile: setProfile,
  };

  return (
    <PersonCardContext.Provider value={presence.supported ? cardHost : null}>
    <div className={s.root}>
      <SuiteHeader
        appName={tl("Meet")}
        logo="/meet.svg"
        center={<MeetSearch accountKey={account.key} chats={(chats ?? []).map((c) => ({ id: c.id, title: chatTitle(c, me, tl("Unterhaltung")) }))} onPerson={setProfile} onChat={(id) => (setSection("chat"), setCurrent(id))} onExternal={(e) => (setSection("chat"), void chatWith(e))} />}
      />
      <div className={s.main}>
        <MeetRail
          section={section}
          unread={unread}
          onSection={setSection}
          me={presence.supported ? <PresencePicker me={presence.me} onChoose={presence.choose} report={report} account={{ email: account.email, name: account.name }} /> : null}
        />
        {section === "calendar" ? (
          <MeetCalendar api={api} busy={!!call} onJoin={(url) => void joinRoom(url, true).catch(report)} onMeetNow={() => void newMeeting()} report={report} />
        ) : (
          <>
        <nav className={s.list} aria-label={tl("Unterhaltungen")}>
          <div className={s.listHead}>
            <span className={s.listTitle}>{tl("Chat")}</span>
            <Tooltip content={tl("Unterhaltungen suchen")} relationship="label">
              <Button appearance={findOpen ? "secondary" : "subtle"} icon={<Search20Regular />} onClick={() => (setFindOpen(!findOpen), findOpen && setFilter(""))} />
            </Tooltip>
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Tooltip content={tl("Besprechung")} relationship="label">
                  <Button appearance="subtle" icon={<Video20Regular />} />
                </Tooltip>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuItem icon={<VideoAdd20Regular />} disabled={!!call} onClick={() => void newMeeting()}>
                    {tl("Jetzt besprechen")}
                  </MenuItem>
                  <MenuItem icon={<VideoPerson24Regular />} onClick={() => setJoinMeeting(true)}>
                    {tl("Besprechung beitreten")}
                  </MenuItem>
                  <MenuItem icon={<Calendar20Regular />} onClick={() => setSection("calendar")}>
                    {tl("Besprechung planen")}
                  </MenuItem>
                  <MenuItem icon={<Presenter20Regular />} onClick={() => setWebinars(true)}>
                    {tl("Webinare")}
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
            <Tooltip content={tl("Neue Unterhaltung")} relationship="label">
              <Button appearance="subtle" icon={<Compose20Regular />} onClick={() => setNewChat(true)} />
            </Tooltip>
          </div>
          {findOpen && <Input className={s.search} value={filter} onChange={(_, d) => setFilter(d.value)} placeholder={tl("Unterhaltungen suchen")} contentBefore={<Search16Regular />} autoFocus />}
          <div className={s.chips}>
            {chips.map((k) => (
              <button key={k} className={mergeClasses(s.chip, chip === k && s.chipOn)} onClick={() => setChip(chip === k ? null : k)}>
                {CHAT_FILTERS[k]()}
                {chip === k && k !== "unread" && k !== "meeting" && <Dismiss12Regular />}
              </button>
            ))}
            <span style={{ flex: 1 }} />
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Tooltip content={tl("Weitere Filter")} relationship="label">
                  <Button size="small" appearance="subtle" icon={<ChevronDown16Regular />} />
                </Tooltip>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {(Object.keys(CHAT_FILTERS) as ChatFilter[]).map((k) => (
                    <MenuItem key={k} icon={chip === k ? <Checkmark16Regular /> : <Filter16Regular />} onClick={() => setChip(chip === k ? null : k)}>
                      {CHAT_FILTERS[k]()}
                    </MenuItem>
                  ))}
                </MenuList>
              </MenuPopover>
            </Menu>
          </div>
          <div className={s.scroll}>
            {chats === null && <Spinner size="small" style={{ marginTop: 24 }} />}
            {error && (
              <MessageBar intent="warning" style={{ margin: 12 }}>
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {chats?.length === 0 && !error && (
              <Text className={s.muted} style={{ display: "block", padding: 16 }}>
                {tl("Noch keine Unterhaltungen. Beginnen Sie eine mit „Neue Unterhaltung“.")}
              </Text>
            )}
            {sections.map((x) => (
              <div key={x.key}>
                <button className={s.sectionHead} onClick={() => fold(x.key)} aria-expanded={!folded[x.key]}>
                  {folded[x.key] ? <ChevronRight12Regular /> : <ChevronDown12Regular />}
                  {x.head}
                </button>
                {!folded[x.key] && x.list.map(row)}
              </div>
            ))}
          </div>
        </nav>
        {chat ? (
          <Conversation
            key={chat.id}
            api={api}
            chat={chat}
            me={me}
            myName={myName}
            messages={messages}
            more={more}
            typing={typingNames}
            activeCall={activeCall}
            inCall={!!call}
            onOlder={async () => {
              const r = await api.chat(chat.id, messages[0]?.id);
              setMessages((m) => [...r.messages, ...m]);
              setMore(r.more);
            }}
            onChanged={() => void loadCurrent(chat.id).catch(report)}
            onCall={(video) => void startCall(chat, video)}
            onJoin={() => activeCall && void api.joinCall(activeCall.id).then((r) => enter(r.call, false, chatTitle(chat, me, tl("Unterhaltung")), null), report)}
            onLeft={() => (setCurrent(null), void loadChats())}
            onPicture={setViewer}
            onPerson={setProfile}
            presence={presence.people}
            presenceDetails={presence.details}
            rules={rules}
            menu={chatMenu(chat)}
            onRoom={(url) => void joinRoom(url, true).catch(report)}
            onGroup={async (emails) => {
              const r = await api.open(emails, "");
              await loadChats();
              setCurrent(r.id);
            }}
            report={report}
          />
        ) : (
          <div className={s.empty}>
            <ChatMultiple24Regular style={{ fontSize: 48 }} />
            <Text>{chats?.length ? tl("Wählen Sie eine Unterhaltung aus.") : tl("Schreiben Sie den Personen Ihres Ondura Servers, rufen Sie sie an oder starten Sie eine Besprechung.")}</Text>
          </div>
        )}
          </>
        )}
      </div>
      {ringing && (
        <div className={s.ring} role="alertdialog" aria-label={tl("Eingehender Anruf")}>
          <PersonAvatar email={ringing.email || chats?.find((c) => c.id === ringing.chat)?.members.find((m) => m.userId !== me && m.name === ringing.name)?.email} name={ringing.name} size={48} />
          <span style={{ flex: 1, minWidth: 0 }}>
            <Text block weight="semibold" truncate wrap={false}>
              {ringing.name}
            </Text>
            <Text size={200}>{(ringing.video ? tl("Videoanruf") : tl("Anruf")) + (ringing.title ? ` · ${ringing.title}` : "")}</Text>
          </span>
          <Tooltip content={tl("Annehmen")} relationship="label">
            <Button className={mergeClasses(s.ringBtn, s.ok)} icon={<Call20Regular />} onClick={() => void answer(false)} />
          </Tooltip>
          {ringing.video && (
            <Tooltip content={tl("Mit Video annehmen")} relationship="label">
              <Button className={mergeClasses(s.ringBtn, s.ok)} icon={<Video20Filled />} onClick={() => void answer(true)} />
            </Tooltip>
          )}
          <Tooltip content={tl("Ablehnen")} relationship="label">
            <Button className={mergeClasses(s.ringBtn, s.no)} icon={<Dismiss16Regular />} onClick={() => void decline()} />
          </Tooltip>
        </div>
      )}
      {call && (
        <CallView
          call={call}
          myName={myName}
          meetingUrl={call.room ? `${account.server}/meet/join/${call.room}` : null}
          onLeave={() => void leaveCall()}
          onAdmit={(guest, admit) => {
            if (!call.room) return;
            void api.admit(call.room, guest, admit).catch(report);
            delete call.lobby[guest];
            redraw((n) => n + 1);
          }}
          onError={report}
          meet={api}
          recordKey={account.key}
          onNotice={(t) => notify(t)}
        />
      )}
      <NewChatDialog
        peopleKey={account.key}
        open={newChat}
        onClose={() => setNewChat(false)}
        onCreate={async (emails, name) => {
          const r = await api.open(emails, name);
          await loadChats();
          setCurrent(r.id);
        }}
      />
      {profile && (
        <ProfileDialog
          accountKey={account.key}
          email={profile}
          myEmail={account.email}
          onClose={() => setProfile(null)}
          onPerson={setProfile}
          onChat={(e) => (setProfile(null), void chatWith(e))}
          onCall={(e, video) => (setProfile(null), void callPerson(e, video))}
        />
      )}
      <ConfirmHost />
      <JoinMeetingDialog open={joinMeeting} onClose={() => setJoinMeeting(false)} onJoin={joinRoom} />
      {webinars && <WebinarsDialog api={api} onClose={() => setWebinars(false)} />}
      <Dialog open={!!viewer} onOpenChange={(_, d) => !d.open && setViewer(null)}>
        <DialogSurface style={{ maxWidth: "90vw", padding: 8 }}>{viewer && <img src={viewer} alt="" style={{ maxWidth: "calc(90vw - 16px)", maxHeight: "85vh", display: "block" }} onClick={() => setViewer(null)} />}</DialogSurface>
      </Dialog>
    </div>
    </PersonCardContext.Provider>
  );
}

function Conversation(p: {
  api: MeetApi;
  chat: Chat;
  me: number;
  myName: string;
  messages: Message[];
  more: boolean;
  typing: string[];
  activeCall: Call | null;
  inCall: boolean;
  onOlder: () => Promise<void>;
  onChanged: () => void;
  onCall: (video: boolean) => void;
  onJoin: () => void;
  onLeft: () => void;
  onPicture: (url: string) => void;
  /** Opens a person's profile. */
  onPerson: (email: string) => void;
  /** Status of people by id (presence.tsx). */
  presence: Record<string, Presence>;
  /** What busy means for them (`call`, `meeting`). */
  presenceDetails: Record<string, string>;
  /** The server's chat rules. */
  rules: Partial<MeetRules>;
  /** The conversation's own menu (the same as a right-click in the list). */
  menu: MenuEntry[];
  /** Joins a meeting room by its link (meeting chats). */
  onRoom: (url: string) => void;
  /** Starts a new group with these people (adding someone to a one-to-one chat). */
  onGroup: (emails: string[]) => Promise<void>;
  report: (e: unknown) => void;
}) {
  const s = useStyles();
  const { api, chat, me } = p;
  const [tab, setTab] = useState<"chat" | "files" | "photos">("chat");
  const [find, setFind] = useState<string | null>(null);
  const [extHidden, setExtHidden] = useState(() => localStorage.getItem(`ondura.extNote.${chat.id}`) === "1");
  const title = chatTitle(chat, me, tl("Unterhaltung"));
  const [text, setText] = useState(() => sessionStorage.getItem(`ondura.meet.draft.${chat.id}`) ?? "");
  const [reply, setReply] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  // Channels: the thread open beside the channel (its first post).
  const [thread, setThread] = useState<number | null>(null);
  const [threadText, setThreadText] = useState("");
  const threadInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setThread(null), [chat.id]);
  const [sending, setSending] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const [add, setAdd] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  /** Puts text (an emoji) where the caret is. */
  const insert = (t: string) => {
    const el = input.current;
    const a = el?.selectionStart ?? text.length;
    const b = el?.selectionEnd ?? text.length;
    setText(text.slice(0, a) + t + text.slice(b));
    setTimeout(() => {
      el?.focus();
      el?.setSelectionRange(a + t.length, a + t.length);
    }, 0);
  };
  const lastTyping = useRef(0);
  const stick = useRef(true);
  useEffect(() => sessionStorage.setItem(`ondura.meet.draft.${chat.id}`, text), [chat.id, text]);
  useEffect(() => {
    input.current?.focus();
  }, [chat.id]);
  // New messages scroll into view when the list was at the bottom.
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [p.messages]);
  const meMember = chat.members.find((m) => m.userId === me);
  const mentionOf = (w: string) => {
    const lower = w.toLowerCase();
    const first = (meMember?.name ?? "").split(" ")[0]?.toLowerCase();
    const email = (meMember?.email ?? "").toLowerCase();
    return chat.kind !== "direct" && (lower === first || lower === email || lower === email.split("@")[0]);
  };
  const myLast = [...p.messages].reverse().find((m) => m.userId === me && !m.deleted);
  const seen = myLast ? chat.members.filter((m) => m.userId !== me && m.lastRead >= myLast.id) : [];

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      if (editing) await api.edit(editing.id, body);
      else await api.send(chat.id, body, reply?.id);
      setText("");
      setReply(null);
      setEditing(null);
      stick.current = true;
      p.onChanged();
    } catch (e) {
      p.report(e);
    } finally {
      setSending(false);
      input.current?.focus();
    }
  };
  /** An answer in the open thread: a reply to its newest post. */
  const sendInThread = async () => {
    const body = threadText.trim();
    if (!body || sending || thread === null) return;
    setSending(true);
    try {
      const last = (threads.get(thread) ?? []).slice(-1)[0];
      await api.send(chat.id, body, last?.id ?? thread);
      setThreadText("");
      p.onChanged();
    } catch (e) {
      p.report(e);
    } finally {
      setSending(false);
      threadInput.current?.focus();
    }
  };
  const sendFile = async (file: File) => {
    const maxMb = p.rules.maxFileMb || 25;
    if (file.size > maxMb * 1024 * 1024) return p.report(tl("Dateien können höchstens {0} MB groß sein.", maxMb));
    setSending(true);
    try {
      await api.sendFile(chat.id, file, text.trim());
      setText("");
      stick.current = true;
      p.onChanged();
    } catch (e) {
      p.report(e);
    } finally {
      setSending(false);
    }
  };
  const saveFile = async (f: ChatFile) => {
    try {
      if (!isTauri) return;
      const { save } = await import("@tauri-apps/plugin-dialog");
      const target = await save({ defaultPath: f.name });
      if (target) await onduraDownloadTo(api.key, api.fileUrl(f), target);
    } catch (e) {
      p.report(e);
    }
  };

  // Channels show replies as threads under the post they answer.
  const isChannel = chat.kind === "channel";
  // Someone on another Ondura server: text only, no calls, files or polls.
  const ext = chat.external ?? null;
  const contact = (action: "accept" | "block" | "unblock") => ext && void api.fedContact(ext.address, action).then(p.onChanged, p.report);
  const byId = new Map(p.messages.map((m) => [m.id, m]));
  const rootOf = (m: Message) => {
    let x = m;
    for (let k = 0; k < 50 && x.reply && byId.has(x.reply.id); k++) x = byId.get(x.reply.id)!;
    return x;
  };
  const threads = new Map<number, Message[]>();
  if (isChannel)
    for (const m of p.messages) {
      if (!m.reply) continue;
      const r = rootOf(m);
      if (r !== m) threads.set(r.id, [...(threads.get(r.id) ?? []), m]);
    }
  const inThread = (m: Message) => isChannel && !!m.reply && rootOf(m) !== m;
  const openThread = (id: number) => {
    setThread(id);
    setTimeout(() => threadInput.current?.focus(), 50);
  };
  const authorEmail = (m: Message) => chat.members.find((x) => x.userId === m.userId)?.email;
  const copy = (text: string) => void writeClipboardText(text).catch(p.report);
  const replyTo = (m: Message) => (isChannel ? openThread(rootOf(m).id) : (setEditing(null), setReply(m), input.current?.focus()));
  const startEdit = (m: Message) => (setReply(null), setEditing(m), setText(m.body), input.current?.focus());
  const remove = (m: Message) => {
    void askConfirm(tl("Nachricht löschen"), tl("Die Nachricht wird für alle in der Unterhaltung gelöscht."), tl("Löschen")).then((yes) => {
      if (yes) void api.remove(m.id).then(p.onChanged, p.report);
    });
  };
  // A message's menu on right-click, like Teams: react, reply, copy, save,
  // and edit or delete one's own.
  const messageMenu = (e: ReactMouseEvent, m: Message) => {
    if (m.deleted) return;
    const mine = m.userId === me;
    const sel = document.getSelection();
    const picked = sel && !sel.isCollapsed && sel.anchorNode && (e.currentTarget as HTMLElement).contains(sel.anchorNode) ? sel.toString() : "";
    const link = (e.target as HTMLElement).closest?.("a[href]") as HTMLAnchorElement | null;
    openContextMenu(e, [
      !ext && { label: tl("Reagieren"), icon: <Emoji16Regular />, items: REACTIONS.map((r) => ({ label: r, onClick: () => void api.react(m.id, r).then(p.onChanged, p.report) })) },
      { label: tl("Antworten"), icon: <ArrowReply16Regular />, onClick: () => replyTo(m) },
      "divider",
      picked ? { label: tl("Kopieren"), icon: <Copy16Regular />, onClick: () => copy(picked) } : !!m.body && { label: tl("Text kopieren"), icon: <Copy16Regular />, onClick: () => copy(m.body) },
      link && { label: tl("Link kopieren"), icon: <Link16Regular />, onClick: () => copy(link.href) },
      m.file && isTauri && { label: tl("Speichern unter …"), icon: <ArrowDownload16Regular />, onClick: () => void saveFile(m.file!) },
      mine && "divider",
      mine && !m.poll && mayChange(p.rules, "edit", m) && { label: tl("Bearbeiten"), icon: <Edit16Regular />, onClick: () => startEdit(m) },
      mine && mayChange(p.rules, "delete", m) && { label: tl("Löschen"), icon: <Delete16Regular />, onClick: () => remove(m) },
    ]);
  };
  const row = (m: Message, head: boolean, inThreadView: boolean) => {
    const mine = m.userId === me;
    return (
        <div key={m.id} id={inThreadView ? undefined : `meet-msg-${m.id}`} className={mergeClasses(s.row, mine && s.mine)} style={{ marginTop: head ? 10 : 0 }} onContextMenu={(e) => messageMenu(e, m)}>
          {!mine &&
            (head ? (
              <button className={s.personBtn} onClick={() => authorEmail(m) && p.onPerson(authorEmail(m)!)} aria-label={m.author}>
                <PersonHover email={authorEmail(m)} name={m.author}>
                  <PersonAvatar email={authorEmail(m)} name={m.author} size={32} />
                </PersonHover>
              </button>
            ) : (
              <span style={{ width: 32, flexShrink: 0 }} />
            ))}
          <div className={mergeClasses(s.bubble, mine && s.bubbleMine)}>
            {head && (
              <div className={s.meta}>
                {!mine && (
                  <button className={mergeClasses(s.personBtn, s.personName)} onClick={() => authorEmail(m) && p.onPerson(authorEmail(m)!)}>
                    {m.author}
                  </button>
                )}
                <span>{time(m.created)}</span>
                {m.edited > 0 && !m.deleted && <span>{tl("bearbeitet")}</span>}
              </div>
            )}
            {m.reply && !inThreadView && (
              <div className={s.quote} onClick={() => document.getElementById(`meet-msg-${m.reply!.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                <b>{m.reply.author}</b> {m.reply.deleted ? tl("Nachricht gelöscht") : m.reply.text || (m.reply.file ? tl("Datei") : "")}
              </div>
            )}
            {m.deleted ? (
              <span className={s.deleted}>{tl("Diese Nachricht wurde gelöscht.")}</span>
            ) : (
              <>
                {m.poll ? (
                  <PollCard
                    poll={m.poll}
                    names={(u) => chat.members.find((x) => x.userId === u)?.name ?? ""}
                    canEnd={mine}
                    onVote={(choices) => void api.vote(m.id, choices).then(p.onChanged, p.report)}
                    onEnd={() => void api.endPoll(m.id).then(p.onChanged, p.report)}
                  />
                ) : (
                  m.body && <RichText text={m.body} mentionOf={mentionOf} />
                )}
                {m.file &&
                  (m.file.contentType.startsWith("image/") && !m.file.contentType.includes("svg") ? (
                    <Picture api={api} file={m.file} onOpen={p.onPicture} />
                  ) : (
                    <div className={s.fileCard}>
                      <FileIcon name={m.file.name} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <Text block truncate wrap={false}>
                          {m.file.name}
                        </Text>
                        <Text size={200} className={s.muted}>
                          {formatSize(m.file.size)}
                        </Text>
                      </span>
                      {isTauri && (
                        <Tooltip content={tl("Speichern unter …")} relationship="label">
                          <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} onClick={() => void saveFile(m.file!)} />
                        </Tooltip>
                      )}
                    </div>
                  ))}
              </>
            )}
            {!!m.reactions?.length && (
              <div className={s.reactions}>
                {m.reactions.map((r) => (
                  <Tooltip
                    key={r.emoji}
                    relationship="label"
                    content={
                      r.users
                        .map((u) => chat.members.find((x) => x.userId === u)?.name ?? "")
                        .filter(Boolean)
                        .join(", ") || r.emoji
                    }
                  >
                    <button className={mergeClasses(s.reaction, r.users.includes(me) && s.reactionMine)} onClick={() => void api.react(m.id, r.emoji).then(p.onChanged, p.report)}>
                      {r.emoji} {r.users.length}
                    </button>
                  </Tooltip>
                ))}
              </div>
            )}
            {!inThreadView && threads.has(m.id) && (
              <button className={s.threadButton} onClick={() => openThread(m.id)}>
                💬 {threads.get(m.id)!.length === 1 ? tl("1 Antwort") : tl("{0} Antworten", threads.get(m.id)!.length)} · {time(threads.get(m.id)!.slice(-1)[0].created)}
              </button>
            )}
          </div>
          {!m.deleted && (
            <div className={mergeClasses(s.actions, "meet-actions")}>
              {!ext && (
                <Popover positioning="above" withArrow>
                  <PopoverTrigger disableButtonEnhancement>
                    <Button size="small" appearance="subtle" icon={<Emoji16Regular />} aria-label={tl("Reagieren")} />
                  </PopoverTrigger>
                  <PopoverSurface style={{ padding: 4, display: "flex", gap: 2 }}>
                    {REACTIONS.map((e) => (
                      <Button key={e} size="small" appearance="subtle" onClick={() => void api.react(m.id, e).then(p.onChanged, p.report)}>
                        {e}
                      </Button>
                    ))}
                  </PopoverSurface>
                </Popover>
              )}
              <Tooltip content={tl("Antworten")} relationship="label">
                <Button size="small" appearance="subtle" icon={<ArrowReply16Regular />} onClick={() => replyTo(m)} />
              </Tooltip>
              {mine && !m.poll && mayChange(p.rules, "edit", m) && (
                <Tooltip content={tl("Bearbeiten")} relationship="label">
                  <Button size="small" appearance="subtle" icon={<Edit16Regular />} onClick={() => startEdit(m)} />
                </Tooltip>
              )}
              {mine && mayChange(p.rules, "delete", m) && (
                <Tooltip content={tl("Löschen")} relationship="label">
                  <Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={() => remove(m)} />
                </Tooltip>
              )}
            </div>
          )}
        </div>
    );
  };

  let prev: Message | null = null;
  const items: ReactNode[] = [];
  const q = (find ?? "").trim().toLowerCase();
  for (const m of p.messages) {
    if (inThread(m)) continue;
    if (q && !`${m.body} ${m.file?.name ?? ""} ${m.author}`.toLowerCase().includes(q)) continue;
    if (!prev || dayOf(prev.created) !== dayOf(m.created))
      items.push(
        <div key={`d${m.id}`} className={s.day}>
          {dayLabel(m.created)}
        </div>,
      );
    const head = !prev || prev.userId !== m.userId || m.created - prev.created > 300 || dayOf(prev.created) !== dayOf(m.created);
    prev = m;
    items.push(row(m, head, false));
    if (myLast && m.id === myLast.id && seen.length > 0)
      items.push(
        <div key="seen" className={s.seen}>
          {chat.kind === "direct" ? tl("Gesehen") : tl("Gesehen von {0}", seen.length)}
        </div>,
      );
  }

  const others = chat.members.filter((m) => m.userId !== me);
  const subtitle = ext ? `${ext.address} · ${tl("Aus einer anderen Organisation ({0})", ext.domain)}` : chat.kind === "channel" ? (chat.site ? tl("Kanal in {0}", chat.site.name) : tl("Kanal")) : chat.kind === "meeting" ? `${tl("Besprechungschat")} · ${tl("{0} Personen", chat.members.length)}` : chat.kind === "group" ? tl("{0} Personen", chat.members.length) : [presenceLabel(p.presence[others[0]?.userId ?? 0], p.presenceDetails[others[0]?.userId ?? 0]), others[0]?.email ?? ""].filter(Boolean).join(" · ");
  return (
    <section className={s.pane} aria-label={title}>
      <div className={s.paneHead}>
        {ext ? (
          <PersonAvatar email={ext.address} name={title} size={36} />
        ) : chat.kind === "direct" && others[0] ? (
          <button className={s.personBtn} onClick={() => p.onPerson(others[0].email)} aria-label={title}>
            <PersonHover email={others[0].email} name={title}>
              <PersonAvatar email={others[0].email} name={title} size={36} badge={presenceBadge(p.presence[others[0].userId])} />
            </PersonHover>
          </button>
        ) : (
          <Avatar name={chat.kind === "meeting" ? undefined : title} aria-label={title} size={36} color={chat.kind === "meeting" ? "brand" : "colorful"} icon={chat.kind === "meeting" ? <Calendar20Regular /> : undefined} shape={chat.kind === "direct" ? "circular" : "square"} />
        )}
        <span className={mergeClasses(s.paneTitle, s.headName)}>
          {ext ? (
            <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <Text weight="semibold" size={400} truncate wrap={false}>
                {title}
              </Text>
              <Tooltip content={tl("Diese Person gehört zu einer anderen Organisation.")} relationship="description">
                <Badge appearance="tint" color="informative" size="small">
                  {tl("Extern")}
                </Badge>
              </Tooltip>
            </span>
          ) : chat.kind === "direct" && others[0] ? (
            <button className={mergeClasses(s.personBtn, s.personName)} onClick={() => p.onPerson(others[0].email)}>
              <Text weight="semibold" size={400} truncate wrap={false}>
                {title}
              </Text>
            </button>
          ) : (
            <Text weight="semibold" size={400} truncate wrap={false}>
              {chat.kind === "channel" ? `# ${title}` : title}
            </Text>
          )}
          <Text size={200} className={s.muted} truncate wrap={false}>
            {subtitle}
          </Text>
        </span>
        <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)} className={s.headTabs}>
          <Tab value="chat">{tl("Chat")}</Tab>
          {!ext && <Tab value="files">{tl("Dateien")}</Tab>}
          {!ext && <Tab value="photos">{tl("Fotos")}</Tab>}
        </TabList>
        <span style={{ flex: 1 }} />
        {chat.meeting && (
          <Button appearance="primary" size="small" icon={<Video20Regular />} disabled={p.inCall} onClick={() => p.onRoom(chat.meeting!.url)}>
            {tl("Teilnehmen")}
          </Button>
        )}
        {!ext && !chat.meeting && (
          <>
            <Tooltip content={tl("Videoanruf")} relationship="label">
              <Button appearance="subtle" icon={<Video20Regular />} disabled={p.inCall} onClick={() => p.onCall(true)} />
            </Tooltip>
            <Tooltip content={tl("Anruf")} relationship="label">
              <Button appearance="subtle" icon={<Call20Regular />} disabled={p.inCall} onClick={() => p.onCall(false)} />
            </Tooltip>
          </>
        )}
        {!ext && chat.kind !== "channel" && (
          <Tooltip content={tl("Personen hinzufügen")} relationship="label">
            <Button appearance="subtle" icon={<PersonAdd20Regular />} onClick={() => setAdd("")} />
          </Tooltip>
        )}
        <span className={s.headSep} />
        <Tooltip content={tl("In diesem Chat suchen")} relationship="label">
          <Button appearance={find !== null ? "secondary" : "subtle"} icon={<Search20Regular />} onClick={() => (setTab("chat"), setFind(find === null ? "" : null))} />
        </Tooltip>
        <Tooltip content={tl("Weitere Optionen")} relationship="label">
          <Button
            appearance="subtle"
            icon={<MoreHorizontal20Regular />}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openContextMenu(
                { clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} },
                [
                  chat.kind === "group" && { label: tl("Umbenennen"), icon: <Rename16Regular />, onClick: () => setRename(chat.name) },
                  chat.meeting && { label: tl("Besprechungslink kopieren"), icon: <Link16Regular />, onClick: () => copy(chat.meeting!.url) },
                  ...p.menu.filter((x) => !(x && x !== "divider" && x.label === tl("Öffnen"))),
                ],
              );
            }}
          />
        </Tooltip>
      </div>
      {ext && !(extHidden && ext.state === "accepted") && (
        <div className={s.extBar}>
          <Info16Regular />
          <span style={{ flex: 1 }}>
            {ext.state === "pending_in"
              ? tl("{0} ({1}) aus einer anderen Organisation möchte mit Ihnen chatten. Wenn Sie antworten, nehmen Sie die Anfrage an.", ext.name || ext.address, ext.domain)
              : ext.state === "pending_out"
                ? tl("Kontaktanfrage gesendet. {0} sieht Ihre Nachrichten, sobald die Anfrage angenommen ist.", ext.name || ext.address)
                : ext.state === "declined"
                  ? tl("{0} hat die Kontaktanfrage abgelehnt oder nimmt keine Nachrichten an.", ext.name || ext.address)
                  : ext.state === "blocked"
                    ? tl("Sie haben {0} blockiert.", ext.address)
                    : tl("Externer Chat: nur Textnachrichten, keine Anrufe oder Dateien.")}
          </span>
          {ext.state === "pending_in" && (
            <>
              <Button size="small" appearance="primary" onClick={() => contact("accept")}>
                {tl("Annehmen")}
              </Button>
              <Button size="small" onClick={() => contact("block")}>
                {tl("Blockieren")}
              </Button>
            </>
          )}
          {ext.state === "accepted" && (
            <Button size="small" appearance="subtle" onClick={() => contact("block")}>
              {tl("Blockieren")}
            </Button>
          )}
          {ext.state === "blocked" && (
            <Button size="small" onClick={() => contact("unblock")}>
              {tl("Freigeben")}
            </Button>
          )}
          {ext.state === "accepted" && (
            <Button
              size="small"
              appearance="subtle"
              icon={<Dismiss16Regular />}
              aria-label={tl("Schließen")}
              onClick={() => (localStorage.setItem(`ondura.extNote.${chat.id}`, "1"), setExtHidden(true))}
            />
          )}
        </div>
      )}
      {find !== null && tab === "chat" && (
        <div className={s.findBar}>
          <Input
            autoFocus
            size="small"
            contentBefore={<Search16Regular />}
            value={find}
            placeholder={tl("In diesem Chat suchen")}
            style={{ flex: 1 }}
            onChange={(_, d) => setFind(d.value)}
            onKeyDown={(e) => e.key === "Escape" && setFind(null)}
          />
          {q && <Text size={200} className={s.muted}>{tl("{0} Treffer", items.filter((x) => (x as { key?: string })?.key && !String((x as { key?: string }).key).startsWith("d") && (x as { key?: string }).key !== "seen").length)}</Text>}
          <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Schließen")} onClick={() => setFind(null)} />
        </div>
      )}
      {p.activeCall && !p.inCall && p.activeCall.members.length > 0 && (
        <div className={s.callBanner}>
          <Badge appearance="filled" color="success" size="small" />
          <span style={{ flex: 1 }}>{tl("Ein Anruf läuft: {0}", p.activeCall.members.map((m) => m.name).join(", "))}</span>
          <Button size="small" appearance="primary" onClick={p.onJoin}>
            {tl("Teilnehmen")}
          </Button>
        </div>
      )}
      {tab !== "chat" ? (
        <ChatFilesTab api={api} chat={chat.id} pictures={tab === "photos"} onPicture={p.onPicture} onSave={(f) => void saveFile(f)} report={p.report} />
      ) : (
      <>
      <div
        className={s.messages}
        style={thread !== null ? { paddingRight: 404 } : undefined}
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {p.more && (
          <Button appearance="subtle" size="small" style={{ alignSelf: "center" }} onClick={() => ((stick.current = false), void p.onOlder().catch(p.report))}>
            {tl("Ältere Nachrichten")}
          </Button>
        )}
        {items}
      </div>
      <div className={s.typing}>{p.typing.length > 0 && (p.typing.length === 1 ? tl("{0} schreibt …", p.typing[0]) : tl("{0} schreiben …", p.typing.join(", ")))}</div>
      <div className={s.composer}>
        {(reply || editing) && (
          <div className={s.replyBar}>
            <span style={{ flex: 1, minWidth: 0 }} className={s.ellipsis}>
              {editing ? tl("Nachricht bearbeiten") : tl("Antwort an {0}: {1}", reply!.author, reply!.body || reply!.file?.name || "")}
            </span>
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Abbrechen")} onClick={() => (setReply(null), editing && setText(""), setEditing(null))} />
          </div>
        )}
        <div className={s.composeBox}>
          <input
            ref={fileInput}
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void sendFile(f);
            }}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void sendFile(f);
            }}
          />
          <textarea
            ref={input}
            value={text}
            rows={Math.min(6, Math.max(1, text.split("\n").length))}
            className={s.composeText}
            placeholder={tl("Nachricht eingeben")}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              const now = Date.now();
              if (v && now - lastTyping.current > 3000) {
                lastTyping.current = now;
                void api.typing(chat.id).catch(() => {});
              }
            }}
            onPaste={(e) => {
              const f = [...e.clipboardData.files][0];
              if (f && !ext && p.rules.allowFiles !== false) {
                e.preventDefault();
                void sendFile(f);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              } else if (e.key === "Escape" && (reply || editing)) {
                setReply(null);
                if (editing) setText("");
                setEditing(null);
              }
            }}
          />
          <EmojiButton onPick={insert} />
          {!ext && p.rules.allowFiles !== false && (
            <>
              <Tooltip content={tl("Datei senden (bis {0} MB)", p.rules.maxFileMb || 25)} relationship="label">
                <Button appearance="subtle" icon={<Attach20Regular />} disabled={sending || !!editing} onClick={() => fileInput.current?.click()} />
              </Tooltip>
              <Tooltip content={tl("Bild senden")} relationship="label">
                <Button appearance="subtle" icon={<Image20Regular />} disabled={sending || !!editing} onClick={() => imageInput.current?.click()} />
              </Tooltip>
              <GifButton
                api={api}
                chat={chat.id}
                disabled={sending || !!editing}
                takeText={() => {
                  const t = text.trim();
                  setText("");
                  return t;
                }}
                sendFile={(f) => void sendFile(f)}
                onSent={() => ((stick.current = true), p.onChanged())}
                report={p.report}
              />
            </>
          )}
          {!ext && (
            <Menu positioning="above-end">
              <MenuTrigger disableButtonEnhancement>
                <Tooltip content={tl("Aktionen und Apps")} relationship="label">
                  <Button appearance="subtle" icon={<Add20Regular />} disabled={sending || !!editing} />
                </Tooltip>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {p.rules.allowPolls !== false && (
                    <MenuItem icon={<Poll20Regular />} onClick={() => setPollOpen(true)}>
                      {tl("Umfrage")}
                    </MenuItem>
                  )}
                  {p.rules.allowFiles !== false && (
                    <MenuItem icon={<Attach20Regular />} onClick={() => fileInput.current?.click()}>
                      {tl("Datei anhängen")}
                    </MenuItem>
                  )}
                  <MenuItem icon={<Video20Regular />} disabled={p.inCall} onClick={() => (chat.meeting ? p.onRoom(chat.meeting.url) : p.onCall(true))}>
                    {tl("Jetzt besprechen")}
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          )}
          <span className={s.headSep} />
          <Tooltip content={tl("Senden")} relationship="label">
            <Button appearance="subtle" icon={sending ? <Spinner size="extra-tiny" /> : <Send20Filled />} disabled={!text.trim() || sending} onClick={() => void send()} />
          </Tooltip>
        </div>
      </div>
      </>
      )}
      {thread !== null && byId.has(thread) && (
        <aside className={s.thread} aria-label={tl("Unterhaltung")}>
          <div className={s.threadHead}>
            <Text weight="semibold" style={{ flex: 1 }}>
              {tl("Unterhaltung")}
            </Text>
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Schließen")} onClick={() => setThread(null)} />
          </div>
          <div className={s.messages} style={{ padding: "12px" }}>
            {[byId.get(thread)!, ...(threads.get(thread) ?? [])].map((m, i, all) => row(m, i === 0 || all[i - 1].userId !== m.userId || m.created - all[i - 1].created > 300, true))}
          </div>
          <div className={s.composer}>
            <div className={s.composeBox}>
              <Textarea
                ref={threadInput}
                value={threadText}
                resize="none"
                appearance="filled-lighter"
                style={{ flex: 1, minHeight: 36, maxHeight: 160 }}
                textarea={{ style: { maxHeight: 150 } }}
                placeholder={tl("In der Unterhaltung antworten")}
                onChange={(_, d) => setThreadText(d.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void sendInThread();
                  } else if (e.key === "Escape") setThread(null);
                }}
              />
              <Tooltip content={tl("Senden")} relationship="label">
                <Button appearance="subtle" icon={<Send20Filled />} disabled={!threadText.trim() || sending} onClick={() => void sendInThread()} />
              </Tooltip>
            </div>
          </div>
        </aside>
      )}
      <PollDialog
        open={pollOpen}
        onClose={() => setPollOpen(false)}
        onCreate={(poll) => {
          setPollOpen(false);
          stick.current = true;
          void api.poll(chat.id, poll).then(p.onChanged, p.report);
        }}
      />
      <Dialog open={rename !== null} onOpenChange={(_, d) => !d.open && setRename(null)}>
        <DialogSurface style={{ maxWidth: 420 }}>
          <DialogBody>
            <DialogTitle>{tl("Unterhaltung umbenennen")}</DialogTitle>
            <DialogContent>
              <Input value={rename ?? ""} onChange={(_, d) => setRename(d.value)} style={{ width: "100%" }} autoFocus />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setRename(null)}>{tl("Abbrechen")}</Button>
              <Button appearance="primary" onClick={() => void api.rename(chat.id, (rename ?? "").trim()).then(() => (setRename(null), p.onChanged()), p.report)}>
                {tl("Speichern")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={add !== null} onOpenChange={(_, d) => !d.open && setAdd(null)}>
        <DialogSurface style={{ maxWidth: 420 }}>
          <DialogBody>
            <DialogTitle>{tl("Personen hinzufügen")}</DialogTitle>
            <DialogContent>
              <Field label={tl("E-Mail-Adresse")} hint={chat.kind === "direct" ? tl("Dafür wird ein neuer Gruppenchat begonnen.") : tl("Neue Personen sehen die Nachrichten ab jetzt.")}>
                <RecipientInput value={add ?? ""} onChange={setAdd} suggest={(q) => suggestOnduraPeople(p.api.key, q)} minChars={1} appearance="outline" autoFocus placeholder={tl("Name oder Adresse")} />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setAdd(null)}>{tl("Abbrechen")}</Button>
              <Button
                appearance="primary"
                disabled={!add?.includes("@")}
                onClick={async () => {
                  try {
                    const emails = addressesIn(add ?? "");
                    if (chat.kind === "direct") {
                      setAdd(null);
                      await p.onGroup([...others.map((m) => m.email), ...emails]);
                      return;
                    }
                    for (const e of emails) await api.addMember(chat.id, e);
                    setAdd(null);
                    p.onChanged();
                  } catch (e) {
                    p.report(e);
                  }
                }}
              >
                {tl("Hinzufügen")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </section>
  );
}

function NewChatDialog({ peopleKey, open, onClose, onCreate }: { peopleKey: string; open: boolean; onClose: () => void; onCreate: (emails: string[], name: string) => Promise<void> }) {
  const suggest = useCallback((q: string) => suggestOnduraPeople(peopleKey, q), [peopleKey]);
  const [who, setWho] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) (setWho(""), setName(""), setError(null));
  }, [open]);
  const emails = addressesIn(who);
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await onCreate(emails, name.trim());
              onClose();
            } catch (x) {
              setError(errorMessage(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogBody>
            <DialogTitle>{tl("Neue Unterhaltung")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Field label={tl("Mit")} hint={tl("Eine oder mehrere E-Mail-Adressen von Personen Ihres Ondura Servers.")} required>
                <RecipientInput value={who} onChange={setWho} suggest={suggest} minChars={1} appearance="outline" autoFocus placeholder={tl("Name oder Adresse")} />
              </Field>
              {emails.length > 1 && (
                <Field label={tl("Name der Gruppe (optional)")}>
                  <Input value={name} onChange={(_, d) => setName(d.value)} />
                </Field>
              )}
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose} disabled={busy}>
                {tl("Abbrechen")}
              </Button>
              <Button appearance="primary" type="submit" disabled={busy || emails.length === 0}>
                {busy ? <Spinner size="tiny" /> : tl("Beginnen")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

function JoinMeetingDialog({ open, onClose, onJoin }: { open: boolean; onClose: () => void; onJoin: (link: string, video: boolean) => Promise<void> }) {
  const [link, setLink] = useState("");
  const [video, setVideo] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) (setLink(""), setError(null));
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await onJoin(link, video);
              onClose();
            } catch (x) {
              setError(errorMessage(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogBody>
            <DialogTitle>{tl("Besprechung beitreten")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Field label={tl("Besprechungslink")} required>
                <Input value={link} onChange={(_, d) => setLink(d.value)} autoFocus placeholder="https://mail.example.com/meet/join/…" />
              </Field>
              <Checkbox checked={video} onChange={(_, d) => setVideo(!!d.checked)} label={tl("Mit Kamera")} />
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose} disabled={busy}>
                {tl("Abbrechen")}
              </Button>
              <Button appearance="primary" type="submit" disabled={busy || !meetingToken(link)}>
                {busy ? <Spinner size="tiny" /> : tl("Beitreten")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
