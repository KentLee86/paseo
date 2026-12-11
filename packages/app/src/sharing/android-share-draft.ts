import { File } from "expo-file-system";
import { getMimeTypeFromPath } from "@/attachments/file-types";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { persistAttachmentFromBytes, persistAttachmentFromFileUri } from "@/attachments/service";
import type { UserComposerAttachment } from "@/attachments/types";
import { FILE_UPLOAD_MAX_BYTES } from "@/attachments/upload-limit";
import { uploadFileAttachments } from "@/composer/actions";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useDraftStore } from "@/stores/draft-store";
import { appendAndroidShare, type AndroidShare } from "./android-share-model";

export async function addAndroidShareToDraft(input: {
  share: AndroidShare;
  serverId: string;
  draftKey: string;
}) {
  const { share, serverId, draftKey } = input;
  const runtime = getHostRuntimeStore();
  const client = runtime.getClient(serverId);
  if (!client || runtime.getSnapshot(serverId)?.connectionStatus !== "online") {
    throw new Error(i18n.t("androidShare.disconnected"));
  }

  const releases: Array<() => void> = [];
  const attachments: UserComposerAttachment[] = [];
  try {
    for (const [index, item] of share.files.entries()) {
      const file = new File(item.uri);
      const fileName = file.name?.replace(/^.*[\\/]/, "").trim() || `attachment-${index + 1}`;
      const mimeType =
        item.mimeType.includes("*") || item.mimeType === "application/octet-stream"
          ? getMimeTypeFromPath(fileName)
          : item.mimeType;
      try {
        let fileSize: number | null = null;
        try {
          fileSize = typeof file.size === "number" ? file.size : null;
        } catch {
          fileSize = null;
        }
        if (fileSize !== null && fileSize > FILE_UPLOAD_MAX_BYTES) {
          throw new Error(i18n.t("composer.errors.fileTooLarge", { size: "50MB", fileName }));
        }
        if (mimeType.startsWith("image/")) {
          let metadata;
          try {
            metadata = await persistAttachmentFromFileUri({
              uri: item.uri,
              mimeType,
              fileName,
            });
          } catch {
            const bytes = await file.bytes();
            if (!(bytes instanceof Uint8Array)) {
              throw new Error(i18n.t("androidShare.unreadable"));
            }
            if (bytes.byteLength > FILE_UPLOAD_MAX_BYTES) {
              throw new Error(i18n.t("composer.errors.fileTooLarge", { size: "50MB", fileName }));
            }
            metadata = await persistAttachmentFromBytes({
              bytes,
              mimeType,
              fileName,
            });
          }
          releases.push(retainAttachmentForGarbageCollection(metadata.id));
          attachments.push({ kind: "image", metadata });
        } else {
          const [uploaded] = await uploadFileAttachments({
            client,
            files: [
              {
                fileName,
                mimeType,
                async readBytes() {
                  const bytes = await file.bytes();
                  if (!(bytes instanceof Uint8Array)) {
                    throw new Error(i18n.t("androidShare.unreadable"));
                  }
                  return bytes;
                },
              },
            ],
          });
          attachments.push(uploaded);
        }
      } catch (error) {
        throw new Error(
          i18n.t("androidShare.fileFailed", {
            name: fileName,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }

    const drafts = useDraftStore.getState();
    await drafts.hydrateDraftInput({ draftKey });
    let textChanged = false;
    let text = "";
    drafts.updateDraftInput({
      draftKey,
      update(draft) {
        const next = appendAndroidShare(draft, share.text, attachments);
        text = next.text;
        textChanged = text !== draft.text;
        return next;
      },
    });
    if (textChanged) drafts.replaceDraftText({ draftKey, text });
  } finally {
    for (const release of releases) release();
  }
}
