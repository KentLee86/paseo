import { requireOptionalNativeModule } from "expo-modules-core";

interface PaseoMediaSaveNativeModule {
  saveImageToGallery: (
    sourcePath: string,
    fileName: string,
    mimeType: string,
  ) => Promise<string | null>;
}

const nativeModule = requireOptionalNativeModule<PaseoMediaSaveNativeModule>("PaseoMediaSave");

/**
 * Saves an image file directly to Android MediaStore (Pictures/Paseo) on API 29+.
 * Returns the saved content URI, or `null` when unavailable so callers fall back to share/save.
 */
export async function saveImageToAndroidGallery(input: {
  sourcePath: string;
  fileName: string;
  mimeType: string;
}): Promise<string | null> {
  if (!nativeModule || typeof nativeModule.saveImageToGallery !== "function") {
    return null;
  }
  return await nativeModule.saveImageToGallery(input.sourcePath, input.fileName, input.mimeType);
}
