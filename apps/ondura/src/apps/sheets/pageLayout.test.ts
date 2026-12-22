import { describe, expect, it } from "vitest";
import { DEFAULT_COL, DEFAULT_PAGE, DEFAULT_ROW, MAX_COLS, MAX_ROWS, key, newSheet, type PageSetup, type SCell, type SheetState } from "./model";
import { cssContent, pageCss, printPages } from "./pageLayout";

const sheet = (cells: [number, number, SCell][], page: Partial<PageSetup> = {}): SheetState => ({ ...newSheet("Tabelle1"), cells: new Map(cells.map(([r, c, cell]) => [key(r, c), cell])), page: { ...DEFAULT_PAGE, ...page } });
const plan = (s: SheetState) => printPages(s, (c) => s.cols.get(c) ?? DEFAULT_COL, (r) => s.rows.get(r) ?? DEFAULT_ROW);
const ctx = { sheet: "Tabelle1", file: "Mappe1", now: new Date(2026, 0, 2) };

describe("printed pages", () => {
  it("run down first, then across", () => {
    const s = sheet([[0, 0, { v: 1 }], [99, 19, { v: 2 }]]);
    const { pages, cut } = plan(s);
    expect(cut).toBe(false);
    // Blank pages between two filled ones are printed.
    expect(pages.length).toBeGreaterThan(4);
    expect(pages[0].rows[0]).toBe(0);
    expect(pages[1].cols).toEqual(pages[0].cols);
    expect(pages[1].rows[0]).toBe(pages[0].rows.length);
    expect(pages.at(-1)!.rows.at(-1)).toBe(99);
    expect(pages.at(-1)!.cols.at(-1)).toBe(19);
  });

  it("don't include millions of blank ones", () => {
    const far = plan(sheet([[0, 0, { v: 1 }], [5, 5, { s: 3 }], [MAX_ROWS - 1, MAX_COLS - 1, { v: 2 }]]));
    expect(far.pages).toHaveLength(2);
    expect(far.cut).toBe(false);
    expect(far.pages[1].rows).toContain(MAX_ROWS - 1);

    const area = plan(sheet([[0, 0, { v: 1 }]], { printArea: "A1:XFD1048576", titleRows: "1:1048576", titleCols: "A:XFD" }));
    expect(area.pages.length).toBeLessThan(2000);
    expect([area.titleRows, area.titleCols]).toEqual([[], []]);
  });

  it("end where the window can't hold more", () => {
    // Margins as large as the page: every cell would get a page of its own.
    const cells = Array.from({ length: 60_000 }, (_, r): [number, number, SCell] => [r, 0, { v: r }]);
    const { pages, cut } = plan(sheet(cells, { marginTop: 100, marginLeft: 100 }));
    expect(cut).toBe(true);
    expect(pages.length).toBeGreaterThan(10_000);
    expect(pages.length).toBeLessThan(20_001);
    // Rows without any height don't pile up on one page.
    const flat = { ...sheet(cells), rows: new Map(cells.map(([r]) => [r, 0.001])) };
    for (const p of plan(flat).pages) expect(p.rows.length).toBeLessThanOrEqual(1000);
  });

  it("break where the file says so, however often", () => {
    const { pages } = plan(sheet([[0, 0, { v: 1 }], [9, 0, { v: 1 }]], { rowBreaks: [5, ...Array.from({ length: 200_000 }, (_, i) => i + 100)] }));
    expect(pages.map((p) => p.rows.length)).toEqual([5, 5]);
  });
});

describe("headers and footers", () => {
  it("stay inside their text", () => {
    expect(cssContent("Seite &P von &N", ctx)).toBe('"Seite "  counter(page)  " von "  counter(pages)');
    const css = pageCss({ ...DEFAULT_PAGE, header: '&Ca"; } body { display: none } \r x \\', footer: undefined }, ctx);
    expect(css).toContain('content: "a\\22 ; } body { display: none } \\a  x \\5c "');
    expect(css).not.toContain("\r");
  });
});
