import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ondura", () => ({ onduraApi: vi.fn() }));

import { eventOfSubscription, isSubscription } from "./subscriptions";

describe("subscribed calendars", () => {
  it("turn the server's events into read-only ones of this app", () => {
    const e = eventOfSubscription("sub:a:3", "a", { uid: "x@y", subject: "Fest", location: "Rathaus", start: 1798761600, end: 1798848000, allDay: true, isRecurring: false, occurrenceStart: 0, busy: "free", cancelled: false });
    expect(e).toMatchObject({ collectionId: "sub:a:3", title: "Fest", allDay: true, start: "2027-01-01T00:00:00Z", end: "2027-01-02T00:00:00Z", showAs: "free" });
    expect(e.id).toBe("sub:a:3:x@y:1798761600");
    const timed = eventOfSubscription("sub:a:3", "a", { uid: "t", subject: "Talk", location: "", start: 1798797600, end: 1798801200, allDay: false, isRecurring: true, occurrenceStart: 1798797600, busy: "busy", cancelled: false });
    expect(timed.start).toBe("2027-01-01T10:00:00Z");
    expect(isSubscription(timed.collectionId)).toBe(true);
  });
});
