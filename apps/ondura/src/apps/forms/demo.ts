// Demo forms for the browser preview (`npm run dev`), standing in for the
// Ondura Server.

import { setOnduraMock } from "../../lib/ondura";
import { FORM_TEMPLATES, type Form, type Response, type Spec } from "./model";

const now = Math.floor(Date.now() / 1000);
let nextId = 3;

function make(id: number, template: string): Form {
  const { title, spec } = FORM_TEMPLATES.find((t) => t.id === template)!.make();
  const token = id.toString(16).padStart(32, "0");
  return { id, title, spec, token, url: `https://mail.mirranet.de/forms/f/${token}`, responses: 0, created: now - 86400 * id, updated: now - 3600 * id };
}

const forms: Form[] = [make(1, "feedback"), make(2, "event")];
const answers = new Map<number, Response[]>([
  [
    1,
    [5, 4, 5, 3].map((stars, i) => {
      const [rating, scale, liked, better] = forms[0].spec.questions;
      return {
        id: i + 1,
        who: ["Anna Becker", "Jonas Weber", "", "Mia Schulz"][i],
        created: now - 3600 * (20 - i * 4),
        answers: { [rating.id]: stars, [scale.id]: [10, 8, 9, 4][i], [liked.id]: [["Beratung", "Preis"], ["Qualität"], ["Beratung", "Schnelle Antwort"], ["Preis"]][i], [better.id]: ["", "Mehr Termine am Abend", "Alles bestens!", "Die Lieferzeit"][i] },
      };
    }),
  ],
]);
forms[0].responses = answers.get(1)!.length;

const json = (b: unknown) => (b ?? {}) as Record<string, unknown>;

export function installFormsDemo() {
  setOnduraMock((method, path, _query, body) => {
    const b = json(body);
    if (path === "/forms" && method === "GET") return { forms: forms.map((f) => ({ ...f, responses: answers.get(f.id)?.length ?? 0 })) };
    if (path === "/forms" && method === "POST") {
      const existing = forms.find((f) => f.id === b.id);
      if (existing) {
        Object.assign(existing, { title: String(b.title), spec: b.spec as Spec, updated: Math.floor(Date.now() / 1000) });
        return existing;
      }
      const f = make(nextId++, "blank");
      Object.assign(f, { title: String(b.title), spec: b.spec as Spec });
      forms.unshift(f);
      return f;
    }
    if (path === "/forms/delete") {
      const i = forms.findIndex((f) => f.id === b.id);
      if (i >= 0) forms.splice(i, 1);
      return { ok: true };
    }
    if (path === "/forms/responses/delete") {
      const list = answers.get(Number(b.form)) ?? [];
      answers.set(Number(b.form), b.id ? list.filter((r) => r.id !== b.id) : []);
      return { ok: true };
    }
    const m = /^\/forms\/(\d+)\/responses$/.exec(path);
    if (m) {
      const f = forms.find((x) => x.id === +m[1]);
      if (!f) throw new Error("Not found");
      return { form: { ...f, responses: answers.get(f.id)?.length ?? 0 }, responses: answers.get(f.id) ?? [] };
    }
    throw new Error("demo");
  });
}
