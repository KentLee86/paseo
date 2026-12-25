import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import { PROJECT_WORKSPACE_PIN_RANK_KEY, planProjectPinReorder } from "./project-workspace-pin";
import { buildOrderedGroups } from "./workspaces/internal/projection";
import {
  WORKSPACE_MANUAL_ORDER_RANK_KEY,
  planSharedWorkspaceReorder,
  readWorkspaceOrderRank,
} from "./workspace-manual-order";
import {
  commitProjectPinOrderBatch,
  commitWorkspaceOrderBatch,
  executeRankUpdates,
  usePendingWorkspaceOrderStore,
  type WorkspaceMetadataConfirmation,
} from "./workspace-order-sync";

function makeWorkspace(
  id: string,
  projectId = "proj-1",
  overrides?: Partial<SidebarWorkspaceEntry>,
) {
  const placement: SidebarWorkspacePlacement = {
    workspaceKey: `srv:${id}`,
    serverId: "srv",
    workspaceId: id,
    projectViewKey: projectId,
    projectName: "Project",
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
  };
  const entry: SidebarWorkspaceEntry = {
    ...placement,
    workspaceDirectory: "",
    workspaceDirectoryLabel: "",
    title: null,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    labels: [],
    ...overrides,
  };
  return { placement, entry };
}

function makeProject(
  workspaces: SidebarWorkspacePlacement[],
  projectId = "proj-1",
): SidebarProjectEntry {
  return {
    viewKey: projectId,
    projectName: "Project",
    projectKind: "git",
    iconWorkingDir: `/repo/${projectId}`,
    hosts: [
      {
        serverId: "srv",
        projectId,
        iconWorkingDir: `/repo/${projectId}`,
        worktreeSupport: "supported",
      },
    ],
    workspaces,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("workspace order batch sync", () => {
  afterEach(() => {
    usePendingWorkspaceOrderStore.getState().reset();
  });

  it("executes updates in FIFO dispatch order with bounded concurrency", async () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const started: number[] = [];
    const gates = items.map(() => deferred<number>());
    let inFlight = 0;
    let maxInFlight = 0;

    const runPromise = executeRankUpdates({
      items,
      concurrency: 4,
      run: async (item) => {
        started.push(item);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await gates[item]!.promise;
        } finally {
          inFlight -= 1;
        }
      },
    });

    await Promise.resolve();
    expect(started).toEqual([0, 1, 2, 3]);
    expect(maxInFlight).toBe(4);

    for (let i = 0; i < items.length; i += 1) {
      gates[i]!.resolve(i * 10);
      await Promise.resolve();
      await Promise.resolve();
    }

    const result = await runPromise;
    expect(result.failed).toBe(false);
    expect(maxInFlight).toBe(4);
    expect(started).toEqual(items);
    expect(result.confirmed).toHaveLength(20);
  });

  it("stops scheduling further updates after a failure while draining in-flight calls", async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const started: number[] = [];
    const gates = items.map(() => deferred<string>());

    const runPromise = executeRankUpdates({
      items,
      concurrency: 2,
      run: async (item) => {
        started.push(item);
        return gates[item]!.promise;
      },
    });

    await Promise.resolve();
    expect(started).toEqual([0, 1]);

    gates[0]!.reject(new Error("disconnected"));
    gates[1]!.resolve("ok-1");

    const result = await runPromise;
    expect(result.failed).toBe(true);
    expect((result.error as Error).message).toBe("disconnected");
    expect(started).toEqual([0, 1]);
    expect(result.confirmed).toEqual([{ item: 1, result: "ok-1" }]);
  });

  it("keeps a 50-workspace move-to-top pinned to the target order across every incremental server update", async () => {
    const rows = Array.from({ length: 50 }, (_, i) =>
      makeWorkspace(`w-${String(i + 1).padStart(2, "0")}`),
    );
    const placements = rows.map((row) => row.placement);
    const entries = new Map(rows.map((row) => [row.entry.workspaceKey, row.entry]));
    const project = makeProject(placements, "proj-1");
    const targetPlacements = [placements[49]!, ...placements.slice(0, 49)];
    const targetIds = targetPlacements.map((row) => row.workspaceId);

    const updates = planSharedWorkspaceReorder(
      placements,
      targetPlacements,
      placements[49]!.workspaceKey,
      (key) => entries.get(key)?.workspaceOrderRank,
    );
    expect(updates).toHaveLength(50);

    const gates = new Map(updates.map((u) => [u.workspaceKey, deferred<void>()]));
    const applyLocal = vi.fn();

    const projectVisibleIds = (usePending: boolean) => {
      const pending = usePending
        ? usePendingWorkspaceOrderStore.getState().workspaceOrderRanks
        : undefined;
      const projection = buildOrderedGroups({
        projects: [project],
        pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
        pinnedWorkspaceOrder: [],
        groupMode: "project",
        workspaceSort: "manual",
        unownedWorkspaces: [],
        workspaceEntriesByKey: entries,
        pendingWorkspaceOrderRanks: pending,
      });
      return projection.unpinnedProjects[0]!.workspaces.map((w) => w.workspaceId);
    };

    const batchPromise = commitWorkspaceOrderBatch({
      projectViewKey: "proj-1",
      projectId: "proj-1",
      updates,
      concurrency: 8,
      applyLocal,
      persist: async ({ workspaceKey, rank }) => {
        await gates.get(workspaceKey)!.promise;
        // Simulate server broadcast arriving for this single workspace mid-batch.
        const prev = entries.get(workspaceKey)!;
        entries.set(workspaceKey, {
          ...prev,
          workspaceOrderRank: readWorkspaceOrderRank({ projectId: "proj-1", rank }, "proj-1"),
        });
        return {
          serverId: "srv",
          workspaceId: prev.workspaceId,
          metadata: { [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId: "proj-1", rank } },
        };
      },
      mergeConfirmed: (confirmed: readonly WorkspaceMetadataConfirmation[]) => {
        for (const item of confirmed) {
          const key = `${item.serverId}:${item.workspaceId}`;
          const prev = entries.get(key)!;
          entries.set(key, {
            ...prev,
            workspaceOrderRank: readWorkspaceOrderRank(
              item.metadata[WORKSPACE_MANUAL_ORDER_RANK_KEY],
              "proj-1",
            ),
          });
        }
      },
    });

    // Immediately after starting (before any RPC finishes): already in final order!
    expect(applyLocal).toHaveBeenCalledTimes(1);
    expect(
      usePendingWorkspaceOrderStore.getState().inFlightWorkspaceOrderProjects.has("proj-1"),
    ).toBe(true);
    expect(projectVisibleIds(true)).toEqual(targetIds);

    // Without the pending overlay, partial server updates climb w-50 upward one slot at a time.
    const rawMidBatchPositions: number[] = [];
    for (const update of updates) {
      gates.get(update.workspaceKey)!.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(projectVisibleIds(true)).toEqual(targetIds);
      rawMidBatchPositions.push(projectVisibleIds(false).indexOf("w-50"));
    }

    await batchPromise;

    // Confirm our test genuinely catches the sequential-climbing behavior without the overlay.
    expect(new Set(rawMidBatchPositions).size).toBeGreaterThan(10);
    // After completion, pending overlay is cleared and authoritative order matches with zero flicker.
    expect(usePendingWorkspaceOrderStore.getState().workspaceOrderRanks.size).toBe(0);
    expect(usePendingWorkspaceOrderStore.getState().inFlightWorkspaceOrderProjects.size).toBe(0);
    expect(projectVisibleIds(true)).toEqual(targetIds);
  });

  it("ignores pending workspace ranks belonging to a different projectId", () => {
    const a = makeWorkspace("a", "proj-2");
    const b = makeWorkspace("b", "proj-2");
    const project = makeProject([a.placement, b.placement], "proj-2");
    const entries = new Map([
      [a.entry.workspaceKey, a.entry],
      [b.entry.workspaceKey, b.entry],
    ]);

    usePendingWorkspaceOrderStore.getState().beginWorkspaceOrderBatch("proj-1", "proj-1", [
      { workspaceKey: b.entry.workspaceKey, rank: 1024 },
      { workspaceKey: a.entry.workspaceKey, rank: 2048 },
    ]);

    const projection = buildOrderedGroups({
      projects: [project],
      pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
      pinnedWorkspaceOrder: [],
      groupMode: "project",
      workspaceSort: "manual",
      unownedWorkspaces: [],
      workspaceEntriesByKey: entries,
      pendingWorkspaceOrderRanks: usePendingWorkspaceOrderStore.getState().workspaceOrderRanks,
    });
    expect(projection.unpinnedProjects[0]!.workspaces.map((w) => w.workspaceId)).toEqual([
      "a",
      "b",
    ]);
  });

  it("rolls back local changes when the first metadata update fails, and keeps partial commits otherwise", async () => {
    const revertLocal = vi.fn();
    const mergeConfirmed = vi.fn();

    await expect(
      commitWorkspaceOrderBatch({
        projectViewKey: "proj-1",
        projectId: "proj-1",
        updates: [
          { workspaceKey: "srv:a", rank: 1024 },
          { workspaceKey: "srv:b", rank: 2048 },
        ],
        concurrency: 1,
        applyLocal: vi.fn(),
        revertLocal,
        persist: async () => {
          throw new Error("offline");
        },
        mergeConfirmed,
      }),
    ).rejects.toThrow("offline");

    expect(revertLocal).toHaveBeenCalledTimes(1);
    expect(mergeConfirmed).not.toHaveBeenCalled();
    expect(usePendingWorkspaceOrderStore.getState().workspaceOrderRanks.size).toBe(0);
    expect(usePendingWorkspaceOrderStore.getState().inFlightWorkspaceOrderProjects.size).toBe(0);

    // Partial failure: first succeeds, second fails -> merge confirmed, do not call revertLocal.
    const revertPartial = vi.fn();
    const mergePartial = vi.fn();
    await expect(
      commitWorkspaceOrderBatch({
        projectViewKey: "proj-1",
        projectId: "proj-1",
        updates: [
          { workspaceKey: "srv:a", rank: 1024 },
          { workspaceKey: "srv:b", rank: 2048 },
        ],
        concurrency: 1,
        applyLocal: vi.fn(),
        revertLocal: revertPartial,
        persist: async ({ workspaceKey, rank }) => {
          if (workspaceKey === "srv:b") throw new Error("mid-batch drop");
          return {
            serverId: "srv",
            workspaceId: "a",
            metadata: { [WORKSPACE_MANUAL_ORDER_RANK_KEY]: { projectId: "proj-1", rank } },
          };
        },
        mergeConfirmed: mergePartial,
      }),
    ).rejects.toThrow("mid-batch drop");

    expect(revertPartial).not.toHaveBeenCalled();
    expect(mergePartial).toHaveBeenCalledTimes(1);
    expect(usePendingWorkspaceOrderStore.getState().workspaceOrderRanks.size).toBe(0);
  });

  it("applies project pin rank batches atomically and clears pending state on completion", async () => {
    const rows = ["p1", "p2", "p3", "p4"].map((id) =>
      makeWorkspace(id, "proj-1", { projectPinned: true }),
    );
    const placements = rows.map((row) => row.placement);
    const entries = new Map(rows.map((row) => [row.entry.workspaceKey, row.entry]));
    const project = makeProject(placements, "proj-1");
    const targetIds = ["p4", "p1", "p2", "p3"];
    const updates = planProjectPinReorder(
      placements.map((p) => ({ workspaceKey: p.workspaceKey })),
      targetIds.map((id) => `srv:${id}`),
      "srv:p4",
    );

    const gates = new Map(updates.map((u) => [u.workspaceKey, deferred<void>()]));
    const projectPinIds = () =>
      buildOrderedGroups({
        projects: [project],
        pinnedKeys: { pinnedWorkspaceKeys: [], pinnedAtByKey: {} },
        pinnedWorkspaceOrder: [],
        groupMode: "project",
        workspaceSort: "manual",
        unownedWorkspaces: [],
        workspaceEntriesByKey: entries,
        pendingProjectPinRanks: usePendingWorkspaceOrderStore.getState().projectPinRanks,
      }).unpinnedProjects[0]!.workspaces.map((w) => w.workspaceId);

    const batchPromise = commitProjectPinOrderBatch({
      projectViewKey: "proj-1",
      updates,
      persist: async ({ workspaceKey, rank }) => {
        await gates.get(workspaceKey)!.promise;
        const prev = entries.get(workspaceKey)!;
        entries.set(workspaceKey, { ...prev, projectPinRank: rank });
        return {
          serverId: "srv",
          workspaceId: prev.workspaceId,
          metadata: { [PROJECT_WORKSPACE_PIN_RANK_KEY]: rank },
        };
      },
      mergeConfirmed: (confirmed) => {
        for (const item of confirmed) {
          const key = `${item.serverId}:${item.workspaceId}`;
          const prev = entries.get(key)!;
          entries.set(key, {
            ...prev,
            projectPinRank: item.metadata[PROJECT_WORKSPACE_PIN_RANK_KEY] as number,
          });
        }
      },
    });

    expect(projectPinIds()).toEqual(targetIds);
    for (const update of updates) {
      gates.get(update.workspaceKey)!.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(projectPinIds()).toEqual(targetIds);
    }

    await batchPromise;
    expect(usePendingWorkspaceOrderStore.getState().projectPinRanks.size).toBe(0);
    expect(projectPinIds()).toEqual(targetIds);
  });
});
