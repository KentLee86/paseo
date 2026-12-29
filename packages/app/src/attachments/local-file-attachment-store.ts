import type { AttachmentFileSystem } from "@/attachments/attachment-file-system";
import {
  type AttachmentStore,
  type AttachmentStorageType,
  type AttachmentMetadata,
  type SaveAttachmentInput,
} from "@/attachments/types";
import {
  appendFileName,
  fileUriToPath,
  generateAttachmentId,
  getFileExtensionFromName,
  normalizeMimeType,
  parseDataUrl,
  pathToFileUri,
} from "@/attachments/utils";

const IMAGE_EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/tiff": ".tiff",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
};

function extensionForAttachment(params: { fileName?: string | null; mimeType: string }): string {
  const fromName = getFileExtensionFromName(params.fileName);
  if (fromName) {
    return fromName;
  }
  return IMAGE_EXTENSION_BY_MIME_TYPE[params.mimeType] ?? ".img";
}

async function ensureDirectory(fileSystem: AttachmentFileSystem, uri: string): Promise<void> {
  const info = await fileSystem.getInfo(uri);
  if (info.exists && info.isDirectory) {
    return;
  }
  await fileSystem.makeDirectory(uri, { intermediates: true });
}

async function parseLocalImage(url: string) {
  const prefix = "data:image/png;base64,";
  if (!url.startsWith(prefix) || url.length === prefix.length) return parseDataUrl(url);
  // Expo clipboard PNGs are already normalized. Avoid matching the full payload twice.
  const base64 = url.slice(prefix.length);
  if (/\s/.test(base64)) return parseDataUrl(url);
  return { mimeType: "image/png", base64 };
}

function dataUrlToBytes(base64: string): Uint8Array {
  // React Native's fetch cannot read data URLs. Decode the embedded bytes locally.
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function writeFromSource(input: {
  fileSystem: AttachmentFileSystem;
  source: SaveAttachmentInput["source"];
  targetUri: string;
  base64?: string;
  mimeType: string;
}): Promise<void> {
  if (input.source.kind === "file_uri") {
    const from = pathToFileUri(input.source.uri);
    if (from === input.targetUri) {
      return;
    }
    if (
      input.source.pickerTemporary &&
      (await input.fileSystem.movePickerFile?.({ from, to: input.targetUri }))
    )
      return;
    await input.fileSystem.copy({ from, to: input.targetUri });
    return;
  }

  let bytes: Uint8Array;
  if (input.source.kind === "data_url") {
    const base64 = input.base64;
    if (!base64) throw new Error("Missing image data");
    if (input.fileSystem.writeBase64) {
      // Android accepts some malformed payloads that atob rejects.
      if (
        base64.length % 4 === 1 ||
        /[^A-Za-z0-9+/=]/.test(base64) ||
        (base64.includes("=") &&
          (base64.length % 4 !== 0 ||
            base64.indexOf("=") !== base64.length - (base64.endsWith("==") ? 2 : 1)))
      ) {
        throw new Error("Invalid Base64 attachment");
      }
      await input.fileSystem.writeBase64(input.targetUri, base64);
      return;
    }
    bytes = dataUrlToBytes(base64);
  } else if (input.source.kind === "blob") {
    bytes = await blobToBytes(input.source.blob);
  } else {
    bytes = input.source.bytes;
  }

  await input.fileSystem.writeBytes(input.targetUri, bytes);
}

function attachmentUri(metadata: AttachmentMetadata): string {
  return pathToFileUri(metadata.storageKey);
}

export function createLocalFileAttachmentStore(params: {
  storageType: Extract<AttachmentStorageType, "desktop-file" | "native-file">;
  baseDirectoryName: string;
  fileSystem: AttachmentFileSystem;
  resolvePreviewUrl: (attachment: AttachmentMetadata) => Promise<string>;
  releasePreviewUrl?: (input: { attachment: AttachmentMetadata; url: string }) => Promise<void>;
}): AttachmentStore {
  const { fileSystem } = params;
  const baseDirectory = fileSystem.cacheDirectory
    ? `${fileSystem.cacheDirectory}${params.baseDirectoryName}/`
    : null;

  async function resolveTarget(input: SaveAttachmentInput): Promise<{
    id: string;
    mimeType: string;
    fileName: string | null;
    createdAt: number;
    targetUri: string;
    storageKey: string;
    base64?: string;
  }> {
    if (!baseDirectory) {
      throw new Error("Attachment file-system cacheDirectory is unavailable.");
    }

    await ensureDirectory(fileSystem, baseDirectory);

    const id = input.id ?? generateAttachmentId();
    let base64: string | undefined;
    let mimeTypeFromSource: string | undefined;
    if (input.source.kind === "data_url") {
      const parsed = await parseLocalImage(input.source.dataUrl);
      mimeTypeFromSource = parsed.mimeType;
      base64 = parsed.base64;
    } else if (input.source.kind === "blob") {
      mimeTypeFromSource = input.source.blob.type;
    } else {
      mimeTypeFromSource = undefined;
    }
    const mimeType = normalizeMimeType(input.mimeType ?? mimeTypeFromSource);
    const fileName = input.fileName ?? null;
    const extension = extensionForAttachment({ fileName, mimeType });
    const createdAt = Date.now();
    const targetUri = appendFileName(baseDirectory, `${id}${extension}`);
    const storageKey = fileUriToPath(targetUri);

    return {
      id,
      mimeType,
      fileName,
      createdAt,
      targetUri,
      storageKey,
      base64,
    };
  }

  return {
    storageType: params.storageType,

    async save(input): Promise<AttachmentMetadata> {
      const target = await resolveTarget(input);
      let byteSize: number | null = null;
      if (
        input.id !== undefined &&
        input.source.kind === "bytes" &&
        input.source.bytes.byteLength > 0
      ) {
        const existing = await fileSystem.getInfo(target.targetUri);
        if (
          existing.exists &&
          !existing.isDirectory &&
          existing.size === input.source.bytes.byteLength
        ) {
          byteSize = existing.size;
        }
      }
      if (byteSize === null) {
        await writeFromSource({
          fileSystem,
          source: input.source,
          targetUri: target.targetUri,
          base64: target.base64,
          mimeType: target.mimeType,
        });
        const info = await fileSystem.getInfo(target.targetUri);
        byteSize = info.exists ? info.size : null;
      }
      return {
        id: target.id,
        mimeType: target.mimeType,
        storageType: params.storageType,
        storageKey: target.storageKey,
        fileName: target.fileName,
        byteSize,
        createdAt: target.createdAt,
      };
    },

    async find(input): Promise<AttachmentMetadata | null> {
      if (!baseDirectory) {
        return null;
      }
      const mimeType = normalizeMimeType(input.mimeType);
      const fileName = input.fileName ?? null;
      const extension = extensionForAttachment({ fileName, mimeType });
      const targetUri = input.storageKey
        ? pathToFileUri(input.storageKey)
        : appendFileName(baseDirectory, `${input.id}${extension}`);
      const info = await fileSystem.getInfo(targetUri);
      if (!info.exists || info.isDirectory) {
        return null;
      }
      return {
        id: input.id,
        mimeType,
        storageType: params.storageType,
        storageKey: fileUriToPath(targetUri),
        fileName,
        byteSize: info.size,
        createdAt: Date.now(),
      };
    },

    encodeBase64({ attachment }): Promise<string> {
      return fileSystem.readAsBase64(attachmentUri(attachment));
    },

    readBytes({ attachment }): Promise<Uint8Array> {
      return fileSystem.readBytes(attachmentUri(attachment));
    },

    async resolvePreviewUrl({ attachment }): Promise<string> {
      return await params.resolvePreviewUrl(attachment);
    },

    ...(params.releasePreviewUrl
      ? {
          async releasePreviewUrl(input: {
            attachment: AttachmentMetadata;
            url: string;
          }): Promise<void> {
            await params.releasePreviewUrl?.(input);
          },
        }
      : {}),

    async delete({ attachment }): Promise<void> {
      await fileSystem.delete(attachmentUri(attachment), { idempotent: true });
    },

    async garbageCollect({ referencedIds }): Promise<void> {
      if (!baseDirectory) {
        return;
      }
      await ensureDirectory(fileSystem, baseDirectory);
      const entries = await fileSystem.listDirectory(baseDirectory);
      await Promise.all(
        entries.map(async (entryName) => {
          const id = entryName.split(".", 1)[0] ?? "";
          if (!id || referencedIds.has(id)) {
            return;
          }
          await fileSystem.delete(appendFileName(baseDirectory, entryName), {
            idempotent: true,
          });
        }),
      );
    },
  };
}
