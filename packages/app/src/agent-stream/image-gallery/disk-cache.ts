import type { AttachmentMetadata } from "@/attachments/types";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import { resolveAttachmentPreviewUrl } from "@/attachments/service";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";

const cache = createAssistantImageAcquisitionCache<AttachmentMetadata>({
  capacity: 16,
  onRetain: (value) => retainAttachmentForGarbageCollection(value.id),
});

export function acquireGalleryImage(
  key: string,
  locate: () => Promise<AttachmentMetadata>,
  _foreground = true,
) {
  return cache.acquire(key, locate);
}

export async function galleryThumbnail(
  metadata: AttachmentMetadata,
  _width = 160,
): Promise<string> {
  return resolveAttachmentPreviewUrl(metadata);
}
