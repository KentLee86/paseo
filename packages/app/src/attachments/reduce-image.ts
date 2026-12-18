import { Image } from "react-native";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { canReduceImage, compression, fitImage, type ImageQuality } from "./image-quality";
import type { AttachmentMetadata } from "./types";
import { pathToFileUri } from "./utils";

async function reduceImage(
  source: AttachmentMetadata,
  mode: keyof typeof compression,
  temporary: File[],
) {
  if (!canReduceImage(source)) return source;
  const uri = pathToFileUri(source.storageKey);
  const { width, height } = await Image.getSize(uri);
  const { edge, quality } = compression[mode];
  const resize = fitImage(width, height, edge);
  const originalSize = source.byteSize || new File(uri).size;
  if (!resize && originalSize && originalSize <= 96 * 1024) return source;
  const context = ImageManipulator.manipulate(uri);
  try {
    if (resize) context.resize(resize);
    const rendered = await context.renderAsync();
    try {
      const result = await rendered.saveAsync({ format: SaveFormat.WEBP, compress: quality });
      const file = new File(result.uri);
      temporary.push(file);
      const size = file.size;
      if (!size || (originalSize && size >= originalSize)) return source;
      const stem = (source.fileName || source.id).replace(/\.[^./\\]+$/, "");
      return {
        ...source,
        storageKey: result.uri,
        fileName: stem + ".webp",
        mimeType: "image/webp",
        byteSize: size,
      };
    } finally {
      rendered.release();
    }
  } finally {
    context.release();
  }
}

// Hold a single quality for the entire batch, including slow uploads and retries within send.
export async function withReducedImages<T>(
  sources: readonly AttachmentMetadata[],
  mode: ImageQuality,
  send: (images: readonly AttachmentMetadata[]) => Promise<T>,
): Promise<T> {
  if (mode === "original") return send(sources);
  const temporary: File[] = [];
  try {
    const images: AttachmentMetadata[] = [];
    for (const source of sources) {
      try {
        images.push(await reduceImage(source, mode, temporary));
      } catch {
        console.warn("[attachments] Could not reduce image, keeping original");
        images.push(source);
      }
    }
    return await send(images);
  } finally {
    for (const file of temporary) {
      try {
        file.delete();
      } catch {
        console.warn("[attachments] Temporary image cleanup failed");
      }
    }
  }
}
