import { expect, it } from "vitest";
import { least, most } from "./extremes";

it("takes lists of any length", () => {
  const long = Array.from({ length: 1_000_000 }, (_, i) => i);
  expect([least(long), most(long)]).toEqual([0, 999_999]);
  expect([least([]), most([])]).toEqual([Infinity, -Infinity]);
  expect([least([3, 4], 1), most(new Map([[1, 2]]).values(), 5)]).toEqual([1, 5]);
});
