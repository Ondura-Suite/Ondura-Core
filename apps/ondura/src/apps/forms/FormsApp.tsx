// Ondura Formulare: surveys, registrations and quizzes on the Ondura Server.
// Every form lives on the server of the Ondura account; people answer through
// its link (in the browser, signed in or not, as the form allows) and the
// answers arrive there, so nothing is collected by mail or from files. The
// web app edits the same forms. Changes are saved as they are made.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Option,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowClockwise20Regular,
  ArrowDown20Regular,
  ArrowDownload20Regular,
  ArrowLeft20Regular,
  ArrowUp20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  Copy20Regular,
  Delete20Regular,
  Eye20Regular,
  FolderOpen20Regular,
  Globe20Regular,
  Link20Regular,
  Mail20Regular,
  MoreHorizontal20Regular,
  Star24Filled,
  Star24Regular,
  Table20Regular,
  Dismiss20Regular,
} from "@fluentui/react-icons";
import { api, errorMessage, isTauri } from "../../lib/api";
import { LANG, LOCALE, tl, tlc } from "../../lib/i18n";
import { guardClose, initialFile, setWindowTitle } from "../../lib/office";
import { openTextFile, pickSaveFile, readTextFile, saveFile, type FileFilter } from "../../lib/files";
import { type OnduraAccount } from "../../lib/ondura";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { useNotify } from "../../shell/notify";
import { splashDone } from "../../shell/splash";
import { OnduraRequired, useOnduraAccount } from "../../shell/onduraRequired";
import { formsApi, type FormsApi } from "./api";
import { installFormsDemo } from "./demo";
import {
  DEFAULT_COLOR,
  FORM_TEMPLATES,
  KINDS,
  KIND_LABEL,
  SCORED,
  THEME_COLORS,
  answerText,
  fromLegacy,
  laterSections,
  missingRequired,
  newQuestion,
  nextPage,
  pages,
  responseRows,
  summarize,
  toCsv,
  type Answer,
  type FileAnswer,
  type Form,
  type Kind,
  type Question,
  type Response,
  type Spec,
} from "./model";
import { askUser } from "../../shell/confirm";
import { TONES } from "../../shell/tones";
import { useRowIds } from "../../shell/motion";

const COLOR = TONES.forms.base;
const LEGACY: FileFilter = { name: tl("Ondura-Formular"), extensions: ["ondform"] };
const LAST_KEY = "ondura.forms.last";

type View = "questions" | "responses" | "share" | "preview";

const useStyles = makeStyles({
  root: { height: "100%", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  bar: { display: "flex", alignItems: "center", gap: "10px", padding: "4px 16px 8px", flexWrap: "wrap" },
  body: { flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 16px 48px" },
  col: { maxWidth: "780px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "12px" },
  wide: { maxWidth: "1040px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "16px" },
  card: { backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusXLarge, boxShadow: tokens.shadow4, padding: "18px 22px", display: "flex", flexDirection: "column", gap: "10px" },
  head: { overflow: "hidden", padding: 0 },
  band: { height: "10px" },
  headInner: { padding: "16px 22px 20px", display: "flex", flexDirection: "column", gap: "8px" },
  title: { fontSize: "24px", fontWeight: tokens.fontWeightSemibold },
  qHead: { display: "flex", gap: "8px", alignItems: "flex-start" },
  num: { fontWeight: tokens.fontWeightSemibold, paddingTop: "6px", minWidth: "22px" },
  opts: { display: "flex", flexDirection: "column", gap: "4px", paddingLeft: "30px" },
  opt: { display: "flex", gap: "6px", alignItems: "center" },
  row: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  muted: { color: tokens.colorNeutralForeground3 },
  swatch: { width: "26px", height: "26px", borderRadius: "50%", border: "none", cursor: "pointer" },
  swatchOn: { outline: `3px solid ${tokens.colorNeutralForeground1}`, outlineOffset: "2px" },
  bars: { display: "flex", flexDirection: "column", gap: "6px" },
  barRow: { display: "grid", gridTemplateColumns: "minmax(80px, 200px) 1fr 70px", gap: "10px", alignItems: "center", fontSize: tokens.fontSizeBase300 },
  barTrack: { height: "18px", borderRadius: "4px", backgroundColor: "rgba(127, 127, 127, 0.14)", overflow: "hidden" },
  big: { fontSize: "32px", fontWeight: tokens.fontWeightSemibold, lineHeight: 1.1 },
  texts: { display: "flex", flexDirection: "column", gap: "4px", maxHeight: "240px", overflowY: "auto" },
  textItem: { padding: "6px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2 },
  fillQ: { display: "flex", flexDirection: "column", gap: "8px" },
  err: { boxShadow: `0 0 0 2px ${tokens.colorPaletteRedBorder2}` },
  starBtn: { border: "none", background: "none", cursor: "pointer", padding: 0, color: "#c8c8c8" },
  scaleBtn: { minWidth: "38px" },
  tpls: { display: "flex", gap: "16px", flexWrap: "wrap" },
  tpl: { width: "170px", height: "110px", borderRadius: tokens.borderRadiusLarge, border: "2px solid transparent", backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow8, cursor: "pointer", display: "flex", flexDirection: "column", overflow: "hidden", padding: 0, fontFamily: "inherit", color: tokens.colorNeutralForeground1, ":hover": { border: `2px solid ${COLOR}` } },
  list: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: "14px" },
  item: { textAlign: "left", fontFamily: "inherit", color: tokens.colorNeutralForeground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusXLarge, backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow4, padding: 0, overflow: "hidden", cursor: "pointer", display: "flex", flexDirection: "column", ":hover": { boxShadow: tokens.shadow8 } },
  itemBody: { padding: "12px 14px", display: "flex", flexDirection: "column", gap: "4px" },
  empty: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "14px", textAlign: "center", padding: "24px" },
  likert: { overflowX: "auto" },
  table: { borderCollapse: "collapse", width: "100%", fontSize: tokens.fontSizeBase300, "& th, & td": { padding: "6px", textAlign: "center", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }, "& tbody th": { textAlign: "left", fontWeight: tokens.fontWeightRegular } },
  quiz: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 12px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2 },
  link: { fontFamily: "monospace", fontSize: tokens.fontSizeBase200, wordBreak: "break-all", padding: "8px 10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2 },
  saveState: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
});

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const colorOf = (f: { spec: Spec }) => f.spec.color || DEFAULT_COLOR;
const copy = (text: string) => navigator.clipboard.writeText(text);

// ------------------------------------------------------------ account --

export function FormsApp() {
  const s = useStyles();
  useEffect(() => {
    if (!isTauri) installFormsDemo();
  }, []);
  const account = useOnduraAccount();
  useEffect(() => {
    if (account !== undefined) setTimeout(splashDone, 50);
  }, [account]);
  useEffect(() => void setWindowTitle(tl("Ondura Formulare")), []);

  if (account === undefined) return <div className={s.root} />;
  if (!account)
    return (
      <div className={s.root}>
        <SuiteHeader appName={tlc("app", "Formulare")} logo="/forms.svg" />
        <OnduraRequired app="forms" />
      </div>
    );
  return <Forms key={account.key} account={account} />;
}

// --------------------------------------------------------------- list --

function Forms({ account }: { account: OnduraAccount }) {
  const s = useStyles();
  const notify = useNotify();
  const fapi = useMemo(() => formsApi(account.key), [account.key]);
  const [forms, setForms] = useState<Form[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Form | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      fapi.list().then(
        (l) => (setForms(l), setError(null), l),
        (e) => (setError(errorMessage(e)), [] as Form[]),
      ),
    [fapi],
  );

  /** An older form file (.ondform) goes to the server as a new form. */
  const importLegacy = useCallback(
    async (text: string, name: string) => {
      try {
        const { title, spec, answers } = fromLegacy(text);
        const f = await fapi.save(title, spec);
        notify(tl("Formular auf den Ondura Server übernommen"), answers ? tl("{0}: Die {1} Antworten aus der Datei bleiben in der Datei.", name, answers) : name, "success");
        void load();
        setOpen(f);
      } catch (e) {
        notify(tl("Übernehmen fehlgeschlagen"), errorMessage(e), "error");
      }
    },
    [fapi, load, notify],
  );

  useEffect(() => {
    void load().then((l) => {
      const file = initialFile();
      if (file) return void readTextFile(file).then((t) => importLegacy(t, file.split(/[\\/]/).pop() ?? file), (e) => notify(tl("Öffnen fehlgeschlagen"), errorMessage(e), "error"));
      const last = Number(sessionStorage.getItem(LAST_KEY));
      const f = last ? l.find((x) => x.id === last) : undefined;
      if (f) setOpen(f);
    });
    // Once, when the app starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    try {
      if (open) sessionStorage.setItem(LAST_KEY, String(open.id));
      else sessionStorage.removeItem(LAST_KEY);
    } catch {
      /* storage unavailable */
    }
  }, [open]);

  const create = async (template: string) => {
    setBusy(true);
    try {
      const { title, spec } = (FORM_TEMPLATES.find((t) => t.id === template) ?? FORM_TEMPLATES[0]).make();
      const f = await fapi.save(title, spec);
      setForms((l) => [f, ...(l ?? [])]);
      setOpen(f);
    } catch (e) {
      notify(tl("Das Formular konnte nicht angelegt werden"), errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (f: Form) => {
    if (!(await askUser(tl("Das Formular „{0}“ mit allen Antworten löschen?", f.title)))) return;
    try {
      await fapi.remove(f.id);
      setForms((l) => (l ?? []).filter((x) => x.id !== f.id));
    } catch (e) {
      notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const duplicate = async (f: Form) => {
    try {
      const c = await fapi.save(tl("{0} (Kopie)", f.title), clone(f.spec));
      setForms((l) => [c, ...(l ?? [])]);
      setOpen(c);
    } catch (e) {
      notify(tl("Kopieren fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const openFile = async () => {
    const f = await openTextFile([LEGACY]);
    if (f) await importLegacy(f.text, f.path?.split(/[\\/]/).pop() ?? tl("Datei"));
  };

  if (open)
    return (
      <div style={{ display: "contents" }} data-frame={open.id}>
        <Editor
          key={open.id}
          fapi={fapi}
          initial={open}
          onBack={(changed) => {
            setOpen(null);
            if (changed) setForms((l) => (l ?? []).map((x) => (x.id === changed.id ? changed : x)));
            void load();
          }}
        />
      </div>
    );

  const shown = (forms ?? []).filter((f) => !filter || f.title.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div style={{ display: "contents" }} data-frame="all">
      <div className={s.root}>
        <SuiteHeader appName={tlc("app", "Formulare")} logo="/forms.svg" searchPlaceholder={tl("Formulare suchen")} onSearch={setFilter} />
        <div className={s.body} data-part="">
          <div className={s.wide}>
            <Text size={500} weight="semibold">
              {tl("Neues Formular")}
            </Text>
            <div className={s.tpls}>
              {FORM_TEMPLATES.map((t) => {
                const f = t.make();
                return (
                  <button key={t.id} className={mergeClasses(s.tpl, "nx-lift")} disabled={busy} onClick={() => void create(t.id)}>
                    <div style={{ height: 30, backgroundColor: f.spec.color, flexShrink: 0 }} />
                    <div style={{ padding: "10px 12px", textAlign: "left", display: "flex", flexDirection: "column", gap: 4 }}>
                      <Text weight="semibold">{t.label()}</Text>
                      <Text size={200} className={s.muted}>
                        {f.spec.questions.length ? tl("{0} Fragen", f.spec.questions.length) : tl("Ohne Fragen")}
                      </Text>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className={s.row} style={{ justifyContent: "space-between", marginTop: 12 }}>
              <Text size={500} weight="semibold">
                {tl("Meine Formulare")}
              </Text>
              <div className={s.row}>
                <Tooltip content={tl("Ein Formular aus einer älteren Ondura-Version (.ondform) auf den Server übernehmen")} relationship="description">
                  <Button appearance="subtle" icon={<FolderOpen20Regular />} onClick={() => void openFile()}>
                    {tl("Formulardatei übernehmen")}
                  </Button>
                </Tooltip>
                <Button appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={() => void load()}>
                  {tl("Aktualisieren")}
                </Button>
              </div>
            </div>
            {error && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</Text>}
            {!forms && !error && <Spinner size="small" />}
            {forms && !shown.length && <Text className={s.muted}>{filter ? tl("Keine Formulare gefunden.") : tl("Noch keine Formulare. Legen Sie oben eines an, teilen Sie den Link und sehen Sie die Antworten hier.")}</Text>}
            <div className={s.list} data-list="forms" data-moves="grid">
              {shown.map((f) => (
                <div key={f.id} data-row={f.id} role="button" tabIndex={0} className={mergeClasses(s.item, "nx-lift")} onClick={() => setOpen(f)} onKeyDown={(e) => e.key === "Enter" && setOpen(f)}>
                  <div style={{ height: 8, backgroundColor: colorOf(f) }} />
                  <div className={s.itemBody}>
                    <Text weight="semibold" size={400} truncate wrap={false}>
                      {f.title || tl("Unbenanntes Formular")}
                    </Text>
                    <Text size={200} className={s.muted}>
                      {tl("{0} Fragen", f.spec.questions.filter((q) => q.k !== "section").length)} · {f.responses === 1 ? tl("1 Antwort") : tl("{0} Antworten", f.responses)}
                      {f.spec.open === false || (f.spec.closes && f.spec.closes * 1000 < Date.now()) ? ` · ${tl("geschlossen")}` : ""}
                      {f.spec.quiz ? ` · ${tl("Quiz")}` : ""}
                    </Text>
                    <Text size={200} className={s.muted}>
                      {tl("Geändert: {0}", new Date(f.updated * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" }))}
                    </Text>
                    <div className={s.row} onClick={(e) => e.stopPropagation()}>
                      <Button size="small" appearance="subtle" icon={<Link20Regular />} onClick={() => void copy(f.url).then(() => notify(tl("Link kopiert"), f.url, "success"))}>
                        {tl("Link kopieren")}
                      </Button>
                      <Menu>
                        <MenuTrigger disableButtonEnhancement>
                          <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label={tl("Weitere Aktionen")} />
                        </MenuTrigger>
                        <MenuPopover>
                          <MenuList>
                            <MenuItem icon={<Globe20Regular />} onClick={() => void api.openExternal(f.url)}>
                              {tl("Im Browser öffnen")}
                            </MenuItem>
                            <MenuItem icon={<Copy20Regular />} onClick={() => void duplicate(f)}>
                              {tl("Kopie anlegen")}
                            </MenuItem>
                            <MenuItem icon={<Delete20Regular />} onClick={() => void remove(f)}>
                              {tl("Löschen")}
                            </MenuItem>
                          </MenuList>
                        </MenuPopover>
                      </Menu>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- editor --

type SaveState = "saved" | "pending" | "saving" | "error";

function Editor({ fapi, initial, onBack }: { fapi: FormsApi; initial: Form; onBack: (changed: Form | null) => void }) {
  const s = useStyles();
  const notify = useNotify();
  const [form, setForm] = useState<Form>(initial);
  const [view, setView] = useState<View>(initial.responses ? "responses" : "questions");
  const [state, setState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState("");
  const formRef = useRef(form);
  formRef.current = form;
  const pending = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const color = colorOf(form);

  useEffect(() => void setWindowTitle(`${form.title} – ${tl("Ondura Formulare")}`), [form.title]);

  /** Saves the form now; the server's cleaned spec comes back (ids, limits). */
  const flush = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    if (!pending.current) return true;
    pending.current = false;
    setState("saving");
    const sent = formRef.current;
    try {
      const saved = await fapi.save(sent.title, sent.spec, sent.id);
      // Edits made while saving stay; the next save sends them.
      if (formRef.current === sent) setForm((f) => ({ ...f, spec: saved.spec, updated: saved.updated, url: saved.url }));
      setState(pending.current ? "pending" : "saved");
      setSaveError("");
      return true;
    } catch (e) {
      pending.current = true;
      setState("error");
      setSaveError(errorMessage(e));
      return false;
    }
  }, [fapi]);

  const update = useCallback(
    (fn: (f: Form) => Form) => {
      setForm((f) => fn(f));
      pending.current = true;
      setState("pending");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void flush(), 1200);
    },
    [flush],
  );
  const setSpec = useCallback((fn: (sp: Spec) => Spec) => update((f) => ({ ...f, spec: fn(f.spec) })), [update]);

  useEffect(() => guardClose(() => pending.current, async () => "save", flush), [flush]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flush]);

  const back = async () => {
    if (!(await flush()) && !(await askUser(tl("Die letzten Änderungen konnten nicht gespeichert werden. Trotzdem zurück?"), tl("Zurück")))) return;
    onBack(formRef.current);
  };

  // ------------------------------------------------------- answers --

  const [responses, setResponses] = useState<Response[] | null>(null);
  const [loadingAnswers, setLoadingAnswers] = useState(false);
  const loadResponses = useCallback(async () => {
    setLoadingAnswers(true);
    try {
      const r = await fapi.responses(form.id);
      setResponses(r.responses.slice().sort((a, b) => a.created - b.created));
      setForm((f) => ({ ...f, responses: r.responses.length }));
    } catch (e) {
      notify(tl("Antworten konnten nicht geladen werden"), errorMessage(e), "error");
    } finally {
      setLoadingAnswers(false);
    }
  }, [fapi, form.id, notify]);
  useEffect(() => void loadResponses(), [loadResponses]);
  // New answers arrive on the server; look again while the answers are shown.
  useEffect(() => {
    if (view !== "responses") return;
    const t = window.setInterval(() => document.visibilityState === "visible" && void loadResponses(), 20_000);
    return () => window.clearInterval(t);
  }, [view, loadResponses]);

  // ---------------------------------------------------------- view --

  let body: ReactNode;
  if (view === "responses") body = <ResponsesView form={form} fapi={fapi} responses={responses} loading={loadingAnswers} reload={loadResponses} />;
  else if (view === "share") body = <ShareView form={form} setSpec={setSpec} />;
  else if (view === "preview") body = <FillView key={JSON.stringify(form.spec)} title={form.title} spec={form.spec} />;
  else body = <QuestionsView form={form} update={update} setSpec={setSpec} />;

  const stateText = state === "saved" ? tl("Auf dem Server gespeichert") : state === "error" ? tl("Nicht gespeichert: {0}", saveError) : tl("Wird gespeichert …");
  return (
    <div className={s.root}>
      <SuiteHeader appName={tlc("app", "Formulare")} logo="/forms.svg" center={form.title} />
      <div className={s.bar} data-part="">
        <Tooltip content={tl("Alle Formulare")} relationship="label">
          <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => void back()} />
        </Tooltip>
        <TabList selectedValue={view} onTabSelect={(_, d) => setView(d.value as View)}>
          <Tab value="questions">{tl("Fragen")}</Tab>
          <Tab value="responses">{tl("Antworten ({0})", responses?.length ?? form.responses)}</Tab>
          <Tab value="share">{tl("Teilen und Einstellungen")}</Tab>
          <Tab value="preview" icon={<Eye20Regular />}>
            {tl("Vorschau")}
          </Tab>
        </TabList>
        <div style={{ flex: 1 }} />
        <span className={s.saveState} style={state === "error" ? { color: tokens.colorPaletteRedForeground1 } : undefined}>
          {stateText}
        </span>
        {state === "error" && (
          <Button size="small" onClick={() => void flush()}>
            {tl("Erneut versuchen")}
          </Button>
        )}
        <Button appearance="primary" icon={<Link20Regular />} onClick={() => void copy(form.url).then(() => notify(tl("Link kopiert"), form.url, "success"))} style={{ backgroundColor: COLOR }}>
          {tl("Link kopieren")}
        </Button>
      </div>
      <div className={s.body} style={{ background: `color-mix(in srgb, ${color} 7%, transparent)` }} data-part="" data-frame={`|${["questions", "responses", "share", "preview"].indexOf(view)}`} data-way="x">
        {body}
      </div>
    </div>
  );
}

// ---------------------------------------------------------- questions --

function QuestionsView({ form, update, setSpec }: { form: Form; update: (fn: (f: Form) => Form) => void; setSpec: (fn: (sp: Spec) => Spec) => void }) {
  const s = useStyles();
  const spec = form.spec;
  const color = colorOf(form);
  const qs = spec.questions;
  const setQ = (q: Question) => setSpec((sp) => ({ ...sp, questions: sp.questions.map((x) => (x.id === q.id ? q : x)) }));
  const addQ = (k: Kind) => {
    setSpec((sp) => ({ ...sp, questions: [...sp.questions, newQuestion(k, sp.questions)] }));
    setTimeout(() => document.getElementById("forms-end")?.scrollIntoView({ behavior: "smooth" }), 50);
  };
  const moveQ = (i: number, d: number) =>
    setSpec((sp) => {
      const j = i + d;
      if (j < 0 || j >= sp.questions.length) return sp;
      const list = [...sp.questions];
      [list[i], list[j]] = [list[j], list[i]];
      return { ...sp, questions: list };
    });
  let n = 0;
  return (
    <div className={s.col} data-list="questions">
      <div className={mergeClasses(s.card, s.head)}>
        <div className={s.band} style={{ backgroundColor: color }} />
        <div className={s.headInner}>
          <Input appearance="underline" className={s.title} value={form.title} onChange={(_, d) => update((f) => ({ ...f, title: d.value }))} input={{ style: { fontSize: 24, fontWeight: 600 } }} aria-label={tl("Titel des Formulars")} />
          <Textarea resize="vertical" placeholder={tl("Beschreibung des Formulars")} value={spec.description} onChange={(_, d) => setSpec((sp) => ({ ...sp, description: d.value }))} />
        </div>
      </div>
      {qs.map((q, i) => {
        if (q.k !== "section") n++;
        return (
          <QuestionEditor
            key={q.id}
            q={q}
            index={n}
            i={i}
            spec={spec}
            color={color}
            onChange={setQ}
            onMove={(d) => moveQ(i, d)}
            onDuplicate={() => setSpec((sp) => ({ ...sp, questions: [...sp.questions.slice(0, i + 1), { ...clone(q), id: newQuestion(q.k, sp.questions).id, go: undefined }, ...sp.questions.slice(i + 1)] }))}
            onDelete={() => setSpec((sp) => ({ ...sp, questions: sp.questions.filter((x) => x.id !== q.id) }))}
          />
        );
      })}
      {!qs.length && <Text className={s.muted}>{tl("Noch keine Fragen. Fügen Sie unten die erste hinzu.")}</Text>}
      <div id="forms-end" data-row="end" className={s.row}>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="primary" icon={<Add20Regular />} style={{ backgroundColor: color }}>
              {tl("Neue Frage")}
            </Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {KINDS.map((k) => (
                <MenuItem key={k} onClick={() => addQ(k)}>
                  {KIND_LABEL[k]()}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
        {(["choice", "text", "rating", "section"] as Kind[]).map((k) => (
          <Button key={k} appearance="subtle" onClick={() => addQ(k)}>
            {KIND_LABEL[k]()}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Lines({ value, onChange, placeholder, rows }: { value: string[]; onChange: (v: string[]) => void; placeholder: string; rows?: number }) {
  // Kept as typed (blank lines too) while editing; the list without them goes out.
  const [text, setText] = useState(value.join("\n"));
  const last = useRef(value.join("\n"));
  useEffect(() => {
    const v = value.join("\n");
    if (v !== last.current && v !== text.split("\n").map((l) => l.trim()).filter(Boolean).join("\n")) setText(v);
    last.current = v;
  }, [value, text]);
  return (
    <Textarea
      resize="vertical"
      rows={rows ?? Math.max(2, value.length + 1)}
      placeholder={placeholder}
      value={text}
      onChange={(_, d) => {
        setText(d.value);
        onChange(
          d.value
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

function QuestionEditor({ q, index, i, spec, color, onChange, onMove, onDuplicate, onDelete }: { q: Question; index: number; i: number; spec: Spec; color: string; onChange: (q: Question) => void; onMove: (d: number) => void; onDuplicate: () => void; onDelete: () => void }) {
  const s = useStyles();
  const later = laterSections(spec.questions, i);
  const last = i === spec.questions.length - 1;
  const opts = q.opts ?? [];
  const optIds = useRowIds(opts);
  const setOpt = (j: number, v: string) => onChange({ ...q, opts: opts.map((o, x) => (x === j ? v : o)) });
  const target = (value: string | undefined, usual: string, set: (v: string | undefined) => void) => (
    <Dropdown size="small" style={{ minWidth: 200 }} value={value === "end" ? tl("Formular beenden") : (later.find((x) => x.id === value)?.q ?? usual) || tl("Abschnitt")} selectedOptions={[value ?? ""]} onOptionSelect={(_, d) => set(d.optionValue || undefined)}>
      <Option value="">{usual}</Option>
      {later.map((x) => (
        <Option key={x.id} value={x.id} text={x.q || tl("Abschnitt")}>
          {tl("Weiter mit „{0}“", x.q || tl("Abschnitt"))}
        </Option>
      ))}
      <Option value="end">{tl("Formular beenden")}</Option>
    </Dropdown>
  );
  const kindPicker = (
    <Dropdown size="small" style={{ minWidth: 160 }} value={KIND_LABEL[q.k]()} selectedOptions={[q.k]} onOptionSelect={(_, d) => onChange(newQuestion(d.optionValue as Kind, spec.questions, q))}>
      {KINDS.map((k) => (
        <Option key={k} value={k}>
          {KIND_LABEL[k]()}
        </Option>
      ))}
    </Dropdown>
  );
  const tools = (
    <>
      <Tooltip content={tl("Nach oben")} relationship="label">
        <Button size="small" appearance="subtle" icon={<ArrowUp20Regular />} onClick={() => onMove(-1)} disabled={i === 0} />
      </Tooltip>
      <Tooltip content={tl("Nach unten")} relationship="label">
        <Button size="small" appearance="subtle" icon={<ArrowDown20Regular />} onClick={() => onMove(1)} disabled={last} />
      </Tooltip>
      <Tooltip content={tl("Duplizieren")} relationship="label">
        <Button size="small" appearance="subtle" icon={<Copy20Regular />} onClick={onDuplicate} />
      </Tooltip>
      <Tooltip content={tl("Löschen")} relationship="label">
        <Button size="small" appearance="subtle" icon={<Delete20Regular />} onClick={onDelete} />
      </Tooltip>
    </>
  );

  if (q.k === "section")
    return (
      <div data-row={q.id} className={s.card} style={{ borderTop: `4px solid ${color}`, marginTop: 12 }}>
        <div className={s.qHead}>
          <span className={s.num} style={{ color }}>
            §
          </span>
          <Input appearance="underline" style={{ flex: 1 }} placeholder={tl("Abschnittstitel")} value={q.q} onChange={(_, d) => onChange({ ...q, q: d.value })} input={{ style: { fontWeight: 600 } }} />
          {kindPicker}
        </div>
        <Textarea resize="vertical" rows={2} placeholder={tl("Text (optional)")} value={q.help ?? ""} onChange={(_, d) => onChange({ ...q, help: d.value || undefined })} />
        <div className={s.row} style={{ justifyContent: "space-between" }}>
          <div className={s.row}>
            <Text size={200}>{tl("Danach")}</Text>
            {target(q.next, tl("Nächster Abschnitt"), (v) => onChange({ ...q, next: v }))}
          </div>
          <div className={s.row}>{tools}</div>
        </div>
      </div>
    );

  const quiz = spec.quiz && SCORED.includes(q.k);
  return (
    <div data-row={q.id} data-frame={q.k} className={s.card} style={{ borderLeft: `4px solid ${color}` }}>
      <div className={s.qHead}>
        <span className={s.num}>{index}.</span>
        <Input appearance="underline" style={{ flex: 1 }} placeholder={tl("Frage")} value={q.q} onChange={(_, d) => onChange({ ...q, q: d.value })} />
        {kindPicker}
      </div>
      <Input size="small" appearance="underline" placeholder={tl("Beschreibung (optional)")} value={q.help ?? ""} onChange={(_, d) => onChange({ ...q, help: d.value || undefined })} />
      {(q.k === "choice" || q.k === "multi" || q.k === "ranking") && (
        <div className={s.opts} data-part="">
          {opts.map((o, j) => (
            <div key={j} data-row={`${q.id}/${optIds[j]}`} className={s.opt}>
              <span style={{ width: 16, color: tokens.colorNeutralForeground3 }}>{q.k === "multi" ? "☐" : q.k === "choice" ? "○" : `${j + 1}.`}</span>
              <Input size="small" style={{ flex: 1 }} value={o} onChange={(_, d) => setOpt(j, d.value)} onKeyDown={(e) => e.key === "Enter" && onChange({ ...q, opts: [...opts.slice(0, j + 1), "", ...opts.slice(j + 1)] })} />
              {q.go && later.length > 0 && q.k === "choice" && target(q.go[o], tl("Wie üblich"), (v) => onChange({ ...q, go: Object.fromEntries(Object.entries({ ...q.go, [o]: v }).filter(([, x]) => x)) as Record<string, string> }))}
              <Button size="small" appearance="subtle" icon={<Dismiss20Regular />} aria-label={tl("Option entfernen")} onClick={() => onChange({ ...q, opts: opts.filter((_, x) => x !== j) })} disabled={opts.length < (q.k === "ranking" ? 3 : 2)} />
            </div>
          ))}
          <div className={s.row}>
            <Button size="small" appearance="subtle" icon={<Add20Regular />} onClick={() => onChange({ ...q, opts: [...opts, tl("Option {0}", opts.length + 1)] })}>
              {tl("Option hinzufügen")}
            </Button>
            {(q.k === "choice" || q.k === "multi") && <Checkbox label={tl("„Sonstiges“ erlauben")} checked={!!q.other} onChange={(_, d) => onChange({ ...q, other: !!d.checked || undefined })} />}
            {q.k === "choice" && <Checkbox label={tl("Als Dropdown-Liste")} checked={!!q.drop} onChange={(_, d) => onChange({ ...q, drop: !!d.checked || undefined })} />}
            {q.k === "choice" && later.length > 0 && <Checkbox label={tl("Verzweigung je Antwort")} checked={!!q.go} onChange={(_, d) => onChange({ ...q, go: d.checked ? {} : undefined })} />}
          </div>
        </div>
      )}
      {q.k === "likert" && (
        <div className={s.row} style={{ alignItems: "flex-start" }} data-part="">
          <Field label={tl("Aussagen, eine pro Zeile")} style={{ flex: 1, minWidth: 220 }}>
            <Lines value={q.rows ?? []} onChange={(rows) => onChange({ ...q, rows })} placeholder={tl("Aussage")} />
          </Field>
          <Field label={tl("Stufen, eine pro Zeile")} style={{ flex: 1, minWidth: 220 }}>
            <Lines value={opts} onChange={(o) => onChange({ ...q, opts: o })} placeholder={tl("Stufe")} />
          </Field>
        </div>
      )}
      {q.k === "rating" && (
        <div className={s.row} data-part="">
          <Text size={200}>{tl("Anzahl der Sterne")}</Text>
          <Dropdown size="small" style={{ minWidth: 80 }} value={String(q.max ?? 5)} selectedOptions={[String(q.max ?? 5)]} onOptionSelect={(_, d) => onChange({ ...q, max: Number(d.optionValue) })}>
            {[3, 4, 5, 6, 7, 8, 9, 10].map((v) => (
              <Option key={v} value={String(v)}>
                {String(v)}
              </Option>
            ))}
          </Dropdown>
        </div>
      )}
      {q.k === "scale" && (
        <div className={s.row} data-part="">
          <Text size={200}>{tl("Von 0 bis")}</Text>
          <Dropdown size="small" style={{ minWidth: 80 }} value={String(q.max ?? 10)} selectedOptions={[String(q.max ?? 10)]} onOptionSelect={(_, d) => onChange({ ...q, max: Number(d.optionValue) })}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => (
              <Option key={v} value={String(v)}>
                {String(v)}
              </Option>
            ))}
          </Dropdown>
          <Input size="small" placeholder={tl("Beschriftung links")} value={q.lo ?? ""} onChange={(_, d) => onChange({ ...q, lo: d.value || undefined })} />
          <Input size="small" placeholder={tl("Beschriftung rechts")} value={q.hi ?? ""} onChange={(_, d) => onChange({ ...q, hi: d.value || undefined })} />
        </div>
      )}
      {q.k === "file" && (
        <div className={s.row} data-part="">
          <Text size={200}>{tl("Größte Datei (MB)")}</Text>
          <Input size="small" type="number" min={1} max={25} style={{ width: 90 }} value={String(q.max ?? 10)} onChange={(_, d) => onChange({ ...q, max: Math.min(25, Math.max(1, Number(d.value) || 10)) })} />
        </div>
      )}
      {quiz && <QuizEditor q={q} onChange={onChange} />}
      <div className={s.row} style={{ justifyContent: "flex-end" }}>
        <Switch label={tl("Erforderlich")} checked={!!q.req} onChange={(_, d) => onChange({ ...q, req: d.checked })} />
        {tools}
      </div>
    </div>
  );
}

function QuizEditor({ q, onChange }: { q: Question; onChange: (q: Question) => void }) {
  const s = useStyles();
  const opts = q.opts ?? [];
  let right: ReactNode;
  if (q.k === "choice")
    right = (
      <Dropdown size="small" placeholder={tl("Richtige Antwort wählen")} value={typeof q.ans === "string" ? q.ans : ""} selectedOptions={typeof q.ans === "string" ? [q.ans] : []} onOptionSelect={(_, d) => onChange({ ...q, ans: d.optionValue })}>
        {opts.map((o) => (
          <Option key={o} value={o}>
            {o}
          </Option>
        ))}
      </Dropdown>
    );
  else if (q.k === "multi") {
    const set = Array.isArray(q.ans) ? q.ans : [];
    right = (
      <div className={s.row}>
        {opts.map((o) => (
          <Checkbox key={o} label={o} checked={set.includes(o)} onChange={(_, d) => onChange({ ...q, ans: d.checked ? [...set, o] : set.filter((x) => x !== o) })} />
        ))}
      </div>
    );
  } else if (q.k === "number") right = <Input size="small" style={{ width: 140 }} value={q.ans === undefined ? "" : String(q.ans)} onChange={(_, d) => onChange({ ...q, ans: d.value.trim() === "" || isNaN(Number(d.value.replace(",", "."))) ? undefined : Number(d.value.replace(",", ".")) })} />;
  else right = <Lines value={Array.isArray(q.ans) ? q.ans : typeof q.ans === "string" ? [q.ans] : []} onChange={(v) => onChange({ ...q, ans: v.length ? v : undefined })} placeholder={tl("Akzeptierte Antworten, eine pro Zeile (Groß-/Kleinschreibung egal)")} rows={2} />;
  return (
    <div className={s.quiz}>
      <Field label={q.k === "multi" ? tl("Richtige Antworten") : tl("Richtige Antwort")}>{right}</Field>
      <div className={s.row}>
        <Field label={tl("Punkte")}>
          <Input size="small" type="number" min={0} max={1000} step={0.5} style={{ width: 100 }} value={String(q.pts ?? 1)} onChange={(_, d) => onChange({ ...q, pts: Math.max(0, Number(d.value) || 0) })} />
        </Field>
        <Field label={tl("Erklärung (wird mit dem Ergebnis gezeigt, optional)")} style={{ flex: 1, minWidth: 240 }}>
          <Input size="small" value={q.why ?? ""} onChange={(_, d) => onChange({ ...q, why: d.value || undefined })} />
        </Field>
      </div>
    </div>
  );
}

// -------------------------------------------------------------- share --

function ShareView({ form, setSpec }: { form: Form; setSpec: (fn: (sp: Spec) => Spec) => void }) {
  const s = useStyles();
  const notify = useNotify();
  const spec = form.spec;
  const closes = spec.closes ? new Date(spec.closes * 1000 - 1).toISOString().slice(0, 10) : "";
  const mail = () => {
    const subject = encodeURIComponent(form.title);
    const body = encodeURIComponent(`${spec.description ? spec.description + "\n\n" : ""}${tl("Bitte füllen Sie das Formular aus:")}\n${form.url}`);
    void api.openExternal(`mailto:?subject=${subject}&body=${body}`);
  };
  return (
    <div className={s.col}>
      <div className={s.card}>
        <Text weight="semibold" size={400}>
          {tl("Link zum Formular")}
        </Text>
        <Text className={s.muted}>{spec.who === "anyone" ? tl("Jede Person mit dem Link kann antworten, auch ohne Konto. Die Antworten kommen direkt auf Ihrem Ondura Server an.") : tl("Personen Ihrer Organisation antworten angemeldet über den Link. Die Antworten kommen direkt auf Ihrem Ondura Server an.")}</Text>
        <div className={s.link}>{form.url}</div>
        <div className={s.row}>
          <Button appearance="primary" icon={<Copy20Regular />} style={{ backgroundColor: colorOf(form) }} onClick={() => void copy(form.url).then(() => notify(tl("Link kopiert"), form.url, "success"))}>
            {tl("Link kopieren")}
          </Button>
          <Button icon={<Globe20Regular />} onClick={() => void api.openExternal(form.url)}>
            {tl("Im Browser öffnen")}
          </Button>
          <Button icon={<Mail20Regular />} onClick={mail}>
            {tl("Per E-Mail senden")}
          </Button>
        </div>
        <Text size={200} className={s.muted}>
          {tl("Zum Ausfüllen an diesem Computer (z. B. am Empfang) öffnen Sie den Link im Browser.")}
        </Text>
      </div>
      <div className={s.card}>
        <Text weight="semibold" size={400}>
          {tl("Wer antworten darf")}
        </Text>
        <Dropdown value={spec.who === "anyone" ? tl("Alle mit dem Link") : tl("Personen der Organisation (angemeldet)")} selectedOptions={[spec.who]} onOptionSelect={(_, d) => setSpec((sp) => ({ ...sp, who: d.optionValue === "anyone" ? "anyone" : "org" }))}>
          <Option value="org">{tl("Personen der Organisation (angemeldet)")}</Option>
          <Option value="anyone">{tl("Alle mit dem Link")}</Option>
        </Dropdown>
        <Switch checked={spec.once} label={tl("Eine Antwort pro Person (angemeldet)")} onChange={(_, d) => setSpec((sp) => ({ ...sp, once: d.checked }))} />
      </div>
      <div className={s.card}>
        <Text weight="semibold" size={400}>
          {tl("Antworten annehmen")}
        </Text>
        <Switch checked={spec.open} label={spec.open ? tl("Nimmt Antworten an") : tl("Geschlossen – keine neuen Antworten")} onChange={(_, d) => setSpec((sp) => ({ ...sp, open: d.checked }))} />
        <Field label={tl("Keine Antworten mehr nach dem")}>
          <Input type="date" style={{ maxWidth: 220 }} value={closes} onChange={(_, d) => setSpec((sp) => ({ ...sp, closes: d.value ? Math.floor(new Date(`${d.value}T23:59:59`).getTime() / 1000) + 1 : undefined }))} />
        </Field>
        <Switch checked={spec.notify} label={tl("Bei jeder Antwort benachrichtigen")} onChange={(_, d) => setSpec((sp) => ({ ...sp, notify: d.checked }))} />
        <Field label={tl("Text nach dem Absenden")}>
          <Input value={spec.thanks} placeholder={tl("Danke, Ihre Antwort wurde gesendet.")} onChange={(_, d) => setSpec((sp) => ({ ...sp, thanks: d.value }))} />
        </Field>
      </div>
      <div className={s.card}>
        <Text weight="semibold" size={400}>
          {tl("Quiz")}
        </Text>
        <Switch checked={spec.quiz} label={tl("Quiz: Fragen haben richtige Antworten und Punkte")} onChange={(_, d) => setSpec((sp) => ({ ...sp, quiz: d.checked, reveal: d.checked ? (sp.reveal ?? true) : sp.reveal }))} />
        {spec.quiz && (
          <div data-surface="bar" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Switch checked={spec.reveal !== false} label={tl("Nach dem Absenden Ergebnis und richtige Antworten zeigen")} onChange={(_, d) => setSpec((sp) => ({ ...sp, reveal: d.checked }))} />
            <Text size={200} className={s.muted}>
              {tl("Richtige Antworten und Punkte legen Sie bei Auswahl-, Mehrfachauswahl-, Zahl- und Textfragen unter „Fragen“ fest.")}
            </Text>
          </div>
        )}
      </div>
      <div className={s.card}>
        <Text weight="semibold" size={400}>
          {tl("Design")}
        </Text>
        <div className={s.row}>
          {THEME_COLORS.map((c) => (
            <button key={c} className={mergeClasses(s.swatch, "nx-press", colorOf(form) === c && s.swatchOn)} style={{ backgroundColor: c }} onClick={() => setSpec((sp) => ({ ...sp, color: c }))} aria-label={c} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------- responses --

function Bar({ label, count, base, color }: { label: string; count: number; base: number; color: string }) {
  const s = useStyles();
  return (
    <div className={s.barRow}>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={label}>
        {label}
      </span>
      <div className={s.barTrack}>
        <div className="nx-fill nx-grow" style={{ "--n": base ? count / base : 0, height: "100%", backgroundColor: color } as CSSProperties} />
      </div>
      <span className={s.muted}>
        {count} ({base ? Math.round((count / base) * 100) : 0} %)
      </span>
    </div>
  );
}

function QuestionSummary({ q, index, form, responses, onFile }: { q: Question; index: number; form: Form; responses: Response[]; onFile: (f: FileAnswer) => void }) {
  const s = useStyles();
  const color = colorOf(form);
  const sum = summarize(q, responses);
  const fmt = (n: number) => n.toLocaleString(LOCALE, { maximumFractionDigits: 2 });
  return (
    <div className={s.card}>
      <Text weight="semibold" size={400}>
        {index}. {q.q || tl("Frage")}
      </Text>
      <Text size={200} className={s.muted}>
        {tl("{0} von {1} Antworten", sum.count, responses.length)}
        {form.spec.quiz && SCORED.includes(q.k) && (q.ans === undefined ? ` · ${tl("keine richtige Antwort festgelegt")}` : sum.right !== undefined ? ` · ${tl("Richtig: {0}", answerText(q, q.ans as Answer))} · ${tl("{0} % richtig beantwortet", sum.right)}` : "")}
      </Text>
      {sum.options && (
        <div className={s.bars}>
          {sum.options.map((o) => (
            <Bar key={o.label} label={o.label} count={o.count} base={sum.count} color={color} />
          ))}
        </div>
      )}
      {sum.own && (
        <div className={s.texts}>
          {sum.own.map((t, i) => (
            <div key={i} className={s.textItem}>
              {t}
            </div>
          ))}
        </div>
      )}
      {sum.average !== undefined && (
        <div className={s.row} style={{ gap: 24 }}>
          <div>
            <div className={s.big}>{fmt(sum.average)}</div>
            <Text size={200} className={s.muted}>
              {q.k === "rating" ? tl("Durchschnitt (von {0} Sternen)", q.max ?? 5) : q.k === "scale" ? tl("Durchschnitt (0 bis {0})", q.max ?? 10) : tl("Durchschnitt")}
            </Text>
          </div>
          {sum.nps !== undefined && (
            <div>
              <div className={s.big}>{sum.nps}</div>
              <Text size={200} className={s.muted}>
                {tl("Net Promoter Score")}
              </Text>
            </div>
          )}
        </div>
      )}
      {sum.distribution && (
        <div className={s.bars}>
          {sum.distribution.map((d) => (
            <Bar key={d.label} label={d.label} count={d.count} base={sum.count} color={color} />
          ))}
        </div>
      )}
      {sum.likert?.map((l) => (
        <div key={l.row} className={s.bars}>
          <Text weight="semibold" size={300}>
            {l.row}
          </Text>
          {l.levels.map((d) => (
            <Bar key={d.label} label={d.label} count={d.count} base={sum.count} color={color} />
          ))}
        </div>
      ))}
      {sum.ranks && sum.count > 0 && (
        <div className={s.bars}>
          <Text size={200} className={s.muted}>
            {tl("Durchschnittlicher Platz")}
          </Text>
          {sum.ranks.map((r, i) => (
            <div key={r.label} className={s.row} style={{ justifyContent: "space-between" }}>
              <span>
                {i + 1}. {r.label}
              </span>
              <b>{fmt(r.place)}</b>
            </div>
          ))}
        </div>
      )}
      {sum.files && (
        <div className={s.texts}>
          {sum.files.map((f) => (
            <Button key={`${f.response}-${f.file.f}`} appearance="subtle" icon={<ArrowDownload20Regular />} style={{ justifyContent: "flex-start" }} onClick={() => onFile(f.file)}>
              {f.file.name ?? tl("Datei")}
            </Button>
          ))}
        </div>
      )}
      {sum.texts && (
        <div className={s.texts}>
          {sum.texts.map((t, i) => (
            <div key={i} className={s.textItem}>
              {t}
            </div>
          ))}
        </div>
      )}
      {sum.count === 0 && <Text className={s.muted}>{tl("Noch keine Antworten.")}</Text>}
    </div>
  );
}

function ResponsesView({ form, fapi, responses, loading, reload }: { form: Form; fapi: FormsApi; responses: Response[] | null; loading: boolean; reload: () => Promise<void> }) {
  const s = useStyles();
  const notify = useNotify();
  const [one, setOne] = useState<number | null>(null);
  const list = responses ?? [];
  const asked = form.spec.questions.filter((q) => q.k !== "section");
  const fileName = (form.title || tl("Formular")).replace(/[\\/:*?"<>|]+/g, " ").trim();

  const downloadFile = async (f: FileAnswer) => {
    try {
      if (!isTauri) throw new Error(tl("In der Vorschau nicht verfügbar"));
      const target = await pickSaveFile(f.name ?? tl("Datei"), { name: tl("Alle Dateien"), extensions: ["*"] });
      if (!target) return;
      await fapi.fileTo(form.id, f.f, target);
      notify(tl("Gespeichert"), target.split(/[\\/]/).pop());
    } catch (e) {
      notify(tl("Download fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const exportCsv = async () => {
    try {
      if (isTauri) {
        const target = await pickSaveFile(`${fileName} – ${tl("Antworten")}`, { name: "CSV", extensions: ["csv"] });
        if (!target) return;
        await fapi.csvTo(form.id, target, LANG);
        notify(tl("Exportiert"), target.split(/[\\/]/).pop());
      } else {
        await saveFile(null, `${fileName} – ${tl("Antworten")}`, { name: "CSV", extensions: ["csv"] }, toCsv(responseRows(form, list, LOCALE)), "text/csv");
      }
    } catch (e) {
      notify(tl("Export fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  /** The answers as a workbook, opened in Ondura Sheets. */
  const openInSheets = async () => {
    const rows = responseRows(form, list, LOCALE);
    const target = await pickSaveFile(`${fileName} – ${tl("Antworten")}`, { name: tl("Excel-Arbeitsmappe"), extensions: ["xlsx"] });
    if (!target) return;
    const col = (i: number) => {
      let c = "";
      for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) c = String.fromCharCode(65 + ((n - 1) % 26)) + c;
      return c;
    };
    const cells: Record<string, { v?: string | number; s?: number }> = {};
    rows.forEach((r, ri) => r.forEach((v, ci) => v !== "" && (cells[`${col(ci)}${ri + 1}`] = ri === 0 ? { v, s: 1 } : { v })));
    const workbook = {
      title: form.title,
      author: "",
      active: 0,
      styles: [{}, { bold: true, fill: "#f3f2f1" }],
      names: [],
      sheets: [{ name: tl("Antworten"), cells, cols: Object.fromEntries(rows[0].map((_, i) => [String(i), i === 0 ? 48 : i < 3 ? 140 : 220])), rows: {}, hiddenCols: [], hiddenRows: [], merges: [], freezeRows: 1, freezeCols: 0, showGrid: true }],
    };
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("sheets_save", { path: target, password: null, workbook });
      await invoke("open_document", { appId: "sheets", path: target });
    } catch (e) {
      notify(tl("Export fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const removeOne = async (r: Response) => {
    if (!(await askUser(tl("Diese Antwort löschen?")))) return;
    try {
      await fapi.removeResponses(form.id, r.id);
      setOne((o) => (o === null ? null : Math.max(0, o - 1)));
      await reload();
    } catch (e) {
      notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error");
    }
  };
  const removeAll = async () => {
    if (!(await askUser(tl("Alle Antworten zu diesem Formular löschen?")))) return;
    try {
      await fapi.removeResponses(form.id);
      setOne(null);
      await reload();
    } catch (e) {
      notify(tl("Löschen fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  if (!responses)
    return (
      <div className={s.col} data-frame="">
        <Spinner />
      </div>
    );
  const current = one !== null ? list[one] : undefined;
  const avgScore = form.spec.quiz && list.length ? list.reduce((a, r) => a + (r.quiz?.score ?? 0), 0) / list.length : undefined;
  const maxScore = list.find((r) => r.quiz)?.quiz?.max;
  let n = 0;
  return (
    <div className={s.col} data-frame="answers" data-step={24}>
      <div className={s.card}>
        <div className={s.row} style={{ justifyContent: "space-between" }}>
          <div className={s.row} style={{ gap: 32 }}>
            <div>
              <div className={s.big} data-pop={list.length} style={{ transformOrigin: "0 60%" }}>
                {list.length}
              </div>
              <Text className={s.muted}>{tl("Eingegangene Antworten")}</Text>
            </div>
            {avgScore !== undefined && (
              <div>
                <div className={s.big}>{avgScore.toLocaleString(LOCALE, { maximumFractionDigits: 1 })}</div>
                <Text className={s.muted}>{tl("Punkte im Durchschnitt (von {0})", maxScore ?? 0)}</Text>
              </div>
            )}
          </div>
          {list.length > 0 && (
            <div>
              <Text block>{tl("Letzte Antwort")}</Text>
              <Text className={s.muted}>{new Date(list[list.length - 1].created * 1000).toLocaleString(LOCALE)}</Text>
            </div>
          )}
        </div>
        <div className={s.row}>
          <Button icon={loading ? <Spinner size="extra-tiny" /> : <ArrowClockwise20Regular />} onClick={() => void reload()} disabled={loading}>
            {tl("Aktualisieren")}
          </Button>
          {isTauri && (
            <Button icon={<Table20Regular />} onClick={() => void openInSheets()} disabled={!list.length}>
              {tl("In Ondura Sheets öffnen")}
            </Button>
          )}
          <Button appearance="subtle" icon={<ArrowDownload20Regular />} onClick={() => void exportCsv()} disabled={!list.length}>
            {tl("CSV")}
          </Button>
          <Button appearance="subtle" icon={<Eye20Regular />} onClick={() => setOne(one === null ? list.length - 1 : null)} disabled={!list.length}>
            {one === null ? tl("Einzelne Antworten") : tl("Zusammenfassung")}
          </Button>
          {list.length > 0 && (
            <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => void removeAll()}>
              {tl("Alle Antworten löschen")}
            </Button>
          )}
        </div>
      </div>
      <div style={{ display: "contents" }} data-frame={current ? `one|${one}` : "all"} data-way="x" data-step={24}>
        {current ? (
          <div className={s.card}>
            <div className={s.row} style={{ justifyContent: "space-between" }}>
              <div className={s.row}>
                <Button appearance="subtle" icon={<ChevronLeft20Regular />} disabled={one === 0} onClick={() => setOne((one ?? 0) - 1)} aria-label={tl("Vorherige Antwort")} />
                <Text weight="semibold">{tl("Antwort {0} von {1}", (one ?? 0) + 1, list.length)}</Text>
                <Button appearance="subtle" icon={<ChevronRight20Regular />} disabled={(one ?? 0) >= list.length - 1} onClick={() => setOne((one ?? 0) + 1)} aria-label={tl("Nächste Antwort")} />
              </div>
              <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => void removeOne(current)}>
                {tl("Löschen")}
              </Button>
            </div>
            <Text size={200} className={s.muted}>
              {new Date(current.created * 1000).toLocaleString(LOCALE)} · {current.who || tl("ohne Namen")}
              {current.quiz ? ` · ${tl("{0} von {1} Punkten", current.quiz.score, current.quiz.max)}` : ""}
            </Text>
            {asked.map((q, i) => {
              const a = current.answers[q.id];
              const mark = current.quiz && q.id in current.quiz.each ? (current.quiz.each[q.id] ? " ✓" : " ✗") : "";
              return (
                <div key={q.id}>
                  <Text weight="semibold" block>
                    {i + 1}. {q.q}
                    {mark && <span style={{ color: mark === " ✓" ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{mark}</span>}
                  </Text>
                  {q.k === "file" && a ? (
                    <Button appearance="subtle" icon={<ArrowDownload20Regular />} onClick={() => void downloadFile(a as FileAnswer)}>
                      {(a as FileAnswer).name ?? tl("Datei")}
                    </Button>
                  ) : (
                    <Text block style={{ whiteSpace: "pre-wrap" }}>
                      {answerText(q, a) || <span className={s.muted}>–</span>}
                    </Text>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          form.spec.questions.map((q) =>
            q.k === "section" ? (
              <Text key={q.id} size={500} weight="semibold" style={{ color: colorOf(form), paddingTop: 8 }}>
                {q.q || tl("Abschnitt")}
              </Text>
            ) : (
              <QuestionSummary key={q.id} q={q} index={++n} form={form} responses={list} onFile={(f) => void downloadFile(f)} />
            ),
          )
        )}
      </div>
      {!list.length && (
        <Text className={s.muted} style={{ textAlign: "center", padding: 24 }}>
          {tl("Noch keine Antworten. Teilen Sie den Link unter „Teilen und Einstellungen“.")}
        </Text>
      )}
    </div>
  );
}

// ------------------------------------------------------------ preview --

/** The form as people see it, page by page along their path; nothing is sent. */
function FillView({ title, spec }: { title: string; spec: Spec }) {
  const s = useStyles();
  const color = spec.color || DEFAULT_COLOR;
  const groups = useMemo(() => pages(spec.questions), [spec.questions]);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [trail, setTrail] = useState<number[]>(() => [groups[0].length || groups.length < 2 ? 0 : 1]);
  const [done, setDone] = useState(false);
  const cur = trail[trail.length - 1];
  const set = (id: string, a: Answer) => setAnswers((x) => ({ ...x, [id]: a }));
  const next = nextPage(groups, cur, answers);
  const go = () => {
    const missing = missingRequired(groups[cur], answers);
    setErrors(missing);
    if (missing.length) return document.getElementById(`fill-${missing[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (next < 0) return setDone(true);
    setTrail((t) => [...t, next]);
  };
  const restart = () => (setAnswers({}), setOwn({}), setErrors([]), setTrail([groups[0].length || groups.length < 2 ? 0 : 1]), setDone(false));

  const header = (
    <div className={mergeClasses(s.card, s.head)}>
      <div className={s.band} style={{ backgroundColor: color }} />
      <div className={s.headInner}>
        <Text className={s.title}>{title}</Text>
        {spec.description && <Text style={{ whiteSpace: "pre-wrap" }}>{spec.description}</Text>}
        <Text size={200} className={s.muted}>
          {tl("Vorschau – Antworten werden nicht gesendet.")}
        </Text>
      </div>
    </div>
  );
  if (done)
    return (
      <div className={s.col}>
        {header}
        <div style={{ display: "contents" }} data-frame={`|${trail.length + 1}`} data-way="x">
          <div className={s.card} style={{ alignItems: "center", textAlign: "center" }}>
            <Text size={500}>{spec.thanks || tl("Danke, Ihre Antwort wurde gesendet.")}</Text>
            <Button appearance="primary" onClick={restart} style={{ backgroundColor: color }}>
              {tl("Noch einmal")}
            </Button>
          </div>
        </div>
      </div>
    );
  let n = groups.slice(0, cur).reduce((a, g) => a + g.filter((q) => q.k !== "section").length, 0);
  return (
    <div className={s.col}>
      {header}
      <div style={{ display: "contents" }} data-frame={`|${trail.length}`} data-way="x">
        {groups[cur].map((q) => {
          if (q.k === "section")
            return (
              <div key={q.id} style={{ padding: "12px 4px 0" }}>
                <Text size={500} weight="semibold" style={{ color }}>
                  {q.q}
                </Text>
                {q.help && <Text block className={s.muted}>{q.help}</Text>}
              </div>
            );
          n++;
          return (
            <div key={q.id} id={`fill-${q.id}`} className={mergeClasses(s.card, s.fillQ, errors.includes(q.id) && s.err)}>
              <Text weight="semibold" size={400}>
                {n}. {q.q}
                {q.req && <span style={{ color: "#c50f1f" }}> *</span>}
              </Text>
              {q.help && <Text className={s.muted}>{q.help}</Text>}
              <AnswerInput q={q} a={answers[q.id]} set={(a) => set(q.id, a)} own={own[q.id] ?? ""} setOwn={(t) => setOwn((x) => ({ ...x, [q.id]: t }))} color={color} />
              {errors.includes(q.id) && <Text data-surface="bar" style={{ color: "#c50f1f" }}>{q.k === "likert" ? tl("Bitte beantworten Sie jede Zeile.") : tl("Bitte beantworten Sie diese Frage.")}</Text>}
            </div>
          );
        })}
        <div className={s.row}>
          {trail.length > 1 && <Button onClick={() => setTrail((t) => t.slice(0, -1))}>{tl("Zurück")}</Button>}
          <Button appearance="primary" size="large" onClick={go} style={{ backgroundColor: color }}>
            {next < 0 ? tl("Absenden") : tl("Weiter")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function AnswerInput({ q, a, set, own, setOwn, color }: { q: Question; a: Answer | undefined; set: (a: Answer) => void; own: string; setOwn: (t: string) => void; color: string }) {
  const s = useStyles();
  const opts = q.opts ?? [];
  switch (q.k) {
    case "text":
      return <Input value={String(a ?? "")} onChange={(_, d) => set(d.value)} />;
    case "long":
      return <Textarea resize="vertical" rows={4} value={String(a ?? "")} onChange={(_, d) => set(d.value)} />;
    case "number":
      return <Input inputMode="decimal" value={a === null || a === undefined ? "" : String(a)} onChange={(_, d) => set(d.value === "" ? null : d.value)} style={{ maxWidth: 220 }} />;
    case "date":
      return <Input type="date" value={String(a ?? "")} onChange={(_, d) => set(d.value || null)} style={{ maxWidth: 220 }} />;
    case "file":
      return (
        <Text size={200} className={s.muted}>
          {tl("Hier wird eine Datei bis {0} MB hochgeladen.", q.max ?? 10)}
        </Text>
      );
    case "choice":
    case "multi": {
      const multi = q.k === "multi";
      const picked = multi ? ((a as string[] | undefined) ?? []) : a ? [String(a)] : [];
      const mine = picked.find((p) => !opts.includes(p));
      const toggle = (o: string, on: boolean) => {
        if (multi) set(on ? [...picked.filter((p) => p !== o), o] : picked.filter((p) => p !== o));
        else set(on ? o : null);
      };
      const ownOn = (on: boolean, text = own) => {
        const base = picked.filter((p) => opts.includes(p));
        if (multi) set(on && text.trim() ? [...base, text.trim()] : base);
        else set(on && text.trim() ? text.trim() : null);
      };
      if (q.drop)
        return (
          <div className={s.fillQ}>
            <Dropdown placeholder={tl("Bitte auswählen")} value={mine !== undefined ? tl("Sonstiges") : String(a ?? "")} selectedOptions={mine !== undefined ? ["\u0000"] : a ? [String(a)] : []} onOptionSelect={(_, d) => (d.optionValue === "\u0000" ? ownOn(true) : set(d.optionValue ?? null))} style={{ maxWidth: 320 }}>
              {opts.map((o) => (
                <Option key={o} value={o}>
                  {o}
                </Option>
              ))}
              {q.other ? <Option value={"\u0000"}>{tl("Sonstiges")}</Option> : <></>}
            </Dropdown>
            {q.other && <Input placeholder={tl("Sonstiges:")} value={own} style={{ maxWidth: 320 }} onChange={(_, d) => (setOwn(d.value), ownOn(!!d.value.trim(), d.value))} />}
          </div>
        );
      return (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {opts.map((o) =>
            multi ? (
              <Checkbox key={o} label={o} checked={picked.includes(o)} onChange={(_, d) => toggle(o, !!d.checked)} />
            ) : (
              <label key={o} style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 0", cursor: "pointer" }}>
                <input type="radio" name={`fill-${q.id}`} checked={picked.includes(o)} onChange={() => toggle(o, true)} style={{ accentColor: color }} />
                {o}
              </label>
            ),
          )}
          {q.other && (
            <div className={s.row} style={{ paddingTop: 4 }}>
              <Checkbox shape={multi ? "square" : "circular"} label={tl("Sonstiges:")} checked={mine !== undefined} onChange={(_, d) => ownOn(!!d.checked)} />
              <Input size="small" value={own} onChange={(_, d) => (setOwn(d.value), ownOn(!!d.value.trim(), d.value))} />
            </div>
          )}
        </div>
      );
    }
    case "rating":
      return (
        <div className={s.row}>
          {Array.from({ length: q.max ?? 5 }, (_, i) => (
            <button key={i} data-sign="" className={mergeClasses(s.starBtn, "nx-press")} onClick={() => set(i + 1)} aria-label={String(i + 1)} style={{ color: Number(a) > i ? "#f7b500" : undefined }}>
              {Number(a) > i ? <Star24Filled style={{ width: 30, height: 30 }} /> : <Star24Regular style={{ width: 30, height: 30 }} />}
            </button>
          ))}
        </div>
      );
    case "scale":
      return (
        <div>
          <div className={s.row}>
            {Array.from({ length: (q.max ?? 10) + 1 }, (_, i) => (
              <Button key={i} className={s.scaleBtn} appearance={a === i ? "primary" : "outline"} onClick={() => set(i)} style={a === i ? { backgroundColor: color } : undefined}>
                {i}
              </Button>
            ))}
          </div>
          {(q.lo || q.hi) && (
            <div className={s.row} style={{ justifyContent: "space-between" }}>
              <Text size={200} className={s.muted}>
                {q.lo}
              </Text>
              <Text size={200} className={s.muted}>
                {q.hi}
              </Text>
            </div>
          )}
        </div>
      );
    case "likert": {
      const v = (a as Record<string, string> | undefined) ?? {};
      return (
        <div className={s.likert}>
          <table className={s.table}>
            <thead>
              <tr>
                <th />
                {opts.map((o) => (
                  <th key={o}>{o}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(q.rows ?? []).map((row) => (
                <tr key={row}>
                  <th>{row}</th>
                  {opts.map((o) => (
                    <td key={o}>
                      <input type="radio" name={`fill-${q.id}-${row}`} aria-label={`${row}: ${o}`} checked={v[row] === o} onChange={() => set({ ...v, [row]: o })} style={{ accentColor: color }} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "ranking": {
      const order = (a as string[] | undefined) ?? opts;
      const move = (i: number, d: number) => {
        const list = [...order];
        [list[i], list[i + d]] = [list[i + d], list[i]];
        set(list);
      };
      return (
        <div className={s.bars} data-list="ranking">
          <Text size={200} className={s.muted}>
            {tl("Mit den Pfeilen in die Reihenfolge bringen (oben = zuerst).")}
          </Text>
          {order.map((o, i) => (
            <div key={o} data-row={o} className={s.row}>
              <span style={{ flex: 1 }}>
                {i + 1}. {o}
              </span>
              <Button size="small" appearance="subtle" icon={<ArrowUp20Regular />} disabled={i === 0} onClick={() => move(i, -1)} aria-label={tl("Nach oben")} />
              <Button size="small" appearance="subtle" icon={<ArrowDown20Regular />} disabled={i === order.length - 1} onClick={() => move(i, 1)} aria-label={tl("Nach unten")} />
            </div>
          ))}
        </div>
      );
    }
    default:
      return null;
  }
}
