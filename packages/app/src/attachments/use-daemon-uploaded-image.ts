import { useEffect, useMemo, useState } from "react";
import {
  createAssistantImageFileAcquisition,
  type ImageFileClient,
} from "@/assistant-image/file-acquisition";
import { useObservedImageAcquisitions } from "@/assistant-image/use-file-versions";
import { acquireGalleryImage } from "@/agent-stream/image-gallery/disk-cache";
import { persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import type { DaemonUploadedImageAttachment } from "@/types/stream";

export function useDaemonUploadedImage(input: {
  image: DaemonUploadedImageAttachment | null;
  client?: ImageFileClient | null;
  serverId?: string;
}): AttachmentMetadata | null {
  const { image, client, serverId } = input;
  const id = image?.id;
  const path = image?.path;
  const candidate = useMemo(() => {
    const target = path ? resolveFilePreviewReadTarget({ path }) : null;
    if (!target || !id) return null;
    return createAssistantImageFileAcquisition({
      client,
      serverId,
      occurrenceKey: `upload:${id}`,
      resolution: { kind: "file_rpc", ...target },
      port: client
        ? {
            readFile: (cwd, name) => client.readFile(cwd, name),
            persist: persistAttachmentFromBytes,
          }
        : null,
      unavailableMessage: "Image unavailable",
    });
  }, [client, id, path, serverId]);
  const acquisition = useObservedImageAcquisitions([candidate])[0];
  const [resolved, setResolved] = useState<{ key: string; metadata: AttachmentMetadata } | null>(
    null,
  );
  useEffect(() => {
    if (!acquisition) return;
    let current = true;
    void acquireGalleryImage(acquisition.key, acquisition.locate, false)
      .then((metadata) => {
        if (current) setResolved({ key: acquisition.key, metadata });
        return undefined;
      })
      .catch((error) => {
        console.warn("[attachments] Failed to load uploaded image", error);
      });
    return () => {
      current = false;
    };
  }, [acquisition]);
  return resolved && resolved.key === acquisition?.key ? resolved.metadata : null;
}
