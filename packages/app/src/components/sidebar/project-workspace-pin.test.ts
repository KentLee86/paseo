import { expect, it } from "vitest";
import { planProjectPinReorder } from "./project-workspace-pin";

it("records the chosen order for all legacy pins, then moves a ranked pin without rewriting its neighbours", () => {
  const old = ["a", "b", "c"].map((workspaceKey) => ({ workspaceKey }));
  const ranked = planProjectPinReorder(old, ["b", "c", "a"], "a");
  expect(ranked).toEqual([
    { workspaceKey: "b", rank: 1024 },
    { workspaceKey: "c", rank: 2048 },
    { workspaceKey: "a", rank: 3072 },
  ]);
  expect(planProjectPinReorder(ranked, ["b", "a", "c"], "a")).toEqual([
    { workspaceKey: "a", rank: 1536 },
  ]);
});

it("does not write stale ranks after a concurrent pin change", () => {
  expect(
    planProjectPinReorder(
      [{ workspaceKey: "a" }, { workspaceKey: "b" }, { workspaceKey: "d" }],
      ["b", "c", "a"],
      "a",
    ),
  ).toEqual([]);
});

it("updates only minimal ranks when newly pinned unranked rows sit at the end", () => {
  const current = [
    { workspaceKey: "p1", rank: 1024 },
    { workspaceKey: "p2", rank: 2048 },
    { workspaceKey: "p3", rank: 3072 },
    { workspaceKey: "u1" },
    { workspaceKey: "u2" },
  ];

  // Reorder inside the ranked prefix: touches only p3.
  expect(planProjectPinReorder(current, ["p3", "p1", "p2", "u1", "u2"], "p3")).toEqual([
    { workspaceKey: "p3", rank: 0 },
  ]);

  // Promote an unranked pin into the ranked prefix: touches only u2.
  expect(planProjectPinReorder(current, ["p1", "u2", "p2", "p3", "u1"], "u2")).toEqual([
    { workspaceKey: "u2", rank: 1536 },
  ]);

  // Move a ranked pin past unranked pins to the bottom: ranks only displaced unranked pins + moved pin.
  expect(planProjectPinReorder(current, ["p2", "p3", "u1", "u2", "p1"], "p1")).toEqual([
    { workspaceKey: "u1", rank: 4096 },
    { workspaceKey: "u2", rank: 5120 },
    { workspaceKey: "p1", rank: 6144 },
  ]);
});
