// Demo data of Ondura Meet for the browser preview (no Ondura Server).

import { setOnduraMock } from "../../lib/ondura";
import { sitesDemo } from "../sites/demo";
import type { Chat, Message, Pin, ScheduledMessage } from "./api";

const demoRsvp: Record<number, string> = {};
const demoPrefs: Record<string, unknown> = { readReceipts: true, messages: true, previews: true, mentions: true, replies: true, reactions: true, meetingStarted: true, sound: true };
const demoBlocked: { id: number; name: string; email: string }[] = [{ id: 98, name: "Werbung GmbH", email: "werbung@example.com" }];

const ME = 1;
const now = Math.floor(Date.now() / 1000);
const people = {
  me: { userId: ME, email: "niklas@mirranet.de", name: "Niklas Linz", lastRead: 0 },
  anna: { userId: 2, email: "anna@mirranet.de", name: "Anna Becker", lastRead: 0 },
  max: { userId: 3, email: "max@mirranet.de", name: "Max Schmidt", lastRead: 0 },
  sophie: { userId: 4, email: "sophie@mirranet.de", name: "Sophie Berger", lastRead: 0 },
};
let nextId = 100;
const msg = (chat: number, who: { userId: number; name: string }, ago: number, body: string, extra: Partial<Message> = {}): Message => ({ id: nextId++, chatId: chat, userId: who.userId, author: who.name, body, created: now - ago, edited: 0, deleted: false, ...extra });

const messages: Record<number, Message[]> = {
  1: [msg(1, people.anna, 7200, "Hallo Niklas, hast du die Folien für morgen schon gesehen?"), msg(1, people.me, 7000, "Ja, sieht gut aus. Ich ergänze noch die Zahlen aus Q3."), msg(1, people.anna, 600, "Super, danke! 👍", { reactions: [{ emoji: "❤️", users: [ME] }] })],
  2: [
    msg(2, people.max, 86_400 + 3600, "Der neue Server läuft, Mail und Dateien sind umgezogen."),
    msg(2, people.sophie, 86_400 + 3000, "@Niklas kannst du die Freigaben für die Bibliothek prüfen?"),
    msg(2, people.me, 3600, "Mache ich heute Nachmittag."),
    msg(2, people.max, 900, "Hier ist das Protokoll vom Umzug.", { file: { id: 9, name: "Umzug-Protokoll.pdf", contentType: "application/pdf", size: 184_320 } }),
    msg(2, people.sophie, 700, "", { file: { id: 10, name: "Serverraum.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 48_210 } }),
  ],
  4: [msg(4, people.max, 1500, "Agenda: Release 1.0, Support-Zeiten, Urlaub."), msg(4, people.sophie, 1200, "Ich bringe die Zahlen aus dem Helpdesk mit.")],
};
messages[2].push(msg(2, people.sophie, 600, "📊 Wann machen wir die Wartung?", { poll: { question: "Wann machen wir die Wartung?", opts: ["Samstag früh", "Sonntag", "Montagabend"], multi: false, anon: false, closed: false, counts: [2, 0, 1], voters: 3, mine: [], who: [[3, 4], [], [2]] } }));
// Formatted, important and urgent messages, a forward and a pin (Teams-like).
messages[2].push(
  msg(2, people.max, 500, "**Wartung am Samstag** ab 8 Uhr:\n- Mailserver etwa *10 Minuten* weg\n- Dateien bleiben erreichbar\n\n@[Niklas Linz](niklas@mirranet.de) bitte die __Freigaben__ vorher prüfen.", { fmt: true, importance: 1 }),
  msg(2, people.sophie, 400, "Der Drucker im 2. OG ist ausgefallen, bitte sofort melden, wer ihn braucht!", { importance: 2 }),
  msg(2, people.anna, 300, "Sieht gut aus 🎉", { fmt: true, forward: { author: "Jonas Weber", created: now - 7200, chat: "Entwicklung", text: "Release 1.0 ist **fertig** und liegt auf dem Server.", fmt: true }, reactions: [{ emoji: "👍", users: [3, 4] }, { emoji: "🎉", users: [ME] }] }),
);
messages[2].push(msg(2, people.max, 200, "Die Anleitung zum neuen VPN steht hier: https://docs.mirranet.de/vpn-anleitung"));
const pins: Record<number, Pin[]> = { 2: [{ message: messages[2][0], by: "Max Schmidt", at: now - 3000 }] };
const saved = new Set<number>([messages[2][1].id]);
const allMessages = () => Object.values(messages).flat();
people.anna.lastRead = messages[1][1].id;
const chats: Chat[] = [
  { id: 1, kind: "direct", name: "", createdBy: ME, created: now - 90_000, members: [people.me, people.anna], last: null, unread: 1 },
  { id: 2, kind: "group", name: "IT-Team", createdBy: 3, created: now - 900_000, members: [people.me, people.max, people.sophie], last: null, unread: 2 },
  { id: 4, kind: "meeting", name: "Wochenplanung", createdBy: 3, created: now - 3600, members: [people.me, people.max, people.sophie], last: null, unread: 0, meeting: { url: "https://mail.mirranet.de/meet/join/demo-room-token", token: "demo-room-token", title: "Wochenplanung" } },
  { id: 3, kind: "channel", name: "Allgemein", createdBy: 3, created: now - 900_000, members: [people.me, people.max, people.sophie, people.anna], last: null, unread: 0, site: { id: 1, name: "Team MirraNET" } },
  { id: 5, kind: "channel", name: "Vertrieb", createdBy: 1, created: now - 600_000, members: [people.me, people.max, people.sophie, people.anna], last: null, unread: 2, site: { id: 1, name: "Team MirraNET" } },
  { id: 6, kind: "channel", name: "Support", createdBy: 1, created: now - 500_000, members: [people.me, people.max, people.sophie, people.anna], last: null, unread: 0, site: { id: 1, name: "Team MirraNET" } },
  { id: 7, kind: "channel", name: "Allgemein", createdBy: 2, created: now - 300_000, members: [people.me, people.anna, people.max], last: null, unread: 0, site: { id: 2, name: "Projekt Umzug" } },
];
// Channel posts with replies (Teams: newest activity at the bottom).
{
  const q = (m: Message) => ({ id: m.id, author: m.author, text: m.body, deleted: false, file: false });
  const p1 = msg(5, people.anna, 2 * 86_400, "Die neue Preisliste für 2027 liegt im Dateien-Tab. Bitte bis Freitag durchsehen.");
  const r1 = msg(5, people.max, 2 * 86_400 - 3600, "Danke, sieht gut aus. Bei den Wartungsverträgen fehlt noch der Rabatt.", { reply: q(p1) });
  const p2 = msg(5, people.sophie, 86_400, "Contoso fragt nach einem Angebot für 40 Arbeitsplätze. Wer übernimmt?", { reactions: [{ emoji: "👍", users: [2, 3] }] });
  const r2 = msg(5, people.me, 86_400 - 1800, "Ich mache das, Entwurf kommt morgen.", { reply: q(p2) });
  const r3 = msg(5, people.sophie, 86_400 - 1200, "Super, danke!", { reply: q(r2) });
  const r4 = msg(5, people.anna, 5000, "Das Angebot liegt jetzt im Ordner, ich habe die Lizenzpreise ergänzt.", { reply: q(r3) });
  const p3 = msg(5, people.max, 3000, "**Messe im Februar**: Wir brauchen noch zwei Leute für den Stand am Samstag. @[Niklas Linz](niklas@mirranet.de) hast du Zeit?", { fmt: true });
  const r5 = msg(5, people.anna, 1800, "Ich bin dabei.", { reply: q(p3) });
  messages[5] = [p1, r1, p2, r2, r3, r4, p3, r5];
  messages[6] = [msg(6, people.max, 3 * 86_400, "Hier landen Fragen zum Helpdesk. Bitte Ticketnummer mit angeben.")];
  messages[7] = [msg(7, people.anna, 86_400 * 2, "Die Umzugskartons kommen am Montag.")];
}
const teamsData = () => {
  sync();
  const ch = (id: number) => {
    const c = chats.find((x) => x.id === id)!;
    const l = c.last;
    return { id, name: c.name, unread: c.unread, muted: false, last: l ? { author: l.author, created: l.created, body: l.body, deleted: false } : null };
  };
  return {
    teams: [
      { id: 1, name: "Team MirraNET", description: "Dokumente, Aufgaben und Termine des Teams", role: "owner", members: 4, channels: [ch(3), ch(5), ch(6)] },
      { id: 2, name: "Projekt Umzug", description: "Umzug ins neue Büro", role: "editor", members: 3, channels: [ch(7)] },
    ],
    sites: [{ id: 3, name: "Marketing", description: "" }],
  };
};
{
  const welcome = msg(3, people.sophie, 2 * 86_400, "Willkommen im Kanal von MirraNET!");
  const plan = msg(3, people.max, 5400, "Die Wartung am Samstag beginnt um 8 Uhr. Fragen dazu bitte hier im Thread.");
  const q = (m: Message) => ({ id: m.id, author: m.author, text: m.body, deleted: false, file: false });
  const a1 = msg(3, people.anna, 4000, "Ist der Mailserver dann auch weg?", { reply: q(plan) });
  messages[3] = [welcome, plan, a1, msg(3, people.max, 3600, "Nur etwa 10 Minuten, gegen 8:30.", { reply: q(a1) })];
}

// The IT team's group picture, a message waiting to be sent and the link preview.
const teamPicture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0f6cbd"/><path d="M14 44h36v4H14zM18 16h28a2 2 0 0 1 2 2v20H16V18a2 2 0 0 1 2-2z" fill="#fff" opacity=".9"/><circle cx="32" cy="27" r="5" fill="#0f6cbd"/></svg>')}`;
chats[1].picture = teamPicture;
const scheduled: ScheduledMessage[] = [{ id: 1, chatId: 2, body: "Erinnerung: **Wartung** beginnt in einer Stunde.", fmt: true, importance: 0, replyTo: 0, at: now + 18 * 3600 }];
const previewImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72"><rect width="72" height="72" fill="#e8f1fb"/><path d="M36 14l18 8v12c0 11-8 20-18 24-10-4-18-13-18-24V22z" fill="#0f6cbd"/><path d="M29 36l5 5 10-11" stroke="#fff" stroke-width="4" fill="none"/></svg>')}`;

let seq = 1;
const sync = () => {
  for (const c of chats) c.last = messages[c.id]?.[messages[c.id].length - 1] ?? null;
};
const forever = () => new Promise(() => {});
// Presence of the demo people (one's own is chosen in the window).
const presence: Record<string, string> = { "2": "busy", "3": "busy", "4": "away" };
// What busy means (Max is in a call, Anna in a meeting).
const details: Record<string, string> = { "2": "meeting", "3": "call" };
let meetNotes = { text: "Agenda\n- Zahlen Q4\n- Messeplanung Februar\n\nBeschlüsse\n- Anna stellt die Standliste zusammen", updated: Math.floor(Date.now() / 1000) - 600, by: "Anna Becker" };
let myChoice = "auto";
let myUntil = 0;
let myNote: { text: string; until: number; show: boolean } | null = null;
const myStatus = () => (myChoice === "auto" ? "online" : myChoice);
const meNow = () => ({ status: myStatus(), choice: myChoice, until: myUntil, note: myNote, oof: null });
// Status messages and an out-of-office note of the demo people.
const notes: Record<string, { text: string; until: number; show: boolean }> = { "2": { text: "Heute im Kundentermin, ich antworte ab 15 Uhr.", until: 0, show: true } };
const oof: Record<string, string> = { "4": "Bis Montag im Urlaub. In dringenden Fällen bitte Max Schmidt fragen." };
// The activity feed and the call history.
const activity = [
  { id: 6, kind: "call_missed", actor: "Anna Becker", actorEmail: "anna@mirranet.de", subject: "", detail: "", link: "/meet/1", created: now - 420, read: false },
  { id: 5, kind: "chat_reaction", actor: "Max Schmidt", actorEmail: "max@mirranet.de", subject: "IT-Team", detail: "👍 Mache ich heute Nachmittag.", link: "/meet/2", created: now - 1500, read: false },
  { id: 4, kind: "chat_reply", actor: "Max Schmidt", actorEmail: "max@mirranet.de", subject: "Allgemein", detail: "Nur etwa 10 Minuten, gegen 8:30.", link: "/meet/3", created: now - 3600, read: false },
  { id: 3, kind: "chat_mention", actor: "Max Schmidt", actorEmail: "max@mirranet.de", subject: "IT-Team", detail: "Wartung am Samstag ab 8 Uhr: … @Niklas Linz bitte die Freigaben vorher prüfen.", link: "/meet/2", created: now - 5000, read: true },
  { id: 2, kind: "chat_mention", actor: "Sophie Berger", actorEmail: "sophie@mirranet.de", subject: "IT-Team", detail: "@Niklas kannst du die Freigaben für die Bibliothek prüfen?", link: "/meet/2", created: now - 86_400 - 3000, read: true },
];
// Point the notices at their message, as the server does (?msg=).
for (const [id, text] of [[5, "Mache ich heute"], [4, "gegen 8:30"], [3, "Freigaben vorher"], [2, "Bibliothek prüfen"]] as const) {
  const a = activity.find((x) => x.id === id)!;
  const chat = Number(a.link.split("/").pop());
  const m = (messages[chat] ?? []).find((x) => x.body.includes(text));
  if (m) a.link += `?msg=${m.id}`;
}
const who = (p: { userId: number; name: string; email: string }) => ({ userId: p.userId, name: p.name, email: p.email });
let calls = [
  { id: 4, callId: 14, chatId: 1, outgoing: false, video: false, started: now - 420, answered: 0, ended: now - 380, declined: false, missed: true, chat: { kind: "direct", name: "", people: [who(people.anna)] } },
  { id: 3, callId: 13, chatId: 2, outgoing: true, video: true, started: now - 7200, answered: now - 7190, ended: now - 5400, declined: false, missed: false, chat: { kind: "group", name: "IT-Team", people: [who(people.max), who(people.sophie)] } },
  { id: 2, callId: 12, chatId: 1, outgoing: true, video: false, started: now - 86_400, answered: now - 86_390, ended: now - 86_100, declined: false, missed: false, chat: { kind: "direct", name: "", people: [who(people.anna)] } },
  { id: 1, callId: 11, chatId: 1, outgoing: false, video: false, started: now - 2 * 86_400, answered: now - 2 * 86_400 + 5, ended: now - 2 * 86_400 + 900, declined: false, missed: false, chat: { kind: "direct", name: "", people: [who(people.anna)] } },
];
let speed = [who(people.anna), who(people.max)].map((p) => ({ email: p.email, name: p.name, userId: p.userId }));

export function installDemo() {
  sync();
  setOnduraMock((method, path, query, body) => {
    const q = new URLSearchParams(query);
    const b = (body ?? {}) as Record<string, unknown>;
    const key = `${method} ${path}`;
    switch (key) {
      case "GET /directory":
        return [
          ...Object.values(people).map((x) => ({ id: x.userId, name: x.name, email: x.email, kind: "user", title: "", department: "" })),
          { id: 5, name: "Jonas Weber", email: "jonas@mirranet.de", kind: "user", title: "Entwickler", department: "IT" },
          { id: 6, name: "Besprechungsraum Kiel", email: "raum.kiel@mirranet.de", kind: "room" },
        ];
      case "GET /chats":
        sync();
        return { chats: structuredClone(chats), unread: chats.reduce((n, c) => n + c.unread, 0), seq, me: ME };
      case "GET /chat": {
        const id = Number(q.get("id"));
        const c = chats.find((x) => x.id === id)!;
        c.unread = 0;
        return { chat: c, members: c.members, messages: structuredClone(messages[id] ?? []).map((m) => ({ ...m, saved: saved.has(m.id) })), more: false, pins: structuredClone(pins[id] ?? []), picture: c.picture, scheduled: scheduled.filter((x) => x.chatId === id) };
      }
      case "GET /teams":
        return teamsData();
      case "GET /team/files": {
        const c = chats.find((x) => x.id === Number(q.get("chat")))!;
        const folder = c.site?.id === 1 ? (c.name === "Vertrieb" ? 57 : c.name === "Allgemein" ? 56 : null) : null;
        return { drive: 31, driveName: "Dokumente", folder, name: c.name, role: "owner", site: c.site?.id };
      }
      case "GET /presence":
        return { me: meNow(), people: Object.fromEntries((q.get("users") ?? "").split(",").filter(Boolean).map((id) => [id, presence[id] ?? "offline"])), details: Object.fromEntries((q.get("users") ?? "").split(",").filter((id) => details[id]).map((id) => [id, details[id]])), notes, oof };
      case "POST /presence":
        if (typeof b.status === "string") (myChoice = b.status), (myUntil = Number(b.until ?? 0));
        if (b.note) myNote = (b.note as { text: string }).text ? (b.note as typeof myNote) : null;
        return { me: meNow(), people: {} };
      case "GET /activity":
        return { items: activity, unread: activity.filter((a) => !a.read).length };
      case "POST /activity/read":
        for (const a of activity) if (!b.id || a.id === b.id) a.read = true;
        return { ok: true };
      case "GET /call/history":
        return { calls, more: false };
      case "POST /call/history/delete":
        calls = b.id ? calls.filter((c) => c.id !== b.id) : [];
        return { ok: true };
      case "GET /call/speeddial":
        return { people: speed };
      case "POST /call/speeddial": {
        const e = String(b.email);
        const p = Object.values(people).find((x) => x.email === e);
        speed = speed.filter((x) => x.email !== e);
        if (b.on && p) speed.push({ email: p.email, name: p.name, userId: p.userId });
        return { people: speed };
      }
      case "GET /chat/wait":
      case "GET /call/wait":
        // The first call answers right away; later ones wait forever.
        return Number(q.get("seq") ?? q.get("after")) < 0 ? { seq, signals: [], ringing: [] } : forever();
      case "POST /chat/message": {
        const m = msg(Number(b.chat), people.me, 0, String(b.body), { fmt: !!b.fmt, importance: Number(b.importance) || 0 });
        if (b.reply_to) {
          const r = messages[Number(b.chat)].find((x) => x.id === b.reply_to);
          if (r) m.reply = { id: r.id, author: r.author, text: r.body.slice(0, 200), deleted: false, file: !!r.file };
        }
        (messages[Number(b.chat)] ??= []).push(m);
        seq++;
        return { message: m };
      }
      case "POST /chat/react": {
        for (const list of Object.values(messages))
          for (const m of list)
            if (m.id === b.id) {
              const r = (m.reactions ??= []).find((x) => x.emoji === b.emoji);
              if (!r) m.reactions.push({ emoji: String(b.emoji), users: [ME] });
              else r.users = r.users.includes(ME) ? r.users.filter((u) => u !== ME) : [...r.users, ME];
              m.reactions = m.reactions.filter((x) => x.users.length);
            }
        return { ok: true };
      }
      case "POST /chat/poll": {
        const opts = b.options as string[];
        const m = msg(Number(b.chat), people.me, 0, `📊 ${b.question}`, { poll: { question: String(b.question), opts, multi: !!b.multi, anon: !!b.anon, closed: false, counts: opts.map(() => 0), voters: 0, mine: [], who: b.anon ? undefined : opts.map(() => []) } });
        (messages[Number(b.chat)] ??= []).push(m);
        seq++;
        return { message: m };
      }
      case "POST /chat/vote":
      case "POST /chat/poll/close":
        for (const list of Object.values(messages))
          for (const m of list)
            if (m.id === b.id && m.poll) {
              const p = m.poll;
              if (path.endsWith("close")) p.closed = true;
              else {
                const had = p.mine.length > 0;
                for (const i of p.mine) ((p.counts[i] -= 1), p.who && (p.who[i] = p.who[i].filter((u) => u !== ME)));
                p.mine = b.choices as number[];
                for (const i of p.mine) ((p.counts[i] += 1), p.who?.[i].push(ME));
                p.voters += (p.mine.length > 0 ? 1 : 0) - (had ? 1 : 0);
              }
            }
        return { ok: true };
      case "POST /chat/message/edit":
      case "POST /chat/message/delete":
        for (const list of Object.values(messages))
          for (const m of list)
            if (m.id === b.id) {
              if (path.endsWith("delete")) ((m.deleted = true), (m.edited = Math.floor(Date.now() / 1000)));
              else ((m.body = String(b.body)), (m.edited = now), b.fmt !== undefined && (m.fmt = !!b.fmt));
            }
        return { ok: true };
      case "POST /chat/message/restore":
        for (const m of allMessages()) if (m.id === b.id) m.deleted = false;
        seq++;
        return { ok: true };
      case "POST /chat/save":
        if (b.on) saved.add(Number(b.id));
        else saved.delete(Number(b.id));
        return { ok: true };
      case "GET /chat/saved":
        return {
          saved: allMessages()
            .filter((m) => saved.has(m.id))
            .map((m) => {
              const c = chats.find((x) => x.id === m.chatId);
              return { message: { ...m, saved: true }, chat: c ? { id: c.id, kind: c.kind, name: c.name, members: c.members } : null, savedAt: now };
            }),
        };
      case "POST /chat/pin": {
        const m = allMessages().find((x) => x.id === b.id);
        if (m) {
          const list = (pins[m.chatId] ??= []).filter((x) => x.message.id !== m.id);
          pins[m.chatId] = b.on ? [{ message: m, by: people.me.name, at: now }, ...list].slice(0, 3) : list;
        }
        seq++;
        return { ok: true };
      }
      case "POST /chat/forward": {
        const src = allMessages().find((x) => x.id === b.id)!;
        const sent = (b.chats as number[]).map((chat) => {
          const m = msg(chat, people.me, 0, String(b.comment ?? ""), { fmt: true, forward: { author: src.author, created: src.created, chat: chats.find((c) => c.id === src.chatId)?.name ?? "", text: src.forward?.text ?? src.body, fmt: !!src.fmt } });
          (messages[chat] ??= []).push(m);
          return { chat, id: m.id };
        });
        seq++;
        return { sent };
      }
      case "POST /chat": {
        const id = Math.max(...chats.map((c) => c.id)) + 1;
        const emails = (b.emails as string[] | undefined) ?? [String(b.email)];
        chats.unshift({ id, kind: emails.length > 1 ? "group" : "direct", name: String(b.name ?? ""), createdBy: ME, created: now, members: [people.me, ...emails.map((e, i) => ({ userId: 50 + i, email: e, name: e.split("@")[0], lastRead: 0 }))], last: null, unread: 0 });
        messages[id] = [];
        return { id };
      }
      case "POST /chat/settings": {
        const c = chats.find((x) => x.id === b.chat);
        if (c) {
          if (typeof b.pinned === "boolean") c.pinned = b.pinned;
          if (typeof b.muted === "boolean") c.muted = b.muted;
          if (typeof b.notify === "number") c.notify = b.notify;
          if (b.unread === true) c.markedUnread = true;
          if (b.unread === false) ((c.markedUnread = false), (c.unread = 0));
          if (b.hidden === true) chats.splice(chats.indexOf(c), 1);
        }
        seq++;
        return { ok: true };
      }
      case "POST /chat/member": {
        const c = chats.find((x) => x.id === b.chat)!;
        const e = String(b.email);
        const known = Object.values(people).find((x) => x.email === e);
        if (!c.members.some((m) => m.email === e)) c.members.push(known ?? { userId: 60 + c.members.length, email: e, name: e.split("@")[0], lastRead: 0 });
        seq++;
        return { members: c.members };
      }
      case "POST /chat/member/remove": {
        const c = chats.find((x) => x.id === b.chat)!;
        c.members = c.members.filter((m) => m.userId !== b.user);
        seq++;
        return { members: c.members };
      }
      case "POST /chat/picture": {
        const c = chats.find((x) => x.id === b.chat)!;
        c.picture = String(b.picture ?? "") || undefined;
        seq++;
        return { ok: true };
      }
      case "POST /chat/schedule": {
        const id = Math.max(0, ...scheduled.map((x) => x.id)) + 1;
        scheduled.push({ id, chatId: Number(b.chat), body: String(b.body), fmt: !!b.fmt, importance: Number(b.importance) || 0, replyTo: Number(b.reply_to) || 0, at: Number(b.at) });
        return { id };
      }
      case "GET /chat/scheduled":
        return { scheduled: scheduled.filter((x) => x.chatId === Number(q.get("chat"))) };
      case "POST /chat/scheduled": {
        const i = scheduled.findIndex((x) => x.id === b.id);
        if (i >= 0) {
          const x = scheduled[i];
          if (b.now) {
            (messages[x.chatId] ??= []).push(msg(x.chatId, people.me, 0, x.body, { fmt: x.fmt, importance: x.importance }));
            scheduled.splice(i, 1);
          } else if (!b.at) scheduled.splice(i, 1);
          else x.at = Number(b.at);
        }
        seq++;
        return { ok: true };
      }
      case "GET /chat/preview":
        return (q.get("url") ?? "").includes("docs.mirranet.de")
          ? { url: q.get("url"), title: "VPN einrichten – MirraNET Doku", description: "Schritt für Schritt: VPN-Zugang auf Windows, macOS und dem Telefon einrichten, mit Zwei-Faktor-Anmeldung.", site: "MirraNET Doku", image: previewImage }
          : {};
      case "POST /chat/clear":
      case "POST /chat/leave": {
        const i = chats.findIndex((x) => x.id === b.chat);
        if (i >= 0) chats.splice(i, 1);
        seq++;
        return { ok: true };
      }
      case "GET /calendar": {
        const day = new Date();
        day.setHours(0, 0, 0, 0);
        const at = (d: number, h: number) => Math.floor(day.getTime() / 1000) + d * 86_400 + h * 3600;
        const url = "https://mail.mirranet.de/meet/join/demo-room-token";
        const org = { name: "Anna Becker", email: "anna@mirranet.de" };
        const all = [
          { id: 1, subject: "Projekt-Jour-fixe", start: now + 1800, end: now + 5400, meetUrl: url, organizer: org, response: demoRsvp[1] ?? "notresponded", hasAttendees: true },
          { id: 2, subject: "Wochenplanung", start: at(1, 9), end: at(1, 10), meetUrl: url, organizer: org, response: demoRsvp[2] ?? "accepted", hasAttendees: true },
          { id: 3, subject: "Kundentermin Kiel", start: at(-1, 14), end: at(-1, 15.5), location: "Kiel", response: "organizer", hasAttendees: true },
          { id: 4, subject: "Release-Besprechung", start: at(2, 11), end: at(2, 12), meetUrl: url, organizer: org, response: demoRsvp[4] ?? "tentative", hasAttendees: true },
          { id: 5, subject: "Monatsabschluss", start: at(9, 10), end: at(9, 11), meetUrl: url, organizer: org, response: "accepted", hasAttendees: true },
        ];
        const from = Number(q.get("from")), to = Number(q.get("to"));
        return { events: all.filter((e) => e.end > from && e.start < to) };
      }
      case "GET /event":
        return { event: { subject: "Projekt-Jour-fixe", start: now + 1800, end: now + 5400, location: "https://mail.mirranet.de/meet/join/demo-room-token", body: "Stand der Projekte, Risiken, nächste Schritte.", organizer: { name: "Anna Becker", email: "anna@mirranet.de" }, attendees: [{ name: "Niklas Linz", email: "niklas@mirranet.de", status: "none" }, { name: "Max Schmidt", email: "max@mirranet.de", status: "accepted" }, { name: "Sophie Berger", email: "sophie@mirranet.de", status: "tentative" }] }, isOrganizer: false };
      case "POST /event/respond":
        demoRsvp[Number(b.id)] = String(b.response);
        return { ok: true };
      case "GET /settings":
        return { meet: demoPrefs, meetBlocked: demoBlocked };
      case "POST /settings":
        Object.assign(demoPrefs, b.meet ?? {});
        return { ok: true };
      case "POST /chat/block": {
        const em = String(b.email);
        const i = demoBlocked.findIndex((x) => x.email === em);
        if (b.block && i < 0) demoBlocked.push({ id: 99, name: em.split("@")[0].replace(/^./, (c) => c.toUpperCase()), email: em });
        if (!b.block && i >= 0) demoBlocked.splice(i, 1);
        return { ok: true, blocked: !!b.block };
      }
      case "GET /chat/files": {
        const pictures = q.get("pictures") === "1";
        const files = (messages[Number(q.get("chat"))] ?? []).filter((m) => m.file && m.file.contentType.startsWith("image/") === pictures).reverse();
        return { files: structuredClone(files), more: false };
      }
      case "GET /chat/gif/search":
        return { enabled: true, search: false, gifs: [], next: 0 };
      case "GET /call":
        return { call: null };
      case "GET /meet/webinars":
        return { webinars: [{ id: 1, token: "demo-webinar", title: "Produktvorstellung Ondura 1.0", url: "https://mail.mirranet.de/meet/join/demo-webinar", spec: { start: now + 86_400 * 3, end: now + 86_400 * 3 + 3600, description: "", presenters: [], registration: true, qa: true }, registrations: 42 }] };
      case "GET /call/ice":
        return { iceServers: [] };
      case "POST /call/start":
        return { call: { id: 77, chat: Number(b.chat), video: !!b.video, started: now, startedBy: ME, members: [{ id: ME, name: people.me.name, email: people.me.email }], ringing: [], lobby: [] } };
      case "GET /call/attendance":
        return { attendance: [{ id: ME, name: people.me.name, email: people.me.email, joined: now - 1500, left: 0 }, { id: 3, name: people.max.name, email: people.max.email, joined: now - 1440, left: 0 }, { id: 4, name: people.sophie.name, email: people.sophie.email, joined: now - 1300, left: now - 300 }] };
      case "GET /chat/notes":
        return meetNotes;
      case "POST /chat/notes":
        meetNotes = { text: String(b.text), updated: Math.floor(Date.now() / 1000), by: people.me.name };
        return meetNotes;
      case "GET /call/rooms":
        return { main: 77, mainMembers: [{ id: ME, name: people.me.name, email: people.me.email }, { id: 3, name: people.max.name, email: people.max.email }, { id: 4, name: people.sophie.name, email: people.sophie.email }], rooms: [], until: 0, host: true };
      default:
        if (/^\/(site|cloud|collab|labels)/.test(path)) return sitesDemo(method, path, query, body);
        if (method === "POST") return { ok: true };
        throw new Error("Im Browser-Vorschaumodus nicht verfügbar.");
    }
  });
}
