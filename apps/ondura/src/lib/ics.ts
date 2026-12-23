// Minimal iCalendar (RFC 5545) writer for invitations sent by e-mail (iMIP)
// from calendars without server-side scheduling.

import type { Address } from "./types";
import type { EventInput } from "./pim";
import { tl } from "./i18n";

/** A text as the value of a property: no line break and no separator is left in it. */
export const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|[\r\n]/g, "\\n");
const esc = icsText;

const utc = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const date = (iso: string) => iso.slice(0, 10).replace(/-/g, "");

/** Fold lines longer than 75 octets (approximated by characters). */
export function fold(line: string): string {
  const out: string[] = [];
  let at = 0;
  while (at < line.length) {
    let to = at + (at ? 73 : 74);
    // The two halves of an emoji stay together.
    if (to < line.length && /[\ud800-\udbff]/.test(line[to - 1])) to--;
    out.push((at ? " " : "") + line.slice(at, to));
    at = to;
  }
  return out.join("\r\n");
}

/** Names and addresses come from mails and contacts of others: a line break
 * would add lines of theirs to the invitation. */
// eslint-disable-next-line no-control-regex
export const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

function cn(a: Address): string {
  return a.name ? `;CN="${plain(a.name).replace(/"/g, "'")}"` : "";
}

export function invitationIcs(input: EventInput, organizer: Address, uid = `${crypto.randomUUID()}@ondura`): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//MirraNET//Ondura//DE",
    "METHOD:REQUEST",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${utc(new Date().toISOString())}`,
    input.allDay ? `DTSTART;VALUE=DATE:${date(input.start)}` : `DTSTART:${utc(input.start)}`,
    input.allDay ? `DTEND;VALUE=DATE:${date(input.end)}` : `DTEND:${utc(input.end)}`,
    `SUMMARY:${esc(input.title || tl("(Ohne Titel)"))}`,
    input.location ? `LOCATION:${esc(input.location)}` : "",
    input.body ? `DESCRIPTION:${esc(input.body)}` : "",
    `ORGANIZER${cn(organizer)}:mailto:${plain(organizer.email)}`,
    ...input.attendees.map((a) => `ATTENDEE${cn(a)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${plain(a.email)}`),
    ...(input.optionalAttendees ?? []).map((a) => `ATTENDEE${cn(a)};ROLE=OPT-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${plain(a.email)}`),
    input.private ? "CLASS:PRIVATE" : "",
    "SEQUENCE:0",
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean);
  return lines.map(fold).join("\r\n") + "\r\n";
}
