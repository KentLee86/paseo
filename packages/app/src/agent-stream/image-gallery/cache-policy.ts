export const GALLERY_CACHE_MAX_AGE = 3 * 24 * 60 * 60 * 1000;
export const GALLERY_CACHE_MAX_BYTES = 256 * 1024 * 1024;

export interface GalleryCacheEntry {
  key: string;
  createdAt: number;
  lastAccess: number;
  byteSize: number;
}

export function galleryCacheEvictions(
  entries: readonly GalleryCacheEntry[],
  now: number,
): string[] {
  const evicted = entries.filter((entry) => now - entry.createdAt >= GALLERY_CACHE_MAX_AGE);
  const live = entries.filter((entry) => now - entry.createdAt < GALLERY_CACHE_MAX_AGE);
  let bytes = live.reduce((sum, entry) => sum + entry.byteSize, 0);
  live.sort((a, b) => a.lastAccess - b.lastAccess);
  for (const entry of live) {
    if (bytes <= GALLERY_CACHE_MAX_BYTES) break;
    evicted.push(entry);
    bytes -= entry.byteSize;
  }
  return evicted.map((entry) => entry.key);
}

/** Nearer neighbors first. The caller awaits each read and stops when selection changes. */
export function galleryNeighbors(index: number, count: number): number[] {
  const result: number[] = [];
  for (let distance = 1; distance <= 3; distance += 1) {
    for (const position of [index + distance, index - distance]) {
      if (position >= 0 && position < count) result.push(position);
    }
  }
  return result;
}
