import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  IMAGE_DISK_CACHE_MAX_AGE_MS,
  IMAGE_DISK_CACHE_MAX_BYTES,
  isCacheEntryExpired,
  selectCacheEvictions,
} from "@/attachments/image-cache-policy";

const PINNED_UPLOAD_STORAGE_KEY = "@paseo:pinned-upload-attachments:v1";
const PINNED_UPLOAD_CACHE_VERSION = 2;
const LEGACY_PINNED_UPLOAD_CACHE_VERSION = 1;
const MAX_PINNED_UPLOAD_IDS = 128;

export interface PinnedUploadEntry {
  id: string;
  cachedAt: number;
  lastAccessAt: number;
  byteSize: number;
}

export interface PinnedUploadStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

const retentionCounts = new Map<string, number>();

function parseStoredTimestamp(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parsePinnedUploadEntries(
  parsed: { version?: unknown; uploadIds?: unknown; entries?: unknown },
  hydratedAt: number,
): PinnedUploadEntry[] | null {
  if (parsed.version === LEGACY_PINNED_UPLOAD_CACHE_VERSION && Array.isArray(parsed.uploadIds)) {
    return parsed.uploadIds
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .map((id) => ({ id, cachedAt: hydratedAt, lastAccessAt: hydratedAt, byteSize: 0 }));
  }
  if (parsed.version === PINNED_UPLOAD_CACHE_VERSION && Array.isArray(parsed.entries)) {
    const result: PinnedUploadEntry[] = [];
    for (const candidate of parsed.entries) {
      if (!candidate || typeof candidate !== "object") continue;
      const entry = candidate as Record<string, unknown>;
      if (typeof entry.id !== "string" || !entry.id) continue;
      const cachedAt = parseStoredTimestamp(entry.cachedAt, hydratedAt);
      const lastAccessAt = parseStoredTimestamp(entry.lastAccessAt, cachedAt);
      const byteSize = Math.max(0, parseStoredTimestamp(entry.byteSize, 0));
      result.push({ id: entry.id, cachedAt, lastAccessAt, byteSize });
    }
    return result;
  }
  return null;
}

export function createPinnedUploadStore(options?: {
  storage?: PinnedUploadStorage;
  maxEntries?: number;
  maxAgeMs?: number;
  maxBytes?: number;
  now?: () => number;
  persistDelayMs?: number;
}) {
  const storage = options?.storage ?? AsyncStorage;
  const maxEntries = Math.max(1, options?.maxEntries ?? MAX_PINNED_UPLOAD_IDS);
  const maxAgeMs = Math.max(1, options?.maxAgeMs ?? IMAGE_DISK_CACHE_MAX_AGE_MS);
  const maxBytes = Math.max(0, options?.maxBytes ?? IMAGE_DISK_CACHE_MAX_BYTES);
  const now = options?.now ?? Date.now;
  const persistDelayMs = options?.persistDelayMs ?? 250;

  const pinnedEntries = new Map<string, PinnedUploadEntry>();
  let pinnedHydratePromise: Promise<void> | null = null;
  let pinnedPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let pinnedWriteQueue: Promise<void> = Promise.resolve();

  function enforcePinnedLimits(currentNow = now()): string[] {
    const evictedKeys = selectCacheEvictions(
      Array.from(pinnedEntries.values()).map((entry) => ({
        key: entry.id,
        cachedAt: entry.cachedAt,
        lastAccessAt: entry.lastAccessAt,
        byteSize: entry.byteSize,
      })),
      currentNow,
      { maxAgeMs, maxBytes, maxEntries },
    );
    if (evictedKeys.size === 0) {
      return [];
    }
    const evictedIds: string[] = [];
    for (const id of evictedKeys) {
      if (pinnedEntries.delete(id)) {
        evictedIds.push(id);
      }
    }
    return evictedIds;
  }

  function schedulePersistPinnedUploads(): void {
    if (pinnedPersistTimer) return;
    pinnedPersistTimer = setTimeout(() => {
      pinnedPersistTimer = null;
      void flush();
    }, persistDelayMs);
  }

  async function flush(): Promise<void> {
    if (pinnedPersistTimer) {
      clearTimeout(pinnedPersistTimer);
      pinnedPersistTimer = null;
    }
    const payload = JSON.stringify({
      version: PINNED_UPLOAD_CACHE_VERSION,
      entries: Array.from(pinnedEntries.values()),
    });
    const write = pinnedWriteQueue
      .catch(() => undefined)
      .then(() => storage.setItem(PINNED_UPLOAD_STORAGE_KEY, payload));
    pinnedWriteQueue = write;
    await write.catch(() => undefined);
  }

  async function hydratePinnedUploads(): Promise<void> {
    if (!pinnedHydratePromise) {
      pinnedHydratePromise = (async () => {
        try {
          const raw = await storage.getItem(PINNED_UPLOAD_STORAGE_KEY);
          if (!raw) return;
          const parsed = JSON.parse(raw) as {
            version?: unknown;
            uploadIds?: unknown;
            entries?: unknown;
          };
          const hydratedAt = now();
          const parsedEntries = parsePinnedUploadEntries(parsed, hydratedAt);
          if (!parsedEntries) {
            return;
          }
          for (const entry of parsedEntries) {
            if (!pinnedEntries.has(entry.id)) {
              pinnedEntries.set(entry.id, entry);
            }
          }
          const evicted = enforcePinnedLimits(hydratedAt);
          if (evicted.length > 0 || parsed.version === LEGACY_PINNED_UPLOAD_CACHE_VERSION) {
            schedulePersistPinnedUploads();
          }
        } catch {
          // Corrupt pinned upload list is disposable.
        }
      })();
    }
    await pinnedHydratePromise;
  }

  return {
    async retain(attachmentId: string, byteSize = 0): Promise<void> {
      if (!attachmentId) return;
      await hydratePinnedUploads();
      const currentNow = now();
      const existing = pinnedEntries.get(attachmentId);
      const keepCachedAt =
        existing && !isCacheEntryExpired(existing.cachedAt, currentNow, maxAgeMs)
          ? existing.cachedAt
          : currentNow;
      const nextByteSize =
        Number.isFinite(byteSize) && byteSize > 0 ? byteSize : (existing?.byteSize ?? 0);
      pinnedEntries.delete(attachmentId);
      pinnedEntries.set(attachmentId, {
        id: attachmentId,
        cachedAt: keepCachedAt,
        lastAccessAt: currentNow,
        byteSize: nextByteSize,
      });
      enforcePinnedLimits(currentNow);
      schedulePersistPinnedUploads();
    },

    async collect(currentNow = now()): Promise<ReadonlySet<string>> {
      await hydratePinnedUploads();
      const evicted = enforcePinnedLimits(currentNow);
      if (evicted.length > 0) {
        schedulePersistPinnedUploads();
      }
      return new Set(pinnedEntries.keys());
    },

    async prune(currentNow = now()): Promise<string[]> {
      await hydratePinnedUploads();
      const evicted = enforcePinnedLimits(currentNow);
      if (evicted.length > 0) {
        schedulePersistPinnedUploads();
      }
      return evicted;
    },

    flush,

    reset(): void {
      if (pinnedPersistTimer) {
        clearTimeout(pinnedPersistTimer);
        pinnedPersistTimer = null;
      }
      pinnedEntries.clear();
      pinnedHydratePromise = null;
      pinnedWriteQueue = Promise.resolve();
    },
  };
}

const defaultPinnedUploadStore = createPinnedUploadStore();

export function retainAttachmentForGarbageCollection(attachmentId: string): () => void {
  retentionCounts.set(attachmentId, (retentionCounts.get(attachmentId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const nextCount = (retentionCounts.get(attachmentId) ?? 1) - 1;
    if (nextCount <= 0) {
      retentionCounts.delete(attachmentId);
      return;
    }
    retentionCounts.set(attachmentId, nextCount);
  };
}

export function collectRetainedAttachmentIds(): ReadonlySet<string> {
  return new Set(retentionCounts.keys());
}

export async function retainPinnedUploadAttachmentId(
  attachmentId: string,
  byteSize = 0,
): Promise<void> {
  await defaultPinnedUploadStore.retain(attachmentId, byteSize);
}

export async function collectPinnedUploadAttachmentIds(now?: number): Promise<ReadonlySet<string>> {
  return await defaultPinnedUploadStore.collect(now);
}

export async function prunePinnedUploadAttachmentIds(now?: number): Promise<string[]> {
  return await defaultPinnedUploadStore.prune(now);
}

export function resetPinnedUploadsForTests(): void {
  defaultPinnedUploadStore.reset();
}
