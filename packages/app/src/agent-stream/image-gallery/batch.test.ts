import { expect, it } from "vitest";
import { initialRange, advance } from "./batch";

it("opens at most ten around the selected image even in a long chat", () => {
  expect(initialRange(0, 3)).toEqual({ start: 0, end: 3 });
  expect(initialRange(50, 101)).toEqual({ start: 45, end: 55 });
  expect(initialRange(100, 101)).toEqual({ start: 91, end: 101 });
});

it("adds ten at five remaining, only in the direction of travel", () => {
  const last = initialRange(99, 100);
  expect(advance(last, 99, 96, 100)).toBe(last);
  const older = advance(last, 96, 95, 100);
  expect(older).toEqual({ start: 80, end: 100 });
  expect(advance(older, 95, 94, 100)).toBe(older);
  const first = initialRange(0, 17);
  expect(advance(first, 0, 3, 17)).toBe(first);
  expect(advance(first, 3, 4, 17)).toEqual({ start: 0, end: 17 });
});

it("skips distant pages, bounds retained previews and supports reversal", () => {
  const range = advance(initialRange(999, 1000), 999, 12, 1000);
  expect(range).toEqual({ start: 7, end: 17 });
  const next = advance({ start: 60, end: 90 }, 83, 84, 100);
  expect(next).toEqual({ start: 70, end: 100 });
  expect(advance(next, 84, 75, 100)).toEqual({ start: 60, end: 90 });
});
