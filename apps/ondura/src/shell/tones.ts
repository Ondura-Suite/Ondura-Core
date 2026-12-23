// Interface colours of the apps, taken from the colour ramps of their logos
// (written by scripts/logos.py, don't edit by hand). `light` is the glow
// behind the glass, `base` the app's colour (white text on it is readable,
// contrast 4.8:1 or more), `deep` the far end of a gradient and the tint of
// shadows and hairlines.

export interface Tone {
  light: string;
  base: string;
  deep: string;
}

export const TONES = {
  ondura: { light: "#40b1fe", base: "#3167ed", deep: "#2339c1" },
  mail: { light: "#37b1ff", base: "#086be4", deep: "#1440ba" },
  text: { light: "#5696ff", base: "#3269ec", deep: "#2144c4" },
  sheets: { light: "#51d26e", base: "#00814e", deep: "#005739" },
  slides: { light: "#ff9040", base: "#d63312", deep: "#97160f" },
  pdf: { light: "#fa676e", base: "#d9203e", deep: "#a6002e" },
  notes: { light: "#d87eed", base: "#a93dd6", deep: "#751eab" },
  planner: { light: "#41d5b9", base: "#00807a", deep: "#005453" },
  diagram: { light: "#8891f0", base: "#6063d3", deep: "#4641aa" },
  meet: { light: "#ae87fd", base: "#854cef", deep: "#5e26c4" },
  sites: { light: "#3aced6", base: "#007c8f", deep: "#005163" },
  drive: { light: "#29c9fa", base: "#0075bb", deep: "#004c84" },
  forms: { light: "#febf32", base: "#b35800", deep: "#71360d" },
  archive: { light: "#d2a06d", base: "#9e6438", deep: "#724225" },
  tasks: { light: "#f775ad", base: "#d3277d", deep: "#a0005d" },
  bookings: { light: "#b1d538", base: "#4e7f18", deep: "#2c5414" },
  admin: { light: "#92a6c1", base: "#607390", deep: "#3f4e6a" },
  calendar: { light: "#3dccdf", base: "#007b9e", deep: "#005172" },
  contacts: { light: "#9e92f3", base: "#6c5dde", deep: "#4b3db5" },
} satisfies Record<string, Tone>;

export type ToneId = keyof typeof TONES;
