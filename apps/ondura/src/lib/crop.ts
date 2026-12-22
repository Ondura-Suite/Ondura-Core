// Fitting a picture into a frame: where it lies, and the cut-out picture.

/** How far a picture can be enlarged beyond just filling the frame. */
export const MAX_ZOOM = 5;

export interface Size {
  w: number;
  h: number;
}

/** The picture's centre seen from the frame's centre, its scale and its quarter turns. */
export interface Placement {
  x: number;
  y: number;
  k: number;
  turn: number;
}

const turned = (pic: Size, turn: number): Size => (turn % 2 ? { w: pic.h, h: pic.w } : pic);

/** The scale at which the picture just fills the frame. */
export function leastScale(pic: Size, frame: Size, turn: number): number {
  const p = turned(pic, turn);
  return Math.max(frame.w / p.w, frame.h / p.h);
}

/** The nearest placement in which the picture covers the whole frame. */
export function clampPlacement(p: Placement, pic: Size, frame: Size): Placement {
  const least = leastScale(pic, frame, p.turn);
  const k = Math.min(least * MAX_ZOOM, Math.max(least, p.k));
  const t = turned(pic, p.turn);
  const mx = Math.max(0, (t.w * k - frame.w) / 2);
  const my = Math.max(0, (t.h * k - frame.h) / 2);
  return { x: Math.min(mx, Math.max(-mx, p.x)), y: Math.min(my, Math.max(-my, p.y)), k, turn: p.turn };
}

/** Scales by `by`; the point `px`, `py` (from the frame's centre) stays where it is. */
export function zoomBy(p: Placement, by: number, pic: Size, frame: Size, px = 0, py = 0): Placement {
  const least = leastScale(pic, frame, p.turn);
  const k = Math.min(least * MAX_ZOOM, Math.max(least, p.k * by));
  return clampPlacement({ ...p, k, x: px - ((px - p.x) * k) / p.k, y: py - ((py - p.y) * k) / p.k }, pic, frame);
}

/** A quarter turn to the right, around the middle of the frame. */
export function turnRight(p: Placement, pic: Size, frame: Size): Placement {
  const turn = (p.turn + 1) % 4;
  const k = (p.k / leastScale(pic, frame, p.turn)) * leastScale(pic, frame, turn);
  return clampPlacement({ x: -p.y, y: p.x, k, turn }, pic, frame);
}

/** What the frame shows, at most `out` large (never enlarged beyond the picture's own pixels). */
export function cutOut(img: HTMLImageElement, p: Placement, frame: Size, out: Size, type: "image/png" | "image/jpeg"): string {
  const s = Math.min(1, frame.w / p.k / out.w);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(out.w * s));
  c.height = Math.max(1, Math.round(out.h * s));
  const g = c.getContext("2d")!;
  if (type === "image/jpeg") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
  }
  const w = img.naturalWidth * p.k;
  const h = img.naturalHeight * p.k;
  g.imageSmoothingQuality = "high";
  g.scale(c.width / frame.w, c.height / frame.h);
  g.translate(frame.w / 2 + p.x, frame.h / 2 + p.y);
  g.rotate((p.turn * Math.PI) / 2);
  g.drawImage(img, -w / 2, -h / 2, w, h);
  return c.toDataURL(type, 0.88);
}
