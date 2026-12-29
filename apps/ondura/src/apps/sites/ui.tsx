// Shared pieces of Ondura Sites: styles, Markdown display, dates, people.

import { useEffect, useRef, type ReactNode } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, makeStyles, tokens } from "@fluentui/react-components";
import { PersonAvatar } from "../mail/personPhoto";
import { isTauri } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraImageUrl } from "../../lib/ondura";
import { PANE } from "../../shell/theme";
import { markdownToHtml } from "../notes/markdown";

export const useSiteStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100vh", background: tokens.colorNeutralBackground2 },
  main: { flex: 1, display: "flex", minHeight: 0, gap: "8px", padding: "0 8px 0" },
  rail: { ...PANE, width: "248px", flexShrink: 0, marginBottom: "8px", display: "flex", flexDirection: "column", minHeight: 0 },
  railList: { flex: 1, overflowY: "auto", padding: "4px 8px" },
  railItem: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    border: "none",
    background: "transparent",
    width: "100%",
    textAlign: "left",
    color: tokens.colorNeutralForeground1,
    position: "relative",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  // The pane behind the open site glides there (shell/motion.ts).
  railActive: {
    ":hover": { background: "transparent" },
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", background: tokens.colorNeutralBackground1Selected },
  },
  railText: { display: "flex", flexDirection: "column", minWidth: 0 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  content: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 },
  siteHead: { ...PANE, flexShrink: 0, padding: "16px 24px 0" },
  siteTitleRow: { display: "flex", alignItems: "center", gap: "14px" },
  siteLogo: { width: "44px", height: "44px", borderRadius: tokens.borderRadiusLarge, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: tokens.fontWeightSemibold, fontSize: "18px", flexShrink: 0 },
  nav: { display: "flex", gap: "2px", marginTop: "10px", overflowX: "auto" },
  scroll: { flex: 1, overflowY: "auto", padding: "20px 24px 40px" },
  narrow: { maxWidth: "1100px", margin: "0 auto", display: "flex", flexDirection: "column", gap: "16px" },
  card: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusXLarge, boxShadow: tokens.shadow2, padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  cardTitle: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400, display: "flex", alignItems: "center", gap: "8px" },
  muted: { color: tokens.colorNeutralForeground3 },
  small: { fontSize: tokens.fontSizeBase200 },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 0 },
  toolbar: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  empty: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "14px", padding: "24px", textAlign: "center" },
  markdown: {
    lineHeight: "1.55",
    overflowWrap: "anywhere",
    "& h1, & h2, & h3": { margin: "0.6em 0 0.3em", lineHeight: "1.25" },
    "& p": { margin: "0.4em 0" },
    "& img": { maxWidth: "100%", borderRadius: tokens.borderRadiusMedium },
    "& blockquote": { borderLeft: `3px solid ${tokens.colorNeutralStroke1}`, margin: "0.5em 0", padding: "0 12px", color: tokens.colorNeutralForeground2 },
    "& pre": { background: tokens.colorNeutralBackground3, padding: "8px 10px", borderRadius: tokens.borderRadiusMedium, overflowX: "auto" },
    "& p[data-tag='to-do']::before": { content: "'☐ '" },
    "& p[data-tag='to-do:completed']::before": { content: "'☑ '" },
    "& > :first-child": { marginTop: 0 },
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    "& th": { textAlign: "left", fontWeight: tokens.fontWeightSemibold, padding: "8px 10px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, whiteSpace: "nowrap", cursor: "pointer" },
    "& td": { padding: "8px 10px", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, verticalAlign: "top" },
  },
  rowLink: { cursor: "pointer", ":hover": { background: tokens.colorNeutralBackground1Hover } },
  pill: { display: "inline-block", padding: "1px 8px", borderRadius: "10px", background: tokens.colorBrandBackground2, color: tokens.colorBrandForeground2, fontSize: tokens.fontSizeBase200, whiteSpace: "nowrap" },
  sectionGrid: { display: "grid", gap: "16px" },
  emphasis: { background: tokens.colorBrandBackground2, borderRadius: tokens.borderRadiusXLarge, padding: "16px" },
  textarea: { width: "100%", minHeight: "160px", fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase300 },
});

/** Initials tile colour of a site, from its name. */
export function siteColor(name: string): string {
  const colors = ["#0f6cbd", "#038387", "#8764b8", "#ca5010", "#4f6bed", "#107c10", "#c239b3", "#986f0b"];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}

export function SiteLogo({ name, size = 44 }: { name: string; size?: number }) {
  const s = useSiteStyles();
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join("") || "?";
  return (
    <span className={s.siteLogo} style={{ background: siteColor(name), width: size, height: size, fontSize: size * 0.4 }}>
      {initials}
    </span>
  );
}

export const fmtDate = (t: number) => new Date(t * 1000).toLocaleDateString(LOCALE, { dateStyle: "medium" });
export const fmtDateTime = (t: number) => new Date(t * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" });
export const fmtTime = (t: number) => new Date(t * 1000).toLocaleTimeString(LOCALE, { timeStyle: "short" });

export async function openExternal(url: string) {
  if (!isTauri) {
    window.open(url, "_blank");
    return;
  }
  const { api } = await import("../../lib/api");
  await api.openExternal(url);
}

/**
 * Markdown of the server (pages, text web parts, documents) as HTML.
 * Pictures on the server are loaded with the account; links open in the
 * browser.
 */
export function Markdown({ text, account, server }: { text: string; account: string; server: string }) {
  const s = useSiteStyles();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const img of Array.from(el.querySelectorAll("img"))) {
      const src = img.getAttribute("src") ?? "";
      if (!src.startsWith("/")) continue;
      img.removeAttribute("src");
      const api = src.replace(/^\/mail\/api(?=\/)/, "");
      void onduraImageUrl(account, api).then((u) => u && (img.src = u));
    }
  }, [text, account]);
  return (
    <div
      ref={ref}
      className={s.markdown}
      dangerouslySetInnerHTML={{ __html: markdownToHtml(text) }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        void openExternal(href.startsWith("/") ? `${server}${href}` : href);
      }}
    />
  );
}

export function Person({ name, email, size = 28, extra }: { name: string; email?: string; size?: 24 | 28 | 32 | 36; extra?: ReactNode }) {
  const s = useSiteStyles();
  return (
    <div className={s.row} style={{ flexWrap: "nowrap", minWidth: 0 }}>
      <PersonAvatar email={email} name={name || email} size={size} />
      <div className={s.railText}>
        <span className={s.ellipsis}>{name || email}</span>
        {email && name && <span className={`${s.ellipsis} ${s.muted} ${s.small}`}>{email}</span>}
      </div>
      {extra}
    </div>
  );
}

/** A yes/no question; resolves the promise of `ask`. */
export function Confirm({ text, onAnswer, action }: { text: string | null; onAnswer: (yes: boolean) => void; action?: string }) {
  return (
    <Dialog open={!!text} onOpenChange={(_, d) => !d.open && onAnswer(false)}>
      <DialogSurface style={{ maxWidth: 440 }}>
        <DialogBody>
          <DialogTitle>{tl("Bestätigen")}</DialogTitle>
          <DialogContent>{text}</DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => onAnswer(true)}>
              {action ?? tl("Löschen")}
            </Button>
            <Button onClick={() => onAnswer(false)}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
