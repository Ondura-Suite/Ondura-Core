// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PictureAvatar } from "../shell/pictureAvatar";
import { forgetPictures, usePicture, type Ask, type Picture } from "./pictures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = "data:image/png;base64,AA==";
const TWO = "data:image/png;base64,BB==";

function Person({ ask }: { ask: Ask }) {
  return <PictureAvatar src={usePicture("person:a@b.c", ask)} name="Anna Berger" />;
}

let root: Root;
let box: HTMLElement;
const draw = (ask: Ask) => act(async () => root.render(<Person ask={ask} />));
const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const shown = () => box.querySelector("img")?.getAttribute("src") ?? box.textContent;
const mount = () => {
  box = document.createElement("div");
  root = createRoot(box);
};

beforeEach(() => {
  vi.useFakeTimers();
  mount();
});
afterEach(async () => {
  await act(async () => root.unmount());
  forgetPictures();
  vi.useRealTimers();
});

/** An engine that keeps `kept` and gets `now` from the server on demand. */
function engine(kept: Picture) {
  let answer: (p: Picture) => void = () => {};
  const ask = vi.fn((k: boolean) => (k ? new Promise<Picture>((r) => setTimeout(() => r(kept), 5)) : new Promise<Picture>((r) => (answer = r))));
  return { ask, answer: (p: Picture) => act(async () => answer(p)) };
}

it("shows the kept picture before the server answers, never the initials", async () => {
  const e = engine({ src: ONE, fresh: false });
  await draw(e.ask);
  expect(shown()).toBe("");
  await later(5);
  expect(shown()).toBe(ONE);
  expect(box.textContent).toBe("");
  await e.answer({ src: TWO, fresh: true });
  expect(shown()).toBe(TWO);
  // Drawn anew: there from the first moment, nobody is asked.
  await act(async () => root.unmount());
  mount();
  act(() => root.render(<Person ask={e.ask} />));
  expect(shown()).toBe(TWO);
  expect(e.ask).toHaveBeenCalledTimes(2);
});

it("shows the initials without a picture and after it was removed", async () => {
  const e = engine({ src: ONE, fresh: false });
  await draw(e.ask);
  await later(5);
  await e.answer({ src: null, fresh: true });
  expect(shown()).toBe("AB");
});

it("asks again when the server could not be reached", async () => {
  const e = engine({ src: null, fresh: false });
  await draw(e.ask);
  await later(5);
  expect(shown()).toBe("AB");
  await e.answer({ src: null, fresh: false });
  await later(11_000);
  expect(e.ask).toHaveBeenCalledTimes(3);
  await e.answer({ src: ONE, fresh: true });
  expect(shown()).toBe(ONE);
});

it("falls back to the initials for a picture that can't be drawn", async () => {
  const e = engine({ src: ONE, fresh: true });
  await draw(e.ask);
  await later(5);
  await act(async () => void box.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(shown()).toBe("AB");
});
