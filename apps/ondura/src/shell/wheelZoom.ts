import { useEffect, useRef, type RefObject } from "react";
import { isTauri } from "../lib/api";

/**
 * Ctrl + mouse wheel (and touchpad pinch, which arrives as Ctrl + wheel)
 * zooms the document in the editors that have a zoom, like in Office. It
 * never zooms the whole window: elsewhere (Mail, the ribbon) it does
 * nothing.
 *
 * One window listener handles it for every app, so an editor only says
 * which element its document scrolls in and how it zooms
 * (`useWheelZoom`). The listener is not passive: React's onWheel and
 * listeners on window are, and then the page could not stop the window
 * zoom.
 *
 * On Windows the webview's own Ctrl+wheel zoom stays switched on, because
 * with it switched off WebView2 did not hand the wheel to the page at all.
 * The page stops it with preventDefault; should the webview zoom anyway,
 * the host turns that zoom back and sends it as event `ondura-zoom` (the
 * factor), and it zooms the document instead (src-tauri/src/windows.rs).
 */
export type WheelZoom = (factor: number, at: { clientX: number; clientY: number } | null) => void;

type Entry = { el: RefObject<HTMLElement | null>; zoom: { current: WheelZoom } };
const entries = new Set<Entry>();
/** When the page last zoomed from a wheel itself (the host's event is then a duplicate). */
let lastWheel = 0;

/**
 * Zoom factor of one wheel event. A touchpad sends many small steps, a
 * mouse wheel about 100 per notch (about 20 % per notch).
 */
export function wheelFactor(e: WheelEvent): number {
  const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  return Math.exp(-step * 0.002);
}

/** The element `el` zooms its document with Ctrl + wheel through `zoom`. */
export function useWheelZoom(el: RefObject<HTMLElement | null>, zoom: WheelZoom) {
  const ref = useRef(zoom);
  ref.current = zoom;
  useEffect(() => {
    const entry: Entry = { el, zoom: ref };
    entries.add(entry);
    return () => void entries.delete(entry);
  }, [el]);
}

let installed = false;
/** Installs the window's Ctrl + wheel handling (once, from main.tsx). */
export function guardWheelZoom() {
  if (installed) return;
  installed = true;
  window.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      lastWheel = Date.now();
      const target = e.target as Node | null;
      for (const entry of entries) {
        const el = entry.el.current;
        if (el && target && el.contains(target)) {
          entry.zoom.current(wheelFactor(e), { clientX: e.clientX, clientY: e.clientY });
          return;
        }
      }
    },
    { passive: false, capture: true },
  );
  if (!isTauri) return;
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen<number>("ondura-zoom", (e) => {
      const factor = e.payload;
      if (!(factor > 0) || factor === 1 || Date.now() - lastWheel < 500) return;
      for (const entry of entries) {
        if (entry.el.current?.isConnected) {
          entry.zoom.current(factor, null);
          return;
        }
      }
    }),
  );
}
