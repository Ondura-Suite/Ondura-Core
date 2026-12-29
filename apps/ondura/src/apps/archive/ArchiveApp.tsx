// Ondura Archiv: the document archive of the Ondura account. Letters,
// invoices and contracts live on the server with a date, a correspondent,
// a document type and tags; the server reads their text and learns to
// assign them from what was checked in the inbox (like Paperless). The web
// app's Archive shows the same archive, and archives or single documents
// can be shared with others.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Option,
  Spinner,
  Switch,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add16Regular,
  ArrowDownload20Regular,
  ArrowSortDown20Regular,
  ArrowSortUp20Regular,
  ArrowUndo20Regular,
  ArrowUpload20Regular,
  Archive20Regular,
  BrainCircuit20Regular,
  Calendar20Regular,
  Checkmark20Regular,
  Delete20Regular,
  Dismiss12Regular,
  Dismiss20Regular,
  DocumentCopy16Regular,
  DocumentCopy20Regular,
  DocumentMultiple20Regular,
  Edit20Regular,
  Grid20Regular,
  Edit16Regular,
  Info16Regular,
  MailInbox20Regular,
  PersonDelete20Regular,
  Share20Regular,
  Person20Regular,
  Sparkle12Filled,
  Sparkle20Regular,
  Tag20Regular,
  TagDismiss20Regular,
  TextBulletListLtr20Regular,
} from "@fluentui/react-icons";
import { errorMessage, isTauri } from "../../lib/api";
import { asText } from "../../lib/contrast";
import { LOCALE, tl, tlc } from "../../lib/i18n";
import { setWindowTitle } from "../../lib/office";
import { pickSaveFile } from "../../lib/files";
import { formatSize } from "../../lib/format";
import { onduraImageUrl, type OnduraAccount } from "../../lib/ondura";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { useNotify } from "../../shell/notify";
import { splashDone } from "../../shell/splash";
import { PANE } from "../../shell/theme";
import { OnduraRequired, useOnduraAccount } from "../../shell/onduraRequired";
import { FileIcon } from "../../shell/fileIcon";
import { DropOverlay, useFileDrop } from "../../shell/fileDrop";
import { openContextMenu, type MenuEntry } from "../../shell/contextMenu";
import { PdfPages } from "./PdfPages";
import { RecipientInput } from "../mail/RecipientInput";
import { suggestOnduraPeople } from "../../lib/onduraPeople";
import { archiveApi, type Algorithm, type Archive, type ArchiveApi, type Auto, type Bulk, type Doc, type Kind, type Label, type Learning, type Share } from "./api";
import { installArchiveDemo } from "./demo";
import { useUpdateBusy } from "../../lib/updateBusy";
import { askUser } from "../../shell/confirm";
import { TONES } from "../../shell/tones";

const COLOR = TONES.archive.base;
const PAGE = 60;
const TAG_COLORS = ["#4a62d2", "#d64545", "#e07a1f", "#d4a017", "#3d8b5a", "#1f9aa8", "#2f7fc1", "#7a5cc7", "#c2417e", "#8b5e34", "#5f6673"];
const ALGORITHMS: Algorithm[] = ["auto", "any", "all", "literal", "regex", "fuzzy", "none"];

const KIND_TITLE: Record<Kind, () => string> = { correspondent: () => tl("Korrespondenten"), type: () => tl("Dokumenttypen"), tag: () => tl("Tags") };
const KIND_ONE: Record<Kind, () => string> = { correspondent: () => tl("Korrespondent"), type: () => tl("Dokumenttyp"), tag: () => tlc("archive", "Tag") };
const ALGO_NAME: Record<Algorithm, () => string> = {
  auto: () => tl("Auto (gelernt)"),
  any: () => tl("Eines dieser Wörter"),
  all: () => tl("Alle diese Wörter"),
  literal: () => tl("Genau dieser Text"),
  regex: () => tl("Regulärer Ausdruck"),
  fuzzy: () => tl("Ähnlicher Text"),
  none: () => tl("Nie"),
};
const ALGO_HINT: Record<Algorithm, () => string> = {
  auto: () => tl("Gelernt aus den Dokumenten, denen Sie es von Hand gegeben haben.") + " " + tl("Bis das Archiv es aus ein paar Dokumenten gelernt hat, wird es zugeordnet, wenn eines dieser Wörter vorkommt."),
  any: () => tl("Wenn eines der Wörter vorkommt. \"Wörter in Anführungszeichen\" bleiben zusammen."),
  all: () => tl("Wenn jedes der Wörter vorkommt."),
  literal: () => tl("Wenn genau dieser Text vorkommt."),
  regex: () => tl("Wenn der reguläre Ausdruck auf den Text passt."),
  fuzzy: () => tl("Wenn fast dieser Text vorkommt (Schreibweise, Scanfehler)."),
  none: () => tl("Nur von Hand."),
};

type View = "inbox" | "all" | "dups" | "trash" | "shared";
type Sort = "created" | "added" | "title" | "asn" | "correspondent";

const useStyles = makeStyles({
  root: { height: "100%", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  grid: { flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "250px minmax(0, 1fr)", gap: "8px", padding: "0 8px 8px" },
  gridDoc: { gridTemplateColumns: "250px minmax(300px, 1fr) minmax(400px, 1.2fr)" },
  nav: { ...PANE, padding: "10px 8px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "8px", minHeight: 0 },
  navItem: {
    display: "flex", alignItems: "center", gap: "8px", width: "100%", border: "none", background: "none", textAlign: "left", fontFamily: "inherit", fontSize: tokens.fontSizeBase300,
    color: tokens.colorNeutralForeground1, padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", position: "relative", ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  // The pane behind what is shown glides there (shell/motion.ts).
  navOn: {
    color: tokens.colorBrandForeground2, fontWeight: tokens.fontWeightSemibold, ":hover": { backgroundColor: "transparent" }, ":hover::after": { backgroundColor: tokens.colorBrandBackground2Hover },
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorBrandBackground2 },
  },
  navName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  navCount: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  groupHead: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 8px 2px", fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightSemibold, textTransform: "uppercase", letterSpacing: "0.04em", color: tokens.colorNeutralForeground3 },
  foot: { marginTop: "auto", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: "6px", display: "flex", flexDirection: "column" },
  footBtn: { justifyContent: "flex-start", textAlign: "left", fontWeight: tokens.fontWeightRegular },
  main: { ...PANE, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" },
  bar: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 14px 6px", flexWrap: "wrap" },
  h1: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, marginRight: "auto" },
  hint: { padding: "0 14px 8px", color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  chips: { display: "flex", gap: "6px", flexWrap: "wrap", padding: "0 14px 6px" },
  list: { flex: 1, overflowY: "auto", padding: "0 8px 70px", minHeight: 0 },
  row: { display: "flex", alignItems: "center", gap: "10px", padding: "8px", borderRadius: tokens.borderRadiusMedium, cursor: "pointer", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  cards: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "12px", padding: "4px 14px 70px", alignContent: "start" },
  card: { position: "relative", flexDirection: "column", alignItems: "stretch", gap: "8px", border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusXLarge, backgroundColor: tokens.colorNeutralBackground1, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover }, ":hover .archive-card-ck": { opacity: 1 } },
  cardOn: { border: `1px solid ${tokens.colorBrandStroke1}` },
  cardCk: { position: "absolute", top: "10px", left: "10px", zIndex: 1, opacity: 0, backgroundColor: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusMedium },
  cardCkOn: { opacity: 1 },
  cardTitle: { whiteSpace: "normal", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" },
  thumbBig: { width: "100%", height: "auto", aspectRatio: "3 / 4", borderRadius: tokens.borderRadiusLarge },
  rowOn: { backgroundColor: tokens.colorBrandBackground2, ":hover": { backgroundColor: tokens.colorBrandBackground2Hover } },
  thumb: { width: "40px", height: "52px", flexShrink: 0, borderRadius: "4px", overflow: "hidden", border: `1px solid ${tokens.colorNeutralStroke2}`, backgroundColor: tokens.colorNeutralBackground1, display: "grid", placeItems: "center" },
  thumbImg: { width: "100%", height: "100%", objectFit: "cover", objectPosition: "top", backgroundColor: "#fff" },
  rowMain: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  rowTitle: { fontWeight: tokens.fontWeightSemibold, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  rowMeta: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  rowDate: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, whiteSpace: "nowrap" },
  tags: { display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" },
  chip: { display: "inline-flex", alignItems: "center", gap: "3px", fontSize: "11px", fontWeight: tokens.fontWeightSemibold, padding: "0 8px", borderRadius: "999px", lineHeight: "18px" },
  chipX: { border: "none", background: "none", color: "inherit", cursor: "pointer", padding: 0, display: "inline-flex" },
  auto: { display: "inline-flex", alignItems: "center", gap: "2px", fontSize: "11px", fontWeight: tokens.fontWeightSemibold, color: tokens.colorPaletteMarigoldForeground2 },
  empty: { padding: "60px 20px", textAlign: "center", color: tokens.colorNeutralForeground3, display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" },
  dup: { display: "inline-flex", alignItems: "center", gap: "3px", fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightSemibold, color: tokens.colorPaletteRedForeground1 },
  dupNote: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px", padding: "10px 12px", borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorPaletteRedBackground1 },
  selBar: { position: "absolute", left: "14px", right: "14px", bottom: "12px", display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", borderRadius: tokens.borderRadiusXLarge, backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow16 },
  doc: { ...PANE, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 },
  docHead: { display: "flex", alignItems: "center", gap: "4px", padding: "6px 8px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  docBody: { flex: 1, overflowY: "auto", minHeight: 0 },
  preview: { height: "55vh", minHeight: "260px", backgroundColor: tokens.colorNeutralBackground3, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, display: "grid", placeItems: "center", overflow: "hidden" },
  previewImg: { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" },
  pre: { margin: 0, padding: "14px", whiteSpace: "pre-wrap", fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, width: "100%", height: "100%", overflow: "auto", boxSizing: "border-box", alignSelf: "stretch" },
  fields: { padding: "14px 16px 30px", display: "flex", flexDirection: "column", gap: "10px" },
  two: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" },
  inbox: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px", borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorBrandBackground2 },
  autoLine: { display: "flex", gap: "6px", alignItems: "flex-start", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  info: { display: "grid", gridTemplateColumns: "120px 1fr", gap: "4px 10px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground2 },
  muted: { color: tokens.colorNeutralForeground3 },
  stats: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px" },
  stat: { border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusLarge, padding: "10px", display: "flex", flexDirection: "column", gap: "2px" },
  statNum: { fontSize: "20px", fontWeight: tokens.fontWeightSemibold },
  learnRow: { display: "grid", gridTemplateColumns: "1.3fr 1fr 80px", gap: "8px", padding: "6px 0", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  labelRow: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  dot: { width: "10px", height: "10px", borderRadius: "50%", flexShrink: 0, display: "inline-block" },
  swatch: { width: "24px", height: "24px", borderRadius: "50%", border: "none", cursor: "pointer" },
  swatchOn: { outline: `2px solid ${tokens.colorNeutralForeground1}`, outlineOffset: "2px" },
});

const plural = (n: number) => n.toLocaleString(LOCALE);
const docDate = (iso: string) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric" }) : "");
const stamp = (secs: number) => (secs ? new Date(secs * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" }) : "");
const autoOf = (d: Doc): Auto => (d.auto && typeof d.auto === "object" ? d.auto : {});

// ------------------------------------------------------------ account --

export function ArchiveApp() {
  const s = useStyles();
  useEffect(() => {
    if (!isTauri) installArchiveDemo();
  }, []);
  const account = useOnduraAccount();
  useEffect(() => {
    if (account !== undefined) setTimeout(splashDone, 50);
  }, [account]);
  useEffect(() => void setWindowTitle(tl("Ondura Archiv")), []);

  if (account === undefined) return <div className={s.root} />;
  if (!account)
    return (
      <div className={s.root}>
        <SuiteHeader appName={tlc("app", "Archiv")} logo="/archive.svg" />
        <OnduraRequired app="archive" />
      </div>
    );
  return <ArchiveMain key={account.key} account={account} />;
}

// --------------------------------------------------------------- main --

interface Filter {
  correspondent?: number;
  type?: number;
  tags: number[];
}

function ArchiveMain({ account }: { account: OnduraAccount }) {
  const s = useStyles();
  const notify = useNotify();
  const api = useMemo(() => archiveApi(account.key), [account.key]);
  const [archives, setArchives] = useState<Archive[]>([]);
  const [sharedCount, setSharedCount] = useState(0);
  const [ocr, setOcr] = useState(true);
  const [owner, setOwner] = useState(account.userId);
  const [labels, setLabels] = useState<Label[]>([]);
  const [view, setView] = useState<View>("inbox");
  const [filter, setFilter] = useState<Filter>({ tags: [] });
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("created");
  const [asc, setAsc] = useState(false);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  /** The view the documents on the page belong to. */
  const [loaded, setLoaded] = useState("");
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastCk, setLastCk] = useState<number | null>(null);
  // List or cards with big previews (like Paperless-ngx); remembered.
  const [cards, setCards] = useState(() => localStorage.getItem("ondura.archive.cards") === "1");
  useEffect(() => localStorage.setItem("ondura.archive.cards", cards ? "1" : "0"), [cards]);
  const [askDate, setAskDate] = useState(false);
  const [dialog, setDialog] = useState<null | { kind: "labels" } | { kind: "label"; label: Partial<Label> & { kind: Kind } } | { kind: "learning" } | { kind: "share"; doc: number; title: string }>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const arch = archives.find((a) => a.ownerId === owner);
  const role = arch?.role ?? "owner";
  const canWrite = role !== "viewer";
  const byId = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const ofKind = useCallback((k: Kind) => labels.filter((l) => l.kind === k), [labels]);

  const loadArchives = useCallback(
    () =>
      api.archives().then(
        (r) => {
          setArchives(r.archives);
          setSharedCount(r.sharedDocs);
          setOcr(r.ocr);
        },
        (e) => setError(errorMessage(e)),
      ),
    [api],
  );
  const loadLabels = useCallback(() => api.labels(owner).then((r) => setLabels(r.labels), (e) => setError(errorMessage(e))), [api, owner]);

  const query = useMemo(
    () => ({ archive: owner, q, sort, asc, inbox: view === "inbox", trash: view === "trash", dups: view === "dups", correspondent: filter.correspondent, type: filter.type, tags: filter.tags }),
    [owner, q, sort, asc, view, filter],
  );
  // A reload of the same list keeps as many rows as were shown, so it
  // doesn't shrink (and jump) under the reader.
  const shown = useRef({ key: "", count: 0 });
  const loadDocs = useCallback(
    async (more = false) => {
      const key = JSON.stringify(query) + view;
      if (shown.current.key !== key) shown.current = { key, count: 0 };
      try {
        if (view === "shared") {
          const r = await api.sharedDocs();
          setLoaded("shared");
          setDocs(r.docs);
          setTotal(r.total);
        } else {
          const r = await api.docs({ ...query, offset: more ? (docs?.length ?? 0) : 0, limit: more ? PAGE : Math.min(500, Math.max(PAGE, shown.current.count)) });
          setLoaded(`${owner} ${view}`);
          setDocs((d) => {
            const next = more ? [...(d ?? []), ...r.docs] : r.docs;
            shown.current.count = next.length;
            return next;
          });
          setTotal(r.total);
        }
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
        if (!more) setDocs([]);
      }
    },
    [api, owner, query, view, docs?.length],
  );

  useEffect(() => void loadArchives(), [loadArchives]);
  useEffect(() => void loadLabels(), [loadLabels]);
  useEffect(() => {
    const t = setTimeout(() => void loadDocs(false), q ? 250 : 0);
    return () => clearTimeout(t);
    // Reload when what is shown changes, not when the list grows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, view]);
  useEffect(() => setSel(new Set()), [query, view]);
  // What was selected and is no longer listed drops out of the selection.
  useEffect(() => {
    if (!docs) return;
    const ids = new Set(docs.map((d) => d.id));
    setSel((old) => ([...old].every((id) => ids.has(id)) ? old : new Set([...old].filter((id) => ids.has(id)))));
  }, [docs]);

  const refresh = useCallback(() => {
    void loadDocs(false);
    void loadArchives();
    void loadLabels();
  }, [loadDocs, loadArchives, loadLabels]);

  // Documents being read (text, OCR) are looked at again until they are done.
  useEffect(() => {
    if (!docs?.some((d) => d.state !== "ready")) return;
    const t = setTimeout(() => void loadDocs(false), 4000);
    return () => clearTimeout(t);
  }, [docs, loadDocs]);

  const upload = useCallback(
    async (files: File[]) => {
      if (!files.length || !canWrite || view === "shared") return;
      let ok = 0;
      let known = 0;
      for (const [i, f] of files.entries()) {
        setBusy(tl("Lege {0} von {1} ab…", i + 1, files.length));
        try {
          const d = await api.upload(owner, f);
          ok++;
          if (d.dupOf) known++;
        } catch (e) {
          notify(f.name, errorMessage(e), "error");
        }
      }
      setBusy(null);
      notify(tl("{0} abgelegt", ok), known ? tl("davon {0} Duplikate", known) : undefined, ok ? "success" : "info");
      if (view !== "inbox" && view !== "all") setView("inbox");
      refresh();
    },
    [api, owner, canWrite, view, notify, refresh],
  );
  const drop = useFileDrop((files) => void upload(files), canWrite && view !== "shared");

  // Shift-click selects everything between it and the box clicked before.
  const toggle = (id: number, range: boolean) => {
    setSel((old) => {
      const n = new Set(old);
      const on = !n.has(id);
      const order = docs?.map((d) => d.id) ?? [];
      const a = lastCk === null ? -1 : order.indexOf(lastCk);
      const b = order.indexOf(id);
      const span = range && a >= 0 && b >= 0 ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [id];
      for (const x of span) {
        if (on) n.add(x);
        else n.delete(x);
      }
      return n;
    });
    setLastCk(id);
  };

  const allSelected = !!docs && docs.length > 0 && docs.length >= total && docs.every((d) => sel.has(d.id));
  // Everything in the view, also what isn't loaded yet (up to what one change takes); again: nothing.
  const selectAll = async () => {
    if (allSelected) return setSel(new Set());
    let list = docs ?? [];
    try {
      while (view !== "shared" && list.length < total && list.length < 1000) {
        const r = await api.docs({ ...query, offset: list.length, limit: 500 });
        if (!r.docs.length) break;
        list = [...list, ...r.docs];
      }
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
    shown.current.count = list.length;
    setDocs(list);
    setSel(new Set(list.map((d) => d.id)));
  };

  /** One change for all selected documents; `keep` leaves them selected for the next one. */
  const bulk = async (b: Omit<Bulk, "ids">, keep = false) => {
    if (b.delete && !(await askUser(tl("{0} Dokumente in den Papierkorb verschieben?", sel.size)))) return;
    if (b.purge && !(await askUser(tl("{0} Dokumente endgültig löschen? Das kann nicht rückgängig gemacht werden.", sel.size)))) return;
    try {
      const r = await api.bulk({ ids: [...sel], ...b });
      if (!keep) setSel(new Set());
      if (openId && sel.has(openId) && (b.delete || b.restore || b.purge)) setOpenId(null);
      notify(tl("{0} geändert", r.changed), undefined, "success");
      refresh();
      setPaneTick((t) => t + 1);
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
  };
  const [paneTick, setPaneTick] = useState(0);
  const pickLabel = (k: Kind, run: (id: number) => void, only?: Label[]): MenuEntry[] => [
    ...(k !== "tag" ? [{ label: tl("Keiner"), icon: <Dismiss20Regular />, onClick: () => run(0) }] : []),
    ...(only ?? ofKind(k).filter((l) => !l.inbox)).map((l) => ({ label: l.name, onClick: () => run(l.id) })),
  ];
  const editMenu = (e: { clientX: number; clientY: number; preventDefault: () => void }) => {
    const carried = new Set(docs?.filter((d) => sel.has(d.id)).flatMap((d) => d.tags));
    const has = ofKind("tag").filter((l) => carried.has(l.id) && !l.inbox);
    openContextMenu(e, [
      { label: tl("Korrespondent"), icon: <Person20Regular />, items: pickLabel("correspondent", (id) => void bulk({ correspondent: id }, true)) },
      { label: tl("Dokumenttyp"), icon: <DocumentMultiple20Regular />, items: pickLabel("type", (id) => void bulk({ type: id }, true)) },
      { label: tl("Tag hinzufügen"), icon: <Tag20Regular />, items: pickLabel("tag", (id) => void bulk({ addTags: [id] }, true)) },
      has.length > 0 && { label: tl("Tag entfernen"), icon: <TagDismiss20Regular />, items: pickLabel("tag", (id) => void bulk({ removeTags: [id] }, true), has) },
      { label: tl("Datum setzen…"), icon: <Calendar20Regular />, onClick: () => setAskDate(true) },
      view !== "inbox" && "divider",
      view !== "inbox" && { label: tl("Zurück in den Posteingang"), icon: <MailInbox20Regular />, onClick: () => void bulk({ inbox: true }) },
    ]);
  };

  const pickFilter = (k: Kind, id: number) =>
    setFilter((f) => {
      if (k === "tag") return { ...f, tags: f.tags.includes(id) ? f.tags.filter((t) => t !== id) : [...f.tags, id] };
      const key = k === "correspondent" ? "correspondent" : "type";
      return { ...f, [key]: f[key] === id ? undefined : id };
    });
  const chosen = (filter.correspondent === undefined ? 0 : 1) + (filter.type === undefined ? 0 : 1) + filter.tags.length;
  const filtered = chosen > 0;

  const leave = async () => {
    if (!(await askUser(tl("Dieses Archiv verlassen? Sie können seine Dokumente dann nicht mehr öffnen."), tl("Verlassen")))) return;
    try {
      await api.unshare(0, account.userId, owner);
      setOwner(account.userId);
      void loadArchives();
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
  };

  const title = view === "inbox" ? tl("Posteingang") : view === "dups" ? tl("Duplikate") : view === "trash" ? tl("Papierkorb") : view === "shared" ? tl("Mit mir geteilt") : tl("Alle Dokumente");
  const navItem = (key: View, icon: ReactNode, label: string, count?: number) => (
    <button
      data-on={(view === key && !filtered) || undefined}
      className={mergeClasses(s.navItem, view === key && !filtered && s.navOn)}
      onClick={() => {
        setView(key);
        setFilter({ tags: [] });
      }}
    >
      {icon}
      <span className={s.navName}>{label}</span>
      {count ? (
        <span className={s.navCount} data-pop={count}>
          {plural(count)}
        </span>
      ) : null}
    </button>
  );
  const group = (k: Kind) => (
    <div>
      <div className={s.groupHead} data-row={k}>
        <span>{KIND_TITLE[k]()}</span>
        {canWrite && (
          <Tooltip content={tl("Neu")} relationship="label">
            <Button size="small" appearance="subtle" icon={<Add16Regular />} onClick={() => setDialog({ kind: "label", label: { kind: k } })} />
          </Tooltip>
        )}
      </div>
      {ofKind(k).length === 0 && <div className={s.navCount} style={{ padding: "2px 8px" }}>{tl("Noch keine")}</div>}
      {ofKind(k).map((l) => {
        const on = k === "tag" ? filter.tags.includes(l.id) : (k === "correspondent" ? filter.correspondent : filter.type) === l.id;
        return (
          <button
            key={l.id}
            data-row={l.id}
            data-on={(on && chosen === 1) || undefined}
            className={mergeClasses(s.navItem, on && s.navOn)}
            onClick={() => {
              if (view === "shared" || view === "trash") setView("all");
              pickFilter(k, l.id);
            }}
            onContextMenu={(e) =>
              canWrite &&
              openContextMenu(e, [
                { label: tl("Bearbeiten"), icon: <Edit16Regular />, onClick: () => setDialog({ kind: "label", label: l }) },
                { label: tl("Löschen"), icon: <Delete20Regular />, onClick: () => void removeLabel(l) },
              ])
            }
          >
            {k === "tag" && <span className={s.dot} style={{ backgroundColor: l.color || "#5f6673" }} />}
            <span className={s.navName}>{l.name}</span>
            {l.algorithm === "auto" && (
              <Tooltip content={tl("Wird automatisch aus dem Gelernten zugeordnet")} relationship="label">
                <Sparkle12Filled style={{ color: tokens.colorNeutralForeground4 }} />
              </Tooltip>
            )}
            {l.docs ? <span className={s.navCount}>{plural(l.docs)}</span> : null}
          </button>
        );
      })}
    </div>
  );

  const removeLabel = async (l: Label) => {
    if (!(await askUser(tl("„{0}“ löschen? Die Dokumente bleiben, nur ohne diese Zuordnung.", l.name)))) return;
    try {
      await api.removeLabel(l.id);
      setFilter((f) => ({ correspondent: f.correspondent === l.id ? undefined : f.correspondent, type: f.type === l.id ? undefined : f.type, tags: f.tags.filter((t) => t !== l.id) }));
      refresh();
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
  };

  const sortOptions: [Sort, string][] = [
    ["created", tl("Datum")],
    ["added", tl("Hinzugefügt")],
    ["title", tl("Titel")],
    ["correspondent", tl("Korrespondent")],
    ["asn", tl("Archivnummer")],
  ];

  return (
    <div className={s.root}>
      <SuiteHeader
        appName={tlc("app", "Archiv")}
        logo="/archive.svg"
        searchPlaceholder={tl("Titel, Text und Notizen durchsuchen")}
        onSearch={(v) => {
          setQ(v);
          if (v && view === "inbox") setView("all");
        }}
        extra={
          canWrite && view !== "shared" ? (
            <Button appearance="primary" icon={<ArrowUpload20Regular />} onClick={() => fileInput.current?.click()} style={{ backgroundColor: COLOR }}>
              {tl("Dokumente hinzufügen")}
            </Button>
          ) : undefined
        }
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void upload(files);
        }}
      />
      <div className={mergeClasses(s.grid, openId !== null && s.gridDoc)}>
        <nav className={s.nav} data-mark="::after" data-list={`labels ${owner}`} data-moves="quiet">
          {archives.length > 1 && (
            <Dropdown
              value={owner === account.userId ? tl("Mein Archiv") : tl("Archiv von {0}", arch?.ownerName || arch?.ownerEmail || "")}
              selectedOptions={[String(owner)]}
              onOptionSelect={(_, d) => {
                setOwner(Number(d.optionValue));
                setFilter({ tags: [] });
                setOpenId(null);
                setView("all");
              }}
            >
              {archives.map((a) => (
                <Option key={a.ownerId} value={String(a.ownerId)}>
                  {a.ownerId === account.userId ? tl("Mein Archiv") : tl("Archiv von {0}", a.ownerName || a.ownerEmail)}
                </Option>
              ))}
            </Dropdown>
          )}
          <div>
            {navItem("inbox", <MailInbox20Regular />, tl("Posteingang"), arch?.inbox)}
            {navItem("all", <DocumentMultiple20Regular />, tl("Alle Dokumente"), arch?.docs)}
            {owner === account.userId && sharedCount > 0 && navItem("shared", <Share20Regular />, tl("Mit mir geteilt"), sharedCount)}
            {(arch?.dups || view === "dups") && navItem("dups", <DocumentCopy20Regular />, tl("Duplikate"), arch?.dups)}
            {canWrite && navItem("trash", <Delete20Regular />, tl("Papierkorb"))}
          </div>
          {group("correspondent")}
          {group("type")}
          {group("tag")}
          <div className={s.foot}>
            {canWrite && (
              <Button className={s.footBtn} appearance="subtle" icon={<Tag20Regular />} onClick={() => setDialog({ kind: "labels" })}>
                {tl("Korrespondenten, Typen und Tags")}
              </Button>
            )}
            <Button className={s.footBtn} appearance="subtle" icon={<BrainCircuit20Regular />} onClick={() => setDialog({ kind: "learning" })}>
              {tl("Was das Archiv gelernt hat")}
            </Button>
            {owner === account.userId ? (
              <Button className={s.footBtn} appearance="subtle" icon={<Share20Regular />} onClick={() => setDialog({ kind: "share", doc: 0, title: tl("Mein Archiv") })}>
                {tl("Archiv teilen")}
              </Button>
            ) : (
              <Button className={s.footBtn} appearance="subtle" icon={<PersonDelete20Regular />} onClick={() => void leave()}>
                {tl("Archiv verlassen")}
              </Button>
            )}
          </div>
        </nav>

        <main className={s.main} {...drop.props}>
          {drop.over && <DropOverlay label={tl("Im Archiv ablegen")} />}
          <div style={{ display: "contents" }} data-frame={`${owner} ${view}`}>
            <div className={s.bar}>
              {canWrite && view !== "shared" && (docs?.length ?? 0) > 0 && (
                <Tooltip content={allSelected ? tl("Auswahl aufheben") : tl("Alle auswählen")} relationship="label">
                  <Checkbox checked={allSelected ? true : sel.size > 0 ? "mixed" : false} onChange={() => void selectAll()} />
                </Tooltip>
              )}
              <span className={s.h1} data-part="">
                {title}
              </span>
              {view !== "shared" && (
                <>
                  <Dropdown style={{ minWidth: 150 }} value={sortOptions.find(([k]) => k === sort)?.[1]} selectedOptions={[sort]} onOptionSelect={(_, d) => setSort(d.optionValue as Sort)}>
                    {sortOptions.map(([k, label]) => (
                      <Option key={k} value={k}>
                        {label}
                      </Option>
                    ))}
                  </Dropdown>
                  <Tooltip content={asc ? tl("Aufsteigend") : tl("Absteigend")} relationship="label">
                    <Button appearance="subtle" icon={asc ? <ArrowSortUp20Regular /> : <ArrowSortDown20Regular />} onClick={() => setAsc(!asc)} />
                  </Tooltip>
                  <Tooltip content={cards ? tl("Als Liste anzeigen") : tl("Als Kacheln anzeigen")} relationship="label">
                    <Button appearance="subtle" icon={cards ? <TextBulletListLtr20Regular /> : <Grid20Regular />} onClick={() => setCards(!cards)} />
                  </Tooltip>
                </>
              )}
              {view === "dups" && canWrite && (docs?.length ?? 0) > 0 && (
                <Button
                  icon={<Delete20Regular />}
                  onClick={async () => {
                    if (!(await askUser(tl("{0} Duplikate in den Papierkorb verschieben? Die älteste Kopie jeder Datei bleibt.", total)))) return;
                    try {
                      const r = await api.deleteDuplicates(owner);
                      notify(tl("{0} in den Papierkorb verschoben", r.removed), undefined, "success");
                      setOpenId(null);
                    } catch (e) {
                      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
                    }
                    refresh();
                  }}
                >
                  {tl("Duplikate löschen")}
                </Button>
              )}
              {view === "trash" && role === "owner" && (docs?.length ?? 0) > 0 && (
                <Button
                  icon={<Delete20Regular />}
                  onClick={async () => {
                    if (!(await askUser(tl("Den Papierkorb des Archivs endgültig leeren?"), tl("Papierkorb leeren")))) return;
                    await api.emptyTrash(owner).catch((e) => notify(tl("Das hat nicht geklappt"), errorMessage(e), "error"));
                    refresh();
                  }}
                >
                  {tl("Papierkorb leeren")}
                </Button>
              )}
            </div>
            {view === "dups" && (docs?.length ?? 0) > 0 && (
              <div className={s.hint} data-part="">{tl("Diese Dateien sind mehrfach im Archiv. Die älteste Kopie steht nicht in der Liste und bleibt, wenn Sie die Duplikate löschen.")}</div>
            )}
            {view === "inbox" && <div className={s.hint} data-part="">{tl("Neue Dokumente warten hier. Prüfen Sie die Zuordnung und klicken Sie auf „Erledigt“: Daraus lernt das Archiv.")}</div>}
          </div>
          {filtered && (
            <div className={s.chips} data-surface="bar" data-list="filters" data-moves="grid">
              {[filter.correspondent, filter.type, ...filter.tags]
                .filter((id): id is number => id !== undefined)
                .map((id) => {
                  const l = byId.get(id);
                  return (
                    <Button key={id} data-row={id} size="small" shape="circular" icon={<Dismiss12Regular />} iconPosition="after" onClick={() => l && pickFilter(l.kind, id)}>
                      {l?.name ?? "?"}
                    </Button>
                  );
                })}
            </div>
          )}
          {busy && (
            <div className={s.hint} data-surface="bar">
              <Spinner size="extra-tiny" label={busy} labelPosition="after" />
            </div>
          )}
          {error && <div className={s.hint} data-surface="bar" style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</div>}
          <div className={mergeClasses(s.list, cards && s.cards)} data-list={`${loaded} ${cards ? "cards" : "rows"}`} data-moves={cards ? "grid" : undefined}>
            {docs === null ? (
              <Spinner style={{ marginTop: 40 }} />
            ) : docs.length === 0 ? (
              <div className={s.empty}>
                <Archive20Regular style={{ fontSize: 40, width: 40, height: 40 }} />
                <Text>{view === "inbox" && !filtered && !q ? tl("Der Posteingang ist leer. Alles ist abgelegt.") : view === "dups" ? tl("Keine Duplikate.") : tl("Noch keine Dokumente.")}</Text>
                {canWrite && view !== "shared" && view !== "dups" && <Text size={200}>{tl("Dateien hierher ziehen oder mit „Dokumente hinzufügen“ ablegen.")}</Text>}
              </div>
            ) : (
              docs.map((d) => (
                <DocRow
                  key={d.id}
                  doc={d}
                  account={account}
                  byId={byId}
                  open={openId === d.id}
                  selected={sel.has(d.id)}
                  selectable={canWrite && view !== "shared"}
                  onToggle={(range) => toggle(d.id, range)}
                  onOpen={() => setOpenId(d.id)}
                  card={cards}
                  selecting={sel.size > 0}
                />
              ))
            )}
            {docs && docs.length < total && view !== "shared" && (
              <div data-row="more" style={{ display: "flex", justifyContent: "center", padding: 12, gridColumn: "1 / -1" }}>
                <Button onClick={() => void loadDocs(true)}>{tl("Mehr anzeigen ({0})", plural(total - docs.length))}</Button>
              </div>
            )}
          </div>
          {sel.size > 0 && (
            <div className={s.selBar} data-surface="note">
              <Text weight="semibold">{tl("{0} ausgewählt", sel.size)}</Text>
              {!allSelected && (
                <Button size="small" appearance="transparent" onClick={() => void selectAll()}>
                  {tl("Alle auswählen")}
                </Button>
              )}
              <div style={{ flex: 1 }} />
              {view === "trash" ? (
                <>
                  <Button icon={<ArrowUndo20Regular />} onClick={() => void bulk({ restore: true })}>
                    {tl("Wiederherstellen")}
                  </Button>
                  {role === "owner" && (
                    <Button icon={<Delete20Regular />} onClick={() => void bulk({ purge: true })}>
                      {tl("Endgültig löschen")}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <Button appearance="primary" icon={<Checkmark20Regular />} onClick={() => void bulk({ done: true })}>
                    {tl("Erledigt")}
                  </Button>
                  <Tooltip content={tl("Neu zuordnen")} relationship="label">
                    <Button icon={<Sparkle20Regular />} onClick={() => void bulk({ reassign: true }, true)}>
                      {openId === null && tl("Neu zuordnen")}
                    </Button>
                  </Tooltip>
                  <Tooltip content={tl("Bearbeiten")} relationship="label">
                    <Button icon={<Edit20Regular />} onClick={editMenu}>
                      {openId === null && tl("Bearbeiten")}
                    </Button>
                  </Tooltip>
                  <Tooltip content={tl("Löschen")} relationship="label">
                    <Button icon={<Delete20Regular />} onClick={() => void bulk({ delete: true })} />
                  </Tooltip>
                </>
              )}
              <Tooltip content={tl("Auswahl aufheben")} relationship="label">
                <Button appearance="subtle" icon={<Dismiss20Regular />} onClick={() => setSel(new Set())} />
              </Tooltip>
            </div>
          )}
          {askDate && <DateDialog onClose={(v) => (setAskDate(false), v !== null && void bulk({ created: v }, true))} />}
        </main>

        {openId !== null && (
          <section className={s.doc} data-surface="side" data-frame={openId}>
            <DocPane
              key={`${openId}-${paneTick}`}
              id={openId}
              onOpen={setOpenId}
              api={api}
              labels={labels}
              onClose={() => setOpenId(null)}
              onChanged={refresh}
              onNewLabel={(k) => setDialog({ kind: "label", label: { kind: k } })}
              onShare={(d) => setDialog({ kind: "share", doc: d.id, title: d.title })}
            />
          </section>
        )}
      </div>

      {dialog?.kind === "labels" && (
        <LabelsDialog
          api={api}
          archive={owner}
          labels={labels}
          onEdit={(l) => setDialog({ kind: "label", label: l })}
          onChanged={(l) => (l ? setLabels(l) : void loadLabels())}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "label" && (
        <LabelDialog
          api={api}
          archive={owner}
          label={dialog.label}
          onDelete={dialog.label.id ? () => void removeLabel(dialog.label as Label).then(() => setDialog(null)) : undefined}
          onClose={(saved) => {
            setDialog(null);
            if (saved) refresh();
          }}
        />
      )}
      {dialog?.kind === "learning" && <LearningDialog api={api} archive={owner} canWrite={canWrite} ocr={ocr} onClose={() => setDialog(null)} />}
      {dialog?.kind === "share" && <ShareDialog api={api} accountKey={account.key} doc={dialog.doc} title={dialog.title} onClose={() => setDialog(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- list --

function Thumb({ account, doc, big }: { account: OnduraAccount; doc: Doc; big?: boolean }) {
  const s = useStyles();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!doc.preview || !isTauri) return;
    let alive = true;
    void onduraImageUrl(account.key, `/dms/thumb/${doc.id}`).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [account.key, doc.id, doc.preview]);
  return <span className={mergeClasses(s.thumb, big && s.thumbBig)}>{url ? <img className={s.thumbImg} src={url} alt="" /> : <FileIcon name={doc.fileName} size={big ? 44 : 22} />}</span>;
}

function Chip({ label, onRemove }: { label: Pick<Label, "id" | "name" | "color">; onRemove?: () => void }) {
  const s = useStyles();
  const c = label.color || "#5f6673";
  return (
    <span className={s.chip} data-row={onRemove ? label.id : undefined} style={{ color: asText(c), backgroundColor: `color-mix(in srgb, ${c} 14%, transparent)`, border: `1px solid color-mix(in srgb, ${c} 35%, transparent)` }}>
      {label.name}
      {onRemove && (
        <button className={s.chipX} onClick={onRemove} aria-label={tl("Entfernen")}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  );
}

function DocRow({ doc, account, byId, open, selected, selectable, onToggle, onOpen, card, selecting }: { doc: Doc; account: OnduraAccount; byId: Map<number, Label>; open: boolean; selected: boolean; selectable: boolean; onToggle: (range: boolean) => void; onOpen: () => void; card?: boolean; selecting?: boolean }) {
  const s = useStyles();
  const auto = autoOf(doc);
  const name = (id: number) => (id ? byId.get(id)?.name : undefined) ?? (doc.names ? (id === doc.correspondent ? doc.names.correspondent?.name : doc.names.type?.name) : undefined);
  const meta = [name(doc.correspondent), name(doc.type)].filter(Boolean).join(" · ");
  const tags = doc.tags.map((t) => byId.get(t) ?? doc.names?.tags.find((x) => x.id === t)).filter((l): l is Label => !!l && !("inbox" in l && l.inbox));
  const inInbox = doc.tags.some((t) => byId.get(t)?.inbox);
  const automatic = inInbox && (auto.correspondent || auto.type || auto.tags?.length);
  return (
    <div data-row={doc.id} className={mergeClasses(s.row, card && s.card, card && "nx-lift", (open || selected) && s.rowOn, card && (open || selected) && s.cardOn)} onClick={onOpen}>
      {selectable && (
        <Checkbox
          className={card ? mergeClasses("archive-card-ck", s.cardCk, (selected || selecting) && s.cardCkOn) : undefined}
          checked={selected}
          onClick={(e) => {
            e.stopPropagation();
            e.preventDefault();
            onToggle(e.shiftKey);
          }}
        />
      )}
      <Thumb account={account} doc={doc} big={card} />
      <div className={s.rowMain}>
        <span className={mergeClasses(s.rowTitle, card && s.cardTitle)}>{doc.title || doc.fileName}</span>
        {meta && <span className={s.rowMeta}>{meta}</span>}
        <span className={s.tags}>
          {doc.state !== "ready" && <span className={s.auto}>{tl("wird gelesen")}</span>}
          {doc.dupOf ? (
            <Tooltip content={tl("Dieselbe Datei ist schon im Archiv")} relationship="label">
              <span className={s.dup}>
                <DocumentCopy16Regular />
                {tl("Duplikat")}
              </span>
            </Tooltip>
          ) : null}
          {automatic ? (
            <Tooltip content={tl("Automatisch zugeordnet, bitte prüfen")} relationship="label">
              <span className={s.auto}>
                <Sparkle12Filled />
                {tl("auto")}
              </span>
            </Tooltip>
          ) : null}
          {tags.map((l) => (
            <Chip key={l.id} label={l} />
          ))}
        </span>
      </div>
      <span className={s.rowDate}>{docDate(doc.created)}</span>
    </div>
  );
}

// ------------------------------------------------------------ document --

function DocPane({ id, api, labels, onOpen, onClose, onChanged, onNewLabel, onShare }: { id: number; api: ArchiveApi; labels: Label[]; onOpen: (id: number) => void; onClose: () => void; onChanged: () => void; onNewLabel: (k: Kind) => void; onShare: (d: Doc) => void }) {
  const s = useStyles();
  const notify = useNotify();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [edit, setEdit] = useState<Partial<Doc>>({});
  const [url, setUrl] = useState<string | null>(null);
  const [pdfData, setPdfData] = useState<ArrayBuffer | null>(null);
  const [showText, setShowText] = useState(false);
  const [saving, setSaving] = useState(false);
  useUpdateBusy("archive", Object.keys(edit).length > 0);

  const load = useCallback(() => api.doc(id).then((d) => (setDoc(d), setEdit({})), (e) => notify(tl("Öffnen fehlgeschlagen"), errorMessage(e), "error")), [api, id, notify]);
  useEffect(() => void load(), [load]);
  // PDFs are drawn with pdf.js (no server preview needed), pictures shown as they are.
  const isPdf = !!doc && (doc.contentType === "application/pdf" || doc.fileName.toLowerCase().endsWith(".pdf"));
  useEffect(() => {
    if (!doc || !isTauri || !(isPdf || (doc.preview && doc.contentType.startsWith("image/")))) return;
    let made: string | null = null;
    let alive = true;
    void api.fileBlob(doc.id).then(async (b) => {
      if (!alive) return;
      if (isPdf) setPdfData(await b.arrayBuffer());
      else {
        made = URL.createObjectURL(new Blob([b], { type: doc.contentType }));
        setUrl(made);
      }
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [api, doc?.id, doc?.preview, doc?.contentType, isPdf]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!doc)
    return (
      <div style={{ display: "contents" }} data-frame="">
        <Spinner style={{ marginTop: 60 }} />
      </div>
    );

  const write = doc.role !== "viewer" && !doc.deleted;
  const full = !!doc.inArchive && write;
  const cur = { ...doc, ...edit };
  const dirty = Object.keys(edit).length > 0;
  const of = (k: Kind) => labels.filter((l) => l.kind === k && l.ownerId === doc.ownerId);
  const inbox = labels.filter((l) => l.inbox).map((l) => l.id);
  const inInbox = doc.tags.some((t) => inbox.includes(t));
  const auto = autoOf(doc);
  const pdf = doc.contentType === "application/pdf" || doc.fileName.toLowerCase().endsWith(".pdf");
  const image = doc.contentType.startsWith("image/");

  const save = async (extra: Partial<Doc> = {}) => {
    setSaving(true);
    try {
      const c = { ...edit, ...extra };
      await api.save({ id: doc.id, title: c.title, created: c.created, note: c.note, asn: c.asn, correspondent: full ? c.correspondent : undefined, type: full ? c.type : undefined, tags: full ? c.tags : undefined });
      await load();
      onChanged();
      return true;
    } catch (e) {
      notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error");
      return false;
    } finally {
      setSaving(false);
    }
  };
  const done = async () => {
    if (await save({ tags: cur.tags.filter((t) => !inbox.includes(t)) })) notify(tl("Abgelegt"), cur.title, "success");
  };
  const act = async (f: () => Promise<unknown>, close = false) => {
    try {
      await f();
      onChanged();
      if (close) onClose();
      else await load();
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
  };
  const download = async () => {
    if (!isTauri) return;
    const target = await pickSaveFile(doc.fileName, { name: tl("Datei"), extensions: [doc.fileName.split(".").pop() || "*"] });
    if (target) await api.fileTo(doc.id, target).then(() => notify(tl("Gespeichert"), target, "success"), (e) => notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error"));
  };
  const how = (k: string) => auto.how?.[k];
  const autoText = [
    auto.correspondent ? [labels.find((l) => l.id === auto.correspondent)?.name, how("correspondent"), auto.score?.correspondent] : null,
    auto.type ? [labels.find((l) => l.id === auto.type)?.name, how("type"), auto.score?.type] : null,
    ...(auto.tags ?? []).map((t) => [labels.find((l) => l.id === t)?.name, how(`tag${t}`), auto.score?.[`tag${t}`]]),
  ]
    .filter((x): x is [string | undefined, string | undefined, number | undefined] => !!x && !!x[0])
    .map(([n, h, sc]) => `${n} (${h === "rule" ? tl("Regel") : h === "hint" ? tl("Startwörter") : tl("gelernt, {0} % ähnlich", sc ?? 0)})`)
    .join(", ");

  const labelPicker = (k: "correspondent" | "type") => (
    <Field label={KIND_ONE[k]()}>
      {full ? (
        <Dropdown
          value={labels.find((l) => l.id === cur[k])?.name ?? tl("Keiner")}
          selectedOptions={[String(cur[k] || 0)]}
          onOptionSelect={(_, d) => (d.optionValue === "new" ? onNewLabel(k) : setEdit({ ...edit, [k]: Number(d.optionValue) }))}
        >
          <Option value="0">{tl("Keiner")}</Option>
          {of(k).map((l) => (
            <Option key={l.id} value={String(l.id)}>
              {l.name}
            </Option>
          ))}
          <Option value="new">{tl("Neu…")}</Option>
        </Dropdown>
      ) : (
        <Text>{(k === "correspondent" ? doc.names?.correspondent?.name : doc.names?.type?.name) ?? "–"}</Text>
      )}
    </Field>
  );

  const tagLabels = cur.tags.map((t) => labels.find((l) => l.id === t) ?? doc.names?.tags.find((x) => x.id === t)).filter((l): l is Label => !!l);

  return (
    <div style={{ display: "contents" }} data-frame={doc.id}>
      <div className={s.docHead}>
        <Input
          appearance="filled-lighter"
          style={{ flex: 1, minWidth: 0, fontWeight: 600 }}
          value={cur.title}
          readOnly={!write}
          onChange={(_, d) => setEdit({ ...edit, title: d.value })}
          onKeyDown={(e) => e.key === "Enter" && dirty && void save()}
        />
        <Tooltip content={tl("Herunterladen")} relationship="label">
          <Button appearance="subtle" icon={<ArrowDownload20Regular />} onClick={() => void download()} />
        </Tooltip>
        {doc.canShare && !doc.deleted && (
          <Tooltip content={tl("Teilen")} relationship="label">
            <Button appearance="subtle" icon={<Share20Regular />} onClick={() => onShare(doc)} />
          </Tooltip>
        )}
        {write && full && (
          <Tooltip content={tl("Neu zuordnen")} relationship="label">
            <Button appearance="subtle" icon={<Sparkle12Filled />} onClick={() => void act(() => api.reassign(doc.id)).then(() => notify(tl("Neu zugeordnet"), undefined, "success"))} />
          </Tooltip>
        )}
        {doc.deleted ? (
          <>
            <Tooltip content={tl("Wiederherstellen")} relationship="label">
              <Button appearance="subtle" icon={<ArrowUndo20Regular />} onClick={() => void act(() => api.restore(doc.id), true)} />
            </Tooltip>
            <Tooltip content={tl("Endgültig löschen")} relationship="label">
              <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => void askUser(tl("Endgültig löschen?")).then((yes) => (yes ? act(() => api.purge(doc.id), true) : undefined))} />
            </Tooltip>
          </>
        ) : (
          full && (
            <Tooltip content={tl("Löschen")} relationship="label">
              <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => void act(() => api.remove(doc.id), true)} />
            </Tooltip>
          )
        )}
        <Tooltip content={tl("Schließen")} relationship="label">
          <Button appearance="subtle" icon={<Dismiss20Regular />} onClick={onClose} />
        </Tooltip>
      </div>
      <div className={s.docBody}>
        <div className={s.preview}>
          {pdfData && pdf ? (
            <PdfPages data={pdfData} />
          ) : url && image ? (
            <img className={s.previewImg} src={url} alt="" />
          ) : doc.content ? (
            <pre className={s.pre}>{doc.content}</pre>
          ) : (
            <Text className={s.muted}>{doc.state === "ready" ? tl("Keine Vorschau für diese Datei.") : tl("wird gelesen")}</Text>
          )}
        </div>
        <div className={s.fields}>
          {doc.dupOf ? (
            <div className={s.dupNote} data-surface="bar">
              <DocumentCopy20Regular />
              <Text style={{ flex: 1, minWidth: 160 }}>{tl("Diese Datei ist schon im Archiv. Sie können diese Kopie löschen.")}</Text>
              <Button size="small" onClick={() => onOpen(doc.dupOf!)}>
                {tl("Original öffnen")}
              </Button>
              {write && !doc.deleted && (
                <Button size="small" icon={<Delete20Regular />} onClick={() => void act(() => api.remove(doc.id), true)}>
                  {tl("Löschen")}
                </Button>
              )}
            </div>
          ) : null}
          {inInbox && full && (
            <div className={s.inbox} data-surface="bar">
              <MailInbox20Regular />
              <Text style={{ flex: 1 }}>{tl("Im Posteingang: Zuordnung prüfen und bestätigen.")}</Text>
              <Button appearance="primary" icon={<Checkmark20Regular />} disabled={saving} onClick={() => void done()}>
                {tl("Erledigt")}
              </Button>
            </div>
          )}
          {inInbox && autoText && (
            <div className={s.autoLine} data-surface="bar">
              <Sparkle12Filled style={{ marginTop: 2, color: tokens.colorPaletteMarigoldForeground2 }} />
              <span>
                {tl("Automatisch zugeordnet:")} {autoText}
              </span>
            </div>
          )}
          {labelPicker("correspondent")}
          {labelPicker("type")}
          <Field label={tl("Tags")}>
            <div className={s.tags} data-list="tags" data-moves="grid">
              {tagLabels.map((l) => (
                <Chip key={l.id} label={l} onRemove={full ? () => setEdit({ ...edit, tags: cur.tags.filter((t) => t !== l.id) }) : undefined} />
              ))}
              {full && (
                <Dropdown
                  size="small"
                  placeholder={tl("Tag hinzufügen")}
                  value=""
                  selectedOptions={[]}
                  style={{ minWidth: 150 }}
                  onOptionSelect={(_, d) => (d.optionValue === "new" ? onNewLabel("tag") : setEdit({ ...edit, tags: [...cur.tags, Number(d.optionValue)] }))}
                >
                  {of("tag")
                    .filter((l) => !cur.tags.includes(l.id))
                    .map((l) => (
                      <Option key={l.id} value={String(l.id)} text={l.name}>
                        <span className={s.dot} style={{ backgroundColor: l.color || "#5f6673", marginRight: 6 }} />
                        {l.name}
                      </Option>
                    ))}
                  <Option value="new">{tl("Neu…")}</Option>
                </Dropdown>
              )}
            </div>
          </Field>
          <div className={s.two}>
            <Field label={tl("Datum des Dokuments")}>
              <Input type="date" value={cur.created} readOnly={!write} onChange={(_, d) => setEdit({ ...edit, created: d.value })} />
            </Field>
            <Field label={tl("Archivnummer")}>
              <div style={{ display: "flex", gap: 4 }}>
                <Input
                  type="number"
                  style={{ flex: 1, minWidth: 0 }}
                  value={cur.asn ? String(cur.asn) : ""}
                  readOnly={!full}
                  onChange={(_, d) => setEdit({ ...edit, asn: Number(d.value) || 0 })}
                />
                {full && (
                  <Tooltip content={tl("Nächste freie Nummer")} relationship="label">
                    <Button icon={<Add16Regular />} onClick={() => void api.nextAsn(doc.ownerId).then((r) => setEdit({ ...edit, asn: r.asn }))} />
                  </Tooltip>
                )}
              </div>
            </Field>
          </div>
          <Field label={tl("Notiz")}>
            <Textarea value={cur.note} readOnly={!write} resize="vertical" onChange={(_, d) => setEdit({ ...edit, note: d.value })} />
          </Field>
          {dirty && (
            <div data-surface="bar" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button onClick={() => setEdit({})}>{tl("Verwerfen")}</Button>
              <Button appearance="primary" disabled={saving} onClick={() => void save()}>
                {tl("Speichern")}
              </Button>
            </div>
          )}
          <div className={s.info}>
            <span>{tl("Datei")}</span>
            <span>
              {doc.fileName} · {formatSize(doc.size)}
            </span>
            <span>{tl("Hinzugefügt")}</span>
            <span>
              {stamp(doc.added)}
              {doc.addedByName ? ` · ${doc.addedByName}` : ""}
            </span>
            <span>{tl("Herkunft")}</span>
            <span>{doc.source === "files" ? tl("Dateien") : doc.source === "mail" ? tl("E-Mail") : tl("Hochgeladen")}</span>
          </div>
          {doc.content !== undefined && (
            <div>
              <Button appearance="transparent" icon={<Info16Regular />} onClick={() => setShowText(!showText)}>
                {tl("Text")}
              </Button>
              {showText && <pre className={s.pre} data-surface="bar" style={{ maxHeight: 320, borderRadius: 8, backgroundColor: tokens.colorNeutralBackground3 }}>{doc.content || tl("In dieser Datei wurde kein Text gefunden.")}</pre>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- dialogs --

/** Asks for one date (for many documents); null when cancelled. */
function DateDialog({ onClose }: { onClose: (v: string | null) => void }) {
  const [v, setV] = useState("");
  return (
    <Shell
      title={tl("Datum setzen")}
      onClose={() => onClose(null)}
      actions={
        <Button appearance="primary" onClick={() => onClose(v)}>
          {tl("Speichern")}
        </Button>
      }
    >
      <Field label={tl("Datum des Dokuments")} hint={tl("Leer lassen, um das Datum zu entfernen.")}>
        <Input type="date" value={v} onChange={(_, d) => setV(d.value)} />
      </Field>
    </Shell>
  );
}

function Shell({ title, onClose, children, actions, wide }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode; wide?: boolean }) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: wide ? 640 : 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent data-list="rows" style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>
            {children}
          </DialogContent>
          <DialogActions>
            {actions}
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function LabelsDialog({ api, archive, labels, onEdit, onChanged, onClose }: { api: ArchiveApi; archive: number; labels: Label[]; onEdit: (l: Partial<Label> & { kind: Kind }) => void; onChanged: (labels?: Label[]) => void; onClose: () => void }) {
  const s = useStyles();
  const notify = useNotify();
  const addDefaults = async () => {
    try {
      const r = await api.defaults(archive);
      onChanged(r.labels);
      notify(tl("{0} hinzugefügt", r.added), undefined, "success");
    } catch (e) {
      notify(tl("Das hat nicht geklappt"), errorMessage(e), "error");
    }
  };
  return (
    <Shell
      wide
      title={tl("Korrespondenten, Typen und Tags")}
      onClose={onClose}
      actions={
        <Button icon={<Add16Regular />} style={{ whiteSpace: "nowrap" }} onClick={() => void addDefaults()}>
          {tl("Übliche Typen und Tags hinzufügen")}
        </Button>
      }
    >
      <Text className={s.muted}>{tl("Was auf „Auto“ steht, lernt das Archiv aus Ihren Dokumenten: Sind ein paar abgelegt, bekommen neue es von selbst.")}</Text>
      {(["correspondent", "type", "tag"] as Kind[]).map((k) => (
        <div key={k}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 8 }}>
            <Text weight="semibold">{KIND_TITLE[k]()}</Text>
            <Button size="small" appearance="subtle" icon={<Add16Regular />} onClick={() => onEdit({ kind: k })}>
              {tl("Neu")}
            </Button>
          </div>
          {labels.filter((l) => l.kind === k).length === 0 && <Text className={s.muted}>{tl("Noch keine")}</Text>}
          {labels
            .filter((l) => l.kind === k)
            .map((l) => (
              <div key={l.id} data-row={l.id} className={s.labelRow}>
                {k === "tag" && <span className={s.dot} style={{ backgroundColor: l.color || "#5f6673" }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div>
                    {l.name}
                    {l.inbox && <span className={s.muted}> · {tl("Posteingang")}</span>}
                  </div>
                  <Text size={200} className={s.muted}>
                    {ALGO_NAME[l.algorithm]()}
                    {l.match && l.algorithm !== "none" ? `: ${l.match}` : ""} · {l.docs === 1 ? tl("1 Dokument") : tl("{0} Dokumente", l.docs)}
                  </Text>
                </div>
                <Button size="small" appearance="subtle" icon={<Edit16Regular />} aria-label={tl("Bearbeiten")} onClick={() => onEdit(l)} />
              </div>
            ))}
        </div>
      ))}
    </Shell>
  );
}

function LabelDialog({ api, archive, label, onDelete, onClose }: { api: ArchiveApi; archive: number; label: Partial<Label> & { kind: Kind }; onDelete?: () => void; onClose: (saved: boolean) => void }) {
  const s = useStyles();
  const notify = useNotify();
  const [name, setName] = useState(label.name ?? "");
  const [color, setColor] = useState(label.color || TAG_COLORS[0]);
  const [algorithm, setAlgorithm] = useState<Algorithm>(label.algorithm ?? "auto");
  const [match, setMatch] = useState(label.match ?? "");
  const [insensitive, setInsensitive] = useState(label.insensitive ?? true);
  const [inbox, setInbox] = useState(label.inbox ?? false);
  const save = async () => {
    try {
      await api.saveLabel({ archive, id: label.id ?? 0, kind: label.kind, name, color: label.kind === "tag" ? color : "", match, algorithm, insensitive, inbox });
      onClose(true);
    } catch (e) {
      notify(tl("Speichern fehlgeschlagen"), errorMessage(e), "error");
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(false)}>
      <DialogSurface style={{ maxWidth: 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>
            {label.id ? tl("Bearbeiten") : tl("Neu")} · {KIND_ONE[label.kind]()}
          </DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field label={tl("Name")}>
              <Input value={name} autoFocus maxLength={120} onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void save()} />
            </Field>
            {label.kind === "tag" && (
              <>
                <Field label={tl("Farbe")}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {TAG_COLORS.map((c) => (
                      <button key={c} className={mergeClasses(s.swatch, "nx-press", c === color && s.swatchOn)} style={{ backgroundColor: c }} aria-label={c} onClick={() => setColor(c)} />
                    ))}
                  </div>
                </Field>
                <Switch checked={inbox} onChange={(_, d) => setInbox(d.checked)} label={tl("Posteingangs-Tag: neue Dokumente bekommen ihn, bis sie geprüft sind")} />
              </>
            )}
            <Field label={tl("Automatisch zuordnen")} hint={ALGO_HINT[algorithm]()}>
              <Dropdown value={ALGO_NAME[algorithm]()} selectedOptions={[algorithm]} onOptionSelect={(_, d) => setAlgorithm(d.optionValue as Algorithm)}>
                {ALGORITHMS.map((a) => (
                  <Option key={a} value={a}>
                    {ALGO_NAME[a]()}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            {algorithm !== "none" && (
              <div data-surface="bar" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <Field label={algorithm === "auto" ? tl("Startwörter") : tl("Wörter oder Muster")}>
                  <Input value={match} maxLength={1000} onChange={(_, d) => setMatch(d.value)} />
                </Field>
                <Checkbox checked={insensitive} onChange={(_, d) => setInsensitive(!!d.checked)} label={tl("Groß- und Kleinschreibung ignorieren")} />
              </div>
            )}
          </DialogContent>
          <DialogActions>
            {onDelete && (
              <Button icon={<Delete20Regular />} onClick={onDelete} style={{ marginRight: "auto" }}>
                {tl("Löschen")}
              </Button>
            )}
            <Button onClick={() => onClose(false)}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!name.trim()} onClick={() => void save()}>
              {tl("Speichern")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function LearningDialog({ api, archive, canWrite, ocr, onClose }: { api: ArchiveApi; archive: number; canWrite: boolean; ocr: boolean; onClose: () => void }) {
  const s = useStyles();
  const [l, setL] = useState<Learning | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.learning(archive).then(setL, () => setL(null)), [api, archive]);
  const reviewed = l ? l.hits + l.misses : 0;
  const pct = (g: { accuracy: number | null } | null) => (g && g.accuracy !== null ? `${g.accuracy} %` : "–");
  const row = (label: string, g: Learning["tags"]) => (
    <div className={s.learnRow}>
      <span>{label}</span>
      <span>{g ? tl("{0} Einträge", g.labels) : "–"}</span>
      <span>{pct(g)}</span>
    </div>
  );
  return (
    <Shell
      title={tl("Was das Archiv gelernt hat")}
      onClose={onClose}
      actions={
        canWrite && (
          <Button
            icon={<BrainCircuit20Regular />}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setL(await api.learn(archive).catch(() => l));
              setBusy(false);
            }}
          >
            {tl("Jetzt lernen")}
          </Button>
        )
      }
    >
      <Text className={s.muted}>{tl("Jedes Dokument, das Sie aus dem Posteingang nehmen, bringt dem Archiv etwas bei. Was auf „Auto“ steht, ordnet es neuen Dokumenten dann selbst zu.")}</Text>
      <div style={{ display: "contents" }} data-frame={l ? "learned" : ""} data-step={30}>
        {!l ? (
          <Spinner />
        ) : (
          <>
            <div className={s.stats}>
              <div className={s.stat}>
                <span className={s.statNum}>{plural(l.docs)}</span>
                <Text size={200} className={s.muted}>
                  {tl("Dokumente gelernt")}
                </Text>
              </div>
              <div className={s.stat}>
                <span className={s.statNum}>{reviewed ? `${Math.round((100 * l.hits) / reviewed)} %` : "–"}</span>
                <Text size={200} className={s.muted}>
                  {tl("der automatischen Zuordnungen behalten ({0} geprüft)", reviewed)}
                </Text>
              </div>
              <div className={s.stat}>
                <span className={s.statNum}>{plural(l.pending)}</span>
                <Text size={200} className={s.muted}>
                  {tl("warten aufs Lesen")}
                </Text>
              </div>
            </div>
            {l.active ? (
              <div>
                <div className={s.learnRow} style={{ borderTop: "none" }}>
                  <span />
                  <Text size={200} className={s.muted}>
                    {tl("gelernt")}
                  </Text>
                  <Text size={200} className={s.muted}>
                    {tl("Trefferquote")}
                  </Text>
                </div>
                {row(tl("Korrespondenten"), l.correspondent)}
                {row(tl("Dokumenttypen"), l.type)}
                {row(tl("Tags"), l.tags)}
              </div>
            ) : (
              <Text>{tl("Es ordnet von selbst zu, sobald {0} Dokumente geprüft sind (bisher {1}).", l.minDocs, l.docs)}</Text>
            )}
            <Text className={s.muted}>{l.trained ? tl("Zuletzt gelernt am {0}", stamp(l.trained)) : tl("Noch nichts gelernt.")}</Text>
            {!ocr && <Text className={s.muted}>{tl("Dieser Server kann keine Scans lesen (kein OCR installiert). Scans werden ohne Text abgelegt; der Administrator kann Tesseract installieren.")}</Text>}
          </>
        )}
      </div>
    </Shell>
  );
}

function ShareDialog({ api, accountKey, doc, title, onClose }: { api: ArchiveApi; accountKey: string; doc: number; title: string; onClose: () => void }) {
  const s = useStyles();
  const notify = useNotify();
  const [shares, setShares] = useState<Share[] | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "editor">("viewer");
  useEffect(() => void api.shares(doc).then((r) => setShares(r.shares), () => setShares([])), [api, doc]);
  const editorName = doc ? tl("Darf bearbeiten") : tl("Darf ablegen");
  const roleName = (r: "viewer" | "editor") => (r === "viewer" ? tl("Darf lesen") : editorName);
  const add = async (who = email, r = role) => {
    try {
      setShares((await api.share(doc, who.trim(), r)).shares);
      setEmail("");
    } catch (e) {
      notify(tl("Teilen fehlgeschlagen"), errorMessage(e), "error");
    }
  };
  return (
    <Shell title={`${tl("Teilen")} · ${title}`} onClose={onClose}>
      <Text className={s.muted}>
        {doc
          ? tl("Wer das Dokument bekommt, kann es öffnen; Bearbeiter können auch Titel, Datum und Notiz ändern.")
          : tl("Wer das Archiv bekommt, sieht alle Dokumente darin. Wer ablegen darf, kann auch Dokumente hinzufügen, zuordnen und löschen.")}
      </Text>
      {shares === null ? (
        <Spinner />
      ) : shares.length === 0 ? (
        <Text className={s.muted}>{tl("Noch mit niemandem geteilt")}</Text>
      ) : (
        shares.map((sh) => (
          <div key={sh.userId} data-row={sh.userId} className={s.labelRow}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>{sh.name || sh.email}</div>
              <Text size={200} className={s.muted}>
                {sh.email}
              </Text>
            </div>
            <Dropdown style={{ minWidth: 140 }} value={roleName(sh.role)} selectedOptions={[sh.role]} onOptionSelect={(_, d) => void add(sh.email, d.optionValue as "viewer" | "editor")}>
              <Option value="viewer">{tl("Darf lesen")}</Option>
              <Option value="editor">{editorName}</Option>
            </Dropdown>
            <Button
              appearance="subtle"
              icon={<Dismiss20Regular />}
              aria-label={tl("Entfernen")}
              onClick={() => void api.unshare(doc, sh.userId).then((r) => setShares(r.shares), (e) => notify(tl("Das hat nicht geklappt"), errorMessage(e), "error"))}
            />
          </div>
        ))
      )}
      <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
        <RecipientInput
          single
          autoFocus
          appearance="outline"
          style={{ flex: 1 }}
          value={email}
          onChange={setEmail}
          suggest={(q) => suggestOnduraPeople(accountKey, q)}
          placeholder={tl("Name oder E-Mail-Adresse")}
          onEnter={() => email.trim() && void add()}
        />
        <Dropdown style={{ minWidth: 140 }} value={roleName(role)} selectedOptions={[role]} onOptionSelect={(_, d) => setRole(d.optionValue as "viewer" | "editor")}>
          <Option value="viewer">{tl("Darf lesen")}</Option>
          <Option value="editor">{editorName}</Option>
        </Dropdown>
        <Button appearance="primary" disabled={!email.trim()} onClick={() => void add()}>
          {tl("Hinzufügen")}
        </Button>
      </div>
    </Shell>
  );
}
