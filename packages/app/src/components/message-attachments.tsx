import { AttachmentLightbox, type ImageLightboxSource } from "./attachment-lightbox";
import { ChatImageRowContext } from "@/agent-stream/image-gallery/context";
import { useCallback, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { MeasuredWidthReader } from "@/hooks/use-measured-width";
import { getAgentAttachmentPillContent } from "@/attachments/attachment-pill-content";
import { getSentWorkspaceFileSubtitle } from "@/attachments/workspace-file";
import { useDaemonUploadedImages } from "@/attachments/use-daemon-uploaded-image";
import { CompactAttachments, type AttachmentEntry } from "@/components/compact-attachments";
import { contentEntry, fileKind, imageEntry } from "@/components/compact-attachments/entries";
import type { DaemonUploadedImageAttachment, UserMessageImageAttachment } from "@/types/stream";

function isDaemonUpload(image: UserMessageImageAttachment): image is DaemonUploadedImageAttachment {
  return image.storageType === "daemon-upload";
}

/** A sent message's images and attachments: see `CompactAttachments`. */
export function CompactMessageAttachments({
  images,
  attachments,
  client,
  serverId,
  room,
}: {
  images: readonly UserMessageImageAttachment[];
  attachments: readonly AgentAttachment[];
  client?: DaemonClient | null;
  serverId?: string;
  /** The room the line has inside the message's bubble. */
  room: MeasuredWidthReader;
}) {
  const { t } = useTranslation();
  const chatImage = useContext(ChatImageRowContext);
  const [index, setIndex] = useState<number | null>(null);
  const close = useCallback(() => setIndex(null), []);
  const gallery = useMemo(
    () => (index === null ? undefined : { index, count: images.length, select: setIndex }),
    [index, images.length],
  );
  const selected = index === null ? undefined : images[index];
  const source = useMemo<ImageLightboxSource | null>(() => {
    if (!selected) return null;
    return isDaemonUpload(selected)
      ? { type: "upload", image: selected, client, serverId }
      : { type: "attachment", metadata: selected };
  }, [selected, client, serverId]);
  const uploads = useMemo(() => images.filter(isDaemonUpload), [images]);
  const downloaded = useDaemonUploadedImages({ images: uploads, client, serverId });
  const entries = useMemo(() => {
    const downloadedById = new Map(uploads.map((upload, i) => [upload.id, downloaded[i]]));
    const openLabel = t("composer.attachments.openImage");
    const untitled = t("composer.attachments.untitledImage");
    const imageEntries = images.map((image, position): AttachmentEntry => {
      const metadata = isDaemonUpload(image) ? (downloadedById.get(image.id) ?? null) : image;
      return imageEntry({
        key: `image:${image.id}`,
        metadata,
        fileName: image.fileName,
        mimeType: image.mimeType,
        untitled,
        open: metadata
          ? {
              type: "call",
              run: () => {
                if (!chatImage) {
                  setIndex(position);
                  return;
                }
                chatImage.open({
                  cursor: chatImage.cursor,
                  identity: image.id,
                  label: image.fileName ?? undefined,
                  preview: isDaemonUpload(image)
                    ? { type: "upload", image, client, serverId }
                    : { type: "attachment", metadata: image },
                });
              },
            }
          : null,
        openLabel,
        onRemove: null,
        removeLabel: "",
      });
    });
    const attachmentEntries = attachments.map((attachment, position) =>
      sentAttachmentEntry(attachment, position, t),
    );
    return [...imageEntries, ...attachmentEntries];
  }, [attachments, downloaded, images, t, uploads, chatImage, client, serverId]);
  return (
    <>
      <CompactAttachments entries={entries} room={room} />
      {source && index !== null ? (
        <AttachmentLightbox source={source} onClose={close} gallery={gallery} />
      ) : null}
    </>
  );
}

function sentAttachmentEntry(
  attachment: AgentAttachment,
  index: number,
  t: TFunction,
): AttachmentEntry {
  const pill = getAgentAttachmentPillContent(attachment, t);
  const key = `${attachment.type}:${"number" in attachment ? attachment.number : index}`;
  const closed = { open: null, openLabel: pill.title, onRemove: null, removeLabel: "" };
  // A workspace file reads as it did in the draft: its type, with its path for the list.
  const path = attachment.type === "text" ? getSentWorkspaceFileSubtitle(attachment) : null;
  if (path) {
    const kind = fileKind(pill.title);
    const type = kind.type === "file" ? kind.fileType : "";
    return contentEntry({ key, content: { ...pill, subtitle: path }, type, kind, ...closed });
  }
  if (attachment.type === "text") {
    const type = attachment.externalResource?.identifier.trim();
    return contentEntry({ key, content: pill, type, ...closed });
  }
  const kind =
    attachment.type === "uploaded_file"
      ? fileKind(pill.title, pill.subtitle)
      : { type: "other" as const, name: pill.title };
  return contentEntry({ key, content: pill, kind, ...closed });
}
