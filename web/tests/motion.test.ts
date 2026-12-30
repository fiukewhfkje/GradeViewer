import { afterEach, expect, it, vi } from "vitest";
import { lowFrameRate, monitorFrameRate } from "../src/motion";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("adapts to sustained low frame rates, ignores isolated stalls and stops sampling while idle", () => {
  let slow = false;
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: {
      toggleAttribute: (_name: string, value: boolean) => (slow = value),
      hasAttribute: () => slow,
    },
  });
  vi.stubGlobal("document", page);
  let pending: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    expect(pending).toBeUndefined();
    pending = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => { pending = undefined; });
  let now = 0;
  function frames(...intervals: number[]) {
    for (const interval of intervals) {
      const callback = pending;
      pending = undefined;
      callback!(now += interval);
    }
    expect(pending).toBeUndefined();
  }
  function visibility(hidden: boolean) {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  }

  monitorFrameRate();
  frames(0, 17, 17, 90, 17, 17, 16, 17, 16);
  expect(lowFrameRate()).toBe(false);
  visibility(false);
  frames(0, 33, 34, 33, 33, 34, 33, 34, 33);
  expect(lowFrameRate()).toBe(true);
  visibility(false);
  visibility(true);
  expect(pending).toBeUndefined();
  visibility(false);
  frames(0, 8, 9, 8, 8, 9, 8, 8, 9);
  expect(lowFrameRate()).toBe(false);
});
