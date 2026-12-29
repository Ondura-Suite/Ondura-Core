import { StrictMode, Suspense, lazy, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { FluentProvider, Toaster } from "@fluentui/react-components";
import { MailWindow } from "./apps/mailwindow/MailWindow";
import { MessageWindow } from "./apps/mail/MessageWindow";
import { isMailModule, suiteApp } from "./suite";
import { ComingSoon, Launcher } from "./apps/launcher/Launcher";
import { THEME_KEYS, ThemeModeContext, accentColor, loadAccent, loadThemeChoice, saveAccent, saveThemeChoice, systemMode, themeFor, toneOf, type ThemeChoice, type ThemeMode, type ThemeState } from "./shell/theme";
import { glassStyleHooks } from "./shell/glassHooks";
import { announceLook, onLookAnnounced, pullLook, pushLook, type Look } from "./shell/lookSync";
import { TOASTER_ID } from "./shell/notify";
import { ContextMenuHost } from "./shell/contextMenu";
import { PasswordPromptHost } from "./shell/password";
import { CropPictureHost } from "./shell/cropPicture";
import { ConfirmHost } from "./shell/confirm";
import { DropReporter, guardFileDrops } from "./shell/fileDrop";
import { guardWheelZoom } from "./shell/wheelZoom";
import { fade, startMotion } from "./shell/motion";
import "./styles.css";
import { tl } from "./lib/i18n";

// Office apps are loaded on demand so Ondura Mail starts fast.
const TextApp = lazy(() => import("./apps/text/TextApp").then((m) => ({ default: m.TextApp })));
const PdfApp = lazy(() => import("./apps/pdf/PdfApp").then((m) => ({ default: m.PdfApp })));
const SlidesApp = lazy(() => import("./apps/slides/SlidesApp").then((m) => ({ default: m.SlidesApp })));
const NotesApp = lazy(() => import("./apps/notes/NotesApp").then((m) => ({ default: m.NotesApp })));
const PlannerApp = lazy(() => import("./apps/planner/PlannerApp").then((m) => ({ default: m.PlannerApp })));
const DiagramApp = lazy(() => import("./apps/diagram/DiagramApp").then((m) => ({ default: m.DiagramApp })));
const MeetApp = lazy(() => import("./apps/meet/MeetApp").then((m) => ({ default: m.MeetApp })));
const RingWindow = lazy(() => import("./apps/meet/RingWindow").then((m) => ({ default: m.RingWindow })));
const NoticeWindow = lazy(() => import("./apps/meet/NoticeWindow").then((m) => ({ default: m.NoticeWindow })));
const ShareBar = lazy(() => import("./apps/meet/ShareBar").then((m) => ({ default: m.ShareBar })));
const SitesApp = lazy(() => import("./apps/sites/SitesApp").then((m) => ({ default: m.SitesApp })));
const DriveApp = lazy(() => import("./apps/drive/DriveApp").then((m) => ({ default: m.DriveApp })));
const FormsApp = lazy(() => import("./apps/forms/FormsApp").then((m) => ({ default: m.FormsApp })));
const ArchiveApp = lazy(() => import("./apps/archive/ArchiveApp").then((m) => ({ default: m.ArchiveApp })));
const SheetsApp = lazy(() => import("./apps/sheets/SheetsApp").then((m) => ({ default: m.SheetsApp })));

/**
 * App id and optional module: `#/mail/calendar` in the browser, or
 * `__ONDURA_APP__` / `__ONDURA_MODULE__` injected per window by the Rust side.
 */
function useRoute(): string[] {
  // Desktop: the Rust side injects `__ONDURA_APP__` per window. Browser/dev: `#/mail`.
  const read = () => {
    const w = window as { __ONDURA_APP__?: string; __ONDURA_MODULE__?: string };
    const parts = window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (parts.length) return parts;
    return [w.__ONDURA_APP__ || "home", w.__ONDURA_MODULE__ ?? ""].filter(Boolean);
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

/**
 * Apps that carry their own colour through the whole UI: the editors, whose
 * colour says what kind of document is open. Mail, Meet, Drive, Sites and
 * the start page use the accent colour chosen in the settings.
 */
const OWN_COLOR = new Set(["text", "sheets", "slides", "pdf", "notes", "planner", "diagram", "forms"]);

function Root() {
  const [choice, setChoiceState] = useState<ThemeChoice>(loadThemeChoice);
  const [sysMode, setSysMode] = useState<ThemeMode>(systemMode);
  const [accentId, setAccentState] = useState(loadAccent);
  const mode: ThemeMode = choice === "system" ? sysMode : choice;
  // Follow the system's light/dark switch, and changes made in other windows.
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSys = () => fade(() => setSysMode(systemMode()));
    mq?.addEventListener("change", onSys);
    const onStorage = (e: StorageEvent) => {
      if (e.key && !THEME_KEYS.includes(e.key)) return;
      fade(() => {
        setChoiceState(loadThemeChoice());
        setAccentState(loadAccent());
      });
    };
    window.addEventListener("storage", onStorage);
    return () => {
      mq?.removeEventListener("change", onSys);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  // The look of the Ondura account (shell/lookSync.ts): taken over at the
  // start, when the window comes to the front, every minute while it has
  // the focus and after a sign-in; changes of the other apps' windows.
  useEffect(() => {
    const current = (): Look => ({ choice: loadThemeChoice(), accent: loadAccent() });
    const apply = (l: Look) => {
      const old = current();
      saveThemeChoice(l.choice);
      saveAccent(l.accent);
      const show = () => {
        setChoiceState(l.choice);
        setAccentState(l.accent);
      };
      if (old.choice !== l.choice || old.accent !== l.accent) fade(show);
      else show();
    };
    const pull = (force = false) => void pullLook(current, apply, force);
    const onFocus = () => pull();
    const onVisible = () => !document.hidden && pull();
    const onAccounts = () => pull(true);
    const onStorage = (e: StorageEvent) => e.key === "ondura.accounts.changed" && pull(true);
    const off = onLookAnnounced(apply);
    pull(true);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("ondura-accounts-changed", onAccounts);
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(() => document.hasFocus() && pull(), 60_000);
    return () => {
      off();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("ondura-accounts-changed", onAccounts);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(timer);
    };
  }, []);
  const [route0, sub] = useRoute();
  // Calendar, contacts and tasks live inside Ondura Mail (old links: `#/calendar`).
  const route = isMailModule(route0) ? "mail" : route0;
  // The office apps carry their own colour through the whole UI; Mail and
  // the shell the accent colour picked in the settings.
  const suiteColor = accentColor(accentId);
  const accent = OWN_COLOR.has(route) ? (suiteApp(route)?.color ?? suiteColor) : suiteColor;
  const module = isMailModule(route0) && route0 !== "mail" ? route0 : sub;
  const ctx = useMemo<ThemeState>(() => {
    // A choice made here: to the other apps and to the Ondura account.
    const chosen = (l: Look) => {
      announceLook(l);
      void pushLook(l);
    };
    const setChoice = (c: ThemeChoice) => {
      saveThemeChoice(c);
      fade(() => setChoiceState(c));
      chosen({ choice: c, accent: accentId });
    };
    return {
      mode,
      toggle: () => setChoice(mode === "dark" ? "light" : "dark"),
      choice,
      setChoice,
      accent: accentId,
      setAccent: (id: string) => {
        saveAccent(id);
        fade(() => setAccentState(id));
        chosen({ choice, accent: id });
      },
    };
  }, [mode, choice, accentId]);

  useEffect(() => {
    if (route !== "mail" && route !== "message" && !OWN_COLOR.has(route)) document.title = route === "home" ? tl("Ondura") : suiteApp(route)?.name ?? tl("Ondura");
    document.documentElement.style.colorScheme = mode;
    document.documentElement.classList.toggle("dark", mode === "dark");
    const tone = toneOf(accent);
    document.documentElement.style.setProperty("--nx-tint", tone.base);
    document.documentElement.style.setProperty("--nx-light", tone.light);
    document.documentElement.style.setProperty("--nx-deep", tone.deep);
  }, [route, mode, accent]);

  let page;
  switch (route) {
    case "mail":
      page = <MailWindow initial={module} />;
      break;
    case "text":
      page = (
        <Suspense fallback={null}>
          <TextApp />
        </Suspense>
      );
      break;
    case "sheets":
      page = (
        <Suspense fallback={null}>
          <SheetsApp />
        </Suspense>
      );
      break;
    case "slides":
      page = (
        <Suspense fallback={null}>
          <SlidesApp />
        </Suspense>
      );
      break;
    case "pdf":
      page = (
        <Suspense fallback={null}>
          <PdfApp />
        </Suspense>
      );
      break;
    case "notes":
      page = (
        <Suspense fallback={null}>
          <NotesApp />
        </Suspense>
      );
      break;
    case "planner":
      page = (
        <Suspense fallback={null}>
          <PlannerApp />
        </Suspense>
      );
      break;
    case "diagram":
      page = (
        <Suspense fallback={null}>
          <DiagramApp />
        </Suspense>
      );
      break;
    case "meet":
      page = (
        <Suspense fallback={null}>
          <MeetApp />
        </Suspense>
      );
      break;
    case "meet-chat":
      // One conversation popped out into its own window (windows.rs).
      page = (
        <Suspense fallback={null}>
          <MeetApp only={Number(sub) || undefined} />
        </Suspense>
      );
      break;
    case "meet-ring":
      // A call coming in, in the corner of the screen (call_popup.rs).
      page = (
        <Suspense fallback={null}>
          <RingWindow />
        </Suspense>
      );
      break;
    case "meet-share":
      // The bar at the top of the screen while sharing it (share_bar.rs).
      page = (
        <Suspense fallback={null}>
          <ShareBar />
        </Suspense>
      );
      break;
    case "meet-note":
      // A new message or a meeting that started, in the corner of the screen (meet_notice.rs).
      page = (
        <Suspense fallback={null}>
          <NoticeWindow />
        </Suspense>
      );
      break;
    case "sites":
      page = (
        <Suspense fallback={null}>
          <SitesApp />
        </Suspense>
      );
      break;
    case "drive":
      page = (
        <Suspense fallback={null}>
          <DriveApp />
        </Suspense>
      );
      break;
    case "forms":
      page = (
        <Suspense fallback={null}>
          <FormsApp />
        </Suspense>
      );
      break;
    case "archive":
      page = (
        <Suspense fallback={null}>
          <ArchiveApp />
        </Suspense>
      );
      break;
    case "message":
      // A message opened in its own window (`__ONDURA_MODULE__` is its id).
      page = <MessageWindow messageId={decodeURIComponent(sub ?? "")} />;
      break;
    case "home":
      page = <Launcher />;
      break;
    default:
      page = <ComingSoon appId={route} />;
  }

  return (
    <ThemeModeContext.Provider value={ctx}>
      <FluentProvider theme={themeFor(accent, mode)} customStyleHooks_unstable={glassStyleHooks} style={{ height: "100%" }}>
        {page}
        <Toaster toasterId={TOASTER_ID} position="bottom-end" />
        <ContextMenuHost />
        <DropReporter />
        <PasswordPromptHost />
        <CropPictureHost />
        <ConfirmHost />
      </FluentProvider>
    </ThemeModeContext.Provider>
  );
}

guardFileDrops();
guardWheelZoom();
startMotion();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
