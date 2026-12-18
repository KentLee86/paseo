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
});
