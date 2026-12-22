// Values from documents, mails and the clipboard inside styles.
//
// A single property set through React or `element.style` is checked by the
// browser, which refuses whatever isn't a value of it. Where a style sheet, a
// `style` attribute or a drawing is put together as text, such a value could
// end the place it stands in and add something of its own. There, only plain
// colours, names and texts get through.

/** `#rgb` to `#rrggbbaa`, a colour's name, or `rgb()`/`hsl()` with numbers;
 *  anything else is no colour (""). */
export function cssColor(v: unknown): string {
  const c = typeof v === "string" ? v.trim() : "";
  return /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|[a-z]{3,30}|(?:rgb|hsl)a?\([\d\s.,%/+-]{1,60}\))$/i.test(c) ? c : "";
}

/** A font name without the characters that end a string or a rule. */
export function cssFont(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f-\u009f"\\<>;{}]/g, "").slice(0, 100).trim();
}

/** Text as a CSS string, for `content`. Line breaks stay line breaks. */
export function cssText(v: string): string {
  const inner = v
    .replace(/["\\<]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)
    .replace(/\r\n?|[\n\f]/g, "\\a ")
    .replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g, "");
  return `"${inner}"`;
}
