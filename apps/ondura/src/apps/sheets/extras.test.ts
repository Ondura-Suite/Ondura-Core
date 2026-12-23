import { describe, expect, it } from "vitest";
import { applySteps, parseDelimited, parseJson } from "./dataQuery";
import { columnTexts, filterValues } from "./features";
import { calculate, fromRust, newBook, setCells, toRust, withSheet, type Book } from "./model";
import { isCheckbox, slicerSource } from "./sheetExtras";

/** A workbook as the native side hands it over, with this document property. */
const opened = (extras: unknown) => {
  const b = newBook();
  return fromRust({ ...toRust(b, calculate(b)), extras: typeof extras === "string" ? extras : JSON.stringify(extras) });
};
const sheet = (s: unknown) => opened({ v: 1, sheets: [s] }).sheets[0];

const anchor = { col: 3, row: 2, dx: 4, dy: 5, w: 200, h: 100 };
const thread = { id: "a", r: 1, c: 2, comments: [{ author: "Anna", date: "2026-12-01T10:00:00Z", text: "Stimmt das?" }] };
const view = { name: "Berlin", hiddenRows: [2, 3], hiddenCols: [1], autoFilter: { range: { r1: 0, c1: 0, r2: 9, c2: 3 }, columns: [{ col: 1, values: ["Berlin"] }] }, tableFilters: [{ table: "Tabelle1", columns: [{ col: 0, values: ["", "x"] }] }] };
const query = {
  name: "Kurse",
  kind: "web",
  source: "https://example.com/kurse.csv",
  steps: [{ op: "header" }, { op: "keep", columns: ["A", "B"] }, { op: "filter", column: "A", test: "gt", value: "5" }, { op: "type", column: "B", to: "date" }, { op: "sort", column: "A", desc: true }, { op: "rename", column: "A", to: "C" }, { op: "top", count: 10 }, { op: "dedupe" }],
  target: { sheet: "Tabelle1", r: 0, c: 0, rows: 5, cols: 2 },
  refreshed: "2026-12-01T10:00:00Z",
};

describe("extra data of a workbook", () => {
  it("comes back as it was saved", () => {
    const b = opened({ v: 1, sheets: [{ slicers: [{ table: "Tabelle1", column: "Ort", caption: "Orte", columns: 2, anchor }], threads: [thread], views: [view], checkboxes: ["B2:B9", "D4"] }], queries: [query] });
    const s = b.sheets[0];
    expect(s.objects.map((o) => [o.type, o.anchor, o.slicer])).toEqual([["slicer", anchor, { table: "Tabelle1", column: "Ort", caption: "Orte", columns: 2 }]]);
    expect(s.threads).toEqual([thread]);
    expect(s.views).toEqual([view]);
    expect(isCheckbox(s.checkboxes, 1, 1) && isCheckbox(s.checkboxes, 3, 3)).toBe(true);
    expect(isCheckbox(s.checkboxes, 1, 2) || isCheckbox(s.checkboxes, 9, 1)).toBe(false);
    expect(b.queries).toEqual([query]);
    const again = fromRust(toRust(b, calculate(b)));
    expect([again.queries, again.sheets[0].threads, again.sheets[0].views, again.sheets[0].checkboxes]).toEqual([b.queries, s.threads, s.views, s.checkboxes]);
  });

  it("is left out where it doesn't fit", () => {
    for (const x of ["", "{", "null", "5", "[]", '"x"', { v: 2, sheets: [{ threads: [thread] }] }, { v: 1 }, { v: 1, sheets: 5, queries: "abc" }, { v: 1, sheets: [null, 7, "x"], queries: [null, 1, {}, { name: 5 }, { ...query, kind: "exe" }, { ...query, source: ["x"] }] }]) {
      const b = opened(x);
      expect([b.queries, b.sheets[0].threads, b.sheets[0].views, b.sheets[0].checkboxes, b.sheets[0].objects]).toEqual([[], [], [], [], []]);
    }
    expect(sheet({ threads: [{ id: "a", r: 1, c: 2 }, { ...thread, r: "1" }, { ...thread, comments: "x" }, { ...thread, comments: [] }, { ...thread, r: -1 }, { ...thread, c: 99999 }] }).threads).toEqual([]);
    expect(sheet({ threads: [thread, thread] }).threads).toHaveLength(1);
    expect(sheet({ threads: [{ ...thread, comments: [null, { author: 5, text: { a: 1 } }] }] }).threads![0].comments).toEqual([{ author: "", date: "", text: "" }]);
    expect(sheet({ slicers: [{ table: "T", column: "C" }, { table: "T", column: "C", anchor: { col: 1 } }, { table: 5, column: "C", anchor }, null] }).objects).toEqual([]);
    expect(sheet({ slicers: [{ table: "T", column: "C", caption: {}, columns: "red", anchor: { ...anchor, w: "9e9", h: 1e300, dx: null } }] }).objects[0]).toMatchObject({ anchor: { w: 180, h: 220, dx: 0 }, slicer: { table: "T", column: "C" } });
    expect(sheet({ views: [{ name: "x" }, { name: { a: 1 } }, { name: "x", hiddenRows: 5 }, { name: "y", hiddenRows: [1, "2", -3, 1e9], tableFilters: [null, { table: 1, columns: [{ col: 0, values: [1, "a"] }] }] }] }).views).toEqual([
      { name: "x", hiddenRows: [], hiddenCols: [], tableFilters: [] },
      { name: "y", hiddenRows: [1], hiddenCols: [], tableFilters: [{ table: "", columns: [{ col: 0, values: ["a"] }] }] },
    ]);
    expect(sheet({ checkboxes: [5, "", "A0", "ZZZ1", "A1:B99999999", {}, "C3"] }).checkboxes).toEqual([{ r1: 2, c1: 2, r2: 2, c2: 2 }]);
    const steps = [null, 5, { op: "constructor" }, { op: "filter", column: "A", test: "constructor" }, { op: "type", column: "A", to: "x" }, { op: "keep", columns: "A" }, { op: "top", count: "9" }, { op: "sort" }];
    expect(opened({ v: 1, sheets: [], queries: [{ ...query, steps, target: { sheet: "Tabelle1", r: 0, c: -1 } }] }).queries![0]).toMatchObject({ steps: [{ op: "keep", columns: [] }, { op: "top", count: 100 }, { op: "sort", column: "", desc: false }], target: undefined });
  });

  it("stays quick with a lot of it", () => {
    const t0 = performance.now();
    const many = Array.from({ length: 20_000 }, (_, i) => ({ ...thread, id: `t${i}`, r: i }));
    const b = newBook();
    const noted: Book = withSheet(b, 0, (s) => ({ ...s, notes: many.map((t) => ({ r: t.r, c: 3, text: "x" })) }));
    const read = fromRust({ ...toRust(noted, calculate(noted)), extras: JSON.stringify({ v: 1, sheets: [{ threads: many, checkboxes: many.map((t) => `B${t.r + 1}`) }] }) });
    expect(read.sheets[0].notes).toHaveLength(20_000);
    expect(toRust(read, calculate(read)).sheets[0].notes).toHaveLength(40_000);
    let boxes = 0;
    for (let r = 0; r < 200; r++) for (let c = 0; c < 50; c++) if (isCheckbox(read.sheets[0].checkboxes, r, c)) boxes++;
    expect(boxes).toBe(200);
    expect(performance.now() - t0).toBeLessThan(4000);
  });
});

describe("filters and slicers", () => {
  it("read a column of a million rows by its filled cells", () => {
    const rows = 1_048_575;
    const filled = setCells(newBook(), 0, [{ r: 0, c: 0, cell: { v: "Ort" } }, ...Array.from({ length: 3000 }, (_, i) => ({ r: 1 + i * 300, c: 0, cell: { v: i % 3 ? `Ort ${i % 30}` : "Berlin" } }))]);
    const b = withSheet(filled, 0, (s) => ({ ...s, autoFilter: { range: { r1: 0, c1: 0, r2: rows, c2: 0 }, columns: [{ col: 0, values: ["Berlin"] }] } }));
    const values = calculate(b);
    const t0 = performance.now();
    const texts = filterValues(b, values, 0, 0);
    expect([texts[0], texts[1], texts[2], texts.at(-1), texts.length]).toEqual(["Berlin", "Ort 1", "Ort 2", "", 22]);
    expect(slicerSource(b, 0, { table: "", column: "Ort" }, values)).toMatchObject({ r1: 1, r2: rows, selected: ["Berlin"] });
    expect(columnTexts(b, values, 0, 0, 1, 1).get("Berlin")).toBe("Berlin");
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("data of a query", () => {
  const tooLarge = "zu groß";
  it("has to fit a sheet", () => {
    expect(() => parseDelimited(",".repeat(20_000))).toThrow(tooLarge);
    expect(() => parseJson(JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ({ [`k${i}`]: 1 }))))).toThrow(tooLarge);
    expect(() => parseJson(JSON.stringify([Array(20_000).fill(1)]))).toThrow(tooLarge);
    expect(parseDelimited("\n".repeat(100_000) + "a;b\n\n1;2\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseJson('[{"constructor":1},"abc",null,{"length":2}]')).toEqual([["constructor", "length"], [1, null], [null, null], [null, null], [null, 2]]);
  });
  it("can't be multiplied by its steps", () => {
    const wide = [Array.from({ length: 10_000 }, (_, i) => `c${i}`), ...Array.from({ length: 2_000 }, () => ["x"])];
    expect(() => applySteps(wide, [{ op: "keep", columns: wide[0] }])).toThrow(tooLarge);
    expect(applySteps([["a", "b"], [1, 2]], [{ op: "keep", columns: Array(1_000_000).fill("b") }])).toEqual([["b"], [2]]);
    const t0 = performance.now();
    const long = [["a"], ...Array.from({ length: 100_000 }, (_, i) => [`Wert ${(i * 7919) % 100_000}`])];
    expect(applySteps(long, [{ op: "sort", column: "a" }])[2]).toEqual(["Wert 1"]);
    expect(performance.now() - t0).toBeLessThan(3000);
    const row = Array(16_000).fill("x");
    expect(() => applySteps(Array(20).fill(row), Array.from({ length: 5_000 }, () => ({ op: "top" as const, count: 50 })))).toThrow(tooLarge);
  });
});
