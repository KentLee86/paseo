import { create } from "zustand";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { RankUpdate } from "./project-workspace-pin";

export const WORKSPACE_ORDER_UPDATE_CONCURRENCY = 8;

export interface PendingWorkspaceOrderRank {
  projectId: string;
  rank: number;
  token: symbol;
}

export interface PendingProjectPinRank {
  rank: number;
  token: symbol;
}

export interface WorkspaceMetadataConfirmation {
  serverId: string;
  workspaceId: string;
  metadata: Record<string, JsonValue>;
}

interface PendingWorkspaceOrderState {
  workspaceOrderRanks: ReadonlyMap<string, PendingWorkspaceOrderRank>;
  projectPinRanks: ReadonlyMap<string, PendingProjectPinRank>;
  inFlightWorkspaceOrderProjects: ReadonlyMap<string, symbol>;
  inFlightProjectPinProjects: ReadonlyMap<string, symbol>;
  beginWorkspaceOrderBatch: (
    projectViewKey: string,
    projectId: string,
    updates: readonly RankUpdate[],
  ) => symbol;
  finishWorkspaceOrderBatch: (projectViewKey: string, token: symbol) => void;
  beginProjectPinBatch: (projectViewKey: string, updates: readonly RankUpdate[]) => symbol;
  finishProjectPinBatch: (projectViewKey: string, token: symbol) => void;
  reset: () => void;
}

const EMPTY_WORKSPACE_ORDER_RANKS: ReadonlyMap<string, PendingWorkspaceOrderRank> = new Map();
const EMPTY_PROJECT_PIN_RANKS: ReadonlyMap<string, PendingProjectPinRank> = new Map();
const EMPTY_IN_FLIGHT: ReadonlyMap<string, symbol> = new Map();

export const usePendingWorkspaceOrderStore = create<PendingWorkspaceOrderState>()((set) => ({
  workspaceOrderRanks: EMPTY_WORKSPACE_ORDER_RANKS,
  projectPinRanks: EMPTY_PROJECT_PIN_RANKS,
  inFlightWorkspaceOrderProjects: EMPTY_IN_FLIGHT,
  inFlightProjectPinProjects: EMPTY_IN_FLIGHT,
  beginWorkspaceOrderBatch: (projectViewKey, projectId, updates) => {
    const token = Symbol(`workspace-order:${projectViewKey}`);
    set((state) => {
      const nextRanks = new Map(state.workspaceOrderRanks);
      for (const { workspaceKey, rank } of updates) {
        nextRanks.set(workspaceKey, { projectId, rank, token });
      }
      const nextInFlight = new Map(state.inFlightWorkspaceOrderProjects);
      nextInFlight.set(projectViewKey, token);
      return {
        workspaceOrderRanks: nextRanks,
        inFlightWorkspaceOrderProjects: nextInFlight,
      };
    });
    return token;
  },
  finishWorkspaceOrderBatch: (projectViewKey, token) => {
    set((state) => {
      let ranksChanged = false;
      const nextRanks = new Map(state.workspaceOrderRanks);
      for (const [workspaceKey, entry] of nextRanks) {
        if (entry.token === token) {
          nextRanks.delete(workspaceKey);
          ranksChanged = true;
        }
      }
      const inFlightMatches = state.inFlightWorkspaceOrderProjects.get(projectViewKey) === token;
      if (!ranksChanged && !inFlightMatches) return state;
      const nextInFlight = inFlightMatches
        ? new Map(state.inFlightWorkspaceOrderProjects)
        : state.inFlightWorkspaceOrderProjects;
      if (inFlightMatches) {
        (nextInFlight as Map<string, symbol>).delete(projectViewKey);
      }
      return {
        workspaceOrderRanks: ranksChanged
          ? nextRanks.size === 0
            ? EMPTY_WORKSPACE_ORDER_RANKS
            : nextRanks
          : state.workspaceOrderRanks,
        inFlightWorkspaceOrderProjects:
          nextInFlight.size === 0 ? EMPTY_IN_FLIGHT : nextInFlight,
      };
    });
  },
  beginProjectPinBatch: (projectViewKey, updates) => {
    const token = Symbol(`project-pin:${projectViewKey}`);
    set((state) => {
      const nextRanks = new Map(state.projectPinRanks);
      for (const { workspaceKey, rank } of updates) {
        nextRanks.set(workspaceKey, { rank, token });
      }
      const nextInFlight = new Map(state.inFlightProjectPinProjects);
      nextInFlight.set(projectViewKey, token);
      return {
        projectPinRanks: nextRanks,
        inFlightProjectPinProjects: nextInFlight,
      };
    });
    return token;
  },
  finishProjectPinBatch: (projectViewKey, token) => {
    set((state) => {
      let ranksChanged = false;
      const nextRanks = new Map(state.projectPinRanks);
      for (const [workspaceKey, entry] of nextRanks) {
        if (entry.token === token) {
          nextRanks.delete(workspaceKey);
          ranksChanged = true;
        }
      }
      const inFlightMatches = state.inFlightProjectPinProjects.get(projectViewKey) === token;
      if (!ranksChanged && !inFlightMatches) return state;
      const nextInFlight = inFlightMatches
        ? new Map(state.inFlightProjectPinProjects)
        : state.inFlightProjectPinProjects;
      if (inFlightMatches) {
        (nextInFlight as Map<string, symbol>).delete(projectViewKey);
      }
      return {
        projectPinRanks: ranksChanged
          ? nextRanks.size === 0
            ? EMPTY_PROJECT_PIN_RANKS
            : nextRanks
          : state.projectPinRanks,
        inFlightProjectPinProjects: nextInFlight.size === 0 ? EMPTY_IN_FLIGHT : nextInFlight,
      };
    });
  },
  reset: () => {
    set({
      workspaceOrderRanks: EMPTY_WORKSPACE_ORDER_RANKS,
      projectPinRanks: EMPTY_PROJECT_PIN_RANKS,
      inFlightWorkspaceOrderProjects: EMPTY_IN_FLIGHT,
      inFlightProjectPinProjects: EMPTY_IN_FLIGHT,
    });
  },
}));

export interface RankUpdateBatchResult<TItem, TResult> {
  confirmed: Array<{ item: TItem; result: TResult }>;
  error: unknown;
  failed: boolean;
}

/**
 * Run metadata rank updates with bounded concurrency in FIFO dispatch order.
 * Stops scheduling new requests as soon as one fails, then waits for in-flight requests to settle.
 */
export async function executeRankUpdates<TItem, TResult>(input: {
  items: readonly TItem[];
  concurrency?: number;
  run: (item: TItem) => Promise<TResult>;
}): Promise<RankUpdateBatchResult<TItem, TResult>> {
  const { items, run } = input;
  const concurrency = Math.max(
    1,
    Math.min(input.concurrency ?? WORKSPACE_ORDER_UPDATE_CONCURRENCY, items.length || 1),
  );
  const confirmed: Array<{ item: TItem; result: TResult }> = [];
  let nextIndex = 0;
  let failed = false;
  let firstError: unknown = null;

  async function worker(): Promise<void> {
    while (!failed) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      const item = items[index]!;
      try {
        const result = await run(item);
        confirmed.push({ item, result });
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { confirmed, error: firstError, failed };
}

export async function commitWorkspaceOrderBatch<TUpdate extends RankUpdate>(input: {
  projectViewKey: string;
  projectId: string;
  updates: readonly TUpdate[];
  applyLocal: () => void;
  revertLocal?: () => void;
  persist: (update: TUpdate) => Promise<WorkspaceMetadataConfirmation>;
  mergeConfirmed: (confirmed: readonly WorkspaceMetadataConfirmation[]) => void;
  concurrency?: number;
}): Promise<void> {
  const token = usePendingWorkspaceOrderStore
    .getState()
    .beginWorkspaceOrderBatch(input.projectViewKey, input.projectId, input.updates);
  try {
    input.applyLocal();
    const batch = await executeRankUpdates({
      items: input.updates,
      concurrency: input.concurrency,
      run: input.persist,
    });
    if (batch.confirmed.length > 0) {
      input.mergeConfirmed(batch.confirmed.map(({ result }) => result));
    }
    if (batch.failed) {
      if (batch.confirmed.length === 0) {
        input.revertLocal?.();
      }
      throw batch.error;
    }
  } finally {
    usePendingWorkspaceOrderStore
      .getState()
      .finishWorkspaceOrderBatch(input.projectViewKey, token);
  }
}

export async function commitProjectPinOrderBatch<TUpdate extends RankUpdate>(input: {
  projectViewKey: string;
  updates: readonly TUpdate[];
  persist: (update: TUpdate) => Promise<WorkspaceMetadataConfirmation>;
  mergeConfirmed: (confirmed: readonly WorkspaceMetadataConfirmation[]) => void;
  concurrency?: number;
}): Promise<void> {
  const token = usePendingWorkspaceOrderStore
    .getState()
    .beginProjectPinBatch(input.projectViewKey, input.updates);
  try {
    const batch = await executeRankUpdates({
      items: input.updates,
      concurrency: input.concurrency,
      run: input.persist,
    });
    if (batch.confirmed.length > 0) {
      input.mergeConfirmed(batch.confirmed.map(({ result }) => result));
    }
    if (batch.failed) {
      throw batch.error;
    }
  } finally {
    usePendingWorkspaceOrderStore.getState().finishProjectPinBatch(input.projectViewKey, token);
  }
}
