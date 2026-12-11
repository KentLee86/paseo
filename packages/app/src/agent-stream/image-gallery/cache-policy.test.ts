import { expect, it } from "vitest";
import {
  galleryCacheEvictions,
  galleryNeighbors,
  GALLERY_CACHE_MAX_AGE,
  GALLERY_CACHE_MAX_BYTES,
} from "./cache-policy";

it("uses a three-day lifetime and a 256 MiB disk budget", () => {
  expect(GALLERY_CACHE_MAX_AGE).toBe(259_200_000);
  expect(GALLERY_CACHE_MAX_BYTES).toBe(268_435_456);
});

it("limits neighbors to three each side, nearest first, including boundaries", () => {
  expect(galleryNeighbors(10, 1000)).toEqual([11, 9, 12, 8, 13, 7]);
  expect(galleryNeighbors(0, 1000)).toEqual([1, 2, 3]);
  expect(galleryNeighbors(3, 4)).toEqual([2, 1, 0]);
  expect(galleryNeighbors(0, 1)).toEqual([]);
});

it("expires after three days from creation even when accessed recently", () => {
  const now = GALLERY_CACHE_MAX_AGE + 1;
  expect(
    galleryCacheEvictions(
      [
        { key: "expired", createdAt: 1, lastAccess: now, byteSize: 100 },
        { key: "live", createdAt: 2, lastAccess: now, byteSize: 100 },
      ],
      now,
    ),
  ).toEqual(["expired"]);
});

it("evicts expired files then least recently used originals to stay within the budget", () => {
  const now = GALLERY_CACHE_MAX_AGE + 1;
  expect(
    galleryCacheEvictions(
      [
        { key: "expired", createdAt: 0, lastAccess: now, byteSize: GALLERY_CACHE_MAX_BYTES },
        { key: "recent", createdAt: now, lastAccess: now, byteSize: GALLERY_CACHE_MAX_BYTES / 2 },
        { key: "old", createdAt: now, lastAccess: 1, byteSize: GALLERY_CACHE_MAX_BYTES / 2 },
        { key: "new", createdAt: now, lastAccess: now, byteSize: 1 },
      ],
      now,
    ),
  ).toEqual(["expired", "old"]);
});
