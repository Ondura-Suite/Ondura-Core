// The pages of a PDF drawn with pdf.js (as Ondura PDF does), for the
// archive's preview. A PDF in an iframe is no option in the desktop app:
// WebView2 refuses blob frames and WebKitGTK has no PDF viewer at all.

import { useEffect, useRef, useState } from "react";
import { Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import type { PDFDocumentProxy } from "../pdf/pdfjs";

/** Pages drawn at most; the rest is in the file (download or open it). */
const MAX_PAGES = 30;

const useStyles = makeStyles({
  root: { width: "100%", height: "100%", overflowY: "auto", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", padding: "12px", boxSizing: "border-box" },
  page: { backgroundColor: "#fff", boxShadow: tokens.shadow4, maxWidth: "100%" },
  note: { color: tokens.colorNeutralForeground3, padding: "8px" },
});

export function PdfPages({ data }: { data: ArrayBuffer }) {
  const s = useStyles();
  const box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    void (async () => {
      try {
        const { openDocument } = await import("../pdf/pdfjs");
        opened = await openDocument(new Uint8Array(data));
        if (cancelled) void opened.loadingTask.destroy();
        else setDoc(opened);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      }
    })();
    return () => {
      cancelled = true;
      void opened?.loadingTask.destroy();
    };
  }, [data]);

  // Pages follow the width of the pane.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(120, el.clientWidth - 24)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const count = doc ? Math.min(doc.numPages, MAX_PAGES) : 0;
  return (
    <div ref={box} className={s.root}>
      {error ? (
        <Text className={s.note}>{tl("Die Vorschau konnte nicht geladen werden.")}</Text>
      ) : !doc ? (
        <Spinner style={{ margin: "auto" }} />
      ) : (
        <>
          {Array.from({ length: count }, (_, i) => (
            <Page key={i} doc={doc} n={i + 1} width={width} className={s.page} />
          ))}
          {doc.numPages > count && <Text className={s.note}>{tl("Weitere {0} Seiten in der Datei", doc.numPages - count)}</Text>}
        </>
      )}
    </div>
  );
}

function Page({ doc, n, width, className }: { doc: PDFDocumentProxy; n: number; width: number; className: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    let cancelled = false;
    void doc.getPage(n).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const ratio = window.devicePixelRatio || 1;
      const vp = page.getViewport({ scale: scale * ratio });
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      c.style.width = `${Math.round(base.width * scale)}px`;
      c.style.height = `${Math.round(base.height * scale)}px`;
      task = page.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport: vp });
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, n, width]);
  return <canvas ref={canvas} className={className} />;
}
