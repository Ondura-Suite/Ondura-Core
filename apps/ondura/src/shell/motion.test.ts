// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KINDS, wayOf } from "./motion";

const sources = import.meta.glob<string>("../**/*.tsx", { eager: true, query: "?raw", import: "default" });
/** The words written into an attribute, also the ones in `{x ? "a" : "b"}`. */
function words(attribute: string): Set<string> {
  const found = new Set<string>();
  for (const text of Object.values(sources))
    for (const [, plain, code] of text.matchAll(new RegExp(`${attribute}=(?:"([^"]*)"|\\{([^}]*)\\})`, "g")))
      for (const s of plain !== undefined ? [plain] : [...code.matchAll(/"([^"]*)"/g)].map((m) => m[1])) for (const w of s.split(" ")) if (w) found.add(w);
  return found;
}

describe("what the pages say about themselves", () => {
  it("names only kinds and ways to move that exist", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect([...words("data-surface")].filter((w) => !(w in KINDS))).toEqual([]);
    expect([...words("data-moves")].filter((w) => !["grid", "quiet", "sizes", "talk", "fade"].includes(w))).toEqual([]);
  });

  it("knows where a page comes from", () => {
    expect(wayOf("week|2026-12-28", "week|2026-12-21")).toBe(1);
    expect(wayOf("week|2026-12-21", "week|2026-12-28")).toBe(-1);
    expect(wayOf("|10", "|9")).toBe(1);
    // Another view, or the same page drawn again: from no side.
    expect(wayOf("month|2026-12-28", "week|2026-12-21")).toBe(0);
    expect(wayOf("|3", "|3")).toBe(0);
  });
});

describe("something that opens and closes", () => {
  const moved: string[] = [];
  let copy: HTMLElement | null = null;
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeEach(() => {
    moved.length = 0;
    copy = null;
    vi.resetModules();
    document.body.innerHTML = `<div class="fui-FluentProvider"></div>`;
    // happy-dom has neither movement nor a layout.
    Element.prototype.animate = function () {
      if (this.matches("[data-ghost]")) copy = this as HTMLElement;
      moved.push(this.id || this.localName);
      return { finish() {} } as Animation;
    };
    Element.prototype.getAnimations = () => [];
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 900, top: 100, right: 1200, bottom: 700, width: 300, height: 600, x: 900, y: 100 } as DOMRect);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
  const open = () => {
    const pane = Object.assign(document.createElement("aside"), { id: "pane", innerHTML: `<input id="name" name="name" value="x">` });
    pane.dataset.surface = "side";
    document.querySelector(".fui-FluentProvider")!.append(pane);
    return pane;
  };

  // First, because the watcher of a test goes on watching in the next one.
  it("just stands there when the system asks for less movement", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    (await import("./motion")).startMotion();
    const pane = open();
    await frame();
    await wait(80);
    pane.remove();
    await frame();
    expect(moved).toEqual([]);
    expect(document.querySelector("[data-ghost]")).toBeNull();
  });

  it("comes in, and leaves as a copy nobody can use", async () => {
    (await import("./motion")).startMotion();
    const pane = open();
    await frame();
    expect(moved).toEqual(["pane", "pane"]);
    await wait(80);
    pane.remove();
    await vi.waitFor(() => expect(copy).not.toBeNull());
    expect(copy!.inert).toBe(true);
    expect(copy!.getAttribute("aria-hidden")).toBe("true");
    expect(copy!.matches("[id], [name], [data-row]") || copy!.querySelector("[id], [name]")).toBeFalsy();
    await vi.waitFor(() => expect(document.querySelector("[data-ghost]")).toBeNull());
  });
});
