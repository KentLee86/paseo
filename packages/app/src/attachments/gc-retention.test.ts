import { describe, expect, it } from "vitest";
import {
  collectRetainedAttachmentIds,
  createPinnedUploadStore,
  retainAttachmentForGarbageCollection,
  type PinnedUploadStorage,
} from "./gc-retention";

function createMemoryStorage(): PinnedUploadStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key) {
      return data.get(key) ?? null;
    },
    async setItem(key, value) {
      data.set(key, value);
    },
  };
}

describe("attachment garbage-collection retention", () => {
  it("keeps an attachment referenced until its final owner releases it", () => {
    const releaseFirst = retainAttachmentForGarbageCollection("preview-1");
    const releaseSecond = retainAttachmentForGarbageCollection("preview-1");

    expect(collectRetainedAttachmentIds()).toContain("preview-1");
    releaseFirst();
    expect(collectRetainedAttachmentIds()).toContain("preview-1");
    releaseSecond();
    expect(collectRetainedAttachmentIds()).not.toContain("preview-1");
  });

  it("migrates legacy v1 pinned upload lists and expires entries after 3 days", async () => {
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    let clock = 100_000;
    const storage = createMemoryStorage();
    storage.data.set(
      "@paseo:pinned-upload-attachments:v1",
      JSON.stringify({ version: 1, uploadIds: ["legacy-1"] }),
    );
    const store = createPinnedUploadStore({
      storage,
      maxAgeMs: threeDaysMs,
      maxBytes: 100,
      now: () => clock,
      persistDelayMs: 0,
    });

    await expect(store.collect()).resolves.toEqual(new Set(["legacy-1"]));
    clock += threeDaysMs - 1;
    await store.retain("legacy-1", 60);
    await expect(store.collect()).resolves.toEqual(new Set(["legacy-1"]));

    clock += 1;
    await expect(store.prune()).resolves.toEqual(["legacy-1"]);
    await expect(store.collect()).resolves.toEqual(new Set());
  });
});
