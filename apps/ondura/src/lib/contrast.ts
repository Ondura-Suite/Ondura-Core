/**
 * Contrast of colours (WCAG), for the accessibility checker and for text in a
 * colour the person or a file picked.
 */

/** `#rgb`/`#rrggbb` → [r, g, b] (0–255), or null. */
export function parseColor(c: string | null | undefined): [number, number, number] | null {
  if (!c) return null;
  const m = c.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) {
    const rgb = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
  }
  const h = m[1].length === 3 ? m[1].replace(/./g, (x) => x + x) : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio (1–21) of two colours; null if unknown. */
export function contrast(fg: string | null | undefined, bg: string | null | undefined): number | null {
  const a = parseColor(fg);
  const b = parseColor(bg);
  if (!a || !b) return null;
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Text needs 4.5:1, large text (≥ 18 pt, or 14 pt bold) 3:1. */
export function contrastTooLow(fg: string | null | undefined, bg: string | null | undefined, pt = 11, bold = false): boolean {
  const r = contrast(fg, bg);
  if (r === null) return false;
  const large = pt >= 18 || (bold && pt >= 14);
  return r < (large ? 3 : 4.5);
}

/** A content colour (category, priority) as the colour of a text: a step towards the text's own, so it reads well in both themes. */
export const asText = (color: string) => `color-mix(in srgb, ${color} 55%, var(--colorNeutralForeground1))`;

/** The text on a label of that colour: white, or dark where that reads better. */
export const onLabel = (color: string) => ((contrast("#ffffff", color) ?? 21) >= 4.2 ? "#ffffff" : "#10162e");
