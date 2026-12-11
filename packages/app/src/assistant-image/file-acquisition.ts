import type { DaemonClient, FileReadResult } from "@getpaseo/client/internal/daemon-client";
import type { FileVersion } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata } from "@/attachments/types";
import { getFileNameFromPath } from "@/attachments/utils";
import type { AssistantImageSourceResolution } from "@/utils/assistant-image-source";
import {
  createAssistantImageFileAcquisitionKey,
  createAssistantImageFilePreviewAttachmentId,
} from "./acquisition-cache";
import { imageFileVersions } from "./file-versions";

export interface AssistantImageFileAcquisitionPort {
  readFile(cwd: string, path: string): Promise<FileReadResult>;
  persist(input: {
    id: string;
    bytes: Uint8Array;
    mimeType: string;
    fileName: string | null;
  }): Promise<AttachmentMetadata>;
}

export interface AssistantImageAcquisition {
  key: string;
  locate: () => Promise<AttachmentMetadata>;
  observation?: {
    client: ImageFileClient;
    cwd: string;
    path: string;
  };
  withVersion?: (version: FileVersion) => AssistantImageAcquisition;
}

export type ImageFileClient = Pick<DaemonClient, "readFile"> &
  Partial<Pick<DaemonClient, "subscribeFile" | "getLastServerInfoMessage">>;

export function imageFileVersionKey(version: FileVersion): string {
  if (version.status !== "ready") return version.status;
  return version.revision ?? JSON.stringify([version.modifiedAt, version.size]);
}

export function createAssistantImageFileAcquisition(input: {
  port: AssistantImageFileAcquisitionPort | null;
  resolution: AssistantImageSourceResolution | null;
  serverId?: string;
  occurrenceKey: string;
  unavailableMessage: string;
  client?: ImageFileClient | null;
  version?: FileVersion;
}): AssistantImageAcquisition | null {
  if (input.resolution?.kind !== "file_rpc") {
    return null;
  }
  const { port, resolution } = input;
  // COMPAT(workspaceFileEditing): older hosts keep occurrence reads; remove after 2027-01-18
  // once the daemon floor supports workspaceFileEditing (v0.2.0). Read-only test ports omit it.
  const supportsObservation =
    input.client?.subscribeFile &&
    (!input.client.getLastServerInfoMessage ||
      input.client.getLastServerInfoMessage()?.features?.workspaceFileEditing === true);
  return {
    key: input.version
      ? `file-version:${JSON.stringify([input.serverId, resolution.cwd, resolution.path, imageFileVersionKey(input.version)])}`
      : createAssistantImageFileAcquisitionKey({
          serverId: input.serverId,
          occurrenceKey: input.occurrenceKey,
          cwd: resolution.cwd,
          path: resolution.path,
        }),
    ...(supportsObservation && input.client
      ? {
          observation: { client: input.client, cwd: resolution.cwd, path: resolution.path },
          withVersion: (version: FileVersion) =>
            createAssistantImageFileAcquisition({ ...input, version })!,
        }
      : {}),
    locate: async () => {
      if (!port || (input.version && input.version.status !== "ready")) {
        throw new Error(input.unavailableMessage);
      }
      if (input.version && input.client?.subscribeFile) {
        const tracker = imageFileVersions(input.client);
        const current = tracker.get(tracker.keyFor(resolution.cwd, resolution.path));
        if (!current || imageFileVersionKey(current) !== imageFileVersionKey(input.version)) {
          throw new Error("Image changed before its queued read started");
        }
      }
      const file = await port.readFile(resolution.cwd, resolution.path);
      if (file.kind !== "image") {
        throw new Error(input.unavailableMessage);
      }
      return await port.persist({
        id: createAssistantImageFilePreviewAttachmentId({
          serverId: input.serverId,
          occurrenceKey: input.occurrenceKey,
          mimeType: file.mime,
          path: file.path || resolution.path,
          size: file.size,
          modifiedAt: file.modifiedAt,
          revision:
            file.revision ??
            (input.version?.status === "ready" ? imageFileVersionKey(input.version) : undefined),
          contentLength: file.bytes.byteLength,
        }),
        bytes: file.bytes,
        mimeType: file.mime,
        fileName: getFileNameFromPath(file.path || resolution.path),
      });
    },
  };
}
