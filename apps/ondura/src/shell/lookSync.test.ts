import { describe, expect, it } from "vitest";
import { lookFromServer } from "./lookSync";

describe("lookFromServer", () => {
  it("takes the account's own choice", () => {
    expect(lookFromServer({ theme: "dark", accent: "violet", look: { theme: "light", accent: "green" } })).toEqual({ choice: "dark", accent: "violet" });
  });
  it("falls back to the organization's default, then system and blue", () => {
    expect(lookFromServer({ theme: "", accent: "", look: { theme: "light", accent: "green" } })).toEqual({ choice: "light", accent: "green" });
    expect(lookFromServer({ theme: "", accent: "", look: { theme: "", accent: "" } })).toEqual({ choice: "system", accent: "blue" });
  });
  it("ignores values it doesn't know", () => {
    expect(lookFromServer({ theme: "pink", accent: "rainbow" })).toEqual({ choice: "system", accent: "blue" });
  });
});
