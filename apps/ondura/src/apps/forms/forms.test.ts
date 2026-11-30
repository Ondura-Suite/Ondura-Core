import { describe, expect, it } from "vitest";
import { FORM_TEMPLATES, answerText, fromLegacy, missingRequired, newQuestion, nextPage, pages, responseRows, summarize, toCsv, type Form, type Question, type Response } from "./model";

const feedback = (): Form => {
  const { title, spec } = FORM_TEMPLATES.find((t) => t.id === "feedback")!.make();
  return { id: 1, title, spec, token: "t", url: "https://x/forms/f/t", responses: 0, created: 0, updated: 0 };
};

describe("forms", () => {
  it("summarises ratings, scales with their NPS, choices and answers of one's own", () => {
    const f = feedback();
    const [rating, scale, multi] = f.spec.questions;
    const rs: Response[] = [
      { id: 1, who: "Anna", created: 10, answers: { [rating.id]: 5, [scale.id]: 10, [multi.id]: ["Preis"] } },
      { id: 2, who: "", created: 20, answers: { [rating.id]: 3, [scale.id]: 2, [multi.id]: ["Preis", "Qualität", "Kaffee"] } },
    ];
    expect(summarize(rating, rs).average).toBe(4);
    expect(summarize(scale, rs).nps).toBe(0);
    const m = summarize(multi, rs);
    expect(m.options?.find((o) => o.label === "Preis")?.count).toBe(2);
    expect(m.own).toEqual(["Kaffee"]);
    const csv = toCsv(responseRows(f, rs));
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(csv).toContain("Preis; Qualität; Kaffee");
  });

  it("follows branches forward and checks required answers per page", () => {
    const qs: Question[] = [
      { id: "art", k: "choice", q: "Teilnahme", opts: ["vor Ort", "online", "nein"], go: { online: "s2", nein: "end" }, req: true },
      { id: "s1", k: "section", q: "Vor Ort", next: "s3" },
      { id: "essen", k: "likert", q: "Essen", rows: ["Geschmack", "Menge"], opts: ["schlecht", "gut"], req: true },
      { id: "s2", k: "section", q: "Online" },
      { id: "s3", k: "section", q: "Schluss" },
    ];
    const g = pages(qs);
    expect(g).toHaveLength(4);
    expect(nextPage(g, 0, { art: "vor Ort" })).toBe(1);
    expect(nextPage(g, 0, { art: "online" })).toBe(2);
    expect(nextPage(g, 0, { art: "nein" })).toBe(-1);
    expect(nextPage(g, 1, {})).toBe(3);
    expect(missingRequired(g[1], { essen: { Menge: "gut" } })).toEqual(["essen"]);
    expect(missingRequired(g[1], { essen: { Menge: "gut", Geschmack: "gut" } })).toEqual([]);
    expect(answerText(qs[2], { Menge: "gut" })).toBe("Menge: gut");
  });

  it("keeps what fits when a question changes its kind", () => {
    const c: Question = { id: "q1", k: "choice", q: "Farbe", opts: ["Rot", "Blau"], req: true };
    const r = newQuestion("ranking", [c], c);
    expect(r).toMatchObject({ id: "q1", k: "ranking", q: "Farbe", req: true, opts: ["Rot", "Blau"] });
    expect(newQuestion("likert", [c], c).opts).toHaveLength(5);
    expect(newQuestion("section", [c]).id).toBe("s2");
  });

  it("takes forms of older versions over for the server", () => {
    const old = JSON.stringify({
      id: "f1",
      title: "Alt",
      description: "D",
      color: "#038387",
      thanks: "Danke",
      closed: true,
      questions: [
        { id: "a", type: "dropdown", title: "Essen", required: true, options: ["A", ""], other: true },
        { id: "b", type: "longtext", title: "Text", required: false },
        { id: "c", type: "scale", title: "NPS", required: false, max: 10, minLabel: "nie", maxLabel: "immer" },
        { id: "d", type: "rating", title: "Sterne", required: false, max: 12 },
      ],
      responses: [{}, {}],
    });
    const { title, spec, answers } = fromLegacy(old);
    expect([title, answers, spec.open, spec.color, spec.thanks]).toEqual(["Alt", 2, false, "#038387", "Danke"]);
    expect(spec.questions.map((q) => q.k)).toEqual(["choice", "long", "scale", "rating"]);
    expect(spec.questions[0]).toMatchObject({ drop: true, other: true, opts: ["A"], req: true });
    expect(spec.questions[2]).toMatchObject({ lo: "nie", hi: "immer", max: 10 });
    expect(spec.questions[3].max).toBe(10);
    expect(() => fromLegacy("{}")).toThrow();
  });
});
