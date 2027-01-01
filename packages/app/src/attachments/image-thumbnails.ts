import { Image } from "react-native";
import { isRasterImageMimeType } from "@/attachments/file-types";
import {
  CHAT_IMAGE_BYPASS_MAX_BYTES,
  CHAT_IMAGE_MAX_HEIGHT,
  CHAT_IMAGE_MAX_WIDTH,
  CHAT_IMAGE_QUALITY,
  FILMSTRIP_THUMB_QUALITY,
  FILMSTRIP_THUMB_SIZE,
  IMAGE_DISK_CACHE_MAX_AGE_MS,
  IMAGE_THUMB_CACHE_MAX_BYTES,
  LIGHTBOX_LARGE_QUALITY,
  LIGHTBOX_MAX_PIXELS,
  LIGHTBOX_SAFE_MAX_PIXELS,
  computeBoundedResize,
  computePixelBudgetResize,
  isCacheEntryExpired,
  selectCacheEvictions,
} from "@/attachments/image-cache-policy";
import type { AttachmentMetadata } from "@/attachments/types";
import { pathToFileUri } from "@/attachments/utils";
import { isAndroid } from "@/constants/platform";

export type AndroidImageVariant = "chat" | "filmstrip" | "lightbox-large";

const THUMB_DIRECTORY_NAME = "paseo-image-thumbs";
const CHAT_SUFFIX = ".chat.jpg";
const FILMSTRIP_SUFFIX = ".thumb.jpg";
const LARGE_SUFFIX = ".large.jpg";

export interface ThumbnailFileInfo {
  exists: boolean;
  size: number | null;
  modificationTimeMs: number | null;
}

export interface ThumbnailDeps {
  isAndroid: boolean;
  cacheDirectory: string | null;
  now: () => number;
  getInfo: (uri: string) => Promise<ThumbnailFileInfo>;
  makeDirectory: (uri: string) => Promise<void>;
  listDirectory: (uri: string) => Promise<string[]>;
  deleteFile: (uri: string) => Promise<void>;
  moveFile: (from: string, to: string) => Promise<void>;
  getImageSize: (uri: string) => Promise<{ width: number; height: number }>;
  renderJpeg: (input: {
    uri: string;
    resize: { width: number; height: number } | null;
    quality: number;
  }) => Promise<{ uri: string; width: number; height: number }>;
}

const inFlight = new Map<string, Promise<string | null>>();

function hashString(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function safeThumbnailKey(id: string): string {
  const sanitized = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "img";
  return `${sanitized}_${hashString(id)}`;
}

export function isTransformableAndroidRaster(mimeType: string): boolean {
  const normalized = mimeType.trim().toLowerCase();
  return (
    isRasterImageMimeType(normalized) &&
    normalized !== "image/gif" &&
    normalized !== "image/svg+xml"
  );
}

function normalizeModificationTimeMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  // expo-file-system returns seconds on mobile platforms.
  return value < 10_000_000_000 ? value * 1000 : value;
}

async function createDefaultDeps(): Promise<ThumbnailDeps> {
  const FileSystem = await import("expo-file-system/legacy");
  const { ImageManipulator, SaveFormat } = await import("expo-image-manipulator");
  return {
    isAndroid,
    cacheDirectory: FileSystem.cacheDirectory,
    now: Date.now,
    async getInfo(uri) {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) {
        return { exists: false, size: null, modificationTimeMs: null };
      }
      const typed = info as { size?: number; modificationTime?: number };
      return {
        exists: true,
        size: typeof typed.size === "number" ? typed.size : null,
        modificationTimeMs: normalizeModificationTimeMs(typed.modificationTime),
      };
    },
    async makeDirectory(uri) {
      await FileSystem.makeDirectoryAsync(uri, { intermediates: true });
    },
    async listDirectory(uri) {
      return await FileSystem.readDirectoryAsync(uri);
    },
    async deleteFile(uri) {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    },
    async moveFile(from, to) {
      try {
        await FileSystem.deleteAsync(to, { idempotent: true });
        await FileSystem.moveAsync({ from, to });
      } catch {
        await FileSystem.copyAsync({ from, to });
        await FileSystem.deleteAsync(from, { idempotent: true });
      }
    },
    getImageSize(uri) {
      return new Promise((resolve, reject) => {
        Image.getSize(uri, (width, height) => resolve({ width, height }), reject);
      });
    },
    async renderJpeg({ uri, resize, quality }) {
      const context = ImageManipulator.manipulate(uri);
      let rendered: Awaited<ReturnType<typeof context.renderAsync>> | null = null;
      try {
        if (resize) {
          context.resize(resize);
        }
        rendered = await context.renderAsync();
        const saved = await rendered.saveAsync({
          format: SaveFormat.JPEG,
          compress: quality,
        });
        return { uri: saved.uri, width: rendered.width, height: rendered.height };
      } finally {
        rendered?.release();
        context.release();
      }
    },
  };
}

async function resolveDeps(deps?: Partial<ThumbnailDeps>): Promise<ThumbnailDeps> {
  if (
    deps?.isAndroid !== undefined &&
    deps.cacheDirectory !== undefined &&
    deps.now &&
    deps.getInfo &&
    deps.makeDirectory &&
    deps.listDirectory &&
    deps.deleteFile &&
    deps.moveFile &&
    deps.getImageSize &&
    deps.renderJpeg
  ) {
    return deps as ThumbnailDeps;
  }
  const defaults = await createDefaultDeps();
  return { ...defaults, ...deps };
}

function getThumbDir(cacheDirectory: string): string {
  const base = cacheDirectory.endsWith("/") ? cacheDirectory : `${cacheDirectory}/`;
  return `${base}${THUMB_DIRECTORY_NAME}/`;
}

async function ensureDir(deps: ThumbnailDeps, dir: string): Promise<void> {
  const info = await deps.getInfo(dir);
  if (!info.exists) {
    await deps.makeDirectory(dir);
  }
}

function isFreshFile(info: ThumbnailFileInfo, now: number, maxAgeMs: number): boolean {
  if (!info.exists || (info.size !== null && info.size <= 0)) {
    return false;
  }
  if (info.modificationTimeMs === null) {
    return true;
  }
  return !isCacheEntryExpired(info.modificationTimeMs, now, maxAgeMs);
}

async function coalesce(key: string, run: () => Promise<string | null>): Promise<string | null> {
  const existing = inFlight.get(key);
  if (existing) {
    return await existing;
  }
  const promise = run().finally(() => {
    if (inFlight.get(key) === promise) {
      inFlight.delete(key);
    }
  });
  inFlight.set(key, promise);
  return await promise;
}

export async function ensureAndroidImageVariant(
  attachment: AttachmentMetadata,
  variant: "chat" | "filmstrip",
  depsInput?: Partial<ThumbnailDeps>,
): Promise<string> {
  const originalUri = pathToFileUri(attachment.storageKey);
  if (
    attachment.storageType !== "native-file" ||
    !originalUri.startsWith("file://") ||
    !isTransformableAndroidRaster(attachment.mimeType)
  ) {
    return originalUri;
  }

  const deps = await resolveDeps(depsInput);
  if (!deps.isAndroid || !deps.cacheDirectory) {
    return originalUri;
  }

  const dir = getThumbDir(deps.cacheDirectory);
  const suffix = variant === "chat" ? CHAT_SUFFIX : FILMSTRIP_SUFFIX;
  const targetUri = `${dir}${safeThumbnailKey(attachment.id)}${suffix}`;

  const result = await coalesce(targetUri, async () => {
    try {
      const existing = await deps.getInfo(targetUri);
      if (isFreshFile(existing, deps.now(), IMAGE_DISK_CACHE_MAX_AGE_MS)) {
        return targetUri;
      }

      const maxWidth = variant === "chat" ? CHAT_IMAGE_MAX_WIDTH : FILMSTRIP_THUMB_SIZE;
      const maxHeight = variant === "chat" ? CHAT_IMAGE_MAX_HEIGHT : FILMSTRIP_THUMB_SIZE;
      const quality = variant === "chat" ? CHAT_IMAGE_QUALITY : FILMSTRIP_THUMB_QUALITY;

      let dimensions: { width: number; height: number } | null = null;
      try {
        dimensions = await deps.getImageSize(originalUri);
      } catch {
        dimensions = null;
      }

      const resize = dimensions
        ? computeBoundedResize(dimensions.width, dimensions.height, maxWidth, maxHeight)
        : null;

      if (
        variant === "chat" &&
        dimensions !== null &&
        resize === null &&
        attachment.byteSize != null &&
        attachment.byteSize <= CHAT_IMAGE_BYPASS_MAX_BYTES
      ) {
        return originalUri;
      }

      await ensureDir(deps, dir);
      const rendered = await deps.renderJpeg({ uri: originalUri, resize, quality });
      if (dimensions === null) {
        const fallbackResize = computeBoundedResize(
          rendered.width,
          rendered.height,
          maxWidth,
          maxHeight,
        );
        if (fallbackResize) {
          await deps.deleteFile(rendered.uri);
          const resized = await deps.renderJpeg({
            uri: originalUri,
            resize: fallbackResize,
            quality,
          });
          await deps.moveFile(resized.uri, targetUri);
          return targetUri;
        }
      }

      await deps.moveFile(rendered.uri, targetUri);
      return targetUri;
    } catch {
      return originalUri;
    }
  });

  return result ?? originalUri;
}

export async function ensureAndroidLargeLightboxUri(
  sourceFileUri: string,
  width: number,
  height: number,
  depsInput?: Partial<ThumbnailDeps>,
): Promise<string | null> {
  if (!sourceFileUri.startsWith("file://")) {
    return null;
  }
  const resize = computePixelBudgetResize(
    width,
    height,
    LIGHTBOX_SAFE_MAX_PIXELS,
    LIGHTBOX_MAX_PIXELS,
  );
  if (!resize) {
    return null;
  }

  const deps = await resolveDeps(depsInput);
  if (!deps.isAndroid || !deps.cacheDirectory) {
    return null;
  }

  const dir = getThumbDir(deps.cacheDirectory);
  const targetUri = `${dir}large_${hashString(sourceFileUri)}${LARGE_SUFFIX}`;

  return await coalesce(targetUri, async () => {
    try {
      const existing = await deps.getInfo(targetUri);
      if (isFreshFile(existing, deps.now(), IMAGE_DISK_CACHE_MAX_AGE_MS)) {
        return targetUri;
      }
      await ensureDir(deps, dir);
      const rendered = await deps.renderJpeg({
        uri: sourceFileUri,
        resize,
        quality: LIGHTBOX_LARGE_QUALITY,
      });
      await deps.moveFile(rendered.uri, targetUri);
      return targetUri;
    } catch {
      return null;
    }
  });
}

export async function pruneAndroidImageThumbnails(
  input: {
    activeAttachmentIds: ReadonlySet<string>;
    maxAgeMs?: number;
    maxBytes?: number;
    now?: number;
  },
  depsInput?: Partial<ThumbnailDeps>,
): Promise<string[]> {
  const deps = await resolveDeps(depsInput);
  if (!deps.isAndroid || !deps.cacheDirectory) {
    return [];
  }

  const dir = getThumbDir(deps.cacheDirectory);
  const dirInfo = await deps.getInfo(dir);
  if (!dirInfo.exists) {
    return [];
  }

  const maxAgeMs = input.maxAgeMs ?? IMAGE_DISK_CACHE_MAX_AGE_MS;
  const maxBytes = input.maxBytes ?? IMAGE_THUMB_CACHE_MAX_BYTES;
  const currentNow = input.now ?? deps.now();

  const activeSafeKeys = new Set<string>();
  for (const id of input.activeAttachmentIds) {
    activeSafeKeys.add(safeThumbnailKey(id));
  }

  const names = await deps.listDirectory(dir);
  const deleted: string[] = [];
  const survivors: Array<{
    key: string;
    cachedAt: number;
    lastAccessAt: number;
    byteSize: number;
  }> = [];

  for (const name of names) {
    const uri = `${dir}${name}`;
    const isVariant = name.endsWith(CHAT_SUFFIX) || name.endsWith(FILMSTRIP_SUFFIX);
    const isLarge = name.startsWith("large_") && name.endsWith(LARGE_SUFFIX);

    if (isVariant) {
      const suffix = name.endsWith(CHAT_SUFFIX) ? CHAT_SUFFIX : FILMSTRIP_SUFFIX;
      const safeKey = name.slice(0, -suffix.length);
      if (!activeSafeKeys.has(safeKey)) {
        await deps.deleteFile(uri);
        deleted.push(name);
        continue;
      }
    } else if (!isLarge) {
      await deps.deleteFile(uri);
      deleted.push(name);
      continue;
    }

    const info = await deps.getInfo(uri);
    if (!info.exists) continue;
    const modifiedAt = info.modificationTimeMs ?? currentNow;
    if (isCacheEntryExpired(modifiedAt, currentNow, maxAgeMs)) {
      await deps.deleteFile(uri);
      deleted.push(name);
      continue;
    }
    survivors.push({
      key: name,
      cachedAt: modifiedAt,
      lastAccessAt: modifiedAt,
      byteSize: Math.max(0, info.size ?? 0),
    });
  }

  const evicted = selectCacheEvictions(survivors, currentNow, { maxAgeMs, maxBytes });
  for (const name of evicted) {
    await deps.deleteFile(`${dir}${name}`);
    deleted.push(name);
  }

  return deleted;
}
