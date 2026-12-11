import * as FileSystem from "expo-file-system/legacy";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Crypto from "expo-crypto";
import { z } from "zod";
import type { AttachmentMetadata } from "@/attachments/types";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { pathToFileUri } from "@/attachments/utils";
import {
  galleryCacheEvictions,
  GALLERY_CACHE_MAX_AGE,
  GALLERY_CACHE_MAX_BYTES,
} from "./cache-policy";
import { createGalleryReadQueue } from "./read-queue";

const recordSchema = z.object({
  key: z.string(),
  createdAt: z.number(),
  lastAccess: z.number(),
  byteSize: z.number(),
  mimeType: z.string(),
  fileName: z.string().nullable(),
});
const queue = createGalleryReadQueue<AttachmentMetadata>();
const acquiring = new Set<string>();
const directory = `${FileSystem.cacheDirectory}paseo-gallery/`;
let maintenance = Promise.resolve();
let initialization: Promise<void> | null = null;

async function readRecord(key: string) {
  const uri = `${directory}${key}.json`;
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) return null;
  try {
    return recordSchema.parse(JSON.parse(await FileSystem.readAsStringAsync(uri)));
  } catch {
    // OS cache eviction or an interrupted metadata write must trigger a fresh acquisition.
    await FileSystem.deleteAsync(uri, { idempotent: true });
    return null;
  }
}

async function prune(sweepOrphans = false) {
  const names = await FileSystem.readDirectoryAsync(directory);
  const records: z.infer<typeof recordSchema>[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const record = await readRecord(name.slice(0, -5));
    if (record) {
      for (const thumbnail of names.filter(
        (file) => file.startsWith(`${record.key}.`) && file.endsWith(".thumb.jpg"),
      )) {
        const info = await FileSystem.getInfoAsync(`${directory}${thumbnail}`);
        if (info.exists) record.byteSize += info.size;
      }
      records.push(record);
    }
  }
  for (const key of galleryCacheEvictions(records, Date.now())) {
    if (acquiring.has(key)) continue;
    for (const name of names.filter((file) => file.startsWith(`${key}.`))) {
      await FileSystem.deleteAsync(`${directory}${name}`, { idempotent: true });
    }
  }
  // Sweep files whose metadata was lost during an interrupted write.
  const known = new Set(records.map((record) => record.key));
  for (const name of names) {
    const key = name.split(".")[0]!;
    if (sweepOrphans && !known.has(key)) {
      await FileSystem.deleteAsync(`${directory}${name}`, { idempotent: true });
    }
  }
}

function metadata(record: z.infer<typeof recordSchema>): AttachmentMetadata {
  return {
    id: `gallery-${record.key}`,
    storageType: "native-file",
    storageKey: `${directory}${record.key}.original`,
    mimeType: record.mimeType,
    fileName: record.fileName,
    byteSize: record.byteSize,
    createdAt: record.createdAt,
  };
}

export async function acquireGalleryImage(
  identity: string,
  locate: () => Promise<AttachmentMetadata>,
  foreground = true,
) {
  const key = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, identity);
  return queue.acquire(
    key,
    async () => {
      acquiring.add(key);
      try {
        initialization ??= (async () => {
          await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
          await prune(true);
        })();
        await initialization;
        await maintenance;
        const cached = await readRecord(key);
        const info = await FileSystem.getInfoAsync(`${directory}${key}.original`);
        if (cached && Date.now() - cached.createdAt < GALLERY_CACHE_MAX_AGE && info.exists) {
          cached.lastAccess = Date.now();
          await FileSystem.writeAsStringAsync(`${directory}${key}.json`, JSON.stringify(cached));
          return metadata(cached);
        }
        const original = await locate();
        const releaseOriginal = retainAttachmentForGarbageCollection(original.id);
        try {
          // A single huge image must not crowd out the entire cache.
          if ((original.byteSize ?? 0) > GALLERY_CACHE_MAX_BYTES) return original;
          await FileSystem.copyAsync({
            from: pathToFileUri(original.storageKey),
            to: `${directory}${key}.original`,
          });
          for (const width of [160, 640]) {
            await FileSystem.deleteAsync(`${directory}${key}.original.${width}.thumb.jpg`, {
              idempotent: true,
            });
          }
          const record = {
            key,
            mimeType: original.mimeType,
            fileName: original.fileName ?? null,
            byteSize: original.byteSize ?? 0,
            createdAt: Date.now(),
            lastAccess: Date.now(),
          };
          await FileSystem.writeAsStringAsync(`${directory}${key}.json`, JSON.stringify(record));
          maintenance = maintenance
            .then(() => prune())
            .catch((error) => {
              console.warn("[gallery] Cache cleanup failed", error);
            });
          return metadata(record);
        } finally {
          releaseOriginal();
        }
      } finally {
        acquiring.delete(key);
      }
    },
    foreground,
  );
}

export async function galleryThumbnail(original: AttachmentMetadata, width = 160): Promise<string> {
  const uri = pathToFileUri(original.storageKey);
  const thumb = `${uri}.${width}.thumb.jpg`;
  if (!(await FileSystem.getInfoAsync(thumb)).exists) {
    const context = ImageManipulator.manipulate(uri);
    let image: Awaited<ReturnType<typeof context.renderAsync>> | null = null;
    try {
      image = await context.renderAsync();
      const maxHeight = width > 160 ? width * 2 : width;
      const scale = Math.min(1, width / image.width, maxHeight / image.height);
      if (scale < 1) {
        context.resize({
          width: Math.max(1, Math.round(image.width * scale)),
          height: Math.max(1, Math.round(image.height * scale)),
        });
        image.release();
        image = await context.renderAsync();
      }
      const rendered = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.65 });
      await FileSystem.copyAsync({ from: rendered.uri, to: thumb });
      await FileSystem.deleteAsync(rendered.uri, { idempotent: true });
    } finally {
      image?.release();
      context.release();
    }
  }
  const base64 = await FileSystem.readAsStringAsync(thumb, {
    encoding: FileSystem.EncodingType.Base64,
  });
  // A lossy thumbnail can look identical for different originals. Keep the URL identity distinct
  // so the Markdown image-press event still selects the right full-resolution attachment.
  return `data:image/jpeg;name=${encodeURIComponent(original.id)};base64,${base64}`;
}
