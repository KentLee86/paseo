import {
  computeRankBetween,
  isRankSequenceOrdered,
  RANK_STEP,
  readProjectPinRank,
  type RankedPin,
  type RankUpdate,
} from "./project-workspace-pin";

export const WORKSPACE_MANUAL_ORDER_RANK_KEY = "paseo-patch.workspaceOrderRank";

export function readWorkspaceOrderRank(value: unknown, projectId: string): number | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("projectId" in value) ||
    value.projectId !== projectId
  ) {
    return undefined;
  }
  return "rank" in value ? readProjectPinRank(value.rank) : undefined;
}

interface WorkspaceOrderItem {
  workspaceKey: string;
  serverId: string;
}

type ReadRank = (workspaceKey: string) => number | undefined;

/** One project can group several hosts. Apply each host's ranks within its existing slots. */
export function applySharedWorkspaceOrder<T extends WorkspaceOrderItem>(
  items: T[],
  rankFor: ReadRank,
): T[] {
  if (!items.some(({ workspaceKey }) => rankFor(workspaceKey) !== undefined)) return items;
  const byHost = new Map<string, T[]>();
  for (const item of items) {
    const bucket = byHost.get(item.serverId) ?? [];
    if (bucket.length === 0) byHost.set(item.serverId, bucket);
    bucket.push(item);
  }
  for (const bucket of byHost.values()) {
    bucket
      .sort((a, b) => {
        const left = rankFor(a.workspaceKey);
        const right = rankFor(b.workspaceKey);
        if (left === undefined) return right === undefined ? 0 : -1;
        if (right === undefined) return 1;
        // Equal ranks can come from concurrent moves. Every client breaks the tie the same way.
        if (left !== right) return left - right;
        if (a.workspaceKey === b.workspaceKey) return 0;
        return a.workspaceKey < b.workspaceKey ? -1 : 1;
      })
      .reverse();
  }
  return items.map(({ serverId }) => byHost.get(serverId)!.pop()!);
}

/** Preserve the currently displayed order on the moved row's host when leaving automatic sorting. */
export function seedSharedWorkspaceOrder(
  next: readonly WorkspaceOrderItem[],
  movedKey: string,
  rankFor: ReadRank,
): RankUpdate[] {
  const host = next.find(({ workspaceKey }) => workspaceKey === movedKey)?.serverId;
  if (host === undefined) return [];
  return next
    .filter(({ serverId }) => serverId === host)
    .flatMap(({ workspaceKey }, index) => {
      const rank = (index + 1) * RANK_STEP;
      return rankFor(workspaceKey) === rank ? [] : [{ workspaceKey, rank }];
    });
}

/**
 * Plan minimal rank updates when unranked (newly created) workspaces sort before ranked ones.
 * Keeps already-ranked rows untouched whenever possible, and emits unranked-prefix updates from
 * highest rank downward so remote clients see the moved row jump in one step.
 */
function planUnrankedFirstReorder(
  current: readonly RankedPin[],
  nextKeys: readonly string[],
  movedKey: string,
): RankUpdate[] {
  const from = current.findIndex((item) => item.workspaceKey === movedKey);
  const to = nextKeys.indexOf(movedKey);
  if (from < 0 || to < 0 || from === to || current.length !== nextKeys.length) return [];
  const remaining = current.filter((item) => item.workspaceKey !== movedKey);
  if (remaining.some((item, i) => item.workspaceKey !== nextKeys[i < to ? i : i + 1])) return [];

  const previous = new Map(current.map((item) => [item.workspaceKey, item.rank]));
  const firstRanked = remaining.findIndex((item) => item.rank !== undefined);

  if (firstRanked >= 0 && isRankSequenceOrdered(remaining.slice(firstRanked))) {
    if (to >= firstRanked) {
      const low = to > firstRanked ? remaining[to - 1]!.rank : undefined;
      const high = to < remaining.length ? remaining[to]!.rank : undefined;
      const candidate = computeRankBetween(low, high);
      if (candidate !== undefined) {
        return previous.get(movedKey) === candidate
          ? []
          : [{ workspaceKey: movedKey, rank: candidate }];
      }
    } else {
      const high = remaining[firstRanked]!.rank!;
      const keysToRank = [
        movedKey,
        ...remaining.slice(to, firstRanked).map((item) => item.workspaceKey),
      ];
      const planned: RankUpdate[] = [];
      let nextRank = high;
      let valid = true;
      for (let i = keysToRank.length - 1; i >= 0; i -= 1) {
        const workspaceKey = keysToRank[i]!;
        const rank = nextRank - RANK_STEP;
        if (readProjectPinRank(rank) === undefined || !(rank < nextRank)) {
          valid = false;
          break;
        }
        nextRank = rank;
        if (previous.get(workspaceKey) !== rank) {
          planned.push({ workspaceKey, rank });
        }
      }
      if (valid) return planned;
    }
  }

  return rebuildRanks(nextKeys, previous, firstRanked < 0);
}

// First-time migration (no ranked neighbours yet) or exhausted precision between neighbours.
function rebuildRanks(
  nextKeys: readonly string[],
  previous: ReadonlyMap<string, number | undefined>,
  newestFirst: boolean,
): RankUpdate[] {
  const updates: RankUpdate[] = [];
  if (newestFirst) {
    for (let i = nextKeys.length - 1; i >= 0; i -= 1) {
      const workspaceKey = nextKeys[i]!;
      const rank = (i + 1) * RANK_STEP;
      if (previous.get(workspaceKey) !== rank) {
        updates.push({ workspaceKey, rank });
      }
    }
    return updates;
  }
  for (let i = 0; i < nextKeys.length; i += 1) {
    const workspaceKey = nextKeys[i]!;
    const rank = (i + 1) * RANK_STEP;
    if (previous.get(workspaceKey) !== rank) {
      updates.push({ workspaceKey, rank });
    }
  }
  return updates;
}

export function planSharedWorkspaceReorder(
  current: readonly WorkspaceOrderItem[],
  reorderedVisible: readonly WorkspaceOrderItem[],
  movedKey: string,
  rankFor: ReadRank,
): RankUpdate[] {
  const host = current.find(({ workspaceKey }) => workspaceKey === movedKey)?.serverId;
  if (host === undefined) return [];
  const sameHost = current.filter(({ serverId }) => serverId === host);
  const visible = reorderedVisible
    .filter(({ serverId }) => serverId === host)
    .map(({ workspaceKey }) => workspaceKey);
  const to = visible.indexOf(movedKey);
  if (to < 0) return [];
  const visibleKeys = new Set(visible);
  const before = sameHost
    .map(({ workspaceKey }) => workspaceKey)
    .filter((key) => visibleKeys.has(key));
  if (before.length !== visible.length || before.indexOf(movedKey) === to) return [];
  const otherVisible = before.filter((key) => key !== movedKey);
  if (otherVisible.some((key, i) => visible[i < to ? i : i + 1] !== key)) return [];

  // Only move the dragged row. Scrolling, a filter or the selected row can leave other rows
  // outside the drag list, and those rows must keep their order relative to each other.
  const keys = sameHost.map(({ workspaceKey }) => workspaceKey).filter((key) => key !== movedKey);
  const following = visible[to + 1];
  const insert =
    following === undefined ? keys.indexOf(visible[to - 1]!) + 1 : keys.indexOf(following);
  keys.splice(insert, 0, movedKey);
  return planUnrankedFirstReorder(
    sameHost.map(({ workspaceKey }) => ({ workspaceKey, rank: rankFor(workspaceKey) })),
    keys,
    movedKey,
  );
}
