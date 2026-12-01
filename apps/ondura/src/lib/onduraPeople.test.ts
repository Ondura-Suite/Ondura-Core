import { describe, expect, it, vi } from "vitest";

vi.mock("./ondura", () => ({ onduraApi: vi.fn() }));

import { addressesIn, matchRank } from "./onduraPeople";

describe("onduraPeople", () => {
  it("ranks the start of a name or address before words and the middle", () => {
    const anna = { name: "Anna Becker", email: "anna@x.de" };
    expect(matchRank(anna, "an")).toBe(0);
    expect(matchRank(anna, "bec")).toBe(1);
    expect(matchRank(anna, "eck")).toBe(2);
    expect(matchRank(anna, "zz")).toBeNull();
  });

  it("finds the addresses in a recipient field", () => {
    expect(addressesIn("Anna Becker <anna@x.de>, max@x.de; Anna@X.de")).toEqual(["anna@x.de", "max@x.de"]);
  });
});
