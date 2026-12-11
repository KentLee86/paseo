import type { FileVersion } from "@getpaseo/protocol/messages";
import type { ImageFileClient } from "./file-acquisition";

interface Entry {
  consumers: number;
  serial: number;
  value?: FileVersion;
  ready: Promise<FileVersion>;
  release: (() => void) | null;
}

export function createImageFileVersions(client: ImageFileClient) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let serial = 0;
  const keyFor = (cwd: string, path: string) => JSON.stringify([cwd, path]);
  const publish = (key: string, entry: Entry, value: FileVersion) => {
    if (entries.get(key) !== entry) return;
    entry.value = value;
    entry.serial = ++serial;
    for (const listener of listeners) listener();
  };
  return {
    keyFor,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot(keys: readonly string[]) {
      let latest = 0;
      for (const key of keys) latest = Math.max(latest, entries.get(key)?.serial ?? 0);
      return latest;
    },
    get(key: string) {
      return entries.get(key)?.value;
    },
    retain(cwd: string, path: string) {
      const key = keyFor(cwd, path);
      let entry = entries.get(key);
      if (!entry) {
        const controller = new AbortController();
        const next: Entry = {
          consumers: 0,
          serial: 0,
          ready: Promise.resolve({ status: "missing", cwd, path }),
          release: () => controller.abort(),
        };
        entries.set(key, next);
        next.ready = (async (): Promise<FileVersion> => {
          try {
            if (!client.subscribeFile) throw new Error("File observation unavailable");
            const observation = await client.subscribeFile(
              { cwd, path, signal: controller.signal },
              (value) => publish(key, next, value),
            );
            if (entries.get(key) !== next) {
              await observation.unsubscribe();
              return observation.initial;
            }
            next.release = () => {
              void observation.unsubscribe().catch(() => undefined);
            };
            if (!next.value) publish(key, next, observation.initial);
            return next.value!;
          } catch (error) {
            const value: FileVersion = {
              status: "error",
              cwd,
              path,
              error: error instanceof Error ? error.message : String(error),
            };
            publish(key, next, value);
            return value;
          }
        })();
        entry = next;
      }
      entry.consumers += 1;
      let released = false;
      const current = entry;
      return {
        ready: current.value ? Promise.resolve(current.value) : current.ready,
        release() {
          if (released) return;
          released = true;
          current.consumers -= 1;
          if (current.consumers === 0 && entries.get(key) === current) {
            entries.delete(key);
            current.release?.();
          }
        },
      };
    },
  };
}

const versions = new WeakMap<ImageFileClient, ReturnType<typeof createImageFileVersions>>();
export function imageFileVersions(client: ImageFileClient) {
  let tracker = versions.get(client);
  if (!tracker) {
    tracker = createImageFileVersions(client);
    versions.set(client, tracker);
  }
  return tracker;
}
