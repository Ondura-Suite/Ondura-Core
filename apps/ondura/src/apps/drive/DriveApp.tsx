// Ondura Drive: keeps a folder of the computer (and, if wanted, Desktop,
// Documents and Pictures) in sync with the personal drive of the Ondura
// account, like OneDrive. The syncing is done by the Ondura Drive process
// (src-tauri/src/drive_sync.rs), which keeps running in the tray; this
// window shows its status and settings. On Windows it is the panel above the
// tray icon (`__ONDURA_PANEL__`), like OneDrive's.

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
  ArrowLeft20Regular,
  ArrowSwap16Regular,
  ArrowSync20Regular,
  CloudArrowDown16Regular,
  CloudArrowUp16Regular,
  CloudCheckmark48Regular,
  CloudDismiss48Regular,
  CloudOff48Regular,
  CloudSync48Regular,
  Delete16Regular,
  Desktop20Regular,
  DocumentMultiple20Regular,
  FolderOpen20Regular,
  Globe20Regular,
  Image20Regular,
  Library20Regular,
  Share20Regular,
  FolderLink20Regular,
  Dismiss16Regular,
  Pause20Regular,
  Play20Regular,
  Power20Regular,
  Settings20Regular,
  Warning16Regular,
  Delete20Regular,
} from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { splashDone } from "../../shell/splash";
import { CloudSignInDialog } from "../../shell/cloud";
import { DRIVE_TOOL, DriveTool } from "./DriveVersions";
import { errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraAccounts, type OnduraAccount } from "../../lib/ondura";

export interface DriveConfig {
  account: string | null;
  root: string | null;
  desktop: boolean;
  documents: boolean;
  pictures: boolean;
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
}

export interface DriveStatus {
  state: "off" | "idle" | "syncing" | "paused" | "error";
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
  /** Profile folders are moved into the Ondura folder (Windows). */
  redirects: boolean;
  /** `[id, name in the drive, local path]` */
  profile: [string, string, string][];
  /** `[drive, folder name, local path]` of the synced site libraries. */
  libraries: [number, string, string][];
  /** `[folder, name, local path]` of the shortcuts to shared folders. */
  shortcuts: [number, string, string][];
}

type ProfileId = "desktop" | "documents" | "pictures";

const PANEL = !!(window as { __ONDURA_PANEL__?: boolean }).__ONDURA_PANEL__ || new URLSearchParams(location.search).has("panel");

// Browser preview: a drive that syncs nothing.
let demo: DriveInfo = {
  config: { account: null, root: null, desktop: false, documents: true, pictures: false, paused: false, autostart: true, names: {}, onDemand: true, excluded: [], libraries: [{ drive: 2, name: "Team - Dokumente" }], shortcuts: [], pauseMetered: true },
  status: {
    state: "idle",
    lastSync: Math.floor(Date.now() / 1000) - 40,
    error: null,
    files: 128,
    used: 1_850_000_000,
    problems: [["C:\\Users\\Niklas\\Ondura\\Projekte\\Angebot.docx", "Jemand anderes hat die Datei ausgecheckt."]],
    quota: 10_000_000_000,
    folders: [],
    activity: [
      { path: "Projekte/Angebot Müller.docx", kind: "upload", at: Math.floor(Date.now() / 1000) - 60 },
      { path: "Rechnungen/2026-11.pdf", kind: "download", at: Math.floor(Date.now() / 1000) - 600 },
      { path: "Notizen alt.txt", kind: "delete-remote", at: Math.floor(Date.now() / 1000) - 3600 },
    ],
  },
  defaultRoot: "C:\\Users\\Niklas\\Ondura",
  autostartSupported: true,
  onDemandSupported: true,
  meteredSupported: true,
  redirects: true,
  profile: [
    ["desktop", "Desktop", "C:\\Users\\Niklas\\Desktop"],
    ["documents", "Dokumente", "C:\\Users\\Niklas\\Documents"],
    ["pictures", "Bilder", "C:\\Users\\Niklas\\Pictures"],
  ],
  libraries: [[2, "Team - Dokumente", "C:\\Users\\Niklas\\Ondura Sites\\Team - Dokumente"]],
  shortcuts: [],
};

const driveInfo = (): Promise<DriveInfo> => (isTauri ? invoke<DriveInfo>("drive_info") : Promise.resolve(structuredClone(demo)));
async function configure(config: DriveConfig) {
  if (isTauri) await invoke("drive_configure", { config });
  else demo = { ...demo, config, libraries: demo.libraries.filter(([d]) => config.libraries.some((l) => l.drive === d)) };
}
const syncNow = () => (isTauri ? invoke("drive_sync_now") : Promise.resolve());
const openFolder = (path?: string) => (isTauri ? invoke("drive_open", { path: path ?? null }) : Promise.resolve());
const openOnline = () => (isTauri ? invoke("drive_open_online") : Promise.resolve());
const driveFolders = (): Promise<string[]> => (isTauri ? invoke<string[]>("drive_folders") : Promise.resolve(["Desktop", "Dokumente", "Bilder", "Projekte", "Rechnungen", "Urlaub 2026"]));
const quit = () => (isTauri ? invoke("drive_quit") : Promise.resolve());

async function chooseFolder(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title: tl("Speicherort des Ondura-Ordners") });
  return typeof r === "string" ? r : null;
}

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100vh", background: tokens.colorNeutralBackground2 },
  panel: { border: `1px solid ${tokens.colorNeutralStroke1}`, boxSizing: "border-box", background: tokens.colorNeutralBackground1 },
  panelHead: { display: "flex", alignItems: "center", gap: "8px", padding: "10px 10px 10px 14px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, minHeight: "32px" },
  body: { flex: 1, overflowY: "auto", padding: "16px 18px 24px", display: "flex", flexDirection: "column", gap: "14px" },
  card: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusXLarge, boxShadow: tokens.shadow4, padding: "16px 18px", display: "flex", flexDirection: "column", gap: "10px" },
  flat: { boxShadow: "none", padding: "4px 0", background: "transparent" },
  hero: { display: "flex", alignItems: "center", gap: "14px" },
  heroIcon: { fontSize: "44px", flexShrink: 0 },
  ok: { color: tokens.colorPaletteGreenForeground1 },
  busy: { color: tokens.colorBrandForeground1 },
  bad: { color: tokens.colorPaletteRedForeground1 },
  muted: { color: tokens.colorNeutralForeground3 },
  heroText: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap" },
  heading: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400 },
  folder: { display: "flex", alignItems: "center", gap: "12px", padding: "6px 0" },
  folderIcon: { fontSize: "20px", color: tokens.colorBrandForeground1, flexShrink: 0 },
  folderText: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
  path: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  activity: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ":last-child": { borderBottom: "none" } },
  activityIcon: { fontSize: "16px", flexShrink: 0, color: tokens.colorNeutralForeground3 },
  activityText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  activityLink: { cursor: "pointer", borderRadius: tokens.borderRadiusMedium, ":hover": { background: tokens.colorNeutralBackground1Hover }, ":hover .reveal": { opacity: 1 } },
  reveal: { opacity: 0, ":focus-visible": { opacity: 1 } },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  empty: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "14px", padding: "24px", textAlign: "center" },
  setup: { display: "flex", flexDirection: "column", gap: "6px" },
  footer: { display: "flex", alignItems: "center", gap: "4px", padding: "8px 10px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
});

function ago(at: number | null): string {
  if (!at) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (s < 60) return tl("gerade eben");
  if (s < 3600) return tl("vor {0} Min.", Math.floor(s / 60));
  const d = new Date(at * 1000);
  return d.toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" });
}

const ACTIVITY: Record<DriveActivity["kind"], () => string> = {
  upload: () => tl("Hochgeladen"),
  download: () => tl("Heruntergeladen"),
  "delete-local": () => tl("Auf diesem Computer gelöscht"),
  "delete-remote": () => tl("Im Ondura Drive gelöscht"),
  conflict: () => tl("Auf beiden Seiten geändert – beide Fassungen behalten"),
  skipped: () => tl("Übersprungen (größer als 100 MB)"),
  error: () => tl("Konnte nicht synchronisiert werden"),
};

function ActivityIcon({ kind }: { kind: DriveActivity["kind"] }) {
  const s = useStyles();
  const Icon = { upload: CloudArrowUp16Regular, download: CloudArrowDown16Regular, "delete-local": Delete16Regular, "delete-remote": Delete16Regular, conflict: ArrowSwap16Regular, skipped: Warning16Regular, error: Warning16Regular }[kind];
  return <Icon className={mergeClasses(s.activityIcon, (kind === "error" || kind === "skipped") && s.bad)} />;
}

const PROFILE_ICONS: Record<ProfileId, typeof Desktop20Regular> = { desktop: Desktop20Regular, documents: DocumentMultiple20Regular, pictures: Image20Regular };
const PROFILE_LABELS: Record<ProfileId, () => string> = { desktop: () => tl("Desktop"), documents: () => tl("Dokumente"), pictures: () => tl("Bilder") };

export function DriveApp() {
  return DRIVE_TOOL ? <DriveTool kind={DRIVE_TOOL.kind} path={DRIVE_TOOL.path} /> : <DriveMain />;
}

function DriveMain() {
  const s = useStyles();
  const [accounts, setAccounts] = useState<OnduraAccount[] | undefined>(undefined);
  const [info, setInfo] = useState<DriveInfo | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);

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
    void driveInfo().then(setInfo, (e) => setError(errorMessage(e)));
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<DriveStatus>("drive-status", (e) => setInfo((i) => (i ? { ...i, status: e.payload } : i))).then((u) => (unlisten = u)));
    return () => unlisten?.();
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

  const shell = (content: ReactNode, footer?: ReactNode) => (
    <div className={mergeClasses(s.root, PANEL && s.panel)}>
      {PANEL ? (
        <div className={s.panelHead}>
          {settings && <Button appearance="subtle" icon={<ArrowLeft20Regular />} aria-label={tl("Zurück")} onClick={() => setSettings(false)} />}
          <img src="/drive.svg" alt="" width={22} height={22} />
          <Text weight="semibold" style={{ flex: 1 }}>
            {settings ? tl("Einstellungen") : tl("Ondura Drive")}
          </Text>
        </div>
      ) : (
        <SuiteHeader appName={tl("Drive")} logo="/drive.svg" />
      )}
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
      {content}
      {footer}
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
        <Setup info={info} accounts={accounts} onStart={save} />
      </div>,
    );

  const { config } = info;
  if (settings || !PANEL)
    return shell(
      <div className={s.body}>
        {!PANEL && <StatusCard info={info} account={account} onSave={save} onError={setError} />}
        {!PANEL && <ProblemsCard info={info} />}
        {!PANEL && <ActivityCard info={info} />}
        <SettingsView info={info} onSave={save} />
      </div>,
    );

  return shell(
    <div className={s.body}>
      <StatusCard info={info} account={account} onSave={save} onError={setError} />
      <ProblemsCard info={info} flat />
      <ActivityCard info={info} flat />
    </div>,
    <div className={s.footer}>
      <Tooltip content={tl("Ondura-Ordner öffnen")} relationship="label">
        <Button appearance="subtle" icon={<FolderOpen20Regular />} onClick={() => void openFolder().catch((e) => setError(errorMessage(e)))} />
      </Tooltip>
      <Tooltip content={tl("Im Browser anzeigen")} relationship="label">
        <Button appearance="subtle" icon={<Globe20Regular />} onClick={() => void openOnline().catch((e) => setError(errorMessage(e)))} />
      </Tooltip>
      <span style={{ flex: 1, textAlign: "center", minWidth: 0 }}>
        {info.status.used != null && (
          <Text size={200} className={s.muted} style={{ cursor: "pointer", color: info.status.quota && info.status.used / info.status.quota >= 0.9 ? tokens.colorPaletteRedForeground1 : undefined }} onClick={() => setSettings(true)}>
            {info.status.quota ? tl("{0} von {1} belegt", size(info.status.used), size(info.status.quota)) : tl("{0} belegt", size(info.status.used))}
          </Text>
        )}
      </span>
      <Menu>
        <MenuTrigger>
          <Button appearance="subtle" icon={<Settings20Regular />} aria-label={tl("Hilfe und Einstellungen")} />
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem icon={<Settings20Regular />} onClick={() => setSettings(true)}>
              {tl("Einstellungen")}
            </MenuItem>
            {config.paused ? (
              <MenuItem icon={<Play20Regular />} onClick={() => void save({ ...config, paused: false, pausedUntil: null })}>
                {tl("Synchronisierung fortsetzen")}
              </MenuItem>
            ) : (
              PAUSES.map(([hours, label]) => (
                <MenuItem key={hours} icon={<Pause20Regular />} onClick={() => void save({ ...config, paused: true, pausedUntil: Math.floor(Date.now() / 1000) + hours * 3600 })}>
                  {label()}
                </MenuItem>
              ))
            )}
            <MenuItem icon={<Delete20Regular />} disabled={!isTauri || !config.account} onClick={() => void invoke("drive_open_trash").catch(() => {})}>
              {tl("Papierkorb")}
            </MenuItem>
            <MenuDivider />
            <MenuItem icon={<Power20Regular />} onClick={() => void quit()}>
              {tl("Ondura Drive beenden")}
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </div>,
  );
}

/** Pausing for a while, like OneDrive's 2, 8 or 24 hours. */
const PAUSES: [number, () => string][] = [
  [2, () => tl("Für 2 Stunden anhalten")],
  [8, () => tl("Für 8 Stunden anhalten")],
  [24, () => tl("Für 24 Stunden anhalten")],
];

function StatusCard({ info, account, onSave, onError }: { info: DriveInfo; account: OnduraAccount; onSave: (c: DriveConfig) => Promise<void>; onError: (e: string) => void }) {
  const s = useStyles();
  const { config, status } = info;
  const [Icon, iconClass, title] =
    status.state === "syncing"
      ? [CloudSync48Regular, s.busy, tl("Wird synchronisiert …")]
      : status.state === "paused"
        ? [CloudOff48Regular, s.muted, status.metered ? tl("Angehalten: getaktete Verbindung") : tl("Synchronisierung angehalten")]
        : status.state === "error"
          ? [CloudDismiss48Regular, s.bad, tl("Nicht alles konnte synchronisiert werden")]
          : status.state === "off"
            ? [CloudOff48Regular, s.muted, tl("Synchronisierung startet …")]
            : [CloudCheckmark48Regular, s.ok, tl("Ihre Dateien sind synchronisiert")];
  const until = config.paused && config.pausedUntil ? new Date(config.pausedUntil * 1000).toLocaleString(LOCALE, { weekday: "short", hour: "2-digit", minute: "2-digit" }) : null;
  const subtitle = until ? tl("Geht weiter am {0}", until) : status.state === "error" && status.error ? status.error : [status.files ? tl("{0} Dateien", status.files) : "", status.lastSync ? tl("Zuletzt synchronisiert {0}", ago(status.lastSync)) : ""].filter(Boolean).join(" · ");
  return (
    <section className={mergeClasses(s.card, PANEL && s.flat)}>
      <div className={s.hero}>
        {status.state === "syncing" ? <Spinner size="large" className={s.heroIcon} /> : <Icon className={mergeClasses(s.heroIcon, iconClass)} />}
        <div className={s.heroText}>
          <Text size={PANEL ? 400 : 500} weight="semibold">
            {title}
          </Text>
          <Text className={s.muted} size={200}>
            {subtitle}
          </Text>
          <Text className={mergeClasses(s.muted, s.ellipsis)} size={200}>
            {account.email} · {account.server.replace(/^https?:\/\//, "")}
          </Text>
        </div>
      </div>
      {!PANEL && (
        <div className={s.actions}>
          <Button appearance="primary" icon={<FolderOpen20Regular />} onClick={() => void openFolder().catch((e) => onError(errorMessage(e)))}>
            {tl("Ondura-Ordner öffnen")}
          </Button>
          <Button icon={<ArrowSync20Regular />} disabled={config.paused || status.state === "syncing"} onClick={() => void syncNow()}>
            {tl("Jetzt synchronisieren")}
          </Button>
          <Button icon={config.paused ? <Play20Regular /> : <Pause20Regular />} onClick={() => void onSave({ ...config, paused: !config.paused, pausedUntil: null })}>
            {config.paused ? tl("Fortsetzen") : tl("Anhalten")}
          </Button>
        </div>
      )}
      {PANEL && status.state !== "syncing" && !config.paused && (
        <div>
          <Button size="small" icon={<ArrowSync20Regular />} onClick={() => void syncNow()}>
            {tl("Jetzt synchronisieren")}
          </Button>
        </div>
      )}
    </section>
  );
}

/** "Sync problems" (like OneDrive's): files that couldn't be synced, and why. */
function ProblemsCard({ info, flat }: { info: DriveInfo; flat?: boolean }) {
  const s = useStyles();
  const list = info.status.problems ?? [];
  if (!list.length) return null;
  const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
  return (
    <section className={mergeClasses(s.card, flat && s.flat)}>
      <Text className={s.heading}>{list.length === 1 ? tl("1 Synchronisierungsproblem") : tl("{0} Synchronisierungsprobleme", list.length)}</Text>
      {list.slice(0, 20).map(([path, why]) => (
        <div key={path} className={s.activity}>
          <Warning16Regular className={s.bad} />
          <div className={s.activityText}>
            <Tooltip content={path} relationship="description">
              <span className={s.ellipsis}>{path.split(/[\\/]/).pop()}</span>
            </Tooltip>
            <Text size={200} className={mergeClasses(s.muted, s.ellipsis)} title={why}>
              {why}
            </Text>
          </div>
          <Tooltip content={tl("Speicherort öffnen")} relationship="label">
            <Button size="small" appearance="subtle" icon={<FolderOpen20Regular />} onClick={() => void openFolder(folderOf(path)).catch(() => {})} />
          </Tooltip>
        </div>
      ))}
    </section>
  );
}

function ActivityCard({ info, flat }: { info: DriveInfo; flat?: boolean }) {
  const s = useStyles();
  const [error, setError] = useState<string | null>(null);
  const items = info.status.activity.slice(0, flat ? 30 : 20);
  const openable = (a: DriveActivity) => a.kind === "upload" || a.kind === "download" || a.kind === "conflict";
  const open = (a: DriveActivity, reveal: boolean) => {
    if (!isTauri) return;
    setError(null);
    invoke("drive_open_activity", { path: a.path, reveal }).catch((e) => setError(errorMessage(e)));
  };
  return (
    <section className={mergeClasses(s.card, flat && s.flat)}>
      <Text className={s.heading}>{tl("Letzte Aktivität")}</Text>
      {error && (
        <MessageBar intent="warning">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {items.length === 0 ? (
        <Text className={s.muted}>{tl("Noch keine Änderungen.")}</Text>
      ) : (
        <div>
          {items.map((a, i) => (
            <div key={`${a.at}-${i}`} className={mergeClasses(s.activity, openable(a) && s.activityLink)} onClick={() => openable(a) && open(a, false)} title={openable(a) ? tl("Öffnen") : undefined}>
              <ActivityIcon kind={a.kind} />
              <div className={s.activityText}>
                <Tooltip content={a.path} relationship="description">
                  <span className={s.ellipsis}>{a.path.split("/").pop()}</span>
                </Tooltip>
                <Text size={200} className={mergeClasses(s.muted, s.ellipsis)}>
                  {ACTIVITY[a.kind]()} · {ago(a.at)}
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
                      invoke("drive_activity_tool", { path: a.path, kind: "share" }).catch((err) => setError(errorMessage(err)));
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
          ))}
        </div>
      )}
    </section>
  );
}

function SettingsView({ info, onSave }: { info: DriveInfo; onSave: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const { config } = info;
  const [choose, setChoose] = useState(false);
  const root = config.root ?? info.defaultRoot;
  const sep = root.includes("\\") ? "\\" : "/";
  return (
    <>
      <section className={s.card}>
        <Text className={s.heading}>{tl("Ordner auf diesem Computer sichern")}</Text>
        <Text className={s.muted} size={200}>
          {info.redirects
            ? tl("Desktop, Dokumente und Bilder werden in den Ondura-Ordner verschoben und dort synchronisiert – wie bei OneDrive. Beim Ausschalten bleiben die Dateien im Ondura-Ordner.")
            : tl("Desktop, Dokumente und Bilder bleiben, wo sie sind, und werden zusätzlich in Ihrem Ondura Drive gespeichert – auf jedem Ihrer Computer gleich.")}
        </Text>
        <FolderRow icon={<FolderOpen20Regular />} name={tl("Ondura-Ordner")} path={root} onOpen={() => void openFolder(root)} />
        <div>
          <Button size="small" onClick={() => setChoose(true)}>
            {tl("Ordner auswählen …")}
          </Button>
          {config.excluded.length > 0 && (
            <Text size={200} className={s.muted} style={{ marginLeft: 8 }}>
              {tl("{0} Ordner nur online", config.excluded.length)}
            </Text>
          )}
        </div>
        {info.profile.map(([id, name, path]) => {
          const Icon = PROFILE_ICONS[id as ProfileId];
          const on = config[id as ProfileId];
          const inRoot = `${root}${sep}${name}`;
          const shown = on ? (info.redirects ? inRoot : tl("{0} ↔ Ondura Drive/{1}", path, name)) : path;
          return (
            <FolderRow
              key={id}
              icon={<Icon />}
              name={PROFILE_LABELS[id as ProfileId]()}
              path={shown}
              onOpen={on ? () => void openFolder(info.redirects ? inRoot : path) : undefined}
              action={<Switch checked={on} aria-label={PROFILE_LABELS[id as ProfileId]()} onChange={(_, d) => void onSave({ ...config, [id]: d.checked })} />}
            />
          );
        })}
      </section>
      <section className={s.card}>
        <Text className={s.heading}>{tl("Bibliotheken von Websites")}</Text>
        <Text className={s.muted} size={200}>
          {info.libraries.length ? tl("Diese Bibliotheken werden zusätzlich synchronisiert, jede in einem eigenen Ordner unter „Ondura Sites“.") : tl("Öffnen Sie eine Bibliothek in Ondura Sites und wählen Sie „Synchronisieren“, um sie auf diesem Computer zu haben.")}
        </Text>
        {info.libraries.map(([drive, name, path]) => (
          <FolderRow
            key={drive}
            icon={<Library20Regular />}
            name={name}
            path={path}
            onOpen={() => void openFolder(path)}
            action={
              <Tooltip content={tl("Synchronisierung beenden (die Dateien bleiben auf diesem Computer)")} relationship="label">
                <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => void onSave({ ...config, libraries: (config.libraries ?? []).filter((l) => l.drive !== drive) })} />
              </Tooltip>
            }
          />
        ))}
        {info.shortcuts.length > 0 && <Text className={s.heading}>{tl("Verknüpfungen zu freigegebenen Ordnern")}</Text>}
        {info.shortcuts.map(([folder, name, path]) => (
          <FolderRow
            key={`sc${folder}`}
            icon={<FolderLink20Regular />}
            name={name}
            path={path}
            onOpen={() => void openFolder(path)}
            action={
              <Tooltip content={tl("Verknüpfung entfernen (der Ordner verschwindet aus dem Ondura-Ordner, bleibt aber freigegeben)")} relationship="label">
                <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} onClick={() => void onSave({ ...config, shortcuts: (config.shortcuts ?? []).filter((x) => x.folder !== folder) })} />
              </Tooltip>
            }
          />
        ))}
      </section>
      <section className={s.card}>
        <Text className={s.heading}>{tl("Einstellungen")}</Text>
        {info.onDemandSupported && (
          <>
            <Switch checked={config.onDemand} label={tl("Dateien bei Bedarf")} onChange={(_, d) => void onSave({ ...config, onDemand: d.checked })} />
            <Text className={s.muted} size={200}>
              {tl("Dateien werden erst geladen, wenn Sie sie öffnen, und brauchen bis dahin keinen Platz. Im Explorer: Rechtsklick → „Immer auf diesem Gerät beibehalten“ oder „Speicherplatz freigeben“.")}
            </Text>
          </>
        )}
        {info.meteredSupported && <Switch checked={config.pauseMetered ?? true} label={tl("Bei getakteter Verbindung anhalten (z. B. Hotspot am Handy)")} onChange={(_, d) => void onSave({ ...config, pauseMetered: d.checked })} />}
        <Switch checked={config.notices ?? true} label={tl("Benachrichtigen, wenn etwas mit mir geteilt wird, ich erwähnt werde oder eine Aufgabe bekomme")} onChange={(_, d) => void onSave({ ...config, notices: d.checked })} />
        {info.autostartSupported && <Switch checked={config.autostart} label={tl("Ondura Drive bei der Anmeldung am Computer starten")} onChange={(_, d) => void onSave({ ...config, autostart: d.checked })} />}
        <div className={s.actions}>
          <Button
            onClick={async () => {
              const folder = await chooseFolder();
              if (folder && folder !== root) await onSave({ ...config, root: folder });
            }}
          >
            {tl("Speicherort ändern …")}
          </Button>
          <Button onClick={() => void onSave({ ...config, account: null })}>{tl("Synchronisierung beenden")}</Button>
        </div>
        <Text className={s.muted} size={200}>
          {tl("Beim Beenden der Synchronisierung bleiben die Dateien auf diesem Computer und im Ondura Drive erhalten.")}
        </Text>
      </section>
      {info.status.used != null && (
        <section className={s.card}>
          <Text className={s.heading}>{tl("Speicher")}</Text>
          <Storage used={info.status.used} quota={info.status.quota ?? 0} />
        </section>
      )}
      {choose && <ChooseFolders info={info} onClose={() => setChoose(false)} onSave={onSave} />}
    </>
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
        <div style={{ height: 6, borderRadius: 3, background: tokens.colorNeutralBackground5 }}>
          <div style={{ width: `${pct}%`, height: "100%", borderRadius: 3, background: pct > 90 ? tokens.colorPaletteRedBackground3 : tokens.colorBrandBackground }} />
        </div>
      )}
      <Text size={200} className={s.muted}>
        {tl("Ältere Versionen und der Papierkorb zählen nicht vollständig dazu.")}
      </Text>
    </div>
  );
}

/** "Choose folders": folders at the top of the drive that come to this computer. */
function ChooseFolders({ info, onClose, onSave }: { info: DriveInfo; onClose: () => void; onSave: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const [folders, setFolders] = useState<string[] | null>(null);
  const [excluded, setExcluded] = useState<string[]>(info.config.excluded);
  const [error, setError] = useState<string | null>(null);
  const profile = new Set(info.redirects ? info.profile.filter(([id]) => info.config[id as ProfileId]).map(([, name]) => name) : []);
  useEffect(() => {
    void driveFolders().then(setFolders, (e) => setError(errorMessage(e)));
  }, []);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{tl("Ordner auswählen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: "60vh", overflowY: "auto" }}>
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

function FolderRow({ icon, name, path, onOpen, action }: { icon: ReactNode; name: string; path: string; onOpen?: () => void; action?: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.folder}>
      <span className={s.folderIcon}>{icon}</span>
      <div className={s.folderText}>
        {onOpen ? <Link onClick={onOpen}>{name}</Link> : <Text>{name}</Text>}
        <span className={s.path} title={path}>
          {path}
        </span>
      </div>
      {action}
    </div>
  );
}

/** First start: which account, where the Ondura folder goes, which profile folders are backed up. */
function Setup({ info, accounts, onStart }: { info: DriveInfo; accounts: OnduraAccount[]; onStart: (c: DriveConfig) => Promise<void> }) {
  const s = useStyles();
  const [root, setRoot] = useState(info.config.root ?? info.defaultRoot);
  const [folders, setFolders] = useState<Record<ProfileId, boolean>>({ desktop: info.config.desktop, documents: info.config.documents || !info.config.account, pictures: info.config.pictures || !info.config.account });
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
          {info.redirects
            ? tl("Die gewählten Ordner werden in den Ondura-Ordner verschoben und in Ihrem Ondura Drive gespeichert. So sind sie geschützt und auf Ihren anderen Computern verfügbar.")
            : tl("Die gewählten Ordner bleiben, wo sie sind, und werden in Ihrem Ondura Drive gespeichert. So sind sie geschützt und auf Ihren anderen Computern verfügbar.")}
        </Text>
        <div className={s.setup}>
          {info.profile.map(([id, name, path]) => (
            <Checkbox
              key={id}
              checked={folders[id as ProfileId]}
              onChange={(_, d) => setFolders((f) => ({ ...f, [id]: !!d.checked }))}
              label={
                <span>
                  {PROFILE_LABELS[id as ProfileId]()} <span className={s.path}>({info.redirects ? path : tl("{0} ↔ Ondura Drive/{1}", path, name)})</span>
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
              await onStart({ ...info.config, account: account.key, root: root === info.defaultRoot ? null : root, ...folders, paused: false });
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
