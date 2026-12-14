// Ondura Drive: keeps a folder of the computer (and, if wanted, Desktop,
// Documents and Pictures) in sync with the personal drive of the Ondura
// account. The syncing is done by the Ondura Drive process
// (src-tauri/src/drive_sync.rs), which keeps running in the tray; this
// window shows its status and settings. On Windows it is the panel above the
// tray icon (`__ONDURA_PANEL__`).

import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Link,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
  Switch,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Alert20Regular,
  ArrowSwap16Regular,
  ArrowSync20Regular,
  CheckmarkCircle16Filled,
  ChevronDown20Regular,
  ChevronUp20Regular,
  CloudArrowDown16Regular,
  CloudArrowUp16Regular,
  CloudArrowUp20Regular,
  CloudCheckmark48Regular,
  Code24Regular,
  Delete16Regular,
  Delete20Regular,
  Delete24Regular,
  Desktop20Regular,
  Dismiss16Regular,
  Document24Regular,
  DocumentMultiple20Regular,
  DocumentPdf24Regular,
  DocumentTable24Regular,
  DocumentText24Regular,
  ErrorCircle16Filled,
  Folder24Regular,
  FolderLink20Regular,
  FolderOpen20Regular,
  FolderOpen24Regular,
  FolderSync20Regular,
  FolderZip24Regular,
  Globe20Regular,
  Globe24Regular,
  Home20Regular,
  Image20Regular,
  MusicNote220Regular,
  Video20Regular,
  Image24Regular,
  Info20Regular,
  Library20Regular,
  MusicNote224Regular,
  Pause20Regular,
  PauseCircle16Regular,
  Person20Regular,
  Play20Regular,
  PlugDisconnected20Regular,
  Power20Regular,
  Rocket20Regular,
  Settings20Regular,
  Share20Regular,
  SlideText24Regular,
  Video24Regular,
  Warning16Regular,
  Wifi120Regular,
} from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { splashDone } from "../../shell/splash";
import { CloudSignInDialog } from "../../shell/cloud";
import { DRIVE_TOOL, DriveTool } from "./DriveVersions";
import { errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraAccounts, type OnduraAccount } from "../../lib/ondura";
import { formatSize } from "../../lib/cloud";

export interface DriveConfig {
  account: string | null;
  root: string | null;
  desktop: boolean;
  documents: boolean;
  pictures: boolean;
  /** Music and Videos: off by default. */
  music?: boolean;
  videos?: boolean;
  paused: boolean;
  /** Paused for a while: resumes then (Unix time). */
  pausedUntil?: number | null;
  autostart: boolean;
  /** Names of the profile folders in the drive, by id. */
  names: Record<string, string>;
  /** Files On-Demand (Windows). */
  onDemand: boolean;
  /** Folders at the top of the drive kept online only. */
  excluded: string[];
  /** Pause on a metered connection (Windows). */
  pauseMetered: boolean;
  /** The account's notices as system notifications. */
  notices?: boolean;
  /** Site libraries synced too ("Sync" in Ondura Sites). */
  libraries: { drive: number; name: string }[];
  /** Shared folders added to the Ondura folder. */
  shortcuts: { drive: number; folder: number; name: string }[];
}

export interface DriveActivity {
  path: string;
  kind: "upload" | "download" | "delete-local" | "delete-remote" | "conflict" | "skipped" | "error";
  at: number;
  /** Size of the file transferred (uploads, downloads, conflicts). */
  size?: number | null;
}

/** What the running pass still has to transfer. */
export interface DrivePending {
  upFiles: number;
  upBytes: number;
  downFiles: number;
  downBytes: number;
}

export interface DriveStatus {
  /** `checking`: a pass that has found nothing to do (yet) – up to date. */
  state: "off" | "idle" | "checking" | "syncing" | "paused" | "error";
  lastSync: number | null;
  error: string | null;
  activity: DriveActivity[];
  folders: [string, string][];
  files: number;
  used?: number | null;
  quota?: number | null;
  /** Files deleted here in bulk, waiting for a decision. */
  pendingDeletes?: number | null;
  /** Paused because the connection is metered. */
  metered?: boolean;
  /** Files the last pass couldn't sync: `[local path, why]`. */
  problems?: [string, string][];
  /** Left to upload and download in the running pass. */
  pending?: DrivePending | null;
}

export interface DriveInfo {
  config: DriveConfig;
  status: DriveStatus;
  defaultRoot: string;
  autostartSupported: boolean;
  /** Files On-Demand are available (Windows). */
  onDemandSupported: boolean;
  /** Metered connections are recognised (Windows). */
  meteredSupported: boolean;
  /** `[id, name in the drive, local path]` */
  profile: [string, string, string][];
  /** `[drive, folder name, local path]` of the synced site libraries. */
  libraries: [number, string, string][];
  /** `[folder, name, local path]` of the shortcuts to shared folders. */
  shortcuts: [number, string, string][];
}

type ProfileId = "desktop" | "documents" | "pictures" | "music" | "videos";

const PANEL = !!(window as { __ONDURA_PANEL__?: boolean }).__ONDURA_PANEL__ || new URLSearchParams(location.search).has("panel");

// Browser preview: a drive that syncs nothing.
let demo: DriveInfo = {
  config: {
    account: null,
    root: null,
    desktop: false,
    documents: true,
    pictures: false,
    music: false,
    videos: false,
    paused: false,
    autostart: true,
    names: {},
    onDemand: true,
    excluded: [],
    libraries: [{ drive: 2, name: "Team - Dokumente" }],
    shortcuts: [],
    pauseMetered: true,
  },
  status: {
    state: "idle",
    lastSync: Math.floor(Date.now() / 1000) - 40,
    error: null,
    files: 128,
    used: 1_850_000_000,
    problems: [["C:\\Users\\Niklas\\OnduraDrive\\Projekte\\Angebot.docx", "Jemand anderes hat die Datei ausgecheckt."]],
    quota: 10_000_000_000,
    folders: [],
    activity: [
      {
        path: "Projekte/Angebot Müller.docx",
        kind: "upload",
        at: Math.floor(Date.now() / 1000) - 60,
        size: 245_760,
      },
      {
        path: "Rechnungen/2026-11.pdf",
        kind: "download",
        at: Math.floor(Date.now() / 1000) - 600,
        size: 1_310_720,
      },
      {
        path: "Notizen alt.txt",
        kind: "delete-remote",
        at: Math.floor(Date.now() / 1000) - 3600,
      },
    ],
  },
  defaultRoot: "C:\\Users\\Niklas\\OnduraDrive",
  autostartSupported: true,
  onDemandSupported: true,
  meteredSupported: true,
  profile: [
    ["desktop", "Desktop", "C:\\Users\\Niklas\\Desktop"],
    ["documents", "Dokumente", "C:\\Users\\Niklas\\Documents"],
    ["pictures", "Bilder", "C:\\Users\\Niklas\\Pictures"],
    ["music", "Musik", "C:\\Users\\Niklas\\Music"],
    ["videos", "Videos", "C:\\Users\\Niklas\\Videos"],
  ],
  libraries: [[2, "Team - Dokumente", "C:\\Users\\Niklas\\Ondura Sites\\Team - Dokumente"]],
  shortcuts: [],
};

const driveInfo = (): Promise<DriveInfo> => (isTauri ? invoke<DriveInfo>("drive_info") : Promise.resolve(structuredClone(demo)));
async function configure(config: DriveConfig) {
  if (isTauri) await invoke("drive_configure", { config });
  else
    demo = {
      ...demo,
      config,
      libraries: demo.libraries.filter(([d]) => config.libraries.some((l) => l.drive === d)),
    };
}
const syncNow = () => (isTauri ? invoke("drive_sync_now") : Promise.resolve());
const openFolder = (path?: string) => (isTauri ? invoke("drive_open", { path: path ?? null }) : Promise.resolve());
const openOnline = () => (isTauri ? invoke("drive_open_online") : Promise.resolve());
const driveFolders = (): Promise<string[]> => (isTauri ? invoke<string[]>("drive_folders") : Promise.resolve(["Desktop", "Dokumente", "Bilder", "Projekte", "Rechnungen", "Urlaub 2026"]));
const quit = () => (isTauri ? invoke("drive_quit") : Promise.resolve());

async function chooseFolder(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({
    directory: true,
    multiple: false,
    title: tl("Speicherort des Ondura-Ordners"),
  });
  return typeof r === "string" ? r : null;
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    background: tokens.colorNeutralBackground2,
  },
  panel: {
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    boxSizing: "border-box",
  },
  // Panel above the tray icon.
  pHead: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "12px 8px 12px 14px",
    background: tokens.colorNeutralBackground1,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  pTitle: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  status: {
    display: "flex",
    alignItems: "center",
    gap: "5px",
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    minWidth: 0,
  },
  statusIcon: { flexShrink: 0, fontSize: "16px" },
  pBody: {
    flex: 1,
    overflowY: "auto",
    padding: "8px 6px",
    display: "flex",
    flexDirection: "column",
  },
  pFoot: {
    display: "flex",
    padding: "6px",
    gap: "2px",
    background: tokens.colorNeutralBackground1,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  footBtn: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "4px",
    padding: "8px 2px",
    border: "none",
    background: "transparent",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase200,
    fontFamily: "inherit",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
    ":active": { background: tokens.colorNeutralBackground1Pressed },
  },
  footIcon: { fontSize: "24px", color: tokens.colorBrandForeground1 },
  section: {
    padding: "8px 10px 4px",
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
  },
  // Activity: one file per row.
  item: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "8px 10px",
    borderRadius: tokens.borderRadiusMedium,
    ":hover .reveal": { opacity: 1 },
  },
  itemLink: {
    cursor: "pointer",
    ":hover": { background: tokens.colorNeutralBackground2Hover },
  },
  thumb: {
    position: "relative",
    width: "36px",
    height: "36px",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.borderRadiusMedium,
    background: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2,
  },
  thumbIcon: { fontSize: "24px" },
  badge: {
    position: "absolute",
    right: "-4px",
    bottom: "-4px",
    width: "16px",
    height: "16px",
    borderRadius: "50%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow2,
    fontSize: "12px",
  },
  itemText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    lineHeight: "18px",
  },
  reveal: { opacity: 0, ":focus-visible": { opacity: 1 } },
  emptyState: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: "24px",
    textAlign: "center",
  },
  // Settings: navigation on the left, pages of rows on the right.
  settings: { flex: 1, display: "flex", minHeight: 0 },
  nav: {
    width: "250px",
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "16px 10px",
    boxSizing: "border-box",
    "@media (max-width: 640px)": { width: "190px" },
  },
  navItem: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "9px 12px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    textAlign: "left",
    cursor: "pointer",
    ":hover": { background: tokens.colorSubtleBackgroundHover },
  },
  navActive: {
    background: tokens.colorSubtleBackgroundSelected,
    fontWeight: tokens.fontWeightSemibold,
    "::before": {
      content: '""',
      position: "absolute",
      left: 0,
      top: "10px",
      bottom: "10px",
      width: "3px",
      borderRadius: "2px",
      background: tokens.colorBrandBackground,
    },
  },
  navIcon: { fontSize: "20px", flexShrink: 0 },
  navStorage: {
    marginTop: "auto",
    padding: "12px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  page: {
    flex: 1,
    overflowY: "auto",
    padding: "20px 28px 28px 12px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    minWidth: 0,
  },
  pageTitle: {
    fontSize: tokens.fontSizeBase600,
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: tokens.lineHeightBase600,
    marginBottom: "12px",
  },
  groupTitle: { fontWeight: tokens.fontWeightSemibold, margin: "18px 0 6px" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "16px",
    padding: "14px 16px",
    minHeight: "40px",
    background: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke3}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  rowSub: { paddingLeft: "52px" },
  rowButton: {
    cursor: "pointer",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  rowIcon: {
    fontSize: "22px",
    flexShrink: 0,
    color: tokens.colorNeutralForeground2,
    display: "flex",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  rowControl: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "8px",
  },
  backupTile: {
    flex: 1,
    minWidth: "120px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "6px",
    padding: "16px 8px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    textAlign: "center",
  },
  // Shared by the setup and the dialogs.
  card: {
    background: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow4,
    padding: "16px 18px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  flat: { boxShadow: "none", padding: "4px 0", background: "transparent" },
  body: {
    flex: 1,
    overflowY: "auto",
    padding: "16px 18px 24px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  hero: { display: "flex", alignItems: "center", gap: "14px" },
  heroText: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  ok: { color: tokens.colorPaletteGreenForeground1 },
  busy: { color: tokens.colorBrandForeground1 },
  bad: { color: tokens.colorPaletteRedForeground1 },
  muted: { color: tokens.colorNeutralForeground3 },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap" },
  heading: {
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase400,
  },
  folder: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "6px 0",
  },
  folderIcon: {
    fontSize: "20px",
    color: tokens.colorBrandForeground1,
    flexShrink: 0,
  },
  folderText: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  path: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ellipsis: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  empty: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "14px",
    padding: "24px",
    textAlign: "center",
  },
  setup: { display: "flex", flexDirection: "column", gap: "6px" },
});

function ago(at: number | null): string {
  if (!at) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (s < 60) return tl("gerade eben");
  if (s < 3600) return tl("vor {0} Min.", Math.floor(s / 60));
  if (s < 7200) return tl("vor 1 Stunde");
  if (s < 86400) return tl("vor {0} Stunden", Math.floor(s / 3600));
  const d = new Date(at * 1000);
  return d.toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" });
}

/** Folder of an activity, as shown under the file name. */
const folderName = (path: string) => {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : tl("Ondura Drive");
};

const ACTIVITY: Record<DriveActivity["kind"], (folder: string) => string> = {
  upload: (f) => tl("Hochgeladen in {0}", f),
  download: (f) => tl("Heruntergeladen in {0}", f),
  "delete-local": (f) => tl("Online gelöscht, entfernt aus {0}", f),
  "delete-remote": (f) => tl("Gelöscht aus {0}", f),
  conflict: () => tl("Auf beiden Seiten geändert – beide Fassungen behalten"),
  skipped: () => tl("Übersprungen (größer als 100 MB)"),
  error: () => tl("Konnte nicht synchronisiert werden"),
};

/** File type icon by extension, in the colours of the suite's apps. */
function fileIcon(name: string): [typeof Document24Regular, string] {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (["pdf"].includes(ext)) return [DocumentPdf24Regular, "#c4314b"];
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic", "tif", "tiff"].includes(ext)) return [Image24Regular, "#8764b8"];
  if (["mp4", "mov", "mkv", "avi", "webm"].includes(ext)) return [Video24Regular, "#ca5010"];
  if (["mp3", "wav", "flac", "ogg", "m4a"].includes(ext)) return [MusicNote224Regular, "#ca5010"];
  if (["zip", "7z", "rar", "gz", "tar"].includes(ext)) return [FolderZip24Regular, "#986f0b"];
  if (["xlsx", "xls", "ods", "csv", "osh"].includes(ext)) return [DocumentTable24Regular, "#107c41"];
  if (["pptx", "ppt", "odp", "osl"].includes(ext)) return [SlideText24Regular, "#c43e1c"];
  if (["docx", "doc", "odt", "rtf", "otx"].includes(ext)) return [DocumentText24Regular, "#185abd"];
  if (["txt", "md", "log"].includes(ext)) return [DocumentText24Regular, tokens.colorNeutralForeground2];
  if (["js", "ts", "tsx", "rs", "java", "py", "json", "html", "css", "xml", "sh"].includes(ext)) return [Code24Regular, tokens.colorNeutralForeground2];
  if (!ext) return [Folder24Regular, "#c19c00"];
  return [Document24Regular, tokens.colorNeutralForeground2];
}

function FileThumb({ name, kind }: { name: string; kind?: DriveActivity["kind"] }) {
  const s = useStyles();
  const [Icon, color] = fileIcon(name);
  const Badge =
    kind &&
    {
      upload: CloudArrowUp16Regular,
      download: CloudArrowDown16Regular,
      "delete-local": Delete16Regular,
      "delete-remote": Delete16Regular,
      conflict: ArrowSwap16Regular,
      skipped: Warning16Regular,
      error: Warning16Regular,
    }[kind];
  return (
    <span className={s.thumb}>
      <Icon className={s.thumbIcon} style={{ color }} />
      {Badge && (
        <span className={mergeClasses(s.badge, (kind === "error" || kind === "skipped") && s.bad)}>
          <Badge />
        </span>
      )}
    </span>
  );
}

const PROFILE_ICONS: Record<ProfileId, typeof Desktop20Regular> = {
  desktop: Desktop20Regular,
  documents: DocumentMultiple20Regular,
  pictures: Image20Regular,
  music: MusicNote220Regular,
  videos: Video20Regular,
};
const PROFILE_LABELS: Record<ProfileId, () => string> = {
  desktop: () => tl("Desktop"),
  documents: () => tl("Dokumente"),
  pictures: () => tl("Bilder"),
  music: () => tl("Musik"),
  videos: () => tl("Videos"),
};

/** The settings in a window of their own (opened from the panel), or `?settings` in the browser preview. */
const SETTINGS = DRIVE_TOOL?.kind === "settings" || new URLSearchParams(location.search).has("settings");

export function DriveApp() {
  return DRIVE_TOOL && DRIVE_TOOL.kind !== "settings" ? <DriveTool kind={DRIVE_TOOL.kind} path={DRIVE_TOOL.path} /> : <DriveMain />;
}

type Page = "overview" | "sync" | "account" | "notices" | "about";

function DriveMain() {
  const s = useStyles();
  const [accounts, setAccounts] = useState<OnduraAccount[] | undefined>(undefined);
  const [info, setInfo] = useState<DriveInfo | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>(SETTINGS ? "sync" : "overview");

  useEffect(() => {
    const load = () => void onduraAccounts().then(setAccounts);
    load();
    const onStorage = (e: StorageEvent) => e.key === "ondura.accounts.changed" && load();
    window.addEventListener("ondura-accounts-changed", load);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("ondura-accounts-changed", load);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  useEffect(() => {
    const load = () => void driveInfo().then(setInfo, (e) => setError(errorMessage(e)));
    load();
    // The settings window may have changed the configuration meanwhile.
    window.addEventListener("focus", load);
    let unlisten: (() => void) | undefined;
    if (isTauri) void import("@tauri-apps/api/event").then(({ listen }) => listen<DriveStatus>("drive-status", (e) => setInfo((i) => (i ? { ...i, status: e.payload } : i))).then((u) => (unlisten = u)));
    return () => {
      window.removeEventListener("focus", load);
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    if (accounts !== undefined && info) setTimeout(splashDone, 50);
  }, [accounts, info]);
  // "ago" texts stay current.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const massDelete = async (yes: boolean) => {
    try {
      if (isTauri) await invoke("drive_mass_delete", { delete: yes });
      setInfo((i) => (i ? { ...i, status: { ...i.status, pendingDeletes: null } } : i));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const save = async (config: DriveConfig) => {
    try {
      await configure(config);
      setInfo(await driveInfo());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const run = (p: Promise<unknown>) => void p.catch((e) => setError(errorMessage(e)));
  const openSettings = () => {
    if (!PANEL) setPage("sync");
    else if (isTauri) run(invoke("drive_open_settings"));
    else window.open(`${location.pathname}?settings`, "_blank");
  };

  const banners = (
    <>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!!info?.status.pendingDeletes && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            <MessageBarTitle>{tl("{0} Dateien gelöscht", info.status.pendingDeletes)}</MessageBarTitle>
            {tl("Sie haben auf diesem Computer viele Dateien gelöscht. Sollen sie auch im Ondura Drive gelöscht werden? Bis Sie entscheiden, bleiben sie dort.")}
          </MessageBarBody>
          <MessageBarActions>
            <Button size="small" onClick={() => void massDelete(false)}>
              {tl("Dateien wiederherstellen")}
            </Button>
            <Button size="small" appearance="primary" onClick={() => void massDelete(true)}>
              {tl("Löschen")}
            </Button>
          </MessageBarActions>
        </MessageBar>
      )}
    </>
  );

  const shell = (content: ReactNode) => (
    <div className={mergeClasses(s.root, PANEL && !SETTINGS && s.panel)}>
      {/* The settings window has no frame of its own either: the header carries the window buttons. */}
      {(!PANEL || SETTINGS) && <SuiteHeader appName={SETTINGS ? tl("Einstellungen") : tl("Drive")} logo="/drive.svg" />}
      {content}
    </div>
  );

  if (accounts === undefined || !info) return shell(null);
  const account = accounts.find((a) => a.key === info.config.account) ?? null;

  if (!accounts.length)
    return shell(
      <div className={s.empty}>
        <img src="/drive.svg" alt="" width={64} height={64} />
        <Text size={500} weight="semibold">
          {tl("Ondura Drive")}
        </Text>
        <Text style={{ maxWidth: 420 }}>{tl("Ihre Dateien auf dem Ondura Server – auf diesem Computer immer aktuell, auch ohne Verbindung. Melden Sie sich dazu mit Ihrem Ondura-Konto an.")}</Text>
        <Button appearance="primary" onClick={() => setSignIn(true)}>
          {tl("Mit Ondura-Konto anmelden")}
        </Button>
        <CloudSignInDialog open={signIn} initial="ondura" onClose={() => setSignIn(false)} onSignedIn={() => window.dispatchEvent(new Event("ondura-accounts-changed"))} />
      </div>,
    );

  if (!account)
    return shell(
      <div className={s.body}>
        {banners}
        <Setup info={info} accounts={accounts} onStart={save} />
      </div>,
    );

  const { config, status } = info;
  const pictures = info.profile.find(([id]) => id === "pictures");

  if (PANEL && !SETTINGS)
    return shell(
      <>
        <header className={s.pHead}>
          <Tooltip content={`${account.email} · ${account.server.replace(/^https?:\/\//, "")}`} relationship="description">
            <img src="/drive.svg" alt="" width={28} height={28} />
          </Tooltip>
          <div className={s.pTitle}>
            <Text weight="semibold" className={s.ellipsis}>
              {tl("Ondura Drive")}
            </Text>
            <StatusLine info={info} />
          </div>
          <Tooltip content={tl("Jetzt synchronisieren")} relationship="label">
            <Button appearance="subtle" icon={<ArrowSync20Regular />} disabled={config.paused || status.state === "syncing"} onClick={() => run(syncNow())} />
          </Tooltip>
          <GearMenu config={config} onSave={save} onSettings={openSettings} onError={setError} />
        </header>
        {banners}
        <div className={s.pBody}>
          <ProblemsList info={info} />
          <ActivityList info={info} />
        </div>
        <footer className={s.pFoot}>
          <button className={s.footBtn} onClick={() => run(openFolder())}>
            <FolderOpen24Regular className={s.footIcon} />
            {tl("Ordner öffnen")}
          </button>
          <button className={s.footBtn} onClick={() => run(openOnline())}>
            <Globe24Regular className={s.footIcon} />
            {tl("Online anzeigen")}
          </button>
          <button className={s.footBtn} onClick={() => run(openTrash())}>
            <Delete24Regular className={s.footIcon} />
            {tl("Papierkorb")}
          </button>
          {config.pictures && pictures && (
            <button className={s.footBtn} onClick={() => run(openFolder(pictures[2]))}>
              <Image24Regular className={s.footIcon} />
              {tl("Bilder anzeigen")}
            </button>
          )}
        </footer>
      </>,
    );

  const pages: [Page, typeof Settings20Regular, string][] = [
    ...(SETTINGS ? [] : ([["overview", Home20Regular, tl("Übersicht")]] as [Page, typeof Settings20Regular, string][])),
    ["sync", ArrowSync20Regular, tl("Synchronisieren und sichern")],
    ["account", Person20Regular, tl("Konto")],
    ["notices", Alert20Regular, tl("Benachrichtigungen")],
    ["about", Info20Regular, tl("Info")],
  ];
  const title = pages.find(([p]) => p === page)?.[2];
  return shell(
    <div className={s.settings}>
      <nav className={s.nav} aria-label={tl("Einstellungen")}>
        {pages.map(([p, Icon, label]) => (
          <button key={p} className={mergeClasses(s.navItem, page === p && s.navActive)} aria-current={page === p ? "page" : undefined} onClick={() => setPage(p)}>
            <Icon className={s.navIcon} />
            {label}
          </button>
        ))}
        {status.used != null && (
          <div className={s.navStorage}>
            <StorageBar used={status.used} quota={status.quota ?? 0} />
          </div>
        )}
      </nav>
      <main className={s.page}>
        {page !== "overview" && <h1 className={s.pageTitle}>{title}</h1>}
        {banners}
        {page === "overview" && <Overview info={info} account={account} onSave={save} onError={setError} />}
        {page === "sync" && <SyncPage info={info} onSave={save} />}
        {page === "account" && <AccountPage info={info} account={account} onSave={save} onError={setError} />}
        {page === "notices" && (
          <SettingRow icon={<Alert20Regular />} title={tl("Benachrichtigungen")} description={tl("Benachrichtigen, wenn etwas mit mir geteilt wird, ich erwähnt werde oder eine Aufgabe bekomme")}>
            <Switch checked={config.notices ?? true} aria-label={tl("Benachrichtigungen")} onChange={(_, d) => void save({ ...config, notices: d.checked })} />
          </SettingRow>
        )}
        {page === "about" && <AboutPage account={account} />}
      </main>
    </div>,
  );
}

const openTrash = () => (isTauri ? invoke("drive_open_trash") : Promise.resolve());

/** Pausing for a while: 2, 8 or 24 hours. */
const PAUSES: [number, () => string][] = [
  [2, () => tl("2 Stunden")],
  [8, () => tl("8 Stunden")],
  [24, () => tl("24 Stunden")],
];

/** The gear of the panel: settings, recycle bin, pausing, quitting. */
function GearMenu({ config, onSave, onSettings, onError }: { config: DriveConfig; onSave: (c: DriveConfig) => Promise<void>; onSettings: () => void; onError: (e: string) => void }) {
  return (
    <Menu positioning="below-end">
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={tl("Hilfe und Einstellungen")} relationship="label">
          <Button appearance="subtle" icon={<Settings20Regular />} />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem icon={<Settings20Regular />} onClick={onSettings}>
            {tl("Einstellungen")}
          </MenuItem>
          <MenuItem icon={<Delete20Regular />} onClick={() => void openTrash().catch((e) => onError(errorMessage(e)))}>
            {tl("Papierkorb")}
          </MenuItem>
          <MenuItem icon={<Globe20Regular />} onClick={() => void openOnline().catch((e) => onError(errorMessage(e)))}>
            {tl("Online anzeigen")}
          </MenuItem>
          <MenuDivider />
          {config.paused ? (
            <MenuItem icon={<Play20Regular />} onClick={() => void onSave({ ...config, paused: false, pausedUntil: null })}>
              {tl("Synchronisierung fortsetzen")}
            </MenuItem>
          ) : (
            <Menu positioning="before-top">
              <MenuTrigger disableButtonEnhancement>
                <MenuItem icon={<Pause20Regular />}>{tl("Synchronisierung anhalten")}</MenuItem>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {PAUSES.map(([hours, label]) => (
                    <MenuItem
                      key={hours}
                      onClick={() =>
                        void onSave({
                          ...config,
                          paused: true,
                          pausedUntil: Math.floor(Date.now() / 1000) + hours * 3600,
                        })
                      }
                    >
                      {label()}
                    </MenuItem>
                  ))}
                </MenuList>
              </MenuPopover>
            </Menu>
          )}
          <MenuItem icon={<Power20Regular />} onClick={() => void quit()}>
            {tl("Ondura Drive beenden")}
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

/** "340 MB left to upload (12 files)", or the same for downloads. */
function leftText(p: DrivePending | null | undefined, up: boolean): string | null {
  const [files, bytes] = up ? [p?.upFiles ?? 0, p?.upBytes ?? 0] : [p?.downFiles ?? 0, p?.downBytes ?? 0];
  if (!files) return null;
  if (up) return files === 1 ? tl("Noch {0} hochzuladen (1 Datei)", formatSize(bytes)) : tl("Noch {0} hochzuladen ({1} Dateien)", formatSize(bytes), files);
  return files === 1 ? tl("Noch {0} herunterzuladen (1 Datei)", formatSize(bytes)) : tl("Noch {0} herunterzuladen ({1} Dateien)", formatSize(bytes), files);
}

/** State of the sync in one line: icon and text. */
function StatusLine({ info }: { info: DriveInfo }) {
  const s = useStyles();
  const { config, status } = info;
  const until =
    config.paused && config.pausedUntil
      ? new Date(config.pausedUntil * 1000).toLocaleString(LOCALE, {
          weekday: "short",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;
  const up = leftText(status.pending, true);
  const down = leftText(status.pending, false);
  const [icon, text] =
    status.state === "syncing"
      ? [<Spinner key="i" size="extra-tiny" />, up ?? down ?? tl("Wird synchronisiert …")]
      : status.state === "paused"
        ? [<PauseCircle16Regular key="i" className={s.statusIcon} />, status.metered ? tl("Angehalten: getaktete Verbindung") : until ? tl("Angehalten bis {0}", until) : tl("Synchronisierung angehalten")]
        : status.state === "error"
          ? [<ErrorCircle16Filled key="i" className={mergeClasses(s.statusIcon, s.bad)} />, tl("Nicht alles konnte synchronisiert werden")]
          : status.state === "off"
            ? [<Spinner key="i" size="extra-tiny" />, tl("Synchronisierung startet …")]
            : [<CheckmarkCircle16Filled key="i" className={mergeClasses(s.statusIcon, s.ok)} />, tl("Auf dem neuesten Stand")];
  const detail = [status.state === "error" ? status.error : null, status.state === "syncing" ? up : null, status.state === "syncing" ? down : null, status.files ? tl("{0} Dateien", status.files) : "", status.lastSync ? tl("Zuletzt synchronisiert {0}", ago(status.lastSync)) : ""].filter(Boolean).join(" · ");
  return (
    <span className={s.status} title={detail}>
      {icon}
      <span className={s.ellipsis}>{text}</span>
    </span>
  );
}

/** "Sync problems": files that couldn't be synced, and why. */
function ProblemsList({ info }: { info: DriveInfo }) {
  const s = useStyles();
  const list = info.status.problems ?? [];
  if (!list.length) return null;
  const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
  return (
    <>
      <div className={s.section}>{list.length === 1 ? tl("1 Synchronisierungsproblem") : tl("{0} Synchronisierungsprobleme", list.length)}</div>
      {list.slice(0, 20).map(([path, why]) => {
        const name = path.split(/[\\/]/).pop() ?? path;
        return (
          <div key={path} className={s.item}>
            <FileThumb name={name} kind="error" />
            <div className={s.itemText}>
              <Tooltip content={path} relationship="description">
                <span className={s.ellipsis}>{name}</span>
              </Tooltip>
              <Text size={200} className={mergeClasses(s.bad, s.ellipsis)} title={why}>
                {why}
              </Text>
            </div>
            <Tooltip content={tl("Speicherort öffnen")} relationship="label">
              <Button size="small" appearance="subtle" icon={<FolderOpen20Regular />} onClick={() => void openFolder(folderOf(path)).catch(() => {})} />
            </Tooltip>
          </div>
        );
      })}
      <div className={s.section}>{tl("Letzte Aktivität")}</div>
    </>
  );
}

function ActivityList({ info, limit = 30 }: { info: DriveInfo; limit?: number }) {
  const s = useStyles();
  const [error, setError] = useState<string | null>(null);
  const items = info.status.activity.slice(0, limit);
  const openable = (a: DriveActivity) => a.kind === "upload" || a.kind === "download" || a.kind === "conflict";
  const open = (a: DriveActivity, reveal: boolean) => {
    if (!isTauri) return;
    setError(null);
    invoke("drive_open_activity", { path: a.path, reveal }).catch((e) => setError(errorMessage(e)));
  };
  if (!items.length)
    return (
      <div className={s.emptyState}>
        <CloudCheckmark48Regular style={{ fontSize: 64 }} className={s.busy} />
        <Text weight="semibold">{tl("Ihre Dateien sind synchronisiert")}</Text>
        <Text size={200} className={s.muted}>
          {tl("Hier erscheinen die Dateien, die Sie hinzufügen oder ändern.")}
        </Text>
      </div>
    );
  return (
    <>
      {error && (
        <MessageBar intent="warning">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {items.map((a, i) => {
        const name = a.path.split("/").pop() ?? a.path;
        return (
          <div key={`${a.at}-${i}`} className={mergeClasses(s.item, openable(a) && s.itemLink)} onClick={() => openable(a) && open(a, false)} title={openable(a) ? tl("Öffnen") : undefined}>
            <FileThumb name={name} kind={a.kind} />
            <div className={s.itemText}>
              <Tooltip content={a.path} relationship="description">
                <span className={s.ellipsis}>{name}</span>
              </Tooltip>
              <Text size={200} className={mergeClasses(s.ellipsis, (a.kind === "error" || a.kind === "skipped") && s.bad)}>
                {ACTIVITY[a.kind](folderName(a.path))}
                {a.size != null && ` · ${formatSize(a.size)}`}
              </Text>
              <Text size={200} className={s.muted}>
                {ago(a.at)}
              </Text>
            </div>
            {openable(a) && isTauri && (
              <Tooltip content={tl("Freigeben")} relationship="label">
                <Button
                  className={mergeClasses(s.reveal, "reveal")}
                  size="small"
                  appearance="subtle"
                  icon={<Share20Regular />}
                  onClick={(e) => {
                    e.stopPropagation();
                    invoke("drive_activity_tool", {
                      path: a.path,
                      kind: "share",
                    }).catch((err) => setError(errorMessage(err)));
                  }}
                />
              </Tooltip>
            )}
            {openable(a) && (
              <Tooltip content={tl("Speicherort öffnen")} relationship="label">
                <Button
                  className={mergeClasses(s.reveal, "reveal")}
                  size="small"
                  appearance="subtle"
                  icon={<FolderOpen20Regular />}
                  onClick={(e) => {
                    e.stopPropagation();
                    open(a, true);
                  }}
                />
              </Tooltip>
            )}
          </div>
        );
      })}
    </>
  );
}

/** One setting: icon, title, description and its control on the right. */
function SettingRow({ icon, title, description, children, onClick, sub }: { icon?: ReactNode; title: ReactNode; description?: ReactNode; children?: ReactNode; onClick?: () => void; sub?: boolean }) {
  const s = useStyles();
  return (
    <div className={mergeClasses(s.row, onClick && s.rowButton, sub && s.rowSub)} onClick={onClick} role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? (e) => (e.key === "Enter" || e.key === " ") && onClick() : undefined}>
      {icon && <span className={s.rowIcon}>{icon}</span>}
      <div className={s.rowText}>
        <Text>{title}</Text>
        {description && (
          <Text size={200} className={s.muted}>
            {description}
          </Text>
        )}
      </div>
      {children && <div className={s.rowControl}>{children}</div>}
    </div>
  );
}

/** Overview of the window (not the panel): state, problems and recent activity. */
function Overview({ info, account, onSave, onError }: { info: DriveInfo; account: OnduraAccount; onSave: (c: DriveConfig) => Promise<void>; onError: (e: string) => void }) {
  const s = useStyles();
  const { config, status } = info;
  return (
    <>
      <div className={s.row} style={{ padding: "18px 20px" }}>
        <img src="/drive.svg" alt="" width={44} height={44} />
        <div className={s.rowText}>
          <Text size={500} weight="semibold">
            {tl("Ondura Drive")}
          </Text>
          <StatusLine info={info} />
          <Text size={200} className={mergeClasses(s.muted, s.ellipsis)}>
            {account.email} · {account.server.replace(/^https?:\/\//, "")}
          </Text>
        </div>
        <div className={s.rowControl}>
          <Button icon={<ArrowSync20Regular />} disabled={config.paused || status.state === "syncing" || status.state === "checking"} onClick={() => void syncNow()}>
            {tl("Jetzt synchronisieren")}
          </Button>
          <Button
            icon={config.paused ? <Play20Regular /> : <Pause20Regular />}
            onClick={() =>
              void onSave({
                ...config,
                paused: !config.paused,
                pausedUntil: null,
              })
            }
          >
            {config.paused ? tl("Fortsetzen") : tl("Anhalten")}
          </Button>
        </div>
      </div>
      <div className={s.actions} style={{ margin: "8px 0" }}>
        <Button appearance="primary" icon={<FolderOpen20Regular />} onClick={() => void openFolder().catch((e) => onError(errorMessage(e)))}>
          {tl("Ordner öffnen")}
        </Button>
        <Button icon={<Globe20Regular />} onClick={() => void openOnline().catch((e) => onError(errorMessage(e)))}>
          {tl("Online anzeigen")}
        </Button>
        <Button icon={<Delete20Regular />} onClick={() => void openTrash().catch((e) => onError(errorMessage(e)))}>
          {tl("Papierkorb")}
        </Button>
      </div>
      <div
        className={s.row}
        style={{
          flexDirection: "column",
          alignItems: "stretch",
          gap: 0,
          padding: "6px",
        }}
      >
        {!(status.problems ?? []).length && <div className={s.section}>{tl("Letzte Aktivität")}</div>}
        <ProblemsList info={info} />
        <ActivityList info={info} limit={20} />
      </div>
    </>
  );
}

/** "Sync and back up": the backed-up folders, what comes to this computer, preferences. */
function SyncPage({ info, onSave }: { info: DriveInfo; onSave: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const { config } = info;
  const [choose, setChoose] = useState(false);
  const [backup, setBackup] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const root = config.root ?? info.defaultRoot;
  const backedUp = info.profile.filter(([id]) => config[id as ProfileId]).length;
  return (
    <>
      <SettingRow
        icon={<CloudArrowUp20Regular />}
        title={tl("Wichtige Ordner auf diesem Computer sichern")}
        description={backedUp ? tl("{0} von {1} Ordnern werden in Ihrem Ondura Drive gesichert und sind auf Ihren anderen Computern verfügbar.", backedUp, info.profile.length) : tl("Ihre Ordner wie Desktop, Dokumente und Bilder bleiben, wo sie sind, und werden zusätzlich in Ihrem Ondura Drive gespeichert.")}
      >
        <Button onClick={() => setBackup(true)}>{tl("Sicherung verwalten")}</Button>
      </SettingRow>
      <SettingRow
        icon={<FolderOpen20Regular />}
        title={tl("Ondura-Ordner")}
        description={
          <span className={s.path} title={root} style={{ display: "block" }}>
            {root}
          </span>
        }
      >
        <Button onClick={() => void openFolder(root)}>{tl("Öffnen")}</Button>
      </SettingRow>
      <SettingRow icon={<FolderSync20Regular />} title={tl("Ordner auf diesem Computer")} description={config.excluded.length ? tl("{0} Ordner nur online", config.excluded.length) : tl("Alle Ordner Ihres Ondura Drive kommen auf diesen Computer.")}>
        <Button onClick={() => setChoose(true)}>{tl("Ordner auswählen")}</Button>
      </SettingRow>
      <SettingRow
        icon={<Library20Regular />}
        title={tl("Bibliotheken von Websites")}
        description={info.libraries.length ? tl("Diese Bibliotheken werden zusätzlich synchronisiert, jede in einem eigenen Ordner unter „Ondura Sites“.") : tl("Öffnen Sie eine Bibliothek in Ondura Sites und wählen Sie „Synchronisieren“, um sie auf diesem Computer zu haben.")}
      />
      {info.libraries.map(([drive, name, path]) => (
        <SettingRow key={drive} sub icon={<Library20Regular />} title={<Link onClick={() => void openFolder(path)}>{name}</Link>} description={path}>
          <Tooltip content={tl("Synchronisierung beenden (die Dateien bleiben auf diesem Computer)")} relationship="label">
            <Button
              appearance="subtle"
              icon={<Dismiss16Regular />}
              onClick={() =>
                void onSave({
                  ...config,
                  libraries: (config.libraries ?? []).filter((l) => l.drive !== drive),
                })
              }
            />
          </Tooltip>
        </SettingRow>
      ))}
      {info.shortcuts.map(([folder, name, path]) => (
        <SettingRow key={`sc${folder}`} sub icon={<FolderLink20Regular />} title={<Link onClick={() => void openFolder(path)}>{name}</Link>} description={path}>
          <Tooltip content={tl("Verknüpfung entfernen (der Ordner verschwindet aus dem Ondura-Ordner, bleibt aber freigegeben)")} relationship="label">
            <Button
              appearance="subtle"
              icon={<Dismiss16Regular />}
              onClick={() =>
                void onSave({
                  ...config,
                  shortcuts: (config.shortcuts ?? []).filter((x) => x.folder !== folder),
                })
              }
            />
          </Tooltip>
        </SettingRow>
      ))}
      {(info.meteredSupported || info.autostartSupported) && <Text className={s.groupTitle}>{tl("Voreinstellungen")}</Text>}
      {info.meteredSupported && (
        <SettingRow icon={<Wifi120Regular />} title={tl("Synchronisierung bei getakteter Verbindung anhalten")} description={tl("Zum Beispiel am Hotspot des Handys")}>
          <Switch checked={config.pauseMetered ?? true} aria-label={tl("Synchronisierung bei getakteter Verbindung anhalten")} onChange={(_, d) => void onSave({ ...config, pauseMetered: d.checked })} />
        </SettingRow>
      )}
      {info.autostartSupported && (
        <SettingRow icon={<Rocket20Regular />} title={tl("Ondura Drive bei der Anmeldung am Computer starten")}>
          <Switch checked={config.autostart} aria-label={tl("Ondura Drive bei der Anmeldung am Computer starten")} onChange={(_, d) => void onSave({ ...config, autostart: d.checked })} />
        </SettingRow>
      )}
      <Text className={s.groupTitle} />
      <SettingRow icon={<Settings20Regular />} title={tl("Erweiterte Einstellungen")} onClick={() => setAdvanced((a) => !a)}>
        {advanced ? <ChevronUp20Regular /> : <ChevronDown20Regular />}
      </SettingRow>
      {advanced && info.onDemandSupported && (
        <SettingRow sub title={tl("Dateien bei Bedarf")} description={tl("Dateien werden erst geladen, wenn Sie sie öffnen, und brauchen bis dahin keinen Platz. Im Explorer: Rechtsklick → „Immer auf diesem Gerät beibehalten“ oder „Speicherplatz freigeben“.")}>
          <Switch checked={config.onDemand} aria-label={tl("Dateien bei Bedarf")} onChange={(_, d) => void onSave({ ...config, onDemand: d.checked })} />
        </SettingRow>
      )}
      {advanced && (
        <SettingRow sub title={tl("Speicherort des Ondura-Ordners")} description={root}>
          <Button
            disabled={!isTauri}
            onClick={async () => {
              const folder = await chooseFolder();
              if (folder && folder !== root) await onSave({ ...config, root: folder });
            }}
          >
            {tl("Speicherort ändern …")}
          </Button>
        </SettingRow>
      )}
      {choose && <ChooseFolders info={info} onClose={() => setChoose(false)} onSave={onSave} />}
      {backup && <BackupDialog info={info} onClose={() => setBackup(false)} onSave={onSave} />}
    </>
  );
}

/** "Manage backup": one tile per profile folder, switched on and off. */
function BackupDialog({ info, onClose, onSave }: { info: DriveInfo; onClose: () => void; onSave: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const { config } = info;
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Ordner auf diesem Computer sichern")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Text>{tl("Die gewählten Ordner bleiben, wo sie sind, und werden in Ihrem Ondura Drive gespeichert. So sind sie geschützt und auf Ihren anderen Computern verfügbar.")}</Text>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {info.profile.map(([id, name, path]) => {
                const Icon = PROFILE_ICONS[id as ProfileId];
                const on = !!config[id as ProfileId];
                return (
                  <div key={id} className={s.backupTile}>
                    <Icon style={{ fontSize: 32 }} className={s.busy} />
                    <Text weight="semibold">{PROFILE_LABELS[id as ProfileId]()}</Text>
                    <Text size={200} className={on ? s.ok : s.muted} title={on ? tl("{0} ↔ Ondura Drive/{1}", path, name) : path}>
                      {on ? tl("Gesichert") : tl("Nicht gesichert")}
                    </Text>
                    <Switch checked={on} aria-label={PROFILE_LABELS[id as ProfileId]()} onChange={(_, d) => void onSave({ ...config, [id]: d.checked })} />
                  </div>
                );
              })}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tl("Schließen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function AccountPage({ info, account, onSave, onError }: { info: DriveInfo; account: OnduraAccount; onSave: (c: DriveConfig) => Promise<void>; onError: (e: string) => void }) {
  const s = useStyles();
  const { config, status } = info;
  return (
    <>
      <SettingRow icon={<Person20Regular />} title={account.email} description={account.server.replace(/^https?:\/\//, "")}>
        <Button icon={<Globe20Regular />} onClick={() => void openOnline().catch((e) => onError(errorMessage(e)))}>
          {tl("Online anzeigen")}
        </Button>
      </SettingRow>
      {status.used != null && (
        <div className={s.row} style={{ flexDirection: "column", alignItems: "stretch" }}>
          <Text>{tl("Speicher")}</Text>
          <Storage used={status.used} quota={status.quota ?? 0} />
        </div>
      )}
      <Text className={s.groupTitle} />
      <SettingRow icon={<PlugDisconnected20Regular />} title={tl("Synchronisierung auf diesem Computer beenden")} description={tl("Beim Beenden der Synchronisierung bleiben die Dateien auf diesem Computer und im Ondura Drive erhalten.")}>
        <Button onClick={() => void onSave({ ...config, account: null })}>{tl("Synchronisierung beenden")}</Button>
      </SettingRow>
    </>
  );
}

function AboutPage({ account }: { account: OnduraAccount }) {
  const s = useStyles();
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (isTauri) void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion().then(setVersion));
  }, []);
  return (
    <div className={s.row} style={{ padding: "20px" }}>
      <img src="/drive.svg" alt="" width={48} height={48} />
      <div className={s.rowText}>
        <Text size={500} weight="semibold">
          {tl("Ondura Drive")}
        </Text>
        <Text size={200} className={s.muted}>
          {version ? tl("Version {0}", version) : tl("Vorschau")}
        </Text>
        <Text size={200} className={s.muted}>
          {tl("Verbunden mit {0}", account.server.replace(/^https?:\/\//, ""))}
        </Text>
      </div>
    </div>
  );
}

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB` : `${Math.max(1, Math.round(b / 1e6)).toLocaleString(LOCALE)} MB`);

function Storage({ used, quota }: { used: number; quota: number }) {
  const s = useStyles();
  const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <Text size={200}>{quota > 0 ? tl("{0} von {1} belegt", size(used), size(quota)) : tl("{0} belegt", size(used))}</Text>
      {quota > 0 && (
        <div
          style={{
            height: 6,
            borderRadius: 3,
            background: tokens.colorNeutralBackground5,
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: "100%",
              borderRadius: 3,
              background: pct > 90 ? tokens.colorPaletteRedBackground3 : tokens.colorBrandBackground,
            }}
          />
        </div>
      )}
      <Text size={200} className={s.muted}>
        {tl("Ältere Versionen und der Papierkorb zählen nicht vollständig dazu.")}
      </Text>
    </div>
  );
}

/** Storage meter at the bottom of the navigation. */
function StorageBar({ used, quota }: { used: number; quota: number }) {
  const s = useStyles();
  const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
  return (
    <>
      <Text size={200} weight="semibold">
        {tl("Speicher")}
      </Text>
      {quota > 0 && (
        <div
          style={{
            height: 4,
            borderRadius: 2,
            background: tokens.colorNeutralBackground5,
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: "100%",
              borderRadius: 2,
              background: pct > 90 ? tokens.colorPaletteRedBackground3 : tokens.colorBrandBackground,
            }}
          />
        </div>
      )}
      <Text size={200} className={s.muted}>
        {quota > 0 ? tl("{0} von {1} belegt ({2} %)", size(used), size(quota), Math.round(pct)) : tl("{0} belegt", size(used))}
      </Text>
    </>
  );
}

/** "Choose folders": folders at the top of the drive that come to this computer. */
function ChooseFolders({ info, onClose, onSave }: { info: DriveInfo; onClose: () => void; onSave: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const [folders, setFolders] = useState<string[] | null>(null);
  const [excluded, setExcluded] = useState<string[]>(info.config.excluded);
  const [error, setError] = useState<string | null>(null);
  // Folders synced where they are on this computer are not part of the Ondura folder.
  const profile = new Set(info.profile.filter(([id]) => info.config[id as ProfileId]).map(([, name]) => name));
  useEffect(() => {
    void driveFolders().then(setFolders, (e) => setError(errorMessage(e)));
  }, []);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{tl("Ordner auswählen")}</DialogTitle>
          <DialogContent
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              maxHeight: "60vh",
              overflowY: "auto",
            }}
          >
            <Text size={200} className={s.muted}>
              {tl("Nur die gewählten Ordner kommen auf diesen Computer. Die anderen bleiben im Ondura Drive und sind im Browser erreichbar.")}
            </Text>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {!folders && !error && <Spinner size="small" />}
            {folders
              ?.filter((f) => !profile.has(f))
              .map((f) => (
                <Checkbox key={f} checked={!excluded.includes(f)} label={f} onChange={(_, d) => setExcluded((x) => (d.checked ? x.filter((n) => n !== f) : [...x, f]))} />
              ))}
            {folders?.length === 0 && <Text className={s.muted}>{tl("Im Ondura Drive gibt es noch keine Ordner.")}</Text>}
          </DialogContent>
          <DialogActions>
            <Button
              appearance="primary"
              onClick={async () => {
                await onSave({ ...info.config, excluded });
                onClose();
              }}
            >
              {tl("OK")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** First start: which account, where the Ondura folder goes, which profile folders are backed up. */
function Setup({ info, accounts, onStart }: { info: DriveInfo; accounts: OnduraAccount[]; onStart: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const [root, setRoot] = useState(info.config.root ?? info.defaultRoot);
  const [folders, setFolders] = useState<Record<ProfileId, boolean>>({
    desktop: info.config.desktop,
    documents: info.config.documents || !info.config.account,
    pictures: info.config.pictures || !info.config.account,
    music: !!info.config.music,
    videos: !!info.config.videos,
  });
  const [busy, setBusy] = useState(false);
  const account = accounts[0];
  return (
    <>
      <section className={mergeClasses(s.card, PANEL && s.flat)}>
        <div className={s.hero}>
          <img src="/drive.svg" alt="" width={44} height={44} />
          <div className={s.heroText}>
            <Text size={500} weight="semibold">
              {tl("Ondura Drive einrichten")}
            </Text>
            <Text className={mergeClasses(s.muted, s.ellipsis)}>
              {account.email} · {account.server.replace(/^https?:\/\//, "")}
            </Text>
          </div>
        </div>
        <Text>{tl("Die Dateien Ihres Ondura Drive kommen in den Ondura-Ordner auf diesem Computer. Was Sie dort ändern, wird automatisch auf den Ondura Server übertragen – und umgekehrt.")}</Text>
        <div className={s.folder}>
          <span className={s.folderIcon}>
            <FolderOpen20Regular />
          </span>
          <div className={s.folderText}>
            <Text>{tl("Ondura-Ordner")}</Text>
            <span className={s.path} title={root}>
              {root}
            </span>
          </div>
          {isTauri && (
            <Button size="small" onClick={() => void chooseFolder().then((f) => f && setRoot(f))}>
              {tl("Ändern …")}
            </Button>
          )}
        </div>
      </section>
      <section className={mergeClasses(s.card, PANEL && s.flat)}>
        <Text className={s.heading}>{tl("Ordner auf diesem Computer sichern")}</Text>
        <Text className={s.muted} size={200}>
          {tl("Die gewählten Ordner bleiben, wo sie sind, und werden in Ihrem Ondura Drive gespeichert. So sind sie geschützt und auf Ihren anderen Computern verfügbar.")}
        </Text>
        <div className={s.setup}>
          {info.profile.map(([id, name, path]) => (
            <Checkbox
              key={id}
              checked={!!folders[id as ProfileId]}
              onChange={(_, d) => setFolders((f) => ({ ...f, [id]: !!d.checked }))}
              label={
                <span>
                  {PROFILE_LABELS[id as ProfileId]()} <span className={s.path}>({tl("{0} ↔ Ondura Drive/{1}", path, name)})</span>
                </span>
              }
            />
          ))}
        </div>
        <div className={s.actions}>
          <Button
            appearance="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onStart({
                ...info.config,
                account: account.key,
                root: root === info.defaultRoot ? null : root,
                ...folders,
                paused: false,
              });
              setBusy(false);
            }}
          >
            {tl("Synchronisierung starten")}
          </Button>
        </div>
      </section>
    </>
  );
}
