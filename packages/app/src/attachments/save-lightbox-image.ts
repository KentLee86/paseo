import type { AttachmentMetadata } from "@/attachments/types";
import { parseDataUrl, pathToFileUri } from "@/attachments/utils";
import { isAndroid } from "@/constants/platform";
import { saveLocalFile, type LocalFilePayload } from "@/utils/save-local-file";
import { saveImageToAndroidGallery } from "../../modules/paseo-media-save";

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/avif": ".avif",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
};

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
};

export interface SaveLightboxImageResult {
  savedTo: "gallery" | "share-or-download";
  location: string | null;
  fileName: string;
}

export interface SaveLightboxImageDeps {
  isAndroid: boolean;
  saveToAndroidGallery: (input: {
    sourcePath: string;
    fileName: string;
    mimeType: string;
  }) => Promise<string | null>;
  saveLocal: (payload: LocalFilePayload) => Promise<void>;
  readAttachmentBytes: (attachment: AttachmentMetadata) => Promise<Uint8Array>;
  fetchBytes: (uri: string) => Promise<{ bytes: Uint8Array; mimeType: string | null }>;
  writeTempFile: (bytes: Uint8Array, fileName: string) => Promise<string>;
  downloadTempFile: (uri: string, fileName: string) => Promise<string>;
  deleteTempFile: (uri: string) => Promise<void>;
  now: () => number;
}

function inferExtensionFromUri(uri: string): string | null {
  if (uri.startsWith("data:")) {
    const match = /^data:([^;,]+)/i.exec(uri);
    const mime = match?.[1]?.trim().toLowerCase();
    return mime ? (EXTENSION_BY_MIME[mime] ?? null) : null;
  }
  const clean = uri.split(/[?#]/, 1)[0] ?? "";
  const match = /\.([a-z0-9]+)$/i.exec(clean);
  const ext = match?.[1]?.toLowerCase();
  return ext && MIME_BY_EXTENSION[ext] ? `.${ext}` : null;
}

function inferMimeType(input: {
  attachment?: AttachmentMetadata | null;
  uri: string;
  fallback?: string | null;
}): string {
  const fromAttachment = input.attachment?.mimeType?.trim();
  if (fromAttachment) return fromAttachment;
  if (input.uri.startsWith("data:")) {
    const match = /^data:([^;,]+)/i.exec(input.uri);
    if (match?.[1]?.trim()) return match[1].trim().toLowerCase();
  }
  if (input.fallback?.trim()) return input.fallback.trim().toLowerCase();
  const clean = input.uri.split(/[?#]/, 1)[0] ?? "";
  const ext = /\.([a-z0-9]+)$/i.exec(clean)?.[1]?.toLowerCase();
  if (ext && MIME_BY_EXTENSION[ext]) return MIME_BY_EXTENSION[ext]!;
  return "image/jpeg";
}

function inferRawNameFromUri(uri: string): string | null {
  if (uri.startsWith("data:")) return null;
  const clean = uri.split(/[?#]/, 1)[0] ?? "";
  const name = clean.split("/").pop()?.trim();
  if (!name) return null;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function resolveLightboxImageFileName(input: {
  attachment?: AttachmentMetadata | null;
  uri: string;
  mimeType: string;
  now?: number;
}): string {
  const raw =
    input.attachment?.fileName?.trim() ||
    inferRawNameFromUri(input.uri) ||
    `paseo-image-${input.now ?? Date.now()}`;
  const cleaned = raw.replace(/[\\/:*?"<>|]+/g, "_").trim() || "paseo-image";
  if (/\.[a-z0-9]{2,5}$/i.test(cleaned)) {
    return cleaned;
  }
  const ext =
    EXTENSION_BY_MIME[input.mimeType.trim().toLowerCase()] ??
    inferExtensionFromUri(input.uri) ??
    ".jpg";
  return `${cleaned}${ext}`;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function createDefaultDeps(): Promise<SaveLightboxImageDeps> {
  return {
    isAndroid,
    saveToAndroidGallery: saveImageToAndroidGallery,
    saveLocal: (payload) => saveLocalFile(payload),
    async readAttachmentBytes(attachment) {
      const { readAttachmentBytes } = await import("@/attachments/service");
      return await readAttachmentBytes(attachment);
    },
    async fetchBytes(uri) {
      if (uri.startsWith("data:")) {
        const parsed = parseDataUrl(uri);
        return { bytes: decodeBase64ToBytes(parsed.base64), mimeType: parsed.mimeType };
      }
      const response = await fetch(uri);
      if (!response.ok) {
        throw new Error(`Image fetch failed (${response.status})`);
      }
      const buffer = await response.arrayBuffer();
      return {
        bytes: new Uint8Array(buffer),
        mimeType: response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? null,
      };
    },
    async writeTempFile(bytes, fileName) {
      const { File, Paths } = await import("expo-file-system");
      const dir = Paths.cache ?? Paths.document;
      if (!dir) throw new Error("Cache directory unavailable.");
      const target = new File(dir, `save-${Date.now()}-${fileName}`);
      target.write(bytes);
      return target.uri;
    },
    async downloadTempFile(uri, fileName) {
      const FileSystem = await import("expo-file-system/legacy");
      const base = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
      if (!base) throw new Error("Cache directory unavailable.");
      const targetUri = `${base}save-${Date.now()}-${fileName}`;
      const result = await FileSystem.downloadAsync(uri, targetUri);
      if (!result?.uri) throw new Error("Image download failed.");
      return result.uri;
    },
    async deleteTempFile(uri) {
      const FileSystem = await import("expo-file-system/legacy");
      await FileSystem.deleteAsync(uri, { idempotent: true });
    },
    now: Date.now,
  };
}

async function resolveDeps(deps?: Partial<SaveLightboxImageDeps>): Promise<SaveLightboxImageDeps> {
  if (
    deps?.isAndroid !== undefined &&
    deps.saveToAndroidGallery &&
    deps.saveLocal &&
    deps.readAttachmentBytes &&
    deps.fetchBytes &&
    deps.writeTempFile &&
    deps.downloadTempFile &&
    deps.deleteTempFile &&
    deps.now
  ) {
    return deps as SaveLightboxImageDeps;
  }
  const defaults = await createDefaultDeps();
  return { ...defaults, ...deps };
}

export async function saveLightboxImage(input: {
  attachment?: AttachmentMetadata | null;
  uri: string;
  deps?: Partial<SaveLightboxImageDeps>;
}): Promise<SaveLightboxImageResult> {
  const deps = await resolveDeps(input.deps);
  const mimeType = inferMimeType({ attachment: input.attachment, uri: input.uri });
  const fileName = resolveLightboxImageFileName({
    attachment: input.attachment,
    uri: input.uri,
    mimeType,
    now: deps.now(),
  });

  if (deps.isAndroid) {
    const attachmentUri =
      input.attachment?.storageType === "native-file"
        ? pathToFileUri(input.attachment.storageKey)
        : null;
    let directFileUri: string | null = null;
    if (attachmentUri?.startsWith("file://")) {
      directFileUri = attachmentUri;
    } else if (input.uri.startsWith("file://")) {
      directFileUri = input.uri;
    }

    let tempUri: string | null = null;
    try {
      let sourcePath = directFileUri;
      if (!sourcePath && input.uri.startsWith("data:")) {
        const parsed = parseDataUrl(input.uri);
        tempUri = await deps.writeTempFile(decodeBase64ToBytes(parsed.base64), fileName);
        sourcePath = tempUri;
      } else if (!sourcePath && /^https?:/i.test(input.uri)) {
        tempUri = await deps.downloadTempFile(input.uri, fileName);
        sourcePath = tempUri;
      }
      if (sourcePath) {
        const savedUri = await deps.saveToAndroidGallery({ sourcePath, fileName, mimeType });
        if (savedUri) {
          return { savedTo: "gallery", location: savedUri, fileName };
        }
      }
    } finally {
      if (tempUri) {
        await deps.deleteTempFile(tempUri).catch(() => undefined);
      }
    }
  }

  let bytes: Uint8Array;
  let resolvedMime = mimeType;
  if (input.attachment) {
    bytes = await deps.readAttachmentBytes(input.attachment);
  } else {
    const fetched = await deps.fetchBytes(input.uri);
    bytes = fetched.bytes;
    if (fetched.mimeType) resolvedMime = fetched.mimeType;
  }

  await deps.saveLocal({ parts: [bytes], fileName, mimeType: resolvedMime });
  return { savedTo: "share-or-download", location: null, fileName };
}
