// Movement in every window.
//
// The apps are written as if nothing moved: React puts a menu, a dialog or a
// pane into the page and takes it out again, and lists and pages show
// something else from one picture to the next. This file watches the page and
// adds the movement, so code that opens, closes or changes something needs no
// animation of its own. The web app does the same (webmail/motion.js in
// ondura-server), with the same times and curves.
//
// Menus, popovers, dropdown lists, dialogs, tooltips, message bars and toasts
// of Fluent move by themselves. What an app draws itself says what it is:
//
//   data-surface="side"      something that opens and closes (KINDS below), on
//                            the element that is put into the page
//   data-list={folder}       a list and what it shows; its rows have data-row={id}
//   data-mark="::before"     a navigation whose mark (drawn by these pseudo-
//                            elements) glides to the chosen entry, data-on.
//                            Navigations with the same data-of are one.
//   data-frame={page}        a part of the page whose content is replaced: its
//                            children move, or what is marked data-part. With
//                            data-way it comes from the side: "week|2026-12-28"
//                            follows on "week|2026-12-21". Empty: nothing shown yet.
//                            data-step={30}: one part after another (ms between them)
//   data-pop={unread}        a number or sign that pops up when it changes
//   data-held                a row that is being dragged with the pointer
//   data-moves="grid …"      how a list moves: `grid` (tiles), `quiet` (other
//                            content just stands there), `sizes` (rows grow and
//                            shrink, like the pictures of a call), `talk` (a
//                            conversation: it scrolls by itself, and what is said
//                            comes from the side of who said it); a frame with
//                            `fade` stays where it is and only fades
//   data-sign                an icon outside of Fluent's buttons that pops when a
//                            click changes it
//   data-still               nothing in here is looked at (documents, grids)
//
// - What opens comes from where it was asked for: menus take a fifth of a
//   second, dialogs and panes a third. What closes leaves in half of that; it
//   is a copy, React has already let go of the original.
// - Drawn again is not opened: a list shows what came, what went and what
//   changed places.
// - Only `transform` and `opacity` move, and nothing moves by itself while
//   nobody does anything.
// - Who told the system to show less movement gets none at all.

import { useRef } from "react";
import { flushSync } from "react-dom";

/** The curves: arriving, leaving, changing places, and a small mark that pops up. */
export const ARRIVE = "cubic-bezier(.25, 1, .5, 1)";
export const LEAVE = "cubic-bezier(.4, 0, 1, .7)";
export const MOVE = "cubic-bezier(.3, 0, .1, 1)";
export const POP = "cubic-bezier(.34, 1.45, .64, 1)";

const calm = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

/** Whether something may move now. */
export const able = () => !calm?.matches && !document.hidden && typeof Element.prototype.animate === "function";

interface Kind {
  /** How long it takes to arrive and to leave (ms). */
  ms: number;
  away: number;
  ease?: string;
  /** Out of the point it was asked for at. */
  grows?: boolean;
  /** Where it comes from; `k` is 1 for arriving and less for leaving, which goes a shorter way. */
  from?: (r: DOMRect, k: number, el: Element) => string;
}

export const KINDS: Record<string, Kind> = {
  menu: { ms: 220, away: 120, grows: true, from: (_r, k) => `scale(${1 - 0.1 * k})` },
  card: { ms: 220, away: 110, from: (_r, k) => `translateY(${8 * k}px) scale(${1 - 0.03 * k})` },
  dialog: { ms: 300, away: 140, from: (_r, k) => `translateY(${18 * k}px) scale(${1 - 0.06 * k})` },
  // A pane at the side: it comes from the edge of the window it is nearer to.
  side: { ms: 380, away: 200, from: (r, k) => `translateX(${(r.left + r.width / 2 > innerWidth / 2 ? 1 : -1) * Math.min(90, r.width / 2) * k}px)` },
  veil: { ms: 260, away: 180 },
  full: { ms: 320, away: 170, grows: true, from: (_r, k) => `scale(${1 - 0.08 * k})` },
  // A sheet that fills the pane it is written into.
  sheet: { ms: 320, away: 170, from: (_r, k) => `translateY(${-10 * k}px) scale(${1 - 0.035 * k})` },
  note: { ms: 380, away: 180, ease: POP, from: (r, k) => `translateY(${(r.top + r.height / 2 > innerHeight / 2 ? 24 : -24) * k}px) scale(${1 - 0.05 * k})` },
  // A line in the page: a message bar, a search field that opens.
  bar: { ms: 240, away: 120, from: (_r, k) => `translateY(${-7 * k}px)` },
  tip: {
    ms: 130,
    away: 70,
    from: (_r, k, el) => {
      const side = el.getAttribute("data-popper-placement") ?? "";
      const d = 4 * k;
      return side.startsWith("left") ? `translateX(${d}px)` : side.startsWith("right") ? `translateX(${-d}px)` : side.startsWith("top") ? `translateY(${d}px)` : `translateY(${-d}px)`;
    },
  },
};

const FLUENT: Record<string, string> = {
  "fui-MenuPopover": "menu",
  "fui-PopoverSurface": "menu",
  "fui-Listbox": "menu",
  "fui-DialogSurface": "dialog",
  "fui-DialogSurface__backdrop": "veil",
  "fui-ToastContainer": "note",
  "fui-MessageBar": "bar",
  "fui-Tooltip__content": "tip",
};

const SURFACE = `[data-surface], ${Object.keys(FLUENT).map((c) => `.${c}`).join(", ")}`;

type Steps = Keyframe[];
type Move = [el: Element, steps: Steps, o: KeyframeAnimationOptions];

const run = (el: Element, steps: Steps, o: KeyframeAnimationOptions) => el.animate(steps, { easing: ARRIVE, fill: "backwards", ...o });

// ---- where things open from: the last click, or what has the focus when a
// key was pressed.
let click: { x: number; y: number; at: number } | null = null;
/** The button, check box or other thing pressed last. */
let pressed: { el: Element; at: number } | null = null;
function press(e: Event) {
  if (!(e.target instanceof Element)) return;
  // A key goes to whatever has the focus, a whole list or the page: only a control was pressed with it.
  const el = e.target.closest("button, label, [role=button], .fui-Checkbox") ?? (e.type === "keydown" ? null : e.target);
  pressed = el && { el, at: Date.now() };
}
/** The sign in a button, and the tick of a check box: they pop when a click changes them, not when something else does. */
const SIGN = ".fui-Button__icon, .fui-Checkbox__indicator, [data-sign]";
const pressedOn = (sign: Element) => !!pressed && Date.now() - pressed.at < 1500 && pressed.el.contains(sign);

function source(): { x: number; y: number } | null {
  if (click) return Date.now() - click.at < 5000 ? click : null;
  const a = document.activeElement;
  const r = a && a !== document.body ? a.getBoundingClientRect() : null;
  return r && r.width && r.width < 600 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}
/** The point of a surface nearest to where it was asked for. */
function corner(r: DOMRect): string {
  const p = source();
  const within = (v: number, most: number) => `${Math.round(Math.max(0, Math.min(most, v)))}px`;
  return p ? `${within(p.x - r.left, r.width)} ${within(p.y - r.top, r.height)}` : "50% 0";
}

// ---- surfaces
function kindOf(n: Node): string {
  if (!(n instanceof HTMLElement) || n.hasAttribute("data-ghost")) return "";
  const own = n.getAttribute("data-surface");
  if (own !== null) return own in KINDS ? own : "";
  for (const c of n.classList) if (c in FLUENT) return FLUENT[c];
  return "";
}

/** What was done with a surface when it arrived: leaving goes back the same way. */
const born = new WeakMap<Node, { at: number; hold: Keyframe }>();
/** Where every open surface is and what it hangs on, for the copy that leaves when it is gone. */
interface Place {
  r: DOMRect;
  /** It takes room in the page (else it floats above it). */
  flows: boolean;
  /** Fluent's node with the theme around it. A portal's loses its classes when it closes. */
  provider: Element | null;
  theme: string;
}
const places = new Map<HTMLElement, Place>();
/** Closed, but Fluent takes it out of the page a moment later. */
const left = new WeakSet<Node>();

function place(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const provider = el.closest(".fui-FluentProvider");
  if (r.width && r.height) places.set(el, { r, flows: !/fixed|absolute/.test(getComputedStyle(el).position), provider, theme: provider?.className ?? "" });
}
function refresh() {
  for (const el of places.keys()) if (el.isConnected) place(el);
}

/** A surface placed with a transform of its own (menus, tooltips) keeps it. */
function own(el: Element): string {
  const t = getComputedStyle(el).transform;
  return t === "none" ? "" : `${t} `;
}

/** Ends Fluent's own movement: its state (a toast's timer, a dialog's end) goes on from there. */
function settleFluent(el: Element) {
  for (const a of el.getAnimations()) {
    if (a instanceof CSSAnimation || a instanceof CSSTransition || a.effect?.getComputedTiming().endTime === Infinity) continue;
    a.finish();
  }
}

function arrive(el: HTMLElement, kind: string) {
  const k = KINDS[kind];
  settleFluent(el);
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const hold: Keyframe = k.grows ? { transformOrigin: corner(r) } : {};
  const from = k.from?.(r, 1, el);
  born.set(el, { at: performance.now(), hold });
  run(el, [{ opacity: 0, offset: 0 }], { duration: k.ms * 0.7, easing: "ease-out" });
  if (from) run(el, [{ transform: own(el) + from, offset: 0, ...hold }, { offset: 1, ...hold }], { duration: k.ms, easing: k.ease ?? ARRIVE });
}

function depart(el: HTMLElement, kind: string, hold: Keyframe) {
  const k = KINDS[kind];
  const to = k.from?.(el.getBoundingClientRect(), 0.5, el);
  run(el, [{ opacity: 0, offset: 1 }], { duration: k.away, easing: "ease-in", fill: "forwards" });
  if (to) run(el, [{ offset: 0, ...hold }, { transform: own(el) + to, offset: 1, ...hold }], { duration: k.away, easing: LEAVE, fill: "forwards" });
}

/** How far elements were scrolled (a removed one no longer says). */
const rolled = new WeakMap<Element, [number, number]>();

/** What is left of something for the moment it takes to leave: a copy that can't be clicked, focused, found or read out. */
function copy(node: HTMLElement): { ghost: HTMLElement; back: [Element, [number, number]][] } {
  const ghost = node.cloneNode(true) as HTMLElement;
  const was = [node, ...node.getElementsByTagName("*")];
  const back: [Element, [number, number]][] = [];
  [ghost, ...ghost.getElementsByTagName("*")].forEach((e, i) => {
    const o = was[i];
    const at = rolled.get(o);
    if (at) back.push([e, at]);
    if (e.id && !e.closest("svg")) e.removeAttribute("id");
    for (const a of ["name", "autofocus", "role", "data-tabster", "data-row", "data-on"]) if (e.hasAttribute(a)) e.removeAttribute(a);
    if (e instanceof HTMLInputElement && e.type === "password") e.value = "";
    if (e instanceof HTMLCanvasElement) {
      try {
        e.getContext("2d")?.drawImage(o as HTMLCanvasElement, 0, 0);
      } catch {
        /* it stays empty */
      }
    } else if (/^(iframe|object|embed|audio|video)$/.test(e.localName)) {
      const blank = document.createElement("div");
      blank.className = e.className;
      blank.style.cssText = (e as HTMLElement).style.cssText;
      if (e.localName === "audio") blank.style.display = "none";
      e.replaceWith(blank);
    }
  });
  ghost.setAttribute("data-ghost", "");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  return { ghost, back };
}

const fix = (el: HTMLElement, r: DOMRect) => {
  el.style.cssText += `;position:fixed;margin:0;box-sizing:border-box;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;max-width:none;max-height:none`;
};

/** Fluent's floating layers hang on the body in a node that carries the theme and goes with them: copies get one of their own. */
function shell(portal: Element, theme: string, shells: Map<Element, HTMLElement>): HTMLElement {
  let s = shells.get(portal);
  if (!s) {
    s = document.createElement("div");
    s.className = theme;
    s.dir = (portal as HTMLElement).dir;
    s.setAttribute("data-ghost", "");
    s.setAttribute("aria-hidden", "true");
    if (portal.isConnected) portal.after(s);
    else document.body.append(s);
    shells.set(portal, s);
  }
  return s;
}

function leave(node: HTMLElement, parent: Element, next: Node | null, kind: string, shells: Map<Element, HTMLElement>) {
  const b = born.get(node) ?? { at: -1e9, hold: {} };
  const at = places.get(node);
  places.delete(node);
  // Gone before anybody could see it, or too much to copy.
  if (!at || performance.now() - b.at < 60 || node.getElementsByTagName("*").length > 2500) return;
  const portal = at.provider?.hasAttribute("data-portal-node") ? at.provider : null;
  // Where it took room, the page has closed up by now: it leaves on top.
  const home = portal ? shell(portal, at.theme, shells) : at.flows ? at.provider : parent;
  if (!home?.isConnected) return;
  const { ghost, back } = copy(node);
  if (kind === "menu") ghost.style.display = "flex";
  else if (kind === "tip") ghost.style.display = "block";
  if (at.flows) fix(ghost, at.r);
  home.insertBefore(ghost, home === parent && next?.parentNode === home ? next : null);
  for (const [e, [x, y]] of back) {
    e.scrollLeft = x;
    e.scrollTop = y;
  }
  depart(ghost, kind, b.hold);
  setTimeout(() => {
    ghost.remove();
    if (portal && !home.firstChild) home.remove();
  }, KINDS[kind].away);
}

// ---- lists
interface Spot {
  el: HTMLElement;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The row it lies in (a card in a column that is a row itself). */
  up?: string;
}
interface BoxState {
  /** What the list showed, where its rows were and how far it was scrolled. */
  list?: { show: string; at: Map<string, Spot> | null; top: number };
  mark?: { el: HTMLElement; x: number; y: number; w: number; h: number } | null;
  frame?: string;
  way?: number;
  size?: ResizeObserver;
}
const boxes = new Map<HTMLElement, BoxState>();
const BOX = "[data-list], [data-mark], [data-frame]";
/** What nobody has to look at: a document being written, a grid being scrolled. */
const STILL = "[data-still], .ProseMirror";
const LONGEST = 1200;

/** What was dragged and where it was let go: it goes on from there. */
let held: { el: Element; x: number; y: number; to?: { x: number; y: number; at: number } } | null = null;

const flag = (box: Element, name: string) => box.matches(`[data-moves~="${name}"]`);

/** Places in the page as laid out, not as shown: movement still going on and scrolling don't count. */
function ruler(box: HTMLElement) {
  const seen = new Map<Element, [number, number, boolean]>([[box, [0, 0, true]]]);
  const at = (el: Element | null): [number, number, boolean] => {
    if (!(el instanceof HTMLElement)) return [0, 0, false];
    let p = seen.get(el);
    if (!p) {
      const q = at(el.offsetParent);
      seen.set(el, (p = [q[0] + el.offsetLeft, q[1] + el.offsetTop, q[2]]));
    }
    return p;
  };
  let base: [number, number] | null = null;
  return (el: HTMLElement): [number, number] => {
    const p = at(el.offsetParent);
    const x = p[0] + el.offsetLeft;
    const y = p[1] + el.offsetTop;
    if (p[2]) return [x, y];
    // The box isn't positioned: both are measured from the same ancestor.
    if (!base) {
      base = [0, 0];
      for (let n: Element | null = box; n instanceof HTMLElement; n = n.offsetParent) {
        base[0] += n.offsetLeft;
        base[1] += n.offsetTop;
      }
    }
    return [x - base[0], y - base[1]];
  };
}

function measure(box: HTMLElement): Map<string, Spot> | null {
  // A list in the list has its own rows.
  const rows = [...box.querySelectorAll<HTMLElement>("[data-row]")].filter((el) => el.parentElement!.closest("[data-list]") === box);
  if (rows.length > LONGEST) return null;
  const at = new Map<string, Spot>();
  const where = ruler(box);
  for (const el of rows) {
    const key = el.getAttribute("data-row")!;
    if (at.has(key) || !el.offsetParent) continue;
    const [x, y] = where(el);
    const up = el.parentElement!.closest("[data-row]");
    at.set(key, { el, x, y, w: el.offsetWidth, h: el.offsetHeight, up: up && box.contains(up) ? up.getAttribute("data-row")! : undefined });
  }
  return at;
}

/** Notes where the rows of a list are now. */
function look(box: HTMLElement, state: BoxState) {
  if (state.list) state.list = { ...state.list, at: measure(box), top: box.scrollTop };
}

/** What of the box can be seen in the window. */
function sight(box: HTMLElement) {
  let t = 0;
  let b = innerHeight;
  for (let n: HTMLElement | null = box; n && n !== document.body; n = n.parentElement) {
    if (n === box || /auto|scroll|hidden|clip/.test(getComputedStyle(n).overflowY)) {
      const r = n.getBoundingClientRect();
      t = Math.max(t, r.top);
      b = Math.min(b, r.bottom);
    }
  }
  return { t, b };
}

/** From another place and size to where something is now. */
const stretch = (dx: number, dy: number, sx: number, sy: number): Steps => [
  { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, transformOrigin: "0 0", offset: 0 },
  { transformOrigin: "0 0", offset: 1 },
];
const far = (d: number, most: number) => Math.sign(d) * Math.min(Math.abs(d), most);

/** Not in the layout at all (a module of the window that isn't shown). */
const hidden = (el: Element) => !el.getClientRects().length;

function settleList(box: HTMLElement, state: BoxState, moves: Move[], may: boolean, turned: boolean) {
  if (hidden(box)) return;
  const show = box.getAttribute("data-list")!;
  const was = state.list;
  const now = measure(box);
  state.list = { show, at: now, top: box.scrollTop };
  if (!state.size && typeof ResizeObserver === "function") {
    let first = true;
    state.size = new ResizeObserver(() => {
      if (first) first = false;
      else if (box.isConnected) look(box, state);
    });
    state.size.observe(box);
  }
  const sizes = flag(box, "sizes");
  if (sizes && now) for (const p of now.values()) state.size?.observe(p.el);
  const talk = flag(box, "talk");
  // Another conversation: all of it comes in, unless the page around it does.
  const whole = () => able() && !moves.some(([el]) => el.contains(box)) && moves.push([box, [{ opacity: 0, transform: "translateY(-6px)", offset: 0 }], { duration: 260 }]);
  if (turned && talk && now?.size) whole();
  if (!may || !now || turned) return;
  const grid = flag(box, "grid");
  // What it scrolled by itself (a new message) moves its rows as well.
  const slid = talk && was ? was.top - box.scrollTop : 0;
  const eye = sight(box);
  const top = box.getBoundingClientRect().top - (/auto|scroll/.test(getComputedStyle(box).overflowY) ? box.scrollTop : 0);
  const seen = (p: Spot) => sizes || (top + p.y + p.h > eye.t && top + p.y < eye.b);
  // Row after row, as far as can be seen.
  let i = 0;
  const before = was?.at;
  const enter = (p: Spot, from: string, wait: number) => {
    // With the row it lies in.
    if (p.up && !(before?.has(p.up) && was!.show === show)) return;
    if (!seen(p) || i >= 60) return;
    const step: Keyframe = talk ? { transform: "translateY(10px) scale(.94)", transformOrigin: p.x > box.clientWidth - p.x - p.w ? "100% 100%" : "0 100%" } : { transform: from };
    moves.push([p.el, [{ opacity: 0, ...step, offset: 0 }], { duration: 260, delay: wait + Math.min(i++, 16) * (grid ? 14 : 18) }]);
  };
  const same = !!before && was.show === show;
  const stayed = same ? [...now].filter(([key]) => before.has(key)) : [];
  if (!before || (!stayed.length && !(same && !now.size))) {
    // Other content, or the first there is.
    if (talk && now.size > 2) whole();
    else if (!flag(box, "quiet") || before?.size === 0) for (const p of now.values()) enter(p, grid ? "scale(.96)" : "translateY(-8px)", 0);
    return;
  }
  let moved = false;
  // More of what was said before came in above: the rest stays where it is.
  const older = talk && !before.has([...now.keys()][0]);
  // How far each row starts from its place, with what the row around it adds.
  const off = new Map<string, [number, number]>();
  for (const [key, p] of stayed) {
    const o = before.get(key)!;
    const [ux, uy] = off.get(p.up ?? "") ?? [0, 0];
    off.set(key, [ux, uy]);
    if (sizes) {
      if (Math.abs(o.x - p.x) + Math.abs(o.y - p.y) + Math.abs(o.w - p.w) + Math.abs(o.h - p.h) < 2 || !p.w || !p.h) continue;
      moves.push([p.el, stretch(o.x - p.x, o.y - p.y, o.w / p.w, o.h / p.h), { duration: 340, easing: MOVE }]);
      continue;
    }
    if (older) continue;
    let dx = far(o.x - p.x - ux, 480);
    let dy = far(o.y - p.y - uy - (p.up ? 0 : slid), 240);
    if (held?.to && Date.now() - held.to.at < 3000 && (o.el.contains(held.el) || p.el.contains(held.el))) {
      const r = p.el.getBoundingClientRect();
      dx = held.to.x - r.left;
      dy = held.to.y - r.top;
      held = null;
    }
    // Still in the hand: it is where the pointer put it.
    else if (p.el.hasAttribute("data-held")) continue;
    if ((Math.abs(dx) < 3 && Math.abs(dy) < 3) || (!seen(p) && !seen(o))) continue;
    off.set(key, [ux + dx, uy + dy]);
    moves.push([p.el, [{ transform: `translate(${dx}px, ${dy}px)`, offset: 0 }], { duration: 280, easing: MOVE }]);
    moved = true;
  }
  for (const [key, p] of now) if (!before.has(key)) enter(p, grid ? "scale(.9)" : "translateY(-6px) scale(.985)", moved && !talk ? 60 : 0);
  // What went fades where it was, while the others close the gap.
  const went = [...before].filter(([key, o]) => !now.has(key) && !o.el.isConnected && o.el.localName !== "tr" && !(o.up && before.has(o.up) && !now.has(o.up)) && seen(o)).map(([, o]) => o);
  if (!went.length || went.length > 12 || getComputedStyle(box).position === "static") return;
  for (const o of went) {
    const { ghost } = copy(o.el);
    ghost.style.cssText += `;position:absolute;margin:0;left:0;top:0;width:${o.w}px;height:${o.h}px;box-sizing:border-box`;
    box.append(ghost);
    const [x, y] = ruler(box)(ghost);
    ghost.style.left = `${o.x - x}px`;
    ghost.style.top = `${o.y - y}px`;
    moves.push([ghost, [{ opacity: 0, transform: grid ? "scale(.9)" : "translateX(-14px)", offset: 1 }], { duration: 160, easing: "ease-out", fill: "forwards" }]);
    setTimeout(() => ghost.remove(), 160);
  }
}

// ---- marks: the sign beside or below the chosen entry of a navigation or a
// row of tabs, or the pane behind it, glides from the old entry to the new one.
const named = new Map<string, BoxState>();
function settleMark(box: HTMLElement, own: BoxState, moves: Move[], may: boolean) {
  if (hidden(box)) return;
  const el = [...box.querySelectorAll<HTMLElement>("[data-on]")].find((on) => on.closest("[data-mark]") === box);
  const where = ruler(box);
  const name = box.getAttribute("data-of");
  if (name && !named.has(name)) named.set(name, {});
  const state = name ? named.get(name)! : own;
  let was = state.mark;
  if (was?.el.isConnected && was.el !== el && box.contains(was.el) && was.el.offsetParent) {
    const [x, y] = where(was.el);
    was = { el: was.el, x, y, w: was.el.offsetWidth, h: was.el.offsetHeight };
  }
  if (!el?.offsetParent) {
    state.mark = null;
    return;
  }
  const [x, y] = where(el);
  const now = (state.mark = { el, x, y, w: el.offsetWidth, h: el.offsetHeight });
  if (!may || !was || was.el === el || (Math.abs(was.x - x) < 1 && Math.abs(was.y - y) < 1)) return;
  const down = Math.abs(was.y - y) >= Math.abs(was.x - x);
  const way = down ? was.y - y : was.x - x;
  const move = (steps: Steps, ms: number) => {
    for (const part of box.getAttribute("data-mark")!.split(" ")) moves.push([el, steps, { duration: ms, easing: MOVE, pseudoElement: part }]);
  };
  if (Math.abs(way) > 520) return move([{ transform: down ? "scaleY(0)" : "scaleX(0)", offset: 0 }], 240);
  // On its way it stretches a little.
  const long = 1 + Math.min(1, (Math.abs(way) / (down ? now.h : now.w)) * 0.3);
  const sx = was.w / now.w;
  const sy = was.h / now.h;
  const dx = was.x - x + (was.w - now.w) / 2;
  const dy = was.y - y + (was.h - now.h) / 2;
  move(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, offset: 0 },
      { transform: `translate(${dx * 0.4}px, ${dy * 0.4}px) scale(${down ? 1 : ((1 + sx) / 2) * long}, ${down ? ((1 + sy) / 2) * long : 1})`, offset: 0.4 },
      { transform: "none", offset: 1 },
    ],
    300,
  );
}

// ---- frames
/** Whether `show` comes after (1) or before (-1) `was`: "week|2026-12-28" after "week|2026-12-21"; 0 when they don't follow on each other. */
export function wayOf(show: string, was: string): number {
  const cut = (s: string) => [s.slice(0, s.lastIndexOf("|") + 1), s.slice(s.lastIndexOf("|") + 1)];
  const [a, x] = cut(was);
  const [b, y] = cut(show);
  if (a !== b || x === y) return 0;
  const n = Number(y) - Number(x);
  return Math.sign(Number.isNaN(n) ? (y > x ? 1 : -1) : n);
}

/** What moves in a frame: the parts marked for it, else its children (without wrappers that take no part in the layout). */
function parts(box: Element): Element[] {
  const marked = [...box.querySelectorAll("[data-part]")].filter((el) => !hidden(el) && el.parentElement!.closest("[data-frame]") === box);
  return marked.length ? marked : children(box);
}
const children = (box: Element): Element[] =>
  [...box.children].flatMap((el) => {
    if (el.hasAttribute("data-ghost")) return [];
    const shown = getComputedStyle(el).display;
    return shown === "none" ? [] : shown === "contents" ? children(el) : [el];
  });

/** Whether a frame shows something else than at the last look; it takes note of it. */
function turns(box: HTMLElement, state: BoxState): boolean {
  const show = box.getAttribute("data-frame")!;
  const was = state.frame;
  if (hidden(box) && getComputedStyle(box).display !== "contents") return false;
  state.frame = show;
  state.way = was !== undefined && box.hasAttribute("data-way") ? wayOf(show, was) : 0;
  return was !== undefined && was !== show;
}
function settleFrame(box: HTMLElement, state: BoxState, moves: Move[]) {
  const step = Number(box.getAttribute("data-step"));
  const from = state.way ? `translateX(${state.way * 28}px)` : flag(box, "fade") ? "none" : "scale(.985)";
  parts(box).forEach((el, i) => moves.push([el, [{ opacity: 0, transform: from, offset: 0 }], { duration: 260, delay: Math.min(i, 14) * step }]));
}

// ---- the watcher
// Everything that happened since the last picture on the screen is looked at
// once, right before the next one.
let queue: MutationRecord[] = [];
let due = 0;
let dozed = false;

function settle() {
  due = 0;
  const records = queue;
  queue = [];
  const may = able() && !dozed;
  dozed = false;
  // The window itself is just opening (public/splash.js): what is open in it from the start doesn't come in once more.
  const opening = !!document.getElementById("ondura-splash");
  const come = new Set<HTMLElement>();
  const gone: [HTMLElement, Element, Node | null, string][] = [];
  const hid: HTMLElement[] = [];
  const flipped = new Set<Node>();
  const pops = new Set<Element>();
  const near = new Set<Node>();
  const fresh = new Set<HTMLElement>();
  for (const r of records) {
    const target = r.target as Element;
    if (target.closest("[data-ghost]") || target.closest(STILL)) continue;
    for (let n: Node | null = target; n && !near.has(n); n = n.parentNode) near.add(n);
    if (r.type === "attributes") {
      if (target.matches(BOX)) fresh.add(target as HTMLElement);
      if (r.attributeName === "data-pop") pops.add(target);
      // Fluent hides some surfaces before (or instead of) taking them out.
      if (r.attributeName === "data-shown" && !flipped.has(target) && target.isConnected) {
        flipped.add(target);
        const is = target.getAttribute("data-shown");
        if (is === "false" && r.oldValue === "true") hid.push(target as HTMLElement);
        else if (is === "true" && r.oldValue === "false") come.add(target as HTMLElement);
      }
      continue;
    }
    for (const n of r.removedNodes) {
      const kind = n.isConnected ? "" : kindOf(n);
      if (kind) gone.push([n as HTMLElement, target, r.nextSibling, kind]);
    }
    if (r.addedNodes.length && target.matches(SIGN) && pressedOn(target)) for (const n of r.addedNodes) if (n instanceof SVGElement) pops.add(n);
    for (const n of r.addedNodes) {
      if (!(n instanceof HTMLElement) || !n.isConnected || n.hasAttribute("data-ghost")) continue;
      if (kindOf(n)) come.add(n);
      // The first toast comes with the corner it stands in.
      else if (n.closest("[data-portal-node]")) for (const s of n.querySelectorAll<HTMLElement>(SURFACE)) if (!s.parentElement?.closest(SURFACE)) come.add(s);
      if (n.hasAttribute("data-pop")) pops.add(n);
      if (n.matches(BOX)) fresh.add(n);
      for (const b of n.querySelectorAll<HTMLElement>(BOX)) fresh.add(b);
      // Open from the start (a window that shows a pane): nothing arrives, but it may leave.
      for (const s of n.querySelectorAll<HTMLElement>("[data-surface]")) place(s);
    }
  }
  for (const b of fresh) if (b.isConnected && !boxes.has(b)) boxes.set(b, {});
  for (const [box, state] of boxes) {
    if (box.isConnected) continue;
    state.size?.disconnect();
    boxes.delete(box);
  }
  // Where a whole page is replaced, what is in it comes and goes with it.
  const turning: HTMLElement[] = [];
  for (const [box, state] of boxes) if (box.hasAttribute("data-frame") && (fresh.has(box) || near.has(box)) && turns(box, state)) turning.push(box);
  const along = (n: Element) => turning.some((f) => f !== n && f.contains(n));
  for (const n of come) if (!n.isConnected || n.getAttribute("data-shown") === "false") come.delete(n);
  if (may) {
    // One shade goes and another comes: the page stays dark.
    const veil = gone.find(([, , , kind]) => kind === "veil");
    const next = veil && [...come].find((n) => kindOf(n) === "veil");
    if (next) {
      come.delete(next);
      settleFluent(next);
      gone.splice(gone.indexOf(veil), 1);
    }
    const shells = new Map<Element, HTMLElement>();
    for (const [n, parent, before, kind] of gone) if (!left.has(n) && !opening && !turning.some((f) => f.contains(parent))) leave(n, parent, before, kind, shells);
    for (const n of hid) {
      left.add(n);
      leave(n, n.parentElement!, n.nextSibling, kindOf(n), shells);
      settleFluent(n);
    }
    for (const n of come) {
      left.delete(n);
      if (along(n) || opening) settleFluent(n);
      else arrive(n, kindOf(n));
    }
  }
  for (const n of come) place(n);
  for (const n of places.keys()) if (!n.isConnected) places.delete(n);
  refresh();

  const moves: Move[] = [];
  for (const box of turning) if (may && box.getAttribute("data-frame") && !along(box)) settleFrame(box, boxes.get(box)!, moves);
  for (const [box, state] of boxes) {
    const turned = along(box);
    if (!fresh.has(box) && !near.has(box) && !turned) continue;
    if (box.hasAttribute("data-list")) settleList(box, state, moves, may, turned);
    if (box.hasAttribute("data-mark")) settleMark(box, state, moves, may);
  }
  for (const el of pops) if (el.isConnected && (el instanceof SVGElement || el.getAttribute("data-pop"))) moves.push([el, [{ transform: "scale(.4)", offset: 0 }], { duration: 320, easing: POP }]);
  if (!may) return;
  // Everything is measured; now it may move. What comes in two ways (a list in
  // a page that opens) comes in once.
  const coming = new Set<Element>();
  for (const [el, steps, o] of moves) {
    if (steps[0].opacity === 0 && steps[0].offset === 0) {
      if (coming.has(el)) continue;
      coming.add(el);
    }
    run(el, steps, o);
  }
}

/** Starts watching this window (main.tsx, before the first thing is drawn). */
export function startMotion() {
  const point = (e: MouseEvent) => {
    if (e.clientX || e.clientY) click = { x: e.clientX, y: e.clientY, at: Date.now() };
    press(e);
    refresh();
  };
  addEventListener("pointerdown", point, true);
  addEventListener("contextmenu", point, true);
  addEventListener(
    "keydown",
    (e) => {
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      click = null;
      press(e);
      refresh();
    },
    true,
  );
  addEventListener("resize", refresh);
  // Something may have been dragged to another place without the page changing.
  addEventListener(
    "pointerup",
    (e) => {
      const target = e.target as Node;
      setTimeout(() => {
        for (const [box, state] of boxes) if (box.contains(target) && !hidden(box)) look(box, state);
      }, 60);
    },
    true,
  );
  addEventListener(
    "scroll",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      rolled.set(el, [el.scrollLeft, el.scrollTop]);
      // By hand; what the page scrolls itself after a change belongs to the change.
      const list = due ? undefined : boxes.get(el)?.list;
      if (list) list.top = el.scrollTop;
    },
    { capture: true, passive: true },
  );
  addEventListener(
    "dragstart",
    (e) => {
      const r = e.target instanceof Element ? e.target.getBoundingClientRect() : null;
      held = r ? { el: e.target as Element, x: e.clientX - r.left, y: e.clientY - r.top } : null;
    },
    true,
  );
  addEventListener(
    "drop",
    (e) => {
      if (held) held.to = { x: e.clientX - held.x, y: e.clientY - held.y, at: Date.now() };
    },
    true,
  );
  new MutationObserver((records) => {
    if (document.hidden) {
      dozed = true;
    }
    queue.push(...records);
    if (due) return;
    const look = () => {
      // Movement is never worth an error in the page.
      try {
        settle();
      } catch (e) {
        console.warn("motion:", e);
      }
    };
    due = document.hidden ? window.setTimeout(look, 1000) : requestAnimationFrame(look);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["data-shown", "data-on", "data-frame", "data-list", "data-pop"] });
}

/** Names (for data-row) of entries that have no id of their own, like slides or the answers to choose from: one that is changed or moved keeps its name. */
export function useRowIds(items: readonly unknown[]): number[] {
  const last = useRef<{ items: readonly unknown[]; ids: number[]; next: number }>({ items: [], ids: [], next: 0 });
  const was = last.current;
  if (was.items === items) return was.ids;
  const left = new Map<unknown, number[]>();
  was.items.forEach((x, i) => left.set(x, [...(left.get(x) ?? []), was.ids[i]]));
  const ids: (number | undefined)[] = items.map((x) => left.get(x)?.shift());
  // As many new ones as are gone: these were changed.
  const gone = [...left.values()].flat();
  const same = gone.length === ids.filter((id) => id === undefined).length;
  let next = was.next;
  const named = ids.map((id) => id ?? (same ? gone.shift()! : next++));
  last.current = { items, ids: named, next };
  return named;
}

/** Something that got another place and size at once goes there from where it was (`r`, its rectangle before). */
export function resize(el: Element, r: DOMRect) {
  const now = el.getBoundingClientRect();
  if (able() && r.width && now.width) run(el, stretch(r.left - now.left, r.top - now.top, r.width / now.width, r.height / now.height), { duration: 340, easing: MOVE });
}

/** The whole window fades from one look to another (theme, accent colour, the views of a document). */
export function fade(change: () => void) {
  if (!able() || !document.startViewTransition) return change();
  // When the next one comes before this one has ended, it ends at once; its change is made all the same.
  document.startViewTransition(() => flushSync(change)).ready.catch(() => undefined);
}
