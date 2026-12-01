import { describe, expect, it, vi } from "vitest";

vi.mock("./ondura", () => ({ onduraApi: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { commentTexts } from "./mentions";

describe("mentions", () => {
  it("find the texts of comments and replies only", () => {
    const doc = {
      blocks: [{ text: "@anna@x.de im Text zählt nicht" }],
      comments: [{ id: 1, text: "Bitte prüfen @anna@x.de" }, { id: 2, parent: 1, text: "Mach ich" }],
      sheets: [{ threads: [{ comments: [{ author: "N", text: "@jonas@x.de?" }] }] }],
    };
    expect(commentTexts(doc)).toEqual(["Bitte prüfen @anna@x.de", "Mach ich", "@jonas@x.de?"]);
  });
});
