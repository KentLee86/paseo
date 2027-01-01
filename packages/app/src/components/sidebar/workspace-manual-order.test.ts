import { describe, expect, it } from "vitest";
import {
  applySharedWorkspaceOrder,
  planSharedWorkspaceReorder,
  readWorkspaceOrderRank,
  seedSharedWorkspaceOrder,
} from "./workspace-manual-order";

const workspace = (key: string, serverId = "host") => ({ workspaceKey: key, serverId });
const a = workspace("a");
const b = workspace("b");
const c = workspace("c");
const hidden = workspace("hidden");
const remote = workspace("other", "other-host");

describe("shared manual workspace order", () => {
  it("ignores the previous project's rank after a workspace moves", () => {
    const metadata = { projectId: "old-project", rank: 1024 };
    expect(readWorkspaceOrderRank(metadata, "old-project")).toBe(1024);
    expect(readWorkspaceOrderRank(metadata, "new-project")).toBeUndefined();
  });

  it("preserves legacy order and converges after the first drag", () => {
    const firstDevice = [a, b, c];
    const secondDevice = [c, a, b];
    const ranks = new Map<string, number>();
    const rankFor = (key: string) => ranks.get(key);
    expect(applySharedWorkspaceOrder(secondDevice, rankFor)).toBe(secondDevice);

    for (const { workspaceKey, rank } of planSharedWorkspaceReorder(
      firstDevice,
      [c, a, b],
      "c",
      rankFor,
    )) {
      ranks.set(workspaceKey, rank);
    }
    expect(applySharedWorkspaceOrder(firstDevice, rankFor)).toEqual([c, a, b]);
    expect(applySharedWorkspaceOrder(secondDevice, rankFor)).toEqual([c, a, b]);
  });

  it("writes only the moved workspace after migration, even with hidden rows and another host", () => {
    const ranks = new Map([
      ["a", 1024],
      ["hidden", 2048],
      ["b", 3072],
      ["c", 4096],
    ]);
    const rankFor = (key: string) => ranks.get(key);
    const current = [a, hidden, remote, b, c];
    const next = [b, remote, c, a];
    const updates = planSharedWorkspaceReorder(current, next, "a", rankFor);
    expect(updates).toEqual([{ workspaceKey: "a", rank: 5120 }]);
    ranks.set("a", updates[0]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual([hidden, b, remote, c, a]);
  });

  it("keeps newly created rows first after the host order is synchronized", () => {
    const ranks = new Map([
      ["a", 2048],
      ["b", 1024],
    ]);
    expect(applySharedWorkspaceOrder([c, a, b], (key) => ranks.get(key))).toEqual([c, b, a]);
  });

  it("seeds the displayed order only on the moved row's host when leaving automatic sorting", () => {
    const ranks = new Map([
      ["a", 1024],
      ["b", 2048],
      ["other", 1024],
    ]);
    expect(seedSharedWorkspaceOrder([c, remote, b, a], "a", (key) => ranks.get(key))).toEqual([
      { workspaceKey: "c", rank: 1024 },
      { workspaceKey: "a", rank: 3072 },
    ]);
  });

  it("does not send a cross-host-only move, or modify an order changed during a drag", () => {
    const noRank = () => undefined;
    expect(planSharedWorkspaceReorder([a, remote, b], [remote, a, b], "a", noRank)).toEqual([]);
    expect(planSharedWorkspaceReorder([b, a, c], [c, a, b], "c", noRank)).toEqual([]);
  });

  it("writes only the moved row when newly created unranked rows sit at the top of a large project", () => {
    const new1 = workspace("new-1");
    const new2 = workspace("new-2");
    const ranked = Array.from({ length: 50 }, (_, index) =>
      workspace(`w-${String(index + 1).padStart(2, "0")}`),
    );
    const ranks = new Map(ranked.map((item, index) => [item.workspaceKey, (index + 1) * 1024]));
    const rankFor = (key: string) => ranks.get(key);
    const current = [new1, new2, ...ranked];

    // Move bottom row between w-10 and w-11: touches only w-50.
    const movedMiddle = [new1, new2, ...ranked.slice(0, 10), ranked[49]!, ...ranked.slice(10, 49)];
    const middleUpdates = planSharedWorkspaceReorder(
      current,
      movedMiddle,
      ranked[49]!.workspaceKey,
      rankFor,
    );
    expect(middleUpdates).toEqual([{ workspaceKey: "w-50", rank: 10752 }]);
    ranks.set(middleUpdates[0]!.workspaceKey, middleUpdates[0]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(movedMiddle);

    // Move newly created row to the bottom: touches only new-1.
    const movedNewBottom = [...movedMiddle.slice(1), new1];
    const newBottomUpdates = planSharedWorkspaceReorder(
      movedMiddle,
      movedNewBottom,
      new1.workspaceKey,
      rankFor,
    );
    expect(newBottomUpdates).toEqual([{ workspaceKey: "new-1", rank: 51200 }]);
    ranks.set(newBottomUpdates[0]!.workspaceKey, newBottomUpdates[0]!.rank);
    expect(applySharedWorkspaceOrder(movedMiddle, rankFor)).toEqual(movedNewBottom);
  });

  it("ranks only displaced unranked prefix rows from highest rank down when moving a row to the top", () => {
    const new1 = workspace("new-1");
    const new2 = workspace("new-2");
    const ranked = Array.from({ length: 50 }, (_, index) =>
      workspace(`w-${String(index + 1).padStart(2, "0")}`),
    );
    const ranks = new Map(ranked.map((item, index) => [item.workspaceKey, (index + 1) * 1024]));
    const rankFor = (key: string) => ranks.get(key);
    const current = [new1, new2, ...ranked];
    const target = [ranked[49]!, new1, new2, ...ranked.slice(0, 49)];

    const updates = planSharedWorkspaceReorder(current, target, ranked[49]!.workspaceKey, rankFor);
    expect(updates).toEqual([
      { workspaceKey: "new-2", rank: 0 },
      { workspaceKey: "new-1", rank: -1024 },
      { workspaceKey: "w-50", rank: -2048 },
    ]);

    // Step-by-step application keeps existing order until w-50 jumps to index 0 in one step.
    ranks.set(updates[0]!.workspaceKey, updates[0]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(current);
    ranks.set(updates[1]!.workspaceKey, updates[1]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(current);
    ranks.set(updates[2]!.workspaceKey, updates[2]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(target);
  });

  it("ranks only the displaced unranked row when reordering new rows above ranked ones", () => {
    const new1 = workspace("new-1");
    const new2 = workspace("new-2");
    const ranked = [workspace("w-1"), workspace("w-2")];
    const ranks = new Map([
      ["w-1", 1024],
      ["w-2", 2048],
    ]);
    const rankFor = (key: string) => ranks.get(key);
    const current = [new1, new2, ...ranked];
    const target = [new2, new1, ...ranked];

    const updates = planSharedWorkspaceReorder(current, target, new2.workspaceKey, rankFor);
    expect(updates).toEqual([
      { workspaceKey: "new-1", rank: 0 },
      { workspaceKey: "new-2", rank: -1024 },
    ]);
    ranks.set(updates[0]!.workspaceKey, updates[0]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(target);
    ranks.set(updates[1]!.workspaceKey, updates[1]!.rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(target);
  });

  it("emits first-migration downward moves from bottom to top so the first write settles the order", () => {
    const rows = Array.from({ length: 10 }, (_, index) => workspace(`w-${index + 1}`));
    const ranks = new Map<string, number>();
    const rankFor = (key: string) => ranks.get(key);
    const target = [...rows.slice(1), rows[0]!];

    const updates = planSharedWorkspaceReorder(rows, target, rows[0]!.workspaceKey, rankFor);
    expect(updates).toHaveLength(10);
    expect(updates[0]).toEqual({ workspaceKey: "w-1", rank: 10240 });
    for (const { workspaceKey, rank } of updates) {
      ranks.set(workspaceKey, rank);
      expect(applySharedWorkspaceOrder(rows, rankFor)).toEqual(target);
    }
  });

  it("re-indexes cleanly when inserting between equal ranks", () => {
    const ranks = new Map([
      ["a", 1024],
      ["b", 1024],
      ["c", 2048],
    ]);
    const rankFor = (key: string) => ranks.get(key);
    const current = [a, b, c];
    const target = [a, c, b];
    const updates = planSharedWorkspaceReorder(current, target, "c", rankFor);
    for (const { workspaceKey, rank } of updates) ranks.set(workspaceKey, rank);
    expect(applySharedWorkspaceOrder(current, rankFor)).toEqual(target);
  });
});
