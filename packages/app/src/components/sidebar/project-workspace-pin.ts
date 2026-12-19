export const PROJECT_WORKSPACE_PIN_KEY = "paseo-patch.projectPinned";
export const PROJECT_WORKSPACE_PIN_RANK_KEY = "paseo-patch.projectPinRank";

const RANK_STEP = 1024;

export interface RankedPin {
  workspaceKey: string;
  rank?: number;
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

export function planProjectPinReorder(
  current: readonly RankedPin[],
  nextKeys: readonly string[],
  movedKey: string,
): Array<{ workspaceKey: string; rank: number }> {
  const from = current.findIndex((pin) => pin.workspaceKey === movedKey);
  const to = nextKeys.indexOf(movedKey);
  if (from < 0 || to < 0 || from === to || current.length !== nextKeys.length) return [];
  // A remote pin or reorder during the gesture can invalidate the list the user dragged.
  const remaining = current.filter((pin) => pin.workspaceKey !== movedKey);
  if (remaining.some((pin, i) => pin.workspaceKey !== nextKeys[i < to ? i : i + 1])) return [];

  const left = remaining[to - 1];
  const right = remaining[to];
  if (current.every((pin) => pin.rank !== undefined)) {
    const low = left?.rank;
    const high = right?.rank;
    let candidate: number;
    if (low === undefined) {
      candidate = (high ?? RANK_STEP) - RANK_STEP;
    } else if (high === undefined) {
      candidate = low + RANK_STEP;
    } else {
      candidate = low + (high - low) / 2;
    }
    if (
      readProjectPinRank(candidate) !== undefined &&
      (low === undefined || candidate > low) &&
      (high === undefined || candidate < high)
    ) {
      return [{ workspaceKey: movedKey, rank: candidate }];
    }
  }
  // Legacy pins have no rank. Rank the visible set when inserting between them or when
  // two neighbours have no representable space left between their ranks.
  const previous = new Map(current.map((pin) => [pin.workspaceKey, pin.rank]));
  return nextKeys.flatMap((workspaceKey, i) => {
    const rank = (i + 1) * RANK_STEP;
    return previous.get(workspaceKey) === rank ? [] : [{ workspaceKey, rank }];
  });
}
