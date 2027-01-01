import { describe, expect, it } from "vitest";

import { hasVisibleOrderChanged, mergeWithRemainder, moveWorkspaceToEdge } from "./sidebar-reorder";

describe("hasVisibleOrderChanged", () => {
  it("returns false when visible order is unchanged", () => {
    expect(
      hasVisibleOrderChanged({
        currentOrder: ["a", "b", "c", "d"],
        reorderedVisibleKeys: ["a", "b", "c"],
      }),
    ).toBe(false);
  });

  it("returns true when visible items are reordered", () => {
    expect(
      hasVisibleOrderChanged({
        currentOrder: ["a", "b", "c", "d"],
        reorderedVisibleKeys: ["b", "a", "c"],
      }),
    ).toBe(true);
  });

  it("returns true when a visible key is missing from current order", () => {
    expect(
      hasVisibleOrderChanged({
        currentOrder: ["a", "b"],
        reorderedVisibleKeys: ["a", "c"],
      }),
    ).toBe(true);
  });
});

describe("mergeWithRemainder", () => {
  it("appends non-visible stored keys after reordered visible keys", () => {
    expect(
      mergeWithRemainder({
        currentOrder: ["a", "x", "b", "y"],
        reorderedVisibleKeys: ["b", "a"],
      }),
    ).toEqual(["b", "a", "x", "y"]);
  });

  it("keeps unknown current keys when no visible keys are reordered", () => {
    expect(
      mergeWithRemainder({
        currentOrder: ["stale", "hidden"],
        reorderedVisibleKeys: [],
      }),
    ).toEqual(["stale", "hidden"]);
  });
});

describe("moveWorkspaceToEdge", () => {
  it("moves across rows beyond the display limit and leaves other groups in order", () => {
    const order = ["pinned-a", "top", "shown", "filtered", "pinned-b", "hidden"];
    const ordinary = ["top", "shown", "filtered", "hidden"];

    expect(moveWorkspaceToEdge(order, ordinary, "shown", "bottom")).toEqual([
      "pinned-a",
      "top",
      "filtered",
      "pinned-b",
      "hidden",
      "shown",
    ]);
    expect(moveWorkspaceToEdge(order, ordinary, "hidden", "top")).toEqual([
      "pinned-a",
      "hidden",
      "top",
      "shown",
      "filtered",
      "pinned-b",
    ]);
  });

  it("keeps endpoints stable and ignores rows that cannot move in this group", () => {
    const keys = ["a", "b"];
    expect(moveWorkspaceToEdge(keys, keys, "a", "top")).toEqual(keys);
    expect(moveWorkspaceToEdge(keys, keys, "missing", "bottom")).toBeNull();
    expect(moveWorkspaceToEdge(keys, ["a"], "a", "bottom")).toBeNull();
  });
});
