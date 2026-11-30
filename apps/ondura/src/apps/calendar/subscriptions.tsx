// Calendars an Ondura account subscribes to on its server (published .ics
// addresses the server fetches every hour): shown read-only beside the
// account's calendars, also in the server's web app. Which of them are shown
// and their colours are kept on this computer.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody, Text } from "@fluentui/react-components";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { onduraApi } from "../../lib/ondura";
import type { CalEvent, Collection } from "../../lib/pim";

interface Subscription {
  id: number;
  name: string;
  url: string;
  fetched: number;
  error: string;
}

interface ServerEvent {
  uid: string;
  subject: string;
  location: string;
  start: number;
  end: number;
  allDay: boolean;
  isRecurring: boolean;
  occurrenceStart: number;
  busy: string;
  cancelled: boolean;
  description?: string;
}

const PREFIX = "sub:";
export const isSubscription = (id: string) => id.startsWith(PREFIX);
const HIDDEN_KEY = "ondura.calendar.subscriptions.hidden";
const COLOR_KEY = "ondura.calendar.subscriptions.colors";
const DEFAULT_COLOR = "#8764b8";

function readJson<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "") as T;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

const iso = (unix: number) => new Date(unix * 1000).toISOString().replace(".000Z", "Z");

/** An event of a subscribed calendar as one of this app's (read-only). */
export function eventOfSubscription(collectionId: string, accountId: string, e: ServerEvent): CalEvent {
  // All-day events: the server counts the days in UTC.
  const start = e.allDay ? `${iso(e.start).slice(0, 10)}T00:00:00Z` : iso(e.start);
  const end = e.allDay ? `${iso(e.end).slice(0, 10)}T00:00:00Z` : iso(e.end);
  return {
    id: `${collectionId}:${e.uid}:${e.occurrenceStart || e.start}`,
    collectionId,
    accountId,
    remoteId: e.uid,
    resourceId: e.uid,
    seriesId: null,
    title: e.subject,
    location: e.location,
    body: e.description ?? "",
    start,
    end,
    allDay: e.allDay,
    isRecurring: e.isRecurring,
    recurrence: null,
    rrule: null,
    reminderMinutes: null,
    showAs: e.busy === "free" ? "free" : e.busy === "tentative" ? "tentative" : "busy",
    organizer: null,
    attendees: [],
    isCancelled: e.cancelled,
    onlineMeetingUrl: null,
  } as CalEvent;
}

/** The subscriptions of the Ondura accounts (by mail account id → Ondura account key). */
export function useSubscriptions(onduraKeys: Record<string, string>, from: Date, to: Date, revision: number) {
  const [subs, setSubs] = useState<{ accountId: string; key: string; sub: Subscription }[]>([]);
  const [hidden, setHidden] = useState<string[]>(() => readJson(HIDDEN_KEY, []));
  const [colors, setColors] = useState<Record<string, string>>(() => readJson(COLOR_KEY, {}));
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let live = true;
    void Promise.all(
      Object.entries(onduraKeys).map(async ([accountId, key]) => {
        const r = await onduraApi<{ subscriptions: Subscription[] }>(key, "GET", "/calendar/subscriptions").catch(() => null);
        return (r?.subscriptions ?? []).map((sub) => ({ accountId, key, sub }));
      }),
    ).then((l) => live && setSubs(l.flat()));
    return () => {
      live = false;
    };
  }, [onduraKeys, tick]);

  const idOf = (s: { accountId: string; sub: Subscription }) => `${PREFIX}${s.accountId}:${s.sub.id}`;
  const collections = useMemo<Collection[]>(
    () => subs.map((s) => ({ id: idOf(s), accountId: s.accountId, remoteId: String(s.sub.id), kind: "calendar", name: s.sub.name, color: colors[idOf(s)] ?? DEFAULT_COLOR, readOnly: true, visible: !hidden.includes(idOf(s)), isDefault: false })),
    [subs, colors, hidden],
  );

  useEffect(() => {
    let live = true;
    const shown = subs.filter((s) => !hidden.includes(idOf(s)));
    // The server answers at most about two months at a time.
    const f = Math.floor(from.getTime() / 1000);
    const t = Math.min(Math.floor(to.getTime() / 1000), f + 62 * 86_400);
    void Promise.all(
      shown.map(async (s) => {
        const r = await onduraApi<{ events: ServerEvent[] }>(s.key, "GET", "/calendar/subscription/events", { id: String(s.sub.id), from: String(f), to: String(t) }).catch(() => null);
        return (r?.events ?? []).map((e) => eventOfSubscription(idOf(s), s.accountId, e));
      }),
    ).then((l) => live && setEvents(l.flat()));
    return () => {
      live = false;
    };
  }, [subs, hidden, from, to, revision]);

  return {
    collections,
    events,
    errors: Object.fromEntries(subs.filter((s) => s.sub.error).map((s) => [idOf(s), s.sub.error])),
    toggle: (id: string, visible: boolean) => {
      const next = visible ? hidden.filter((x) => x !== id) : [...hidden, id];
      setHidden(next);
      writeJson(HIDDEN_KEY, next);
    },
    setColor: (id: string, color: string) => {
      const next = { ...colors, [id]: color };
      setColors(next);
      writeJson(COLOR_KEY, next);
    },
    unsubscribe: async (id: string) => {
      const s = subs.find((x) => idOf(x) === id);
      if (!s) return;
      await onduraApi(s.key, "POST", "/calendar/subscription/delete", {}, { id: s.sub.id });
      reload();
    },
    subscribe: async (key: string, url: string, name: string) => {
      await onduraApi(key, "POST", "/calendar/subscription", {}, { url, name: name || undefined });
      reload();
    },
  };
}

/** Adds a published calendar (an .ics or webcal:// address) to the Ondura account. */
export function SubscribeDialog({ open, onSubscribe, onClose }: { open: boolean; onSubscribe: (url: string, name: string) => Promise<void>; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) (setUrl(""), setName(""), setError(null), setBusy(false));
  }, [open]);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubscribe(url.trim(), name.trim());
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Kalender abonnieren")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text size={200}>{tl("Ihr Ondura Server lädt den Kalender jede Stunde neu; er erscheint schreibgeschützt hier und in der Web-App.")}</Text>
            <Field label={tl("Adresse")} required>
              <Input value={url} autoFocus placeholder="https://… .ics / webcal://…" onChange={(_, d) => setUrl(d.value)} />
            </Field>
            <Field label={tl("Name (optional)")}>
              <Input value={name} onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && url.trim() && void go()} />
            </Field>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !url.trim()} onClick={() => void go()}>
              {tl("Abonnieren")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
