import { describe, expect, it } from "vitest";
import { cssColor, cssFont, cssText } from "./css";

describe("values inside styles", () => {
  it("lets colours through", () => {
    for (const c of ["#fff", "#12345678", "#1F3864", "red", "transparent", "currentColor", "rgb(1, 2, 3)", "rgba(1,2,3,.5)", "hsl(120 50% 40% / 0.5)"]) expect(cssColor(c)).toBe(c);
    expect(cssColor(" #abc ")).toBe("#abc");
  });

  it("refuses what isn't a colour", () => {
    for (const c of ["", "#ff", "#12345", "red;position:fixed", "url(https://example.com/x)", 'red"/><image href="x', "rgb(1,2,3);x", "rgb(url(x))", "var(--x)", "expression(1)", "red\n}", null, undefined, 5, {}, ["red"]]) expect(cssColor(c), String(c)).toBe("");
  });

  it("keeps font names names", () => {
    for (const f of ["Calibri", "ＭＳ 明朝", "@MS Gothic", "Tom's Font & Co", "AR PL UMing (TW)"]) expect(cssFont(f)).toBe(f);
    expect(cssFont('x", serif} body{display:none;}\n')).toBe("x, serif bodydisplay:none");
    expect(cssFont("a\\")).toBe("a");
    expect(cssFont("x".repeat(500))).toHaveLength(100);
    expect(cssFont(null)).toBe("");
  });

  it("writes text as one string", () => {
    expect(cssText("Seite 1")).toBe('"Seite 1"');
    // Every kind of line break ends a string in a style sheet.
    expect(cssText("a\nb\r\nc\rd\fe")).toBe('"a\\a b\\a c\\a d\\a e"');
    expect(cssText('"; } body { display: none } \\')).toBe('"\\22 ; } body { display: none } \\5c "');
    expect(cssText("</style>")).toBe('"\\3c /style>"');
    expect(cssText("a\u0000b\tc")).toBe('"ab\tc"');
  });
});
