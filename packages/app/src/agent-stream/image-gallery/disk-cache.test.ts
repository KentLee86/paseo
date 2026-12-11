import { beforeEach, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { GALLERY_CACHE_MAX_AGE } from "./cache-policy";

const fs = vi.hoisted(() => new Map<string, string>());
const gc = vi.hoisted(() => ({ collectDuringCopy: false }));
vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: async () => undefined,
  getInfoAsync: async (uri: string) => ({ exists: fs.has(uri), size: fs.get(uri)?.length ?? 0 }),
  readAsStringAsync: async (uri: string) => {
    if (!fs.has(uri)) throw new Error("missing");
    return fs.get(uri)!;
  },
  writeAsStringAsync: async (uri: string, text: string) => {
    fs.set(uri, text);
  },
  copyAsync: async ({ from, to }: { from: string; to: string }) => {
    if (gc.collectDuringCopy) {
      const { collectRetainedAttachmentIds } = await import("@/attachments/gc-retention");
      if (!collectRetainedAttachmentIds().has("original")) fs.delete(from);
    }
    if (!fs.has(from)) throw new Error("missing");
    fs.set(to, fs.get(from)!);
  },
  deleteAsync: async (uri: string) => {
    fs.delete(uri);
  },
  readDirectoryAsync: async (directory: string) =>
    [...fs.keys()]
      .filter((key) => key.startsWith(directory))
      .map((key) => key.slice(directory.length)),
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "sha256" },
  digestStringAsync: async (_algorithm: string, key: string) => key,
}));
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: {} }));

const original: AttachmentMetadata = {
  id: "original",
  storageKey: "file:///attachment.png",
  storageType: "native-file",
  mimeType: "image/png",
  byteSize: 4,
  createdAt: 1,
};
beforeEach(() => {
  gc.collectDuringCopy = false;
  vi.resetModules();
  fs.clear();
  fs.set(original.storageKey, "abcd");
});

it("retains freshly persisted bytes while copying them out of the attachment GC domain", async () => {
  const cache = await import("./disk-cache.native");
  gc.collectDuringCopy = true;
  const saved = await cache.acquireGalleryImage("copy-gc", async () => original);
  expect(fs.get(saved.storageKey)).toBe("abcd");
  const { collectRetainedAttachmentIds } = await import("@/attachments/gc-retention");
  expect(collectRetainedAttachmentIds().has(original.id)).toBe(false);
});

it("reuses original bytes after module restart and refetches if the OS removes the file", async () => {
  const locate = vi.fn(async () => original);
  let cache = await import("./disk-cache.native");
  const saved = await cache.acquireGalleryImage("identity", locate);
  expect(locate).toHaveBeenCalledTimes(1);
  vi.resetModules();
  cache = await import("./disk-cache.native");
  expect(await cache.acquireGalleryImage("identity", locate)).toMatchObject({
    storageKey: saved.storageKey,
  });
  expect(locate).toHaveBeenCalledTimes(1);
  fs.delete(saved.storageKey);
  await cache.acquireGalleryImage("identity", locate);
  expect(locate).toHaveBeenCalledTimes(2);
});

it("refetches expired bytes without extending their age on cache hits", async () => {
  const cache = await import("./disk-cache.native");
  const locate = vi.fn(async () => original);
  await cache.acquireGalleryImage("identity", locate);
  const path = "file:///cache/paseo-gallery/identity.json";
  const record = JSON.parse(fs.get(path)!);
  fs.set(
    path,
    JSON.stringify({
      ...record,
      createdAt: Date.now() - GALLERY_CACHE_MAX_AGE,
      lastAccess: Date.now(),
    }),
  );
  await cache.acquireGalleryImage("identity", locate);
  expect(locate).toHaveBeenCalledTimes(2);
});

it("keeps identical lossy thumbnails distinguishable when opening their different originals", async () => {
  const cache = await import("./disk-cache.native");
  fs.set("file:///a.original.160.thumb.jpg", "YWJjZA==");
  fs.set("file:///b.original.160.thumb.jpg", "YWJjZA==");
  const first = await cache.galleryThumbnail({
    ...original,
    id: "a",
    storageKey: "file:///a.original",
  });
  const second = await cache.galleryThumbnail({
    ...original,
    id: "b",
    storageKey: "file:///b.original",
  });
  expect(first).not.toBe(second);
  expect(first.split(",")[1]).toBe(second.split(",")[1]);
});
