import { useEffect, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import {
  retainAttachmentForGarbageCollection,
  retainPinnedUploadAttachmentId,
} from "@/attachments/gc-retention";
import { findExistingAttachment, persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { buildDaemonUploadAttachmentId } from "@/attachments/utils";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

const uploadedImageCache = createAssistantImageAcquisitionCache<AttachmentMetadata>({
  capacity: 200,
  onRetain: (attachment) => retainAttachmentForGarbageCollection(attachment.id),
});

function buildCacheKey(serverId: string | undefined, image: DaemonUploadedImageAttachment): string {
  return [serverId ?? "local", image.id, image.path].join("\u0000");
}

/**
 * Loads a daemon-stored uploaded image through `client.readFile` (binary chunked stream),
 * persists it into the local attachment store, and retains it in a bounded LRU cache so
 * timeline reloads and cross-device views render thumbnails and lightbox previews cleanly.
 */
export function useDaemonUploadedImage(input: {
  image: DaemonUploadedImageAttachment | null;
  client?: Pick<DaemonClient, "readFile"> | null;
  serverId?: string;
}): AttachmentMetadata | null {
  const { image, client, serverId } = input;
  const cacheKey = image ? buildCacheKey(serverId, image) : null;
  const id = image?.id;
  const path = image?.path;
  const fileName = image?.fileName;
  const mimeType = image?.mimeType;
  const size = image?.size ?? 0;
  const [resolved, setResolved] = useState<{ key: string; metadata: AttachmentMetadata } | null>(
    null,
  );

  useEffect(() => {
    if (!client || cacheKey === null || id === undefined || path === undefined) {
      return;
    }
    const target = resolveFilePreviewReadTarget({ path });
    if (!target) {
      return;
    }

    let cancelled = false;
    const localId = buildDaemonUploadAttachmentId(serverId, id);
    const retained = uploadedImageCache.acquireRetained(cacheKey, async () => {
      const existing = await findExistingAttachment({
        id: localId,
        mimeType: mimeType ?? "",
        fileName,
      });
      if (
        existing &&
        (size <= 0 || existing.byteSize == null || existing.byteSize === size)
      ) {
        void retainPinnedUploadAttachmentId(existing.id);
        return existing;
      }
      const file = await client.readFile(target.cwd, target.path);
      const persisted = await persistAttachmentFromBytes({
        id: localId,
        bytes: file.bytes,
        mimeType: mimeType || file.mime,
        fileName,
      });
      void retainPinnedUploadAttachmentId(persisted.id);
      return persisted;
    });

    void retained.promise
      .then((metadata) => {
        if (!cancelled) {
          setResolved({ key: cacheKey, metadata });
        }
        return undefined;
      })
      .catch((error) => {
        console.warn("[attachments] Failed to load uploaded user message image", {
          id,
          path,
          error,
        });
      });

    return () => {
      cancelled = true;
      retained.release();
    };
  }, [cacheKey, client, fileName, id, mimeType, path, serverId, size]);

  return resolved?.key === cacheKey ? resolved.metadata : null;
}
