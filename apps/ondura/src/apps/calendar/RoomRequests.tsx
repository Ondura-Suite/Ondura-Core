// Room requests of an Ondura Server: people who look after a meeting room
// (its booking delegates) approve or decline requests that wait for them.

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, MessageBar, MessageBarBody, Text, tokens } from "@fluentui/react-components";
import { Building20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraApi, onduraFor } from "../../lib/ondura";
import type { Account } from "../../lib/types";

interface Request {
  item: number;
  room: string;
  organizer: string;
  subject: string;
  start: number;
  end: number;
  allDay: boolean;
  recurring: boolean;
  /** The Ondura account it was read with. */
  key: string;
}

const when = (r: Request) => {
  const s = new Date(r.start * 1000);
  const e = new Date(r.end * 1000);
  if (r.allDay) return s.toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" });
  return `${s.toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" })}, ${s.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}–${e.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}`;
};

/** Toolbar button with the waiting requests; nothing when there are none. */
export function RoomRequestsButton({ accounts }: { accounts: Account[] }) {
  const [list, setList] = useState<Request[]>([]);
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const emails = accounts.map((a) => a.email).join(",");
  const load = useCallback(async () => {
    const keys = new Set<string>();
    const out: Request[] = [];
    for (const email of emails.split(",").filter(Boolean)) {
      const o = await onduraFor(email).catch(() => null);
      if (!o || keys.has(o.key)) continue;
      keys.add(o.key);
      const r = await onduraApi<{ requests: Omit<Request, "key">[]; delegate: boolean }>(o.key, "GET", "/calendar/room-requests").catch(() => null);
      if (r?.delegate) out.push(...r.requests.map((x) => ({ ...x, key: o.key })));
    }
    setList(out.sort((a, b) => a.start - b.start));
  }, [emails]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 120_000);
    return () => clearInterval(t);
  }, [load]);
  const decide = async (r: Request, approve: boolean) => {
    try {
      await onduraApi(r.key, "POST", "/calendar/room-request", {}, { item: r.item, approve, comment: notes[r.item] ?? "" });
      setError(null);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (!list.length) return null;
  return (
    <>
      <Button appearance="subtle" icon={<Building20Regular />} onClick={() => setOpen(true)} title={tl("Raumanfragen")}>
        <Badge appearance="filled" color="danger" size="small">
          {list.length}
        </Badge>
      </Button>
      <Dialog open={open} onOpenChange={(_, d) => setOpen(d.open)}>
        <DialogSurface style={{ maxWidth: 600 }}>
          <DialogBody>
            <DialogTitle>{tl("Raumanfragen")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Text>{tl("Diese Besprechungen möchten einen Raum buchen, den Sie betreuen. Bis Sie entscheiden, ist der Raum vorläufig reserviert.")}</Text>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
              {list.map((r) => (
                <div key={`${r.key}-${r.item}`} style={{ display: "flex", flexDirection: "column", gap: 6, padding: 10, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}` }}>
                  <Text weight="semibold">
                    {r.subject || tl("(Ohne Titel)")}
                    {r.recurring ? " ↻" : ""}
                  </Text>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    {r.room} · {when(r)} · {tl("von {0}", r.organizer)}
                  </Text>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <Input size="small" style={{ flex: 1 }} placeholder={tl("Anmerkung (optional)")} value={notes[r.item] ?? ""} onChange={(_, d) => setNotes((n) => ({ ...n, [r.item]: d.value }))} />
                    <Button size="small" appearance="primary" onClick={() => void decide(r, true)}>
                      {tl("Genehmigen")}
                    </Button>
                    <Button size="small" onClick={() => void decide(r, false)}>
                      {tl("Ablehnen")}
                    </Button>
                  </div>
                </div>
              ))}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setOpen(false)}>{tl("Schließen")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}
