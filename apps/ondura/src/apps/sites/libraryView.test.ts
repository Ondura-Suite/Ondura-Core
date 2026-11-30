import { describe, expect, it } from "vitest";
import { BLANK_VIEW, applyView, filterValues, shownColumns, sortBy } from "./libraryView";
import type { DriveEntry, LibraryColumn } from "./api";

const cols: LibraryColumn[] = [
  { id: 1, name: "Status", kind: "choice", choices: ["Entwurf", "Fertig"] },
  { id: 2, name: "Betrag", kind: "number", choices: [] },
];
const item = (id: number, name: string, fields: Record<string, string>, extra: Partial<DriveEntry> = {}): DriveEntry =>
  ({ id, drive: 1, parent: null, kind: "file", name, size: id * 10, updated: 100 - id, fields, ...extra }) as DriveEntry;
const items = [item(1, "b.pdf", { "1": "Fertig", "2": "20" }), item(2, "a.pdf", { "1": "Entwurf", "2": "100" }), item(3, "Ordner", {}, { kind: "folder" }), item(4, "c.pdf", { "2": "3" })];

describe("library views", () => {
  it("sort folders first, then by name or a column", () => {
    expect(applyView(items, cols, BLANK_VIEW).map((e) => e.name)).toEqual(["Ordner", "a.pdf", "b.pdf", "c.pdf"]);
    const byAmount = sortBy(BLANK_VIEW, "c2");
    expect(applyView(items, cols, byAmount).map((e) => e.name)).toEqual(["Ordner", "c.pdf", "b.pdf", "a.pdf"]);
    expect(applyView(items, cols, sortBy(byAmount, "c2")).map((e) => e.name)).toEqual(["Ordner", "a.pdf", "b.pdf", "c.pdf"]);
    expect(sortBy(BLANK_VIEW, "name").descending).toBe(true);
  });
  it("filter on a column, keeping folders", () => {
    expect(applyView(items, cols, { ...BLANK_VIEW, filter: "1:Fertig" }).map((e) => e.name)).toEqual(["Ordner", "b.pdf"]);
    expect(filterValues(cols[1], items)).toEqual(["100", "20", "3"]);
  });
  it("show the chosen columns", () => {
    expect(shownColumns(cols, BLANK_VIEW).length).toBe(2);
    expect(shownColumns(cols, { ...BLANK_VIEW, columns: [2] }).map((c) => c.name)).toEqual(["Betrag"]);
  });
});
