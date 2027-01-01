import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AttachmentMetadata, AttachmentStorageType } from "@/attachments/types";
import {
  IMAGE_DISK_CACHE_MAX_AGE_MS,
  IMAGE_DISK_CACHE_MAX_BYTES,
  isCacheEntryExpired,
  selectCacheEvictions,
} from "@/attachments/image-cache-policy";

const STORAGE_KEY = "@paseo:workspace-file-cache:v1";
const CACHE_VERSION = 1;
const DEFAULT_MAX_ENTRIES = 256;
const PERSIST_DELAY_MS = 250;

export interface WorkspaceFileCacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface WorkspaceFileCacheTarget {
  serverId: string;
  cwd: string;
  path: string;
}

export interface CachedWorkspaceFileEntry extends WorkspaceFileCacheTarget {
  revision: string;
  attachment: AttachmentMetadata;
  size: number;
  mimeType: string;
  modifiedAt?: string;
  width?: number;
  height?: number;
  cachedAt?: number;
  lastAccessAt?: number;
}

export interface WorkspaceFileCache {
  get(target: WorkspaceFileCacheTarget): Promise<CachedWorkspaceFileEntry | null>;
  set(entry: CachedWorkspaceFileEntry): Promise<void>;
  delete(target: WorkspaceFileCacheTarget): Promise<void>;
  collectCachedAttachmentIds(): Promise<Set<string>>;
  prune(): Promise<string[]>;
  flush(): Promise<void>;
  clear(): void;
}

function keyOf(target: WorkspaceFileCacheTarget): string {
  return JSON.stringify([target.serverId, target.cwd, target.path]);
}

function isStorageType(value: unknown): value is AttachmentStorageType {
  return value === "web-indexeddb" || value === "desktop-file" || value === "native-file";
}

function parseAttachmentMetadata(value: unknown): AttachmentMetadata | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    !candidate.id ||
    typeof candidate.mimeType !== "string" ||
    !isStorageType(candidate.storageType) ||
    typeof candidate.storageKey !== "string" ||
    !candidate.storageKey ||
    typeof candidate.createdAt !== "number"
  ) {
    return null;
  }
  return {
    id: candidate.id,
    mimeType: candidate.mimeType,
    storageType: candidate.storageType,
    storageKey: candidate.storageKey,
    ...(typeof candidate.fileName === "string" || candidate.fileName === null
      ? { fileName: candidate.fileName }
      : {}),
    ...(typeof candidate.byteSize === "number" || candidate.byteSize === null
      ? { byteSize: candidate.byteSize }
      : {}),
    createdAt: candidate.createdAt,
  };
}

function parseFiniteTimestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseEntry(value: unknown): CachedWorkspaceFileEntry | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.serverId !== "string" ||
    !candidate.serverId ||
    typeof candidate.cwd !== "string" ||
    !candidate.cwd ||
    typeof candidate.path !== "string" ||
    !candidate.path ||
    typeof candidate.revision !== "string" ||
    !candidate.revision ||
    typeof candidate.size !== "number" ||
    typeof candidate.mimeType !== "string"
  ) {
    return null;
  }
  const attachment = parseAttachmentMetadata(candidate.attachment);
  if (!attachment) return null;
  const cachedAt = parseFiniteTimestamp(candidate.cachedAt);
  const lastAccessAt = parseFiniteTimestamp(candidate.lastAccessAt);
  return {
    serverId: candidate.serverId,
    cwd: candidate.cwd,
    path: candidate.path,
    revision: candidate.revision,
    attachment,
    size: candidate.size,
    mimeType: candidate.mimeType,
    ...(typeof candidate.modifiedAt === "string" ? { modifiedAt: candidate.modifiedAt } : {}),
    ...(typeof candidate.width === "number" ? { width: candidate.width } : {}),
    ...(typeof candidate.height === "number" ? { height: candidate.height } : {}),
    ...(cachedAt !== undefined ? { cachedAt } : {}),
    ...(lastAccessAt !== undefined ? { lastAccessAt } : {}),
  };
}

export function createWorkspaceFileCache(options?: {
  storage?: WorkspaceFileCacheStorage;
  maxEntries?: number;
  maxAgeMs?: number;
  maxBytes?: number;
  now?: () => number;
  persistDelayMs?: number;
}): WorkspaceFileCache {
  const storage = options?.storage ?? AsyncStorage;
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const maxAgeMs = Math.max(1, options?.maxAgeMs ?? IMAGE_DISK_CACHE_MAX_AGE_MS);
  const maxBytes = Math.max(0, options?.maxBytes ?? IMAGE_DISK_CACHE_MAX_BYTES);
  const now = options?.now ?? Date.now;
  const persistDelayMs = Math.max(0, options?.persistDelayMs ?? PERSIST_DELAY_MS);

  const entries = new Map<string, CachedWorkspaceFileEntry>();
  let hydratePromise: Promise<void> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let writeQueue: Promise<void> = Promise.resolve();
  let dirtyBeforeHydrate = false;

  async function hydrate(): Promise<void> {
    if (!hydratePromise) {
      hydratePromise = (async () => {
        let raw: string | null;
        try {
          raw = await storage.getItem(STORAGE_KEY);
        } catch {
          return;
        }
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as {
            version?: unknown;
            entries?: unknown;
          };
          if (parsed.version !== CACHE_VERSION) return;
          if (Array.isArray(parsed.entries)) {
            const hydratedAt = now();
            for (const candidate of parsed.entries) {
              const entry = parseEntry(candidate);
              if (!entry) continue;
              const key = keyOf(entry);
              if (!entries.has(key)) {
                const cachedAt = entry.cachedAt ?? hydratedAt;
                entries.set(key, {
                  ...entry,
                  cachedAt,
                  lastAccessAt: entry.lastAccessAt ?? cachedAt,
                });
              }
            }
            const evicted = enforceLimits();
            if (evicted.length > 0) {
              schedulePersist();
            }
          }
          if (dirtyBeforeHydrate) {
            dirtyBeforeHydrate = false;
            schedulePersist();
          }
        } catch {
          // Corrupt cache is disposable.
        }
      })();
    }
    await hydratePromise;
  }

  function enforceLimits(): string[] {
    const currentNow = now();
    const policyEntries = Array.from(entries.entries()).map(([key, entry]) => {
      const cachedAt = entry.cachedAt ?? currentNow;
      return {
        key,
        cachedAt,
        lastAccessAt: entry.lastAccessAt ?? cachedAt,
        byteSize: Math.max(0, entry.size || entry.attachment.byteSize || 0),
      };
    });
    const evictedKeys = selectCacheEvictions(policyEntries, currentNow, {
      maxAgeMs,
      maxBytes,
      maxEntries,
    });
    if (evictedKeys.size === 0) {
      return [];
    }
    const evictedIds: string[] = [];
    for (const key of evictedKeys) {
      const entry = entries.get(key);
      if (!entry) continue;
      entries.delete(key);
      evictedIds.push(entry.attachment.id);
    }
    return evictedIds;
  }

  async function flush(): Promise<void> {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const payload = JSON.stringify({
      version: CACHE_VERSION,
      entries: Array.from(entries.values()),
    });
    const write = writeQueue
      .catch(() => undefined)
      .then(() => storage.setItem(STORAGE_KEY, payload));
    writeQueue = write;
    await write.catch(() => undefined);
  }

  function schedulePersist(): void {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void flush();
    }, persistDelayMs);
  }

  return {
    async get(target) {
      await hydrate();
      const key = keyOf(target);
      const entry = entries.get(key);
      if (!entry) return null;
      const currentNow = now();
      const cachedAt = entry.cachedAt ?? currentNow;
      if (isCacheEntryExpired(cachedAt, currentNow, maxAgeMs)) {
        entries.delete(key);
        schedulePersist();
        return null;
      }
      const updated: CachedWorkspaceFileEntry = {
        ...entry,
        cachedAt,
        lastAccessAt: currentNow,
      };
      entries.delete(key);
      entries.set(key, updated);
      schedulePersist();
      return updated;
    },

    async set(entry) {
      await hydrate();
      const key = keyOf(entry);
      const currentNow = now();
      const cachedAt = entry.cachedAt ?? currentNow;
      entries.delete(key);
      entries.set(key, {
        ...entry,
        cachedAt,
        lastAccessAt: entry.lastAccessAt ?? cachedAt,
      });
      enforceLimits();
      dirtyBeforeHydrate = true;
      schedulePersist();
    },

    async delete(target) {
      await hydrate();
      if (entries.delete(keyOf(target))) {
        schedulePersist();
      }
    },

    async collectCachedAttachmentIds() {
      await hydrate();
      const evicted = enforceLimits();
      if (evicted.length > 0) {
        schedulePersist();
      }
      const ids = new Set<string>();
      for (const entry of entries.values()) {
        ids.add(entry.attachment.id);
      }
      return ids;
    },

    async prune() {
      await hydrate();
      const evicted = enforceLimits();
      if (evicted.length > 0) {
        schedulePersist();
      }
      return evicted;
    },

    flush,

    clear() {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      entries.clear();
      dirtyBeforeHydrate = false;
      hydratePromise = Promise.resolve();
    },
  };
}

export const defaultWorkspaceFileCache = createWorkspaceFileCache();
