const batch = 10;
const threshold = 5;
const capacity = batch * 3;

export type Range = { start: number; end: number };

export function initialRange(index: number, count: number): Range {
  const start = Math.max(0, Math.min(index - threshold, count - batch));
  return { start, end: Math.min(count, start + batch) };
}

// Only the direction of travel can trigger a fetch. A distant fling skips intervening pages.
export function advance(range: Range, from: number, to: number, count: number): Range {
  if (to < range.start || to >= range.end) return initialRange(to, count);
  if (to < from && to - range.start <= threshold && range.start > 0) {
    const start = Math.max(0, range.start - batch);
    return { start, end: Math.min(range.end, start + capacity) };
  }
  if (to > from && range.end - 1 - to <= threshold && range.end < count) {
    const end = Math.min(count, range.end + batch);
    return { start: Math.max(range.start, end - capacity), end };
  }
  return range;
}
