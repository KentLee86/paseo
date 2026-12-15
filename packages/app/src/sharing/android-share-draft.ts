import { File } from "expo-file-system";
import { PermissionsAndroid, Platform } from "react-native";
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

function isPermissionDeniedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /SecurityException|Permission Denial|no access to content:|EACCES|EPERM/i.test(msg);
}

async function requestAndroidMediaReadPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  const apiLevel = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version) || 0;
  const permission =
    apiLevel >= 33
      ? PermissionsAndroid.PERMISSIONS.READ_MEDIA_IMAGES
      : PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE;
  if (!permission) return false;
  const already = await PermissionsAndroid.check(permission);
  if (already) return true;
  const result = await PermissionsAndroid.request(permission);
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

async function readImageAttachmentWithPermission(input: {
  file: File;
  uri: string;
  mimeType: string;
  fileName: string;
}) {
  const readOnce = async () => {
    try {
      return await persistAttachmentFromFileUri({
        uri: input.uri,
        mimeType: input.mimeType,
        fileName: input.fileName,
      });
    } catch {
      const bytes = await input.file.bytes();
      if (!(bytes instanceof Uint8Array)) {
        throw new Error(i18n.t("androidShare.unreadable"));
      }
      if (bytes.byteLength > FILE_UPLOAD_MAX_BYTES) {
        throw new Error(
          i18n.t("composer.errors.fileTooLarge", { size: "50MB", fileName: input.fileName }),
        );
      }
      return await persistAttachmentFromBytes({
        bytes,
        mimeType: input.mimeType,
        fileName: input.fileName,
      });
    }
  };

  try {
    return await readOnce();
  } catch (error) {
    if (!isPermissionDeniedError(error)) throw error;
    const granted = await requestAndroidMediaReadPermission();
    if (!granted) {
      throw new Error(
        "사진 접근 권한이 거부되었습니다. Android 설정 → 앱 → Paseo → 권한에서 사진 접근을 허용해 주세요.",
      );
    }
    return await readOnce();
  }
}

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
          const metadata = await readImageAttachmentWithPermission({
            file,
            uri: item.uri,
            mimeType,
            fileName,
          });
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
