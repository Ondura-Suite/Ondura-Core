// The applications of Ondura. Every app runs in its own window of the same
// process (`ondura --app <id>`); the installer creates one start menu /
// desktop entry per app. Calendar, contacts and tasks are not apps of their
// own: they are modules inside the Ondura Mail window.

import { createContext, useContext } from "react";
import type { FluentIcon } from "@fluentui/react-icons";
import {
  CalendarLtr24Filled,
  DocumentText24Filled,
  Mail24Filled,
  PeopleTeam24Filled,
  SlideText24Filled,
  DocumentPdf24Filled,
  Notebook24Filled,
  Board24Filled,
  Diagram24Filled,
  Form24Filled,
  Archive24Filled,
  Table24Filled,
  TaskListLtr24Filled,
  VideoChat24Filled,
  CloudSync24Filled,
  GlobeDesktop24Filled,
} from "@fluentui/react-icons";
import { tl, tlc } from "./lib/i18n";
import { TONES } from "./shell/tones";

export interface SuiteApp {
  id: string;
  name: string;
  short: string;
  color: string;
  icon: FluentIcon;
  available: boolean;
  description: string;
  /** Full-colour app icon in `public/` (used instead of the glyph tile). */
  logo?: string;
}

/** Separate applications (own window, own shortcut). */
export const SUITE_APPS: SuiteApp[] = [
  { id: "mail", name: tl("Ondura Mail"), short: tlc("app", "Mail"), color: TONES.mail.base, icon: Mail24Filled, available: true, description: tl("E-Mail, Kalender, Kontakte und Aufgaben"), logo: "/mail.svg" },
  { id: "text", name: tl("Ondura Text"), short: tlc("app", "Text"), color: TONES.text.base, icon: DocumentText24Filled, available: true, description: tl("Textverarbeitung mit Seitenansicht (.docx)"), logo: "/text.svg" },
  { id: "sheets", name: tl("Ondura Tabellen"), short: tlc("app", "Tabellen"), color: TONES.sheets.base, icon: Table24Filled, available: true, description: tl("Tabellenkalkulation (.xlsx)"), logo: "/sheets.svg" },
  { id: "slides", name: tl("Ondura Präsentation"), short: tlc("app", "Präsentation"), color: TONES.slides.base, icon: SlideText24Filled, available: true, description: tl("Präsentationen (.pptx)"), logo: "/slides.svg" },
  { id: "pdf", name: tl("Ondura PDF"), short: tlc("app", "PDF"), color: TONES.pdf.base, icon: DocumentPdf24Filled, available: true, description: tl("PDF anzeigen, bearbeiten und signieren"), logo: "/pdf.svg" },
  { id: "notes", name: tl("Ondura Notizen"), short: tlc("app", "Notizen"), color: TONES.notes.base, icon: Notebook24Filled, available: true, description: tl("Notizbücher – lokal, auf dem Ondura Server oder in OneNote"), logo: "/notes.svg" },
  { id: "planner", name: tl("Ondura Planer"), short: tlc("app", "Planer"), color: TONES.planner.base, icon: Board24Filled, available: true, description: tl("Pläne und Aufgaben – lokal, auf dem Ondura Server oder in Microsoft Planner"), logo: "/planner.svg" },
  { id: "diagram", name: tl("Ondura Diagramme"), short: tlc("app", "Diagramme"), color: TONES.diagram.base, icon: Diagram24Filled, available: true, description: tl("Flussdiagramme und Pläne (.drawio)"), logo: "/diagram.svg" },
  { id: "meet", name: tl("Ondura Meet"), short: tlc("app", "Meet"), color: TONES.meet.base, icon: VideoChat24Filled, available: true, description: tl("Chats, Anrufe und Besprechungen mit dem Ondura-Konto"), logo: "/meet.svg" },
  { id: "sites", name: tl("Ondura Sites"), short: tlc("app", "Sites"), color: TONES.sites.base, icon: GlobeDesktop24Filled, available: true, description: tl("Team-Websites mit Seiten, Listen, Dokumenten und Terminen"), logo: "/sites.svg" },
  { id: "drive", name: tl("Ondura Drive"), short: tlc("app", "Drive"), color: TONES.drive.base, icon: CloudSync24Filled, available: true, description: tl("Dateien und Ordner des Computers mit dem Ondura-Konto synchronisieren"), logo: "/drive.svg" },
  { id: "forms", name: tl("Ondura Formulare"), short: tlc("app", "Formulare"), color: TONES.forms.base, icon: Form24Filled, available: true, description: tl("Umfragen und Formulare erstellen und auswerten"), logo: "/forms.svg" },
  { id: "archive", name: tl("Ondura Archiv"), short: tlc("app", "Archiv"), color: TONES.archive.base, icon: Archive24Filled, available: true, description: tl("Dokumentenarchiv auf dem Ondura Server, das selbst zuordnen lernt"), logo: "/archive.svg" },
];

export type MailModule = "mail" | "calendar" | "contacts" | "tasks";

/** Modules inside the Ondura Mail window, switched from the app rail. */
export const MAIL_MODULES: SuiteApp[] = [
  { id: "mail", name: tl("E-Mail"), short: tl("E-Mail"), color: TONES.mail.base, icon: Mail24Filled, available: true, description: tl("E-Mail für Microsoft 365, Exchange und IMAP"), logo: "/mail.svg" },
  { id: "calendar", name: tl("Kalender"), short: tl("Kalender"), color: TONES.calendar.base, icon: CalendarLtr24Filled, available: true, description: tl("Termine und Besprechungen"), logo: "/symbols/calendar.svg" },
  { id: "contacts", name: tl("Kontakte"), short: tl("Kontakte"), color: TONES.contacts.base, icon: PeopleTeam24Filled, available: true, description: tl("Adressbuch für alle Konten"), logo: "/symbols/contacts.svg" },
  { id: "tasks", name: tl("Aufgaben"), short: tl("Aufgaben"), color: TONES.tasks.base, icon: TaskListLtr24Filled, available: true, description: tl("To-dos und Erinnerungen"), logo: "/symbols/tasks.svg" },
];

export function isMailModule(id: string): id is MailModule {
  return MAIL_MODULES.some((m) => m.id === id);
}

export function suiteApp(id: string): SuiteApp | undefined {
  return SUITE_APPS.find((a) => a.id === id) ?? (isMailModule(id) ? SUITE_APPS[0] : undefined);
}

export interface MailWindowContextValue {
  module: MailModule;
  setModule: (m: MailModule) => void;
}

/** Set by the Ondura Mail window; lets the app rail switch modules in place. */
export const MailWindowContext = createContext<MailWindowContextValue | null>(null);

export function useMailWindow(): MailWindowContextValue | null {
  return useContext(MailWindowContext);
}

/** `true` while the given module is the visible one (hidden modules stay mounted). */
export function useModuleActive(module: MailModule): boolean {
  const ctx = useContext(MailWindowContext);
  return !ctx || ctx.module === module;
}

/** App tile: the app's logo, or (modules without one) its glyph in the app colour on a pale tile. */
export function AppTile({ app, size = 32 }: { app: SuiteApp; size?: number }) {
  if (app.logo) return <img src={app.logo} alt="" width={size} height={size} style={{ flexShrink: 0, display: "block" }} />;
  const Icon = app.icon;
  return (
    <span
      style={{
        width: size,
        height: size,
        // 4/64 inset, 15/64 corner radius.
        boxSizing: "border-box",
        padding: size / 16,
        borderRadius: size * (19 / 64),
        background: `color-mix(in srgb, ${app.color} var(--nx-logo-tint, 10%), var(--nx-logo-ground, #fff)) content-box`,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        color: app.color,
        flexShrink: 0,
      }}
    >
      <Icon style={{ fontSize: size * 0.56 }} />
    </span>
  );
}
