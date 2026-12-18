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
  expect(planProjectPinReorder(
    [{ workspaceKey: "a" }, { workspaceKey: "b" }, { workspaceKey: "d" }],
    ["b", "c", "a"],
    "a",
  )).toEqual([]);
});
