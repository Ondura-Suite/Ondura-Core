import { useEffect, useState, type ReactNode } from "react";
import { OnduraBell } from "./onduraBell";
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { SearchBox } from "./SearchBox";
import { ArrowDownload20Regular, ArrowSync20Regular, DarkTheme20Regular, QuestionCircle20Regular, Settings20Regular } from "@fluentui/react-icons";
import { api, isTauri } from "../lib/api";
import { AboutDialog } from "./about";
import { IS_MAC } from "../lib/platform";
import { LanguageDialog } from "./language";
import { AppearanceDialog } from "./appearance";
import { UpdateDialog, checkForUpdates, installUpdate, openUpdateDialog, useAutoUpdateCheck, useUpdates } from "./updates";
import { useThemeMode } from "./theme";
import { tl, tlc } from "../lib/i18n";
import { AccountButton } from "./accountMenu";
import { ManagedUpdatesQuestion } from "./managedUpdates";

// The window has no native decorations (see src-tauri/src/windows.rs): this
// header is the title bar. Empty parts carry
// `data-tauri-drag-region`, so the window can be dragged and double-clicked
// to maximise there.

const useStyles = makeStyles({
  bar: { height: "48px", flexShrink: 0, display: "flex", alignItems: "center", gap: "4px", backgroundColor: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1, userSelect: "none" },
  logoCell: { width: "56px", flexShrink: 0, display: "flex", justifyContent: "center", alignItems: "center", height: "100%" },
  logo: { width: "22px", height: "22px", display: "block", pointerEvents: "none" },
  title: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400, color: tokens.colorNeutralForeground1, paddingRight: "24px", whiteSpace: "nowrap", height: "100%", display: "flex", alignItems: "center" },
  search: { width: "min(360px, 30vw)", maxWidth: "unset", backgroundColor: tokens.colorNeutralBackground1 },
  drag: { flex: 1, height: "100%", minWidth: "24px" },
  center: { maxWidth: "40vw", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: tokens.fontSizeBase300, color: tokens.colorNeutralForeground2, height: "100%", display: "flex", alignItems: "center" },
  icon: { minWidth: "32px", color: tokens.colorNeutralForeground2 },
  controls: { display: "flex", height: "100%", marginLeft: "8px" },
  control: {
    width: "46px",
    height: "100%",
    border: "none",
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "default",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
    ":active": { backgroundColor: tokens.colorSubtleBackgroundPressed },
  },
  close: { ":hover": { backgroundColor: "#c42b1c", color: "#fff" }, ":active": { backgroundColor: "#b22a1b", color: "#fff" } },
  dark: { color: "#fff", ":hover": { backgroundColor: "rgba(255,255,255,0.1)" }, ":active": { backgroundColor: "rgba(255,255,255,0.16)" } },
});

export interface SuiteHeaderProps {
  appName: string;
  /** Logo in `public/` shown above the app rail. */
  logo?: string;
  searchPlaceholder?: string;
  onSearch?: (query: string) => void;
  userName?: string;
  extra?: ReactNode;
  onSettings?: () => void;
  /** Centred text, e.g. the document name in the office apps. */
  center?: ReactNode;
}

export function SuiteHeader({ appName, logo = "/mail.svg", searchPlaceholder, onSearch, userName, extra, onSettings, center }: SuiteHeaderProps) {
  const s = useStyles();
  const { toggle, mode } = useThemeMode();
  const updates = useUpdates();
  const [about, setAbout] = useState(false);
  const [language, setLanguageOpen] = useState(false);
  const [appearance, setAppearanceOpen] = useState(false);
  useAutoUpdateCheck();
  const [version, setVersion] = useState(__ONDURA_VERSION__);
  useEffect(() => {
    if (isTauri) void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion().then(setVersion));
  }, []);
  return (
    <header className={s.bar} data-tauri-drag-region style={IS_MAC && isTauri ? { paddingLeft: 72 } : undefined}>
      <span className={s.logoCell} data-tauri-drag-region>
        <img className={s.logo} src={logo} alt="" />
      </span>
      <span className={s.title} data-tauri-drag-region>
        {appName}
      </span>
      {onSearch && <SearchBox className={s.search} size="medium" placeholder={searchPlaceholder ?? tl("Suchen")} onChange={(_, d) => onSearch(d.value)} />}
      <div className={s.drag} data-tauri-drag-region />
      {center && (
        <div className={s.center} data-tauri-drag-region>
          {center}
        </div>
      )}
      {center && <div className={s.drag} data-tauri-drag-region />}
      {extra}
      <Tooltip content={mode === "dark" ? tl("Helles Design") : tl("Dunkles Design")} relationship="label">
        <Button appearance="subtle" className={s.icon} icon={<DarkTheme20Regular />} onClick={toggle} />
      </Tooltip>
      {onSettings && (
        <Tooltip content={tl("Einstellungen")} relationship="label">
          <Button appearance="subtle" className={s.icon} icon={<Settings20Regular />} onClick={onSettings} />
        </Tooltip>
      )}
      {updates.status === "ready" && updates.info && (
        <Tooltip content={tl("Ondura {0} ist geladen – zum Installieren neu starten", updates.info.version)} relationship="label">
          <Button appearance="primary" size="small" icon={<ArrowSync20Regular />} onClick={() => void installUpdate()} style={{ marginRight: 4 }}>
            {tlc("update", "Neu starten")}
          </Button>
        </Tooltip>
      )}
      {(updates.status === "available" || updates.status === "downloading") && updates.info && (
        <Tooltip content={updates.status === "downloading" ? tl("Ondura {0} wird geladen …", updates.info.version) : tl("Ondura {0} ist verfügbar", updates.info.version)} relationship="label">
          <Button appearance={updates.status === "downloading" ? "subtle" : "primary"} size="small" icon={<ArrowDownload20Regular />} onClick={() => openUpdateDialog()} style={{ marginRight: 4 }}>
            {tl("Update")}
          </Button>
        </Tooltip>
      )}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Tooltip content={tl("Hilfe")} relationship="label">
            <Button appearance="subtle" className={s.icon} icon={<QuestionCircle20Regular />} />
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem onClick={() => void api.openExternal("https://ondura.mirranet.de")}>{tl("Hilfe und Website")}</MenuItem>
            {isTauri && <MenuItem onClick={() => void checkForUpdates(true)}>{tl("Nach Updates suchen …")}</MenuItem>}
            <MenuItem onClick={() => setAppearanceOpen(true)}>{tl("Darstellung …")}</MenuItem>
            <MenuItem onClick={() => setLanguageOpen(true)}>
              {tl("Sprache …")} <span lang="en">(Language)</span>
            </MenuItem>
            <MenuItem onClick={() => setAbout(true)}>
              {tl("Über Ondura")} {version}
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
      <UpdateDialog />
      <ManagedUpdatesQuestion />
      <LanguageDialog open={language} onClose={() => setLanguageOpen(false)} />
      <AppearanceDialog open={appearance} onClose={() => setAppearanceOpen(false)} />
      <AboutDialog open={about} version={version} onClose={() => setAbout(false)} />
      <OnduraBell />
      <AccountButton fallbackName={userName} />
      <WindowControls />
    </header>
  );
}

/** Minimise / maximise / close in the Windows 11 style, for a window's own
 * title bar (`onDark`: on a dark bar, like the call's). */
export function WindowControls({ onDark }: { onDark?: boolean } = {}) {
  const s = useStyles();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const update = () => win.isMaximized().then(setMaximized, () => {});
      await update();
      const u = await win.onResized(update);
      if (disposed) u();
      else unlisten = u;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // macOS keeps its own traffic lights (top left).
  if (!isTauri || IS_MAC) return <span style={{ width: 8 }} />;

  const run = (action: "minimize" | "toggleMaximize" | "close") => void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow()[action]());

  return (
    <div className={s.controls}>
      <button className={mergeClasses(s.control, onDark && s.dark)} aria-label={tl("Minimieren")} title={tl("Minimieren")} onClick={() => run("minimize")}>
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button className={mergeClasses(s.control, onDark && s.dark)} aria-label={maximized ? tl("Wiederherstellen") : tl("Maximieren")} title={maximized ? tl("Wiederherstellen") : tl("Maximieren")} onClick={() => run("toggleMaximize")}>
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <rect x="0.5" y="2.5" width="7" height="7" rx="1" />
            <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <rect x="0.5" y="0.5" width="9" height="9" rx="1" />
          </svg>
        )}
      </button>
      <button className={mergeClasses(s.control, onDark && s.dark, s.close)} aria-label={tl("Schließen")} title={tl("Schließen")} onClick={() => run("close")}>
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
