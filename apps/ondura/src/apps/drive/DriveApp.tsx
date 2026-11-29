// Ondura Drive: keeps a folder of the computer (and, if wanted, Desktop,
// Documents and Pictures) in sync with the personal drive of the Ondura
// account, like OneDrive. The syncing is done by the Ondura Drive process
// (src-tauri/src/drive_sync.rs), which keeps running in the tray; this
// window shows its status and settings.

import { useEffect, useState, type ReactNode } from "react";
import { Button, Checkbox, Link, MessageBar, MessageBarBody, Spinner, Switch, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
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
  ArrowSwap16Regular,
  FolderOpen20Regular,
  Image20Regular,
  Pause20Regular,
  Play20Regular,
  Warning16Regular,
} from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { splashDone } from "../../shell/splash";
import { CloudSignInDialog } from "../../shell/cloud";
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
  autostart: boolean;
  /** Names of the profile folders in the drive, by id. */
  names: Record<string, string>;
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
}

export interface DriveInfo {
  config: DriveConfig;
  status: DriveStatus;
  defaultRoot: string;
  autostartSupported: boolean;
  /** `[id, name in the drive, local path]` */
  profile: [string, string, string][];
}

type ProfileId = "desktop" | "documents" | "pictures";

// Browser preview: a drive that syncs nothing.
let demo: DriveInfo = {
  config: { account: null, root: null, desktop: false, documents: true, pictures: false, paused: false, autostart: true, names: {} },
  status: {
    state: "idle",
    lastSync: Math.floor(Date.now() / 1000) - 40,
    error: null,
    files: 128,
    folders: [],
    activity: [
      { path: "Projekte/Angebot Müller.docx", kind: "upload", at: Math.floor(Date.now() / 1000) - 60 },
      { path: "Rechnungen/2026-11.pdf", kind: "download", at: Math.floor(Date.now() / 1000) - 600 },
      { path: "Notizen alt.txt", kind: "delete-remote", at: Math.floor(Date.now() / 1000) - 3600 },
    ],
  },
  defaultRoot: "C:\\Users\\Niklas\\Ondura",
  autostartSupported: true,
  profile: [
    ["desktop", "Desktop", "C:\\Users\\Niklas\\Desktop"],
    ["documents", "Dokumente", "C:\\Users\\Niklas\\Documents"],
    ["pictures", "Bilder", "C:\\Users\\Niklas\\Pictures"],
  ],
};

const driveInfo = (): Promise<DriveInfo> => (isTauri ? invoke<DriveInfo>("drive_info") : Promise.resolve(structuredClone(demo)));
async function configure(config: DriveConfig) {
  if (isTauri) await invoke("drive_configure", { config });
  else demo = { ...demo, config };
}
const syncNow = () => (isTauri ? invoke("drive_sync_now") : Promise.resolve());
const openFolder = (path?: string) => (isTauri ? invoke("drive_open", { path: path ?? null }) : Promise.resolve());

async function chooseFolder(): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title: tl("Speicherort des Ondura-Ordners") });
  return typeof r === "string" ? r : null;
}

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100vh", background: tokens.colorNeutralBackground2 },
  body: { flex: 1, overflowY: "auto", padding: "20px 24px 28px", display: "flex", flexDirection: "column", gap: "16px" },
  card: { background: tokens.colorNeutralBackground1, borderRadius: tokens.borderRadiusXLarge, boxShadow: tokens.shadow4, padding: "18px 20px", display: "flex", flexDirection: "column", gap: "12px" },
  hero: { display: "flex", alignItems: "center", gap: "16px" },
  heroIcon: { fontSize: "48px", flexShrink: 0 },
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
  activity: { display: "flex", alignItems: "center", gap: "10px", padding: "5px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ":last-child": { borderBottom: "none" } },
  activityIcon: { fontSize: "16px", flexShrink: 0, color: tokens.colorNeutralForeground3 },
  activityName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  empty: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "14px", padding: "24px", textAlign: "center" },
  setup: { display: "flex", flexDirection: "column", gap: "6px" },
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
  const s = useStyles();
  const [accounts, setAccounts] = useState<OnduraAccount[] | undefined>(undefined);
  const [info, setInfo] = useState<DriveInfo | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const save = async (config: DriveConfig) => {
    try {
      await configure(config);
      setInfo(await driveInfo());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const header = <SuiteHeader appName={tl("Drive")} logo="/drive.svg" />;
  if (accounts === undefined || !info) return <div className={s.root}>{header}</div>;
  const account = accounts.find((a) => a.key === info.config.account) ?? null;

  if (!accounts.length)
    return (
      <div className={s.root}>
        {header}
        <div className={s.empty}>
          <img src="/drive.svg" alt="" width={72} height={72} />
          <Text size={500} weight="semibold">
            {tl("Ondura Drive")}
          </Text>
          <Text style={{ maxWidth: 420 }}>{tl("Ihre Dateien auf dem Ondura Server – auf diesem Computer immer aktuell, auch ohne Verbindung. Melden Sie sich dazu mit Ihrem Ondura-Konto an.")}</Text>
          <Button appearance="primary" onClick={() => setSignIn(true)}>
            {tl("Mit Ondura-Konto anmelden")}
          </Button>
        </div>
        <CloudSignInDialog open={signIn} initial="ondura" onClose={() => setSignIn(false)} onSignedIn={() => window.dispatchEvent(new Event("ondura-accounts-changed"))} />
      </div>
    );

  if (!account)
    return (
      <div className={s.root}>
        {header}
        <div className={s.body}>
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          <Setup info={info} accounts={accounts} onStart={save} />
        </div>
      </div>
    );

  const { config, status } = info;
  const root = config.root ?? info.defaultRoot;
  const [Icon, iconClass, title] =
    status.state === "syncing"
      ? [CloudSync48Regular, s.busy, tl("Wird synchronisiert …")]
      : status.state === "paused"
        ? [CloudOff48Regular, s.muted, tl("Synchronisierung angehalten")]
        : status.state === "error"
          ? [CloudDismiss48Regular, s.bad, tl("Nicht alles konnte synchronisiert werden")]
          : status.state === "off"
            ? [CloudOff48Regular, s.muted, tl("Synchronisierung startet …")]
            : [CloudCheckmark48Regular, s.ok, tl("Ihre Dateien sind synchronisiert")];
  const subtitle = status.state === "error" && status.error ? status.error : [status.files ? tl("{0} Dateien", status.files) : "", status.lastSync ? tl("Zuletzt synchronisiert {0}", ago(status.lastSync)) : ""].filter(Boolean).join(" · ");

  return (
    <div className={s.root}>
      {header}
      <div className={s.body}>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        <section className={s.card}>
          <div className={s.hero}>
            {status.state === "syncing" ? <Spinner size="huge" className={s.heroIcon} /> : <Icon className={mergeClasses(s.heroIcon, iconClass)} />}
            <div className={s.heroText}>
              <Text size={500} weight="semibold">
                {title}
              </Text>
              <Text className={s.muted}>{subtitle}</Text>
              <Text className={s.muted} size={200}>
                {account.email} · {account.server.replace(/^https?:\/\//, "")}
              </Text>
            </div>
          </div>
          <div className={s.actions}>
            <Button appearance="primary" icon={<FolderOpen20Regular />} onClick={() => void openFolder().catch((e) => setError(errorMessage(e)))}>
              {tl("Ondura-Ordner öffnen")}
            </Button>
            <Button icon={<ArrowSync20Regular />} disabled={config.paused || status.state === "syncing"} onClick={() => void syncNow()}>
              {tl("Jetzt synchronisieren")}
            </Button>
            <Button icon={config.paused ? <Play20Regular /> : <Pause20Regular />} onClick={() => void save({ ...config, paused: !config.paused })}>
              {config.paused ? tl("Fortsetzen") : tl("Anhalten")}
            </Button>
          </div>
        </section>

        <section className={s.card}>
          <Text className={s.heading}>{tl("Ordner auf diesem Computer sichern")}</Text>
          <Text className={s.muted} size={200}>
            {tl("Desktop, Dokumente und Bilder bleiben, wo sie sind, und werden zusätzlich in Ihrem Ondura Drive gespeichert – auf jedem Ihrer Computer gleich.")}
          </Text>
          <FolderRow icon={<FolderOpen20Regular />} name={tl("Ondura-Ordner")} path={root} onOpen={() => void openFolder(root)} />
          {info.profile.map(([id, name, path]) => {
            const Icon = PROFILE_ICONS[id as ProfileId];
            const on = config[id as ProfileId];
            return (
              <FolderRow
                key={id}
                icon={<Icon />}
                name={PROFILE_LABELS[id as ProfileId]()}
                path={on ? tl("{0} ↔ Ondura Drive/{1}", path, name) : path}
                onOpen={on ? () => void openFolder(path) : undefined}
                action={<Switch checked={on} aria-label={PROFILE_LABELS[id as ProfileId]()} onChange={(_, d) => void save({ ...config, [id]: d.checked })} />}
              />
            );
          })}
        </section>

        <section className={s.card}>
          <Text className={s.heading}>{tl("Letzte Aktivität")}</Text>
          {status.activity.length === 0 ? (
            <Text className={s.muted}>{tl("Noch keine Änderungen.")}</Text>
          ) : (
            <div>
              {status.activity.slice(0, 20).map((a, i) => (
                <div key={`${a.at}-${i}`} className={s.activity}>
                  <ActivityIcon kind={a.kind} />
                  <Tooltip content={a.path} relationship="description">
                    <span className={s.activityName}>{a.path.split("/").pop()}</span>
                  </Tooltip>
                  <Text size={200} className={s.muted}>
                    {ACTIVITY[a.kind]()} · {ago(a.at)}
                  </Text>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={s.card}>
          <Text className={s.heading}>{tl("Einstellungen")}</Text>
          {info.autostartSupported && <Switch checked={config.autostart} label={tl("Ondura Drive bei der Anmeldung am Computer starten")} onChange={(_, d) => void save({ ...config, autostart: d.checked })} />}
          <div className={s.actions}>
            <Button
              onClick={async () => {
                const folder = await chooseFolder();
                if (folder && folder !== root) await save({ ...config, root: folder });
              }}
            >
              {tl("Speicherort ändern …")}
            </Button>
            <Button onClick={() => void save({ ...config, account: null })}>{tl("Synchronisierung beenden")}</Button>
          </div>
          <Text className={s.muted} size={200}>
            {tl("Beim Beenden der Synchronisierung bleiben die Dateien auf diesem Computer und im Ondura Drive erhalten.")}
          </Text>
        </section>
      </div>
    </div>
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
      <section className={s.card}>
        <div className={s.hero}>
          <img src="/drive.svg" alt="" width={48} height={48} />
          <div className={s.heroText}>
            <Text size={500} weight="semibold">
              {tl("Ondura Drive einrichten")}
            </Text>
            <Text className={s.muted}>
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
      <section className={s.card}>
        <Text className={s.heading}>{tl("Ordner auf diesem Computer sichern")}</Text>
        <Text className={s.muted} size={200}>
          {tl("Die gewählten Ordner bleiben, wo sie sind, und werden in Ihrem Ondura Drive gespeichert. So sind sie geschützt und auf Ihren anderen Computern verfügbar.")}
        </Text>
        <div className={s.setup}>
          {info.profile.map(([id, name, path]) => (
            <Checkbox
              key={id}
              checked={folders[id as ProfileId]}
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
