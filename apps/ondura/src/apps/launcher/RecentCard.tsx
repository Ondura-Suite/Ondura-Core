// "Recent" on the start page: documents opened
// in the office apps on this computer and files changed lately on the
// Ondura Server, newest first. The search box looks through the recent
// files and the files of every cloud account (Ondura Server, OneDrive,
// SharePoint).

import { useEffect, useState } from "react";
import { Button, Input, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Dismiss12Regular, DocumentDismiss20Regular, DocumentText20Regular, Search20Regular } from "@fluentui/react-icons";
import { AppTile, suiteApp } from "../../suite";
import { tl, LOCALE } from "../../lib/i18n";
import { cloud, isCloudPath, isSharedDoc, openSharedDoc, OPEN_DOC_KEY } from "../../lib/cloud";
import { missingFiles, openDocumentWindow, recentFiles, removeRecent, type OfficeApp } from "../../lib/office";
import { onduraAccounts, onduraApi, primaryOndura } from "../../lib/ondura";
import { cloudPath, officeAppFor } from "../sites/api";

const useStyles = makeStyles({
  card: { maxWidth: "1100px", marginTop: "28px", display: "flex", flexDirection: "column", gap: "6px" },
  head: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "6px", flexWrap: "wrap" },
  title: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, flex: 1 },
  list: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusLarge, border: `1px solid ${tokens.colorNeutralStroke2}`, overflow: "hidden" },
  row: {
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) minmax(0, 0.8fr) 140px 24px",
    alignItems: "center",
    gap: "12px",
    padding: "8px 14px",
    // `width: 100%` plus the padding would run past the list's rounded edge.
    boxSizing: "border-box",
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
  // A recent file that was moved or deleted.
  missing: { color: tokens.colorNeutralForegroundDisabled, cursor: "default" },
  missingName: { textDecoration: "line-through" },
  missingNote: { color: tokens.colorStatusWarningForeground1, fontSize: tokens.fontSizeBase200 },
});

interface Recent {
  key: string;
  name: string;
  where: string;
  at: number;
  app: OfficeApp | "doc";
  open: () => void;
  /** Local path in this computer's recent list (only those can go missing or be removed). */
  local?: string;
}

const APPS: OfficeApp[] = ["text", "sheets", "slides", "pdf"];

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

function local(): Recent[] {
  return APPS.flatMap((app) => recentFiles(app).map((r) => ({ key: r.path, name: r.name, where: isCloudPath(r.path) ? tl("Cloud") : folderOf(r.path), at: r.opened, app, local: isCloudPath(r.path) ? undefined : r.path, open: () => void openDocumentWindow(app, r.path) }))).sort((a, b) => b.at - a.at);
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

/**
 * The recent files of this computer that lie on an Ondura server and are
 * gone there (deleted, in the trash, no longer shared). They are left out
 * of the list. A server too old to tell, or one out of reach, drops none.
 */
async function goneOnServer(paths: string[]): Promise<Set<string>> {
  const dec = (s: string) => s.replace(/%2F/g, "/").replace(/%25/g, "%");
  const byKey = new Map<string, { path: string; id: number }[]>();
  for (const path of paths) {
    const [key, , item] = path.replace(/^[a-z]+:\/\//, "").split("/").map(dec);
    const id = Number(item?.split("@")[0]);
    if (!key || !Number.isInteger(id)) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), { path, id }]);
  }
  if (!byKey.size) return new Set();
  const ondura = new Set((await onduraAccounts()).map((a) => a.key));
  const gone = new Set<string>();
  await Promise.all(
    [...byKey].filter(([key]) => ondura.has(key)).map(async ([key, files]) => {
      try {
        const r = await onduraApi<{ alive: number[] }>(key, "POST", "/cloud/alive", "", { items: files.map((f) => f.id) });
        const alive = new Set(r.alive);
        for (const f of files) if (!alive.has(f.id)) gone.add(f.path);
      } catch {
        /* older server or offline: keep them */
      }
    }),
  );
  return gone;
}

/** Files of every cloud account whose name matches `query`. */
async function searchCloud(query: string): Promise<Recent[]> {
  const accounts = await cloud.accounts().catch(() => []);
  const lists = await Promise.all(accounts.map((a) => cloud.search(a.key, query).then((l) => l.map((e) => ({ e, a })), () => [])));
  const out: Recent[] = [];
  for (const { e, a } of lists.flat()) {
    if (e.folder || !e.path) continue;
    const where = a.ondura ? tl("Ondura Server") : a.email;
    const at = e.modified ? Date.parse(e.modified) : 0;
    if (isSharedDoc(e)) {
      out.push({ key: e.path, name: e.name, where, at, app: "doc", open: () => void openSharedDoc(e) });
      continue;
    }
    const app = officeAppFor(e.name);
    if (app) out.push({ key: e.path, name: e.name, where, at, app, open: () => void openDocumentWindow(app, e.path!) });
  }
  return out;
}

export function RecentCard() {
  const s = useStyles();
  const [items, setItems] = useState<Recent[]>(() => local());
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Recent[] | null>(null);
  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) return setFound(null);
    let live = true;
    setFound(null);
    const t = setTimeout(
      () =>
        void searchCloud(q).then((remote) => {
          if (!live) return;
          const lower = q.toLowerCase();
          const seen = new Set<string>();
          setFound([...items.filter((r) => r.name.toLowerCase().includes(lower)), ...remote].filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true))));
        }),
      300,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, items]);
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
  // Cloud files of the recent list that were deleted or put in the trash.
  const [cloudGone, setCloudGone] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    const paths = APPS.flatMap((app) => recentFiles(app).map((r) => r.path)).filter((p) => isCloudPath(p));
    void goneOnServer(paths).then((g) => live && setCloudGone(g));
    return () => {
      live = false;
    };
  }, []);
  // Local recent files that no longer exist are marked instead of opened.
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let live = true;
    void missingFiles(items.flatMap((r) => (r.local ? [r.local] : []))).then((m) => live && setMissing(m));
    return () => {
      live = false;
    };
  }, [items]);
  const open = async (r: Recent) => {
    if (r.local && missing.has(r.local)) {
      // It may be back (network drive, USB stick): check again first.
      if ((await missingFiles([r.local])).size) return;
      setMissing((m) => new Set([...m].filter((x) => x !== r.local)));
    }
    r.open();
  };
  const forget = (r: Recent) => {
    if (!r.local) return;
    for (const app of APPS) removeRecent(app, r.local);
    setItems((list) => list.filter((x) => x.key !== r.key));
    setFound((list) => list && list.filter((x) => x.key !== r.key));
  };
  const shown = (q.length >= 2 ? found : items)?.filter((r) => !cloudGone.has(r.key)) ?? null;
  const when = (t: number) => {
    const d = new Date(t);
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
  };
  return (
    <section className={s.card}>
      <div className={s.head}>
        <Text className={s.title}>{q.length >= 2 ? tl("Suchergebnisse") : tl("Zuletzt verwendet")}</Text>
        <Input contentBefore={<Search20Regular />} placeholder={tl("Dateien suchen")} value={query} onChange={(_, d) => setQuery(d.value)} style={{ width: 280 }} aria-label={tl("Dateien suchen")} />
      </div>
      {!shown && <Spinner size="small" style={{ alignSelf: "flex-start", margin: 8 }} />}
      {shown?.length === 0 && (
        <Text className={s.muted} style={{ padding: "8px 2px" }}>
          {q.length >= 2 ? tl("Keine Dateien gefunden.") : tl("Hier erscheinen die Dokumente, die Sie zuletzt geöffnet haben.")}
        </Text>
      )}
      <div className={s.list} data-list={q.length >= 2 ? "search" : "recent"} style={shown?.length ? undefined : { display: "none" }}>
        {(shown ?? []).slice(0, q.length >= 2 ? 30 : 12).map((r) => {
          const app = r.app === "doc" ? null : suiteApp(r.app);
          const gone = !!r.local && missing.has(r.local);
          return (
            <div
              key={r.key}
              data-row={r.key}
              className={mergeClasses(s.row, gone && s.missing)}
              onClick={() => void open(r)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  void open(r);
                }
              }}
              role="button"
              tabIndex={0}
              aria-disabled={gone || undefined}
              title={gone ? tl("Die Datei wurde nicht gefunden. Sie wurde möglicherweise verschoben oder gelöscht.") : r.where}
            >
              {gone ? <DocumentDismiss20Regular /> : app ? <AppTile app={app} size={24} /> : <DocumentText20Regular style={{ color: tokens.colorBrandForeground1 }} />}
              <span className={mergeClasses(s.ellipsis, gone && s.missingName)}>{r.name}</span>
              <span className={mergeClasses(s.ellipsis, gone ? s.missingNote : s.muted)}>{gone ? tl("Nicht mehr vorhanden: {0}", r.where) : r.where}</span>
              <span className={s.muted}>{r.at ? when(r.at) : ""}</span>
              {r.local ? (
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Dismiss12Regular />}
                  aria-label={tl("Aus der Liste entfernen")}
                  title={tl("Aus der Liste entfernen")}
                  onClick={(e) => {
                    e.stopPropagation();
                    forget(r);
                  }}
                />
              ) : (
                <span />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
