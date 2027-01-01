import { isAndroid } from "@/constants/platform";
import {
  ensureAndroidImageVariant,
  isTransformableAndroidRaster,
} from "@/attachments/image-thumbnails";
import { pathToFileUri } from "@/attachments/utils";
import { useEffect, useMemo, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import { createAssistantImageFileAcquisition } from "@/assistant-image/file-acquisition";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  useAttachmentPreviewUrl,
  type AttachmentPreviewUrl,
} from "@/attachments/use-attachment-preview-url";
import { useDaemonUploadedImage } from "@/attachments/use-daemon-uploaded-image";
import type { DaemonUploadedImageAttachment } from "@/types/stream";
import type { AssistantImageSourceResolution } from "@/utils/assistant-image-source";
import type { ViewportSize } from "./zoomable-viewport/geometry";

type UploadReader = Pick<DaemonClient, "readFile">;
type FileReader = Pick<DaemonClient, "readFileConditional">;

export type LightboxPreviewResult =
  | { status: "loading" }
  | { status: "ready"; url: string; attachment?: AttachmentMetadata | null }
  | { status: "failed" };

export type ImageLightboxSource =
  | { type: "attachment"; metadata: AttachmentMetadata }
  | {
      type: "upload";
      image: DaemonUploadedImageAttachment;
      client?: UploadReader | null;
      serverId?: string;
    }
  | {
      type: "file";
      resolution: Extract<AssistantImageSourceResolution, { kind: "file_rpc" }>;
      client: FileReader;
      serverId: string;
      occurrence: string;
    }
  | { type: "unavailable" }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

const cache = createAssistantImageAcquisitionCache<AttachmentMetadata>({
  capacity: 80,
  onRetain: (metadata) => retainAttachmentForGarbageCollection(metadata.id),
});
const unavailable: LightboxPreviewResult = { status: "failed" };
const loading: LightboxPreviewResult = { status: "loading" };

export function useLightboxPreview(
  source: ImageLightboxSource | null,
  options?: { variant?: "original" | "filmstrip" },
): LightboxPreviewResult & AttachmentPreviewUrl {
  const variant = options?.variant ?? "original";
  const upload = source?.type === "upload" ? source : null;
  const uploaded = useDaemonUploadedImage({
    image: upload?.image ?? null,
    client: upload?.client,
    serverId: upload?.serverId,
  });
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
        readFileConditional: (folder, name, readOptions) =>
          client.readFileConditional(folder, name, readOptions),
        persist: persistAttachmentFromBytes,
      },
      resolution: { kind: "file_rpc", cwd, path },
      serverId,
      occurrenceKey: occurrence,
      unavailableMessage: "Image unavailable",
    });
  }, [client, cwd, occurrence, path, serverId]);
  const [result, setResult] = useState<{ key: string; metadata: AttachmentMetadata | null } | null>(
    null,
  );
  useEffect(() => {
    if (!acquisition) return;
    let current = true;
    const retained = cache.acquireRetained(acquisition.key, () =>
      acquisition.locate().then((located) => located.attachment),
    );
    void (async () => {
      try {
        const next = await retained.promise;
        if (current) setResult({ key: acquisition.key, metadata: next });
      } catch {
        if (current) setResult({ key: acquisition.key, metadata: null });
      }
    })();
    return () => {
      current = false;
      retained.release();
    };
  }, [acquisition]);
  const fileResult = result?.key === acquisition?.key ? result : null;
  const metadata =
    source?.type === "attachment" ? source.metadata : (uploaded ?? fileResult?.metadata ?? null);
  // Local Android rasters can be decoded directly from file:// without copying Base64 into Hermes.
  const local =
    isAndroid &&
    (source?.type === "attachment" || source?.type === "upload" || source?.type === "file") &&
    metadata?.storageType === "native-file"
      ? pathToFileUri(metadata.storageKey)
      : null;
  const direct = local?.startsWith("file://") ? local : null;
  const wantsFilmstripThumb =
    variant === "filmstrip" &&
    direct !== null &&
    metadata !== null &&
    isTransformableAndroidRaster(metadata.mimeType);
  const [thumb, setThumb] = useState<{ id: string; url: string } | null>(null);
  useEffect(() => {
    if (!wantsFilmstripThumb || !metadata || !direct) return;
    let current = true;
    void (async () => {
      try {
        const uri = await ensureAndroidImageVariant(metadata, "filmstrip");
        if (current) setThumb({ id: metadata.id, url: uri });
      } catch {
        if (current) setThumb({ id: metadata.id, url: direct });
      }
    })();
    return () => {
      current = false;
    };
  }, [direct, metadata, wantsFilmstripThumb]);

  const preview = useAttachmentPreviewUrl(direct ? null : metadata);
  if (wantsFilmstripThumb && metadata) {
    return thumb?.id === metadata.id
      ? { status: "ready", url: thumb.url, attachment: metadata }
      : loading;
  }
  if (direct) return { status: "ready", url: direct, attachment: metadata };
  if (source?.type === "uri") return { status: "ready", url: source.uri, attachment: null };
  if (source?.type === "unavailable" || fileResult?.metadata === null) return unavailable;
  if (preview.status === "ready") {
    return { status: "ready", url: preview.url, attachment: metadata };
  }
  return preview;
}
