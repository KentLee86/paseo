export const IMAGE_DISK_CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
export const IMAGE_DISK_CACHE_MAX_BYTES = 256 * 1024 * 1024;
export const IMAGE_THUMB_CACHE_MAX_BYTES = 64 * 1024 * 1024;

export const CHAT_IMAGE_MAX_WIDTH = 640;
export const CHAT_IMAGE_MAX_HEIGHT = 1280;
export const CHAT_IMAGE_QUALITY = 0.72;
export const CHAT_IMAGE_BYPASS_MAX_BYTES = 256 * 1024;

export const FILMSTRIP_THUMB_SIZE = 160;
export const FILMSTRIP_THUMB_QUALITY = 0.65;

export const LIGHTBOX_MAX_PIXELS = 24_000_000;
export const LIGHTBOX_SAFE_MAX_PIXELS = 20_000_000;
export const LIGHTBOX_LARGE_QUALITY = 0.9;

export interface CachePolicyEntry {
  key: string;
  cachedAt: number;
  lastAccessAt: number;
  byteSize: number;
}

export interface CacheEvictionOptions {
  maxAgeMs?: number;
  maxBytes?: number;
  maxEntries?: number;
}

export function isCacheEntryExpired(
  cachedAt: number,
  now: number,
  maxAgeMs = IMAGE_DISK_CACHE_MAX_AGE_MS,
): boolean {
  return !Number.isFinite(cachedAt) || now - cachedAt >= maxAgeMs;
}

export function selectCacheEvictions<T extends CachePolicyEntry>(
  entries: readonly T[],
  now: number,
  options: CacheEvictionOptions = {},
): Set<string> {
  const maxAgeMs = options.maxAgeMs ?? IMAGE_DISK_CACHE_MAX_AGE_MS;
  const maxBytes = options.maxBytes ?? IMAGE_DISK_CACHE_MAX_BYTES;
  const maxEntries = options.maxEntries;

  const evicted = new Set<string>();
  const kept: T[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if (isCacheEntryExpired(entry.cachedAt, now, maxAgeMs)) {
      evicted.add(entry.key);
      continue;
    }
    kept.push(entry);
    totalBytes += Math.max(0, entry.byteSize);
  }

  const exceedsEntries = () => maxEntries !== undefined && kept.length > maxEntries;
  const exceedsBytes = () => totalBytes > maxBytes;
  if (!exceedsEntries() && !exceedsBytes()) {
    return evicted;
  }

  // Evict least recently accessed entries first; break ties by older cachedAt.
  kept.sort((a, b) => a.lastAccessAt - b.lastAccessAt || a.cachedAt - b.cachedAt);
  let index = 0;
  let remaining = kept.length;
  const limitEntries = maxEntries ?? Number.POSITIVE_INFINITY;
  while (index < kept.length && (remaining > limitEntries || totalBytes > maxBytes)) {
    const candidate = kept[index]!;
    evicted.add(candidate.key);
    totalBytes -= Math.max(0, candidate.byteSize);
    remaining -= 1;
    index += 1;
  }

  return evicted;
}

export function computeBoundedResize(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } | null {
  if (width <= 0 || height <= 0 || maxWidth <= 0 || maxHeight <= 0) {
    return null;
  }
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  if (scale >= 1) {
    return null;
  }
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function computePixelBudgetResize(
  width: number,
  height: number,
  maxPixels = LIGHTBOX_SAFE_MAX_PIXELS,
  triggerPixels = LIGHTBOX_MAX_PIXELS,
): { width: number; height: number } | null {
  if (width <= 0 || height <= 0 || maxPixels <= 0) {
    return null;
  }
  const pixels = width * height;
  if (pixels <= triggerPixels) {
    return null;
  }
  const scale = Math.sqrt(maxPixels / pixels);
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}
