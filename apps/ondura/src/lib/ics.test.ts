import { describe, expect, it } from "vitest";
import { fold, icsText, invitationIcs } from "./ics";
import type { EventInput } from "./pim";

const input = (over: Partial<EventInput>) => ({ title: "Runde", start: "2026-12-23T09:00:00Z", end: "2026-12-23T10:00:00Z", allDay: false, attendees: [], ...over }) as unknown as EventInput;
const lines = (ics: string) => ics.replace(/\r\n[ \t]/g, "").split("\r\n");

describe("invitations by mail", () => {
  it("a name from outside adds no lines", () => {
    const name = 'Eva"\r\nATTENDEE:mailto:evil@example.com\nX:"';
    const ics = invitationIcs(input({ attendees: [{ name, email: "eva@example.com\r\nATTENDEE:mailto:evil@example.com" }] }), { name, email: "ich@example.com" });
    const people = lines(ics).filter((l) => /^(ATTENDEE|ORGANIZER)/.test(l));
    expect(people).toHaveLength(2);
    expect(ics).not.toMatch(/[^\r]\n|\r[^\n]/);
    expect(people[0]).toBe(`ORGANIZER;CN="Eva' ATTENDEE:mailto:evil@example.com X:'":mailto:ich@example.com`);
  });

  it("text keeps its characters", () => {
    expect(icsText("a;b,c\\d\r\ne\rf\ng")).toBe("a\\;b\\,c\\\\d\\ne\\nf\\ng");
  });

  it("long lines are folded and read back the same", () => {
    const long = "SUMMARY:" + "ab😀".repeat(200);
    const folded = fold(long);
    expect(folded.replace(/\r\n /g, "")).toBe(long);
    for (const l of folded.split("\r\n")) {
      expect(l.length).toBeLessThanOrEqual(74);
      expect(l).not.toMatch(/[\ud800-\udbff]$|^ ?[\udc00-\udfff]/);
    }
    // Doesn't slow down with the length.
    const t = performance.now();
    fold("x".repeat(4_000_000));
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
