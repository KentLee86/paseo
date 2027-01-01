import { createStore } from "zustand/vanilla";
import type { AttachmentMetadata } from "./types";

export const qualityOptions = ["low", "standard", "original"] as const;
export type ImageQuality = (typeof qualityOptions)[number];
export const compression = {
  low: { edge: 960, quality: 0.65 },
  standard: { edge: 1600, quality: 0.84 },
};

export function canReduceImage(image: AttachmentMetadata) {
  return image.storageType === "native-file" && /^image\/(png|jpe?g)$/i.test(image.mimeType);
}

export function fitImage(width: number, height: number, edge: number) {
  if (Math.max(width, height) <= edge) return null;
  return width >= height ? { width: edge } : { height: edge };
}

const key = "composer.android.image-quality.v1";
export function createQualityPreference(storage: {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}) {
  const store = createStore<ImageQuality | null>(() => null);
  let loading: Promise<void> | undefined;
  let saving = Promise.resolve();
  function load() {
    return (loading ??= storage
      .getItem(key)
      .then((saved) => {
        const valid = qualityOptions.find((option) => option === saved);
        if (store.getState() === null) store.setState(valid ?? "standard", true);
        return undefined;
      })
      .catch(() => {
        if (store.getState() === null) store.setState("standard", true);
      }));
  }
  function select(mode: ImageQuality) {
    store.setState(mode, true);
    saving = saving
      .then(async () => {
        await storage.setItem(key, mode);
        return undefined;
      })
      .catch(() => console.warn("[attachments] Could not save image quality"));
    return saving;
  }
  async function current() {
    const selected = store.getState();
    if (selected) return selected;
    await load();
    return store.getState() ?? "standard";
  }
  return { store, load, select, current };
}
