import { useEffect, useMemo, useState } from "react";
import {
  createAssistantImageFileAcquisition,
  type AssistantImageAcquisition,
  type ImageFileClient,
} from "@/assistant-image/file-acquisition";
import { useObservedImageAcquisitions } from "@/assistant-image/use-file-versions";
import { imageFileVersions } from "@/assistant-image/file-versions";
import { acquireGalleryImage, galleryThumbnail } from "@/agent-stream/image-gallery/disk-cache";
import { persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  useAttachmentPreviewUrl,
  type AttachmentPreviewUrl,
} from "@/attachments/use-attachment-preview-url";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import type { DaemonUploadedImageAttachment } from "@/types/stream";
import type { AssistantImageSourceResolution } from "@/utils/assistant-image-source";
import type { ViewportSize } from "./zoomable-viewport/geometry";

type Reader = ImageFileClient;

export type ImageLightboxSource =
  | { type: "acquired"; acquisition: AssistantImageAcquisition }
  | { type: "attachment"; metadata: AttachmentMetadata }
  | {
      type: "upload";
      image: DaemonUploadedImageAttachment;
      client?: Reader | null;
      serverId?: string;
    }
  | {
      type: "file";
      resolution: Extract<AssistantImageSourceResolution, { kind: "file_rpc" }>;
      client: Reader;
      serverId: string;
      occurrence: string;
    }
  | { type: "unavailable" }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

const unavailable = { status: "failed" } as const;

export function imageAcquisitionForSource(source: ImageLightboxSource | null) {
  if (source?.type === "acquired") return source.acquisition;
  let file = source?.type === "file" ? source : null;
  if (source?.type === "upload" && source.client) {
    const target = resolveFilePreviewReadTarget({ path: source.image.path });
    if (target) {
      file = {
        type: "file",
        client: source.client,
        serverId: source.serverId ?? "local",
        occurrence: `upload:${source.image.id}`,
        resolution: { kind: "file_rpc", ...target },
      };
    }
  }
  const client = file?.client;
  const serverId = file?.serverId;
  const occurrence = file?.occurrence;
  const cwd = file?.resolution.cwd;
  const path = file?.resolution.path;
  if (!client || occurrence === undefined || cwd === undefined || path === undefined) return null;
  return createAssistantImageFileAcquisition({
    port: {
      readFile: (folder, name) => client.readFile(folder, name),
      persist: persistAttachmentFromBytes,
    },
    resolution: { kind: "file_rpc", cwd, path },
    serverId,
    client,
    occurrenceKey: occurrence,
    unavailableMessage: "Image unavailable",
  });
}

export async function loadLightboxThumbnail(source: ImageLightboxSource): Promise<string | null> {
  if (source.type === "uri") return source.uri;
  if (source.type === "attachment") return galleryThumbnail(source.metadata);
  let acquisition = imageAcquisitionForSource(source);
  if (!acquisition) return null;
  const observation = acquisition.observation;
  const retained = observation
    ? imageFileVersions(observation.client).retain(observation.cwd, observation.path)
    : null;
  try {
    if (retained && acquisition.withVersion)
      acquisition = acquisition.withVersion(await retained.ready);
    const metadata = await acquireGalleryImage(acquisition.key, acquisition.locate, false);
    return await galleryThumbnail(metadata);
  } finally {
    retained?.release();
  }
}

export function useLightboxPreview(source: ImageLightboxSource | null): AttachmentPreviewUrl {
  const candidate = useMemo(() => imageAcquisitionForSource(source), [source]);
  const acquisition = useObservedImageAcquisitions([candidate])[0];
  const [result, setResult] = useState<{ key: string; metadata: AttachmentMetadata | null } | null>(
    null,
  );
  useEffect(() => {
    if (!acquisition) return;
    let current = true;
    void acquireGalleryImage(acquisition.key, acquisition.locate).then(
      (metadata) => {
        if (current) setResult({ key: acquisition.key, metadata });
        return undefined;
      },
      () => {
        if (current) setResult({ key: acquisition.key, metadata: null });
        return undefined;
      },
    );
    return () => {
      current = false;
    };
  }, [acquisition]);
  const fileResult = result?.key === acquisition?.key ? result : null;
  const preview = useAttachmentPreviewUrl(
    source?.type === "attachment" ? source.metadata : (fileResult?.metadata ?? null),
  );
  if (source?.type === "uri") return { status: "ready", url: source.uri };
  if (source?.type === "unavailable" || fileResult?.metadata === null) return unavailable;
  return preview;
}
