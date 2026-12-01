// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { currentApp, microsoftAllowed } from "./cloud";

const w = window as { __ONDURA_APP__?: string };

describe("currentApp", () => {
  afterEach(() => {
    window.location.hash = "";
    delete w.__ONDURA_APP__;
  });

  it("reads the app of a desktop window", () => {
    w.__ONDURA_APP__ = "drive";
    expect(currentApp()).toBe("drive");
    expect(microsoftAllowed()).toBe(false);
    w.__ONDURA_APP__ = "text";
    expect(microsoftAllowed()).toBe(true);
  });

  it("reads the hash in the browser", () => {
    window.location.hash = "#/forms";
    expect(currentApp()).toBe("forms");
    window.location.hash = "#/calendar";
    expect(currentApp()).toBe("mail");
  });

  it("treats the start page as launcher", () => {
    expect(currentApp()).toBe("launcher");
    w.__ONDURA_APP__ = "home";
    expect(currentApp()).toBe("launcher");
    expect(microsoftAllowed()).toBe(true);
  });

  it("offers only the Ondura account in Ondura-only apps", () => {
    for (const app of ["drive", "forms", "sites", "meet"]) expect(microsoftAllowed(app)).toBe(false);
  });
});
