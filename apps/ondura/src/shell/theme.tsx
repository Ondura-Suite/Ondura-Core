import { createContext, useContext } from "react";
import { createDarkTheme, createLightTheme, tokens, type BrandVariants, type Theme } from "@fluentui/react-components";
import { TONES, type Tone } from "./tones";

/** The suite's own colour: the blue of the Ondura logo (Mail and the shell). */
export const SUITE_COLOR = TONES.ondura.base;

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;
const mix = (a: string, b: string, t: number) => {
  const x = hex(a);
  const y = hex(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
const rgba = (c: string, alpha: number) => `rgba(${hex(c).join(", ")}, ${alpha})`;

/**
 * Fluent brand ramp from one colour (step 80). Darker steps lean towards a
 * deep ink rather than pure black, lighter ones towards white, so the ramp
 * stays clean for any app colour.
 */
export function brandFrom(base: string): BrandVariants {
  const ramp: Record<number, string> = {};
  for (let step = 10; step <= 160; step += 10) {
    ramp[step] = step < 80 ? mix(base, "#05070d", ((80 - step) / 80) * 0.95) : step > 80 ? mix(base, "#ffffff", ((step - 80) / 80) * 0.94) : base;
  }
  return ramp as BrandVariants;
}

/** The three tones that belong to an app or accent colour. */
export function toneOf(base: string): Tone {
  const known = [...Object.values(TONES), ...ACCENTS.map((a) => a.tone)].find((t) => t.base === base);
  return known ?? { light: mix(base, "#ffffff", 0.4), base, deep: mix(base, "#05070d", 0.35) };
}

// The surfaces are built like the logos: a shape in the app's colour stands
// behind, in front of it a frosted pane it shines through. The window's ground
// (styles.css) is that shape, every panel a pane. Each pane has the same
// recipe, expressed in its shadow token:
//   1. a white rim, brightest at the top left where the light comes from,
//   2. a hairline around it in the app's deep tone, and
//   3. a soft, low, wide shadow in the same tone.
// Large panels deliberately avoid backdrop-filter (costly and pointless over a
// smooth gradient); floating layers (menus, popovers, dialogs) do blur.
const glassLight = ({ base, deep }: Tone): Partial<Theme> => {
  const ink = mix(deep, "#0b1230", 0.55);
  const rim = "inset 1px 1px 0 rgba(255, 255, 255, 0.95), inset -1px -1px 0 rgba(255, 255, 255, 0.6)";
  return {
    colorNeutralBackground1: "rgba(255, 255, 255, 0.74)",
    colorNeutralBackground1Hover: "rgba(255, 255, 255, 0.9)",
    colorNeutralBackground1Pressed: "rgba(255, 255, 255, 0.96)",
    colorNeutralBackground1Selected: rgba(base, 0.13),
    colorNeutralBackground2: "rgba(255, 255, 255, 0.46)",
    colorNeutralBackground2Hover: "rgba(255, 255, 255, 0.64)",
    colorNeutralBackground3: "transparent",
    colorNeutralBackground3Hover: "rgba(255, 255, 255, 0.55)",
    colorSubtleBackgroundHover: rgba(base, 0.075),
    colorSubtleBackgroundPressed: rgba(base, 0.13),
    colorSubtleBackgroundSelected: rgba(base, 0.13),
    // The web app's text colours, a dark ink instead of plain grey: what is
    // muted stays readable where the ground shines through a pane.
    colorNeutralForeground1: "#10162e",
    colorNeutralForeground2: "#333a54",
    colorNeutralForeground3: "#4e5872",
    colorNeutralForeground4: "#5d667f",
    colorNeutralBackgroundDisabled: rgba(ink, 0.06),
    colorNeutralForegroundDisabled: rgba(ink, 0.36),
    colorNeutralStrokeDisabled: rgba(ink, 0.12),
    colorNeutralStroke1: rgba(ink, 0.22),
    colorNeutralStroke2: rgba(ink, 0.11),
    colorNeutralStroke3: rgba(ink, 0.07),
    shadow2: `${rim}, 0 0 0 1px ${rgba(ink, 0.07)}, 0 1px 2px ${rgba(ink, 0.05)}, 0 10px 24px -12px ${rgba(ink, 0.22)}`,
    shadow4: `${rim}, 0 0 0 1px ${rgba(ink, 0.07)}, 0 1px 2px ${rgba(ink, 0.06)}, 0 16px 36px -16px ${rgba(ink, 0.28)}`,
    shadow8: `${rim}, 0 0 0 1px ${rgba(ink, 0.07)}, 0 4px 10px -3px ${rgba(ink, 0.12)}, 0 20px 40px -14px ${rgba(ink, 0.32)}`,
    shadow16: `${rim}, 0 0 0 1px ${rgba(ink, 0.08)}, 0 8px 18px -6px ${rgba(ink, 0.14)}, 0 28px 56px -14px ${rgba(ink, 0.34)}`,
    shadow28: `${rim}, 0 0 0 1px ${rgba(ink, 0.09)}, 0 12px 26px -8px ${rgba(ink, 0.16)}, 0 44px 88px -18px ${rgba(ink, 0.4)}`,
  };
};

const glassDark = ({ light }: Tone): Partial<Theme> => {
  const rim = "inset 1px 1px 0 rgba(255, 255, 255, 0.13), inset -1px -1px 0 rgba(255, 255, 255, 0.05)";
  return {
    colorNeutralBackground1: "rgba(38, 43, 64, 0.6)",
    colorNeutralBackground1Hover: "rgba(54, 60, 88, 0.72)",
    colorNeutralBackground1Pressed: "rgba(64, 71, 102, 0.78)",
    colorNeutralBackground1Selected: rgba(light, 0.18),
    colorNeutralBackground2: "rgba(24, 27, 42, 0.44)",
    colorNeutralBackground2Hover: "rgba(40, 44, 64, 0.56)",
    colorNeutralBackground3: "transparent",
    colorNeutralBackground3Hover: "rgba(255, 255, 255, 0.07)",
    colorSubtleBackgroundHover: "rgba(255, 255, 255, 0.07)",
    colorSubtleBackgroundPressed: "rgba(255, 255, 255, 0.11)",
    colorSubtleBackgroundSelected: rgba(light, 0.17),
    colorNeutralForeground1: "#eceffa",
    colorNeutralForeground2: "#ced4e6",
    colorNeutralForeground3: "#a7afc6",
    colorNeutralForeground4: "#959eb7",
    colorNeutralBackgroundDisabled: "rgba(255, 255, 255, 0.055)",
    colorNeutralForegroundDisabled: "rgba(255, 255, 255, 0.36)",
    colorNeutralStrokeDisabled: "rgba(255, 255, 255, 0.1)",
    colorNeutralStroke1: "rgba(255, 255, 255, 0.18)",
    colorNeutralStroke2: "rgba(255, 255, 255, 0.09)",
    colorNeutralStroke3: "rgba(255, 255, 255, 0.055)",
    shadow2: `${rim}, 0 0 0 1px rgba(2, 4, 14, 0.34), 0 10px 28px -12px rgba(2, 4, 14, 0.6)`,
    shadow4: `${rim}, 0 0 0 1px rgba(2, 4, 14, 0.38), 0 16px 38px -14px rgba(2, 4, 14, 0.66)`,
    shadow8: `${rim}, 0 0 0 1px rgba(2, 4, 14, 0.42), 0 18px 36px -12px rgba(2, 4, 14, 0.7)`,
    shadow16: `${rim}, 0 0 0 1px rgba(2, 4, 14, 0.46), 0 26px 52px -12px rgba(2, 4, 14, 0.74)`,
    shadow28: `${rim}, 0 0 0 1px rgba(2, 4, 14, 0.5), 0 42px 84px -16px rgba(2, 4, 14, 0.8)`,
  };
};

// Round like the panes of the logos: controls 8px, panels 14px, floating
// sheets and tiles 18px. A control 6px inside a panel follows its corner.
const shape: Partial<Theme> = {
  borderRadiusSmall: "5px",
  borderRadiusMedium: "8px",
  borderRadiusLarge: "14px",
  borderRadiusXLarge: "18px",
  fontFamilyBase: '"Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, "SF Pro Text", Roboto, "Noto Sans", sans-serif',
};

/**
 * A large area of a window (list, reading pane, side bar): a pane of frosted
 * glass that floats on the coloured ground. Leave 8 px between panes.
 */
export const PANE = { borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground1, boxShadow: tokens.shadow4, overflow: "hidden" } as const;

/** Coloured text on the light panes: a step towards the deep tone, so it stays readable where the ground shines through. */
const ink = ({ base, deep }: Tone): Partial<Theme> => {
  const c = mix(base, deep, 0.4);
  return { colorBrandForeground1: c, colorBrandForegroundLink: c, colorCompoundBrandForeground1: c };
};

const cache = new Map<string, Theme>();

/** Fluent theme for an app colour (each office app uses its own). */
export function themeFor(color: string, mode: ThemeMode): Theme {
  const id = `${color}/${mode}`;
  let t = cache.get(id);
  if (!t) {
    const brand = brandFrom(color);
    t =
      mode === "dark"
        ? { ...createDarkTheme(brand), ...glassDark(toneOf(color)), ...shape, colorBrandForeground1: brand[110], colorBrandForeground2: brand[120], colorBrandForegroundLink: brand[110], colorCompoundBrandForeground1: brand[110], colorCompoundBrandStroke: brand[110] }
        : { ...createLightTheme(brand), ...glassLight(toneOf(color)), ...shape, ...ink(toneOf(color)) };
    cache.set(id, t);
  }
  return t;
}

export type ThemeMode = "light" | "dark";
/** What the person picked: a fixed mode or the system's. */
export type ThemeChoice = ThemeMode | "system";

/**
 * Accent colours for Ondura Mail and the shell, the same six as the web
 * app (the office apps keep their own colours). Names are German source
 * texts for tl().
 */
export const ACCENTS: { id: string; name: string; tone: Tone; color: string }[] = [
  { id: "blue", name: "Blau", tone: TONES.ondura },
  { id: "teal", name: "Petrol", tone: TONES.planner },
  { id: "violet", name: "Violett", tone: TONES.meet },
  { id: "green", name: "Grün", tone: TONES.sheets },
  { id: "orange", name: "Orange", tone: { light: "#ff9f38", base: "#c24c00", deep: "#8a2f08" } },
  { id: "graphite", name: "Graphit", tone: { light: "#92a6c1", base: "#516078", deep: "#394863" } },
].map((a) => ({ ...a, color: a.tone.base }));

export interface ThemeState {
  /** The mode in effect. */
  mode: ThemeMode;
  /** Light ↔ dark (leaves "system"). */
  toggle: () => void;
  choice: ThemeChoice;
  setChoice: (c: ThemeChoice) => void;
  accent: string;
  setAccent: (id: string) => void;
}

export const ThemeModeContext = createContext<ThemeState>({ mode: "light", toggle: () => {}, choice: "system", setChoice: () => {}, accent: "blue", setAccent: () => {} });

export const useThemeMode = () => useContext(ThemeModeContext);

const KEY = "ondura.theme";
const ACCENT_KEY = "ondura.accent";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    /* storage unavailable */
  }
};

export const systemMode = (): ThemeMode => (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");

export function loadThemeChoice(): ThemeChoice {
  const v = read(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function saveThemeChoice(c: ThemeChoice) {
  write(KEY, c === "system" ? null : c);
}

export function loadThemeMode(): ThemeMode {
  const c = loadThemeChoice();
  return c === "system" ? systemMode() : c;
}

/** Kept for callers that store a fixed mode. */
export function saveThemeMode(mode: ThemeMode) {
  saveThemeChoice(mode);
}

export function loadAccent(): string {
  const v = read(ACCENT_KEY);
  return ACCENTS.some((a) => a.id === v) ? (v as string) : "blue";
}

export function saveAccent(id: string) {
  write(ACCENT_KEY, id === "blue" ? null : id);
}

export const accentColor = (id: string) => ACCENTS.find((a) => a.id === id)?.color ?? SUITE_COLOR;

/** Whether a look was chosen on this computer (not the defaults). */
export function hasOwnLook(): boolean {
  return read(KEY) !== null || read(ACCENT_KEY) !== null;
}

/** Storage keys other windows watch to follow a change. */
export const THEME_KEYS = [KEY, ACCENT_KEY];
