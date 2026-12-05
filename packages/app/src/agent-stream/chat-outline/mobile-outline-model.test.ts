import { describe, expect, it } from "vitest";
import {
  buildOutlineRows,
  captureOutlineAnchor,
  formatOutlineTimestamp,
  layoutOutlineRows,
  restoreOutlineAnchor,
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
});
