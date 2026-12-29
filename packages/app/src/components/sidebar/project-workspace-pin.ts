export const PROJECT_WORKSPACE_PIN_KEY = "paseo-patch.projectPinned";
export const PROJECT_WORKSPACE_PIN_RANK_KEY = "paseo-patch.projectPinRank";

export const RANK_STEP = 1024;

export interface RankedPin {
  workspaceKey: string;
  rank?: number;
}

export interface RankUpdate {
  workspaceKey: string;
  rank: number;
}

export function readProjectPinRank(value: unknown): number | undefined {
  return typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? value
    : undefined;
}

export function compareProjectPinOrder(left: RankedPin, right: RankedPin): number {
  if (left.rank === undefined) return right.rank === undefined ? 0 : 1;
  if (right.rank === undefined) return -1;
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.workspaceKey === right.workspaceKey) return 0;
  return left.workspaceKey < right.workspaceKey ? -1 : 1;
}

export function isRankSequenceOrdered(items: readonly RankedPin[]): boolean {
  for (let i = 0; i < items.length; i += 1) {
    const current = items[i]!;
    if (current.rank === undefined) return false;
    if (i === 0) continue;
    const previous = items[i - 1]!;
    if (previous.rank! > current.rank) return false;
    if (previous.rank === current.rank && previous.workspaceKey >= current.workspaceKey) {
      return false;
    }
  }
  return true;
}

export function computeRankBetween(
  low: number | undefined,
  high: number | undefined,
): number | undefined {
  let candidate: number;
  if (low === undefined) {
    candidate = (high ?? RANK_STEP) - RANK_STEP;
  } else if (high === undefined) {
    candidate = low + RANK_STEP;
  } else {
    candidate = low + (high - low) / 2;
  }
  if (
    readProjectPinRank(candidate) === undefined ||
    (low !== undefined && !(candidate > low)) ||
    (high !== undefined && !(candidate < high))
  ) {
    return undefined;
  }
  return candidate;
}

export function planProjectPinReorder(
  current: readonly RankedPin[],
  nextKeys: readonly string[],
  movedKey: string,
): RankUpdate[] {
  const from = current.findIndex((pin) => pin.workspaceKey === movedKey);
  const to = nextKeys.indexOf(movedKey);
  if (from < 0 || to < 0 || from === to || current.length !== nextKeys.length) return [];
  // A remote pin or reorder during the gesture can invalidate the list the user dragged.
  const remaining = current.filter((pin) => pin.workspaceKey !== movedKey);
  if (remaining.some((pin, i) => pin.workspaceKey !== nextKeys[i < to ? i : i + 1])) return [];

  const previous = new Map(current.map((pin) => [pin.workspaceKey, pin.rank]));
  const firstUnranked = remaining.findIndex((pin) => pin.rank === undefined);
  const rankedCount = firstUnranked < 0 ? remaining.length : firstUnranked;
  const unrankedTailValid = remaining.slice(rankedCount).every((pin) => pin.rank === undefined);

  if (
    rankedCount > 0 &&
    unrankedTailValid &&
    isRankSequenceOrdered(remaining.slice(0, rankedCount))
  ) {
    if (to <= rankedCount) {
      const low = to > 0 ? remaining[to - 1]!.rank : undefined;
      const high = to < rankedCount ? remaining[to]!.rank : undefined;
      const candidate = computeRankBetween(low, high);
      if (candidate !== undefined) {
        return previous.get(movedKey) === candidate
          ? []
          : [{ workspaceKey: movedKey, rank: candidate }];
      }
    } else {
      const low = remaining[rankedCount - 1]!.rank!;
      const keysToRank = [
        ...remaining.slice(rankedCount, to).map((pin) => pin.workspaceKey),
        movedKey,
      ];
      const planned: RankUpdate[] = [];
      let prevRank = low;
      let valid = true;
      for (const workspaceKey of keysToRank) {
        const rank = prevRank + RANK_STEP;
        if (readProjectPinRank(rank) === undefined || !(rank > prevRank)) {
          valid = false;
          break;
        }
        prevRank = rank;
        if (previous.get(workspaceKey) !== rank) {
          planned.push({ workspaceKey, rank });
        }
      }
      if (valid) return planned;
    }
  }

  // Legacy pins have no rank. Rank the visible set when inserting between them or when
  // two neighbours have no representable space left between their ranks.
  return nextKeys.flatMap((workspaceKey, i) => {
    const rank = (i + 1) * RANK_STEP;
    return previous.get(workspaceKey) === rank ? [] : [{ workspaceKey, rank }];
  });
}
