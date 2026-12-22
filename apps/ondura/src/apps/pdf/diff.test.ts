import { describe, expect, it } from "vitest";
import { diffWords, type Change, type Word } from "./compare";
import { hunks, myers } from "./diff";
import { fontFacts, groupLines, type TextRun } from "./textModel";

const apply = (a: string[], b: string[]) => {
  const ops = myers(a, b)!;
  // Replaying the script must turn a into b.
  const out: string[] = [];
  for (const op of ops) if (op.kind !== "delete") out.push(op.kind === "equal" ? a[op.a] : b[op.b]);
  return { ops, out };
};

describe("myers", () => {
  it("finds the minimal edit script", () => {
    const a = "the quick brown fox jumps".split(" ");
    const b = "the slow brown fox jumps high".split(" ");
    const { ops, out } = apply(a, b);
    expect(out).toEqual(b);
    expect(ops.filter((o) => o.kind !== "equal")).toHaveLength(3);
    expect(hunks(ops)).toEqual([
      { deleted: [1], inserted: [1] },
      { deleted: [], inserted: [5] },
    ]);
  });
  it("handles empty and identical inputs", () => {
    expect(apply([], ["x"]).out).toEqual(["x"]);
    expect(apply(["x"], []).out).toEqual([]);
    expect(hunks(myers(["a", "b"], ["a", "b"])!)).toEqual([]);
  });
  it("gives up beyond the edit limit", () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`);
    expect(myers(a, b, undefined, 10)).toBeNull();
    expect(myers(a, b)).not.toBeNull();
  });
});

describe("two texts", () => {
  // Ten words in a line, ten lines on a page.
  const words = (text: string[]): Word[] => text.map((t, i) => ({ text: t, page: Math.floor(i / 100) + 1, x: (i % 10) * 50, top: (Math.floor(i / 10) % 10) * 20, width: 40, height: 12 }));
  const many = (n: number, start: string) => words(Array.from({ length: n }, (_, i) => `${start}${i}`));
  const short = (c: Change) => [c.kind, c.oldPage, c.newPage, c.oldText.length > 40 ? c.oldWords.length : c.oldText, c.newText.length > 40 ? c.newWords.length : c.newText];

  it("finds changed words and where they are in the other text", () => {
    const old = many(500, "w");
    const now = words([...old.map((w) => w.text).filter((_, i) => i !== 250), "dazu"]);
    now[10].text = "anders";
    expect(diffWords(old, now).map(short)).toEqual([
      ["replace", 1, 1, "w10", "anders"],
      ["delete", 3, 3, "w250", ""],
      ["insert", 5, 5, "", "dazu"],
    ]);
  });
  it("compares lines when many words differ", () => {
    // Three new words in every other of the first 2,000 lines.
    const old = many(50_000, "wort");
    const now = old.map((w, i) => (i < 20_000 && i % 20 < 3 ? { ...w, text: `neu${i}` } : w));
    const found = diffWords(old, now);
    expect(found.length).toBe(1000);
    expect(short(found[999])).toEqual(["replace", 200, 200, 1, 1]);
    // One box around the line.
    expect(found[999].oldWords[0]).toMatchObject({ page: 200, x: 0, top: 160, width: 490, height: 12 });
  });
  it("never calls texts equal that have nothing in common", () => {
    const start = Date.now();
    const found = diffWords(many(120_000, "a"), many(80_000, "b"));
    expect(found.length).toBe(1200);
    expect(found.slice(0, 1).map(short)).toEqual([["replace", 1, 1, 1, 1]]);
    expect(found.slice(-1).map(short)).toEqual([["delete", 1200, 800, 1, ""]]);
    expect(Date.now() - start).toBeLessThan(4000);
  });
});

describe("text model", () => {
  const run = (text: string, x: number, y: number, size = 10): TextRun => ({ text, x, y, width: text.length * size * 0.5, size, font: "Helvetica", bold: false, italic: false, family: "sans" });
  it("groups runs into lines and splits columns", () => {
    const lines = groupLines([run("Hallo", 72, 700), run("Welt", 102, 700.4), run("Name", 72, 680), run("Wert", 300, 680)], 842);
    expect(lines.map((l) => l.text)).toEqual(["Hallo Welt", "Name\tWert"]);
    expect(lines[1].segments).toHaveLength(2);
  });
  it("reads bold, italic and families from font names", () => {
    expect(fontFacts("ABCDEF+Arial-BoldItalicMT")).toEqual({ bold: true, italic: true, family: "sans" });
    expect(fontFacts("TimesNewRomanPSMT").family).toBe("serif");
    expect(fontFacts("Courier").family).toBe("mono");
  });
});
