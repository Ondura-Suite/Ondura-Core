// Axes and points of a chart: whatever numbers a file has, and however many.

import type { Chart, ChartSeries } from "./ChartView";
import { most } from "../../lib/extremes";

/** Rounded axis bounds and tick step. */
export function niceScale(min: number, max: number, ticks = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, step: 0.2 };
  if (min === max) {
    if (min === 0) return { lo: 0, hi: 1, step: 0.2 };
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const span = max - min;
  const raw = span / ticks;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  // Numbers of 17 digits that lie close together: a step this small is lost
  // when it is added to them, and drawing the axis would never come to its end.
  if (!(lo + step > lo && hi + step > hi)) return { lo: min, hi: max, step: span };
  return { lo, hi: hi === lo ? lo + step : hi, step };
}

/** The values with a line of the grid, from the bottom to the top. */
export function ticksOf(sc: { lo: number; hi: number; step: number }): number[] {
  const t: number[] = [];
  for (let v = sc.lo; v <= sc.hi + sc.step / 2 && t.length < 100; v += sc.step) t.push(sc.step < 1e-8 ? v : Math.round(v * 1e9) / 1e9);
  return t;
}

/** Columns, points or slices that are drawn at most: every one is an element
 *  of the page, a chart is some hundred pixels wide, and a file can have
 *  millions of values. */
export const MAX_POINTS = 20_000;

/** Longest text next to a point. */
const MAX_LABEL = 200;

export const shortLabel = (s: string) => (s.length > MAX_LABEL ? s.slice(0, MAX_LABEL) : s);

/** The chart as it is drawn. Of more values than that, one of every few next to
 *  each other stays: the one furthest from zero, so that peaks can still be
 *  seen; slices of a circle are added up. */
export function drawable(chart: Chart): Chart {
  const long = (s: ChartSeries) => (s.name?.length ?? 0) > MAX_LABEL || s.categories.some((c) => c.length > MAX_LABEL);
  const series = chart.series.map((s) => (long(s) ? { ...s, name: s.name && shortLabel(s.name), categories: s.categories.map(shortLabel) } : s));
  const short: Chart = { ...chart, title: chart.title && shortLabel(chart.title), series };
  // These work on all values and draw few things.
  if (chart.kind === "histogram" || chart.kind === "boxWhisker" || chart.kind === "waterfall" || chart.kind === "treemap" || chart.kind === "sunburst") return short;
  const n = most(series.map((s) => s.values.length), 0);
  const step = Math.ceil((n * series.length) / MAX_POINTS);
  if (step <= 1) return short;
  const pie = chart.kind === "pie" || chart.kind === "doughnut";
  const groups: { from: number; at: number }[] = [];
  for (let from = 0; from < n; from += step) {
    let at = from;
    let furthest = 0;
    if (!pie)
      for (let i = from; i < Math.min(n, from + step); i++)
        for (const s of series) {
          const d = Math.abs(s.values[i] ?? 0);
          if (d > furthest) [furthest, at] = [d, i];
        }
    groups.push({ from, at });
  }
  const sum = (s: ChartSeries, from: number) => {
    let total = 0;
    for (let i = from; i < Math.min(s.values.length, from + step); i++) total += Math.max(0, s.values[i] ?? 0);
    return total;
  };
  return {
    ...short,
    series: series.map((s) => ({
      ...s,
      categories: s.categories.length ? groups.map((g) => s.categories[g.at] ?? String(g.at + 1)) : [],
      values: groups.map((g) => (pie ? sum(s, g.from) : (s.values[g.at] ?? null))),
    })),
  };
}
