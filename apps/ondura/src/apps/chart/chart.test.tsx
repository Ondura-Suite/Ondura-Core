import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CHART_KINDS, type Chart, type ChartKind, ChartView, waterfallBars } from "./ChartView";
import { buildTree } from "./hierarchy";
import { MAX_POINTS, drawable, niceScale, ticksOf } from "./points";

const draw = (chart: Chart) => renderToStaticMarkup(<ChartView chart={chart} width={480} height={300} />);
const chart = (kind: ChartKind, values: (number | null)[], more: Partial<Chart["series"][0]> = {}): Chart => ({ kind, legend: "r", labels: true, series: [{ categories: values.map((_, i) => `K${i}`), values, ...more }] });

describe("axes", () => {
  it("have rounded steps", () => {
    expect(niceScale(0, 97)).toEqual({ lo: 0, hi: 100, step: 20 });
    expect(ticksOf(niceScale(0, 97))).toEqual([0, 20, 40, 60, 80, 100]);
    expect(ticksOf(niceScale(-0.3, 0.25))).toEqual([-0.4, -0.2, 0, 0.2, 0.4]);
    expect(ticksOf(niceScale(0, 1e-12)).length).toBe(6);
  });

  it("come to an end for any numbers", () => {
    const odd = [0, 1, -1, 1e16, 1e16 + 2, 1e300, 1e300 * (1 + 1e-15), -1e300, 5e-324, 1e-320, Number.MAX_VALUE, -Number.MAX_VALUE, NaN, Infinity];
    for (const a of odd)
      for (const b of odd) {
        const ticks = ticksOf(niceScale(Math.min(a, b), Math.max(a, b)));
        expect(ticks.length).toBeLessThanOrEqual(100);
      }
  });
});

describe("charts of any file", () => {
  it("draw odd numbers", () => {
    const values = [1e16, 1e16 + 2, null, 5e-324, -1e300, Number.MAX_VALUE];
    for (const { kind } of CHART_KINDS) {
      expect(draw(chart(kind, values)), kind).toContain("<svg");
      expect(draw(chart(kind, [1e16, 1e16 + 2])), kind).toContain("<svg");
      expect(draw(chart(kind, [])), kind).toContain("<svg");
    }
  });

  it("draw as many points as can be seen", () => {
    const many = Array.from({ length: 3 * MAX_POINTS }, (_, i) => (i % 7) + 1);
    for (const kind of ["column", "pie", "waterfall", "treemap", "sunburst", "boxWhisker"] as const) {
      const c = chart(kind, many, { levels: many.map((_, i) => [`A${i % 10}`, `B${i}`]) });
      expect(draw(c).split("<").length, kind).toBeLessThan(10 * MAX_POINTS);
    }
    const values = Array.from({ length: 300_000 }, (_, i) => (i === 123_456 ? 1000 : (i % 7) + 1));
    const line = drawable(chart("line", values)).series[0];
    expect(line.values.length).toBeLessThanOrEqual(MAX_POINTS);
    // The peak is still there, with its name.
    expect(line.categories[line.values.indexOf(1000)]).toBe("K123456");
    const pie = drawable(chart("pie", values)).series[0];
    expect(pie.values.reduce<number>((a, b) => a + (b ?? 0), 0)).toBe(values.reduce((a, b) => a + b, 0));
    const small = chart("column", [1, 2, 3]);
    expect(drawable(small).series[0]).toBe(small.series[0]);
  });

  it("has labels of a sensible length", () => {
    const long = "Ab".repeat(500_000);
    const c = chart("column", [1, 2, 3]);
    for (const { kind } of CHART_KINDS) {
      const markup = draw({ ...c, kind, title: long, series: [{ ...c.series[0], name: long, categories: [long, long, long], levels: [[long], [long], [long]] }] });
      expect(markup.length, kind).toBeLessThan(50_000);
    }
  });

  it("have no levels without end", () => {
    const path = Array.from({ length: 16_384 }, (_, i) => `L${i}`);
    const c = chart("sunburst", [1, 2], { levels: [path, [...path.slice(0, 100), "x"]] });
    expect(draw(c)).toContain("<svg");
    expect(draw({ ...c, kind: "treemap" })).toContain("<svg");
    const tree = buildTree({ categories: [], values: [1, 2, 3], levels: [["a", "b"], ["a", "constructor"], ["__proto__"]] });
    expect(tree.children.map((n) => [n.name, n.value, n.children.length])).toEqual([["a", 3, 2], ["__proto__", 3, 0]]);
  });

  it("count the totals of a waterfall", () => {
    expect(waterfallBars([5, -2, 3], [2]).map((b) => [b.from, b.to, b.kind])).toEqual([[0, 5, "up"], [5, 3, "down"], [0, 3, "total"]]);
  });
});
