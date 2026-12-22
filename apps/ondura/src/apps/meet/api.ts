// Ondura Meet over the Ondura account: conversations, messages, files,
// calls and meetings of the Ondura Server (its web app's chat and call API,
// see the server's docs/webmail.md, "Ondura Meet").

import { onduraApi, onduraBlob, onduraUpload } from "../../lib/ondura";
import type { NewPoll, PollView } from "./polls";

export interface Member {
  userId: number;
  email: string;
  name: string;
  /** Id of the newest message the member has read. */
  lastRead: number;
  /** Someone on another Ondura server. */
  external?: boolean;
}

export interface ChatFile {
  id: number;
  name: string;
  contentType: string;
  size: number;
}

export interface Quote {
  id: number;
  author: string;
  text: string;
  deleted: boolean;
  file: boolean;
}

export interface Reaction {
  emoji: string;
  users: number[];
}

export interface Message {
  id: number;
  chatId: number;
  userId: number;
  author: string;
  body: string;
  /** Unix seconds. */
  created: number;
  edited: number;
  deleted: boolean;
  file?: ChatFile;
  reply?: Quote;
  reactions?: Reaction[];
  /** A poll asked in the conversation. */
  poll?: PollView;
  /** The body is formatted text (see chatfmt.ts). */
  fmt?: boolean;
  /** 1 important, 2 urgent. */
  importance?: number;
  /** The message this one forwards. */
  forward?: Forwarded;
  /** I saved it. */
  saved?: boolean;
}

/** A forwarded message inside the new one. */
export interface Forwarded {
  author: string;
  created: number;
  /** Name of the conversation it came from (empty for one-to-one chats). */
  chat: string;
  text: string;
  fmt: boolean;
}

/** A message pinned at the top of a conversation. */
export interface Pin {
  message: Message;
  /** Who pinned it. */
  by: string;
  at: number;
}

/** A saved message with its conversation. */
export interface Saved {
  message: Message;
  chat: { id: number; kind: Chat["kind"]; name: string; members: { userId: number; name: string; email: string }[] } | null;
  savedAt: number;
}

/** How a message goes out besides its text. */
export interface SendOptions {
  fmt?: boolean;
  importance?: number;
}

/** How long a deleted message can be brought back (seconds). */
export const UNDO_DELETE_SECS = 3600;

export interface Chat {
  id: number;
  /** `direct` (two people), `group`, `channel` (of a site) or `meeting` (the chat of a meeting link). */
  kind: "direct" | "group" | "channel" | "meeting";
  name: string;
  createdBy: number;
  created: number;
  members: Member[];
  last?: Message | null;
  unread: number;
  /** Kept at the top of my list. */
  pinned?: boolean;
  /** No notifications for new messages. */
  muted?: boolean;
  /** Marked unread by me (shown as unread without a count). */
  markedUnread?: boolean;
  site?: { id: number; name: string };
  /** A conversation with someone on another Ondura server (federation). */
  external?: External | null;
  /** The meeting link of a meeting's chat. */
  meeting?: MeetingLink | null;
  /** 0 every message, 1 only @mentions (muted = none). */
  notify?: number;
  /** The group's picture (a data URL). */
  picture?: string;
}

/** A channel of a team as the team list shows it. */
export interface TeamChannel {
  id: number;
  name: string;
  unread: number;
  muted: boolean;
  last?: { author: string; created: number; body: string; deleted: boolean } | null;
}

/** A team: a site with channels; its members, files and pages are the site's. */
export interface Team {
  id: number;
  name: string;
  description: string;
  role: "owner" | "editor" | "viewer";
  members: number;
  /** The first one (General) first. */
  channels: TeamChannel[];
}

/** Where a channel keeps its files: its folder in the team's first library. */
export interface ChannelFiles {
  drive: number | null;
  driveName?: string;
  folder: number | null;
  name?: string;
  role: "owner" | "editor" | "viewer";
  site?: number;
}

/** A message waiting to be sent at a chosen time (Teams: "Schedule send"). */
export interface ScheduledMessage {
  id: number;
  chatId: number;
  body: string;
  fmt: boolean;
  importance: number;
  replyTo: number;
  /** Unix seconds. */
  at: number;
}

/** The card under a message with a link (Open Graph of the page). */
export interface LinkPreview {
  url?: string;
  title?: string;
  description?: string;
  site?: string;
  /** A data URL. */
  image?: string;
}

/** How much of the conversation new people see. */
export type HistoryShare = "none" | "all" | number;

export interface MeetingLink {
  url: string;
  token: string;
  title: string;
}

/** A GIF found at GIPHY (through the server). */
export interface Gif {
  id: string;
  title: string;
  width: number;
  height: number;
}

/** A calendar event as the server's calendar list gives it. */
export interface CalEvent {
  id: number;
  subject: string;
  start: number;
  end: number;
  allDay?: boolean;
  location?: string;
  meetUrl?: string;
  cancelled?: boolean;
  organizer?: { name?: string; email?: string } | null;
  /** One's answer: none, organizer, accepted, tentative, declined, notresponded. */
  response?: string;
  hasAttendees?: boolean;
  isRecurring?: boolean;
  occurrenceStart?: number;
  /** Someone else's busy time only (no details). */
  blocksOnly?: boolean;
}

/** One calendar event with its people (GET /event). */
export interface EventDetail {
  event: { subject?: string; location?: string; body?: string; start: number; end: number; all_day?: boolean; organizer?: { name?: string; email?: string } | null; attendees?: { name?: string; email: string; kind?: string; status?: string }[] };
  isOrganizer?: boolean;
}

/** Personal Meet settings (Meet > Settings), kept by the server for all devices. */
export interface MeetPrefs {
  readReceipts: boolean;
  messages: boolean;
  previews: boolean;
  mentions: boolean;
  replies: boolean;
  reactions: boolean;
  meetingStarted: boolean;
  sound: boolean;
  blocked?: number[];
}

/** The server's chat rules (Admin Center → Settings → Meet); the server enforces them. */
export interface MeetRules {
  allowEdit: boolean;
  /** Minutes after sending (0 = always). */
  editMinutes: number;
  allowDelete: boolean;
  deleteMinutes: number;
  allowFiles: boolean;
  maxFileMb: number;
  allowPolls: boolean;
  readReceipts: boolean;
  typing: boolean;
  maxGroup: number;
  linkPreviews: boolean;
  scheduleSend: boolean;
}

/** Whether my message may still be edited or deleted (older servers send no rules: then always). */
export function mayChange(rules: Partial<MeetRules> | undefined, what: "edit" | "delete", m: { created: number }): boolean {
  const allowed = what === "edit" ? rules?.allowEdit : rules?.allowDelete;
  const minutes = (what === "edit" ? rules?.editMinutes : rules?.deleteMinutes) ?? 0;
  return allowed !== false && (!minutes || Date.now() / 1000 - m.created <= minutes * 60);
}

/** The person on another server and the state of the contact with them. */
export interface External {
  address: string;
  name: string;
  domain: string;
  /** pending_out (asked), pending_in (they ask), accepted, declined, blocked. */
  state: "pending_out" | "pending_in" | "accepted" | "declined" | "blocked";
}

/** GET /federation/lookup: someone on another server by their address. */
export interface FedLookup {
  found: boolean;
  allowed: boolean;
  address: string;
  name?: string;
  trusted?: boolean;
  state?: External["state"] | null;
}

export interface CallPerson {
  id: number;
  name: string;
  email: string;
  guest?: boolean;
}

export interface ChatNotes {
  text: string;
  updated: number;
  by: string;
}

export interface Call {
  id: number;
  chat: number;
  video: boolean;
  started: number;
  startedBy: number;
  members: CallPerson[];
  ringing: CallPerson[];
  lobby: CallPerson[];
  /** Webinar attendees in the call (they only watch and listen). */
  attendees?: number[];
  /** The meeting room of a meeting's call. */
  room?: { token: string; title: string } | null;
}

/** What the server tells about calls, typing and reading (`/call/wait`). */
export interface Signal {
  seq: number;
  call: number;
  chat: number;
  from: number;
  kind: "ring" | "ring-end" | "joined" | "left" | "declined" | "ended" | "signal" | "typing" | "read" | "lobby" | "lobby-done" | "admitted" | "denied" | "moved" | "announce" | "rooms-open" | "rooms-closed" | "removed";
  data: Record<string, unknown> & { video?: boolean; name?: string; room?: string; title?: string };
  name?: string;
  /** Who rang or joined (accounts), for the picture. */
  email?: string;
}

export interface Meeting {
  subject: string;
  start: number;
  end: number;
  meetUrl: string;
}

export interface Rooms {
  main: number;
  mainMembers: CallPerson[];
  rooms: { id: number; name: string; members: CallPerson[] }[];
  /** When the rooms close by themselves (unix seconds, 0 = by hand). */
  until: number;
  /** Only in answers to GET: whether I may open and close rooms. */
  host?: boolean;
}

export interface WebinarSpec {
  start: number;
  end: number;
  description: string;
  presenters: string[];
  registration: boolean;
  qa: boolean;
}

export interface Webinar {
  id: number;
  token: string;
  title: string;
  url: string;
  spec: WebinarSpec;
  registrations: number;
}

export interface Question {
  id: number;
  author: string;
  text: string;
  votes: number;
  voted: boolean;
  answered: boolean;
  hidden: boolean;
  mine: boolean;
  at: number;
}

export type PresenceStatus = "online" | "busy" | "dnd" | "brb" | "away" | "offline";
export interface PresenceMe {
  status: PresenceStatus | "";
  choice: "auto" | "busy" | "dnd" | "brb" | "away" | "offline";
  detail?: string;
  until?: number;
  note?: { text: string; until: number; show: boolean } | null;
  oof?: string | null;
}

/** One notice of the activity feed (`/activity`). */
export interface ActivityItem {
  id: number;
  kind: string;
  actor: string;
  actorEmail?: string;
  subject: string;
  detail: string;
  /** Where it leads in the web app (`/meet/<chat>` for Meet). */
  link: string;
  created: number;
  read: boolean;
}

/** One call in the history (`/call/history`). */
export interface CallEntry {
  id: number;
  callId: number;
  chatId: number;
  outgoing: boolean;
  video: boolean;
  started: number;
  /** When one took part (0 = never). */
  answered: number;
  ended: number;
  declined: boolean;
  missed: boolean;
  chat: { kind: string; name: string; people: { userId: number; name: string; email: string }[] };
}

export interface SpeedDial {
  email: string;
  name: string;
  userId: number;
}

export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** Most people in a call (every two connect directly). */
export const MAX_IN_CALL = 8;

export function meetApi(key: string) {
  const call = <T>(method: string, path: string, query: Record<string, string | number | undefined> = {}, body?: unknown) => onduraApi<T>(key, method, path, query, body);
  return {
    key,
    chats: () => call<{ chats: Chat[]; unread: number; seq: number; me: number; rules?: Partial<MeetRules> }>("GET", "/chats"),
    /** Returns when something changed (or after 25 s). */
    waitChats: (seq: number) => call<{ seq: number }>("GET", "/chat/wait", { seq }),
    /** Status of people and one's own (`/presence`, see presence.tsx). */
    presence: (users: number[]) => call<{ me: PresenceMe; people: Record<string, PresenceStatus>; details?: Record<string, string>; notes?: Record<string, { text: string; until: number; show: boolean }>; oof?: Record<string, string> }>("GET", "/presence", { users: users.join(",") }),
    /** A status (optionally until a time) and/or a status message. */
    setPresence: (o: { status?: string; until?: number; note?: { text: string; until: number; show: boolean } }) => call<{ me: PresenceMe }>("POST", "/presence", {}, { ...o, idle: false }),
    /** The activity feed (mentions, replies, reactions, missed calls …). */
    activity: () => call<{ items: ActivityItem[]; unread: number }>("GET", "/activity"),
    /** Marks one notice (or, without `id`, all) as read. */
    activityRead: (id?: number) => call("POST", "/activity/read", {}, id ? { id } : {}),
    callHistory: (before?: number) => call<{ calls: CallEntry[]; more: boolean }>("GET", "/call/history", { before }),
    /** Removes one call from the history, or (without `id`) all of them. */
    forgetCalls: (id?: number) => call("POST", "/call/history/delete", {}, id ? { id } : {}),
    speedDial: () => call<{ people: SpeedDial[] }>("GET", "/call/speeddial"),
    setSpeedDial: (email: string, on: boolean) => call<{ people: SpeedDial[] }>("POST", "/call/speeddial", {}, { email, on }),
    /** A conversation; channels page by posts (`cursor` of the last answer). */
    chat: (id: number, before?: number, cursor?: number) => call<{ chat: Chat; members: Member[]; messages: Message[]; more: boolean; cursor?: number | null; external?: External | null; meeting?: MeetingLink | null; pins?: Pin[]; picture?: string; scheduled?: ScheduledMessage[] }>("GET", "/chat", { id, before, cursor }),
    /** Everything sent as a file (or, with `pictures`, the pictures and GIFs), newest first. */
    files: (chat: number, pictures: boolean, before?: number) => call<{ files: Message[]; more: boolean }>("GET", "/chat/files", { chat, pictures: pictures ? 1 : undefined, before }),
    gifSearch: (q: string, offset: number, lang: string) => call<{ enabled: boolean; search: boolean; gifs: Gif[]; next?: number }>("GET", "/chat/gif/search", { q, offset, lang }),
    gifPreview: (id: string) => onduraBlob(key, `/chat/gif/preview/${id}`, "image/gif"),
    sendGif: (chat: number, id: string, title: string, text: string) => call<{ message: Message }>("POST", "/chat/gif", {}, { chat, id, title, text }),
    events: (from: number, to: number) => call<{ events?: CalEvent[] }>("GET", "/calendar", { from, to }).then((r) => r.events ?? []),
    event: (id: number) => call<EventDetail>("GET", "/event", { id }),
    /** Accept, tentatively accept or decline an invitation (one occurrence of a series with `occurrence`). */
    respond: (id: number, response: "accepted" | "tentative" | "declined", occurrence?: number) => call("POST", "/event/respond", {}, occurrence ? { id, response, occurrence } : { id, response }),
    prefs: () => call<{ meet?: Partial<MeetPrefs>; meetBlocked?: { id: number; name: string; email: string }[] }>("GET", "/settings"),
    savePrefs: (meet: MeetPrefs) => call("POST", "/settings", {}, { meet }),
    /** Block or unblock someone (one-to-one messages, calls, status). */
    block: (email: string, block: boolean) => call("POST", "/chat/block", {}, { email, block }),
    saveEvent: (event: Record<string, unknown>) => call<{ id: number }>("POST", "/event", {}, { event }),
    open: (emails: string[], name: string) => call<{ id: number }>("POST", "/chat", {}, emails.length === 1 && !name ? { email: emails[0] } : { emails, name }),
    send: (chat: number, body: string, replyTo?: number, o: SendOptions = {}) => call<{ message: Message }>("POST", "/chat/message", {}, { chat, body, reply_to: replyTo ?? null, fmt: !!o.fmt, importance: o.importance ?? 0 }),
    edit: (id: number, body: string, fmt?: boolean) => call("POST", "/chat/message/edit", {}, { id, body, fmt }),
    remove: (id: number) => call("POST", "/chat/message/delete", {}, { id }),
    /** Takes a deletion back (within an hour). */
    restore: (id: number) => call("POST", "/chat/message/restore", {}, { id }),
    save: (id: number, on: boolean) => call("POST", "/chat/save", {}, { id, on }),
    saved: () => call<{ saved: Saved[] }>("GET", "/chat/saved"),
    /** Pins a message at the top of its conversation for everyone (up to three). */
    pin: (id: number, on: boolean) => call("POST", "/chat/pin", {}, { id, on }),
    forward: (id: number, to: { chats: number[]; emails: string[] }, comment: string) => call<{ sent: { chat: number; id: number }[] }>("POST", "/chat/forward", {}, { id, ...to, comment, fmt: true }),
    /** Unread again from this message on. */
    unreadFrom: (chat: number, id: number) => call("POST", "/chat/settings", {}, { chat, unreadFrom: id }),
    react: (id: number, emoji: string) => call("POST", "/chat/react", {}, { id, emoji }),
    poll: (chat: number, p: NewPoll) => call<{ message: Message }>("POST", "/chat/poll", {}, { chat, ...p }),
    /** An empty list takes the vote back. */
    vote: (id: number, choices: number[]) => call("POST", "/chat/vote", {}, { id, choices }),
    endPoll: (id: number) => call("POST", "/chat/poll/close", {}, { id }),
    fedLookup: (address: string) => call<FedLookup>("GET", "/federation/lookup", { address }),
    fedContact: (address: string, action: "accept" | "block" | "unblock") => call("POST", "/federation/contact", {}, { address, action }),
    read: (chat: number) => call("POST", "/chat/read", {}, { chat }),
    typing: (chat: number) => call("POST", "/chat/typing", {}, { chat }),
    addMember: (chat: number, email: string, history: HistoryShare = "none") => call<{ members: Member[] }>("POST", "/chat/member", {}, { chat, email, history }),
    removeMember: (chat: number, user: number) => call<{ members: Member[] }>("POST", "/chat/member/remove", {}, { chat, user }),
    /** A data URL (JPEG, PNG or WebP), empty to remove it. */
    setPicture: (chat: number, picture: string) => call("POST", "/chat/picture", {}, { chat, picture }),
    schedule: (chat: number, body: string, at: number, replyTo?: number, o: SendOptions = {}) => call<{ id: number }>("POST", "/chat/schedule", {}, { chat, body, at, reply_to: replyTo ?? null, fmt: !!o.fmt, importance: o.importance ?? 0 }),
    scheduled: (chat: number) => call<{ scheduled: ScheduledMessage[] }>("GET", "/chat/scheduled", { chat }),
    /** `at` 0 deletes it, `now` sends it at once. */
    reschedule: (id: number, x: { at?: number; now?: boolean }) => call("POST", "/chat/scheduled", {}, { id, at: x.at ?? 0, now: !!x.now }),
    preview: (url: string) => call<LinkPreview>("GET", "/chat/preview", { url }),
    rename: (chat: number, name: string) => call("POST", "/chat/rename", {}, { chat, name }),
    /** My teams with their channels, and sites I own that could become one. */
    teams: () => call<{ teams: Team[]; sites: { id: number; name: string; description: string }[] }>("GET", "/teams"),
    createTeam: (name: string, description: string, lang: string) => call<{ id: number; chat: number }>("POST", "/team", {}, { name, description, lang }),
    /** Makes a site (that I own) a team: it gets a General channel. */
    enableTeam: (site: number, lang: string) => call<{ id: number; chat: number }>("POST", "/team/enable", {}, { site, lang }),
    editTeam: (id: number, name: string, description: string) => call("POST", "/site", {}, { id, name, description }),
    leaveTeam: (site: number) => call("POST", "/team/leave", {}, { site }),
    deleteTeam: (id: number) => call("POST", "/site/delete", {}, { id }),
    addChannel: (site: number, name: string) => call<{ id: number }>("POST", "/site/channel", {}, { site, name }),
    deleteChannel: (chat: number) => call("POST", "/site/channel/delete", {}, { chat }),
    channelFiles: (chat: number, lang: string) => call<ChannelFiles>("GET", "/team/files", { chat, lang }),
    leave: (chat: number) => call("POST", "/chat/leave", {}, { chat }),
    /** How a conversation shows in my own list (`hidden`: until someone writes again). */
    settings: (chat: number, s: { pinned?: boolean; muted?: boolean; unread?: boolean; hidden?: boolean; notify?: number }) => call("POST", "/chat/settings", {}, { chat, ...s }),
    /** Delete a conversation for me: its messages so far are gone for me, the others keep them. */
    clearChat: (chat: number) => call("POST", "/chat/clear", {}, { chat }),
    sendFile: (chat: number, file: File, text: string, o: SendOptions = {}) => onduraUpload<{ message: Message }>(key, "/chat/file", { chat: String(chat), name: file.name, text, fmt: o.fmt ? "1" : "0", importance: String(o.importance ?? 0) }, file),
    file: (f: ChatFile) => onduraBlob(key, `/chat/file/${f.id}`, f.contentType),
    /** A picture's small version for lists (older servers only have the picture itself). */
    thumb: (f: ChatFile) => onduraBlob(key, `/chat/thumb/${f.id}`).catch(() => onduraBlob(key, `/chat/file/${f.id}`, f.contentType)),
    fileUrl: (f: ChatFile) => `/chat/file/${f.id}`,
    // Calls.
    ice: () => call<{ iceServers: RTCIceServer[] }>("GET", "/call/ice"),
    activeCall: (chat: number) => call<{ call: Call | null }>("GET", "/call", { chat }),
    startCall: (chat: number, video: boolean) => call<{ call: Call }>("POST", "/call/start", {}, { chat, video }),
    joinCall: (id: number) => call<{ call: Call }>("POST", "/call/join", {}, { call: id }),
    declineCall: (id: number) => call("POST", "/call/decline", {}, { call: id }),
    /** Rings for more people in a running call. */
    inviteToCall: (id: number, emails: string[]) => call<{ call: Call }>("POST", "/call/invite", {}, { call: id, emails }),
    leaveCall: (id: number) => call("POST", "/call/leave", {}, { call: id }),
    /** The organizer takes someone out of the call. */
    removeFromCall: (id: number, user: number) => call("POST", "/call/remove", {}, { call: id, user }),
    /** Who came and went (Teams: attendance report). */
    attendance: (id: number) => call<{ attendance: { id: number; name: string; email: string; joined: number; left: number }[] }>("GET", "/call/attendance", { call: id }),
    /** A meeting chat's shared notes; `base` is the `updated` they were read at. */
    chatNotes: (chat: number) => call<ChatNotes>("GET", "/chat/notes", { chat }),
    setChatNotes: (chat: number, text: string, base: number) => call<ChatNotes & { conflict?: boolean }>("POST", "/chat/notes", {}, { chat, text, base }),
    signal: (id: number, to: number, data: unknown) => call("POST", "/call/signal", {}, { call: id, to, data }),
    /** `after = -1`: the counter and the calls ringing now. */
    waitCalls: (after: number) => call<{ signals: Signal[]; seq: number; ringing: Call[] }>("GET", "/call/wait", { after }),
    // Breakout rooms of a call (the host opens and closes them; anyone moves).
    rooms: (callId: number) => call<Rooms>("GET", "/call/rooms", { call: callId }),
    openRooms: (callId: number, rooms: { name: string; members: number[] }[], minutes: number) => call<Rooms>("POST", "/call/rooms", {}, { call: callId, rooms, minutes }),
    closeRooms: (callId: number) => call<Rooms>("POST", "/call/rooms/close", {}, { call: callId }),
    announce: (callId: number, text: string) => call<Rooms>("POST", "/call/rooms/announce", {}, { call: callId, text }),
    moveTo: (callId: number, to: number) => call<Rooms>("POST", "/call/move", {}, { call: callId, to }),
    // Meetings.
    newMeeting: (title: string) => call<{ token: string; url: string }>("POST", "/meet", {}, { title }),
    meeting: (token: string) => call<{ title: string; owner: string; running: boolean; people: number; webinar?: { start: number; end: number; description: string; registration: boolean; qa: boolean; presenter: boolean; owner: boolean } | null }>("GET", `/meet/${token}`),
    /** A webinar's attendee comes in as `attendee`; before a presenter is there, `waiting`. */
    joinMeeting: (token: string, video: boolean) => call<{ call?: Call; chat?: number; presenter?: boolean; attendee?: boolean; waiting?: boolean; webinar?: boolean }>("POST", `/meet/${token}/join`, {}, { video }),
    // Webinars.
    webinars: () => call<{ webinars: Webinar[] }>("GET", "/meet/webinars"),
    newWebinar: (title: string, spec: WebinarSpec) => call<{ id: number; token: string; url: string }>("POST", "/meet/webinar", {}, { title, ...spec }),
    registrations: (token: string) => call<{ registrations: { id: number; name: string; email: string; created: number }[] }>("GET", `/meet/${token}/registrations`),
    questions: (token: string) => call<{ questions: Question[]; presenter: boolean }>("GET", `/meet/${token}/qa`),
    ask: (token: string, text: string) => call<{ id: number }>("POST", `/meet/${token}/qa`, {}, { text }),
    voteQuestion: (token: string, id: number) => call("POST", `/meet/${token}/qa/vote`, {}, { id }),
    markQuestion: (token: string, id: number, mark: { answered?: boolean; hidden?: boolean }) => call("POST", `/meet/${token}/qa/mark`, {}, { id, ...mark }),
    admit: (token: string, guest: number, admit: boolean) => call("POST", `/meet/${token}/admit`, {}, { guest, admit }),
    todaysMeetings: async (): Promise<Meeting[]> => {
      const now = Math.floor(Date.now() / 1000);
      const end = new Date();
      end.setHours(23, 59, 59, 0);
      const r = await call<{ events?: (Meeting & { cancelled?: boolean })[] }>("GET", "/calendar", { from: now - 3600, to: Math.floor(end.getTime() / 1000) });
      return (r.events ?? [])
        .filter((e) => e.meetUrl && e.end > now && !e.cancelled)
        .sort((a, b) => a.start - b.start)
        .slice(0, 5);
    },
  };
}

export type MeetApi = ReturnType<typeof meetApi>;

/** The meeting token of a link like `https://host/meet/join/<token>`. */
export function meetingToken(link: string): string | null {
  const m = /\/meet\/join\/([A-Za-z0-9_-]+)/.exec(link.trim()) ?? /^([A-Za-z0-9_-]{8,})$/.exec(link.trim());
  return m ? m[1] : null;
}

/** Title of a conversation as the signed-in person sees it. */
export function chatTitle(c: Chat, me: number, noName: string): string {
  if (c.kind === "channel") return c.name || noName;
  if (c.kind === "meeting") return c.name || noName;
  if (c.kind === "group")
    return (
      c.name ||
      c.members
        .filter((m) => m.userId !== me)
        .map((m) => (m.name || m.email).split(" ")[0])
        .join(", ") ||
      noName
    );
  const o = c.members.find((m) => m.userId !== me) ?? c.members[0];
  return o?.name || o?.email || noName;
}
