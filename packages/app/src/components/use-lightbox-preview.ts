import { isAndroid } from "@/constants/platform";
import { pathToFileUri } from "@/attachments/utils";
import { useEffect, useMemo, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import { createAssistantImageFileAcquisition } from "@/assistant-image/file-acquisition";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { useAttachmentPreviewUrl, type AttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { useDaemonUploadedImage } from "@/attachments/use-daemon-uploaded-image";
import type { DaemonUploadedImageAttachment } from "@/types/stream";
import type { AssistantImageSourceResolution } from "@/utils/assistant-image-source";
import type { ViewportSize } from "./zoomable-viewport/geometry";

type UploadReader = Pick<DaemonClient, "readFile">;
type FileReader = Pick<DaemonClient, "readFileConditional">;

export type ImageLightboxSource =
  | { type: "attachment"; metadata: AttachmentMetadata }
  | { type: "upload"; image: DaemonUploadedImageAttachment; client?: UploadReader | null; serverId?: string }
  | { type: "file"; resolution: Extract<AssistantImageSourceResolution, { kind: "file_rpc" }>;
      client: FileReader; serverId: string; occurrence: string }
  | { type: "unavailable" }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

const cache = createAssistantImageAcquisitionCache<AttachmentMetadata>({
  capacity: 80,
  onRetain: (metadata) => retainAttachmentForGarbageCollection(metadata.id),
});
const unavailable = { status: "failed" } as const;

export function useLightboxPreview(source: ImageLightboxSource | null): AttachmentPreviewUrl {
  const upload = source?.type === "upload" ? source : null;
  const uploaded = useDaemonUploadedImage({ image: upload?.image ?? null, client: upload?.client, serverId: upload?.serverId });
  const file = source?.type === "file" ? source : null;
  const client = file?.client;
  const serverId = file?.serverId;
  const occurrence = file?.occurrence;
  const cwd = file?.resolution.cwd;
  const path = file?.resolution.path;
  const acquisition = useMemo(() => {
    if (!client || occurrence === undefined || cwd === undefined || path === undefined) return null;
    return createAssistantImageFileAcquisition({
      port: {
        readFileConditional: (folder, name, options) =>
          client.readFileConditional(folder, name, options),
        persist: persistAttachmentFromBytes,
      },
      resolution: { kind: "file_rpc", cwd, path }, serverId, occurrenceKey: occurrence,
      unavailableMessage: "Image unavailable",
    });
  }, [client, cwd, occurrence, path, serverId]);
  const [result, setResult] = useState<{ key: string; metadata: AttachmentMetadata | null } | null>(null);
  useEffect(() => {
    if (!acquisition) return;
    let current = true;
    const retained = cache.acquireRetained(acquisition.key, () =>
      acquisition.locate().then((located) => located.attachment),
    );
    void retained.promise.then(
      (metadata) => { if (current) setResult({ key: acquisition.key, metadata }); },
      () => { if (current) setResult({ key: acquisition.key, metadata: null }); },
    );
    return () => { current = false; retained.release(); };
  }, [acquisition]);
  const fileResult = result?.key === acquisition?.key ? result : null;
  const metadata = source?.type === "attachment" ? source.metadata : uploaded ?? fileResult?.metadata ?? null;
  // Local user photos can be decoded by Android directly, without a Base64 copy in Hermes.
  const local = isAndroid && (source?.type === "attachment" || source?.type === "upload") &&
    metadata?.storageType === "native-file" ? pathToFileUri(metadata.storageKey) : null;
  const direct = local?.startsWith("file://") ? local : null;
  const preview = useAttachmentPreviewUrl(direct ? null : metadata);
  if (direct) return { status: "ready", url: direct };
  if (source?.type === "uri") return { status: "ready", url: source.uri };
  if (source?.type === "unavailable" || fileResult?.metadata === null) return unavailable;
  return preview;
}
