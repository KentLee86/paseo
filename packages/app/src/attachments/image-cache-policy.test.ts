import { describe, expect, it } from "vitest";
import {
  IMAGE_DISK_CACHE_MAX_AGE_MS,
  IMAGE_DISK_CACHE_MAX_BYTES,
  computeBoundedResize,
  computePixelBudgetResize,
  isCacheEntryExpired,
  selectCacheEvictions,
} from "./image-cache-policy";

describe("image cache policy", () => {
  it("expires entries strictly at the 3-day cachedAt boundary without extending on access", () => {
    const cachedAt = 1_000_000;
    const justBefore = cachedAt + IMAGE_DISK_CACHE_MAX_AGE_MS - 1;
    const exactExpiry = cachedAt + IMAGE_DISK_CACHE_MAX_AGE_MS;

    expect(isCacheEntryExpired(cachedAt, justBefore)).toBe(false);
    expect(isCacheEntryExpired(cachedAt, exactExpiry)).toBe(true);

    const evicted = selectCacheEvictions(
      [
        {
          key: "old-but-accessed-recently",
          cachedAt,
          lastAccessAt: exactExpiry - 10,
          byteSize: 100,
        },
        {
          key: "fresh",
          cachedAt: cachedAt + 1_000,
          lastAccessAt: cachedAt + 1_000,
          byteSize: 100,
        },
      ],
      exactExpiry,
    );
    expect(evicted).toEqual(new Set(["old-but-accessed-recently"]));
  });

  it("evicts least recently accessed entries when total size exceeds maxBytes", () => {
    const now = 10_000;
    const evicted = selectCacheEvictions(
      [
        { key: "a", cachedAt: now - 100, lastAccessAt: now - 90, byteSize: 120 * 1024 * 1024 },
        { key: "b", cachedAt: now - 100, lastAccessAt: now - 20, byteSize: 120 * 1024 * 1024 },
        { key: "c", cachedAt: now - 100, lastAccessAt: now - 10, byteSize: 120 * 1024 * 1024 },
      ],
      now,
      { maxBytes: IMAGE_DISK_CACHE_MAX_BYTES },
    );
    expect(evicted).toEqual(new Set(["a"]));
  });

  it("never upscales small images in bounded resize", () => {
    expect(computeBoundedResize(320, 240, 640, 1280)).toBeNull();
    expect(computeBoundedResize(640, 1280, 640, 1280)).toBeNull();
    expect(computeBoundedResize(1280, 2560, 640, 1280)).toEqual({ width: 640, height: 1280 });
    expect(computeBoundedResize(2000, 1000, 640, 1280)).toEqual({ width: 640, height: 320 });
  });

  it("keeps images up to 24 MP untouched and scales larger originals to a 20 MP budget", () => {
    expect(computePixelBudgetResize(6000, 4000)).toBeNull();
    const resized = computePixelBudgetResize(8000, 6000);
    expect(resized).not.toBeNull();
    expect(resized!.width * resized!.height).toBeLessThanOrEqual(20_000_000);
    expect(resized!.width / resized!.height).toBeCloseTo(8000 / 6000, 2);
  });
});
