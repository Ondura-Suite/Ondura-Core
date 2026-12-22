// Managing a conversation like in Teams: the group picture, the people in it
// (adding with a share of the history, removing), scheduled messages and the
// preview card under a message with a link.

import { useEffect, useState } from "react";
import {
  Avatar,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Radio,
  RadioGroup,
  SpinButton,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Calendar20Regular, CalendarClock16Regular, Delete16Regular, Dismiss16Regular, Edit16Regular, Send16Regular } from "@fluentui/react-icons";
import { LOCALE, tl } from "../../lib/i18n";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";
import { PersonAvatar } from "../mail/personPhoto";
import { chatMdPlain } from "./chatfmt";
import { cutEnd } from "../../lib/linear";
import type { Chat, HistoryShare, LinkPreview, MeetApi, ScheduledMessage } from "./api";

const useStyles = makeStyles({
  member: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 4px", borderRadius: tokens.borderRadiusMedium, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  memberText: { display: "flex", flexDirection: "column", minWidth: 0, flex: 1 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  list: { maxHeight: "260px", overflowY: "auto", marginBottom: "12px" },
  strip: { display: "flex", flexDirection: "column", gap: "2px", margin: "0 16px 6px", padding: "6px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground3, fontSize: tokens.fontSizeBase200 },
  stripRow: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  card: {
    display: "flex",
    gap: "10px",
    marginTop: "6px",
    maxWidth: "420px",
    padding: "8px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderLeft: `3px solid ${tokens.colorBrandStroke1}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    textDecoration: "none",
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  cardImg: { width: "72px", height: "72px", objectFit: "cover", borderRadius: tokens.borderRadiusSmall, flexShrink: 0 },
  cardText: { display: "flex", flexDirection: "column", minWidth: 0, gap: "2px" },
  clamp: { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" },
  presets: { display: "flex", flexDirection: "column", gap: "6px", marginBottom: "12px" },
  preset: { justifyContent: "flex-start" },
});

/** Lets the person pick an image and makes it a small square JPEG (data URL). */
export function pickPicture(): Promise<string | null> {
  return new Promise((done) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/png,image/jpeg,image/webp,image/gif";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return done(null);
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        const n = 160;
        const c = document.createElement("canvas");
        c.width = n;
        c.height = n;
        const side = Math.min(img.width, img.height);
        c.getContext("2d")!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, n, n);
        URL.revokeObjectURL(url);
        done(c.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = () => (URL.revokeObjectURL(url), done(null));
      img.src = url;
    };
    input.click();
  });
}

/** The picture of a group, channel or meeting chat (its own picture if it has one). */
export function ChatAvatar({ chat, title, size }: { chat: Chat; title: string; size: 32 | 36 | 24 }) {
  if (chat.picture) return <Avatar image={{ src: chat.picture }} name={title} size={size} shape="square" />;
  if (chat.kind === "meeting") return <Avatar icon={<Calendar20Regular />} size={size} color="brand" shape="square" aria-label={title} />;
  return <Avatar name={chat.kind === "channel" ? `# ${title}` : title} size={size} color="colorful" shape="square" />;
}

/** Teams: "Manage people" / "Add people", with "Include chat history". */
export function PeopleDialog(p: {
  api: MeetApi;
  chat: Chat;
  me: number;
  /** "list": the people with the add field below; "add": only the add field. */
  mode: "list" | "add" | null;
  onClose: () => void;
  onChanged: () => void;
  /** A one-to-one chat turns into a new group. */
  onGroup: (emails: string[]) => Promise<void>;
  onPerson: (email: string) => void;
  report: (e: unknown) => void;
}) {
  const s = useStyles();
  const { chat } = p;
  const [add, setAdd] = useState("");
  const [history, setHistory] = useState<"none" | "days" | "all">("none");
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (p.mode) (setAdd(""), setHistory("none"), setDays(7));
  }, [p.mode]);
  const direct = chat.kind === "direct";
  const canRemove = chat.kind === "group";
  const others = chat.members.filter((m) => m.userId !== p.me);
  const submit = async () => {
    setBusy(true);
    try {
      const emails = addressesIn(add);
      if (direct) {
        p.onClose();
        await p.onGroup([...others.map((m) => m.email), ...emails]);
        return;
      }
      const share: HistoryShare = history === "all" ? "all" : history === "days" ? days : "none";
      for (const e of emails) await p.api.addMember(chat.id, e, share);
      setAdd("");
      p.onChanged();
      if (p.mode === "add") p.onClose();
    } catch (e) {
      p.report(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={p.mode !== null} onOpenChange={(_, d) => !d.open && p.onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{p.mode === "list" ? tl("Personen ({0})", chat.members.length) : tl("Personen hinzufügen")}</DialogTitle>
          <DialogContent>
            {p.mode === "list" && (
              <div className={s.list}>
                {chat.members.map((m) => (
                  <div key={m.userId} className={s.member}>
                    <PersonAvatar email={m.email} name={m.name || m.email} size={32} />
                    <span className={s.memberText}>
                      <Text truncate wrap={false}>
                        {m.name || m.email}
                        {m.userId === p.me ? ` ${tl("(Sie)")}` : ""}
                      </Text>
                      <Text className={s.muted} truncate wrap={false}>
                        {m.email}
                      </Text>
                    </span>
                    {!m.external && (
                      <Tooltip content={tl("Profil anzeigen")} relationship="label">
                        <Button size="small" appearance="subtle" onClick={() => (p.onClose(), p.onPerson(m.email))}>
                          {tl("Profil")}
                        </Button>
                      </Tooltip>
                    )}
                    {canRemove && m.userId !== p.me && (
                      <Tooltip content={tl("Aus dem Chat entfernen")} relationship="label">
                        <Button
                          size="small"
                          appearance="subtle"
                          icon={<Dismiss16Regular />}
                          onClick={() => void p.api.removeMember(chat.id, m.userId).then(p.onChanged, p.report)}
                        />
                      </Tooltip>
                    )}
                  </div>
                ))}
              </div>
            )}
            {chat.kind !== "channel" && !chat.external && (
              <>
                <Field label={p.mode === "list" ? tl("Personen hinzufügen") : tl("Name oder E-Mail-Adresse")} hint={direct ? tl("Dafür wird ein neuer Gruppenchat begonnen.") : undefined}>
                  <RecipientInput value={add} onChange={setAdd} suggest={(q) => suggestOnduraPeople(p.api.key, q)} minChars={1} appearance="outline" autoFocus placeholder={tl("Name oder Adresse")} />
                </Field>
                {!direct && (
                  <Field label={tl("Chatverlauf einschließen")} style={{ marginTop: 12 }}>
                    <RadioGroup value={history} onChange={(_, d) => setHistory(d.value as typeof history)}>
                      <Radio value="none" label={tl("Keinen Verlauf einschließen")} />
                      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Radio value="days" label={tl("Verlauf der letzten Tage einschließen:")} />
                        <SpinButton size="small" min={1} max={365} value={days} style={{ width: 80 }} onChange={(_, d) => (setDays(Math.max(1, Math.min(365, Number(d.value ?? d.displayValue) || 1))), setHistory("days"))} />
                      </span>
                      <Radio value="all" label={tl("Gesamten Verlauf einschließen")} />
                    </RadioGroup>
                  </Field>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={p.onClose}>{p.mode === "list" ? tl("Schließen") : tl("Abbrechen")}</Button>
            {chat.kind !== "channel" && !chat.external && (
              <Button appearance="primary" disabled={!add.includes("@") || busy} onClick={() => void submit()}>
                {tl("Hinzufügen")}
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Tomorrow and next Monday at 9:00 (Teams offers the same two). */
function presets(): { label: string; at: Date }[] {
  const t = new Date();
  t.setDate(t.getDate() + 1);
  t.setHours(9, 0, 0, 0);
  const m = new Date();
  m.setDate(m.getDate() + (((8 - m.getDay()) % 7) || 7));
  m.setHours(9, 0, 0, 0);
  const when = (d: Date) => d.toLocaleString(LOCALE, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return [
    { label: tl("Morgen, {0}", when(t)), at: t },
    { label: tl("Nächsten Montag, {0}", when(m)), at: m },
  ];
}

export const scheduledWhen = (at: number) => new Date(at * 1000).toLocaleString(LOCALE, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Teams: "Schedule send" — pick when the message goes out. */
export function ScheduleDialog(p: { open: boolean; initial?: number; onClose: () => void; onPick: (at: number) => void }) {
  const s = useStyles();
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  useEffect(() => {
    if (!p.open) return;
    const d = p.initial ? new Date(p.initial * 1000) : presets()[0].at;
    setDate(localDate(d));
    setTime(localTime(d));
  }, [p.open, p.initial]);
  const at = date && time ? Math.floor(new Date(`${date}T${time}`).getTime() / 1000) : 0;
  const now = Date.now() / 1000;
  const ok = at > now + 30 && at < now + 365 * 86400;
  return (
    <Dialog open={p.open} onOpenChange={(_, d) => !d.open && p.onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Senden planen")}</DialogTitle>
          <DialogContent>
            {!p.initial && (
              <div className={s.presets}>
                {presets().map((x) => (
                  <Button key={x.label} className={s.preset} icon={<CalendarClock16Regular />} onClick={() => p.onPick(Math.floor(x.at.getTime() / 1000))}>
                    {x.label}
                  </Button>
                ))}
              </div>
            )}
            <Text weight="semibold">{tl("Benutzerdefinierte Uhrzeit")}</Text>
            <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <Field label={tl("Datum")} style={{ flex: 1 }}>
                <Input type="date" value={date} min={localDate(new Date())} onChange={(_, d) => setDate(d.value)} />
              </Field>
              <Field label={tl("Uhrzeit")} style={{ flex: 1 }}>
                <Input type="time" value={time} onChange={(_, d) => setTime(d.value)} />
              </Field>
            </div>
            {!!at && !ok && (
              <Text className={s.muted} style={{ display: "block", marginTop: 6, color: tokens.colorPaletteRedForeground1 }}>
                {tl("Wählen Sie einen Zeitpunkt in der Zukunft (höchstens ein Jahr).")}
              </Text>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={p.onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!ok} style={{ whiteSpace: "nowrap" }} onClick={() => p.onPick(at)}>
              {tl("Senden planen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The messages waiting to go out, above the composer. */
export function ScheduledStrip(p: { items: ScheduledMessage[]; onNow: (m: ScheduledMessage) => void; onMove: (m: ScheduledMessage) => void; onDelete: (m: ScheduledMessage) => void }) {
  const s = useStyles();
  if (!p.items.length) return null;
  return (
    <div className={s.strip}>
      {p.items.map((m) => (
        <div key={m.id} className={s.stripRow}>
          <CalendarClock16Regular style={{ flexShrink: 0 }} />
          <Text size={200} weight="semibold" style={{ flexShrink: 0 }}>
            {tl("Geplant für {0}", scheduledWhen(m.at))}
          </Text>
          <Text size={200} className={s.ellipsis} style={{ flex: 1 }}>
            {(m.fmt ? chatMdPlain(m.body) : m.body).replace(/\s+/g, " ")}
          </Text>
          <Tooltip content={tl("Jetzt senden")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Send16Regular />} onClick={() => p.onNow(m)} />
          </Tooltip>
          <Tooltip content={tl("Zeitpunkt ändern")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Edit16Regular />} onClick={() => p.onMove(m)} />
          </Tooltip>
          <Tooltip content={tl("Geplante Nachricht löschen")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={() => p.onDelete(m)} />
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

/** The first web address in a message (for its preview card). */
export function firstLink(text: string): string | null {
  const m = /https?:\/\/[^\s<>"'`)\]]+/.exec(text);
  return m ? cutEnd(m[0], ".,;:!?") : null;
}

const previews = new Map<string, Promise<LinkPreview>>();

/** Teams: the preview card under a message with a link (the server fetches it). */
export function LinkPreviewCard({ api, url, onOpen, onShown }: { api: MeetApi; url: string; onOpen: (url: string) => void; /** The card appeared (the list may keep to the bottom). */ onShown?: () => void }) {
  const s = useStyles();
  const [p, setP] = useState<LinkPreview | null>(null);
  useEffect(() => {
    let live = true;
    let q = previews.get(url);
    if (!q) {
      q = api.preview(url).catch(() => ({}));
      previews.set(url, q);
    }
    void q.then((r) => live && setP(r));
    return () => {
      live = false;
    };
  }, [api, url]);
  const shown = !!p?.title;
  useEffect(() => {
    if (shown) requestAnimationFrame(() => onShown?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  if (!p?.title) return null;
  let host = p.site || "";
  try {
    host ||= new URL(url).hostname;
  } catch {
    /* keep empty */
  }
  return (
    <div className={s.card} role="link" tabIndex={0} onClick={() => onOpen(url)} onKeyDown={(e) => e.key === "Enter" && onOpen(url)}>
      {p.image && <img className={s.cardImg} src={p.image} alt="" />}
      <span className={s.cardText}>
        <Text weight="semibold" className={s.clamp}>
          {p.title}
        </Text>
        {p.description && (
          <Text size={200} className={s.clamp}>
            {p.description}
          </Text>
        )}
        <Text size={100} className={s.muted}>
          {host}
        </Text>
      </span>
    </div>
  );
}
