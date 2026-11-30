import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ondura", () => ({ onduraApi: vi.fn(), onduraFor: vi.fn() }));

import { quickStepOfServer } from "./onduraMail";
import type { Folder } from "../../lib/types";

const folder = (id: string, remoteId: string): Folder => ({ id, accountId: "a", remoteId, name: id, parentId: null, role: "other", unreadCount: 0, totalCount: 0 });

describe("quick steps of the Ondura Server", () => {
  it("become this app's, with folders by their server id", () => {
    const step = quickStepOfServer(
      { id: 7, name: "Ablegen", actions: [{ type: "markRead" }, { type: "categorize", category: "Rechnung" }, { type: "move", folder: 42 }] },
      [folder("a/41", "41"), folder("a/42", "42")],
    );
    expect(step).toEqual({ id: "server:7", name: "Ablegen", actions: [{ type: "markRead" }, { type: "category", name: "Rechnung" }, { type: "move", folderId: "a/42" }] });
  });
  it("are left out when a folder or an action is unknown here", () => {
    expect(quickStepOfServer({ id: 1, name: "x", actions: [{ type: "move", folder: 9 }] }, [])).toBeNull();
    expect(quickStepOfServer({ id: 1, name: "x", actions: [{ type: "teleport" }] }, [])).toBeNull();
  });
});
