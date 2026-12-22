import { describe, expect, it } from "vitest";
import { A4 } from "./model";
import { pastedControl, pastedPage, pastedStart } from "./paste";
import { styleCss } from "./styles";

describe("pasted sections and form fields", () => {
  it("keep what this program copied", () => {
    const page = { ...A4, gutterMm: 5, vAlign: "center" as const, start: null, titlePage: true, lineNumbers: { countBy: 5, start: 1, distanceMm: null, restart: "newPage" as const }, header: [{ type: "paragraph" as const, content: [{ type: "text" as const, text: "Kopf" }] }], footer: null, headerFirst: null, footerFirst: null, headerEven: null, footerEven: null };
    expect(pastedPage(JSON.stringify(page))).toEqual(page);
    const control = { kind: "dropdown" as const, title: "Auswahl", value: "a", checked: false, items: ["a", "b"], format: "", placeholder: false };
    expect(pastedControl(JSON.stringify(control))).toEqual(control);
    expect(pastedStart("evenPage")).toBe("evenPage");
  });

  it("refuse or limit anything else", () => {
    for (const json of [null, "", "{", "5", "[]", "null", "{}", '{"widthMm":"210","heightMm":297}', '{"widthMm":1e999,"heightMm":297}']) expect(pastedPage(json), String(json)).toBeNull();
    const p = pastedPage('{"widthMm":0.0001,"heightMm":1e9,"marginLeftMm":1e9,"marginTopMm":-5,"header":[{"type":"paragraph"}],"footer":"x","vAlign":"constructor","start":"constructor","lineNumbers":{"countBy":0,"start":1,"restart":"constructor"}}')!;
    expect([p.widthMm, p.heightMm, p.marginTopMm]).toEqual([20, 3000, 0]);
    expect(p.widthMm - p.marginLeftMm - p.marginRightMm - (p.gutterMm ?? 0)).toBeGreaterThanOrEqual(10);
    expect([p.header, p.footer, p.vAlign, p.start]).toEqual([null, null, null, null]);
    expect(p.lineNumbers).toEqual({ countBy: 1, start: 1, distanceMm: null, restart: "newPage" });
    expect(pastedControl("5")).toBeNull();
    expect(pastedControl('{"kind":"constructor","items":5,"value":{"a":1}}')).toEqual({ kind: "text", title: "", value: "", checked: false, items: [], format: "", placeholder: false });
    expect(pastedStart("constructor")).toBeNull();
  });
});

describe("styles of a document", () => {
  it("write only plain values", () => {
    expect(styleCss([{ id: "heading1", font: "Arial", size: 20, color: "#ff0000", align: "center" }])).toBe('.nx-paper .ProseMirror h1, .nx-print-root h1 { font-family: "Arial", sans-serif; font-size: 20pt; color: #ff0000; text-align: center; }');
    const evil = 'x"} body { display: none } .a { color: red';
    const css = styleCss([{ id: "normal", font: evil, color: evil, align: evil }, { id: evil, size: 5 }, { id: "constructor", size: 5 }]);
    expect(css).not.toMatch(/body \{/);
    expect(css.match(/\{/g)).toHaveLength(2);
  });
});
