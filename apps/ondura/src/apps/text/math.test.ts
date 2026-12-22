import { describe, expect, it } from "vitest";
import { latexToMathml, latexToOmml, ommlToLatex } from "./math";

describe("formulas", () => {
  it("builds MathML", () => {
    const m = latexToMathml("x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}");
    expect(m).toContain("<mfrac>");
    expect(m).toContain("<msqrt>");
    expect(m).toContain("<msup><mi>b</mi><mn>2</mn></msup>");
    expect(m).toContain("<mo>±</mo>");
  });

  it("round-trips through Office Math", () => {
    for (const f of ["\\frac{a}{b}", "x^{2}", "\\sum_{i=1}^{n} i", "\\sqrt[3]{x}", "a_{n}", "E = mc^2"]) {
      const omml = latexToOmml(f);
      expect(omml.startsWith("<m:oMath>")).toBe(true);
      const back = ommlToLatex(omml);
      expect(latexToOmml(back)).toBe(omml);
    }
  });

  it("reads Word formulas", () => {
    const omml = '<m:oMath><m:sSup><m:e><m:r><m:t>e</m:t></m:r></m:e><m:sup><m:r><m:t>iπ</m:t></m:r></m:sup></m:sSup><m:r><m:t>+1=0</m:t></m:r></m:oMath>';
    expect(ommlToLatex(omml)).toBe("e^{i\\pi}+1=0");
  });

  it("shows any text, however it is made", () => {
    // Endless nesting ends as text instead of in a stack overflow.
    for (const f of ["{", "(", "x^", "x_", "\\frac", "\\sqrt[", "\\left(", "\\sum_"]) {
      expect(latexToMathml(f.repeat(50_000))).toContain("<math");
      expect(latexToOmml(f.repeat(50_000))).toContain("<m:oMath>");
    }
    const deep = `<m:oMath>${"<m:sSup><m:e>".repeat(5000)}<m:r><m:t>x</m:t></m:r>${"</m:e></m:sSup>".repeat(5000)}<m:r><m:t>y</m:t></m:r></m:oMath>`;
    expect(ommlToLatex(deep).endsWith("y")).toBe(true);
    // Half a formula, as while typing.
    for (const f of ["\\frac", "\\frac{a}", "\\sqrt", "x^", "\\sum_", "\\left", "\\left(x\\right", "\\", "(", "\\text"]) expect(latexToMathml(f)).toContain("</math>");
    // Names every object has are no symbols.
    expect(latexToMathml("\\constructor \\__proto__ \\toString")).toContain("<mi>constructor</mi>");
    expect(ommlToLatex("<m:oMath><m:r><m:t>a&#x110000;&#xFFFFFFFFFF;b</m:t></m:r></m:oMath>")).toBe("a\ufffd\ufffdb");
  });
});
