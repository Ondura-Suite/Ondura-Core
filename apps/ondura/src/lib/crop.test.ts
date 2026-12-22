import { describe, expect, it } from "vitest";
import { MAX_ZOOM, clampPlacement, leastScale, turnRight, zoomBy } from "./crop";

const pic = { w: 800, h: 400 };
const frame = { w: 200, h: 200 };
const start = { x: 0, y: 0, k: 0.5, turn: 0 };

describe("fitting a picture into a frame", () => {
  it("starts at the scale that just fills the frame", () => {
    expect(leastScale(pic, frame, 0)).toBe(0.5);
    expect(leastScale(pic, { w: 320, h: 180 }, 1)).toBe(0.8);
  });
  it("never leaves a gap in the frame", () => {
    expect(clampPlacement({ ...start, x: 500, y: 30 }, pic, frame)).toEqual({ x: 100, y: 0, k: 0.5, turn: 0 });
    expect(clampPlacement({ ...start, k: 0.1 }, pic, frame).k).toBe(0.5);
  });
  it("keeps the point under the pointer when zooming", () => {
    const p = zoomBy(start, 2, pic, frame, 40, 20);
    expect(p).toEqual({ x: -40, y: -20, k: 1, turn: 0 });
    expect(zoomBy(start, 100, pic, frame).k).toBe(0.5 * MAX_ZOOM);
  });
  it("comes back to where it was after four turns", () => {
    let p = zoomBy({ ...start, x: 60 }, 1.5, pic, frame);
    const first = p;
    for (let i = 0; i < 4; i++) p = turnRight(p, pic, frame);
    expect(p.x).toBeCloseTo(first.x);
    expect(p.y).toBeCloseTo(first.y);
    expect(p.k).toBeCloseTo(first.k);
    expect(p.turn).toBe(0);
  });
});
