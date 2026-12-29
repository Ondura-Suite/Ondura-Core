// Webinars of Ondura Meet (see the server's `webinars.rs`): a meeting with a
// time, a description and presenters; everyone else joins as an attendee
// who watches and listens. People outside can register first; questions go
// into a Q&A that everyone sees and votes on and presenters mark as
// answered or hide.

import { useCallback, useEffect, useState } from "react";
import {
  Badge,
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
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Add20Regular, ArrowLeft20Regular, CheckmarkCircle16Regular, Copy20Regular, EyeOff16Regular, People20Regular, ThumbLike16Filled, ThumbLike16Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import type { MeetApi, Question, Webinar, WebinarSpec } from "./api";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";

const useStyles = makeStyles({
  list: { display: "flex", flexDirection: "column", gap: "8px" },
  card: { display: "flex", flexDirection: "column", gap: "4px", padding: "10px 12px", borderRadius: tokens.borderRadiusMedium, border: `1px solid ${tokens.colorNeutralStroke2}` },
  row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  grid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" },
  q: { display: "flex", flexDirection: "column", gap: "4px", padding: "8px 10px", borderRadius: "10px", backgroundColor: "#2a2a35", color: "#fff" },
  qAnswered: { opacity: 0.65 },
  qTools: { display: "flex", gap: "4px", alignItems: "center", flexWrap: "wrap" },
  qBtn: { minWidth: 0, color: "#ddd", ":hover": { color: "#fff", backgroundColor: "#3d3d4a" } },
});

const when = (unix: number) => new Date(unix * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" });
/** A `datetime-local` value for a unix time. */
const localValue = (unix: number) => {
  const d = new Date(unix * 1000);
  const pad = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** One's own webinars: plan one, copy its link, see who registered. */
export function WebinarsDialog({ api, onClose }: { api: MeetApi; onClose: () => void }) {
  const s = useStyles();
  const [list, setList] = useState<Webinar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [form, setForm] = useState<{ title: string; spec: WebinarSpec } | null>(null);
  const [regs, setRegs] = useState<{ webinar: Webinar; people: { id: number; name: string; email: string; created: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Further presenters, as typed ("Name <address>, …"). */
  const [presenters, setPresenters] = useState("");
  const load = useCallback(async () => {
    try {
      setList((await api.webinars()).webinars.sort((a, b) => b.spec.start - a.spec.start));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
      setList([]);
    }
  }, [api]);
  useEffect(() => void load(), [load]);

  const fresh = () => {
    const start = Math.ceil(Date.now() / 3_600_000) * 3600 + 86_400;
    setForm({ title: "", spec: { start, end: start + 3600, description: "", presenters: [], registration: true, qa: true } });
    setPresenters("");
    setInfo(null);
  };
  const create = async () => {
    if (!form) return;
    setBusy(true);
    try {
      const r = await api.newWebinar(form.title.trim() || tl("Webinar"), { ...form.spec, presenters: addressesIn(presenters) });
      await navigator.clipboard.writeText(r.url).catch(() => {});
      setInfo(tl("Das Webinar ist geplant; der Link ist kopiert: {0}", r.url));
      setForm(null);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const showRegs = async (w: Webinar) => {
    try {
      setRegs({ webinar: w, people: (await api.registrations(w.token)).registrations });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const copy = (url: string) => void navigator.clipboard.writeText(url).then(() => setInfo(tl("Link kopiert: {0}", url)));
  const setSpec = (patch: Partial<WebinarSpec>) => form && setForm({ ...form, spec: { ...form.spec, ...patch } });

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 640, width: "95vw" }}>
        <DialogBody>
          <DialogTitle>
            {form || regs ? (
              <span className={s.row}>
                <Button appearance="subtle" icon={<ArrowLeft20Regular />} aria-label={tl("Zurück")} onClick={() => (setForm(null), setRegs(null))} />
                {form ? tl("Webinar planen") : tl("Anmeldungen – {0}", regs!.webinar.title)}
              </span>
            ) : (
              tl("Webinare")
            )}
          </DialogTitle>
          <DialogContent data-frame={form ? "form" : regs ? "regs" : list ? "list" : ""} style={{ display: "flex", flexDirection: "column", gap: 12, maxHeight: "65vh", overflowY: "auto" }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {info && !form && (
              <MessageBar intent="success">
                <MessageBarBody>{info}</MessageBarBody>
              </MessageBar>
            )}
            {form ? (
              <>
                <Field label={tl("Titel")} required>
                  <Input value={form.title} onChange={(_, d) => setForm({ ...form, title: d.value })} />
                </Field>
                <div className={s.grid}>
                  <Field label={tl("Beginn")}>
                    <Input
                      type="datetime-local"
                      value={localValue(form.spec.start)}
                      onChange={(_, d) => {
                        const start = Math.floor(new Date(d.value).getTime() / 1000);
                        if (start) setSpec({ start, end: start + Math.max(900, form.spec.end - form.spec.start) });
                      }}
                    />
                  </Field>
                  <Field label={tl("Ende")}>
                    <Input type="datetime-local" value={localValue(form.spec.end)} onChange={(_, d) => setSpec({ end: Math.floor(new Date(d.value).getTime() / 1000) || form.spec.end })} />
                  </Field>
                </div>
                <Field label={tl("Beschreibung (optional)")}>
                  <Textarea rows={3} value={form.spec.description} onChange={(_, d) => setSpec({ description: d.value })} />
                </Field>
                <Field label={tl("Weitere Vortragende")} hint={tl("Sie selbst tragen immer vor. Alle anderen sehen und hören zu.")}>
                  <RecipientInput value={presenters} onChange={setPresenters} suggest={(q) => suggestOnduraPeople(api.key, q)} minChars={1} appearance="outline" placeholder={tl("Name oder Adresse")} />
                </Field>
                <Checkbox checked={form.spec.registration} label={tl("Anmeldung nötig (Leute von außen melden sich mit Name und Adresse an und bekommen einen persönlichen Link)")} onChange={(_, d) => setSpec({ registration: !!d.checked })} />
                <Checkbox checked={form.spec.qa} label={tl("Fragen und Antworten")} onChange={(_, d) => setSpec({ qa: !!d.checked })} />
              </>
            ) : regs ? (
              <>
                {!regs.people.length && <Text>{tl("Noch niemand hat sich angemeldet.")}</Text>}
                <div className={s.list}>
                  {regs.people.map((p) => (
                    <div key={p.id} className={s.row} style={{ justifyContent: "space-between" }}>
                      <Text>
                        {p.name} &lt;{p.email}&gt;
                      </Text>
                      <Text size={200} className={s.muted}>
                        {when(p.created)}
                      </Text>
                    </div>
                  ))}
                </div>
              </>
            ) : !list ? (
              <Spinner />
            ) : (
              <>
                {!list.length && <Text>{tl("Noch keine Webinare. Planen Sie eines und teilen Sie den Link.")}</Text>}
                <div className={s.list}>
                  {list.map((w) => (
                    <div key={w.id} className={s.card}>
                      <div className={s.row} style={{ justifyContent: "space-between" }}>
                        <Text weight="semibold">{w.title}</Text>
                        {w.spec.end * 1000 < Date.now() && <Badge appearance="tint">{tl("vorbei")}</Badge>}
                      </div>
                      <Text size={200} className={s.muted}>
                        {when(w.spec.start)} – {new Date(w.spec.end * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}
                        {w.spec.registration ? ` · ${w.registrations === 1 ? tl("1 Anmeldung") : tl("{0} Anmeldungen", w.registrations)}` : ""}
                      </Text>
                      <div className={s.row}>
                        <Button size="small" icon={<Copy20Regular />} onClick={() => copy(w.url)}>
                          {tl("Link kopieren")}
                        </Button>
                        {w.spec.registration && (
                          <Button size="small" icon={<People20Regular />} onClick={() => void showRegs(w)}>
                            {tl("Anmeldungen")}
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </DialogContent>
          <DialogActions>
            {form ? (
              <>
                <Button onClick={() => setForm(null)}>{tl("Abbrechen")}</Button>
                <Button appearance="primary" disabled={busy || form.spec.end <= form.spec.start} onClick={() => void create()}>
                  {tl("Planen und Link kopieren")}
                </Button>
              </>
            ) : (
              <>
                {!regs && (
                  <Button icon={<Add20Regular />} onClick={fresh}>
                    {tl("Webinar planen")}
                  </Button>
                )}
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

/** Questions and answers beside a webinar: ask, vote; presenters mark them. */
export function QaPanel({ api, token, onError }: { api: MeetApi; token: string; onError: (e: unknown) => void }) {
  const s = useStyles();
  const [list, setList] = useState<Question[]>([]);
  const [presenter, setPresenter] = useState(false);
  const [text, setText] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await api.questions(token);
      setList(r.questions);
      setPresenter(r.presenter);
    } catch {
      /* tried again in a moment */
    }
  }, [api, token]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [load]);
  const act = (f: () => Promise<unknown>) => () => void f().then(load, onError);
  // Open questions first, by votes; answered ones after them.
  const sorted = [...list].sort((a, b) => Number(a.answered) - Number(b.answered) || b.votes - a.votes || a.at - b.at);
  return (
    <>
      <div data-list="questions" style={{ flex: 1, overflowY: "auto", padding: "0 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        {!sorted.length && <Text style={{ color: "#999" }}>{tl("Noch keine Fragen. Stellen Sie die erste.")}</Text>}
        {sorted.map((q) => (
          <div key={q.id} data-row={q.id} className={`${s.q} ${q.answered ? s.qAnswered : ""}`}>
            <Text size={200} style={{ color: "#bbb" }}>
              {q.author}
              {q.answered ? ` · ${tl("beantwortet")}` : ""}
              {q.hidden ? ` · ${tl("ausgeblendet")}` : ""}
            </Text>
            <Text style={{ color: "#fff", whiteSpace: "pre-wrap" }}>{q.text}</Text>
            <div className={s.qTools}>
              <Button size="small" appearance="subtle" className={s.qBtn} icon={q.voted ? <ThumbLike16Filled /> : <ThumbLike16Regular />} disabled={q.mine} onClick={act(() => api.voteQuestion(token, q.id))}>
                {String(q.votes)}
              </Button>
              {presenter && (
                <>
                  <Tooltip content={q.answered ? tl("Als offen markieren") : tl("Als beantwortet markieren")} relationship="label">
                    <Button size="small" appearance="subtle" className={s.qBtn} icon={<CheckmarkCircle16Regular />} onClick={act(() => api.markQuestion(token, q.id, { answered: !q.answered }))} />
                  </Tooltip>
                  <Tooltip content={q.hidden ? tl("Wieder zeigen") : tl("Ausblenden")} relationship="label">
                    <Button size="small" appearance="subtle" className={s.qBtn} icon={<EyeOff16Regular />} onClick={act(() => api.markQuestion(token, q.id, { hidden: !q.hidden }))} />
                  </Tooltip>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      <form
        style={{ padding: "10px 12px", display: "flex", gap: 6 }}
        onSubmit={(e) => {
          e.preventDefault();
          const t = text.trim();
          if (!t) return;
          setText("");
          void api.ask(token, t).then(load, onError);
        }}
      >
        <Input value={text} maxLength={1000} onChange={(_, d) => setText(d.value)} placeholder={tl("Frage stellen")} style={{ flex: 1 }} />
      </form>
    </>
  );
}
