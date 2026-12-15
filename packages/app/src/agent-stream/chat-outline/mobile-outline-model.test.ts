import { describe, expect, it } from "vitest";
import {
  buildOutlineRows,
  captureOutlineAnchor,
  filterOutlinePrompts,
  formatOutlineTimestamp,
  layoutOutlineRows,
  restoreOutlineAnchor,
  resolveQuickDirection,
  quickActionPosition,
  scrubOutlineIndex,
} from "./mobile-outline-model";

function prompt(seq: number, day: number) {
  return {
    seq,
    preview: `Prompt ${seq}`,
    timestamp: new Date(2026, 11, day, 11, 2, 37).toISOString(),
  };
}

describe("mobile outline rows", () => {
  it("groups newest-first and displays local dates with second precision", () => {
    const first = prompt(1, 4);
    expect(formatOutlineTimestamp(first.timestamp)).toEqual({
      date: "2026-12-04",
      timestamp: "2026-12-04 11:02:37",
    });
    expect(buildOutlineRows([first, prompt(2, 5), prompt(3, 5)]).map((row) => row.key)).toEqual([
      "day:2026-12-05",
      "3",
      "2",
      "day:2026-12-04",
      "1",
    ]);
  });

  it("finds fuzzy matches and leaves date grouping in timeline order", () => {
    const prompts = [
      { ...prompt(1, 4), preview: "Zephyr dialog opening" },
      { ...prompt(2, 5), preview: "Unrelated update" },
      { ...prompt(3, 5), preview: "Zephyr dialog closing" },
    ];

    expect(filterOutlinePrompts(prompts, "zph dlg").map((entry) => entry.seq)).toEqual([1, 3]);
    expect(filterOutlinePrompts(prompts, "zephry").map((entry) => entry.seq)).toEqual([1, 3]);
    expect(buildOutlineRows(filterOutlinePrompts(prompts, "zph")).map((row) => row.key)).toEqual([
      "day:2026-12-05",
      "3",
      "day:2026-12-04",
      "1",
    ]);
    expect(filterOutlinePrompts(prompts, "")).toBe(prompts);
    expect(filterOutlinePrompts(prompts, "qxyz")).toEqual([]);
  });

  it("restores the same prompt and offset after newer prompts arrive", () => {
    const prompts = [prompt(1, 4), prompt(2, 5), prompt(3, 5)];
    const rows = buildOutlineRows(prompts);
    const layouts = layoutOutlineRows(rows, 1);
    const anchor = captureOutlineAnchor(rows, layouts, layouts[2].offset + 7);
    expect(anchor).toEqual({ key: "2", within: 7 });

    const updated = buildOutlineRows([...prompts, prompt(4, 5)]);
    const updatedLayouts = layoutOutlineRows(updated, 1.5);
    expect(restoreOutlineAnchor(updated, updatedLayouts, anchor)).toEqual({
      index: 3,
      offset: updatedLayouts[3].offset + 7,
    });
    expect(restoreOutlineAnchor([], [], anchor)).toEqual({ index: 0, offset: 0 });
  });

  it("moves each completed step in either direction and stops at the ends", () => {
    expect([-35, -36, -72, -108, -72, 36, 72].map((dy) => scrubOutlineIndex(4, dy, 8))).toEqual([
      4, 3, 2, 1, 2, 5, 6,
    ]);
    expect(scrubOutlineIndex(4, -1000, 8)).toBe(0);
    expect(scrubOutlineIndex(4, 1000, 8)).toBe(7);
  });

  it("distinguishes all eight quick-action directions and excludes a short drag", () => {
    expect(resolveQuickDirection(8, -12)).toBeNull();
    expect(
      [
        [40, 0],
        [40, 40],
        [0, 40],
        [-40, 40],
        [-40, 0],
        [-40, -40],
        [0, -40],
        [40, -40],
      ].map(([x, y]) => resolveQuickDirection(x, y)),
    ).toEqual(["right", "down-right", "down", "down-left", "left", "up-left", "up", "up-right"]);
  });
});

describe("Android floating chat controls", () => {
  it.each([280, 288, 320, 384, 600])("keeps the center arrow clear at %i dp", (width) => {
    const { inset, lift } = quickActionPosition(width);
    const left = width - 12 - inset - 46;
    expect(left).toBeGreaterThanOrEqual(0);
    expect(inset >= 54 || lift >= 54).toBe(true);
    expect(left >= width / 2 + 24 + 8 || lift >= 48 + 8).toBe(true);
    if (width >= 288) expect({ inset, lift }).toEqual({ inset: 54, lift: 0 });
  });
});
