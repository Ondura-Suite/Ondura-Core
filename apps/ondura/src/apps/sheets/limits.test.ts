// A table from someone else is worked out as soon as it is open: whatever its
// formulas ask for, the window must go on and the memory must not run full.
import { describe, expect, it } from "vitest";
import { FUNCTIONS, isError, textPattern } from "./formula";
import { type Book, type SCell, calculate, key, newBook, parseA1, setCells } from "./model";

type Cells = Record<string, string | number>;

function book(cells: Cells, names: Book["names"] = []): Book {
  const updates = Object.entries(cells).map(([ref, x]) => {
    const { r, c } = parseA1(ref)!;
    const cell: SCell = typeof x === "string" && x.startsWith("=") ? { f: x.slice(1) } : { v: x };
    return { r, c, cell };
  });
  return { ...setCells(newBook(), 0, updates), names };
}

function value(cells: Cells, ref: string, names?: Book["names"]) {
  const { r, c } = parseA1(ref)!;
  const v = calculate(book(cells, names))[0].get(key(r, c));
  return isError(v) ? v.error : v;
}

const rows = (n: number, f: (row: number) => string | number): Cells => Object.fromEntries(Array.from({ length: n }, (_, i) => [`A${i + 1}`, f(i + 1)]));

describe("long chains of cells", () => {
  it("works out a balance that starts at the bottom", () => {
    expect(value(rows(20000, (r) => (r < 20000 ? `=A${r + 1}+1` : 1)), "A1")).toBe(20000);
    // Functions must not turn a chain that is too long for the stack into an error.
    expect(value(rows(6000, (r) => (r < 6000 ? `=IF(B${r}="",IFERROR(SUM(A${r + 1},1),0),0)` : 1)), "A1")).toBe(6000);
  });

  it("still finds a circle", () => {
    const circle = rows(3000, (r) => (r < 3000 ? `=A${r + 1}+1` : "=A1"));
    expect(value(circle, "A1")).toBe("#CIRC!");
    expect(value(circle, "A2000")).toBe("#CIRC!");
  });

  it("keeps values that branch and meet again", () => {
    const cells: Cells = { ...rows(500, (r) => (r < 500 ? `=A${r + 1}+B${r}` : 1)), ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`B${i + 1}`, i < 499 ? `=A${i + 2}*0+1` : 1])) };
    expect(value(cells, "A1")).toBe(500);
  });
});

describe("formulas that want too much", () => {
  it.each([
    ["=SEQUENCE(1E+9,1E+9)", "#CALC!"],
    ["=SUM(SEQUENCE(1E+15))", "#CALC!"],
    ["=MUNIT(1E+9)", "#CALC!"],
    ["=EXPAND(1,1E+9,1E+9)", "#CALC!"],
    ["=SUM(MAKEARRAY(1E+6,1E+6,LAMBDA(r,c,1)))", "#CALC!"],
    ["=WRAPROWS(1,1E+12)", "#CALC!"],
    ["=WORKDAY(40000,1E+15)", "#NUM!"],
    ["=NETWORKDAYS(40000,1E+15)", "#NUM!"],
    ["=WORKDAY.INTL(40000,2E+9)", "#NUM!"],
    ["=FACT(1E+15)", "#NUM!"],
    ["=FACTDOUBLE(1E+15)", "#NUM!"],
    ["=COUPNUM(-1E+15,40000,4)", "#NUM!"],
    ["=DB(1000,1,1E+15,1E+15)", "#CALC!"],
    ["=OFFSET(B1:B3,1E+300,0)", "#REF!"],
    ["=OFFSET(B1,1048576,0)", "#REF!"],
    ["=REPT(\"x\",1E+9)", "#VALUE!"],
    ["=LEN(SUBSTITUTE(REPT(\"a\",16000),\"a\",REPT(\"b\",32000)))", "#VALUE!"],
    ["=REDUCE(\"x\",SEQUENCE(28),LAMBDA(a,b,a&a))", "#VALUE!"],
    ["=LET(f,LAMBDA(g,g(g)),f(f))", "#CALC!"],
    [`=1${"+1".repeat(20000)}`, "#CALC!"],
  ])("%s", (f, error) => {
    expect(value({ A1: f }, "A1")).toBe(error);
  });

  it("stops formulas that double their work at every step", { timeout: 60000 }, () => {
    const twice = "=LET(f,LAMBDA(g,n,IF(n<1,1,g(g,n-1)+g(g,n-1))),f(f,60))";
    const cells = { ...rows(20, () => twice), B1: "=SUM(C1:C3)", C1: 2, C3: 3 };
    const values = calculate(book(cells))[0];
    expect(values.get(key(19, 0))).toEqual({ error: "#CALC!" });
    // The others are worked out all the same.
    expect(values.get(key(0, 1))).toBe(5);
    const names = Array.from({ length: 32 }, (_, i) => ({ name: `n${i}x`, formula: i < 31 ? `n${i + 1}x+n${i + 1}x` : "1", hidden: false }));
    expect(value({ A1: "=n0x" }, "A1", names)).toBe("#CALC!");
  });

  it("reads a range over the whole sheet with one far cell", () => {
    expect(value({ XFD1048576: 1, A1: "=SUM(A2:XFD1048576)" }, "A1")).toBe("#CALC!");
    expect(value({ A1048576: 3, B1: "=SUM(A:A)" }, "B1")).toBe(3);
  });

  it("comes back from every function", { timeout: 120000 }, () => {
    const big = ["1E+15", "-1E+15", "1E+300", "1E-15", "1E+9"];
    const slow: string[] = [];
    for (const name of Object.keys(FUNCTIONS)) {
      const calls = big.flatMap((v) => [1, 2, 3, 4, 5].map((n) => Array(n).fill(v).join(",")));
      calls.push("40000,1E+15", "40000,1E+15,1", "2,1E+15,1E+15", "0.5,1E+15,2,1E+15,1E+15,0", "1000,1,1E+15,1E+15,2", "B1:B3,1E+15,1E+15");
      const cells = Object.fromEntries(calls.map((a, i) => [`D${i * 3 + 1}`, `=${name}(${a})`]));
      const begun = performance.now();
      calculate(book({ ...cells, B1: 1, B2: 2, B3: 3 }));
      if (performance.now() - begun > 15000) slow.push(name);
    }
    expect(slow).toEqual([]);
  });
});

describe("long lists and odd names", () => {
  it("finds the smallest and largest of a long column", () => {
    const b = book(rows(130000, (r) => (r * 7919) % 130003));
    const cells = setCells(b, 0, ["=MIN(A1:A130000)", "=MAX(A1:A130000)", "=MAX(A1:A130000,200000)-MIN(A1:A130000,-5)"].map((f, i) => ({ r: i, c: 2, cell: { f: f.slice(1) } })));
    const values = calculate(cells)[0];
    expect([0, 1, 2].map((r) => values.get(key(r, 2)))).toEqual([1, 130002, 200005]);
  });

  it("takes names of the language itself for ordinary names", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(value({ A1: `=LET(${name},1,${name}+1)` }, "A1"), name).toBe(2);
      expect(value({ A1: `=${name}` }, "A1"), name).toBe("#NAME?");
      expect(value({ A1: `=${name}(1)` }, "A1"), name).toBe("#NAME?");
    }
  });
});

describe("text patterns", () => {
  const covers = (pattern: string, text: string) => textPattern(pattern)(text, 0, true) === 0;

  it("covers the whole text", () => {
    for (const [p, t] of [["a*c", "abc"], ["a*c", "AC"], ["*b*", "abc"], ["?b?", "abc"], ["*", ""], ["", ""], ["a~*c", "a*c"], ["~?", "?"], ["~~a", "~a"], ["a*b*c", "axxbyyc"], ["*.txt", "a\nb.txt"], ["a??", "aÄß"], ["*İx", "aİX"]]) expect(covers(p, t), `${p} ${t}`).toBe(true);
    for (const [p, t] of [["a*c", "abcd"], ["?b?", "ab"], ["a~*c", "abc"], ["", "x"], ["a*a", "a"], ["ab*bc", "abc"], ["a.c", "abc"]]) expect(covers(p, t), `${p} ${t}`).toBe(false);
  });

  it("finds the first place", () => {
    const find = (p: string, t: string, from = 0) => textPattern(p)(t, from, false);
    expect(find("b?d", "abcbxd")).toBe(3);
    expect(find("b*d", "abcbxd")).toBe(1);
    expect(find("A", "banana", 2)).toBe(3);
    expect(find("x", "banana")).toBe(-1);
    expect(find("~*", "a*b")).toBe(1);
    expect(value({ A1: "Preis: 5 * 3", B1: "=SEARCH(\"~*\",A1)", C1: "=SEARCH(\"5*3\",A1,4)" }, "B1")).toBe(10);
  });

  it("goes through long texts once", () => {
    const cells = { A1: "a".repeat(30000), B1: "=COUNTIF(A1,\"*a*a*a*a*a*a*a*b\")", C1: "=SEARCH(\"a*a*a*a*a*a*a*b\",A1)", D1: "=COUNTIF(A1,\"*a*a*a*a*a*a*a\")" };
    expect(value(cells, "B1")).toBe(0);
    expect(value(cells, "C1")).toBe("#VALUE!");
    expect(value(cells, "D1")).toBe(1);
  });
});
