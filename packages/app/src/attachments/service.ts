import { hasNativeUploadEncoder } from "@/polyfills/native-base64";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import {
  collectPinnedUploadAttachmentIds,
  prunePinnedUploadAttachmentIds,
  retainPinnedUploadAttachmentId,
  collectRetainedAttachmentIds,
  retainAttachmentForGarbageCollection,
} from "@/attachments/gc-retention";
import { pruneAndroidImageThumbnails } from "@/attachments/image-thumbnails";
import { getAttachmentStore } from "@/attachments/store";
import type {
  AttachmentMetadata,
  FindAttachmentInput,
  SaveAttachmentInput,
} from "@/attachments/types";
import { defaultWorkspaceFileCache } from "@/attachments/workspace-file-cache";
import { assertUploadSize, getUploadMaxBytes } from "@/attachments/upload-limit";
import { isRasterImageMimeType } from "@/attachments/file-types";
import { attachmentBytesToBase64, buildDaemonUploadAttachmentId } from "@/attachments/utils";
import { canReduceImage } from "./image-quality";
import { isAndroid } from "@/constants/platform";

const activePersistence = new Set<Promise<AttachmentMetadata>>();
const persistedDuringGarbageCollection = new Set<string>();
const openHolds = new Set<Array<() => void>>();
let pendingGarbageCollections = 0;
let garbageCollectionTail: Promise<void> = Promise.resolve();
let persistenceBarrier: Promise<void> | null = null;
let releasePersistenceBarrier: (() => void) | null = null;

async function waitForPersistenceBarrier(): Promise<void> {
  const barrier = persistenceBarrier;
  if (!barrier) {
    return;
  }
  await barrier;
  await waitForPersistenceBarrier();
}

async function persistAttachment(input: SaveAttachmentInput): Promise<AttachmentMetadata> {
  await waitForPersistenceBarrier();
  const pending = (async () => {
    const store = await getAttachmentStore();
    const attachment = await store.save(input);
    for (const releases of openHolds) {
      releases.push(retainAttachmentForGarbageCollection(attachment.id));
    }
    if (pendingGarbageCollections > 0) {
      persistedDuringGarbageCollection.add(attachment.id);
    }
    return attachment;
  })();
  activePersistence.add(pending);
  try {
    return await pending;
  } finally {
    activePersistence.delete(pending);
  }
}

export async function persistAttachmentFromBlob(input: {
  blob: Blob;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "blob", blob: input.blob },
  });
}

export async function persistAttachmentFromDataUrl(input: {
  dataUrl: string;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "data_url", dataUrl: input.dataUrl },
  });
}

export async function persistAttachmentFromBytes(input: {
  bytes: Uint8Array;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "bytes", bytes: input.bytes },
  });
}

export async function persistAttachmentFromFileUri(input: {
  pickerTemporary?: boolean;
  uri: string;
  mimeType?: string;
  fileName?: string | null;
  id?: string;
}): Promise<AttachmentMetadata> {
  return await persistAttachment({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    source: { kind: "file_uri", uri: input.uri, pickerTemporary: input.pickerTemporary },
  });
}

/**
 * Keeps every attachment saved while `run` is pending. Nothing references a saved attachment until
 * it is in a draft, so a batch must add its attachments to the draft before `run` settles.
 */
export async function holdSavedAttachments<T>(run: () => Promise<T>): Promise<T> {
  const releases: Array<() => void> = [];
  openHolds.add(releases);
  try {
    return await run();
  } finally {
    openHolds.delete(releases);
    for (const release of releases) {
      release();
    }
  }
}

export async function withRetainedAttachments<T>(
  attachments: readonly AttachmentMetadata[] | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!attachments || attachments.length === 0) {
    return await run();
  }
  const releases = attachments.map((attachment) =>
    retainAttachmentForGarbageCollection(attachment.id),
  );
  try {
    return await run();
  } finally {
    for (const release of releases) {
      release();
    }
  }
}

export async function encodeAttachmentsForSend(
  attachments: readonly AttachmentMetadata[] | undefined,
): Promise<Array<{ data: string; mimeType: string }> | undefined> {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  return await withRetainedAttachments(attachments, async () => {
    const store = await getAttachmentStore();
    const encoded = await Promise.all(
      attachments.map(async (attachment) => {
        try {
          const data = await store.encodeBase64({ attachment });
          return {
            data,
            mimeType: attachment.mimeType,
          };
        } catch (error) {
          console.error("[attachments] Failed to encode attachment for send", {
            id: attachment.id,
            error,
          });
          return null;
        }
      }),
    );

    const valid = encoded.filter(
      (entry): entry is { data: string; mimeType: string } => entry !== null,
    );
    return valid.length > 0 ? valid : undefined;
  });
}

const DEFAULT_UPLOAD_EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

function resolveUploadedImageFileName(attachment: AttachmentMetadata): string {
  const existing = attachment.fileName?.trim();
  if (existing) {
    return existing;
  }
  const ext = DEFAULT_UPLOAD_EXTENSION_BY_MIME[attachment.mimeType.toLowerCase()] ?? ".img";
  return `${attachment.id}${ext}`;
}

export interface ImageUploadClient {
  readonly isRelayed: boolean;
  uploadFile: (input: {
    chunkSize?: number;
    fileName: string;
    mimeType: string;
    bytes: Uint8Array;
  }) => Promise<{
    requestId: string;
    file: UploadedFileAttachment | null;
    error: string | null;
  }>;
}

export interface ImageSendClient extends ImageUploadClient {
  getLastServerInfoMessage: () => {
    serverId?: string;
    features?: { uploadedImageAttachments?: boolean };
  } | null;
}

export interface PreparedImagePayload {
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: UploadedFileAttachment[];
}

export async function findExistingAttachment(
  input: FindAttachmentInput,
): Promise<AttachmentMetadata | null> {
  const store = await getAttachmentStore();
  if (!store.find) {
    return null;
  }
  return await store.find(input);
}

export async function readAttachmentBytes(attachment: AttachmentMetadata): Promise<Uint8Array> {
  const store = await getAttachmentStore();
  try {
    const bytes = await store.readBytes({ attachment });
    if (bytes?.byteLength) return bytes;
    throw new Error("Attachment has no bytes.");
  } catch (error) {
    if (attachment.storageType !== "native-file") throw error;

    const base64 = await store.encodeBase64({ attachment });
    if (!base64?.trim()) {
      throw new Error("Attachment has no bytes.", { cause: error });
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
}

/**
 * Uploads persisted image attachments sequentially via `file.upload.request` so multi-photo
 * batches drain cleanly between files instead of queueing concurrently on mobile sockets.
 * Each uploaded image is marked with `role: "image"` inside `uploaded_file` so capable daemons
 * resolve it into a native vision block + timeline thumbnail.
 */
export async function uploadImageAttachments(input: {
  client: ImageUploadClient;
  serverId?: string;
  images: readonly AttachmentMetadata[] | undefined;
}): Promise<UploadedFileAttachment[] | undefined> {
  if (!input.images || input.images.length === 0) {
    return undefined;
  }

  return await withRetainedAttachments(input.images, async () => {
    const uploaded: UploadedFileAttachment[] = [];
    for (const attachment of input.images ?? []) {
      const fileName = resolveUploadedImageFileName(attachment);
      let bytes: Uint8Array;
      try {
        bytes = await readAttachmentBytes(attachment);
      } catch (cause) {
        if (attachment.storageType === "native-file") {
          console.warn("[attachments] Could not read image bytes", {
            fileName,
            code: cause instanceof Error ? cause.name : typeof cause,
            message: cause instanceof Error ? cause.message : undefined,
          });
          throw new Error(`Unable to read image attachment: ${fileName}`, { cause });
        }
        // Same as encodeAttachmentsForSend: an unreadable file is dropped, the rest of the message goes.
        console.error("[attachments] Failed to read attachment for upload", {
          id: attachment.id,
          error: cause,
        });
        continue;
      }
      assertUploadSize({
        fileName,
        size: bytes.byteLength,
        maxBytes: getUploadMaxBytes(input.client),
      });
      const response = await input.client.uploadFile({
        // Two frames per existing 1 MiB drain window. Keep the smaller fallback for JS encoding.
        ...(isAndroid && hasNativeUploadEncoder() && bytes.length > 512 * 1024
          ? { chunkSize: 512 * 1024 }
          : {}),
        fileName,
        mimeType: attachment.mimeType,
        bytes,
      });
      if (response.error || !response.file) {
        throw new Error(response.error ?? "Upload failed.");
      }
      // Cache exactly the file we sent, before temporary WebP files are removed.
      if (
        isAndroid &&
        input.serverId &&
        attachment.storageType === "native-file" &&
        response.file.size === bytes.byteLength &&
        response.file.id
      ) {
        const id = buildDaemonUploadAttachmentId(input.serverId, response.file.id);
        const release = retainAttachmentForGarbageCollection(id);
        try {
          const cached = await persistAttachment({
            id,
            mimeType: response.file.mimeType,
            fileName: response.file.fileName,
            source: { kind: "file_uri", uri: attachment.storageKey },
          });
          if (cached.byteSize === response.file.size) {
            await retainPinnedUploadAttachmentId(id, cached.byteSize ?? response.file.size);
          }
        } catch {
          // The server already accepted the upload. A cache miss falls back to readFile.
          console.warn("[attachments] Sent image cache unavailable");
        } finally {
          release();
        }
      }
      uploaded.push({
        ...response.file,
        role: "image",
      });
    }

    return uploaded.length > 0 ? uploaded : undefined;
  });
}

/**
 * Prepares image attachments for agent prompt/create RPCs.
 *
 * Hosts advertising `server_info.features.uploadedImageAttachments` receive sequential
 * `file.upload.request` uploads tagged with `role: "image"`. Older hosts strip `role: "image"`
 * and degrade the upload to plain file-path text, so they keep receiving inline base64 `images`.
 */
export async function prepareImageAttachmentsForSend(input: {
  client: ImageSendClient;
  images: readonly AttachmentMetadata[] | undefined;
}): Promise<PreparedImagePayload> {
  if (!input.images || input.images.length === 0) {
    return {};
  }

  const { images, client } = input;
  if (isAndroid && images.some(canReduceImage)) {
    return withRetainedAttachments(images, async () => {
      const { imageQuality } = await import("./image-quality-preference");
      const mode = await imageQuality.current();
      if (mode === "original") return sendPreparedImages({ client, images });
      const { withReducedImages } = await import("./reduce-image");
      return withReducedImages(images, mode, (prepared) =>
        sendPreparedImages({ client, images: prepared }),
      );
    });
  }
  return sendPreparedImages({ client, images });
}

async function sendPreparedImages(input: {
  client: ImageSendClient;
  images: readonly AttachmentMetadata[];
}): Promise<PreparedImagePayload> {
  // COMPAT(uploadedImageAttachments): added in v0.18.2, remove gate after 2027-06-01.
  const server = input.client.getLastServerInfoMessage();
  if (server?.features?.uploadedImageAttachments === true) {
    const attachments = await uploadImageAttachments({
      serverId: server.serverId,
      client: input.client,
      images: input.images,
    });
    return attachments ? { attachments } : {};
  }

  const images = await encodeAttachmentsForSend(input.images);
  return images ? { images } : {};
}

export async function resolveAttachmentPreviewUrl(attachment: AttachmentMetadata): Promise<string> {
  if (
    isAndroid &&
    attachment.storageType === "native-file" &&
    isRasterImageMimeType(attachment.mimeType)
  ) {
    const bytes = await readAttachmentBytes(attachment);
    return `data:${attachment.mimeType};base64,${attachmentBytesToBase64(bytes)}`;
  }
  const store = await getAttachmentStore();
  return await store.resolvePreviewUrl({ attachment });
}

export async function releaseAttachmentPreviewUrl(input: {
  attachment: AttachmentMetadata;
  url: string;
}): Promise<void> {
  const store = await getAttachmentStore();
  if (!store.releasePreviewUrl) {
    return;
  }
  await store.releasePreviewUrl({ attachment: input.attachment, url: input.url });
}

export async function deleteAttachments(
  attachments: readonly AttachmentMetadata[] | undefined,
): Promise<void> {
  if (!attachments || attachments.length === 0) {
    return;
  }
  const store = await getAttachmentStore();
  await Promise.all(
    attachments.map(async (attachment) => {
      try {
        await store.delete({ attachment });
      } catch (error) {
        console.warn("[attachments] Failed to delete attachment", {
          id: attachment.id,
          error,
        });
      }
    }),
  );
}

export async function garbageCollectAttachments(input: {
  referencedIds: ReadonlySet<string>;
}): Promise<void> {
  pendingGarbageCollections += 1;
  if (!persistenceBarrier) {
    persistenceBarrier = new Promise<void>((resolve) => {
      releasePersistenceBarrier = resolve;
    });
  }

  const previousGarbageCollection = garbageCollectionTail;
  const currentGarbageCollection = (async () => {
    await previousGarbageCollection;
    while (activePersistence.size > 0) {
      await Promise.allSettled(activePersistence);
    }
    await defaultWorkspaceFileCache.prune();
    await prunePinnedUploadAttachmentIds();
    const referencedIds = new Set(input.referencedIds);
    for (const id of collectRetainedAttachmentIds()) {
      referencedIds.add(id);
    }
    for (const id of persistedDuringGarbageCollection) {
      referencedIds.add(id);
    }
    for (const id of await collectPinnedUploadAttachmentIds()) {
      referencedIds.add(id);
    }
    for (const id of await defaultWorkspaceFileCache.collectCachedAttachmentIds()) {
      referencedIds.add(id);
    }
    const store = await getAttachmentStore();
    await store.garbageCollect({ referencedIds });
    if (isAndroid) {
      try {
        await pruneAndroidImageThumbnails({ activeAttachmentIds: referencedIds });
      } catch (error) {
        console.warn("[attachments] Thumbnail cache cleanup failed", error);
      }
    }
  })();
  garbageCollectionTail = currentGarbageCollection.catch(() => undefined);

  try {
    await currentGarbageCollection;
  } finally {
    pendingGarbageCollections -= 1;
    if (pendingGarbageCollections === 0) {
      persistedDuringGarbageCollection.clear();
      const release = releasePersistenceBarrier;
      releasePersistenceBarrier = null;
      persistenceBarrier = null;
      release?.();
    }
  }
}
