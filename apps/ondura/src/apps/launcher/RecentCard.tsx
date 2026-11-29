// "Recent" on the start page, like the Microsoft 365 home: documents opened
// in the office apps on this computer and files changed lately on the
// Ondura Server, newest first.

import { useEffect, useState } from "react";
import { Text, makeStyles, tokens } from "@fluentui/react-components";
import { DocumentText20Regular } from "@fluentui/react-icons";
import { AppTile, suiteApp } from "../../suite";
import { tl, LOCALE } from "../../lib/i18n";
import { isCloudPath, OPEN_DOC_KEY } from "../../lib/cloud";
import { openDocumentWindow, recentFiles, type OfficeApp } from "../../lib/office";
import { onduraApi, primaryOndura } from "../../lib/ondura";
import { cloudPath, officeAppFor } from "../sites/api";

const useStyles = makeStyles({
  card: { maxWidth: "1100px", marginTop: "28px", display: "flex", flexDirection: "column", gap: "6px" },
  title: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, marginBottom: "6px" },
  list: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke2}`, overflow: "hidden" },
  row: {
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) minmax(0, 0.8fr) 140px",
    alignItems: "center",
    gap: "12px",
    padding: "8px 14px",
    cursor: "pointer",
    border: "none",
    width: "100%",
    background: "transparent",
    textAlign: "left",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    ":hover": { background: tokens.colorNeutralBackground1Hover },
    ":last-child": { borderBottom: "none" },
  },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

interface Recent {
  key: string;
  name: string;
  where: string;
  at: number;
  app: OfficeApp | "doc";
  open: () => void;
}

const APPS: OfficeApp[] = ["text", "sheets", "slides", "pdf"];

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

function local(): Recent[] {
  return APPS.flatMap((app) => recentFiles(app).map((r) => ({ key: r.path, name: r.name, where: isCloudPath(r.path) ? tl("Cloud") : folderOf(r.path), at: r.opened, app, open: () => void openDocumentWindow(app, r.path) })));
}

async function server(): Promise<Recent[]> {
  const account = await primaryOndura();
  if (!account) return [];
  type Item = { id: number; kind: string; name: string; doc?: number | null; parent?: number | null; updated: number; size: number; driveId: number; driveName: string; driveKind: string };
  const r = await onduraApi<{ items: Item[] }>(account.key, "GET", "/cloud/recent", { limit: 20 });
  const out: Recent[] = [];
  for (const x of r.items) {
    const where = x.driveKind === "personal" ? tl("Meine Dateien") : x.driveName;
    if (x.kind === "doc" && x.doc) {
      out.push({
        key: `doc:${x.id}`,
        name: x.name,
        where,
        at: x.updated * 1000,
        app: "doc",
        open: () => {
          try {
            localStorage.setItem(OPEN_DOC_KEY, JSON.stringify({ key: account.key, drive: x.driveId, id: x.id, parent: x.parent ?? null, doc: x.doc, name: x.name, at: Date.now() }));
          } catch {
            /* storage unavailable */
          }
          void import("../../lib/api").then(({ api }) => api.openApp("sites"));
        },
      });
      continue;
    }
    const app = officeAppFor(x.name);
    if (!app) continue;
    const path = cloudPath(account.key, { id: x.id, drive: x.driveId, parent: x.parent ?? null, kind: "file", name: x.name, size: x.size, updated: x.updated });
    out.push({ key: path, name: x.name, where, at: x.updated * 1000, app, open: () => void openDocumentWindow(app, path) });
  }
  return out;
}

export function RecentCard() {
  const s = useStyles();
  const [items, setItems] = useState<Recent[]>(() => local());
  useEffect(() => {
    let live = true;
    server().then(
      (remote) => {
        if (!live) return;
        const seen = new Set<string>();
        const all = [...local(), ...remote].sort((a, b) => b.at - a.at).filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true)));
        setItems(all);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  if (!items.length) return null;
  const when = (t: number) => {
    const d = new Date(t);
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
  };
  return (
    <section className={s.card}>
      <Text className={s.title}>{tl("Zuletzt verwendet")}</Text>
      <div className={s.list}>
        {items.slice(0, 12).map((r) => {
          const app = r.app === "doc" ? null : suiteApp(r.app);
          return (
            <button key={r.key} className={s.row} onClick={r.open} title={r.where}>
              {app ? <AppTile app={app} size={24} /> : <DocumentText20Regular style={{ color: tokens.colorBrandForeground1 }} />}
              <span className={s.ellipsis}>{r.name}</span>
              <span className={`${s.ellipsis} ${s.muted}`}>{r.where}</span>
              <span className={s.muted}>{when(r.at)}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
