import { beforeEach, describe, expect, it } from "vitest";
import { allowSources, knownSource } from "./querySources";

describe("sources of data queries", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    });
  });

  it("knows what was allowed, exactly", () => {
    const web = { kind: "web" as const, source: "https://example.com/prices.csv" };
    expect(knownSource(web)).toBe(false);
    allowSources([web]);
    expect(knownSource(web)).toBe(true);
    expect(knownSource({ ...web, source: `${web.source}?who=anna` })).toBe(false);
    // An allowed address says nothing about a file of the same name.
    expect(knownSource({ kind: "csv", source: web.source })).toBe(false);
  });

  it("takes a file for the same whatever is read from it", () => {
    allowSources([{ kind: "csv", source: "C:\\Daten\\a.csv" }]);
    expect(knownSource({ kind: "json", source: "C:\\Daten\\a.csv" })).toBe(true);
    expect(knownSource({ kind: "csv", source: "\\\\host\\c$\\Daten\\a.csv" })).toBe(false);
  });

  it("keeps the latest five hundred and survives odd contents", () => {
    allowSources(Array.from({ length: 600 }, (_, i) => ({ kind: "csv" as const, source: `/f${i}` })));
    expect(knownSource({ kind: "csv", source: "/f0" })).toBe(false);
    expect(knownSource({ kind: "csv", source: "/f599" })).toBe(true);
    for (const odd of ["{", "5", '{"a":1}', "[1,null]"]) {
      store.set("ondura-sheets.querySources", odd);
      expect(knownSource({ kind: "csv", source: "/f599" })).toBe(false);
    }
    allowSources([{ kind: "csv", source: "/again" }]);
    expect(knownSource({ kind: "csv", source: "/again" })).toBe(true);
  });
});
