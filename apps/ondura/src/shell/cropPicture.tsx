// "Adjust picture": moving, enlarging and turning a picture in its frame
// before it becomes a profile picture, contact photo, group picture or the
// background of a call.

import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Slider, Text, Tooltip, makeStyles, tokens } from "@fluentui/react-components";
import { RotateRight20Regular, ZoomIn20Regular, ZoomOut20Regular } from "@fluentui/react-icons";
import { tl } from "../lib/i18n";
import { MAX_ZOOM, clampPlacement, cutOut, leastScale, turnRight, zoomBy, type Placement, type Size } from "../lib/crop";

export interface CropOptions {
  /** Largest size of the result in pixels; also the shape of the frame. */
  w: number;
  h: number;
  /** Shows the frame as a circle (pictures of people). */
  round?: boolean;
  /** Keeps transparency for files that can have it (otherwise a JPEG on white). */
  png?: boolean;
}

interface Ask extends CropOptions {
  img: HTMLImageElement;
  type: "image/png" | "image/jpeg";
  resolve: (url: string | null) => void;
}

let current: Ask | null = null;
const listeners = new Set<() => void>();
const set = (a: Ask | null) => {
  current = a;
  listeners.forEach((l) => l());
};

function load(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const bad = () => reject(new Error(tl("Bild konnte nicht gelesen werden")));
    const reader = new FileReader();
    reader.onerror = bad;
    reader.onload = () => {
      const img = new Image();
      img.onload = () => (img.naturalWidth && img.naturalHeight ? resolve(img) : bad());
      img.onerror = bad;
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

/** Lets the person fit a picture into its frame; a data URL, or `null` = cancelled. */
export async function cropPicture(file: File, o: CropOptions): Promise<string | null> {
  const img = await load(file);
  const type = o.png && /^image\/(png|gif|webp)$/.test(file.type) ? "image/png" : "image/jpeg";
  current?.resolve(null);
  return new Promise((resolve) => set({ ...o, img, type, resolve }));
}

const PAD = 28;

const useStyles = makeStyles({
  stage: {
    position: "relative",
    overflow: "hidden",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    cursor: "grab",
    touchAction: "none",
    userSelect: "none",
    outlineStyle: "none",
    ":active": { cursor: "grabbing" },
    ":focus-visible > div": { outline: `3px solid ${tokens.colorBrandStroke1}` },
  },
  img: { position: "absolute", left: "50%", top: "50%", maxWidth: "none", pointerEvents: "none" },
  frame: { position: "absolute", left: `${PAD}px`, top: `${PAD}px`, outline: "2px solid #fff", boxShadow: "0 0 0 999px rgba(15, 18, 25, 0.58)", pointerEvents: "none" },
  bar: { display: "flex", alignItems: "center", gap: "4px", marginTop: "10px" },
  slider: { flex: 1, minWidth: 0 },
  hint: { display: "block", marginTop: "4px", color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

export function CropPictureHost() {
  const ask = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
  return ask && <CropDialog key={ask.img.src} ask={ask} />;
}

function CropDialog({ ask }: { ask: Ask }) {
  const s = useStyles();
  const { img } = ask;
  const pic: Size = { w: img.naturalWidth, h: img.naturalHeight };
  const [frame] = useState<Size>(() => {
    const w = Math.round(Math.max(120, Math.min(window.innerWidth - 140, ((window.innerHeight - 330) * ask.w) / ask.h, ask.w === ask.h ? 280 : 420)));
    return { w, h: Math.round((w * ask.h) / ask.w) };
  });
  const [at, setAt] = useState<Placement>(() => ({ x: 0, y: 0, k: leastScale(pic, frame, 0), turn: 0 }));
  const stage = useRef<HTMLDivElement | null>(null);
  const held = useRef(new Map<number, { x: number; y: number }>());
  const least = leastScale(pic, frame, at.turn);

  const zoom = (by: number, px = 0, py = 0) => setAt((p) => zoomBy(p, by, pic, frame, px, py));
  const move = (dx: number, dy: number) => setAt((p) => clampPlacement({ ...p, x: p.x + dx, y: p.y + dy }, pic, frame));
  const done = (url: string | null) => {
    set(null);
    ask.resolve(url);
  };
  const use = () => done(cutOut(img, at, frame, ask, ask.type));

  // React's wheel listener is passive; this one has to stop the page's own zoom and scroll.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const wheel = useRef((e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const d = Math.max(-200, Math.min(200, e.deltaY * (e.deltaMode === 1 ? 33 : 1)));
    zoomRef.current(Math.exp(-d * 0.0015), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
  });
  const attach = useRef((el: HTMLDivElement | null) => {
    stage.current?.removeEventListener("wheel", wheel.current);
    stage.current = el;
    el?.addEventListener("wheel", wheel.current, { passive: false });
  });
  useEffect(() => stage.current?.focus(), []);

  // One finger or the mouse moves, two fingers also enlarge.
  const middle = () => {
    const r = stage.current!.getBoundingClientRect();
    const p = [...held.current.values()];
    return {
      x: p.reduce((n, q) => n + q.x, 0) / p.length - r.left - r.width / 2,
      y: p.reduce((n, q) => n + q.y, 0) / p.length - r.top - r.height / 2,
      d: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0,
    };
  };
  const onMove = (e: PointerEvent) => {
    if (!held.current.has(e.pointerId)) return;
    const a = middle();
    held.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = middle();
    move(b.x - a.x, b.y - a.y);
    if (a.d && b.d) zoom(b.d / a.d, b.x, b.y);
  };
  const release = (e: PointerEvent) => held.current.delete(e.pointerId);

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && done(null)}>
      <DialogSurface style={{ maxWidth: frame.w + 2 * PAD + 50 }}>
        <DialogBody>
          <DialogTitle>{tl("Bild anpassen")}</DialogTitle>
          <DialogContent>
            <div
              ref={attach.current}
              className={s.stage}
              style={{ width: frame.w + 2 * PAD, height: frame.h + 2 * PAD }}
              tabIndex={0}
              role="group"
              aria-label={tl("Bild anpassen")}
              onPointerDown={(e) => {
                if (e.button) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                held.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
              }}
              onPointerMove={onMove}
              onPointerUp={release}
              onPointerCancel={release}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 20 : 4;
                if (e.key === "ArrowLeft") move(-step, 0);
                else if (e.key === "ArrowRight") move(step, 0);
                else if (e.key === "ArrowUp") move(0, -step);
                else if (e.key === "ArrowDown") move(0, step);
                else if (e.key === "+") zoom(1.15);
                else if (e.key === "-") zoom(1 / 1.15);
                else if (e.key === "Enter") use();
                else return;
                e.preventDefault();
              }}
            >
              <img
                className={s.img}
                src={img.src}
                alt=""
                draggable={false}
                style={{ width: pic.w * at.k, height: pic.h * at.k, transform: `translate(-50%, -50%) translate(${at.x}px, ${at.y}px) rotate(${at.turn * 90}deg)` }}
              />
              <div className={s.frame} style={{ width: frame.w, height: frame.h, borderRadius: ask.round ? "50%" : 10 }} />
            </div>
            <div className={s.bar}>
              <Tooltip content={tl("Verkleinern")} relationship="label">
                <Button appearance="subtle" icon={<ZoomOut20Regular />} onClick={() => zoom(1 / 1.15)} />
              </Tooltip>
              <Slider
                className={s.slider}
                aria-label={tl("Zoom")}
                min={0}
                max={100}
                value={(100 * Math.log(at.k / least)) / Math.log(MAX_ZOOM)}
                onChange={(_, d) => zoom((least * MAX_ZOOM ** (d.value / 100)) / at.k)}
              />
              <Tooltip content={tl("Vergrößern")} relationship="label">
                <Button appearance="subtle" icon={<ZoomIn20Regular />} onClick={() => zoom(1.15)} />
              </Tooltip>
              <Tooltip content={tl("Nach rechts drehen")} relationship="label">
                <Button appearance="subtle" icon={<RotateRight20Regular />} onClick={() => setAt((p) => turnRight(p, pic, frame))} />
              </Tooltip>
            </div>
            <Text className={s.hint}>{tl("Zum Verschieben ziehen, mit Mausrad oder Regler die Größe ändern.")}</Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => done(null)}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" onClick={use}>
              {tl("Übernehmen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
