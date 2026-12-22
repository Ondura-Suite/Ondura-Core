// Searching text from outside in one pass. Patterns like /\s+$/ or
// /<[^>]+>/ start over at every character and take the square of the
// length: a prepared mail or event of a few hundred kilobytes then holds
// the window for minutes.

/** The text without the given characters at its end. */
export function cutEnd(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}

/** True if there is something like an HTML tag in the text. */
export function hasTags(text: string): boolean {
  const at = text.search(/<\w/);
  return at >= 0 && text.indexOf(">", at) >= 0;
}

/** HTML with its tags replaced by a space. */
export function withoutTags(html: string): string {
  // Behind the last ">" no tag ends any more.
  const end = html.lastIndexOf(">") + 1;
  return html.slice(0, end).replace(/<[^>]+>/g, " ") + html.slice(end);
}

/** Name and address of "Name <mail@x.de>"; `null` for anything else. */
export function nameAndAddress(text: string): { name: string | null; email: string } | null {
  if (!text.endsWith(">")) return null;
  const at = text.lastIndexOf("<");
  const email = at < 0 ? "" : text.slice(at + 1, -1);
  if (!email || email.includes(">")) return null;
  return { name: text.slice(0, at).trim().replace(/^"|"$/g, "").trim() || null, email: email.trim() };
}
