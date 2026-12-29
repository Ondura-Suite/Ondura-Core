// Ondura Meet: chat, calls and meetings with the people of the Ondura
// Server, for the signed-in Ondura account. Conversations update right
// away (long polls of the server), calls ring in every open Ondura Meet
// window and on the person's other devices.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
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
  Comment16Regular,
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
  Prohibited16Regular,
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
  WindowNew16Regular,
  WindowNew20Regular,
  Image16Regular,
  People16Regular,
  CalendarClock16Regular,
  ChevronDown12Regular,
  ChevronDown16Regular,
  ChevronRight12Regular,
  Compose20Regular,
  Filter16Regular,
  Image20Regular,
  Add20Regular,
  Search16Regular,
  Info16Regular,
  Search20Regular,
  ArrowForward16Regular,
  CheckmarkCircle12Regular,
  Eye12Regular,
  AlertUrgent16Regular,
  Bookmark16Filled,
  Bookmark16Regular,
  Bookmark20Regular,
  EmojiAdd16Regular,
  Important16Regular,
  Mail16Regular,
  MoreHorizontal16Regular,
  Pin16Filled,
  TaskListSquareLtr16Regular,
  TextEditStyle20Regular,
} from "@fluentui/react-icons";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { MeetSearch, ProfileDialog } from "./people";
import { ChatStatusNote, PersonCardContext, PersonHover, PresencePicker, presenceBadge, presenceLabel, usePresence, type PersonCardHost, type Presence } from "./presence";
import { PersonAvatar } from "../mail/personPhoto";
import { splashDone } from "../../shell/splash";
import { PANE } from "../../shell/theme";
import { useNotify } from "../../shell/notify";
import { OnduraRequired, useOnduraAccount } from "../../shell/onduraRequired";
import { setWindowTitle } from "../../lib/office";
import { errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl, tlc } from "../../lib/i18n";
import { openContextMenu, writeClipboardText, type MenuEntry } from "../../shell/contextMenu";
import { JOIN_MEETING_KEY, OPEN_CHAT_KEY, onduraDownloadTo, type OnduraAccount } from "../../lib/ondura";
import { formatSize } from "../../lib/cloud";
import { chatTitle, mayChange, meetApi, meetingToken, REACTIONS, UNDO_DELETE_SECS, type MeetRules, type Call, type Chat, type ChatFile, type MeetApi, type Message, type Pin, type ScheduledMessage, type Saved, type Signal } from "./api";
import { chatMdEscape, chatMdHtml, chatMdPlain, chatMsgText } from "./chatfmt";
import { FormatBar, RichComposer, type RichHandle } from "./RichComposer";
import { pim, newTask } from "../../lib/pim";
import { PollCard, PollDialog } from "./polls";
import { askConfirm } from "../../shell/confirm";
import { WebinarsDialog } from "./webinar";
import { CallSession } from "./call";
import { callSound } from "./sounds";
import { CallView } from "./CallView";
import { installDemo } from "./demo";
import { ChatFilesTab, EmojiButton, GifButton, JoinIdDialog, MeetCalendar, MeetRail, NewMeetingDialog, useBlobUrl, type MeetSection } from "./layout";
import { KeysDialog, loadMeetPrefs, meetLocal, meetPrefs, MeetSettings, useMeetLocal } from "./settings";
import { MeetActivity, MeetCalls, useMeetActivity } from "./activity";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";
import { FileIcon } from "../../shell/fileIcon";
import { MeetingNotes } from "./notes";
import { SiteLogo } from "../sites/ui";
import { CHANNEL_TAB_KEY, ChannelFilesTab, TeamsPane, teamsUnread } from "./teams";
import { ChatAvatar, firstLink, LinkPreviewCard, PeopleDialog, pickPicture, ScheduleDialog, ScheduledStrip } from "./chatmanage";
import { useUpdateBusy } from "../../lib/updateBusy";
import { table } from "../../lib/table";

/** One colour for all four borders (Griffel takes no borderColor shorthand). */
const bc = (c: string) => ({ borderTopColor: c, borderRightColor: c, borderBottomColor: c, borderLeftColor: c });

const useStyles = makeStyles({
  // A name or picture that opens the person's profile.
  personBtn: { background: "none", border: "none", padding: 0, margin: 0, font: "inherit", color: "inherit", cursor: "pointer", textAlign: "left", flexShrink: 0, borderRadius: "50%" },
  personName: { borderRadius: 0, fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1, ":hover": { textDecorationLine: "underline", color: tokens.colorBrandForeground1 } },
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground2 },
  main: { flex: 1, display: "flex", minHeight: 0, gap: "8px", padding: "0 8px 8px 0" },
  list: { ...PANE, width: "320px", flexShrink: 0, display: "flex", flexDirection: "column" },
  listHead: { display: "flex", alignItems: "center", gap: "4px", padding: "14px 12px 8px 16px" },
  listTitle: { flex: 1, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold },
  search: { margin: "0 12px 8px" },
  scroll: { flex: 1, overflowY: "auto" },
  section: { padding: "10px 16px 4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightSemibold },
  sectionHead: { display: "flex", alignItems: "center", gap: "6px", width: "100%", border: "none", background: "transparent", color: tokens.colorNeutralForeground2, fontFamily: "inherit", fontSize: tokens.fontSizeBase300, padding: "8px 12px 4px", cursor: "pointer", textAlign: "left" },
  chips: { display: "flex", alignItems: "center", gap: "6px", padding: "0 8px 6px 14px", flexWrap: "nowrap", overflow: "hidden" },
  chip: { display: "inline-flex", alignItems: "center", gap: "4px", border: `1px solid ${tokens.colorNeutralStroke1}`, background: "transparent", color: tokens.colorNeutralForeground1, borderRadius: "999px", padding: "2px 10px", fontFamily: "inherit", fontSize: tokens.fontSizeBase200, cursor: "pointer", ":hover": bc(tokens.colorBrandStroke1), transitionProperty: "background-color, border-color, color", transitionDuration: tokens.durationFaster },
  chipOn: { backgroundColor: tokens.colorBrandBackground, ...bc(tokens.colorBrandBackground), color: tokens.colorNeutralForegroundOnBrand, ":hover": bc(tokens.colorBrandBackground) },
  meeting: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px 6px 16px" },
  item: {
    display: "flex",
    gap: "10px",
    alignItems: "center",
    position: "relative",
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
  // The pane behind the open conversation glides there (shell/motion.ts).
  active: { ":hover": { backgroundColor: "transparent" }, "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorSubtleBackgroundSelected } },
  itemText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  itemTop: { display: "flex", gap: "6px", alignItems: "baseline" },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  unread: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1 },
  pane: { ...PANE, flex: 1, display: "flex", flexDirection: "column", minWidth: 0, position: "relative" },
  threadButton: { marginTop: "4px", border: "none", background: "none", color: tokens.colorBrandForeground1, fontSize: tokens.fontSizeBase200, cursor: "pointer", padding: "2px 4px", borderRadius: "6px", fontFamily: "inherit", ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  thread: { position: "absolute", top: 0, right: 0, bottom: 0, width: "380px", maxWidth: "100%", display: "flex", flexDirection: "column", borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1, backdropFilter: "blur(30px) saturate(1.2)", boxShadow: tokens.shadow16, zIndex: 10 },
  threadHead: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  paneHead: { display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  paneTitle: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  messages: { position: "relative", flex: 1, overflowY: "auto", padding: "12px 24px", display: "flex", flexDirection: "column", gap: "2px" },
  day: { alignSelf: "center", margin: "12px 0 6px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  row: { display: "flex", gap: "10px", alignItems: "flex-start", maxWidth: "760px", position: "relative", ":hover .meet-actions": { opacity: 1, pointerEvents: "auto" } },
  mine: { alignSelf: "flex-end", flexDirection: "row-reverse" },
  // Channel posts as cards (Teams), with the newest replies under them.
  post: { marginTop: "14px", maxWidth: "920px", width: "100%", boxSizing: "border-box", flexShrink: 0, backgroundColor: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow2 },
  cardRow: { maxWidth: "none", padding: "12px 14px 6px" },
  replyRow: { padding: "6px 14px 2px 22px" },
  bubbleFlat: { flex: 1, backgroundColor: "transparent", boxShadow: "none", padding: "0", borderRadius: 0 },
  postReplies: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground2, padding: "2px 0 6px" },
  postMore: { display: "flex", alignItems: "center", gap: "6px", width: "100%", border: "none", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, background: "none", color: tokens.colorBrandForeground1, fontFamily: "inherit", fontSize: tokens.fontSizeBase200, cursor: "pointer", padding: "6px 14px 6px 56px", textAlign: "left", ":hover": { textDecoration: "underline" } },
  postReply: { display: "flex", alignItems: "center", gap: "6px", width: "100%", border: "none", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, background: "none", color: tokens.colorNeutralForeground2, fontFamily: "inherit", fontSize: tokens.fontSizeBase200, cursor: "pointer", padding: "7px 14px", textAlign: "left", borderRadius: `0 0 ${tokens.borderRadiusLarge} ${tokens.borderRadiusLarge}`, ":hover": { color: tokens.colorBrandForeground1, backgroundColor: tokens.colorNeutralBackground1Hover } },
  bubble: { position: "relative", padding: "8px 12px", borderRadius: "10px", backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow2, minWidth: 0, maxWidth: "100%", wordBreak: "break-word" },
  bubbleMine: { backgroundColor: tokens.colorBrandBackground2 },
  bubbleCompact: { padding: "3px 10px" },
  meta: { display: "flex", gap: "8px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginBottom: "2px" },
  text: { whiteSpace: "pre-wrap", lineHeight: "1.45" },
  rich: {
    lineHeight: "1.45",
    overflowWrap: "anywhere",
    "& p": { margin: 0 },
    "& p + p": { marginTop: "6px" },
    "& h3, & h4, & h5": { margin: "4px 0 2px" },
    "& ul, & ol": { margin: "2px 0", paddingLeft: "22px" },
    "& blockquote": { margin: "4px 0", padding: "0 10px", borderLeft: `3px solid ${tokens.colorNeutralStroke1}`, color: tokens.colorNeutralForeground2 },
    "& code": { fontFamily: tokens.fontFamilyMonospace, fontSize: "0.92em", backgroundColor: tokens.colorNeutralBackground3, borderRadius: "3px", padding: "0 3px" },
    "& pre": { margin: "4px 0", padding: "8px 10px", borderRadius: "6px", backgroundColor: tokens.colorNeutralBackground3, overflowX: "auto" },
    "& pre code": { backgroundColor: "transparent", padding: 0 },
    "& hr": { border: "none", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: "6px 0" },
    "& a": { color: tokens.colorBrandForegroundLink },
    "& .chatat": { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold, cursor: "pointer" },
    "& .chatat.me": { backgroundColor: tokens.colorPaletteYellowBackground2, color: tokens.colorNeutralForeground1, borderRadius: "3px", padding: "0 2px" },
  },
  importance: { display: "flex", alignItems: "center", gap: "4px", fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightBold, letterSpacing: "0.04em", marginBottom: "2px" },
  important: { color: tokens.colorPaletteDarkOrangeForeground1 },
  urgent: { color: tokens.colorPaletteRedForeground1 },
  bubbleImportant: { boxShadow: `inset 3px 0 0 ${tokens.colorPaletteDarkOrangeBorderActive}, ${tokens.shadow2}` },
  bubbleUrgent: { boxShadow: `inset 3px 0 0 ${tokens.colorPaletteRedBorderActive}, ${tokens.shadow2}` },
  forward: { borderLeft: `3px solid ${tokens.colorNeutralStroke1}`, padding: "2px 10px", margin: "2px 0 4px", fontSize: tokens.fontSizeBase300 },
  forwardHead: { display: "flex", alignItems: "center", gap: "4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginBottom: "2px" },
  undo: { border: "none", background: "none", padding: 0, marginLeft: "6px", color: tokens.colorBrandForegroundLink, cursor: "pointer", font: "inherit", ":hover": { textDecorationLine: "underline" } },
  status: { display: "inline-flex", alignItems: "center", gap: "2px", color: tokens.colorNeutralForeground3 },
  pins: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1, fontSize: tokens.fontSizeBase200, cursor: "pointer" },
  pinBars: { display: "flex", flexDirection: "column", gap: "2px", alignSelf: "stretch", justifyContent: "center" },
  pinBar: { width: "3px", flex: 1, maxHeight: "14px", borderRadius: "2px", backgroundColor: tokens.colorNeutralStroke1 },
  pinBarOn: { backgroundColor: tokens.colorBrandBackground },
  composeWrap: { borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke1}`, backgroundColor: tokens.colorNeutralBackground1, ":focus-within": { borderBottomColor: tokens.colorBrandStroke1 } },
  composeLine: { display: "flex", alignItems: "flex-end", gap: "2px", padding: "4px 6px" },
  composeImp: { display: "flex", alignItems: "center", gap: "6px", padding: "4px 10px 0", fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold },
  saved: { flex: 1, overflowY: "auto", padding: "8px 16px" },
  savedRow: { display: "flex", gap: "10px", alignItems: "flex-start", padding: "10px 8px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover } },
  fwdList: { maxHeight: "220px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "2px", marginTop: "6px" },
  fwdRow: { display: "flex", alignItems: "center", gap: "8px", padding: "4px 6px", borderRadius: tokens.borderRadiusMedium },
  mention: { backgroundColor: tokens.colorPaletteYellowBackground2, borderRadius: "3px", padding: "0 2px" },
  deleted: { fontStyle: "italic", color: tokens.colorNeutralForeground3 },
  quote: { borderLeft: `3px solid ${tokens.colorBrandStroke1}`, padding: "2px 8px", marginBottom: "4px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, cursor: "pointer", backgroundColor: tokens.colorNeutralBackground3, borderRadius: "4px" },
  picture: { display: "block", maxWidth: "320px", maxHeight: "240px", borderRadius: "6px", marginTop: "4px", cursor: "zoom-in" },
  fileCard: { display: "flex", alignItems: "center", gap: "8px", marginTop: "4px", padding: "6px 8px", borderRadius: "6px", border: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1 },
  reactions: { display: "flex", gap: "4px", marginTop: "4px", flexWrap: "wrap" },
  reaction: { border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: "10px", padding: "0 6px", backgroundColor: tokens.colorNeutralBackground1, cursor: "pointer", fontSize: tokens.fontSizeBase200, fontFamily: "inherit" },
  reactionMine: { border: `1px solid ${tokens.colorBrandStroke1}`, backgroundColor: tokens.colorBrandBackground2 },
  actions: {
    opacity: 0,
    pointerEvents: "none",
    transition: "opacity 0.1s",
    position: "absolute",
    top: "-14px",
    right: "8px",
    zIndex: 2,
    display: "flex",
    alignItems: "center",
    gap: "0",
    padding: "2px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow8,
    ":focus-within": { opacity: 1, pointerEvents: "auto" },
  },
  // Others' messages: the bar starts at the bubble's left edge and runs to the right (not over the picture).
  actionsOther: { right: "auto", left: "8px" },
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
type ChatFilter = "unread" | "meeting" | "direct" | "group" | "muted";
/** A call ringing here; `room`/`title` when rung into a meeting or a call outside one's conversations. */
type Ringing = { call: number; chat: number; name: string; video: boolean; room?: string; title?: string; email?: string };
const CHAT_FILTERS: Record<ChatFilter, () => string> = {
  unread: () => tl("Ungelesen"),
  meeting: () => tl("Besprechungschats"),
  direct: () => tl("Einzelchats"),
  group: () => tl("Gruppenchats"),
  muted: () => tl("Stummgeschaltet"),
};

/** The unsent text of a conversation (formatted text), kept on this computer. */
export function chatDraft(id: number): string {
  try {
    return localStorage.getItem(`ondura.meetDraft.${id}`) ?? "";
  } catch {
    return "";
  }
}
function setChatDraft(id: number, md: string) {
  try {
    if (md.trim()) localStorage.setItem(`ondura.meetDraft.${id}`, md);
    else localStorage.removeItem(`ondura.meetDraft.${id}`);
  } catch {
    /* storage unavailable */
  }
}
/** Names of the quick reactions (their tooltips). */
const REACTION_NAMES: Record<string, () => string> = table({
  "👍": () => tl("Gefällt mir"),
  "❤️": () => tl("Herz"),
  "😂": () => tl("Lachen"),
  "😮": () => tl("Überrascht"),
  "😢": () => tl("Traurig"),
  "🙏": () => tl("Danke"),
});
const reactionName = (e: string) => REACTION_NAMES[e]?.() ?? e;
/** Who reacted that way. */
function reactionTip(r: { emoji: string; users: number[] }, chat: Pick<Chat, "members">): string {
  const names = r.users.map((u) => chat.members.find((x) => x.userId === u)?.name).filter(Boolean);
  return names.length ? `${reactionName(r.emoji)}: ${names.join(", ")}` : r.emoji;
}
/** More reactions in a message's menu. */
const MORE_REACTIONS = ["👏", "🎉", "🔥", "✅", "👀", "💯", "😍", "🤔"];

const time = (unix: number) => new Date(unix * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
/** When a channel post was written: the time today, else date and time. */
const postWhen = (unix: number) => (new Date(unix * 1000).toDateString() === new Date().toDateString() ? time(unix) : new Date(unix * 1000).toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }));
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

/** A picture sent in a conversation: its small version, the picture itself opens on a click. */
function Picture({ api, file, onOpen }: { api: MeetApi; file: ChatFile; onOpen: (file: ChatFile) => void }) {
  const s = useStyles();
  const url = useBlobUrl(() => api.thumb(file), `t${file.id}`);
  return url ? <img src={url} alt={file.name} className={s.picture} onClick={() => onOpen(file)} /> : <Spinner size="tiny" />;
}

/** A picture on its own: the small version until the picture itself is there. */
function PictureViewer({ api, file, onClose }: { api: MeetApi; file: ChatFile; onClose: () => void }) {
  const small = useBlobUrl(() => api.thumb(file), `t${file.id}`);
  const full = useBlobUrl(() => api.file(file), `f${file.id}`);
  const url = full ?? small;
  return url ? <img src={url} alt={file.name} style={{ maxWidth: "calc(90vw - 16px)", maxHeight: "85vh", display: "block" }} onClick={onClose} /> : <Spinner size="small" />;
}

/** `only`: one conversation in a window of its own ("Pop out chat"). */
export function MeetApp({ only }: { only?: number } = {}) {
  const s = useStyles();
  const notify = useNotify();
  useEffect(() => {
    if (!isTauri) installDemo();
  }, []);
  const account = useOnduraAccount();
  useEffect(() => {
    if (account !== undefined) setTimeout(splashDone, 50);
  }, [account]);

  if (account === undefined) return <div className={s.root} />;
  if (!account)
    return (
      <div className={s.root}>
        <SuiteHeader appName={tl("Meet")} logo="/meet.svg" />
        <OnduraRequired app="meet" />
      </div>
    );
  return <Meet key={account.key} account={account} notify={notify} only={only} />;
}

function Meet({ account, notify, only }: { account: OnduraAccount; notify: ReturnType<typeof useNotify>; only?: number }) {
  const s = useStyles();
  const api = useMemo(() => meetApi(account.key), [account.key]);
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [me, setMe] = useState(account.userId);
  const [rules, setRules] = useState<Partial<MeetRules>>({});
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<number | null>(() => {
    if (only) return only;
    const v = Number(sessionStorage.getItem("ondura.meet.chat"));
    return Number.isFinite(v) && v > 0 ? v : null;
  });
  const [messages, setMessages] = useState<Message[]>([]);
  const [pins, setPins] = useState<Pin[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([]);
  const [more, setMore] = useState(false);
  // Channels page by posts: where the next older page starts.
  const [cursor, setCursor] = useState<number | null>(null);
  // Saved messages open instead of a conversation; jump = message to show.
  const [savedOpen, setSavedOpen] = useState(false);
  /** A tab to open in a conversation (the call's "Meeting notes"). */
  const [tabAsk, setTabAsk] = useState<{ chat: number; tab: "notes" } | null>(null);
  const [jump, setJump] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  // The chat list's quick filter (Unread, Meeting chats; more behind the arrow).
  const [chip, setChip] = useState<ChatFilter | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [section, setSection] = useState<MeetSection>(() => {
    const v = sessionStorage.getItem("ondura.meet.section");
    return v === "calendar" || v === "activity" || v === "calls" || v === "settings" || v === "teams" ? v : "chat";
  });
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
  useUpdateBusy("call", call !== null);
  const [, redraw] = useState(0);
  const [activeCall, setActiveCall] = useState<Call | null>(null);
  const [newChat, setNewChat] = useState(false);
  const [joinId, setJoinId] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  // Re-render the chat when these change in Meet > Settings.
  useMeetLocal("density");
  useMeetLocal("ctrlEnter");
  useMeetLocal("noPreviews");
  const [joinMeeting, setJoinMeeting] = useState(false);
  const [webinars, setWebinars] = useState(false);
  const [viewer, setViewer] = useState<ChatFile | null>(null);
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
      setPins(r.pins ?? []);
      setScheduled(r.scheduled ?? []);
      setMore(r.more);
      setCursor(r.cursor ?? null);
      setChats((list) => list?.map((c) => (c.id === id ? { ...c, picture: r.picture ?? c.picture, members: r.members, external: r.external ?? c.external, unread: 0, markedUnread: false } : c)) ?? list);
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
    setPins([]);
    setScheduled([]);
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
  const onlyTitle = only ? chatTitle(chats?.find((c) => c.id === only) ?? ({ kind: "group", name: "", members: [] } as unknown as Chat), me, tl("Unterhaltung")) : "";
  useEffect(() => {
    if (only) void setWindowTitle(onlyTitle ? `${onlyTitle} | ${tl("Ondura Meet")}` : tl("Ondura Meet"));
    else void setWindowTitle(unread ? `(${unread}) ${tl("Ondura Meet")}` : tl("Ondura Meet"));
  }, [unread, only, onlyTitle]);

  // ---------------------------------------------- calls, typing, reading --
  const stopRing = useRef<(() => void) | null>(null);
  // Calls answered in the call window in the corner of the screen
  // (call_popup.rs): they don't ring here any more.
  const answering = useRef(new Set<number>());
  const showRing = useCallback((r: Ringing) => {
    // A popped-out chat leaves ringing to the main window.
    if (only || answering.current.has(r.call)) return;
    stopRing.current?.();
    stopRing.current = meetPrefs.sound ? callSound("ring", 0.8) : null;
    setRinging(r);
    setTimeout(() => setRinging((x) => (x?.call === r.call ? (stopRing.current?.(), null) : x)), 45_000);
  }, [only]);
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
        // One's own call that nobody answered in time (the server ends it).
        if (sig.kind === "ended" && cur?.id === sig.call) void leaveCall(tl("Niemand hat abgenommen."));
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
      else if (sig.kind === "removed") void leaveCall(tl("Sie wurden aus der Besprechung entfernt."));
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
        notify(sig.data.noanswer ? tl("Nicht abgenommen") : tl("Anruf abgelehnt"), cur.names[sig.from] ?? "");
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
    async (c: Call, video: boolean, title: string, room: string | null, webinar?: { qa: boolean; presenter: boolean; attendee: boolean }, meetChat?: number) => {
      try {
        const session = await CallSession.enter(api, c, me, video, title, room, () => redraw((n) => n + 1), !(room && meetLocal("joinMuted") === "1"), !!webinar?.attendee);
        session.meetChat = meetChat ?? 0;
        session.notice = (text, error) => notify(text, undefined, error ? "error" : "info");
        if (webinar) session.webinar = { qa: webinar.qa, presenter: webinar.presenter };
        setCall(session);
        // Entering a meeting or a call already running (one's own new call rings instead).
        if (room || session.answered) callSound("join", 0.8, true);
      } catch (e) {
        const m = (e as Error).message;
        report(m === "nomic" ? tl("Ohne Mikrofon kann Ondura nicht telefonieren. Bitte den Zugriff auf das Mikrofon erlauben.") : m === "unsupported" ? tl("Anrufe werden hier nicht unterstützt.") : e);
      }
    },
    [api, me, report, notify],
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
  const callChat = async (id: number, video: boolean) => {
    try {
      const r = await api.chat(id);
      await startCall(r.chat, video);
    } catch (e) {
      report(e);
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
    if (!isTauri || only) return;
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
  // The background process plays the message sound; it leaves out the
  // conversation open here while this window is in front.
  useEffect(() => {
    if (!isTauri || only) return;
    void invoke("meet_viewing", { chat: current ?? null }).catch(() => {});
  }, [current, only]);
  useEffect(() => {
    if (!isTauri || only) return;
    return () => void invoke("meet_viewing", { chat: null }).catch(() => {});
  }, [only]);
  // A notice in the corner of the screen was clicked: its conversation.
  useEffect(() => {
    if (!isTauri || only) return;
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
    await enter(r.call, video && !r.attendee && meetLocal("joinCamOff") !== "1", info.title || tl("Besprechung"), token, webinar, r.chat);
  };
  // A meeting link handed over by another app (calendar "Join").
  const joinRef = useRef(joinRoom);
  joinRef.current = joinRoom;
  useEffect(() => {
    if (only) return;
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

  // Teams: "Pop out chat" — the conversation in a window of its own.
  const popOutChat = async (c: Chat, title: string) => {
    if (isTauri) await invoke("open_meet_chat_window", { chatId: c.id, title });
    else window.open(`#/meet-chat/${c.id}`, `meet-chat-${c.id}`, "width=560,height=720");
  };

  // Teams: "Create task" from a message, in the account's task list.
  const messageToTask = async (m: Message, c: Chat) => {
    try {
      const lists = (await pim.collections()).filter((x) => x.kind === "tasks" && !x.readOnly);
      const target = lists.find((x) => x.isDefault) ?? lists[0];
      if (!target) return notify(tl("Keine beschreibbare Aufgabenliste"), undefined, "warning");
      const text = chatMsgText(m) || m.file?.name || m.forward?.text || "";
      const t = newTask(target.id, text.split("\n")[0].slice(0, 120) || tl("Aus dem Chat"));
      t.notes = `${text}\n\n— ${m.author}, ${new Date(m.created * 1000).toLocaleString(LOCALE)} (${chatTitle(c, me, tl("Unterhaltung"))})`;
      await pim.saveTask(target.id, t);
      notify(tl("Aufgabe erstellt"), t.title);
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
  // Chat and Teams each keep the conversation they had open; a channel
  // opened from elsewhere (activity, search) shows under Teams.
  const lastChat = useRef<number | null>(null);
  const goSection = (x: MeetSection) => {
    if (x === "chat" && chat?.kind === "channel") setCurrent(lastChat.current);
    if (x === "teams" && chat && chat.kind !== "channel") ((lastChat.current = chat.id), setCurrent(null));
    setSection(x);
  };
  useEffect(() => {
    if (!only && section === "chat" && chat?.kind === "channel") setSection("teams");
  }, [section, chat?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = filter.trim().toLowerCase();
  // Channels live under Teams.
  const matching = (chats ?? []).filter(
    (c) =>
      c.kind !== "channel" &&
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
      {
        label: tl("Benachrichtigungen"),
        icon: <Alert16Regular />,
        items: [
          { label: tl("Alle Aktivitäten"), icon: !c.muted && !c.notify ? <Checkmark16Regular /> : <span style={{ width: 16 }} />, onClick: set({ muted: false, notify: 0 }) },
          { label: tl("Nur @Erwähnungen"), icon: !c.muted && c.notify === 1 ? <Checkmark16Regular /> : <span style={{ width: 16 }} />, onClick: set({ muted: false, notify: 1 }) },
          { label: tl("Aus"), icon: c.muted ? <Checkmark16Regular /> : <span style={{ width: 16 }} />, onClick: set({ muted: true }) },
        ],
      },
      c.kind !== "channel" && !only && { label: tl("In neuem Fenster öffnen"), icon: <WindowNew16Regular />, onClick: () => void popOutChat(c, chatTitle(c, me, tl("Unterhaltung"))).catch(report) },
      c.kind !== "channel" && { label: tl("Ausblenden"), icon: <EyeOff16Regular />, onClick: set({ hidden: true }, true) },
      other && !c.external && { label: tl("Profil anzeigen"), icon: <Person16Regular />, onClick: () => setProfile(other.email) },
      other && { label: tl("E-Mail-Adresse kopieren"), icon: <Copy16Regular />, onClick: () => void writeClipboardText(other.email).then(() => notify(tl("Kopiert")), report) },
      other && !c.external && (() => {
        const on = meetPrefs.blocked.includes(other.email.toLowerCase());
        return {
          label: on ? tl("Blockierung aufheben") : tl("Kontakt blockieren"),
          icon: <Prohibited16Regular />,
          onClick: () =>
            void (on ? Promise.resolve(true) : askConfirm(tl("Kontakt blockieren"), tl("{0} kann Ihnen dann keine Einzelnachrichten mehr senden, Sie nicht anrufen und sieht Sie als offline. Aufheben können Sie das unter Einstellungen > Datenschutz.", other.name || other.email), tl("Blockieren")))
              .then((yes) => (yes ? api.block(other.email, !on).then(() => loadMeetPrefs(api)).then(() => notify(on ? tl("Blockierung aufgehoben") : tl("Blockiert"))) : undefined))
              .catch(report),
        };
      })(),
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
  const feed = useMeetActivity(api, !only);
  const typingNames = current ? Object.values(typing[current] ?? {}).map((p) => p.name) : [];
  const chips: ChatFilter[] = ["unread", "meeting", ...(chip && chip !== "unread" && chip !== "meeting" ? [chip] : [])];

  const row = (c: Chat) => {
    const title = chatTitle(c, me, tl("Unterhaltung"));
    const draft = c.id !== current ? chatDraft(c.id) : "";
    const preview = draft
      ? `${tl("Entwurf:")} ${chatMdPlain(draft).replace(/\s+/g, " ")}`
      : c.last
        ? `${c.last.userId === me ? tl("Sie: ") : c.kind !== "direct" ? `${c.last.author.split(" ")[0]}: ` : ""}${c.last.deleted ? tl("Nachricht gelöscht") : chatMsgText(c.last).replace(/\s+/g, " ") || c.last.file?.name || (c.last.forward ? tl("Weitergeleitet") : "")}`
        : "";
    const other = c.kind === "direct" ? c.members.find((m) => m.userId !== me) : undefined;
    return (
      <button key={c.id} data-row={c.id} data-on={(c.id === current && !savedOpen) || undefined} className={mergeClasses(s.item, c.id === current && !savedOpen && s.active)} onClick={() => (setSavedOpen(false), setCurrent(c.id))} onContextMenu={(e) => openContextMenu(e, chatMenu(c))}>
        {c.kind === "direct" ? (
          <PersonHover email={other?.email} name={title}>
            <PersonAvatar email={other?.email} name={title} size={36} badge={presenceBadge(presence.people[other?.userId ?? 0])} />
          </PersonHover>
        ) : (
          <ChatAvatar chat={c} title={title} size={36} />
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
            {c.unread > 0 ? <CounterBadge count={c.unread} data-pop={c.unread} size="small" /> : c.markedUnread && <CounterBadge dot size="small" />}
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
    notes: presence.notes,
    oof: presence.oof,
    me: presence.me,
    watch: presence.watch,
    onChat: (e) => void chatWith(e),
    onCall: (e, video) => void callPerson(e, video),
    onProfile: setProfile,
  };

  // Meet's keyboard shortcuts, like Teams (calls: CallView; sections: MeetRail).
  const keyActs = useRef({ answer, decline, ringing });
  keyActs.current = { answer, decline, ringing };
  useEffect(() => {
    if (only) return;
    void loadMeetPrefs(api);
    const key = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const { ringing: r, answer: ans, decline: dec } = keyActs.current;
      if (e.shiftKey && r && ["s", "a", "d"].includes(k)) {
        e.preventDefault();
        if (k === "d") void dec();
        else void ans(k === "a" && r.video);
        return;
      }
      if (e.altKey && (k === "m" || e.code === "KeyM")) return (e.preventDefault(), setPlanOpen(true));
      if (e.altKey) return;
      if (k === "." || e.code === "Period") return (e.preventDefault(), setKeysOpen(true));
      if (k === "," || e.code === "Comma") return (e.preventDefault(), setSection("settings"));
      if (!e.shiftKey && k === "e") return (e.preventDefault(), document.getElementById("meetTopSearch")?.focus());
      if (!e.shiftKey && k === "n") return (e.preventDefault(), setSection("chat"), setNewChat(true));
      if (e.shiftKey && k === "f") return (e.preventDefault(), setSection("chat"), setFindOpen(true));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [api, only]);

  return (
    <PersonCardContext.Provider value={presence.supported ? cardHost : null}>
    <div className={s.root}>
      <SuiteHeader
        appName={only ? onlyTitle || tl("Meet") : tl("Meet")}
        logo="/meet.svg"
        center={only ? undefined : <MeetSearch accountKey={account.key} chats={(chats ?? []).map((c) => ({ id: c.id, title: chatTitle(c, me, tl("Unterhaltung")) }))} onPerson={setProfile} onChat={(id) => (setSection("chat"), setCurrent(id))} onExternal={(e) => (setSection("chat"), void chatWith(e))} />}
      />
      <div className={s.main}>
        {!only && <MeetRail
          section={section}
          unread={(chats ?? []).filter((c) => c.kind !== "channel").reduce((n, c) => n + (c.unread || (c.markedUnread ? 1 : 0)), 0)}
          teams={teamsUnread(chats)}
          activity={feed.unread}
          onSection={goSection}
          me={presence.supported ? <PresencePicker me={presence.me} onChoose={presence.choose} onNote={presence.setNote} report={report} account={{ email: account.email, name: account.name }} /> : null}
        />}
        <div style={{ display: "contents" }} data-frame={section} data-step={40}>
          {section === "calendar" && !only ? (
            <MeetCalendar
              api={api}
              busy={!!call}
              onJoin={(url) => void joinRoom(url, true).catch(report)}
              onJoinId={() => setJoinId(true)}
              onMeetNow={() => void newMeeting()}
              onChatWith={(emails, name) => {
                if (!emails.length) return notify(tl("Sonst ist niemand eingeladen."));
                void api
                  .open(emails, emails.length > 1 ? name : "")
                  .then((r) => (setSection("chat"), loadChats().then(() => setCurrent(r.id))))
                  .catch(report);
              }}
              report={report}
            />
          ) : section === "settings" && !only ? (
            <MeetSettings api={api} rulesReceipts={rules.readReceipts !== false} onOpenCalls={() => setSection("calls")} report={report} notify={(t) => notify(t)} />
          ) : section === "activity" && !only ? (
            <MeetActivity
              api={api}
              feed={feed}
              me={me}
              onOpenChat={(id, msg) => (setSection("chat"), setSavedOpen(false), msg && setJump(msg), setCurrent(id))}
              onCallBack={(id) => void callChat(id, false)}
              onVideoBack={(id) => void callChat(id, true)}
              onSettings={() => setSection("settings")}
              report={report}
            />
          ) : section === "calls" && !only ? (
            <MeetCalls
              api={api}
              people={presence.people}
              oof={presence.oof}
              busy={!!call}
              watch={presence.watch}
              onCallChat={(id, video) => void callChat(id, video)}
              onCallPerson={(e, video) => void callPerson(e, video)}
              onChatPerson={(e) => (setSection("chat"), void chatWith(e))}
              onOpenChat={(id) => (setSection("chat"), setSavedOpen(false), setCurrent(id))}
              onProfile={setProfile}
              report={report}
            />
          ) : (
            <>
          {!only && section === "teams" ? (
            <TeamsPane api={api} account={account} chats={chats} current={chat?.kind === "channel" ? current : null} onOpen={(id) => (setSavedOpen(false), setCurrent(id))} onTeams={() => {}} report={report} />
          ) : !only && <nav className={s.list} aria-label={tl("Unterhaltungen")}>
            <div className={s.listHead}>
              <span className={s.listTitle}>{tl("Chat")}</span>
              <Tooltip content={tl("Gespeichert")} relationship="label">
                <Button appearance={savedOpen ? "secondary" : "subtle"} icon={<Bookmark20Regular />} onClick={() => setSavedOpen(!savedOpen)} />
              </Tooltip>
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
            {findOpen && <div data-surface="bar" className={s.search} style={{ display: "grid" }}><Input value={filter} onChange={(_, d) => setFilter(d.value)} placeholder={tl("Unterhaltungen suchen")} contentBefore={<Search16Regular />} autoFocus /></div>}
            <div className={s.chips}>
              {/* One filter at a time, like tabs; "All" is the default. */}
              <Tooltip content={tl("Alle Chats anzeigen")} relationship="description">
                <button className={mergeClasses(s.chip, chip === null && s.chipOn)} onClick={() => setChip(null)}>
                  {tlc("filter", "Alle")}
                </button>
              </Tooltip>
              {chips.map((k) => (
                <button key={k} className={mergeClasses(s.chip, chip === k && s.chipOn)} onClick={() => setChip(k)}>
                  {CHAT_FILTERS[k]()}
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
                      <MenuItem key={k} icon={chip === k ? <Checkmark16Regular /> : <Filter16Regular />} onClick={() => setChip(k)}>
                        {CHAT_FILTERS[k]()}
                      </MenuItem>
                    ))}
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
            <div className={s.scroll} data-list="chats" data-mark="::after">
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
                  <button className={s.sectionHead} data-row={`/${x.key}`} onClick={() => fold(x.key)} aria-expanded={!folded[x.key]}>
                    {folded[x.key] ? <ChevronRight12Regular /> : <ChevronDown12Regular />}
                    {x.head}
                  </button>
                  {!folded[x.key] && x.list.map(row)}
                </div>
              ))}
            </div>
          </nav>}
          <div style={{ display: "contents" }} data-frame={savedOpen && !only ? "saved" : chat && (only || (section === "teams") === (chat.kind === "channel")) ? "chat" : "none"}>
            {savedOpen && !only ? (
              <SavedPane
                api={api}
                chats={chats ?? []}
                me={me}
                onOpen={(chatId, id) => (setSavedOpen(false), setJump(id), setCurrent(chatId), chatId === current && void loadCurrent(chatId).catch(report))}
                report={report}
              />
            ) : chat && (only || (section === "teams") === (chat.kind === "channel")) ? (
              <div style={{ display: "contents" }} data-frame={chat.id}>
                <Conversation
                  account={account}
                  key={chat.id}
                  tabAsk={tabAsk?.chat === chat.id ? tabAsk.tab : undefined}
                  onTabTaken={() => setTabAsk(null)}
                  pins={pins}
                  scheduled={scheduled}
                  myEmail={account.email}
                  jump={jump}
                  onJumped={() => setJump(null)}
                  chats={chats ?? []}
                  onDraft={() => redraw((n) => n + 1)}
                  onTask={(m) => void messageToTask(m, chat)}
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
                    const r = chat.kind === "channel" && cursor ? await api.chat(chat.id, undefined, cursor) : await api.chat(chat.id, messages[0]?.id);
                    setMessages((m) => {
                      const have = new Set(m.map((x) => x.id));
                      return [...r.messages.filter((x) => !have.has(x.id)), ...m].sort((a, b) => a.id - b.id);
                    });
                    setMore(r.more);
                    setCursor(r.cursor ?? null);
                  }}
                  onChanged={() => void loadCurrent(chat.id).catch(report)}
                  onCall={(video) => void startCall(chat, video)}
                  onJoin={() => activeCall && void api.joinCall(activeCall.id).then((r) => enter(r.call, false, chatTitle(chat, me, tl("Unterhaltung")), null), report)}
                  onLeft={() => (only ? window.close() : setCurrent(null), void loadChats())}
                  popout={only ? null : () => void popOutChat(chat, chatTitle(chat, me, tl("Unterhaltung"))).catch(report)}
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
              </div>
            ) : (
              <div className={s.empty}>
                <ChatMultiple24Regular style={{ fontSize: 48 }} />
                <Text>{chats?.length ? tl("Wählen Sie eine Unterhaltung aus.") : tl("Schreiben Sie den Personen Ihres Ondura Servers, rufen Sie sie an oder starten Sie eine Besprechung.")}</Text>
              </div>
            )}
          </div>
            </>
          )}
        </div>
      </div>
      {joinId && <JoinIdDialog onClose={() => setJoinId(false)} onJoin={(token) => (setJoinId(false), void joinToken(token, true).catch(report))} />}
      {keysOpen && <KeysDialog onClose={() => setKeysOpen(false)} />}
      {planOpen && <NewMeetingDialog api={api} onClose={() => setPlanOpen(false)} onCreated={() => (setPlanOpen(false), notify(tl("Gespeichert")))} report={report} />}
      {ringing && (
        <div className={s.ring} data-surface="note" role="alertdialog" aria-label={tl("Eingehender Anruf")}>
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
          onProfile={(e) => setProfile(e)}
          direct={chats?.find((c) => c.id === call.chat)?.kind === "direct"}
          onOpenChat={(id, tab) => (setSection("chat"), setSavedOpen(false), setCurrent(id), setTabAsk(tab ? { chat: id, tab } : null))}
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
      <JoinMeetingDialog open={joinMeeting} onClose={() => setJoinMeeting(false)} onJoin={joinRoom} />
      {webinars && <WebinarsDialog api={api} onClose={() => setWebinars(false)} />}
      <Dialog open={!!viewer} onOpenChange={(_, d) => !d.open && setViewer(null)}>
        <DialogSurface style={{ maxWidth: "90vw", padding: 8 }}>{viewer && <PictureViewer api={api} file={viewer} onClose={() => setViewer(null)} />}</DialogSurface>
      </Dialog>
    </div>
    </PersonCardContext.Provider>
  );
}

function Conversation(p: {
  account: OnduraAccount;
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
  onPicture: (file: ChatFile) => void;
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
  /** Messages pinned at the top. */
  pins: Pin[];
  /** My messages waiting to be sent here. */
  scheduled: ScheduledMessage[];
  myEmail: string;
  /** A message to scroll to once it is loaded (from Saved). */
  jump: number | null;
  onJumped: () => void;
  /** All conversations (forwarding). */
  chats: Chat[];
  /** The draft changed (the list shows "Draft:"). */
  onDraft: () => void;
  /** Turns a message into a task. */
  onTask: (m: Message) => void;
  /** Opens the conversation in its own window (null: this is that window). */
  popout?: (() => void) | null;
  /** Asked to show a tab (the call's "Meeting notes"). */
  tabAsk?: "notes";
  onTabTaken?: () => void;
  report: (e: unknown) => void;
}) {
  const s = useStyles();
  const { api, chat, me } = p;
  const [tab, setTab] = useState<"chat" | "files" | "photos" | "notes">(() => {
    if (localStorage.getItem(CHANNEL_TAB_KEY) === String(p.chat.id)) return (localStorage.removeItem(CHANNEL_TAB_KEY), "files");
    return p.tabAsk ?? "chat";
  });
  useEffect(() => {
    if (p.tabAsk) (setTab(p.tabAsk), p.onTabTaken?.());
  }, [p.tabAsk]); // eslint-disable-line react-hooks/exhaustive-deps
  const [find, setFind] = useState<string | null>(null);
  const [extHidden, setExtHidden] = useState(() => localStorage.getItem(`ondura.extNote.${chat.id}`) === "1");
  const title = chatTitle(chat, me, tl("Unterhaltung"));
  // The composer (formatted text, chatfmt.ts) and how the message goes out.
  const ed = useRef<RichHandle>(null);
  const [hasText, setHasText] = useState(() => !!chatDraft(chat.id).trim());
  const [fmtOpen, setFmtOpen] = useState(false);
  const [importance, setImportance] = useState(0);
  const [linkAsk, setLinkAsk] = useState<{ value: string; done: (v: string | null) => void } | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [pinAt, setPinAt] = useState(0);
  // The draft while a message is being edited in the composer.
  const editBackup = useRef("");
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
  const [people, setPeople] = useState<"list" | "add" | null>(null);
  // Schedule send: the dialog open for a new message (0) or to move one.
  const [scheduling, setScheduling] = useState<ScheduledMessage | 0 | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  /** Puts text (an emoji) where the caret is. */
  const insert = (t: string) => ed.current?.insertText(t);
  const lastTyping = useRef(0);
  const stick = useRef(true);
  const lastTop = useRef(0);
  useEffect(() => {
    const d = chatDraft(chat.id);
    if (d) ed.current?.set(d);
    ed.current?.focus();
  }, [chat.id]);
  /** The composer changed: draft, typing signal. */
  const changed = () => {
    const empty = ed.current?.isEmpty() ?? true;
    setHasText(!empty);
    if (editing) return;
    setChatDraft(chat.id, empty ? "" : (ed.current?.get() ?? ""));
    p.onDraft();
    const now = Date.now();
    if (!empty && now - lastTyping.current > 3000) {
      lastTyping.current = now;
      void api.typing(chat.id).catch(() => {});
    }
  };
  const clearComposer = () => {
    ed.current?.set("");
    setHasText(false);
    setChatDraft(chat.id, "");
    p.onDraft();
  };
  const cancelEdit = () => {
    setEditing(null);
    ed.current?.set(editBackup.current);
    setHasText(!!editBackup.current.trim());
    editBackup.current = "";
  };
  // Opening a saved message: scroll to it once it is there.
  useEffect(() => {
    if (p.jump === null) return;
    const el = document.getElementById(`meet-msg-${p.jump}`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.animate?.([{ backgroundColor: tokens.colorBrandBackground2 }, { backgroundColor: "transparent" }], { duration: 1600 });
    p.onJumped();
  }, [p.jump, p.messages, p]);
  // New messages scroll into view when the list was at the bottom (before
  // they are drawn: the others glide up, shell/motion.ts).
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [p.messages]);
  // The list keeps to the bottom when bars above the composer come and go
  // (scheduled messages) or a message grows.
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // Also messages that grow later (link previews, pictures, polls).
    const o = new ResizeObserver(() => stick.current && (el.scrollTop = el.scrollHeight));
    const watch = () => {
      o.observe(el);
      for (const c of Array.from(el.children)) o.observe(c);
    };
    watch();
    const m = new MutationObserver(watch);
    m.observe(el, { childList: true });
    return () => (o.disconnect(), m.disconnect());
  }, [tab]);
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
    const e = ed.current;
    if (!e || e.isEmpty() || sending) return;
    const md = e.get().trim();
    // People on other servers get plain text.
    const body = chat.external ? chatMdPlain(md) : md;
    setSending(true);
    try {
      if (editing) await api.edit(editing.id, body, !chat.external);
      else await api.send(chat.id, body, reply?.id, { fmt: !chat.external, importance });
      if (editing) {
        setEditing(null);
        ed.current?.set(editBackup.current);
        setHasText(!!editBackup.current.trim());
        editBackup.current = "";
      } else clearComposer();
      setReply(null);
      setImportance(0);
      stick.current = true;
      p.onChanged();
    } catch (e) {
      p.report(e);
    } finally {
      setSending(false);
      ed.current?.focus();
    }
  };
  /** Schedule send: the message in the composer goes out at a chosen time. */
  const askSchedule = () => {
    if (!ed.current || ed.current.isEmpty()) return p.report(tl("Schreiben Sie zuerst die Nachricht, die später gesendet werden soll."));
    setScheduling(0);
  };
  const scheduleAt = async (at: number) => {
    const target = scheduling;
    setScheduling(null);
    try {
      if (target) await api.reschedule(target.id, { at });
      else {
        const md = ed.current?.get().trim() ?? "";
        if (!md) return;
        await api.schedule(chat.id, chat.external ? chatMdPlain(md) : md, at, reply?.id, { fmt: !chat.external, importance });
        clearComposer();
        setReply(null);
        setImportance(0);
      }
      p.onChanged();
    } catch (e) {
      p.report(e);
    }
  };
  const changePicture = async () => {
    try {
      const pic = await pickPicture();
      if (!pic) return;
      await api.setPicture(chat.id, pic);
      p.onChanged();
    } catch (e) {
      p.report(e);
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
      const caption = ed.current && !ed.current.isEmpty() ? ed.current.get().trim() : "";
      await api.sendFile(chat.id, file, caption, { fmt: true, importance });
      clearComposer();
      setImportance(0);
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
  const replyTo = (m: Message) => (isChannel ? openThread(rootOf(m).id) : (editing && cancelEdit(), setReply(m), ed.current?.focus()));
  const startEdit = (m: Message) => {
    setReply(null);
    if (!editing) editBackup.current = ed.current && !ed.current.isEmpty() ? ed.current.get() : "";
    setEditing(m);
    ed.current?.set(m.fmt ? m.body : chatMdEscape(m.body));
    setHasText(true);
    ed.current?.focus();
  };
  // Teams: deleting can be undone for a while ("Undo" in the message).
  const remove = (m: Message) => void api.remove(m.id).then(p.onChanged, p.report);
  const react = (m: Message, emoji: string) => void api.react(m.id, emoji).then(p.onChanged, p.report);
  const toggleSave = (m: Message) => void api.save(m.id, !m.saved).then(p.onChanged, p.report);
  const pinned = (m: Message) => p.pins.some((x) => x.message.id === m.id);
  const togglePin = (m: Message) => void api.pin(m.id, !pinned(m)).then(p.onChanged, p.report);
  const shareByMail = (m: Message) => {
    const text = chatMsgText(m) || m.file?.name || m.forward?.text || "";
    const subject = `${tl("Chat:")} ${title}`;
    const body = `${m.author} (${new Date(m.created * 1000).toLocaleString(LOCALE)}):\n${text}`;
    void openExternal(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
  };
  const plainOf = (m: Message) => chatMsgText(m) || m.forward?.text || "";
  /** Clicks in a formatted message: people and links. */
  const richClick = (e: ReactMouseEvent) => {
    const t = e.target as HTMLElement;
    const person = t.closest?.("[data-person]") as HTMLElement | null;
    if (person?.dataset.person) return p.onPerson(person.dataset.person);
    const a = t.closest?.("a[href]") as HTMLAnchorElement | null;
    if (a) {
      e.preventDefault();
      void openExternal(a.href);
    }
  };
  // A message's menu (right-click or "…"), like Teams: reactions, edit,
  // delete, reply, forward, copy, save, pin, unread, task, mail.
  const menuItems = (e: { target: EventTarget | null; currentTarget?: EventTarget | null } | null, m: Message): MenuEntry[] => {
    const mine = m.userId === me;
    const sel = document.getSelection();
    const host = e?.currentTarget as HTMLElement | null | undefined;
    const picked = host && sel && !sel.isCollapsed && sel.anchorNode && host.contains(sel.anchorNode) ? sel.toString() : "";
    const link = e ? ((e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null) : null;
    return [
      !ext && { label: tl("Reagieren"), icon: <Emoji16Regular />, items: [...REACTIONS, ...MORE_REACTIONS].map((r) => ({ label: REACTION_NAMES[r] ? `${r}  ${reactionName(r)}` : r, onClick: () => react(m, r) })) },
      mine && !m.poll && mayChange(p.rules, "edit", m) && { label: tl("Bearbeiten"), icon: <Edit16Regular />, onClick: () => startEdit(m) },
      mine && mayChange(p.rules, "delete", m) && { label: tl("Löschen"), icon: <Delete16Regular />, onClick: () => remove(m) },
      "divider",
      { label: tl("Antworten"), icon: <ArrowReply16Regular />, onClick: () => replyTo(m) },
      !ext && !m.poll && { label: tl("Weiterleiten"), icon: <ArrowForward16Regular />, onClick: () => setForwarding(m) },
      picked ? { label: tl("Kopieren"), icon: <Copy16Regular />, onClick: () => copy(picked) } : !!plainOf(m) && { label: tl("Text kopieren"), icon: <Copy16Regular />, onClick: () => copy(plainOf(m)) },
      link && { label: tl("Link kopieren"), icon: <Link16Regular />, onClick: () => copy(link.href) },
      m.file && isTauri && { label: tl("Speichern unter …"), icon: <ArrowDownload16Regular />, onClick: () => void saveFile(m.file!) },
      "divider",
      !ext && { label: m.saved ? tl("Nicht mehr speichern") : tl("Diese Nachricht speichern"), icon: m.saved ? <Bookmark16Filled /> : <Bookmark16Regular />, onClick: () => toggleSave(m) },
      !ext && { label: pinned(m) ? tlc("pin", "Lösen") : tl("Anheften"), icon: pinned(m) ? <PinOff16Regular /> : <Pin16Regular />, onClick: () => togglePin(m) },
      !mine && { label: tl("Als ungelesen markieren"), icon: <MailUnread16Regular />, onClick: () => void api.unreadFrom(chat.id, m.id).then(p.onLeft, p.report) },
      "divider",
      { label: tl("Aufgabe erstellen"), icon: <TaskListSquareLtr16Regular />, onClick: () => p.onTask(m) },
      { label: tl("Per E-Mail teilen"), icon: <Mail16Regular />, onClick: () => shareByMail(m) },
    ];
  };
  const messageMenu = (e: ReactMouseEvent, m: Message) => {
    if (m.deleted) return;
    openContextMenu(e, menuItems(e, m));
  };
  const moreMenu = (e: ReactMouseEvent, m: Message) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openContextMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {} }, menuItems(null, m));
  };
  // `card`: a channel post or one of the replies under it (Teams: everyone on
  // the left with name, no bubbles).
  const row = (m: Message, head: boolean, inThreadView: boolean, card?: "post" | "reply") => {
    const mine = m.userId === me;
    const left = !mine || !!card;
    const av = card === "reply" ? 24 : 32;
    return (
        <div key={m.id} data-row={m.id} id={inThreadView && card !== "post" ? undefined : `meet-msg-${m.id}`} className={mergeClasses(s.row, !left && s.mine, card && s.cardRow, card === "reply" && s.replyRow)} style={{ marginTop: head && !card ? 10 : 0 }} onContextMenu={(e) => messageMenu(e, m)}>
          {left &&
            (head ? (
              <button className={s.personBtn} onClick={() => authorEmail(m) && p.onPerson(authorEmail(m)!)} aria-label={m.author}>
                <PersonHover email={authorEmail(m)} name={m.author}>
                  <PersonAvatar email={authorEmail(m)} name={m.author} size={av} />
                </PersonHover>
              </button>
            ) : (
              <span style={{ width: av, flexShrink: 0 }} />
            ))}
          <div className={mergeClasses(s.bubble, meetLocal("density") === "compact" && s.bubbleCompact, !left && s.bubbleMine, !m.deleted && m.importance === 1 && s.bubbleImportant, !m.deleted && m.importance === 2 && s.bubbleUrgent, card && s.bubbleFlat)}>
            {head && (
              <div className={s.meta}>
                {left && (
                  <button className={mergeClasses(s.personBtn, s.personName)} onClick={() => authorEmail(m) && p.onPerson(authorEmail(m)!)}>
                    {m.author}
                  </button>
                )}
                <span>{card ? postWhen(m.created) : time(m.created)}</span>
                {m.edited > 0 && !m.deleted && <span>{tl("bearbeitet")}</span>}
                {m.saved && !m.deleted && (
                  <Tooltip content={tl("Nachricht gespeichert")} relationship="label">
                    <Bookmark16Filled style={{ fontSize: 12, color: tokens.colorBrandForeground1 }} />
                  </Tooltip>
                )}
                {pinned(m) && (
                  <Tooltip content={tl("Angeheftet")} relationship="label">
                    <Pin16Filled style={{ fontSize: 12 }} />
                  </Tooltip>
                )}
                {mine && !card && myLast && m.id === myLast.id && (
                  <Tooltip content={seen.length ? tl("Gesehen") : tl("Gesendet")} relationship="label">
                    <span className={s.status}>{seen.length ? <Eye12Regular /> : <CheckmarkCircle12Regular />}</span>
                  </Tooltip>
                )}
              </div>
            )}
            {!m.deleted && !!m.importance && (
              <div className={mergeClasses(s.importance, m.importance === 2 ? s.urgent : s.important)}>
                {m.importance === 2 ? <AlertUrgent16Regular /> : <Important16Regular />}
                {m.importance === 2 ? tl("DRINGEND!") : tl("WICHTIG!")}
              </div>
            )}
            {m.reply && !inThreadView && (
              <div className={s.quote} onClick={() => document.getElementById(`meet-msg-${m.reply!.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                <b>{m.reply.author}</b> {m.reply.deleted ? tl("Nachricht gelöscht") : m.reply.text || (m.reply.file ? tl("Datei") : "")}
              </div>
            )}
            {m.deleted ? (
              <span className={s.deleted}>
                {tl("Diese Nachricht wurde gelöscht.")}
                {mine && Date.now() / 1000 - (m.edited || m.created) < UNDO_DELETE_SECS - 60 && (
                  <button className={s.undo} onClick={() => void api.restore(m.id).then(p.onChanged, p.report)}>
                    {tl("Rückgängig")}
                  </button>
                )}
              </span>
            ) : (
              <>
                {m.forward && (
                  <div className={s.forward}>
                    <div className={s.forwardHead}>
                      <ArrowForward16Regular />
                      {tl("Weitergeleitet")}
                    </div>
                    <Text weight="semibold" size={200}>
                      {m.forward.author}
                    </Text>{" "}
                    <Text size={200} className={s.muted}>
                      {new Date(m.forward.created * 1000).toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" })}
                      {m.forward.chat ? ` · ${m.forward.chat}` : ""}
                    </Text>
                    {m.forward.fmt ? <div className={s.rich} onClick={richClick} dangerouslySetInnerHTML={{ __html: chatMdHtml(m.forward.text, { email: p.myEmail }) }} /> : <RichText text={m.forward.text} mentionOf={mentionOf} />}
                  </div>
                )}
                {m.poll ? (
                  <PollCard
                    poll={m.poll}
                    names={(u) => chat.members.find((x) => x.userId === u)?.name ?? ""}
                    canEnd={mine}
                    onVote={(choices) => void api.vote(m.id, choices).then(p.onChanged, p.report)}
                    onEnd={() => void api.endPoll(m.id).then(p.onChanged, p.report)}
                  />
                ) : (
                  m.body && (m.fmt ? <div className={s.rich} onClick={richClick} dangerouslySetInnerHTML={{ __html: chatMdHtml(m.body, { email: p.myEmail }) }} /> : <RichText text={m.body} mentionOf={mentionOf} />)
                )}
                {!m.deleted && !m.poll && !m.file && p.rules.linkPreviews !== false && meetLocal("noPreviews") !== "1" && !chat.external && (() => {
                  const url = firstLink(m.body);
                  return url ? <LinkPreviewCard api={api} url={url} onOpen={(u) => void openExternal(u)} onShown={() => stick.current && list.current && (list.current.scrollTop = list.current.scrollHeight)} /> : null;
                })()}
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
              <div className={s.reactions} data-pop="1">
                {m.reactions.map((r) => (
                  <Tooltip
                    key={r.emoji}
                    relationship="label"
                    content={reactionTip(r, chat)}
                  >
                    <button data-pop={r.users.length} className={mergeClasses("nx-press", s.reaction, r.users.includes(me) && s.reactionMine)} onClick={() => void api.react(m.id, r.emoji).then(p.onChanged, p.report)}>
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
            {!m.deleted && (
              <div className={mergeClasses(s.actions, !mine && s.actionsOther, "meet-actions")}>
                {!ext &&
                  REACTIONS.map((r) => (
                    <Tooltip key={r} content={reactionName(r)} relationship="label">
                      <Button size="small" appearance="subtle" style={{ minWidth: 28, padding: "0 4px", fontSize: 16 }} onClick={() => react(m, r)}>
                        {r}
                      </Button>
                    </Tooltip>
                  ))}
                {!ext && <EmojiButton small label={tl("Weitere Reaktionen")} icon={<EmojiAdd16Regular />} onPick={(r) => react(m, r)} />}
                <Tooltip content={tl("Antworten")} relationship="label">
                  <Button size="small" appearance="subtle" icon={<ArrowReply16Regular />} onClick={() => replyTo(m)} />
                </Tooltip>
                <Tooltip content={tl("Weitere Optionen")} relationship="label">
                  <Button size="small" appearance="subtle" icon={<MoreHorizontal16Regular />} onClick={(e) => moreMenu(e, m)} />
                </Tooltip>
              </div>
            )}
          </div>
        </div>
    );
  };

  let prev: Message | null = null;
  const items: ReactNode[] = [];
  const q = (find ?? "").trim().toLowerCase();
  // Channels: each post a card with its two newest replies; the posts with
  // the newest activity last (like Teams).
  const hit = (m: Message) => !q || `${m.body} ${m.file?.name ?? ""} ${m.author}`.toLowerCase().includes(q);
  if (isChannel) {
    const activity = (m: Message) => Math.max(m.id, ...(threads.get(m.id) ?? []).map((x) => x.id));
    const posts = p.messages.filter((m) => !inThread(m) && (hit(m) || (threads.get(m.id) ?? []).some(hit))).sort((a, b) => activity(a) - activity(b));
    for (const m of posts) {
      const th = threads.get(m.id) ?? [];
      const shown = th.slice(-2);
      items.push(
        <div key={`p${m.id}`} data-row={`p${m.id}`} className={s.post}>
          {row(m, true, true, "post")}
          {th.length > shown.length && (
            <button className={s.postMore} onClick={() => openThread(m.id)}>
              <Comment16Regular />
              {th.length - shown.length === 1 ? tl("1 weitere Antwort") : tl("{0} weitere Antworten", th.length - shown.length)}
            </button>
          )}
          {shown.length > 0 && <div className={s.postReplies}>{shown.map((r, i) => row(r, i === 0 || shown[i - 1].userId !== r.userId || r.created - shown[i - 1].created > 300, true, "reply"))}</div>}
          <button className={s.postReply} onClick={() => openThread(m.id)}>
            <ArrowReply16Regular />
            {tl("Antworten")}
          </button>
        </div>,
      );
    }
  }
  for (const m of isChannel ? [] : p.messages) {
    if (inThread(m)) continue;
    if (q && !`${m.body} ${m.file?.name ?? ""} ${m.author}`.toLowerCase().includes(q)) continue;
    if (!prev || dayOf(prev.created) !== dayOf(m.created))
      items.push(
        <div key={`d${m.id}`} data-row={`/${dayOf(m.created)}`} className={s.day}>
          {dayLabel(m.created)}
        </div>,
      );
    const head = !prev || prev.userId !== m.userId || m.created - prev.created > 300 || dayOf(prev.created) !== dayOf(m.created);
    prev = m;
    items.push(row(m, head, false));
    if (myLast && m.id === myLast.id && seen.length > 0)
      items.push(
        <div key="seen" data-row="/seen" className={s.seen}>
          {chat.kind === "direct" ? tl("Gesehen") : tl("Gesehen von {0}", seen.length)}
        </div>,
      );
  }

  const others = chat.members.filter((m) => m.userId !== me);
  const subtitle = ext ? `${ext.address} · ${tl("Aus einer anderen Organisation ({0})", ext.domain)}` : chat.kind === "channel" ? (chat.site ? chat.site.name : tl("Kanal")) : chat.kind === "meeting" ? `${tl("Besprechungschat")} · ${tl("{0} Personen", chat.members.length)}` : chat.kind === "group" ? tl("{0} Personen", chat.members.length) : [presenceLabel(p.presence[others[0]?.userId ?? 0], p.presenceDetails[others[0]?.userId ?? 0]), others[0]?.email ?? ""].filter(Boolean).join(" · ");
  return (
    <section className={s.pane} aria-label={title}>
      <div className={s.paneHead}>
        <span data-part style={{ display: "flex", flexShrink: 0 }}>
        {ext ? (
          <PersonAvatar email={ext.address} name={title} size={36} />
        ) : chat.kind === "direct" && others[0] ? (
          <button className={s.personBtn} onClick={() => p.onPerson(others[0].email)} aria-label={title}>
            <PersonHover email={others[0].email} name={title}>
              <PersonAvatar email={others[0].email} name={title} size={36} badge={presenceBadge(p.presence[others[0].userId])} />
            </PersonHover>
          </button>
        ) : chat.kind === "channel" && chat.site ? (
          <SiteLogo name={chat.site.name} size={36} />
        ) : (
          <ChatAvatar chat={chat} title={title} size={36} />
        )}
        </span>
        <span data-part className={mergeClasses(s.paneTitle, s.headName)}>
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
              {chat.kind === "channel" && !chat.site ? `# ${title}` : title}
            </Text>
          )}
          <Text size={200} className={s.muted} truncate wrap={false}>
            {subtitle}
          </Text>
        </span>
        <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)} className={s.headTabs}>
          <Tab value="chat">{chat.kind === "channel" ? tl("Beiträge") : tl("Chat")}</Tab>
          {!ext && <Tab value="files">{tl("Dateien")}</Tab>}
          {!ext && chat.kind !== "channel" && <Tab value="photos">{tl("Fotos")}</Tab>}
          {chat.kind === "meeting" && <Tab value="notes">{tl("Notizen")}</Tab>}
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
            <Button appearance="subtle" icon={<PersonAdd20Regular />} onClick={() => setPeople(chat.kind === "direct" ? "add" : "list")} />
          </Tooltip>
        )}
        <span className={s.headSep} />
        <Tooltip content={tl("In diesem Chat suchen")} relationship="label">
          <Button appearance={find !== null ? "secondary" : "subtle"} icon={<Search20Regular />} onClick={() => (setTab("chat"), setFind(find === null ? "" : null))} />
        </Tooltip>
        {p.popout && (
          <Tooltip content={tl("Chat in neuem Fenster öffnen")} relationship="label">
            <Button appearance="subtle" icon={<WindowNew20Regular />} onClick={p.popout} />
          </Tooltip>
        )}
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
                  chat.kind === "group" && { label: chat.picture ? tl("Gruppenbild ändern") : tl("Gruppenbild hinzufügen"), icon: <Image16Regular />, onClick: () => void changePicture() },
                  chat.kind === "group" && !!chat.picture && { label: tl("Gruppenbild entfernen"), icon: <Delete16Regular />, onClick: () => void api.setPicture(chat.id, "").then(p.onChanged, p.report) },
                  chat.kind !== "direct" && !ext && { label: tl("Personen verwalten"), icon: <People16Regular />, onClick: () => setPeople("list") },
                  !ext && p.rules.scheduleSend !== false && { label: tl("Senden planen"), icon: <CalendarClock16Regular />, onClick: () => askSchedule() },
                  chat.meeting && { label: tl("Besprechungslink kopieren"), icon: <Link16Regular />, onClick: () => copy(chat.meeting!.url) },
                  ...p.menu.filter((x) => !(x && x !== "divider" && x.label === tl("Öffnen"))),
                ],
              );
            }}
          />
        </Tooltip>
      </div>
      {ext && !(extHidden && ext.state === "accepted") && (
        <div className={s.extBar} data-surface="bar">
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
        <div className={s.findBar} data-surface="bar">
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
        <div className={s.callBanner} data-surface="bar">
          <Badge appearance="filled" color="success" size="small" />
          <span style={{ flex: 1 }}>{tl("Ein Anruf läuft: {0}", p.activeCall.members.map((m) => m.name).join(", "))}</span>
          <Button size="small" appearance="primary" onClick={p.onJoin}>
            {tl("Teilnehmen")}
          </Button>
        </div>
      )}
      {tab === "chat" && p.pins.length > 0 && (() => {
        const at = pinAt % p.pins.length;
        const pin = p.pins[at];
        const goTo = () => {
          document.getElementById(`meet-msg-${pin.message.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
          setPinAt(at + 1);
        };
        return (
          <Tooltip content={p.pins.length > 1 ? tl("Nächste angeheftete Nachricht") : tl("Zur Nachricht springen")} relationship="description">
            <div className={s.pins} data-surface="bar" role="button" tabIndex={0} onClick={goTo} onKeyDown={(e) => e.key === "Enter" && goTo()}>
              {p.pins.length > 1 && (
                <span className={s.pinBars}>
                  {p.pins.map((x, i) => (
                    <span key={x.message.id} className={mergeClasses(s.pinBar, i === at && s.pinBarOn)} />
                  ))}
                </span>
              )}
              <Pin16Filled style={{ color: tokens.colorBrandForeground1, flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0 }} className={s.ellipsis}>
                <b>{pin.message.author}</b> {plainOf(pin.message) || pin.message.file?.name || ""}
              </span>
              <Text size={100} className={s.muted} style={{ flexShrink: 0 }}>
                {tl("Angeheftet von {0}", pin.by)}
              </Text>
              <Tooltip content={tlc("pin", "Lösen")} relationship="label">
                <Button size="small" appearance="subtle" icon={<PinOff16Regular />} onClick={(e) => (e.stopPropagation(), togglePin(pin.message))} />
              </Tooltip>
            </div>
          </Tooltip>
        );
      })()}
      <div style={{ display: "contents" }} data-frame={tab}>
        {tab === "notes" ? (
          <MeetingNotes api={api} chat={chat.id} report={p.report} />
        ) : tab === "files" && chat.kind === "channel" ? (
          <ChannelFilesTab api={api} account={p.account} chat={chat.id} report={p.report} />
        ) : tab !== "chat" ? (
          <ChatFilesTab api={api} chat={chat.id} pictures={tab === "photos"} onPicture={p.onPicture} onSave={(f) => void saveFile(f)} report={p.report} />
        ) : (
        <>
        <div
          className={s.messages}
          data-list={chat.id}
          data-moves="talk quiet"
          style={thread !== null ? { paddingRight: 404 } : undefined}
          ref={list}
          onScroll={(e) => {
            const el = e.currentTarget;
            // Only scrolling up lets go of the bottom: a message that grew
            // after our own scroll down must not count as "scrolled away".
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            stick.current = el.scrollTop < lastTop.current ? near : stick.current || near;
            lastTop.current = el.scrollTop;
          }}
        >
          {p.more && (
            <Button appearance="subtle" size="small" style={{ alignSelf: "center" }} onClick={() => ((stick.current = false), void p.onOlder().catch(p.report))}>
              {tl("Ältere Nachrichten")}
            </Button>
          )}
          {items}
        </div>
        {tab === "chat" && (
          <ScheduledStrip
            items={p.scheduled}
            onNow={(m) => void api.reschedule(m.id, { now: true }).then(p.onChanged, p.report)}
            onMove={(m) => setScheduling(m)}
            onDelete={(m) => void api.reschedule(m.id, { at: 0 }).then(p.onChanged, p.report)}
          />
        )}
        {chat.kind === "direct" && !ext && (() => {
          const o = chat.members.find((m) => m.userId !== p.me);
          return o ? <ChatStatusNote id={o.userId} name={o.name || o.email} /> : null;
        })()}
        <div className={s.typing}>
          {p.typing.length > 0 && (
            <span data-surface="bar" style={{ display: "inline-block" }}>
              {p.typing.length === 1 ? tl("{0} schreibt …", p.typing[0]) : tl("{0} schreiben …", p.typing.join(", "))}
            </span>
          )}
        </div>
        <div className={s.composer}>
          {(reply || editing) && (
            <div className={s.replyBar} data-surface="bar">
              <span style={{ flex: 1, minWidth: 0 }} className={s.ellipsis}>
                {editing ? tl("Nachricht bearbeiten") : tl("Antwort an {0}: {1}", reply!.author, plainOf(reply!) || reply!.file?.name || "")}
              </span>
              <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Abbrechen")} onClick={() => (setReply(null), editing && cancelEdit())} />
            </div>
          )}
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
          <div className={s.composeWrap}>
            {fmtOpen && !ext && <FormatBar editor={ed} />}
            {!!importance && (
              <div data-surface="bar" className={mergeClasses(s.composeImp, importance === 2 ? s.urgent : s.important)}>
                {importance === 2 ? <AlertUrgent16Regular /> : <Important16Regular />}
                <span style={{ flex: 1 }}>{importance === 2 ? tl("DRINGEND! Die Empfänger werden 20 Minuten lang alle 2 Minuten benachrichtigt.") : tl("WICHTIG!")}</span>
                <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Standard")} onClick={() => setImportance(0)} />
              </div>
            )}
            <div className={s.composeLine}>
              <RichComposer
                ref={ed}
                expanded={fmtOpen}
                ctrlEnter={meetLocal("ctrlEnter") === "1"}
                placeholder={editing ? tl("Nachricht bearbeiten") : isChannel ? tl("Beitrag beginnen. Verwenden Sie @, um jemanden zu erwähnen.") : tl("Nachricht eingeben")}
                people={() => (ext ? [] : chat.members.filter((x) => x.userId !== me).map((x) => ({ label: x.name, email: x.email })))}
                onSend={() => void send()}
                onToggleFormat={() => !ext && setFmtOpen((v) => !v)}
                onChange={changed}
                onFile={!ext && p.rules.allowFiles !== false ? (f) => void sendFile(f) : undefined}
                onEscape={() => (reply || editing) && (setReply(null), editing && cancelEdit())}
                askLink={() => new Promise((done) => setLinkAsk({ value: "https://", done }))}
              />
            </div>
            <div className={s.composeLine} style={{ paddingTop: 0 }}>
              {!ext && (
                <Tooltip content={`${tl("Formatieren")} (${tl("Strg+Umschalt+X")})`} relationship="label">
                  <Button appearance={fmtOpen ? "secondary" : "subtle"} icon={<TextEditStyle20Regular />} onClick={() => (setFmtOpen(!fmtOpen), ed.current?.focus())} />
                </Tooltip>
              )}
              {!ext && !editing && (
                <Menu positioning="above-start">
                  <MenuTrigger disableButtonEnhancement>
                    <Tooltip content={tl("Übermittlungsoptionen festlegen")} relationship="label">
                      <Button appearance={importance ? "secondary" : "subtle"} icon={importance === 2 ? <AlertUrgent16Regular /> : <Important16Regular />} />
                    </Tooltip>
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      <MenuItem icon={importance === 0 ? <Checkmark16Regular /> : <span style={{ width: 16 }} />} onClick={() => setImportance(0)}>
                        {tl("Standard")}
                      </MenuItem>
                      <MenuItem icon={importance === 1 ? <Checkmark16Regular /> : <Important16Regular />} onClick={() => setImportance(1)}>
                        {tl("Wichtig")}
                      </MenuItem>
                      <MenuItem icon={importance === 2 ? <Checkmark16Regular /> : <AlertUrgent16Regular />} secondaryContent={tl("alle 2 Min. für 20 Min.")} onClick={() => setImportance(2)}>
                        {tl("Dringend")}
                      </MenuItem>
                    </MenuList>
                  </MenuPopover>
                </Menu>
              )}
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
                    const t = ed.current && !ed.current.isEmpty() ? chatMdPlain(ed.current.get()).trim() : "";
                    clearComposer();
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
              <span style={{ flex: 1 }} />
              <Tooltip content={editing ? tl("Fertig") : tl("Senden (Eingabetaste)")} relationship="label">
                <Button
                  appearance="subtle"
                  icon={sending ? <Spinner size="extra-tiny" /> : editing ? <Checkmark16Regular /> : <Send20Filled />}
                  disabled={!hasText || sending}
                  onClick={() => void send()}
                  onContextMenu={(e) => {
                    if (editing || chat.external || p.rules.scheduleSend === false) return;
                    openContextMenu(e, [{ label: tl("Senden planen"), icon: <CalendarClock16Regular />, onClick: askSchedule }]);
                  }}
                />
              </Tooltip>
            </div>
          </div>
        </div>
        </>
        )}
      </div>
      {thread !== null && byId.has(thread) && (
        <aside className={s.thread} data-surface="side" aria-label={tl("Unterhaltung")}>
          <div className={s.threadHead}>
            <Text weight="semibold" style={{ flex: 1 }}>
              {tl("Unterhaltung")}
            </Text>
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Schließen")} onClick={() => setThread(null)} />
          </div>
          <div className={s.messages} data-list={thread} data-moves="talk quiet" style={{ padding: "12px" }}>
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
      <ForwardDialog
        api={api}
        message={forwarding}
        chats={p.chats.filter((c) => !c.external)}
        me={me}
        onClose={() => setForwarding(null)}
        onSent={() => (setForwarding(null), p.onChanged())}
        report={p.report}
      />
      <Dialog open={linkAsk !== null} onOpenChange={(_, d) => !d.open && (linkAsk?.done(null), setLinkAsk(null))}>
        <DialogSurface style={{ maxWidth: 440 }}>
          <DialogBody>
            <DialogTitle>{tl("Link einfügen")}</DialogTitle>
            <DialogContent>
              <Field label={tl("Webadresse (https://…) oder mailto:")}>
                <Input
                  autoFocus
                  value={linkAsk?.value ?? ""}
                  onChange={(_, d) => linkAsk && setLinkAsk({ ...linkAsk, value: d.value })}
                  onKeyDown={(e) => e.key === "Enter" && linkAsk && (linkAsk.done(linkAsk.value.trim() || null), setLinkAsk(null))}
                />
              </Field>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => (linkAsk?.done(null), setLinkAsk(null))}>{tl("Abbrechen")}</Button>
              <Button appearance="primary" disabled={!/^(https?:\/\/\S+\.\S+|mailto:\S+@\S+)/i.test(linkAsk?.value ?? "")} onClick={() => linkAsk && (linkAsk.done(linkAsk.value.trim()), setLinkAsk(null))}>
                {tl("Einfügen")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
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
      <PeopleDialog api={api} chat={chat} me={me} mode={people} onClose={() => setPeople(null)} onChanged={p.onChanged} onGroup={p.onGroup} onPerson={p.onPerson} report={p.report} />
      <ScheduleDialog open={scheduling !== null} initial={scheduling ? scheduling.at : undefined} onClose={() => setScheduling(null)} onPick={(at) => void scheduleAt(at)} />
    </section>
  );
}

/** Teams: "Forward" — to conversations or people, with an optional note. */
function ForwardDialog(p: { api: MeetApi; message: Message | null; chats: Chat[]; me: number; onClose: () => void; onSent: (n: number) => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [people, setPeople] = useState("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const open = p.message !== null;
  useEffect(() => {
    if (!open) return;
    setQ("");
    setPicked([]);
    setPeople("");
    setComment("");
  }, [open]);
  const m = p.message;
  const title = (c: Chat) => chatTitle(c, p.me, tl("Unterhaltung"));
  const list = p.chats.filter((c) => !q.trim() || `${title(c)} ${c.members.map((x) => `${x.name} ${x.email}`).join(" ")}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 40);
  const emails = addressesIn(people);
  const send = async () => {
    if (!m) return;
    setBusy(true);
    try {
      const r = await p.api.forward(m.id, { chats: picked, emails }, comment.trim() ? chatMdEscape(comment.trim()) : "");
      p.onSent(r.sent.length);
    } catch (e) {
      p.report(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && p.onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle>{tl("Diese Nachricht weiterleiten")}</DialogTitle>
          <DialogContent>
            <Field label={tl("Weiterleiten an")}>
              <Input value={q} onChange={(_, d) => setQ(d.value)} placeholder={tl("Name, Gruppe oder Chat")} contentBefore={<Search16Regular />} autoFocus />
            </Field>
            <div className={s.fwdList}>
              {list.map((c) => {
                const other = c.kind === "direct" ? c.members.find((x) => x.userId !== p.me) : undefined;
                return (
                  <label key={c.id} className={s.fwdRow}>
                    <Checkbox checked={picked.includes(c.id)} onChange={(_, d) => setPicked((v) => (d.checked ? [...v, c.id] : v.filter((x) => x !== c.id)))} />
                    {other ? <PersonAvatar email={other.email} name={title(c)} size={24} /> : <Avatar name={title(c)} size={24} shape="square" color="colorful" />}
                    <Text truncate wrap={false} style={{ flex: 1 }}>
                      {c.kind === "channel" ? `# ${title(c)}` : title(c)}
                    </Text>
                    <Text size={200} className={s.muted}>
                      {c.kind === "direct" ? "" : c.kind === "channel" ? tl("Kanal") : tl("Gruppenchat")}
                    </Text>
                  </label>
                );
              })}
            </div>
            <Field label={tl("Oder an Personen (neuer Einzelchat)")} style={{ marginTop: 8 }}>
              <RecipientInput value={people} onChange={setPeople} suggest={(x) => suggestOnduraPeople(p.api.key, x)} minChars={1} appearance="outline" placeholder={tl("Name oder Adresse")} />
            </Field>
            <Field label={tl("Nachricht hinzufügen (optional)")} style={{ marginTop: 8 }}>
              <Textarea value={comment} onChange={(_, d) => setComment(d.value)} placeholder={tl("Nachricht eingeben")} resize="vertical" />
            </Field>
            {m && (
              <div className={s.forward} style={{ marginTop: 10 }}>
                <div className={s.forwardHead}>
                  <ArrowForward16Regular />
                  {m.author} · {new Date(m.created * 1000).toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" })}
                </div>
                <Text size={200} style={{ whiteSpace: "pre-wrap" }}>
                  {(chatMsgText(m) || m.file?.name || m.forward?.text || "").slice(0, 400)}
                </Text>
              </div>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={p.onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" icon={busy ? <Spinner size="extra-tiny" /> : <ArrowForward16Regular />} disabled={busy || (!picked.length && !emails.length)} onClick={() => void send()}>
              {tl("Weiterleiten")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Teams: "Saved" — messages one bookmarked, newest first. */
function SavedPane(p: { api: MeetApi; chats: Chat[]; me: number; onOpen: (chat: number, id: number) => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const [list, setList] = useState<Saved[] | null>(null);
  const load = useCallback(() => void p.api.saved().then((r) => setList(r.saved), (e) => (setList([]), p.report(e))), [p.api, p.report]);
  useEffect(load, [load]);
  return (
    <section className={s.pane} aria-label={tl("Gespeichert")}>
      <div className={s.paneHead}>
        <Avatar icon={<Bookmark20Regular />} size={36} color="brand" shape="square" aria-label={tl("Gespeichert")} />
        <span className={s.paneTitle}>
          <Text weight="semibold" size={400}>
            {tl("Gespeichert")}
          </Text>
          <Text size={200} className={s.muted}>
            {tl("Nachrichten, die Sie in Ihren Chats gespeichert haben")}
          </Text>
        </span>
      </div>
      <div className={s.saved} data-list="saved">
        {list === null && <Spinner size="small" style={{ marginTop: 24 }} />}
        {list?.length === 0 && (
          <Text className={s.muted} style={{ display: "block", padding: 16 }}>
            {tl("Noch keine gespeicherten Nachrichten. Speichern Sie eine über ihr Menü: … → Diese Nachricht speichern.")}
          </Text>
        )}
        {list?.map((x) => {
          const c = x.chat ? p.chats.find((y) => y.id === x.chat!.id) : undefined;
          const email = x.chat?.members.find((y) => y.userId === x.message.userId)?.email;
          return (
            <div key={x.message.id} data-row={x.message.id} className={s.savedRow} role="button" tabIndex={0} onClick={() => x.chat && p.onOpen(x.chat.id, x.message.id)} onKeyDown={(e) => e.key === "Enter" && x.chat && p.onOpen(x.chat.id, x.message.id)}>
              <PersonAvatar email={email} name={x.message.author} size={32} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                  <Text weight="semibold">{x.message.author}</Text>
                  <Text size={200} className={s.muted} truncate wrap={false}>
                    {shortWhen(x.message.created)}
                    {c ? ` · ${chatTitle(c, p.me, tl("Unterhaltung"))}` : x.chat?.name ? ` · ${x.chat.name}` : ""}
                  </Text>
                </span>
                <Text block size={300} style={{ whiteSpace: "pre-wrap", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                  {chatMsgText(x.message) || x.message.file?.name || x.message.forward?.text || ""}
                </Text>
              </span>
              <Tooltip content={tl("Nicht mehr speichern")} relationship="label">
                <Button
                  appearance="subtle"
                  icon={<Bookmark16Filled />}
                  onClick={(e) => {
                    e.stopPropagation();
                    void p.api.save(x.message.id, false).then(load, p.report);
                  }}
                />
              </Tooltip>
            </div>
          );
        })}
      </div>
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
