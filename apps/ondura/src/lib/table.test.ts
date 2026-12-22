import { expect, it } from "vitest";
import { table } from "./table";

it("knows its own entries only", () => {
  const t = table<Record<string, number>>({ red: 1, blue: 2 });
  expect(t.red).toBe(1);
  expect(Object.keys(t)).toEqual(["red", "blue"]);
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    expect(t[name], name).toBeUndefined();
    expect(name in t, name).toBe(false);
  }
});
