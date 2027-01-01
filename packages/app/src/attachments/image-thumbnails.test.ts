import { describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { IMAGE_DISK_CACHE_MAX_AGE_MS } from "./image-cache-policy";
import {
  ensureAndroidImageVariant,
  ensureAndroidLargeLightboxUri,
  pruneAndroidImageThumbnails,
  safeThumbnailKey,
  type ThumbnailDeps,
  type ThumbnailFileInfo,
} from "./image-thumbnails";

function makeMemoryDeps(initialTime = 1_000_000) {
  let clock = initialTime;
  const files = new Map<string, { size: number; modificationTimeMs: number }>();
  const renderJpeg = vi.fn(
    async ({
      uri: _uri,
      resize,
      quality,
    }: {
      uri: string;
      resize: { width: number; height: number } | null;
      quality: number;
    }) => {
      const tmp = `file:///cache/tmp-${Math.random()}.jpg`;
      files.set(tmp, { size: 12_000, modificationTimeMs: clock });
      return {
        uri: tmp,
        width: resize?.width ?? 640,
        height: resize?.height ?? 480,
        quality,
      };
    },
  );
  const deps: ThumbnailDeps = {
    isAndroid: true,
    cacheDirectory: "file:///cache/",
    now: () => clock,
    async getInfo(uri): Promise<ThumbnailFileInfo> {
      if (uri.endsWith("/")) return { exists: true, size: null, modificationTimeMs: null };
      const file = files.get(uri);
      return file
        ? { exists: true, size: file.size, modificationTimeMs: file.modificationTimeMs }
        : { exists: false, size: null, modificationTimeMs: null };
    },
    async makeDirectory() {},
    async listDirectory(dir) {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      return Array.from(files.keys())
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    },
    async deleteFile(uri) {
      files.delete(uri);
    },
    async moveFile(from, to) {
      const data = files.get(from);
      if (data) {
        files.set(to, data);
        files.delete(from);
      }
    },
    getImageSize: vi.fn(async () => ({ width: 3000, height: 2000 })),
    renderJpeg,
  };
  return {
    deps,
    files,
    renderJpeg,
    advance(ms: number) {
      clock += ms;
    },
  };
}

function makeAttachment(overrides: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return {
    id: "img_1",
    mimeType: "image/png",
    storageType: "native-file",
    storageKey: "/cache/paseo-native-attachments/img_1.png",
    fileName: "photo.png",
    byteSize: 2 * 1024 * 1024,
    createdAt: 100,
    ...overrides,
  };
}

describe("android image thumbnails", () => {
  it("generates and reuses bounded chat and filmstrip JPEG variants", async () => {
    const env = makeMemoryDeps();
    const attachment = makeAttachment();

    const chatUri = await ensureAndroidImageVariant(attachment, "chat", env.deps);
    expect(chatUri).toContain(`${safeThumbnailKey("img_1")}.chat.jpg`);
    expect(env.renderJpeg).toHaveBeenCalledWith({
      uri: "file:///cache/paseo-native-attachments/img_1.png",
      resize: { width: 640, height: 427 },
      quality: 0.72,
    });

    const cachedChatUri = await ensureAndroidImageVariant(attachment, "chat", env.deps);
    expect(cachedChatUri).toBe(chatUri);
    expect(env.renderJpeg).toHaveBeenCalledTimes(1);

    const thumbUri = await ensureAndroidImageVariant(attachment, "filmstrip", env.deps);
    expect(thumbUri).toContain(`${safeThumbnailKey("img_1")}.thumb.jpg`);
    expect(env.renderJpeg).toHaveBeenLastCalledWith({
      uri: "file:///cache/paseo-native-attachments/img_1.png",
      resize: { width: 160, height: 107 },
      quality: 0.65,
    });
  });

  it("bypasses GIFs and small chat images without upscaling or re-encoding", async () => {
    const env = makeMemoryDeps();
    env.deps.getImageSize = vi.fn(async () => ({ width: 400, height: 300 }));

    const gifUri = await ensureAndroidImageVariant(
      makeAttachment({ id: "gif_1", mimeType: "image/gif", storageKey: "/cache/gif_1.gif" }),
      "chat",
      env.deps,
    );
    expect(gifUri).toBe("file:///cache/gif_1.gif");

    const smallUri = await ensureAndroidImageVariant(
      makeAttachment({ id: "small_1", byteSize: 64 * 1024 }),
      "chat",
      env.deps,
    );
    expect(smallUri).toBe("file:///cache/paseo-native-attachments/img_1.png");
    expect(env.renderJpeg).not.toHaveBeenCalled();
  });

  it("creates a 20 MP display variant only when an image exceeds 24 MP", async () => {
    const env = makeMemoryDeps();
    await expect(
      ensureAndroidLargeLightboxUri("file:///cache/normal.png", 6000, 4000, env.deps),
    ).resolves.toBeNull();

    const largeUri = await ensureAndroidLargeLightboxUri(
      "file:///cache/huge.png",
      8000,
      6000,
      env.deps,
    );
    expect(largeUri).toMatch(/\.large\.jpg$/);
    expect(env.renderJpeg).toHaveBeenCalledTimes(1);
    const call = env.renderJpeg.mock.calls[0]![0];
    expect(call.resize!.width * call.resize!.height).toBeLessThanOrEqual(20_000_000);
    expect(call.quality).toBe(0.9);
  });

  it("prunes orphaned, expired, and oversized thumbnails", async () => {
    const env = makeMemoryDeps(10_000);
    const activeKey = safeThumbnailKey("keep");
    const orphanKey = safeThumbnailKey("drop");
    const oldKey = safeThumbnailKey("old");

    env.files.set(`file:///cache/paseo-image-thumbs/${activeKey}.chat.jpg`, {
      size: 500,
      modificationTimeMs: 10_000,
    });
    env.files.set(`file:///cache/paseo-image-thumbs/${orphanKey}.chat.jpg`, {
      size: 500,
      modificationTimeMs: 10_000,
    });
    env.files.set(`file:///cache/paseo-image-thumbs/${oldKey}.thumb.jpg`, {
      size: 500,
      modificationTimeMs: 10_000,
    });

    env.advance(IMAGE_DISK_CACHE_MAX_AGE_MS);
    env.files.set(`file:///cache/paseo-image-thumbs/${activeKey}.chat.jpg`, {
      size: 500,
      modificationTimeMs: 10_000 + IMAGE_DISK_CACHE_MAX_AGE_MS - 1_000,
    });

    const deleted = await pruneAndroidImageThumbnails(
      { activeAttachmentIds: new Set(["keep", "old"]), maxBytes: 400 },
      env.deps,
    );
    expect(deleted).toContain(`${orphanKey}.chat.jpg`);
    expect(deleted).toContain(`${oldKey}.thumb.jpg`);
    expect(deleted).toContain(`${activeKey}.chat.jpg`);
    expect(env.files.size).toBe(0);
  });
});
