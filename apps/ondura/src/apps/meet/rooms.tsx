// Breakout rooms of a call, as in the server's web app: the host puts the
// people of the main call into rooms (for a while, or until they close
// them); everyone talks there and comes back when the rooms close. The host
// stays in the main call, can visit any room and send a message to all.

import { useCallback, useEffect, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar, MessageBarBody, Option, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import type { CallPerson, MeetApi, Rooms } from "./api";
import type { CallSession } from "./call";

const useStyles = makeStyles({
  list: { display: "flex", flexDirection: "column", gap: "8px" },
  room: { display: "flex", flexDirection: "column", gap: "4px", padding: "8px 10px", borderRadius: tokens.borderRadiusMedium, border: `1px solid ${tokens.colorNeutralStroke2}` },
  row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  person: { display: "grid", gridTemplateColumns: "1fr 200px", gap: "8px", alignItems: "center" },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** Shuffles people into `n` rooms, as evenly as can be. */
export function shuffleInto(people: number[], n: number): number[] {
  const order = [...people];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const out: number[] = [];
  order.forEach((p, i) => (out[people.indexOf(p)] = i % n));
  return out;
}

export function RoomsDialog({ api, call, me, onClose }: { api: MeetApi; call: CallSession; me: number; onClose: () => void }) {
  const s = useStyles();
  const [rooms, setRooms] = useState<Rooms | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState(2);
  const [minutes, setMinutes] = useState(0);
  // The room of each person of the main call (-1: stays in the main call).
  const [plan, setPlan] = useState<Record<number, number>>({});
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const main = call.breakout?.main ?? call.id;

  const load = useCallback(async () => {
    try {
      const r = await api.rooms(main);
      setRooms(r);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [api, main]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const others: CallPerson[] = (rooms?.mainMembers ?? []).filter((p) => p.id !== me);
  // A plan for whoever has none yet (also people who just joined).
  useEffect(() => {
    if (!others.some((p) => plan[p.id] === undefined)) return;
    const fresh = others.filter((p) => plan[p.id] === undefined).map((p) => p.id);
    const slots = shuffleInto(fresh, count);
    setPlan((x) => ({ ...x, ...Object.fromEntries(fresh.map((id, i) => [id, slots[i]])) }));
  }, [others, plan, count]);

  const run = async (f: () => Promise<Rooms>) => {
    setBusy(true);
    try {
      const r = await f();
      setRooms((x) => ({ ...r, host: x?.host }));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const open = () =>
    run(() =>
      api.openRooms(
        main,
        Array.from({ length: count }, (_, i) => ({ name: tl("Raum {0}", i + 1), members: others.filter((p) => plan[p.id] === i).map((p) => p.id) })),
        minutes,
      ),
    );
  const live = !!rooms?.rooms.length;
  const until = rooms?.until ? new Date(rooms.until * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : "";
  const here = (id: number) => call.id === id;

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Breakout-Räume")}</DialogTitle>
          <DialogContent data-frame={!rooms ? "" : live ? "live" : "plan"} style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "65vh", overflowY: "auto" }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {!rooms ? (
              <Spinner />
            ) : live ? (
              <>
                {until && <Text>{tl("Die Räume schließen um {0}.", until)}</Text>}
                <div className={s.list}>
                  <div className={s.room}>
                    <div className={s.row} style={{ justifyContent: "space-between" }}>
                      <Text weight="semibold">{tl("Hauptanruf")}</Text>
                      {!here(rooms.main) && (
                        <Button size="small" disabled={busy} onClick={() => void run(() => api.moveTo(call.id, rooms.main))}>
                          {tl("Hingehen")}
                        </Button>
                      )}
                    </div>
                    <Text size={200} className={s.muted}>
                      {rooms.mainMembers.map((p) => p.name).join(", ") || tl("leer")}
                    </Text>
                  </div>
                  {rooms.rooms.map((r) => (
                    <div key={r.id} className={s.room}>
                      <div className={s.row} style={{ justifyContent: "space-between" }}>
                        <Text weight="semibold">{r.name}</Text>
                        {!here(r.id) && (
                          <Button size="small" disabled={busy} onClick={() => void run(() => api.moveTo(call.id, r.id))}>
                            {tl("Hingehen")}
                          </Button>
                        )}
                      </div>
                      <Text size={200} className={s.muted}>
                        {r.members.map((p) => p.name).join(", ") || tl("leer")}
                      </Text>
                    </div>
                  ))}
                </div>
                {rooms.host && (
                  <>
                    <div className={s.row}>
                      <Input style={{ flex: 1 }} value={text} placeholder={tl("Nachricht an alle Räume")} onChange={(_, d) => setText(d.value)} />
                      <Button disabled={!text.trim() || busy} onClick={() => void run(() => api.announce(main, text.trim())).then(() => setText(""))}>
                        {tl("Senden")}
                      </Button>
                    </div>
                  </>
                )}
              </>
            ) : rooms.host ? (
              <>
                <Text className={s.muted}>{tl("Verteilen Sie die Leute auf Räume; dort sprechen sie unter sich und kommen zurück, wenn Sie die Räume schließen. Sie bleiben im Hauptanruf und können jeden Raum besuchen.")}</Text>
                <div className={s.row}>
                  <Field label={tl("Räume")}>
                    <Input type="number" min={1} max={20} style={{ width: 90 }} value={String(count)} onChange={(_, d) => (setCount(Math.min(20, Math.max(1, Number(d.value) || 1))), setPlan({}))} />
                  </Field>
                  <Field label={tl("Schließen nach (Minuten, 0 = von Hand)")}>
                    <Input type="number" min={0} max={1440} style={{ width: 120 }} value={String(minutes)} onChange={(_, d) => setMinutes(Math.min(1440, Math.max(0, Number(d.value) || 0)))} />
                  </Field>
                  <Button style={{ alignSelf: "flex-end" }} onClick={() => setPlan({})}>
                    {tl("Mischen")}
                  </Button>
                </div>
                {!others.length && <Text>{tl("Noch niemand sonst ist im Anruf.")}</Text>}
                {others.map((p) => (
                  <div key={p.id} className={s.person}>
                    <Text truncate wrap={false}>
                      {p.name}
                    </Text>
                    <Dropdown size="small" value={plan[p.id] === -1 ? tl("Bleibt im Hauptanruf") : tl("Raum {0}", (plan[p.id] ?? 0) + 1)} selectedOptions={[String(plan[p.id] ?? 0)]} onOptionSelect={(_, d) => setPlan((x) => ({ ...x, [p.id]: Number(d.optionValue) }))}>
                      {Array.from({ length: count }, (_, i) => (
                        <Option key={i} value={String(i)}>
                          {tl("Raum {0}", i + 1)}
                        </Option>
                      ))}
                      <Option value="-1">{tl("Bleibt im Hauptanruf")}</Option>
                    </Dropdown>
                  </div>
                ))}
              </>
            ) : (
              <Text>{tl("Es sind keine Breakout-Räume offen.")}</Text>
            )}
          </DialogContent>
          <DialogActions>
            {rooms?.host && live && (
              <Button disabled={busy} onClick={() => void run(() => api.closeRooms(main))}>
                {tl("Räume schließen – alle zurück")}
              </Button>
            )}
            {rooms?.host && !live && (
              <Button appearance="primary" disabled={busy || !others.length} onClick={() => void open()}>
                {tl("Räume öffnen")}
              </Button>
            )}
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
