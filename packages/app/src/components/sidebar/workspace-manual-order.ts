import { planProjectPinReorder, readProjectPinRank } from "./project-workspace-pin";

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
): ReturnType<typeof planProjectPinReorder> {
  const host = next.find(({ workspaceKey }) => workspaceKey === movedKey)?.serverId;
  if (host === undefined) return [];
  return next
    .filter(({ serverId }) => serverId === host)
    .flatMap(({ workspaceKey }, index) => {
      const rank = (index + 1) * 1024;
      return rankFor(workspaceKey) === rank ? [] : [{ workspaceKey, rank }];
    });
}

export function planSharedWorkspaceReorder(
  current: readonly WorkspaceOrderItem[],
  reorderedVisible: readonly WorkspaceOrderItem[],
  movedKey: string,
  rankFor: ReadRank,
): ReturnType<typeof planProjectPinReorder> {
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
  return planProjectPinReorder(
    sameHost.map(({ workspaceKey }) => ({ workspaceKey, rank: rankFor(workspaceKey) })),
    keys,
    movedKey,
  );
}
