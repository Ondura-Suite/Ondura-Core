import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ondura", () => ({ onduraApi: vi.fn(), onduraBlob: vi.fn(), onduraUpload: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

// The smallest PNG: signature, IHDR (1×1) and IEND.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

describe("drawings shared with the server's web app", () => {
  it("keeps the strokes in a PNG text chunk", async () => {
    const { pngText, pngWithText } = await import("./ondnotes");
    const text = JSON.stringify({ v: 1, strokes: [{ c: "#e81123", w: 3, p: [1, 2, 3, 4] }] });
    const png = pngWithText(PNG, "ondura-ink", text);
    expect(pngText(png, "ondura-ink")).toBe(text);
    expect(pngText(png, "other")).toBeNull();
    expect(pngText(PNG, "ondura-ink")).toBeNull();
    // IEND stays last; the chunk's CRC is that of its type and data.
    expect(Array.from(png.slice(-8, -4))).toEqual([0x49, 0x45, 0x4e, 0x44]);
    const len = new DataView(png.buffer).getUint32(PNG.length - 12);
    expect(len).toBe(text.length + "ondura-ink".length + 1);
  });

  it("converts strokes both ways", async () => {
    const { fromServerInk, toServerInk } = await import("./ondnotes");
    const web = JSON.stringify({ v: 1, strokes: [{ c: "#000000", w: 3, p: [10, 20, 500, 300] }, { c: "#ffd400", w: 3, m: true, p: [0, 0, 100, 100] }] });
    const d = fromServerInk(web, "/mail/api/image/abc")!;
    expect(d.w).toBe(1000);
    expect(d.src).toBe("/mail/api/image/abc");
    expect(d.s[1]).toEqual({ c: "#ffd400", w: 12, hl: true, p: [0, 0, 100, 100] });
    const back = JSON.parse(toServerInk(d));
    expect(back.strokes[0]).toEqual({ c: "#000000", w: 3, p: [10, 20, 500, 300] });
    expect(back.strokes[1]).toEqual({ c: "#ffd400", w: 3, m: true, p: [0, 0, 100, 100] });
    // A narrower drawing is scaled into the web canvas.
    const small = JSON.parse(toServerInk({ w: 500, h: 200, s: [{ c: "#000000", w: 2, p: [0, 0, 500, 100] }] }));
    expect(small.strokes[0].p).toEqual([0, 0, 1000, 200]);
  });
});
