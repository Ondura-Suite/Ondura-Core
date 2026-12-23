import { describe, expect, it } from "vitest";
import { contrast, onLabel } from "./contrast";
import { LABEL_COLORS } from "../apps/planner/model";

describe("text on labels", () => {
  it("is white where white reads well", () => {
    expect(onLabel("#0078d4")).toBe("#ffffff");
    expect(onLabel("#13a10e")).toBe("#10162e");
  });
  it("reads well on every label colour of the planner", () => {
    for (const [name, color] of Object.entries(LABEL_COLORS)) expect(contrast(onLabel(color), color), name).toBeGreaterThan(4);
  });
});
