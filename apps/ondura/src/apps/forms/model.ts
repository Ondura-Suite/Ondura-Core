// Forms of Ondura Formulare: kept on the Ondura Server (`/api/v1/forms`)
// and answered through their link. The questions use the server's form spec
// (Ondura-Server `crates/server/src/forms.rs`), so the web app and this app
// edit the same forms.

import { tl } from "../../lib/i18n";
import { table } from "../../lib/table";

export type Kind = "text" | "long" | "choice" | "multi" | "rating" | "scale" | "number" | "date" | "likert" | "ranking" | "file" | "section";

export interface Question {
  id: string;
  k: Kind;
  /** The question (or a section's title). */
  q: string;
  /** Description (a section's text). */
  help?: string;
  req?: boolean;
  /** Options of choices and rankings; the levels of a Likert scale. */
  opts?: string[];
  /** Statements of a Likert scale. */
  rows?: string[];
  /** Stars of a rating (3–10), top of a scale (1–10), MB of an upload (1–25). */
  max?: number;
  /** Labels of a scale's ends. */
  lo?: string;
  hi?: string;
  /** A choice shown as a drop-down list. */
  drop?: boolean;
  /** Choices taking an answer of one's own. */
  other?: boolean;
  /** Quiz: the right answer (option, options, number or accepted texts), its points and why. */
  ans?: string | string[] | number;
  pts?: number;
  why?: string;
  /** Choice: where an answer leads (section id or `end`). */
  go?: Record<string, string>;
  /** Section: where to go after it. */
  next?: string;
}

export interface Spec {
  description: string;
  questions: Question[];
  /** Who may answer: people of the organisation (signed in) or anyone with the link. */
  who: "org" | "anyone";
  once: boolean;
  open: boolean;
  /** Unix time after which no answers are taken. */
  closes?: number;
  notify: boolean;
  quiz: boolean;
  reveal?: boolean;
  thanks: string;
  color?: string;
}

export interface Form {
  id: number;
  title: string;
  spec: Spec;
  token: string;
  /** The link people answer through. */
  url: string;
  /** Number of answers. */
  responses: number;
  created: number;
  updated: number;
}

export interface FileAnswer {
  f: string;
  name?: string;
  size?: number;
}
export type Answer = string | string[] | number | Record<string, string> | FileAnswer | null;

export interface Response {
  id: number;
  /** Who answered (name of the account, or the name given). */
  who: string;
  answers: Record<string, Answer>;
  /** Unix time. */
  created: number;
  quiz?: { score: number; max: number; each: Record<string, boolean> } | null;
}

export const THEME_COLORS = ["#c27c0e", "#038387", "#0078d4", "#7719aa", "#107c41", "#c43e1c", "#4f52b2", "#e3008c", "#5c2e91", "#3b3a39"];
export const DEFAULT_COLOR = THEME_COLORS[0];

export const KINDS: Kind[] = ["choice", "multi", "text", "long", "rating", "scale", "number", "date", "likert", "ranking", "file", "section"];

export const KIND_LABEL: Record<Kind, () => string> = table({
  choice: () => tl("Auswahl"),
  multi: () => tl("Mehrfachauswahl"),
  text: () => tl("Text"),
  long: () => tl("Langer Text"),
  rating: () => tl("Bewertung"),
  scale: () => tl("Skala (0–10)"),
  number: () => tl("Zahl"),
  date: () => tl("Datum"),
  likert: () => tl("Likert-Skala"),
  ranking: () => tl("Rangfolge"),
  file: () => tl("Datei hochladen"),
  section: () => tl("Abschnitt"),
});

/** Question kinds a quiz scores. */
export const SCORED: Kind[] = ["choice", "multi", "number", "text"];
export const hasOptions = (k: Kind) => k === "choice" || k === "multi" || k === "ranking" || k === "likert";

/** An id not used by the questions yet (`q3`, `s4`). */
export function freeId(questions: Question[], section = false): string {
  let n = questions.length + 1;
  const p = section ? "s" : "q";
  while (questions.some((q) => q.id === `${p}${n}`)) n++;
  return `${p}${n}`;
}

export function likertLevels(): string[] {
  return [tl("Stimme gar nicht zu"), tl("Stimme nicht zu"), tl("Neutral"), tl("Stimme zu"), tl("Stimme voll zu")];
}

/** A question of a kind, keeping what fits from `from`. */
export function newQuestion(k: Kind, questions: Question[], from?: Question): Question {
  const q: Question = { id: from?.id ?? freeId(questions, k === "section"), k, q: from?.q ?? "" };
  if (k === "section") {
    if (from?.help) q.help = from.help;
    return q;
  }
  q.req = from?.req ?? false;
  if (from?.help) q.help = from.help;
  const kept = from?.opts?.filter(Boolean) ?? [];
  if (k === "choice" || k === "multi") q.opts = kept.length && from?.k !== "likert" ? kept : [tl("Option {0}", 1), tl("Option {0}", 2)];
  if (k === "ranking") q.opts = kept.length >= 2 && from?.k !== "likert" ? kept : [1, 2, 3].map((n) => tl("Option {0}", n));
  if (k === "likert") {
    q.opts = from?.k === "likert" && kept.length >= 2 ? kept : likertLevels();
    q.rows = from?.rows?.length ? from.rows : [tl("Aussage {0}", 1), tl("Aussage {0}", 2)];
  }
  if (k === "rating") q.max = 5;
  if (k === "scale") Object.assign(q, { max: 10, lo: tl("Sehr unwahrscheinlich"), hi: tl("Sehr wahrscheinlich") });
  if (k === "file") q.max = 10;
  return q;
}

export function newSpec(): Spec {
  return { description: "", questions: [], who: "org", once: false, open: true, notify: true, quiz: false, thanks: "", color: DEFAULT_COLOR };
}

/** Templates of the start page: a title and a spec. */
export const FORM_TEMPLATES: { id: string; label: () => string; make: () => { title: string; spec: Spec } }[] = [
  { id: "blank", label: () => tl("Leeres Formular"), make: () => ({ title: tl("Unbenanntes Formular"), spec: newSpec() }) },
  {
    id: "feedback",
    label: () => tl("Kundenzufriedenheit"),
    make: () => {
      const spec: Spec = { ...newSpec(), who: "anyone", color: THEME_COLORS[1], description: tl("Ihre Meinung hilft uns, besser zu werden. Die Umfrage dauert etwa zwei Minuten.") };
      const add = (k: Kind, q: string, extra: Partial<Question> = {}) => spec.questions.push({ ...newQuestion(k, spec.questions), q, ...extra });
      add("rating", tl("Wie zufrieden sind Sie insgesamt?"), { req: true });
      add("scale", tl("Wie wahrscheinlich ist es, dass Sie uns weiterempfehlen?"));
      add("multi", tl("Was hat Ihnen gefallen?"), { opts: [tl("Beratung"), tl("Preis"), tl("Qualität"), tl("Lieferzeit")], other: true });
      add("long", tl("Was können wir besser machen?"));
      return { title: tl("Wie zufrieden sind Sie?"), spec };
    },
  },
  {
    id: "event",
    label: () => tl("Anmeldung zur Veranstaltung"),
    make: () => {
      const spec: Spec = { ...newSpec(), who: "anyone", color: THEME_COLORS[2], description: tl("Bitte melden Sie sich bis eine Woche vor der Veranstaltung an.") };
      const add = (k: Kind, q: string, extra: Partial<Question> = {}) => spec.questions.push({ ...newQuestion(k, spec.questions), q, ...extra });
      add("text", tl("Name"), { req: true });
      add("text", tl("E-Mail-Adresse"), { req: true });
      add("choice", tl("Nehmen Sie teil?"), { opts: [tl("Ja"), tl("Nein"), tl("Vielleicht")], req: true });
      add("number", tl("Anzahl der Begleitpersonen"));
      add("choice", tl("Essenswunsch"), { opts: [tl("Keine Vorgabe"), tl("Vegetarisch"), tl("Vegan")], drop: true, other: true });
      return { title: tl("Anmeldung"), spec };
    },
  },
  {
    id: "poll",
    label: () => tl("Terminabstimmung"),
    make: () => {
      const spec: Spec = { ...newSpec(), color: THEME_COLORS[4] };
      const add = (k: Kind, q: string, extra: Partial<Question> = {}) => spec.questions.push({ ...newQuestion(k, spec.questions), q, ...extra });
      add("multi", tl("Mögliche Termine"), { opts: [tl("Montag, 10 Uhr"), tl("Dienstag, 14 Uhr"), tl("Donnerstag, 9 Uhr")], req: true });
      add("long", tl("Anmerkungen"));
      return { title: tl("Wann passt es Ihnen?"), spec };
    },
  },
  {
    id: "quiz",
    label: () => tl("Quiz"),
    make: () => {
      const spec: Spec = { ...newSpec(), quiz: true, reveal: true, color: THEME_COLORS[3] };
      const add = (k: Kind, q: string, extra: Partial<Question> = {}) => spec.questions.push({ ...newQuestion(k, spec.questions), q, ...extra });
      add("choice", tl("Welcher Planet ist der Sonne am nächsten?"), { opts: [tl("Venus"), tl("Merkur"), tl("Mars")], ans: tl("Merkur"), pts: 1, req: true });
      add("number", tl("Wie viele Kontinente gibt es?"), { ans: 7, pts: 1 });
      return { title: tl("Wissensquiz"), spec };
    },
  },
];

// --------------------------------------------------------------- paths --

/** The pages of a form: questions before the first section, then each section with its questions. */
export function pages(questions: Question[]): Question[][] {
  const g: Question[][] = [[]];
  for (const q of questions) {
    if (q.k === "section") g.push([]);
    g[g.length - 1].push(q);
  }
  return g;
}

/** Where a person goes after page `cur` with these answers: an index, or -1 for the end. */
export function nextPage(groups: Question[][], cur: number, answers: Record<string, Answer>): number {
  let next: string | undefined;
  for (const q of groups[cur]) if (q.next) next = q.next;
  for (const q of groups[cur]) {
    const a = answers[q.id];
    if (q.go && typeof a === "string" && q.go[a]) next = q.go[a];
  }
  if (next === "end") return -1;
  if (next) {
    const i = groups.findIndex((g) => g[0]?.k === "section" && g[0].id === next);
    if (i > cur) return i;
  }
  return cur + 1 < groups.length ? cur + 1 : -1;
}

/** Sections after question `i`, the places a branch can lead to. */
export const laterSections = (questions: Question[], i: number) => questions.slice(i + 1).filter((q) => q.k === "section");

export const isEmpty = (a: Answer | undefined) => a === null || a === undefined || a === "" || (Array.isArray(a) && !a.length) || (typeof a === "object" && !Array.isArray(a) && !Object.keys(a).length);

/** Required questions of a page without an answer (ids); Likert scales need every line. */
export function missingRequired(page: Question[], answers: Record<string, Answer>): string[] {
  return page
    .filter((q) => q.req && q.k !== "section")
    .filter((q) => {
      const a = answers[q.id];
      if (isEmpty(a)) return true;
      return q.k === "likert" && Object.keys(a as Record<string, string>).length < (q.rows?.length ?? 0);
    })
    .map((q) => q.id);
}

// ------------------------------------------------------------ answers --

/** An answer as text (tables, lists). */
export function answerText(q: Question, a: Answer | undefined): string {
  if (a === null || a === undefined) return "";
  if (Array.isArray(a)) return a.join(q.k === "ranking" ? " > " : "; ");
  if (typeof a === "object") {
    if (q.k === "file") return (a as FileAnswer).name ?? "";
    return Object.entries(a as Record<string, string>)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ");
  }
  return String(a);
}

export interface Summary {
  count: number;
  /** Choices: count per option (in option order, then answers of one's own). */
  options?: { label: string; count: number }[];
  /** Answers of one's own ("Other"), newest first. */
  own?: string[];
  /** Number, rating and scale. */
  average?: number;
  distribution?: { label: string; count: number }[];
  /** Net promoter score of 0–10 scales. */
  nps?: number;
  /** Likert: per statement the count per level. */
  likert?: { row: string; levels: { label: string; count: number }[] }[];
  /** Ranking: options by their average place. */
  ranks?: { label: string; place: number }[];
  /** Uploads, newest first. */
  files?: { response: number; file: FileAnswer }[];
  /** Text answers, newest first. */
  texts?: string[];
  /** Quiz: share of people with the right answer (0–100). */
  right?: number;
}

export function summarize(q: Question, responses: Response[]): Summary {
  const newest = responses.slice().sort((a, b) => b.created - a.created);
  const given = newest.filter((r) => !isEmpty(r.answers[q.id]));
  const answers = given.map((r) => r.answers[q.id]);
  const s: Summary = { count: answers.length };
  if (q.k === "choice" || q.k === "multi") {
    const opts = q.opts ?? [];
    const counts = new Map<string, number>(opts.map((o) => [o, 0]));
    const own: string[] = [];
    for (const a of answers)
      for (const v of Array.isArray(a) ? a : [String(a)]) {
        if (counts.has(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
        else own.push(v);
      }
    s.options = [...counts].map(([label, count]) => ({ label, count }));
    if (own.length) {
      s.options.push({ label: tl("Sonstiges"), count: own.length });
      s.own = own;
    }
  } else if (q.k === "number" || q.k === "rating" || q.k === "scale") {
    const nums = answers.map(Number).filter((n) => !isNaN(n));
    s.average = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : undefined;
    if (q.k !== "number") {
      const lo = q.k === "scale" ? 0 : 1;
      const hi = q.max ?? (q.k === "scale" ? 10 : 5);
      s.distribution = Array.from({ length: hi - lo + 1 }, (_, i) => ({ label: String(lo + i), count: nums.filter((n) => n === lo + i).length }));
      if (q.k === "scale" && hi === 10 && nums.length) {
        const promoters = nums.filter((n) => n >= 9).length;
        const detractors = nums.filter((n) => n <= 6).length;
        s.nps = Math.round(((promoters - detractors) / nums.length) * 100);
      }
    }
  } else if (q.k === "likert") {
    s.likert = (q.rows ?? []).map((row) => ({ row, levels: (q.opts ?? []).map((label) => ({ label, count: answers.filter((a) => (a as Record<string, string>)[row] === label).length })) }));
  } else if (q.k === "ranking") {
    s.ranks = (q.opts ?? [])
      .map((label) => {
        const places = answers.map((a) => (a as string[]).indexOf(label) + 1).filter((n) => n > 0);
        return { label, place: places.length ? places.reduce((a, b) => a + b, 0) / places.length : 0 };
      })
      .sort((a, b) => a.place - b.place);
  } else if (q.k === "file") {
    s.files = given.map((r) => ({ response: r.id, file: r.answers[q.id] as FileAnswer }));
  } else {
    s.texts = answers.map((a) => answerText(q, a)).filter(Boolean);
  }
  const scored = responses.filter((r) => r.quiz && q.id in r.quiz.each);
  if (scored.length) s.right = Math.round((scored.filter((r) => r.quiz!.each[q.id]).length / scored.length) * 100);
  return s;
}

/** Answers as rows (header first) for CSV and Excel. */
export function responseRows(form: Form, responses: Response[], locale?: string): (string | number)[][] {
  const qs = form.spec.questions.filter((q) => q.k !== "section");
  const quiz = form.spec.quiz;
  const header = [tl("Nr."), tl("Eingegangen"), tl("Person"), ...qs.map((q) => q.q || tl("Frage")), ...(quiz ? [tl("Punkte")] : [])];
  const rows = responses.map((r, i) => [
    i + 1,
    new Date(r.created * 1000).toLocaleString(locale),
    r.who,
    ...qs.map((q) => {
      const a = r.answers[q.id];
      return typeof a === "number" ? a : answerText(q, a);
    }),
    ...(quiz ? [r.quiz ? r.quiz.score : ""] : []),
  ]);
  return [header, ...rows];
}

export function toCsv(rows: (string | number)[][]): string {
  const cell = (v: string | number) => {
    let t = String(v);
    // Formula-like texts stay text in spreadsheet apps.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  // Semicolons: what Excel expects with German settings.
  return "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
}

// -------------------------------------------- older .ondform files --

interface LegacyQuestion {
  id: string;
  type: string;
  title: string;
  description?: string;
  required: boolean;
  options?: string[];
  other?: boolean;
  max?: number;
  minLabel?: string;
  maxLabel?: string;
}

/** A form file of earlier versions (kept on this PC), as title and spec for the server. */
export function fromLegacy(text: string): { title: string; spec: Spec; answers: number } {
  const f = JSON.parse(text) as { id?: string; title?: string; description?: string; color?: string; questions?: LegacyQuestion[]; thanks?: string; closed?: boolean; responses?: unknown[] };
  if (!f || !Array.isArray(f.questions)) throw new Error(tl("Keine gültige Formulardatei"));
  const spec: Spec = { ...newSpec(), description: f.description ?? "", thanks: f.thanks ?? "", open: !f.closed, color: THEME_COLORS.includes(f.color ?? "") || /^#[0-9a-f]{6}$/i.test(f.color ?? "") ? f.color : DEFAULT_COLOR };
  for (const old of f.questions) {
    const kind: Kind = old.type === "longtext" ? "long" : old.type === "dropdown" ? "choice" : (KINDS as string[]).includes(old.type) ? (old.type as Kind) : "text";
    const q: Question = { id: freeId(spec.questions, kind === "section"), k: kind, q: old.title ?? "" };
    if (old.description) q.help = old.description;
    if (kind !== "section") q.req = !!old.required;
    if (kind === "choice" || kind === "multi") {
      q.opts = (old.options ?? []).filter(Boolean);
      if (!q.opts.length) q.opts = [tl("Option {0}", 1)];
      if (old.other) q.other = true;
      if (old.type === "dropdown") q.drop = true;
    }
    if (kind === "rating") q.max = Math.min(10, Math.max(3, old.max ?? 5));
    if (kind === "scale") Object.assign(q, { max: Math.min(10, Math.max(1, old.max ?? 10)), lo: old.minLabel || undefined, hi: old.maxLabel || undefined });
    spec.questions.push(q);
  }
  return { title: f.title || tl("Unbenanntes Formular"), spec, answers: f.responses?.length ?? 0 };
}
