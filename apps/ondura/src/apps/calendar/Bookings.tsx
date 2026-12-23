// Booking pages of the Ondura account: people pick
// a free time from the calendar through a link and book it; the booking
// becomes a meeting in the calendar. The pages live on the Ondura Server
// (`/api/v1/bookings`, see Ondura-Server `crates/server/src/bookings.rs`).

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Switch,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Add20Regular, ArrowLeft20Regular, CalendarClock20Regular, Copy20Regular, Delete20Regular, Dismiss16Regular, Globe20Regular } from "@fluentui/react-icons";
import { api, errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraAccounts, onduraApi, type OnduraAccount } from "../../lib/ondura";
import { askUser } from "../../shell/confirm";

export interface Service {
  id?: string;
  name: string;
  duration: number;
  description?: string;
  staff?: string[];
}

export interface BookingSpec {
  description: string;
  duration: number;
  step: number;
  buffer: number;
  horizon: number;
  notice: number;
  perDay: number;
  location: string;
  meet: boolean;
  enabled: boolean;
  /** Weekly hours: weekday (0 = Monday), from, to. */
  days: [number, string, string][];
  staff?: string[];
  pickStaff?: boolean;
  services?: Service[];
}

export interface Booking {
  id: number;
  name: string;
  email: string;
  note: string;
  start: number;
  end: number;
  /** The person who takes it, when not the page's owner. */
  staff?: string;
  service?: string;
}

/** Where somebody stands who is named in a page's team: only who agreed takes its bookings. */
export type Consent = "asked" | "yes" | "no" | "gone";

export interface BookingPage {
  id: number;
  title: string;
  spec: BookingSpec;
  token: string;
  url: string;
  created: number;
  bookings: Booking[];
  team?: { email: string; name: string | null; state: Consent }[];
}

/** A colleague's page that names this account in its team, with its own bookings there. */
export interface BookingTeam {
  id: number;
  title: string;
  owner: string;
  ownerEmail: string;
  state: Consent;
  url: string;
  bookings: Booking[];
}

export const newBookingSpec = (): BookingSpec => ({
  description: "",
  duration: 30,
  step: 30,
  buffer: 0,
  horizon: 30,
  notice: 2,
  perDay: 0,
  location: "",
  meet: true,
  enabled: true,
  days: [0, 1, 2, 3, 4].map((d) => [d, "09:00", "17:00"] as [number, string, string]),
});

/** Time ranges that end before they start (index into `days`). */
export const badRanges = (spec: BookingSpec) => spec.days.map((d, i) => (d[1] >= d[2] ? i : -1)).filter((i) => i >= 0);

const weekday = (i: number) => new Date(2024, 0, 1 + i).toLocaleDateString(LOCALE, { weekday: "long" });
const when = (b: Booking) => {
  const s = new Date(b.start * 1000);
  const e = new Date(b.end * 1000);
  return `${s.toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" })}, ${s.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}–${e.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}`;
};

const standing = (c: Consent) => (c === "yes" ? tl("nimmt Buchungen an") : c === "no" ? tl("nimmt keine Buchungen an") : c === "gone" ? tl("hat hier keinen Kalender") : tl("gefragt, noch keine Antwort"));

/** Colleagues who were asked and haven't answered. */
export const waitingFor = (p: BookingPage) =>
  (p.team ?? [])
    .filter((x) => x.state === "asked")
    .map((x) => x.name || x.email)
    .join(", ");

const useStyles = makeStyles({
  surface: { maxWidth: "760px", width: "95vw" },
  content: { display: "flex", flexDirection: "column", gap: "12px", maxHeight: "70vh", overflowY: "auto", paddingRight: "4px" },
  card: { display: "flex", flexDirection: "column", gap: "8px", padding: "12px 14px", borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke2}` },
  row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  booking: { display: "grid", gridTemplateColumns: "minmax(190px, 240px) 1fr auto", gap: "10px", alignItems: "center", padding: "6px 0", borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  day: { display: "grid", gridTemplateColumns: "120px 1fr auto", gap: "8px", alignItems: "center" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" },
});

/** Toolbar button of the calendar: the booking pages of the Ondura account. */
export function BookingsButton() {
  const [account, setAccount] = useState<OnduraAccount | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const load = () => void onduraAccounts().then((l) => setAccount(l.find((a) => a.mail) ?? null));
    load();
    window.addEventListener("ondura-accounts-changed", load);
    return () => window.removeEventListener("ondura-accounts-changed", load);
  }, []);
  if (!account) return null;
  return (
    <>
      <Button appearance="subtle" icon={<CalendarClock20Regular />} onClick={() => setOpen(true)} title={tl("Buchungsseiten")} aria-label={tl("Buchungsseiten")} />
      {open && <BookingsDialog account={account} onClose={() => setOpen(false)} />}
    </>
  );
}

export function BookingsDialog({ account, onClose }: { account: OnduraAccount; onClose: () => void }) {
  const s = useStyles();
  const [pages, setPages] = useState<BookingPage[] | null>(null);
  const [teams, setTeams] = useState<BookingTeam[]>([]);
  const [timeZone, setTimeZone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await onduraApi<{ pages: BookingPage[]; teams?: BookingTeam[]; timeZone: string }>(account.key, "GET", "/bookings");
      setPages(r.pages);
      setTeams(r.teams ?? []);
      setTimeZone(r.timeZone);
      setError(null);
    } catch (e) {
      // The browser preview has no server: a demo page.
      if (!isTauri) {
        const at = Math.floor(Date.now() / 3600_000) * 3600 + 86400;
        setPages([{ id: 1, title: "Beratung", spec: { ...newBookingSpec(), description: "30 Minuten zu Ihren Fragen" }, token: "demo", url: "https://mail.mirranet.de/book/demo", created: at, bookings: [{ id: 1, name: "Anna Becker", email: "anna@example.com", note: "Zum Angebot", start: at, end: at + 1800 }] }]);
        setTimeZone("Europe/Berlin");
        return;
      }
      setError(errorMessage(e));
      setPages([]);
    }
  }, [account.key]);
  useEffect(() => void load(), [load]);

  const save = async () => {
    if (!editing) return;
    if (badRanges(editing.spec).length) return setError(tl("Jeder Zeitraum braucht einen Beginn vor dem Ende."));
    setSaving(true);
    try {
      // Lines being typed (empty addresses, unnamed services) don't go out.
      const spec: BookingSpec = { ...editing.spec, staff: (editing.spec.staff ?? []).map((x) => x.trim()).filter(Boolean), services: (editing.spec.services ?? []).filter((x) => x.name.trim()) };
      await onduraApi(account.key, "POST", "/bookings", {}, { id: editing.id, title: editing.title.trim() || tl("Termin buchen"), spec });
      setEditing(null);
      setError(null);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (p: BookingPage) => {
    if (!(await askUser(tl("Die Buchungsseite „{0}“ löschen? Schon gebuchte Termine bleiben im Kalender.", p.title)))) return;
    try {
      await onduraApi(account.key, "POST", "/bookings/delete", {}, { id: p.id });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const cancel = async (b: Booking) => {
    if (!(await askUser(tl("Den Termin mit {0} absagen? Die Person bekommt eine Absage per E-Mail.", b.name), tl("Termin absagen")))) return;
    try {
      await onduraApi(account.key, "POST", "/bookings/cancel", {}, { id: b.id });
      setInfo(tl("Der Termin wurde abgesagt."));
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const answer = async (p: BookingTeam, join: boolean) => {
    try {
      await onduraApi(account.key, "POST", "/bookings/team", {}, { id: p.id, join });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const copy = (url: string) => void navigator.clipboard.writeText(url).then(() => setInfo(tl("Link kopiert: {0}", url)));

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody>
          <DialogTitle>
            {editing ? (
              <span className={s.row}>
                <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => (setEditing(null), setError(null))} aria-label={tl("Zurück")} />
                {editing.id ? tl("Buchungsseite bearbeiten") : tl("Neue Buchungsseite")}
              </span>
            ) : (
              tl("Buchungsseiten")
            )}
          </DialogTitle>
          <DialogContent className={s.content}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {info && !editing && (
              <MessageBar intent="success">
                <MessageBarBody>{info}</MessageBarBody>
              </MessageBar>
            )}
            {editing ? (
              <PageEditor value={editing} timeZone={timeZone} onChange={setEditing} />
            ) : !pages ? (
              <Spinner />
            ) : (
              <>
                <Text className={s.muted}>{tl("Über den Link einer Buchungsseite wählen andere eine freie Zeit in Ihrem Kalender und buchen sie. Der Termin landet als Besprechung in Ihrem Kalender, die Person bekommt eine Einladung per E-Mail.")}</Text>
                {teams
                  .filter((p) => p.state === "asked")
                  .map((p) => (
                    <TeamCard key={p.id} page={p} onAnswer={answer} onCancel={cancel} />
                  ))}
                {!pages.length && <Text>{tl("Noch keine Buchungsseiten.")}</Text>}
                {pages.map((p) => (
                  <div key={p.id} className={s.card}>
                    <div className={s.row} style={{ justifyContent: "space-between" }}>
                      <div>
                        <Text weight="semibold" size={400} block>
                          {p.title}
                        </Text>
                        <Text size={200} className={s.muted}>
                          {tl("{0} Minuten", p.spec.duration)} · {p.bookings.length === 1 ? tl("1 anstehender Termin") : tl("{0} anstehende Termine", p.bookings.length)}
                          {p.spec.enabled === false ? ` · ${tl("nimmt keine Buchungen an")}` : ""}
                        </Text>
                        {waitingFor(p) && (
                          <Text size={200} className={s.muted} block>
                            {tl("Noch keine Antwort: {0}", waitingFor(p))}
                          </Text>
                        )}
                      </div>
                      <div className={s.row}>
                        <Tooltip content={tl("Link kopieren")} relationship="label">
                          <Button size="small" appearance="subtle" icon={<Copy20Regular />} onClick={() => copy(p.url)} />
                        </Tooltip>
                        <Tooltip content={tl("Im Browser öffnen")} relationship="label">
                          <Button size="small" appearance="subtle" icon={<Globe20Regular />} onClick={() => void api.openExternal(p.url)} />
                        </Tooltip>
                        <Button size="small" onClick={() => (setEditing({ id: p.id, title: p.title, spec: JSON.parse(JSON.stringify(p.spec)) as BookingSpec, team: p.team }), setInfo(null))}>
                          {tl("Bearbeiten")}
                        </Button>
                        <Tooltip content={tl("Löschen")} relationship="label">
                          <Button size="small" appearance="subtle" icon={<Delete20Regular />} onClick={() => void remove(p)} />
                        </Tooltip>
                      </div>
                    </div>
                    <BookingRows bookings={p.bookings} onCancel={cancel} />
                  </div>
                ))}
                {teams.some((p) => p.state !== "asked") && <Text weight="semibold">{tl("Seiten von Kollegen")}</Text>}
                {teams
                  .filter((p) => p.state !== "asked")
                  .map((p) => (
                    <TeamCard key={p.id} page={p} onAnswer={answer} onCancel={cancel} />
                  ))}
              </>
            )}
          </DialogContent>
          <DialogActions>
            {editing ? (
              <>
                <Button onClick={() => (setEditing(null), setError(null))}>{tl("Abbrechen")}</Button>
                <Button appearance="primary" disabled={saving} onClick={() => void save()}>
                  {tl("Speichern")}
                </Button>
              </>
            ) : (
              <>
                <Button icon={<Add20Regular />} onClick={() => (setEditing({ title: "", spec: newBookingSpec() }), setInfo(null))}>
                  {tl("Neue Buchungsseite")}
                </Button>
                <Button appearance="primary" onClick={onClose}>
                  {tl("Schließen")}
                </Button>
              </>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function BookingRows({ bookings, onCancel }: { bookings: Booking[]; onCancel: (b: Booking) => Promise<void> }) {
  const s = useStyles();
  return bookings.map((b) => (
    <div key={b.id} className={s.booking}>
      <Text size={300}>{when(b)}</Text>
      <div>
        {(b.service || b.staff) && (
          <Text weight="semibold" size={200} block>
            {[b.service, b.staff].filter(Boolean).join(" · ")}
          </Text>
        )}
        <Text size={300} block>
          {b.name} &lt;{b.email}&gt;
        </Text>
        {b.note && (
          <Text size={200} className={s.muted} block>
            {b.note}
          </Text>
        )}
      </div>
      <Button size="small" onClick={() => void onCancel(b)}>
        {tl("Termin absagen")}
      </Button>
    </div>
  ));
}

/** A colleague's page: the question whether to take its bookings, and the way out again. */
function TeamCard({ page, onAnswer, onCancel }: { page: BookingTeam; onAnswer: (p: BookingTeam, join: boolean) => Promise<void>; onCancel: (b: Booking) => Promise<void> }) {
  const s = useStyles();
  const who = page.owner || page.ownerEmail;
  return (
    <div className={s.card} style={page.state === "asked" ? { borderColor: tokens.colorBrandStroke1 } : undefined}>
      <div>
        <Text weight="semibold" size={400} block>
          {page.title}
        </Text>
        <Text size={200} className={s.muted} block>
          {page.state === "yes" ? tl("Sie nehmen über diese Seite von {0} Buchungen an.", who) : page.state === "no" ? tl("Sie nehmen über diese Seite von {0} keine Buchungen an.", who) : tl("{0} möchte, dass Sie über diese Seite Buchungen annehmen.", who)}
          {page.state !== "yes" && ` ${tl("Wenn Sie zustimmen, sieht jeder mit dem Link, wann Sie frei sind, und kann Sie buchen. Einladungen gehen in Ihrem Namen hinaus.")}`}
        </Text>
      </div>
      <div className={s.row}>
        {page.state !== "yes" && (
          <Button size="small" appearance={page.state === "asked" ? "primary" : "secondary"} onClick={() => void onAnswer(page, true)}>
            {tl("Zustimmen")}
          </Button>
        )}
        {page.state !== "no" && (
          <Button size="small" onClick={() => void onAnswer(page, false)}>
            {page.state === "yes" ? tl("Nicht mehr annehmen") : tl("Ablehnen")}
          </Button>
        )}
        <Button size="small" appearance="subtle" icon={<Globe20Regular />} onClick={() => void api.openExternal(page.url)}>
          {tl("Im Browser öffnen")}
        </Button>
      </div>
      <BookingRows bookings={page.bookings} onCancel={onCancel} />
    </div>
  );
}

function Num({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <Field label={label}>
      <Input type="number" min={min} max={max} value={String(value)} onChange={(_, d) => onChange(Math.min(max, Math.max(min, Math.round(Number(d.value) || 0))))} />
    </Field>
  );
}

interface Editing {
  id?: number;
  title: string;
  spec: BookingSpec;
  /** The team as last saved, with everyone's answer. */
  team?: BookingPage["team"];
}

function PageEditor({ value, timeZone, onChange }: { value: Editing; timeZone: string; onChange: (v: Editing) => void }) {
  const s = useStyles();
  const spec = value.spec;
  const set = (patch: Partial<BookingSpec>) => onChange({ ...value, spec: { ...spec, ...patch } });
  const bad = useMemo(() => new Set(badRanges(spec)), [spec]);
  const services = spec.services ?? [];
  const staff = spec.staff ?? [];
  const setService = (i: number, patch: Partial<Service>) => set({ services: services.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <div className={s.card}>
        <Field label={tl("Titel")} required>
          <Input value={value.title} placeholder={tl("z. B. Beratung")} onChange={(_, d) => onChange({ ...value, title: d.value })} />
        </Field>
        <Field label={tl("Beschreibung (optional)")}>
          <Textarea resize="vertical" rows={2} value={spec.description} onChange={(_, d) => set({ description: d.value })} />
        </Field>
        <Switch checked={spec.enabled} label={spec.enabled ? tl("Nimmt Buchungen an") : tl("Nimmt keine Buchungen an")} onChange={(_, d) => set({ enabled: d.checked })} />
      </div>
      <div className={s.card}>
        <Text weight="semibold">{tl("Termin")}</Text>
        <div className={s.grid}>
          <Num label={tl("Dauer (Minuten)")} value={spec.duration} min={5} max={480} onChange={(v) => set({ duration: v })} />
          <Num label={tl("Beginn alle (Minuten)")} value={spec.step} min={5} max={480} onChange={(v) => set({ step: v })} />
          <Num label={tl("Frei davor und danach (Minuten)")} value={spec.buffer} min={0} max={240} onChange={(v) => set({ buffer: v })} />
        </div>
        <Field label={tl("Ort (optional)")}>
          <Input value={spec.location} onChange={(_, d) => set({ location: d.value })} />
        </Field>
        <Checkbox checked={spec.meet} label={tl("Ondura-Meet-Link hinzufügen")} onChange={(_, d) => set({ meet: !!d.checked })} />
      </div>
      <div className={s.card}>
        <Text weight="semibold">{tl("Buchbare Zeiten")}</Text>
        <Text size={200} className={s.muted}>
          {tl("Zeiten in {0}. Was schon in Ihrem Kalender steht, wird ausgelassen.", timeZone || "UTC")}
        </Text>
        {[0, 1, 2, 3, 4, 5, 6].map((d) => {
          const ranges = spec.days.map((x, i) => [x, i] as const).filter(([x]) => x[0] === d);
          return (
            <div key={d} className={s.day}>
              <Text>{weekday(d)}</Text>
              <div className={s.row}>
                {!ranges.length && <Text className={s.muted}>{tl("nicht buchbar")}</Text>}
                {ranges.map(([x, i]) => (
                  <span key={i} className={s.row} style={{ gap: 4 }}>
                    <Input type="time" size="small" value={x[1]} style={bad.has(i) ? { outline: `2px solid ${tokens.colorPaletteRedBorder2}` } : undefined} onChange={(_, v) => set({ days: spec.days.map((y, j) => (j === i ? [y[0], v.value, y[2]] : y)) })} />
                    –
                    <Input type="time" size="small" value={x[2]} style={bad.has(i) ? { outline: `2px solid ${tokens.colorPaletteRedBorder2}` } : undefined} onChange={(_, v) => set({ days: spec.days.map((y, j) => (j === i ? [y[0], y[1], v.value] : y)) })} />
                    <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Entfernen")} onClick={() => set({ days: spec.days.filter((_, j) => j !== i) })} />
                  </span>
                ))}
              </div>
              <Tooltip content={tl("Zeiten hinzufügen")} relationship="label">
                <Button size="small" appearance="subtle" icon={<Add20Regular />} onClick={() => set({ days: [...spec.days, [d, ranges.length ? ranges[ranges.length - 1][0][2] : "09:00", ranges.length ? "18:00" : "17:00"]] })} />
              </Tooltip>
            </div>
          );
        })}
      </div>
      <div className={s.card}>
        <Text weight="semibold">{tl("Team und Leistungen")}</Text>
        <Field label={tl("Personen, die Buchungen annehmen (Adressen, eine pro Zeile; leer: nur Sie)")}>
          <Textarea
            resize="vertical"
            rows={Math.max(2, staff.length + 1)}
            value={staff.join("\n")}
            onChange={(_, d) =>
              set({
                staff: d.value
                  .split("\n")
                  .map((x) => x.trim())
                  .filter((x, i, all) => x || i === all.length - 1),
              })
            }
          />
        </Field>
        {(value.team ?? []).map((x) => (
          <Text key={x.email} size={200} block>
            {x.name || x.email} <span className={s.muted}>· {standing(x.state)}</span>
          </Text>
        ))}
        <Text size={200} className={s.muted}>
          {tl("Kollegen werden zuerst gefragt und nehmen Buchungen an, sobald sie zustimmen.")}
        </Text>
        {staff.filter(Boolean).length > 1 && <Checkbox checked={!!spec.pickStaff} label={tl("Man wählt, bei wem man bucht")} onChange={(_, d) => set({ pickStaff: !!d.checked })} />}
        <Text size={200} className={s.muted}>
          {tl("Leistungen (leer: eine Terminart wie oben)")}
        </Text>
        {services.map((sv, i) => (
          <div key={i} className={s.card}>
            <div className={s.row}>
              <Input style={{ flex: 1 }} placeholder={tl("Name, z. B. Erstberatung")} value={sv.name} onChange={(_, d) => setService(i, { name: d.value })} />
              <Input type="number" min={5} max={480} style={{ width: 100 }} value={String(sv.duration)} title={tl("Dauer (Minuten)")} onChange={(_, d) => setService(i, { duration: Math.min(480, Math.max(5, Number(d.value) || spec.duration)) })} />
              <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label={tl("Entfernen")} onClick={() => set({ services: services.filter((_, j) => j !== i) })} />
            </div>
            <Input placeholder={tl("Beschreibung (optional)")} value={sv.description ?? ""} onChange={(_, d) => setService(i, { description: d.value })} />
            {staff.filter(Boolean).length > 1 && (
              <div className={s.row}>
                <Text size={200} className={s.muted}>
                  {tl("Angeboten von:")}
                </Text>
                {staff.filter(Boolean).map((e) => (
                  <Checkbox key={e} label={e} checked={(sv.staff ?? []).includes(e)} onChange={(_, d) => setService(i, { staff: d.checked ? [...(sv.staff ?? []), e] : (sv.staff ?? []).filter((x) => x !== e) })} />
                ))}
                <Text size={200} className={s.muted}>
                  {tl("(nichts angehakt: alle)")}
                </Text>
              </div>
            )}
          </div>
        ))}
        <Button icon={<Add20Regular />} style={{ alignSelf: "flex-start" }} onClick={() => set({ services: [...services, { name: "", duration: spec.duration }] })}>
          {tl("Leistung hinzufügen")}
        </Button>
      </div>
      <div className={s.card}>
        <Text weight="semibold">{tl("Einstellungen")}</Text>
        <div className={s.grid}>
          <Num label={tl("Buchbar ab (Stunden vorher)")} value={spec.notice} min={0} max={720} onChange={(v) => set({ notice: v })} />
          <Num label={tl("Buchbar bis (Tage im Voraus)")} value={spec.horizon} min={1} max={365} onChange={(v) => set({ horizon: v })} />
          <Num label={tl("Höchstens pro Tag (0 = beliebig)")} value={spec.perDay} min={0} max={100} onChange={(v) => set({ perDay: v })} />
        </div>
      </div>
    </>
  );
}
