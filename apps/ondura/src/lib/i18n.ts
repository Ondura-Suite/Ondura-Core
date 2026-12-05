// User interface language. German is the source language: the German text
// is the key, the catalogs in src/locales map it to the other languages
// (missing entries fall back to German). Only the catalog of the active
// language is loaded, before the first module that uses tl() runs. The
// language is fixed for the lifetime of a window: a change applies to
// windows opened afterwards and, after a reload, to the current one.
//
// Placeholders: tl("Seite {0} von {1}", page, total).

export type Lang = "de" | "en" | "fr" | "es" | "it" | "nl" | "pt" | "pl" | "cs" | "ru" | "uk" | "tr" | "sv" | "da" | "nb" | "fi";
export type LangChoice = Lang | "system";

/** All languages the suite knows, in their own names. */
const ALL_LANGUAGES: { id: Lang; name: string }[] = [
  { id: "de", name: "Deutsch" },
  { id: "en", name: "English" },
  { id: "fr", name: "Français" },
  { id: "es", name: "Español" },
  { id: "it", name: "Italiano" },
  { id: "nl", name: "Nederlands" },
  { id: "pt", name: "Português" },
  { id: "pl", name: "Polski" },
  { id: "cs", name: "Čeština" },
  { id: "ru", name: "Русский" },
  { id: "uk", name: "Українська" },
  { id: "tr", name: "Türkçe" },
  { id: "sv", name: "Svenska" },
  { id: "da", name: "Dansk" },
  { id: "nb", name: "Norsk bokmål" },
  { id: "fi", name: "Suomi" },
];

const STORAGE_KEY = "ondura.lang";
// Each catalog is a chunk of its own, loaded when its language is used.
const CATALOGS = import.meta.glob<Record<string, string>>(["../locales/*.json", "!../locales/same.json"], { import: "default" });
const DEFAULT_LOCALE: Record<Lang, string> = {
  de: "de-DE", en: "en-US", fr: "fr-FR", es: "es-ES", it: "it-IT", nl: "nl-NL", pt: "pt-PT", pl: "pl-PL",
  cs: "cs-CZ", ru: "ru-RU", uk: "uk-UA", tr: "tr-TR", sv: "sv-SE", da: "da-DK", nb: "nb-NO", fi: "fi-FI",
};
/** Languages offered: German and those with a catalog. */
export const LANGUAGES = ALL_LANGUAGES.filter((l) => l.id === "de" || `../locales/${l.id}.json` in CATALOGS);
const offered = (v: unknown): v is Lang => LANGUAGES.some((l) => l.id === v);

// Norwegian system settings often say "no" (or "nn"); both read Bokmål here.
const ALIAS: Record<string, Lang> = { no: "nb", nn: "nb" };

const baseOf = (l: string): string => { const b = l.slice(0, 2).toLowerCase(); return ALIAS[b] ?? b; };

function systemLanguages(): readonly string[] {
  try {
    return navigator.languages?.length ? navigator.languages : [navigator.language];
  } catch {
    return [];
  }
}

/** The stored choice ("system" if none). */
export function languageChoice(): LangChoice {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return offered(v) ? v : "system";
  } catch {
    return "system";
  }
}

function detect(): { lang: Lang; locale: string } {
  // Tests run against the German source texts.
  if (import.meta.env?.VITEST) return { lang: "de", locale: DEFAULT_LOCALE.de };
  const choice = languageChoice();
  const system = systemLanguages();
  if (offered(choice)) {
    // Keep the user's region (de-AT, en-GB, fr-CH …) when it matches.
    const regional = system.find((l) => l.toLowerCase().startsWith(choice + "-"));
    return { lang: choice, locale: regional ?? DEFAULT_LOCALE[choice] };
  }
  for (const l of system) {
    const base = baseOf(l);
    if (offered(base)) return { lang: base, locale: l.includes("-") ? l : DEFAULT_LOCALE[base] };
  }
  return { lang: "en", locale: DEFAULT_LOCALE.en };
}

const detected = detect();
/** Active language of this window. */
export const LANG: Lang = detected.lang;
/** BCP 47 locale for dates and numbers (e.g. LOCALE). */
export const LOCALE: string = detected.locale;

async function loadCatalog(lang: Lang): Promise<Record<string, string> | null> {
  const load = lang === "de" ? undefined : CATALOGS[`../locales/${lang}.json`];
  if (!load) return null;
  try {
    return await load();
  } catch {
    return null; // a missing chunk leaves the German texts
  }
}
const catalog = await loadCatalog(LANG);

// Shortcut labels on macOS: "Strg+C" → "⌘C".
const MAC = typeof navigator !== "undefined" && /Mac/.test(`${navigator.platform} ${navigator.userAgent}`);
const macKeys = (s: string) => (MAC ? s.replace(/\b(Strg|Ctrl)\+/g, "⌘").replace(/\b(Umschalt|Shift|Maj)\+/g, "⇧") : s);

/** Translates a German UI text; `{0}`, `{1}` … are replaced by `args`. */
export function tl(text: string, ...args: unknown[]): string {
  const s = macKeys(catalog?.[text] ?? text);
  return args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : s;
}

/**
 * Translates a text with a context, for words with different meanings
 * (tlc("app", "Tabellen") is the app name "Sheets", tl("Tabellen") "Tables").
 * Catalog key: `<context>\u0004<text>`.
 */
export function tlc(context: string, text: string, ...args: unknown[]): string {
  const s = catalog?.[`${context}\u0004${text}`] ?? text;
  return args.length ? tl(s, ...args) : s;
}

/** Stores the language choice (applies to windows opened from now on). */
export function setLanguage(choice: LangChoice) {
  try {
    if (choice === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    /* storage unavailable */
  }
}

/** Language that `choice` resolves to on this system. */
export function resolveLanguage(choice: LangChoice): Lang {
  if (offered(choice)) return choice;
  for (const l of systemLanguages()) {
    const base = baseOf(l);
    if (offered(base)) return base;
  }
  return "en";
}

if (typeof document !== "undefined") document.documentElement.lang = LANG;

// Backend messages (errors, notifications, tray) in the same language.
if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
  void import("@tauri-apps/api/core").then(({ invoke }) => invoke("set_language", { lang: LANG })).catch(() => undefined);
}
